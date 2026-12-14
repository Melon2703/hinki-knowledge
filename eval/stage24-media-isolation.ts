import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { mediaExecutableFiles, mediaPython, mediaSandboxProfile } from "../src/media-sandbox.ts";
import { initializeRuntimeWorkspace, runtimeEnvironment } from "../src/runtime-workspace.ts";
import { createMediaPreparer, projectMedia } from "../src/topic-media.ts";
import type { MediaRecord } from "../src/topic-media.ts";

const [ffmpeg, whisper, model, pdfToText, pandoc, codex] = process.argv.slice(2);
const directory = mkdtempSync(join(realpathSync(tmpdir()), "hinki-media-isolation-"));
const server = createServer((_req, res) => res.end("local canary"));
const run = promisify(execFile);
try {
  const workspace = initializeRuntimeWorkspace(join(directory, "runtime"), "synthetic");
  const scratch = mkdtempSync(join(workspace.host, "prepare-"));
  const inside = join(scratch, "fixture");
  const outside = join(directory, "unrelated");
  const sibling = join(workspace.host, "another-preparation");
  const linked = join(scratch, "link");
  const fixture = "Private synthetic canary";
  for (const path of [inside, outside, sibling]) writeFileSync(path, fixture, { mode: 0o600 });
  symlinkSync(outside, linked);
  async function restricted(tool: string, args: string[], modelPath?: string) {
    const paths = mediaExecutableFiles(tool);
    return run("/usr/bin/sandbox-exec", ["-p", mediaSandboxProfile(paths, scratch, modelPath), paths.executable, ...args], {
      cwd: scratch, env: { PATH: "/usr/bin:/bin", HOME: scratch, TMPDIR: scratch }, timeout: 10_000,
    });
  }
  assert.equal((await restricted("/bin/cat", [inside])).stdout, fixture);
  for (const path of [outside, sibling, linked]) await assert.rejects(restricted("/bin/cat", [path]), /not permitted|Permission denied/);
  assert.equal((await restricted("/bin/cat", [outside], outside)).stdout, fixture);
  await assert.rejects(restricted("/bin/sh", ["-c", "/bin/cat \"$1\"", "probe", inside]), /not permitted|Permission denied/);
  await assert.rejects(restricted("/usr/bin/touch", [join(directory, "unauthorized-write")]), /not permitted|Permission denied/);
  await restricted("/usr/bin/touch", [join(scratch, "authorized-write")]);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = "http://127.0.0.1:" + address.port;
  assert.equal(await (await fetch(url)).text(), "local canary");
  await assert.rejects(restricted("/usr/bin/curl", ["-fsS", "--max-time", "2", url]));
  await restricted(mediaPython, ["-I", "-c", "import zipfile, pathlib"]);
  if (pdfToText) await restricted(pdfToText, ["-v"]);
  if (pandoc) await restricted(pandoc, ["--version"]);
  if (ffmpeg) {
    if (whisper && model) {
      const wave = join(scratch, "silence.wav");
      await restricted(ffmpeg, ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", "1", wave]);
      const output = join(scratch, "silence");
      const { stderr } = await restricted(whisper, ["-m", model, "-f", wave, "-l", "ru", "-oj", "-of", output], model);
      assert.match(stderr, /whisper_model_load/);
      assert.ok(JSON.parse(readFileSync(output + ".json", "utf8")).model.type);
    }
    const jpeg = join(scratch, "fixture.jpg");
    const generated = spawnSync(ffmpeg, ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=red:s=64x40",
      "-frames:v", "1", "-update", "1", jpeg], { encoding: "utf8", timeout: 10_000 });
    assert.equal(generated.status, 0, generated.stderr);
    const pending: MediaRecord = {
      sourceId: "photo-canary", status: "pending",
      descriptor: JSON.stringify({ kind: "photo", fileId: "photo", uniqueId: "photo" }),
      rawHash: null, rawBytes: null, renditionHash: null, renditionBytes: null, extractor: null, elapsedMs: null, error: null,
    };
    const prepare = createMediaPreparer(workspace, async () => readFileSync(jpeg), { ffmpeg });
    const record = await prepare(pending, () => true, () => true, AbortSignal.timeout(25_000));
    assert.equal(record.status, "ready", record.error ?? undefined);
    const { path, imagePath } = projectMedia(workspace, record);
    assert.ok(imagePath);
    assert.match(imagePath, /^media\/[a-f\d]+\.jpg$/);
    const metadata = JSON.parse(readFileSync(join(workspace.cwd, path), "utf8"));
    assert.equal(metadata.image.type, "image/jpeg");
    assert.equal(metadata.photo, undefined);
    if (codex) {
      const options = { cwd: workspace.cwd, env: runtimeEnvironment(workspace), timeout: 10_000, encoding: "buffer" as const };
      const sandbox = ["sandbox", "-P", "hinki_knowledge", "--"];
      const displayed = await run(codex, [...sandbox, "/bin/cat", imagePath], options);
      assert.deepEqual(displayed.stdout, readFileSync(join(workspace.cwd, imagePath)));
      await assert.rejects(run(codex, [...sandbox, "/bin/chmod", "u+w", imagePath], options));
    }
  }
  console.log("PASS: scratch, tool compatibility, photo normalization, and private-file, subprocess, write and loopback denial");
} finally {
  server.close();
  rmSync(directory, { recursive: true, force: true });
}
