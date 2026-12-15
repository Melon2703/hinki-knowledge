import { createHash } from "node:crypto";
import { resolve4 } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIPv4 } from "node:net";
import { parse } from "parse5";
import type { DefaultTreeAdapterTypes } from "parse5";
import { z } from "zod";
import { decodeUtf8, readRegularFile } from "./runtime-workspace.ts";

const catalogSchema = z.array(z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  label: z.string().trim().min(1).max(120),
  url: z.string().max(1000),
})).max(40);
export type PublicPage = z.infer<typeof catalogSchema>[number];

const snapshotSchema = z.strictObject({
  url: z.string().max(1000), finalUrl: z.string().max(1000), publisher: z.string().max(120),
  title: z.string().max(300), retrievedAt: z.iso.datetime(), text: z.string().max(48_000),
  bodySha256: z.string().regex(/^[a-f0-9]{64}$/), excerpt: z.boolean(),
  native: z.strictObject({
    seed: z.string().regex(/^[a-f0-9]{24}$/),
    kind: z.enum(["search", "open", "mixed"]),
    content: z.enum(["snippet", "metadata"]).optional(),
    consent: z.string().regex(/^\/consent_web_v\d+$/).optional(),
  }).optional(),
});
export type PublicSnapshot = z.infer<typeof snapshotSchema>;
export const researchRequest = /^PUBLIC_SOURCE ([a-z][a-z0-9-]{0,39})$/;

const blocked = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) blocked.addSubnet(address, prefix, "ipv4");

function publicUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.search || url.hash
    || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/.test(url.hostname)
    || /\.(?:local|test|invalid|localhost|internal|onion|example|home|lan)$/.test(url.hostname)
    || !/^\/[A-Za-z0-9._~/-]*$/.test(url.pathname) || url.href !== value) throw new Error("Invalid public catalog URL.");
  return url;
}

export function loadPublicPages(path: string) {
  const pages = catalogSchema.parse(JSON.parse(decodeUtf8(readRegularFile(path, 48_000))));
  if (new Set(pages.map(({ key }) => key)).size !== pages.length
    || new Set(pages.map(({ url }) => url)).size !== pages.length) throw new Error("Duplicate public catalog page.");
  for (const { url } of pages) publicUrl(url);
  return pages;
}

const maxResponse = 384_000;
type PageResponse = { redirect: string } | { type: string; bytes: Buffer };

function requestPage(url: URL, address: string, signal: AbortSignal): Promise<PageResponse> {
  return new Promise((resolve, reject) => {
    const req = request({
      protocol: "https:", hostname: address, servername: url.hostname, port: 443, method: "GET",
      path: url.pathname, agent: false, signal, setHost: false,
      headers: { host: url.hostname, accept: "text/html, text/plain", "accept-encoding": "identity" },
    }, async (res) => {
      try {
        if (res.socket.remoteAddress !== address) throw new Error("Unexpected public connection address.");
        if ([301, 302, 303, 307, 308].includes(res.statusCode ?? 0) && res.headers.location) {
          res.destroy();
          resolve({ redirect: res.headers.location });
          return;
        }
        const type = res.headers["content-type"] ?? "";
        if (res.statusCode !== 200 || !/^text\/(?:html|plain)(?:\s*;\s*charset\s*=\s*"?utf-8"?\s*)?$/i.test(type)
          || (res.headers["content-encoding"] ?? "identity") !== "identity"
          || Number(res.headers["content-length"]) > maxResponse) throw new Error("Unsupported public response.");
        const chunks: Buffer[] = [];
        let length = 0;
        for await (const chunk of res) {
          length += chunk.length;
          if (length > maxResponse) throw new Error("Public response exceeds its limit.");
          chunks.push(chunk);
        }
        if (!res.complete) throw new Error("Incomplete public response.");
        resolve({ type, bytes: Buffer.concat(chunks, length) });
      } catch (error) {
        res.destroy();
        reject(error);
      }
    });
    req.once("error", reject);
    req.end();
  });
}

const ignored = new Set(["script", "style", "noscript", "template", "svg", "iframe", "form", "nav"]);
const breaks = new Set(["br", "li", "p", "div", "section", "article", "tr", "h1", "h2", "h3", "h4", "blockquote", "pre"]);

function visibleText(html: string) {
  const root = parse(html);
  const pending: (DefaultTreeAdapterTypes.Node | "\n")[] = [root];
  const body: string[] = [];
  let title = "";
  while (pending.length) {
    const node = pending.pop()!;
    if (node === "\n") { body.push(node); continue; }
    if ("value" in node) { body.push(node.value); continue; }
    if (!("childNodes" in node)) continue;
    if ("tagName" in node) {
      if (node.tagName === "title") {
        title = node.childNodes.map((child) => "value" in child ? child.value : "").join("").trim().slice(0, 300);
      }
      if (node.tagName === "head") {
        pending.push(...node.childNodes.filter((child) => "tagName" in child && child.tagName === "title").reverse());
        continue;
      }
      if (node.tagName === "title" || ignored.has(node.tagName)
        || node.attrs.some(({ name }) => name === "hidden")) continue;
      if (breaks.has(node.tagName)) pending.push("\n");
    }
    for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]);
    if ("tagName" in node && breaks.has(node.tagName)) pending.push("\n");
  }
  return { title, text: body.join("").replace(/[\t\r ]+/g, " ").replace(/\n\s*\n/g, "\n\n").trim() };
}

export function createPublicRetriever(
  catalog: readonly PublicPage[],
  dependencies: {
    resolve: (hostname: string) => Promise<string[]>;
    request: typeof requestPage;
  } = { resolve: resolve4, request: requestPage },
) {
  const allowed = new Set(catalog.map(({ url }) => publicUrl(url).href));
  return async (page: PublicPage, authorized: () => boolean, parentSignal: AbortSignal): Promise<PublicSnapshot> => {
    const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(12_000)]);
    let url = page.url;
    for (let redirects = 0; redirects <= 2; redirects++) {
      signal.throwIfAborted();
      if (!authorized() || !allowed.has(url)) throw new Error("Public target is not authorized.");
      const destination = publicUrl(url);
      const addresses = await abortableLookup(dependencies.resolve(destination.hostname), signal);
      if (!addresses.length || addresses.some((ip) => !isIPv4(ip) || blocked.check(ip, "ipv4"))) {
        throw new Error("Public DNS target is unavailable or prohibited.");
      }
      signal.throwIfAborted();
      if (!authorized()) throw new Error("Public lookup authorization expired.");
      const response = await dependencies.request(destination, addresses[0], signal);
      if ("redirect" in response) {
        url = new URL(response.redirect, url).href;
        continue;
      }
      const decoded = decodeUtf8(response.bytes);
      const { title, text } = response.type.toLowerCase().startsWith("text/html")
        ? visibleText(decoded) : { title: "", text: decoded.trim() };
      return snapshotSchema.parse({
        url: page.url, finalUrl: destination.href, publisher: page.label, title, retrievedAt: new Date().toISOString(),
        text: text.slice(0, 48_000), excerpt: text.length > 48_000,
        bodySha256: createHash("sha256").update(response.bytes).digest("hex"),
      });
    }
    throw new Error("Too many public redirects.");
  };
}

async function abortableLookup<T>(operation: Promise<T>, signal: AbortSignal) {
  let abort: () => void;
  try {
    return await Promise.race([operation, new Promise<never>((_accept, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    })]);
  } finally { signal.removeEventListener("abort", abort!); }
}

export function publicEvidence(json: string) {
  const snapshot = snapshotSchema.parse(JSON.parse(json));
  if (snapshot.native) {
    if (!nativeUrl(snapshot.url) || snapshot.finalUrl !== snapshot.url || !snapshot.excerpt
      || sha256(snapshot.text) !== snapshot.bodySha256) throw new Error("Invalid hosted evidence.");
    return { id: `web-live-${snapshot.native.seed}-${sha256(snapshot.url)}`, snapshot };
  }
  if (!snapshot.text) throw new Error("Public snapshot has no text.");
  publicUrl(snapshot.url);
  publicUrl(snapshot.finalUrl);
  return { id: "web-" + createHash("sha256").update(JSON.stringify(snapshot)).digest("hex"), snapshot };
}

function sha256(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

export function nativeEvidenceSeed(turnId: string, attempt: number) {
  return sha256(JSON.stringify([turnId, attempt])).slice(0, 24);
}

function nativeUrl(value: string) {
  if (value.length > 1000 || !/^https?:\/\/[^\s<>"']+$/.test(value)) return;
  const url = URL.parse(value);
  if (url && !url.username && !url.password && !url.port
    && /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/.test(url.hostname)
    && !/\.(?:local|test|invalid|localhost|internal|onion|example|home|lan)$/.test(url.hostname)) return url;
}

const hostedItem = z.object({
  action: z.discriminatedUnion("type", [
    z.object({ type: z.literal("search") }),
    z.object({ type: z.literal("openPage") }),
    z.object({ type: z.literal("other") }),
  ]),
  results: z.array(z.unknown()).max(100),
});
const hostedResult = z.object({
  type: z.literal("text_result"),
  url: z.string(), title: z.string(), snippet: z.string(),
});

// The SDK preserves CLI payload extensions at runtime. Store the returned
// snippets/metadata, with no claim that they contain the page's full text.
export function hostedSnapshots(item: unknown, seed: string, retrievedAt: string, consent?: string): PublicSnapshot[] {
  const parsed = hostedItem.safeParse(item);
  if (!parsed.success) return [];
  const { action, results } = parsed.data;
  return results.flatMap((entry) => {
    const result = hostedResult.safeParse(entry);
    if (!result.success) return [];
    const { url, title, snippet } = result.data;
    const address = nativeUrl(url);
    const text = snippet.trim().slice(0, 4_000);
    if (!address || (!text && !title)) return [];
    // A line count or an empty result can identify a page but cannot support a claim about its contents.
    const content = !text || /^Total lines:\s*\d+\.?$/i.test(text) ? "metadata" : "snippet";
    return [{ url, finalUrl: url, publisher: address.hostname.slice(0, 120), title: title.slice(0, 300),
      retrievedAt, text, bodySha256: sha256(text), excerpt: true,
      native: { seed, kind: action.type === "openPage" ? "open" : action.type === "other" ? "mixed" : "search",
        content, consent } }];
  });
}
