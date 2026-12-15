import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Input, ThreadEvent, ThreadOptions, Usage } from "@openai/codex-sdk";
import { CodexTurnError, createCodexRuntime, knowledgeCodexSettings, resolveCodexSettings } from "../src/codex-runtime.ts";
import { codexProcessTable, possibleCodexWriters } from "../src/codex-writer-exit.ts";
import { initializeRuntimeWorkspace, type RuntimeWorkspace } from "../src/runtime-workspace.ts";

const usage: Usage = {
  input_tokens: 11, cached_input_tokens: 2, cache_write_input_tokens: 3, output_tokens: 4, reasoning_output_tokens: 1,
};
const started: ThreadEvent = { type: "thread.started", thread_id: "native-a" };
const completed: ThreadEvent = { type: "turn.completed", usage };
const reply: ThreadEvent = {
  type: "item.completed", item: { type: "agent_message", id: "r", phase: "final_answer", text: "Уточню по маршруту." },
};
const workspace = { cwd: "/private/synthetic/workspace" } as RuntimeWorkspace;

function harness(read: (signal?: AbortSignal) => AsyncIterable<ThreadEvent>, settings?: ReturnType<typeof resolveCodexSettings>, expected: Input = "synthetic turn") {
  const calls: { id?: string; options: ThreadOptions }[] = [];
  const thread = {
    async runStreamed(input: Input, { signal }: { signal?: AbortSignal }) {
      assert.deepEqual(input, expected);
      return { events: read(signal) };
    },
  };
  const runtime = createCodexRuntime(workspace, settings, {
    startThread(options) {
      calls.push({ options });
      return thread;
    },
    resumeThread(id, options) {
      calls.push({ id, options });
      return thread;
    },
  });
  return { calls, run: (options?: Parameters<typeof runtime.run>[1]) => runtime.run("synthetic turn", options) };
}

function emitting(...events: ThreadEvent[]) {
  return async function* () { yield* events; };
}

test("maps the pinned SDK stream and uses native start and resume with restricted options", async () => {
  const commentary: ThreadEvent = {
    type: "item.completed", item: { type: "agent_message", id: "c", phase: "commentary", text: "Tool status" },
  };
  const { run, calls } = harness(emitting(started, { type: "turn.started" }, reply, commentary, completed));
  const expected = { threadId: "native-a", reply: "Уточню по маршруту.", usage };
  assert.deepEqual(await run(), expected);
  assert.deepEqual(await run({ threadId: "native-a" }), expected);
  assert.deepEqual(calls.map(({ id }) => id), [undefined, "native-a"]);
  assert.deepEqual(calls[0].options, {
    workingDirectory: workspace.cwd, skipGitRepoCheck: true, approvalPolicy: "never", webSearchMode: "disabled",
    ...knowledgeCodexSettings,
  });
});

test("validates operator settings and passes the same selected model and effort to start and resume", async () => {
  assert.deepEqual(resolveCodexSettings(), knowledgeCodexSettings);
  assert.throws(() => resolveCodexSettings("--model"), /Invalid Codex model/);
  assert.throws(() => resolveCodexSettings(undefined, "auto"), /Invalid Codex model/);
  const settings = resolveCodexSettings("gpt-6-luna", "low");
  const { run, calls } = harness(emitting(started, reply, completed), settings);
  await run();
  await run({ threadId: "native-a" });
  for (const { options } of calls) {
    assert.equal(options.model, "gpt-6-luna");
    assert.equal(options.modelReasoningEffort, "low");
  }
});

test("rejects incomplete, failed and mismatched SDK turns and records the candidate identity", async () => {
  const cases: ThreadEvent[][] = [
    [started, reply],
    [started, completed],
    [started, reply, completed, { type: "error", message: "private diagnostic" }],
    [started, { type: "turn.failed", error: { message: "private diagnostic" } }],
  ];
  for (const events of cases) {
    await assert.rejects(harness(emitting(...events)).run(), (error: CodexTurnError) => {
      assert.equal(error.candidateThreadId, "native-a");
      assert.doesNotMatch(error.message, /private diagnostic/);
      return true;
    });
  }
  await assert.rejects(harness(emitting(started, reply, completed)).run({ threadId: "native-b" }), /unexpected thread ID/);
  await assert.rejects(harness(async function* () {
    yield* [started, reply, completed];
    throw Error("CLI exited with nonzero status");
  }).run(), /did not exit cleanly/);
});

test("opt-in diagnostics report completed tool item categories only", async () => {
  const item = { type: "command_execution", id: "tool", command: "private command",
    aggregated_output: "private output", status: "completed" } as const;
  const { run } = harness(emitting(started, { type: "item.started", item },
    { type: "item.completed", item }, reply, completed));
  const seen: string[] = [];
  await run({ onToolItemCompleted: (type) => seen.push(type) });
  assert.deepEqual(seen, ["command_execution"]);
});

test("hosted web search requires explicit dispatch authorization and preserves provider fields", async () => {
  const item = { type: "web_search", id: "hosted", query: "public fixture",
    action: { type: "search" }, results: [] } as const;
  const { run, calls } = harness(emitting(started, { type: "item.completed", item }, reply, completed));
  const seen: unknown[] = [];
  const onHostedWebItem = (value: unknown) => seen.push(value);
  const client = {
    startThread(options: ThreadOptions) {
      calls.push({ options });
      return { async runStreamed() {
        return { events: emitting(started, { type: "item.started", item }, { type: "item.completed", item }, reply, completed)() };
      } };
    },
    resumeThread() { return assert.fail("Unexpected resume."); },
  };
  await run();
  await createCodexRuntime({ ...workspace, scope: "synthetic" }, undefined, client)
    .run("synthetic turn", { onHostedWebItem, authorizeHostedWeb: () => true });
  assert.deepEqual(seen, [item]);
  assert.deepEqual(calls.map(({ options }) => options.webSearchMode), ["disabled", "live"]);
  assert.equal(calls[1].options.approvalPolicy, "never");
  const expert = createCodexRuntime({ ...workspace, scope: "expert:fixture" }, undefined, client);
  await assert.rejects(expert.run("expert turn", { onHostedWebItem }), /not authorized/);
  await assert.rejects(expert.run("expert turn", { onHostedWebItem, authorizeHostedWeb: () => false }), /not authorized/);
  assert.equal(calls.length, 2);
  const activity: boolean[] = [];
  await expert.run("expert turn", { onHostedWebItem, authorizeHostedWeb: () => true,
    onWebActivity: (running) => activity.push(running) });
  assert.equal(calls[2].options.webSearchMode, "live");
  assert.deepEqual(seen, [item, item]);
  assert.deepEqual(activity, [true, false]);
});

test("forwards active cancellation and refuses an aborted turn even if a terminal event arrives", async () => {
  const controller = new AbortController();
  const { run, calls } = harness(async function* (signal) {
    assert.equal(signal, controller.signal);
    yield started;
    controller.abort();
    yield* [reply, completed];
  });
  await assert.rejects(run({ signal: controller.signal }), { name: "AbortError", candidateThreadId: "native-a" });
  await assert.rejects(run({ signal: controller.signal }), { name: "AbortError" });
  assert.equal(calls.length, 1);
});

test("the writer check treats reparented processes and reused PIDs as ambiguous", () => {
  const before = new Map([
    [1, { parent: 0, started: "old" }],
    [20, { parent: 1, started: "old" }],
    [25, { parent: 1, started: "old" }],
  ]);
  const stopped = new Map(before).set(30, { parent: 25, started: "new" });
  assert.equal(possibleCodexWriters(before, stopped, 20), false);
  assert.equal(possibleCodexWriters(before, new Map(stopped).set(35, { parent: 20, started: "new" }), 20), true);
  assert.equal(possibleCodexWriters(before, new Map(stopped).set(25, { parent: 1, started: "new" }), 20), true);
  assert.equal(possibleCodexWriters(before, new Map(stopped).set(35, { parent: 1, started: "new" }), 20), true);
  assert.equal(possibleCodexWriters(before, new Map(stopped).set(35, { parent: 99, started: "new" }), 20), true);
});

test("the pinned SDK abort waits for verified writer exit, including a detached descendant", { timeout: 16_000 }, async (t) => {
  if (!await codexProcessTable()) return t.skip("Darwin process table is unavailable in this environment.");
  const dir = mkdtempSync(join(tmpdir(), "hinki-sdk-abort-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const runtime = initializeRuntimeWorkspace(join(dir, "runtime"), "synthetic");
  for (const descendantMs of [900, 15_000]) {
    const executable = join(dir, `fixture-${descendantMs}`);
    const pidFile = executable + ".pid";
    writeFileSync(executable, `#!${process.execPath}
const child = require("node:child_process").spawn(process.execPath, ["-e",
  "setTimeout(() => {}, ${descendantMs})"], { detached: true, stdio: "ignore" });
child.unref();
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
process.on("SIGTERM", () => {
  fs.closeSync(1);
  fs.closeSync(2);
  setTimeout(() => process.exit(1), 250);
});
console.log(JSON.stringify({type: "thread.started", thread_id: String(process.pid)}));
`, { mode: 0o700 });
    const controller = new AbortController();
    const expectedStopped = descendantMs < 1_000;
    let cliPid: number | undefined;
    let descendantPid: number | undefined;
    try {
      await assert.rejects(createCodexRuntime(runtime, undefined, undefined, executable).run("synthetic turn", {
        signal: controller.signal,
        authorizeHostedWeb: () => true,
        onHostedWebItem: () => assert.fail("Unexpected hosted search"),
        onThreadStarted(id) {
          cliPid = Number(id);
          descendantPid = Number(readFileSync(pidFile, "utf8"));
          controller.abort();
        },
      }), { name: "AbortError", processExitedCleanly: expectedStopped });
      assert.ok(cliPid && descendantPid);
      assert.throws(() => process.kill(cliPid!, 0), { code: "ESRCH" });
      if (expectedStopped) assert.throws(() => process.kill(descendantPid!, 0), { code: "ESRCH" });
      else assert.equal(process.kill(descendantPid, 0), true);
    } finally {
      if (descendantPid) {
        try { process.kill(descendantPid, "SIGKILL"); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
      }
    }
  }
});

test("passes only the scoped current photo paths as native image inputs", async () => {
  const path = "/private/synthetic/workspace/media/" + "a".repeat(64) + ".jpg";
  const { run } = harness(emitting(started, reply, completed), undefined,
    [{ type: "text", text: "synthetic turn" }, { type: "local_image", path }]);
  await run({ images: [path] });
  await assert.rejects(run({ images: ["/private/unrelated.jpg"] }), /approved media projection/);
});
