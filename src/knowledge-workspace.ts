import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  decodeUtf8, knowledgeDirectories, protectedWorkspaceDigest, readProjectedSource, readRegularFile, sourceId,
} from "./runtime-workspace.ts";
import type { RuntimeWorkspace } from "./runtime-workspace.ts";

const uuid = z.uuid().refine((id) => id === id.toLowerCase(), "UUID must be lowercase");
const label = z.string().min(1).max(500).refine((text) => text.trim() === text && text.normalize("NFC") === text);
const common = {
  id: uuid,
  name: label,
  aliases: z.array(label).optional(),
  region: label.nullable().optional(),
  related: z.array(uuid).optional(),
  status: z.enum(["retired"]).optional(),
  quotes: z.array(z.strictObject({ source: sourceId, text: z.string().min(1) })).optional(),
};
const stop = z.strictObject({
  id: uuid,
  kind: z.enum(["place", "activity", "transfer"]),
  name: label,
  sources: z.array(sourceId).min(1),
  placeId: uuid.optional(),
  unresolvedPlace: label.optional(),
  optional: z.boolean().optional(),
  timing: label.optional(),
  logistics: label.optional(),
  status: z.literal("retired").optional(),
}).refine((stop) => stop.kind === "place"
  ? (stop.placeId === undefined) !== (stop.unresolvedPlace === undefined)
  : stop.placeId === undefined && stop.unresolvedPlace === undefined,
"A place stop needs a place ID or unresolved candidate");
const metadataSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...common, kind: z.literal("place") }),
  z.strictObject({ ...common, kind: z.literal("expertise") }),
  z.strictObject({ ...common, kind: z.literal("route"), stops: z.array(stop).min(1) }),
]);

const kindByDirectory = { places: "place", routes: "route", expertise: "expertise" } as const;
export const knowledgeLimits = { files: 10_000, fileBytes: 262_144, totalBytes: 32 * 1024 * 1024 };
type KnowledgeRecord = { path: string; metadata: z.infer<typeof metadataSchema>; body: string };
export type KnowledgeBaseline = {
  protectedDigest: string;
  records: ReadonlyMap<string, KnowledgeRecord>;
  files: ReadonlyMap<string, Buffer>;
};

function readKnowledgeFile(root: string, path: string) {
  const filename = join(root, path);
  const stat = lstatSync(filename);
  if (stat.isFile() && (stat.mode & 0o111)) throw Error("Knowledge file cannot be executable");
  const bytes = readRegularFile(filename, knowledgeLimits.fileBytes);
  const content = decodeUtf8(bytes);
  const closed = content.indexOf("\n---\n", 4);
  if (!content.startsWith("---\n") || closed === -1 || content.includes("\r") || content.includes("\0")) {
    throw Error("Expected Markdown with JSON frontmatter and LF line endings");
  }
  const metadata = metadataSchema.parse(JSON.parse(content.slice(4, closed)));
  const body = content.slice(closed + 5);
  if (!body.trim()) throw Error("Knowledge document needs a body");
  return { record: { path, metadata, body }, bytes };
}

export function validateKnowledge(workspace: RuntimeWorkspace, before?: KnowledgeBaseline,
  newSources: ReadonlyMap<string, string> = new Map()): KnowledgeBaseline {
  const protectedDigest = protectedWorkspaceDigest(workspace);
  if (before && protectedDigest !== before.protectedDigest) throw Error("Protected workspace content changed");
  if (!lstatSync(workspace.knowledge).isDirectory() || realpathSync(workspace.knowledge) !== workspace.knowledge) {
    throw Error("Knowledge root cannot be linked");
  }
  const entries = readdirSync(workspace.knowledge).sort();
  if (entries.join("/") !== [...knowledgeDirectories].sort().join("/")) throw Error("Unexpected knowledge paths");

  const records = new Map<string, KnowledgeRecord>();
  const files = new Map<string, Buffer>();
  let totalBytes = 0;
  for (const dir of knowledgeDirectories) {
    const root = join(workspace.knowledge, dir);
    if (!lstatSync(root).isDirectory() || realpathSync(root) !== root) throw Error("Knowledge directory cannot be linked");
    for (const name of readdirSync(root).sort()) {
      const path = dir + "/" + name;
      if (records.size >= knowledgeLimits.files || !/^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(name)) {
        throw Error("Unexpected knowledge file name or document count");
      }
      const { record, bytes } = readKnowledgeFile(workspace.knowledge, path);
      totalBytes += bytes.length;
      if (totalBytes > knowledgeLimits.totalBytes) throw Error("Knowledge exceeds the total size limit");
      if (record.metadata.kind !== kindByDirectory[dir] || records.has(record.metadata.id)) {
        throw Error("Knowledge kind or UUID conflicts");
      }
      records.set(record.metadata.id, record);
      files.set(path, bytes);
    }
  }

  const originals = new Map<string, string>();
  function sourceText(id: string) {
    if (!originals.has(id)) originals.set(id, newSources.get(id) ?? readProjectedSource(workspace, id));
    return originals.get(id)!;
  }
  for (const { body, metadata } of records.values()) {
    const refs = [...body.matchAll(/\[source:([^\]\n]*)\]/g)].map((ref) => ref[1].trim());
    if (!refs.length || (body.match(/\[source:/g)?.length ?? 0) !== refs.length) {
      throw Error("Knowledge document needs well-formed source references");
    }
    for (const id of refs) sourceText(id);
    for (const quote of metadata.quotes ?? []) {
      if (!sourceText(quote.source).includes(quote.text)) throw Error("Direct quote does not match the original");
    }
    for (const id of metadata.related ?? []) {
      if (!records.has(id) || id === metadata.id) throw Error("Broken related record reference");
    }
    if (metadata.kind === "route") {
      const seen = new Set<string>();
      for (const stop of metadata.stops) {
        if (seen.has(stop.id)) throw Error("Duplicate route stop UUID");
        seen.add(stop.id);
        if (stop.placeId && records.get(stop.placeId)?.metadata.kind !== "place") throw Error("Broken route place reference");
        for (const id of stop.sources) sourceText(id);
      }
    }
  }
  for (const [id, previous] of before?.records ?? []) {
    const current = records.get(id)?.metadata;
    if (current?.kind !== previous.metadata.kind) throw Error("Existing record identity was removed or changed");
    if (current.kind === "route" && previous.metadata.kind === "route") {
      const ids = new Set(current.stops.map((stop) => stop.id));
      if (previous.metadata.stops.some((stop) => !ids.has(stop.id))) throw Error("Existing route stop identity was removed");
    }
  }
  if (protectedWorkspaceDigest(workspace) !== protectedDigest) throw Error("Protected workspace changed during validation");
  return { records, files, protectedDigest };
}
