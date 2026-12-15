import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  closeSync, constants, existsSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync,
  readSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const checkout = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const template = join(checkout, "agent");
const templateFiles = [
  "AGENTS.md",
  "domain.md",
  ".agents/skills/knowledge-acquisition/SKILL.md",
  ".agents/skills/knowledge-acquisition/references/examples.md",
];
export const knowledgeDirectories = ["places", "routes", "expertise"] as const;
export const sourceId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/);
export type RuntimeScope = "synthetic" | `expert:${string}`;
const scopeSchema = z.string().regex(/^(synthetic|expert:[a-zA-Z0-9][a-zA-Z0-9_-]{0,63})$/);
const sourceSchema = z.strictObject({
  scope: scopeSchema, id: sourceId, text: z.string(),
  external: z.strictObject({
    url: z.string(), finalUrl: z.string(), publisher: z.string(), title: z.string(), retrievedAt: z.iso.datetime(),
    bodySha256: z.string().regex(/^[a-f0-9]{64}$/), excerpt: z.boolean(),
    native: z.strictObject({
      seed: z.string().regex(/^[a-f0-9]{24}$/), kind: z.enum(["search", "open", "mixed"]),
      content: z.enum(["snippet", "metadata"]).optional(),
      consent: z.string().regex(/^\/consent_web_v\d+$/).optional(),
    }).optional(),
  }).optional(),
  links: z.array(z.strictObject({
    type: z.enum(["url", "text_link"]), offset: z.number().int().nonnegative(),
    length: z.number().int().positive(), url: z.string().optional(),
  })).optional(),
});
export type ScopedSource = z.infer<typeof sourceSchema> & { scope: RuntimeScope };

export type RuntimeWorkspace = ReturnType<typeof layout>;

function layout(root: string, scope: RuntimeScope) {
  const cwd = join(root, "workspace");
  const host = join(root, "host");
  return {
    root, scope, cwd, host, sources: join(cwd, "sources"), knowledge: join(cwd, "knowledge"),
    git: join(host, "knowledge.git"), codexHome: join(root, "codex-home"),
    home: join(root, "home"), temp: join(root, "tool-tmp"), exports: join(root, "exports"),
  };
}

function directory(path: string) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || realpathSync(path) !== path) throw Error("Runtime directory must be a real directory");
  return stat;
}

export function readRegularFile(path: string, maxBytes: number): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes) throw Error("Unexpected runtime file type, link count or size");
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = readSync(fd, bytes, length, bytes.length - length, null);
      if (read === 0) break;
      length += read;
    }
    if (length !== stat.size) throw Error("Runtime file changed while reading");
    return bytes.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

export function decodeUtf8(bytes: Buffer) {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}

export function canonicalRoot(path: string, create: boolean) {
  if (!isAbsolute(path)) throw Error("Runtime root must be absolute");
  const normalized = resolve(path);
  const root = join(realpathSync(dirname(normalized)), basename(normalized));
  const fromCheckout = relative(checkout, root);
  if (!fromCheckout || (!isAbsolute(fromCheckout) && fromCheckout !== ".." && !fromCheckout.startsWith(".." + sep))) {
    throw Error("Runtime root must be outside the development checkout");
  }
  for (let parent = dirname(root); parent !== dirname(parent); parent = dirname(parent)) {
    if (existsSync(join(parent, ".git"))) throw Error("Runtime root must be outside Git checkouts");
    if (existsSync(join(parent, "host", "scope"))) throw Error("Runtime scopes cannot be nested");
  }
  if (!create && (directory(root).mode & 0o077)) throw Error("Runtime root must be private");
  return root;
}

export function runtimeEnvironment(workspace: RuntimeWorkspace) {
  return {
    HOME: workspace.home, CODEX_HOME: workspace.codexHome, TMPDIR: workspace.temp,
    PATH: "/usr/bin:/bin",
  };
}

function profile(workspace: RuntimeWorkspace) {
  return `default_permissions = "hinki_knowledge"
approval_policy = "never"
web_search = "disabled"
forced_login_method = "chatgpt"
cli_auth_credentials_store = "file"
allow_login_shell = false

[permissions.hinki_knowledge.filesystem]
":minimal" = "read"
":slash_tmp" = "deny"
":tmpdir" = "deny"

[permissions.hinki_knowledge.filesystem.":workspace_roots"]
"." = "read"
"knowledge" = "write"

[permissions.hinki_knowledge.filesystem.${JSON.stringify(workspace.root)}]
"host" = "deny"
"codex-home" = "deny"
"home" = "deny"
"exports" = "deny"

[permissions.hinki_knowledge.network]
enabled = false
`;
}

export function assertRuntimeConfiguration(workspace: RuntimeWorkspace) {
  openRuntimeWorkspace(workspace.root, workspace.scope);
  if (decodeUtf8(readRegularFile(join(workspace.codexHome, "config.toml"), 16_384)) !== profile(workspace)) {
    throw Error("Unexpected Codex runtime configuration");
  }
}

export function initializeRuntimeWorkspace(path: string, scope: RuntimeScope) {
  scopeSchema.parse(scope);
  const workspace = layout(canonicalRoot(path, true), scope);
  mkdirSync(workspace.root, { mode: 0o700 });
  for (const path of [workspace.host, workspace.cwd, workspace.knowledge, workspace.sources, workspace.codexHome,
    workspace.home, workspace.temp, workspace.exports, ...knowledgeDirectories.map((name) => join(workspace.knowledge, name))]) {
    mkdirSync(path, { mode: 0o700 });
  }
  for (const name of templateFiles) {
    const path = join(workspace.cwd, name);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, readRegularFile(join(template, name), 65_536), { mode: 0o400, flag: "wx" });
  }
  writeFileSync(join(workspace.cwd, "current-turn.json"), "{}\n", { mode: 0o400, flag: "wx" });
  writeFileSync(join(workspace.codexHome, "config.toml"), profile(workspace), { mode: 0o400, flag: "wx" });
  const git = (...args: string[]) => execFileSync("/usr/bin/git", [
    `--git-dir=${workspace.git}`, `--work-tree=${workspace.knowledge}`,
    "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false", ...args,
  ], {
    cwd: workspace.knowledge,
    env: {
      HOME: workspace.home, PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Hinki Knowledge Host", GIT_COMMITTER_NAME: "Hinki Knowledge Host",
      GIT_AUTHOR_EMAIL: "host@localhost", GIT_COMMITTER_EMAIL: "host@localhost",
    },
    stdio: "pipe",
  });
  git("init", "--quiet", "--initial-branch=main", "--template=");
  git("commit", "--quiet", "--allow-empty", "-m", "Initialize knowledge workspace");
  writeFileSync(join(workspace.host, "scope"), scope + "\n", { mode: 0o400, flag: "wx" });
  return workspace;
}

// Run under the host writer lease, after resolving any interrupted execution.
export function refreshRuntimeInstructions(workspace: RuntimeWorkspace) {
  for (const name of templateFiles) {
    const path = join(workspace.cwd, name);
    directory(dirname(path));
    const next = readRegularFile(join(template, name), 65_536);
    if (readRegularFile(path, 65_536).equals(next)) continue;
    const staged = join(workspace.host, "instructions-" + randomUUID());
    writeFileSync(staged, next, { mode: 0o400, flag: "wx" });
    try { renameSync(staged, path); }
    finally {
      if (existsSync(staged)) unlinkSync(staged);
    }
  }
}

export function openRuntimeWorkspace(path: string, scope: RuntimeScope, allowDamagedKnowledge = false) {
  scopeSchema.parse(scope);
  const workspace = layout(canonicalRoot(path, false), scope);
  for (const path of [workspace.cwd, workspace.host, workspace.sources, workspace.git,
    workspace.codexHome, workspace.home, workspace.temp, workspace.exports]) directory(path);
  if (!allowDamagedKnowledge) directory(workspace.knowledge);
  if (decodeUtf8(readRegularFile(join(workspace.host, "scope"), 256)) !== scope + "\n") {
    throw Error("Runtime workspace scope does not match");
  }
  return workspace;
}

export function sourcePath(workspace: RuntimeWorkspace, id: string) {
  return join(workspace.sources, createHash("sha256").update(sourceId.parse(id)).digest("hex") + ".json");
}

export function readProjectedSourceRecord(workspace: RuntimeWorkspace, id: string) {
  directory(workspace.sources);
  const text = decodeUtf8(readRegularFile(sourcePath(workspace, id), 1_048_576));
  const source = sourceSchema.parse(JSON.parse(text));
  if (source.scope !== workspace.scope || source.id !== id) throw Error("Source identity or scope does not match");
  return source;
}

export function readProjectedSource(workspace: RuntimeWorkspace, id: string) {
  return readProjectedSourceRecord(workspace, id).text;
}

export function projectSource(workspace: RuntimeWorkspace, source: ScopedSource) {
  openRuntimeWorkspace(workspace.root, workspace.scope);
  sourceSchema.parse(source);
  if (workspace.scope !== source.scope) throw Error("Source belongs to another runtime scope");
  const bytes = JSON.stringify(source) + "\n";
  if (Buffer.byteLength(bytes) > 1_048_576) throw Error("Source exceeds the projection size limit");
  const path = sourcePath(workspace, source.id);
  const staging = join(workspace.host, "source-" + randomUUID());
  writeFileSync(staging, bytes, { mode: 0o400, flag: "wx" });
  try {
    linkSync(staging, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const existing = readProjectedSourceRecord(workspace, source.id);
    if (existing.text !== source.text || JSON.stringify(existing.links) !== JSON.stringify(source.links)
      || JSON.stringify(existing.external) !== JSON.stringify(source.external)) {
      throw Error("Source version is immutable");
    }
  } finally {
    unlinkSync(staging);
  }
  return relative(workspace.cwd, path);
}

export function protectedWorkspaceDigest(workspace: RuntimeWorkspace, includeGit = true,
  hostAddedSources: ReadonlySet<string> = new Set()) {
  openRuntimeWorkspace(workspace.root, workspace.scope, true);
  const hash = createHash("sha256");
  let count = 0;
  function include(path: string) {
    if (hostAddedSources.has(path)) return;
    if (++count > 100_000) throw Error("Too many protected runtime entries");
    const stat = lstatSync(path);
    hash.update(JSON.stringify([relative(workspace.root, path), stat.mode]) + "\n");
    if (stat.isDirectory()) {
      directory(path);
      for (const name of readdirSync(path).sort()) include(join(path, name));
    } else {
      if (!stat.isFile()) throw Error("Unexpected protected runtime entry type");
      hash.update(createHash("sha256").update(readRegularFile(path, 16_777_216)).digest());
    }
  }
  for (const name of readdirSync(workspace.cwd).sort()) {
    if (name !== "knowledge") include(join(workspace.cwd, name));
  }
  if (includeGit) include(workspace.git);
  else {
    include(join(workspace.git, "HEAD"));
    include(join(workspace.git, "config"));
  }
  include(join(workspace.host, "scope"));
  include(join(workspace.codexHome, "config.toml"));
  return hash.digest("hex");
}
