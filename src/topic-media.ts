import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, createReadStream, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { mediaExecutableFiles, mediaPython, mediaSandboxProfile } from "./media-sandbox.ts";
import { decodeUtf8, readRegularFile } from "./runtime-workspace.ts";
import type { RuntimeWorkspace } from "./runtime-workspace.ts";
import { attachmentLimit, MediaSizeError, TelegramError } from "./telegram.ts";
import type { TelegramAttachment, telegramClient } from "./telegram.ts";

export type MediaRecord = {
  sourceId: string;
  descriptor: string;
  rawHash: string | null;
  rawBytes: number | null;
  renditionHash: string | null;
  renditionBytes: number | null;
  extractor: string | null;
  status: "pending" | "ready" | "failed" | "unavailable";
  error: string | null;
  elapsedMs: number | null;
};

type UpdateMedia = (media: MediaRecord, notice?: string) => boolean;
type FindCachedMedia = (rawHash: string, extractor: string) => MediaRecord | undefined;
type Download = ReturnType<typeof telegramClient>["downloadAttachment"];

const run = promisify(execFile);
const maxRendition = 1_000_000;
const sectionLength = 8_000;
const maxAudioSeconds = 600;
const maxTranscriptBytes = 8_000_000;
const maxPhotoBytes = 640_000;
const whisperTranscript = z.object({
  model: z.object({ type: z.string() }),
  result: z.object({ language: z.string() }),
  transcription: z.array(z.object({
    offsets: z.object({ from: z.number().int().nonnegative(), to: z.number().int().nonnegative() }),
    text: z.string(),
    tokens: z.array(z.object({ text: z.string(), p: z.number().min(0).max(1) })),
  })),
});
const maxPdfPages = 100;
const maxTextBytes = 256_000;

const notices = {
  unsupported: "Этот вид вложения сейчас недоступен для обработки. Пришлите текст или файл поддерживаемого формата.",
  size: "Файл превышает лимит обработки. Пришлите его меньшими частями.",
  duration: "Аудио длиннее 10 минут. Пришлите его несколькими частями.",
  pages: "PDF длиннее 100 страниц. Пришлите нужные страницы отдельным файлом.",
  unreadable: "Мне не удалось прочитать файл целиком. Пришлите читаемую копию без пароля или текст нужного фрагмента.",
  expired: "Telegram больше не отдаёт это вложение. Пришлите его заново, пожалуйста.",
  retry: "Сейчас не удалось обработать вложение. Запись о нём сохранена, и обработку можно повторить.",
} as const;

class MediaProblem extends Error {
  readonly code: keyof typeof notices;
  constructor(code: keyof typeof notices) {
    super(code);
    this.code = code;
  }
}

function digest(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function mediaStorePath(workspace: RuntimeWorkspace) {
  return join(workspace.host, "media");
}

function directory(path: string) {
  try { mkdirSync(path, { mode: 0o700 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const stat = lstatSync(path);
  if (!stat.isDirectory() || (stat.mode & 0o077)) throw new Error("Unsafe media directory.");
}

function blobPath(workspace: RuntimeWorkspace, hash: string) {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("Invalid media hash.");
  const store = mediaStorePath(workspace);
  if (!lstatSync(store).isDirectory()) throw new Error("Unsafe media directory.");
  return join(store, hash);
}

function blob(workspace: RuntimeWorkspace, hash: string, size: number | null, limit: number) {
  const bytes = readRegularFile(blobPath(workspace, hash), limit);
  if (bytes.length !== size || digest(bytes) !== hash) throw new Error("Media bytes do not match the durable record.");
  return bytes;
}

function store(workspace: RuntimeWorkspace, bytes: Buffer) {
  directory(mediaStorePath(workspace));
  const hash = digest(bytes);
  const path = blobPath(workspace, hash);
  if (lstatSync(path, { throwIfNoEntry: false })) {
    blob(workspace, hash, bytes.length, attachmentLimit);
    return hash;
  }
  const temporary = join(workspace.host, "media-" + randomUUID());
  try {
    writeFileSync(temporary, bytes, { mode: 0o400, flag: "wx", flush: true });
    renameSync(temporary, path);
    const fd = openSync(mediaStorePath(workspace), "r");
    try { fsyncSync(fd); } finally { closeSync(fd); }
  } finally {
    rmSync(temporary, { force: true });
  }
  return hash;
}

function rendition(workspace: RuntimeWorkspace, media: MediaRecord) {
  if (!media.rawHash || !media.renditionHash || !media.extractor) throw new Error("Incomplete ready media record.");
  const parsed = JSON.parse(decodeUtf8(blob(workspace, media.renditionHash, media.renditionBytes, maxRendition)));
  if (parsed.parentHash !== media.rawHash || parsed.extractor !== media.extractor) {
    throw new Error("Media rendition provenance does not match its parent.");
  }
  const photo = typeof parsed.photo === "string" ? Buffer.from(parsed.photo, "base64") : undefined;
  if (photo && (photo.length > maxPhotoBytes || !photo.subarray(0, 3).equals(Buffer.from([255, 216, 255])))) {
    throw new Error("Invalid photo rendition.");
  }
  return { parentHash: media.rawHash, extractor: media.extractor, content: parsed.content as unknown, photo };

}

export function verifyMediaRecord(workspace: RuntimeWorkspace, media: MediaRecord) {
  if (media.rawHash) blob(workspace, media.rawHash, media.rawBytes, attachmentLimit);
  else if (media.rawBytes !== null) throw new Error("Missing original media hash.");
  if (media.status === "ready") rendition(workspace, media);
  else if (media.renditionHash !== null || media.renditionBytes !== null || media.extractor !== null) {
    throw new Error("Unexpected rendition for unavailable media.");
  }
}

export function projectMedia(workspace: RuntimeWorkspace, media: MediaRecord) {
  verifyMediaRecord(workspace, media);
  if (media.status !== "ready") throw new Error("Media is not ready to expose.");
  const directoryPath = join(workspace.cwd, "media");
  directory(directoryPath);
  const stem = digest(Buffer.from(media.sourceId));
  const path = stem + ".json";
  const photo = photoProjection(workspace, media);
  const imagePath = photo ? stem + ".jpg" : undefined;
  if (photo && imagePath) writeProjection(workspace, directoryPath, imagePath, photo);
  writeProjection(workspace, directoryPath, path, mediaProjection(workspace, media));
  return { path: "media/" + path, imagePath: imagePath && "media/" + imagePath };
}

function writeProjection(workspace: RuntimeWorkspace, directoryPath: string, filename: string, output: Buffer) {
  const path = join(directoryPath, filename);
  if (lstatSync(path, { throwIfNoEntry: false })) {
    if (!readRegularFile(path, maxRendition * 2).equals(output)) throw new Error("Media projection changed.");
  } else {
    const stage = join(workspace.host, "media-projection-" + randomUUID());
    try {
      writeFileSync(stage, output, { mode: 0o400, flag: "wx", flush: true });
      renameSync(stage, path);
    } finally { rmSync(stage, { force: true }); }
  }
}

export function photoProjection(workspace: RuntimeWorkspace, media: MediaRecord) {
  return rendition(workspace, media).photo;
}

export function mediaProjection(workspace: RuntimeWorkspace, media: MediaRecord) {
  const { kind, filename } = JSON.parse(media.descriptor) as TelegramAttachment;
  const { photo, ...metadata } = rendition(workspace, media);
  return Buffer.from(JSON.stringify({
    scope: workspace.scope, sourceId: media.sourceId, kind, filename, ...metadata,
    image: photo && { type: "image/jpeg", bytes: photo.length, sha256: digest(photo) },
  }, null, 2) + "\n");
}

const audioFormats: Record<string, { demuxer: string; mime: string[] }> = {
  ".ogg": { demuxer: "ogg", mime: ["audio/ogg", "application/ogg"] },
  ".opus": { demuxer: "ogg", mime: ["audio/opus", "audio/ogg", "application/ogg"] },
  ".mp3": { demuxer: "mp3", mime: ["audio/mpeg", "audio/mp3"] },
  ".m4a": { demuxer: "mov", mime: ["audio/mp4", "audio/x-m4a"] },
  ".wav": { demuxer: "wav", mime: ["audio/wav", "audio/x-wav", "audio/wave"] },
};

function mediaFormat(file: TelegramAttachment) {
  if ((file.size ?? 0) > attachmentLimit) throw new MediaProblem("size");
  if (file.kind === "photo") return { photo: true } as const;
  if (!file.fileId || !file.uniqueId) throw new MediaProblem("unsupported");
  const extension = extname(file.filename ?? "").toLowerCase();
  const mime = file.mime?.toLowerCase();
  if (file.kind === "voice" || file.kind === "audio") {
    if ((file.duration ?? 0) > maxAudioSeconds) throw new MediaProblem("duration");
    const audio = extension ? audioFormats[extension] : mime
      ? Object.values(audioFormats).find(({ mime: types }) => types.includes(mime))
      : file.kind === "voice" ? audioFormats[".ogg"] : undefined;
    if (audio && (!mime || audio.mime.includes(mime))) return { audio: audio.demuxer } as const;
  }
  if (file.kind === "document") {
    if (extension === ".pdf" && (!mime || mime === "application/pdf")) return { document: "pdf" } as const;
    if (extension === ".docx" && (!mime || mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document")) {
      return { document: "docx" } as const;
    }
    if ([".txt", ".md", ".markdown"].includes(extension) && (!mime || ["text/plain", "text/markdown"].includes(mime))) {
      return { document: "text" } as const;
    }
  }
  throw new MediaProblem("unsupported");
}

const checkDocxArchive = String.raw`
import pathlib, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as doc:
    entries = doc.infolist()
    if len(entries) > 400 or sum(e.file_size for e in entries) > 48_000_000:
        sys.exit(1)
    names = set(doc.namelist())
    if len(names) != len(entries) or not {"[Content_Types].xml", "word/document.xml"} <= names:
        sys.exit(1)
    for e in entries:
        path = pathlib.PurePosixPath(e.filename)
        if path.is_absolute() or ".." in path.parts or "\\" in e.filename or e.flag_bits & 1:
            sys.exit(1)
        if e.filename.lower().endswith(("vbaproject.bin", ".exe", ".dll")) or (e.external_attr >> 16) & 0o170000 == 0o120000:
            sys.exit(1)
`;

export type MediaTools = {
  ffmpeg?: string; whisper?: string; model?: string; pdfInfo?: string; pdfToText?: string; pandoc?: string;
};

const mediaExecutables = new Map<string, ReturnType<typeof mediaExecutableFiles>>();

async function command(tool: string | undefined, args: string[], cwd: string, signal: AbortSignal, timeout = 20_000, model?: string) {
  if (!tool || !isAbsolute(tool)) throw new MediaProblem("retry");
  let paths: ReturnType<typeof mediaExecutableFiles>;
  try {
    paths = mediaExecutables.get(tool) ?? mediaExecutableFiles(tool);
    mediaExecutables.set(tool, paths);
  } catch {
    throw new MediaProblem("retry");
  }
  const profile = mediaSandboxProfile(paths, cwd, model);
  try {
    return await run("/usr/bin/sandbox-exec", ["-p", profile, paths.executable, ...args], {
      cwd, env: { HOME: cwd, TMPDIR: cwd, PATH: "/usr/bin:/bin", LC_ALL: "C" },
      signal, timeout, killSignal: "SIGKILL", encoding: "utf8", maxBuffer: maxRendition,
    });
  } catch (error) {
    signal.throwIfAborted();
    const { code } = error as NodeJS.ErrnoException;
    const stderr = String((error as { stderr?: string }).stderr);
    if (code === "ENOENT" || code === "EACCES" || /^(?:sandbox-exec:|rosetta error:)/.test(stderr)) throw new MediaProblem("retry");
    if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw new MediaProblem("size");
    throw new MediaProblem("unreadable");
  }
}

function sections(value: string) {
  const chunks: string[] = [];
  let offset = 0;
  while (offset < value.length) {
    let end = Math.min(offset + sectionLength, value.length);
    const newline = value.lastIndexOf("\n", end - 1);
    if (end < value.length && newline > offset + sectionLength / 2) end = newline + 1;
    if (/[\uD800-\uDBFF]/.test(value[end - 1]) && end < value.length) end--;
    chunks.push(value.slice(offset, end));
    offset = end;
  }
  return chunks;
}

function text(bytes: Buffer) {
  try {
    const decoded = decodeUtf8(bytes);
    if (!decoded.trim() || /[\u0000-\u0008\u000b\u000e-\u001f\u007f]/.test(decoded)) throw new Error();
    return decoded;
  } catch { throw new MediaProblem("unreadable"); }
}

export function createMediaPreparer(workspace: RuntimeWorkspace, download: Download, tools: MediaTools) {
  const fingerprints = new Map<string, { stat: string; hash: string }>();

  async function fingerprint(path: string, signal: AbortSignal) {
    const info = lstatSync(path);
    const stat = [info.dev, info.ino, info.size, info.mtimeMs].join(":");
    const saved = fingerprints.get(path);
    if (saved?.stat === stat) return saved.hash;
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
    const value = hash.digest("hex");
    fingerprints.set(path, { stat, hash: value });
    return value;
  }

  return async (media: MediaRecord, authorized: () => boolean, update: UpdateMedia, signal: AbortSignal,
    findCached?: FindCachedMedia, activity?: (phase: "voice" | "document") => void) => {
    if (media.status !== "pending") return media;
    const started = Date.now();
    const file = JSON.parse(media.descriptor) as TelegramAttachment;
    const current = { ...media };
    const requireAccess = () => {
      signal.throwIfAborted();
      return authorized();
    };
    if (!requireAccess()) return current;
    let failure: MediaProblem | undefined;
    try {
      const format = mediaFormat(file);
      if (!file.fileId || !file.uniqueId) throw new MediaProblem("unsupported");
      let bytes: Buffer;
      if (current.rawHash) {
        try { bytes = blob(workspace, current.rawHash, current.rawBytes, attachmentLimit); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          bytes = await download(file, signal, authorized);
          if (digest(bytes) !== current.rawHash) throw new Error("Telegram replacement bytes differ.");
          if (!requireAccess()) return current;
          store(workspace, bytes);
        }
      } else {
        bytes = await download(file, signal, authorized);
        if (!requireAccess()) return current;
        if (bytes.length > attachmentLimit) throw new MediaProblem("size");
        current.rawHash = store(workspace, bytes);
        current.rawBytes = bytes.length;
        if (!update(current)) return current;
      }
      if (!requireAccess()) return current;
      const useCache = (extractor: string) => {
        if (!requireAccess()) return true;
        const cached = findCached?.(current.rawHash!, extractor);
        if (!cached) return false;
        rendition(workspace, cached);
        current.renditionHash = cached.renditionHash;
        current.renditionBytes = cached.renditionBytes;
        current.extractor = extractor;
        current.status = "ready";
        current.elapsedMs = Date.now() - started;
        update(current);
        return true;
      };
      const scratch = mkdtempSync(join(workspace.host, "prepare-"));
      let content: unknown;
      let photo: string | undefined;
      let extractor: string;
      try {
        const input = join(scratch, "original");
        if (format.photo) {
          if (!bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) throw new MediaProblem("unreadable");
          const version = await command(tools.ffmpeg, ["-version"], scratch, signal);
          extractor = "JPEG normalization v1 / " + version.stdout.split("\n")[0];
          if (useCache(extractor)) return current;
          writeFileSync(input, bytes, { mode: 0o400 });
          const image = join(scratch, "photo.jpg");
          await command(tools.ffmpeg, ["-nostdin", "-v", "error", "-protocol_whitelist", "file", "-max_pixels", "16000000",
            "-f", "mjpeg", "-i", input, "-map_metadata", "-1", "-frames:v", "1", "-vf",
            "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease", "-q:v", "3", "-update", "1", image],
            scratch, signal);
          if (lstatSync(image).size > maxPhotoBytes) throw new MediaProblem("size");
          photo = readRegularFile(image, maxPhotoBytes).toString("base64");
          content = { limitation: "Normalized Telegram photo. Use the pixels and caption as scoped observations; identity, location and safe conditions require separate evidence." };
        } else if (format.audio) {
          if (!tools.model || !isAbsolute(tools.model) || !lstatSync(tools.model, { throwIfNoEntry: false })?.isFile()
            || !tools.whisper || !isAbsolute(tools.whisper) || !lstatSync(tools.whisper, { throwIfNoEntry: false })) {
            throw new MediaProblem("retry");
          }
          const ffmpeg = await command(tools.ffmpeg, ["-version"], scratch, signal);
          const cliHash = await fingerprint(tools.whisper, signal);
          const modelHash = await fingerprint(tools.model, signal);
          extractor = ["whisper.cpp full JSON v2 (" + format.audio + ", 16 kHz, language auto)", "CLI SHA-256 " + cliHash,
            "model SHA-256 " + modelHash, ffmpeg.stdout.split("\n")[0]].join(" / ").slice(0, 1000);
          if (useCache(extractor)) return current;
          writeFileSync(input, bytes, { mode: 0o400 });
          const wav = join(scratch, "clip.wav");
          const options = format.audio === "mov" ? ["-enable_drefs", "0"] : [];
          await command(tools.ffmpeg, ["-nostdin", "-v", "error", "-protocol_whitelist", "file", "-f", format.audio, ...options, "-i", input,
            "-map", "0:a:0", "-vn", "-sn", "-dn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le",
            "-t", String(maxAudioSeconds + 1), wav], scratch, signal);
          if (lstatSync(wav).size > maxAudioSeconds * 32_000 + 128) throw new MediaProblem("duration");
          if (!requireAccess()) return current;
          const transcript = join(scratch, "transcript");
          activity?.("voice");
          await command(tools.whisper, ["-m", tools.model, "-f", wav, "-l", "auto", "-ojf", "-of", transcript],
            scratch, signal, 120_000, tools.model);
          let result;
          try {
            result = whisperTranscript.parse(JSON.parse(decodeUtf8(readRegularFile(transcript + ".json", maxTranscriptBytes))));
          } catch { throw new MediaProblem("unreadable"); }
          if (!result.transcription.some((segment) => segment.text.trim())) throw new MediaProblem("unreadable");
          const segments = result.transcription.map(({ offsets, text, tokens }) => ({
            startMs: offsets.from, endMs: offsets.to, text,
            lowScoreFragments: tokens.filter((token) => token.p < 0.6 && /[\p{L}\p{N}]/u.test(token.text)
              && !token.text.startsWith("[_")).map((token) => token.text),
          }));
          content = { language: result.result.language, model: result.model.type, segments,
            limitation: "Machine transcript. Low decoder scores flag fragments for review. High scores do not verify names, times or route details." };
        } else if (format.document === "text") {
          if (bytes.length > maxTextBytes) throw new MediaProblem("size");
          extractor = "Node UTF-8 decoder (" + process.version + ")";
          if (useCache(extractor)) return current;
          activity?.("document");
          content = { sections: sections(text(bytes)) };
        } else if (format.document === "pdf") {
          if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new MediaProblem("unreadable");
          writeFileSync(input, bytes, { mode: 0o400 });
          const info = await command(tools.pdfInfo, [input], scratch, signal);
          const count = Number(/^Pages:\s+(\d+)/m.exec(info.stdout)?.[1]);
          if (!count || /^Encrypted:\s+yes/m.test(info.stdout)) throw new MediaProblem("unreadable");
          if (count > maxPdfPages) throw new MediaProblem("pages");
          const version = await command(tools.pdfToText, ["-v"], scratch, signal);
          extractor = version.stderr.split("\n")[0] || "Poppler pdftotext";
          if (useCache(extractor)) return current;
          activity?.("document");
          const output = await command(tools.pdfToText, ["-layout", "-enc", "UTF-8", input, "-"], scratch, signal);
          const pages = output.stdout.split("\f");
          if (pages.pop() !== "" || pages.length !== count || pages.every((page) => !page.trim())) throw new MediaProblem("unreadable");
          content = { pages: pages.map((page, index) => ({ page: index + 1, sections: sections(page), available: Boolean(page.trim()) })),
            limitation: "Text layer only. Blank pages, image-only regions and ambiguous table layout require a readable copy or clarification." };
        } else {
          if (!bytes.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4]))) throw new MediaProblem("unreadable");
          writeFileSync(input, bytes, { mode: 0o400 });
          await command(mediaPython, ["-I", "-c", checkDocxArchive, input], scratch, signal);
          const version = await command(tools.pandoc, ["--version"], scratch, signal);
          extractor = version.stdout.split("\n")[0];
          if (useCache(extractor)) return current;
          activity?.("document");
          const output = await command(tools.pandoc, ["--sandbox", "--from=docx", "--to=markdown", "--wrap=none", input], scratch, signal);
          content = { sections: sections(text(Buffer.from(output.stdout))),
            limitation: "Extracted document structure. Embedded images and unclear layout require a readable copy or clarification." };
        }
      } finally { rmSync(scratch, { recursive: true, force: true }); }
      if (!requireAccess()) return current;
      const derived = Buffer.from(JSON.stringify({ parentHash: current.rawHash, extractor, content, photo }));
      if (derived.length > maxRendition) throw new MediaProblem("size");
      current.renditionHash = store(workspace, derived);
      current.renditionBytes = derived.length;
      current.extractor = extractor;
      current.status = "ready";
    } catch (error) {
      if (!requireAccess()) return current;
      if (current.status === "ready") throw error;
      failure = error instanceof MediaProblem ? error
        : new MediaProblem(error instanceof MediaSizeError ? "size"
          : error instanceof TelegramError && [400, 404].includes(error.code) ? "expired" : "retry");
      current.status = failure.code === "retry" ? "failed" : "unavailable";
      current.error = failure.code;
    }
    if (!requireAccess()) return current;
    current.elapsedMs = Date.now() - started;
    update(current, failure && notices[failure.code]);
    return current;
  };
}
