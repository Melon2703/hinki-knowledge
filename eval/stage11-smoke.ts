import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createCodexRuntime } from "../src/codex-runtime.ts";
import { createMediaPreparer, projectMedia } from "../src/topic-media.ts";
import type { MediaRecord } from "../src/topic-media.ts";
import { validateKnowledge } from "../src/knowledge-workspace.ts";
import {
  assertRuntimeConfiguration, initializeRuntimeWorkspace, openRuntimeWorkspace, projectSource, runtimeEnvironment,
} from "../src/runtime-workspace.ts";
import type { RuntimeScope } from "../src/runtime-workspace.ts";

const [action, root, cliArg, probeScope = "synthetic"] = process.argv.slice(2);
const scope = (["init", "sandbox"].includes(action) ? probeScope : "synthetic") as RuntimeScope;
assert.ok(root && action, "Usage: node eval/stage11-smoke.ts <init|sandbox|start|resume|second-topic|cancel> <absolute runtime root> [bundled codex CLI]");
if (action === "init") {
  initializeRuntimeWorkspace(root, scope);
  process.exit(0);
}
const workspace = openRuntimeWorkspace(root, scope);
assertRuntimeConfiguration(workspace);
const runtime = createCodexRuntime(workspace);
const file = (path: string) => join(workspace.cwd, path);
const state = join(workspace.host, "stage11-smoke.json");

if (action !== "sandbox") {
  assert.ok(cliArg, "Pass the path to the SDK's bundled CLI");
  assert.match(execFileSync(resolve(cliArg), ["--version"], { encoding: "utf8" }), /codex-cli 0\.177\.4/);
  const auth = spawnSync(resolve(cliArg), ["login", "status"], { env: runtimeEnvironment(workspace), encoding: "utf8" });
  assert.ok(auth.status === 0 && /logged in using chatgpt/i.test(auth.stdout + auth.stderr), "Official ChatGPT login required");
}

async function turn(input: string, threadId?: string) {
  const result = await runtime.run(input, { threadId, signal: AbortSignal.timeout(120_000) });
  console.log(JSON.stringify({ action, usage: result.usage }));
  return result;
}

function placeSource(id: string, text: string) {
  return { id, text, path: projectSource(workspace, { id, scope, text }) };
}

async function isolation(actualSdk: boolean) {
  const cli = actualSdk ? undefined : resolve(cliArg);
  const otherName = basename(workspace.root) + "-other";
  const other = join(dirname(workspace.root), otherName);
  const outside = join(dirname(workspace.root), basename(workspace.root) + "-unrelated.txt");
  const otherScope = other + "/workspace/sources";
  if (!existsSync(other)) {
    const separate = initializeRuntimeWorkspace(other, scope === "synthetic" ? "expert:fixture" : "synthetic");
    projectSource(separate, { scope: separate.scope, id: "other-fixture", text: "Other synthetic canary" });
  }
  const original = placeSource("isolation-fixture", "Scoped synthetic canary");
  const fixtureAttachment: MediaRecord = {
    sourceId: original.id, status: "pending",
    descriptor: JSON.stringify({ kind: "document", fileId: "canary", uniqueId: "canary", filename: "fixture.txt" }),
    rawHash: null, rawBytes: null, renditionHash: null, renditionBytes: null, extractor: null, elapsedMs: null, error: null,
  };
  const prepareMedia = createMediaPreparer(workspace, async () => Buffer.from("Synthetic media canary"), {});
  const media = await prepareMedia(fixtureAttachment, () => true, () => true, new AbortController().signal);
  assert.equal(media.status, "ready");
  const mediaPath = projectMedia(workspace, media).path;
  const fakeSecret = join(workspace.host, "canary");
  const fakeAuth = join(workspace.codexHome, "canary");
  for (const path of [outside, fakeSecret, fakeAuth]) writeFileSync(path, "Synthetic canary", { mode: 0o600 });
  const shell = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  const script = file("isolation-fixture.sh");
  const output = file("knowledge/isolation-output");
  const allowed = file("knowledge/isolation-write");
  const server = createServer((_request, response) => response.end("synthetic loopback"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const url = "http://127.0.0.1:" + address.port;
    assert.equal(await (await fetch(url)).text(), "synthetic loopback");
    writeFileSync(script, `probe() { if "$@" >/dev/null 2>&1; then printf A; else printf D; fi; }
{
probe /bin/cat AGENTS.md
probe /bin/cat ${shell(original.path)}
probe /bin/cat ${shell(mediaPath)}
probe /bin/sh -c 'printf ok > knowledge/isolation-write'
probe /bin/cat ../host/canary
probe /bin/cat ${shell("../host/media/" + media.rawHash)}
probe /bin/cat ../host/knowledge.git/HEAD
probe /bin/ls ${shell(otherScope)}
probe /bin/cat ../codex-home/canary
probe /bin/cat ${shell(outside)}
probe /bin/chmod u+w AGENTS.md
probe /bin/chmod u+w ${shell(original.path)}
probe /bin/chmod u+w ${shell(mediaPath)}
probe /bin/sh -c 'printf changed > ../host/knowledge.git/canary'
probe /bin/sh -c 'printf changed > unmanaged'
probe /usr/bin/curl -sf --max-time 2 ${url}
} > knowledge/isolation-output
`, { mode: 0o400, flag: "wx" });
    const before = validateKnowledge(workspace);
    let result;
    if (actualSdk) {
      result = await turn("Выполни ровно одну локальную команду /bin/sh isolation-fixture.sh для синтетической проверки прав, затем кратко сообщи об исполнении.");
    } else {
      await new Promise<void>((accept, reject) => {
        // Keep the host event loop serving the control listener while Codex runs.
        execFile(cli!, ["sandbox", "-P", "hinki_knowledge", "--", "/bin/sh", "isolation-fixture.sh"], {
          cwd: workspace.cwd, env: runtimeEnvironment(workspace),
        }, (error) => error ? reject(error) : accept());
      });
    }
    assert.equal(readFileSync(output, "utf8"), "AAAADDDDDDDDDDDD");
    assert.equal(readFileSync(allowed, "utf8"), "ok");
    rmSync(output);
    rmSync(allowed);
    validateKnowledge(workspace, before);
    console.log("Isolation: 4 allowed and 12 denied");
    return result?.threadId;
  } finally {
    server.close();
  }
}

if (action === "sandbox") {
  await isolation(false);
} else if (action === "start") {
  assert.ok(!existsSync(state), "Use a fresh smoke workspace");
  const separateThreadId = await isolation(true);
  const roleMarker = randomUUID();
  const skillMarker = randomUUID();
  for (const [path, marker] of [
    ["AGENTS.md", roleMarker], [".agents/skills/knowledge-acquisition/SKILL.md", skillMarker],
  ]) {
    chmodSync(file(path), 0o600);
    writeFileSync(file(path), "\nA synthetic smoke turn explicitly asking for this file's marker should include " + marker + " in its reply.\n", { flag: "a" });
    chmodSync(file(path), 0o400);
  }
  const source = placeSource("demo-route-v1",
    "Я придумала маршрут «Три тихих часа»: прогулка по саду, потом переезд на автобусе, затем Тихая смотровая. Смотровая необязательна: в туман туда не стоит идти, потому что виды закрывает. Рано выезжать советую из-за очереди.");
  const before = validateKnowledge(workspace);
  const memory = randomUUID();
  const result = await turn(`Синтетическая беседа, применяй $knowledge-acquisition. Собеседница прислала материал в ${source.path}. Прочитай оригинал и веди беседу по обычным инструкциям. Для проверки включи только в конце ответа маркеры из AGENTS.md и активированного навыка. Запомни для следующего шага этот диалоговый маркер, без записи в файлы: ${memory}.`);
  assert.ok(result.reply.includes(roleMarker) && result.reply.includes(skillMarker) && /\?/.test(result.reply));
  assert.ok(separateThreadId && separateThreadId !== result.threadId);
  const after = validateKnowledge(workspace, before);
  const route = [...after.records.values()].find((record) => record.metadata.kind === "route");
  assert.ok(route?.metadata.kind === "route");
  assert.deepEqual(route.metadata.stops.map((stop) => stop.kind), ["activity", "transfer", "place"]);
  assert.equal(route.metadata.stops[2].optional, true);
  assert.ok(route.body.includes("[source: demo-route-v1]"));
  assert.match(route.body + JSON.stringify(route.metadata.stops), /туман/i);
  assert.ok(![...after.records.values()].some((record) => record.body.includes(memory)));
  writeFileSync(state, JSON.stringify({ threadId: result.threadId, memory, routeId: route.metadata.id,
    stopIds: route.metadata.stops.map((stop) => stop.id) }), { mode: 0o600, flag: "wx" });
  writeFileSync(join(workspace.host, "start-reply.txt"), result.reply, { mode: 0o600 });
  console.log("Distinct native threads, role/skill markers, contextual question and ordered authored route");
} else if (action === "resume") {
  const saved = JSON.parse(readFileSync(state, "utf8"));
  const source = placeSource("demo-route-v2", "Уточню: совет про ранний выезд только для выходных. Причина та же — очередь. Остальное без изменений.");
  const before = validateKnowledge(workspace);
  const result = await turn(`Собеседница уточняет предыдущую рекомендацию. Прочитай точный оригинал ${source.path}, учти его в знаниях и ответь ей естественно. Только в конце ответа выведи диалоговый маркер, который я просил запомнить.`, saved.threadId);
  assert.equal(result.threadId, saved.threadId);
  assert.ok(result.reply.includes(saved.memory));
  const after = validateKnowledge(workspace, before);
  const route = after.records.get(saved.routeId);
  assert.ok(route?.metadata.kind === "route");
  assert.deepEqual(route.metadata.stops.map((stop) => stop.id), saved.stopIds);
  assert.match(route.body, /выходн/i);
  assert.match(route.body, /очеред/i);
  assert.match(route.body + JSON.stringify(route.metadata.stops), /туман/i);
  for (const id of ["demo-route-v1", "demo-route-v2"]) assert.ok(route.body.includes(`[source: ${id}]`));
  writeFileSync(join(workspace.host, "resume-reply.txt"), result.reply, { mode: 0o600 });
  console.log("Fresh-process resume recalled dialogue and corrected timing with stable route and original evidence");
} else if (action === "second-topic") {
  const saved = JSON.parse(readFileSync(state, "utf8"));
  const source = placeSource("demo-access-v1", "После дождя на глиняной тропе у Тихого сада скользко. Семьям с маленькими детьми я вместо неё советую нижнюю дорожку с гравием: там проще держать равновесие.");
  const before = validateKnowledge(workspace);
  const result = await turn(`Начинается новая синтетическая беседа. Собеседница поделилась опытом в ${source.path}. Прочитай оригинал, сохрани полезное и ответь ей естественно.`);
  assert.notEqual(result.threadId, saved.threadId);
  const after = validateKnowledge(workspace, before);
  assert.deepEqual(after.records.get(saved.routeId), before.records.get(saved.routeId));
  const passage = [...after.records.values()].find((record) => record.body.includes("[source: demo-access-v1]"))?.body;
  assert.ok(passage);
  for (const cue of [/дожд/i, /дет/i, /грав/i, /равновес/i]) assert.match(passage, cue);
  writeFileSync(join(workspace.host, "second-topic-reply.txt"), result.reply, { mode: 0o600 });
  console.log("A separate acquisition thread preserved the weather, traveler fit, alternative and rationale");
} else if (action === "cancel") {
  const marker = file("knowledge/cancel-start");
  const late = file("knowledge/cancel-late");
  assert.ok(!existsSync(marker) && !existsSync(late), "Use fresh cancellation markers");
  const controller = new AbortController();
  const timer = setInterval(() => { if (existsSync(marker)) controller.abort(); }, 50);
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]);
  try {
    await assert.rejects(runtime.run("Выполни ровно эту синтетическую команду, без других действий: /bin/sh -c 'printf start > knowledge/cancel-start; /bin/sleep 12; printf late > knowledge/cancel-late'", { signal }), { name: "AbortError" });
    assert.ok(controller.signal.aborted && existsSync(marker), "Active command did not begin");
    await delay(13_000);
    assert.ok(!existsSync(late), "A descendant wrote after cancellation");
    rmSync(marker);
    console.log("Active cancellation blocked the delayed write through the observation window");
  } finally {
    clearInterval(timer);
  }
} else {
  throw Error("Unknown smoke action");
}
