import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Usage } from "@openai/codex-sdk";
import { createCodexRuntime, knowledgeCodexSettings } from "../src/codex-runtime.ts";
import type { CodexToolItem } from "../src/codex-runtime.ts";
import { openRuntimeWorkspace, readProjectedSource, runtimeEnvironment } from "../src/runtime-workspace.ts";
import { privateTopicUpdate } from "../src/telegram.ts";
import { openTopicState } from "../src/topic-state.ts";
import { topicPromptVersion, withTopicWorker } from "../src/topic-worker.ts";

const turns = [
  [10, "В Тихом саду лучше утром, пока нет очереди. После дождя глиняная тропа скользкая."],
  [20, "Для своего маршрута «Утро в саду» я бы включила Тихий сад первой остановкой, а потом поехала на автобусе к смотровой."],
  [10, "Уточню: очередь бывает только по выходным. Про скользкую тропу всё верно."],
  [20, "Что теперь учесть в маршруте у Тихого сада?"],
  [10, "Спасибо!"],
  [30, "Мой маршрут «Суббота в долине»: к 8:30 на рынок за хлебом, затем в 9:10 на маршрутке до старого моста, пешком через мост к мельнице, оттуда на короткую тропу к водопаду (только если сухо), потом обед в деревне, после обеда мастерская керамики, если открыта, и в 17:00 обратный автобус от школы. У мельницы два поворота, не помню, какой ведёт к тропе. Через мост я бы прошла и без водопада."],
] as const;

const usageKeys = [
  "input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens", "reasoning_output_tokens",
] as const;

function hasUsage(usage: Usage) {
  return usageKeys.some((key) => usage[key] > 0);
}

export function usageDelta(current: Usage, sameThreadPrevious?: Usage) {
  const delta = { ...current };
  for (const key of usageKeys) {
    delta[key] -= sameThreadPrevious?.[key] ?? 0;
    assert(Number.isSafeInteger(delta[key]) && delta[key] >= 0, "Unusable cumulative Codex usage");
  }
  assert(delta.cached_input_tokens <= delta.input_tokens && delta.reasoning_output_tokens <= delta.output_tokens,
    "Unusable Codex usage breakdown");
  return {
    ...delta,
    noncachedInput: delta.input_tokens - delta.cached_input_tokens,
    inputPlusOutput: delta.input_tokens + delta.output_tokens,
  };
}

async function main() {
  const [phase, root, cli, modelArg = knowledgeCodexSettings.model,
    effortArg = knowledgeCodexSettings.modelReasoningEffort, contextArg = "file"] = process.argv.slice(2);
  const bounds = phase === "first" ? [0, 2] : phase === "resume" ? [2, 5] : phase === "holdout" ? [5, 6] : undefined;
  const { model, modelReasoningEffort } = knowledgeCodexSettings;
  if (!bounds || !root || !cli?.startsWith("/") || modelArg !== model || effortArg !== modelReasoningEffort
    || !["file", "inline"].includes(contextArg)) {
    throw new Error("Usage: node eval/stage14-benchmark.ts <first|resume|holdout> <runtime> <absolute pinned CLI> [gpt-6.2-sol medium [file|inline]]");
  }
  const workspace = openRuntimeWorkspace(root, "synthetic");
  const env = runtimeEnvironment(workspace);
  const version = spawnSync(cli, ["--version"], { env, encoding: "utf8" });
  const login = spawnSync(cli, ["login", "status"], { env, encoding: "utf8" });
  if (version.status !== 0 || !/^codex-cli 0\.177\.4\s*$/.test(version.stdout)
    || login.status !== 0 || !/logged in using chatgpt/i.test(login.stdout + login.stderr)) {
    throw new Error("The pinned Codex CLI 0.177.4 and isolated official ChatGPT login are required.");
  }

  const date = 1_735_689_600;
  const botId = 7;
  const authorId = 42;
  const grantId = "stage14-benchmark";
  const inlineContext = contextArg === "inline";
  const runtimeKey = ["codex-sdk-0.177.4", modelArg, effortArg, contextArg, topicPromptVersion].join(":");
  const path = join(workspace.host, "stage14-benchmark.sqlite");
  const state = openTopicState(path, {
    botId, grantFor: (id) => id === authorId ? { id: grantId, from: date * 1000, classification: "authorized-test" } : undefined,
  });
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = () => db.prepare([
      "SELECT t.id, t.sessionId, p.threadId AS lane, t.finalRevision, e.base, e.expectedThread,",
      "e.runtimeKey, e.status, e.attempt, json_extract(e.preparedJson, '$.usage') AS usage,",
      "(SELECT count(*) FROM topic_outbox o WHERE o.turnId = t.id AND o.state = 'sent') AS sent,",
      "(SELECT count(*) FROM topic_turn_inputs i WHERE i.turnId = t.id) AS batch",
      "FROM topic_turns t JOIN topics p ON p.id = t.topicId LEFT JOIN topic_execution e ON e.turnId = t.id",
      "ORDER BY t.rowid",
    ].join(" ")).all();
    const [start, stop] = bounds;
    const prior = rows();
    assert(prior.length === start && readdirSync(workspace.sources).length === start
      && prior.every((row) => row.status === "completed" && row.runtimeKey === runtimeKey && row.sent),
      "Use a fresh workspace or resume at the documented phase boundary with the same settings.");
    console.log(JSON.stringify({ phase, version: "0.177.4", requestedModel: model,
      requestedEffort: modelReasoningEffort, context: contextArg, contextVersion: topicPromptVersion }));

    const native = createCodexRuntime(workspace);
    const toolItems: Record<CodexToolItem, number> = { command_execution: 0, file_change: 0, mcp_tool_call: 0, web_search: 0 };
    let sdkMs = 0;
    const runtime = {
      async run(...[input, options]: Parameters<typeof native.run>) {
        const start = performance.now();
        try {
          return await native.run(input, { ...options, onToolItemCompleted: (type) => toolItems[type]++ });
        } finally {
          sdkMs = performance.now() - start;
        }
      },
    };
    await withTopicWorker({ workspace, state, runtime, authorId, grantId, runtimeKey, inlineContext }, async (worker) => {
      for (let index = start; index < stop; index++) {
        const [lane, text] = turns[index];
        const messageId = 100 + index;
        const message = {
          chat: { type: "private", id: authorId }, from: { id: authorId, is_bot: false },
          date: date + index, is_topic_message: true, message_thread_id: lane,
        };
        if (index < 2 || index === 5) {
          const service = privateTopicUpdate({ update_id: lane, message: {
            ...message, message_id: lane, forum_topic_created: { name: index === 0 ? "A" : index === 1 ? "B" : "C" },
          } });
          assert(service?.kind === "service");
          state.accept(service);
        }
        const event = privateTopicUpdate({ update_id: messageId, message: { ...message, message_id: messageId, text } });
        assert(event?.kind === "message");
        const id = state.accept(event);
        assert(id);
        const queued = performance.now();
        sdkMs = 0;
        for (const type of Object.keys(toolItems) as CodexToolItem[]) toolItems[type] = 0;
        const started = performance.now();
        try {
          await worker.runNext(AbortSignal.timeout(180_000));
        } catch {
          console.log(JSON.stringify({ turn: index + 1, status: "worker-paused", sdkMs: Math.round(sdkMs), toolItems }));
          throw new Error("Worker paused. Inspect the disposable host state before attempting recovery.");
        }
        const workerMs = performance.now() - started;
        const all = rows();
        const row = all.at(-1);
        assert(row?.id === id);
        if (row.status !== "completed") {
          console.log(JSON.stringify({ turn: index + 1, status: row.status, attempt: row.attempt,
            sdkMs: Math.round(sdkMs), workerMs: Math.round(workerMs), toolItems }));
          throw new Error("The trajectory did not complete its first attempt. Stop this sample.");
        }
        const earlier = all.slice(0, -1);
        const sameTopic = earlier.findLast((old) => old.lane === lane);
        assert(row.sessionId && (!sameTopic || row.sessionId === sameTopic.sessionId)
          && row.expectedThread === (sameTopic?.sessionId ?? null)
          && earlier.every((old) => old.lane === lane || old.sessionId !== row.sessionId),
        "Native session continuity or topic separation failed.");
        assert(state.turnInputs(id)[0]?.source.text === text && readProjectedSource(workspace, id) === text,
          "Original text was altered.");
        const reported: Usage = JSON.parse(String(row.usage));
        const previous: Usage | undefined = sameTopic && JSON.parse(String(sameTopic.usage));
        const delta = hasUsage(reported) && (!previous || hasUsage(previous)) ? usageDelta(reported, previous) : null;
        let delivered = 0;
        const transport = {
          async replyToTopic(destination: { chatId: number; threadId: number | null }) {
            if (destination.threadId !== lane || destination.chatId !== authorId) {
              throw new Error("Synthetic reply routed incorrectly.");
            }
            return 1000 + 20 * index + ++delivered;
          },
        };
        while (await worker.deliverNext(transport, AbortSignal.timeout(5000))) { /* drain the durable outbox */ }
        assert(delivered > 0 && rows().at(-1)?.sent === delivered, "Synthetic outbox delivery failed.");
        console.log(JSON.stringify({ turn: index + 1, status: row.status, resumed: !!sameTopic,
          queueToDispatchMs: Math.round(started - queued), sdkMs: Math.round(sdkMs), hostWorkerMs: Math.round(workerMs - sdkMs),
          wallMs: Math.round(performance.now() - queued), batch: row.batch, attempt: row.attempt, delivered,
          changed: row.base !== row.finalRevision, toolItems, reported, delta }));
        assert(index !== 4 || row.base === row.finalRevision, "The ordinary thanks turn changed knowledge.");
      }
    });
  } finally {
    db.close();
    state.close();
  }
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    // Unexpected error messages can contain native output or contributor text.
    const message = error instanceof Error ? error.message : "";
    if (/^(Usage:|The pinned|Use a fresh|Worker paused|The trajectory did not complete)/.test(message)) console.error(message);
    else console.error("Stage 1.4 trajectory failed. Inspect only the synthetic workspace and host state.");
    process.exitCode = 1;
  });
}
