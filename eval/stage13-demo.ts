import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { createCodexRuntime, resolveCodexSettings } from "../src/codex-runtime.ts";
import { initializeRuntimeWorkspace, openRuntimeWorkspace, runtimeEnvironment } from "../src/runtime-workspace.ts";
import { isTelegramId, privateTopicUpdate, TelegramError, telegramClient } from "../src/telegram.ts";
import { pollTopicIntake } from "../src/topic-bot.ts";
import { openTopicState } from "../src/topic-state.ts";
import { topicPromptVersion, withTopicWorker } from "../src/topic-worker.ts";
import { reserveBot, withServiceLease } from "../src/topic-service.ts";

async function main() {
  const [action, root, argument, role] = process.argv.slice(2);
  if (!root) throw new Error("Usage: node eval/stage13-demo.ts <init|auth|serve|inspect|recover-running|retry|invite:create|invite:list|invite:revoke|access:revoke> <absolute runtime root> [argument]");
  if (action === "init") {
    initializeRuntimeWorkspace(root, "synthetic");
    return;
  }
  const workspace = openRuntimeWorkspace(root, "synthetic", true);
  const path = join(workspace.host, "stage13-topics.sqlite");
  if (action?.startsWith("invite:") || action === "access:revoke") {
    const token = process.env.HINKI_STAGE13_TEST_BOT_TOKEN;
    const botId = Number(process.env.HINKI_STAGE13_TEST_BOT_ID);
    if (!isTelegramId(botId)) throw new Error("Configure the disposable bot ID.");
    process.umask(0o077);
    const state = openTopicState(path, { botId, grantFor: () => undefined });
    try {
      switch (action) {
        case "invite:create": {
          if (argument !== "--role" || role !== "expert" || !token?.startsWith(botId + ":")
            || !/^[0-9]+:[a-zA-Z0-9_-]+$/.test(token)) {
            throw new Error("Set the token for the authorized disposable bot and pass --role expert.");
          }
          const identity = await telegramClient(token).getMe(AbortSignal.timeout(10_000));
          if (identity.id !== botId) throw new Error("Configure the disposable bot ID to match getMe.");
          const invite = state.enrollment.create(identity.username);
          console.log(invite.id);
          console.log(invite.link);
          break;
        }
        case "invite:list":
          console.table(state.enrollment.list());
          break;
        case "invite:revoke":
          if (!argument || !state.enrollment.revoke(argument)) throw new Error("No unused invite found.");
          break;
        case "access:revoke":
          if (!argument || !state.enrollment.revokeAccess(argument)) throw new Error("No enrolled access found.");
          break;
        default:
          throw new Error("Unknown Stage 2.1 operator command.");
      }
    } finally {
      state.close();
    }
    return;
  }
  if (action === "inspect") {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      console.table(db.prepare(`
        SELECT t.id AS turn, p.threadId AS lane, e.status, e.attempt, e.base, t.finalRevision AS final,
          CASE WHEN t.sessionId IS NULL THEN NULL ELSE dense_rank() OVER (ORDER BY t.sessionId) END AS session,
          json_extract(e.preparedJson, '$.usage.input_tokens') AS inputTokens,
          json_extract(e.preparedJson, '$.usage.output_tokens') AS outputTokens,
          (SELECT count(*) FROM topic_turn_inputs i WHERE i.turnId = t.id) AS batchSize,
          (SELECT count(*) FROM topic_outbox o WHERE o.turnId = t.id AND o.state = 'sent') AS sent,
          (SELECT count(*) FROM topic_outbox o WHERE o.turnId = t.id AND o.uncertain = 1) AS uncertain
        FROM topic_turns t JOIN topics p ON p.id = t.topicId LEFT JOIN topic_execution e ON e.turnId = t.id
        ORDER BY t.rowid
      `).all());
    } finally {
      db.close();
    }
    return;
  }
  if (action === "auth" || action === "serve") {
    if (!argument) throw new Error("Pass the absolute path of the SDK's bundled Codex CLI.");
    const env = runtimeEnvironment(workspace);
    const cli = resolve(argument);
    const version = spawnSync(cli, ["--version"], { env, encoding: "utf8" });
    if (version.status !== 0 || !/^codex-cli 0\.177\.4\s*$/.test(version.stdout)) {
      throw new Error("The pinned Codex CLI 0.177.4 is required.");
    }
    const login = spawnSync(cli, ["login", "status"], { env, encoding: "utf8" });
    if (login.status !== 0 || !/logged in using chatgpt/i.test(login.stdout + login.stderr)) {
      throw new Error("Official ChatGPT login is required in this disposable runtime.");
    }
    if (action === "auth") {
      console.log("Pinned Codex CLI and isolated ChatGPT login verified.");
      return;
    }
  } else if (action !== "recover-running" && action !== "retry") {
    throw new Error("Unknown Stage 1.3 command.");
  }

  const token = process.env.HINKI_STAGE13_TEST_BOT_TOKEN;
  const botId = Number(process.env.HINKI_STAGE13_TEST_BOT_ID);
  const authorId = Number(process.env.HINKI_STAGE13_TEST_AUTHOR_ID);
  const from = Number(process.env.HINKI_STAGE13_TEST_GRANT_FROM_MS);
  const grantId = process.env.HINKI_STAGE13_TEST_GRANT_ID;
  const context = process.env.HINKI_STAGE13_TEST_CONTEXT ?? "inline";
  const fixtureSetting = process.env.HINKI_STAGE13_TEST_FIXTURE;
  const fixture: { threadId: number; messages: string[] } | undefined =
    fixtureSetting === undefined ? undefined : JSON.parse(fixtureSetting);
  if (!isTelegramId(botId) || !isTelegramId(authorId) || !grantId || !isTelegramId(from) || from > Date.now()) {
    throw new Error("Configure the disposable bot, one authorized test account, grant ID and grant cutoff.");
  }
  if (action === "serve" && (!token || !token.startsWith(botId + ":") || !/^[0-9]+:[a-zA-Z0-9_-]+$/.test(token))) {
    throw new Error("Set the token for the authorized disposable bot.");
  }
  if (context !== "file" && context !== "inline") throw new Error("Set the synthetic context mode to file or inline.");
  if (fixtureSetting !== undefined && (!fixture || !isTelegramId(fixture.threadId)
    || !Array.isArray(fixture.messages) || !fixture.messages.length
    || fixture.messages.some((text) => typeof text !== "string" || !text.trim() || text.length > 4096))) {
    throw new Error("Configure the disposable topic and exact synthetic messages.");
  }
  if (action === "recover-running" && argument !== "--writers-stopped") throw new Error("Verify all former writers have stopped before passing --writers-stopped.");

  const settings = resolveCodexSettings(process.env.HINKI_CODEX_MODEL, process.env.HINKI_CODEX_REASONING_EFFORT);
  const { model, modelReasoningEffort } = settings;
  const enrollmentEnabled = process.env.HINKI_STAGE21_TEST_ENROLLMENT === "1";
  const telegram = action === "serve" ? telegramClient(token!) : undefined;
  const delayNoticeMs = Number(process.env.HINKI_TOPIC_DELAY_NOTICE_MS ?? 30_000);
  if (!Number.isSafeInteger(delayNoticeMs) || delayNoticeMs < 1) throw new Error("Invalid topic delay notice interval.");
  const state = openTopicState(path, {
    batching: {
      quietMs: Number(process.env.HINKI_TOPIC_QUIET_MS ?? 4_000),
      capMs: Number(process.env.HINKI_TOPIC_CAP_MS ?? 15_000),
    },
    botId, grantFor: (id) => id === authorId ? { id: grantId, from, classification: "authorized-test" } : undefined,
  });
  try {
    await withTopicWorker({
      workspace, state, runtime: createCodexRuntime(workspace, settings), authorId, grantId,
      runtimeKey: `codex-sdk-0.177.4-${model}-${modelReasoningEffort}-${topicPromptVersion}-${context}-${from}`,
      inlineContext: context === "inline",
      statusTransport: telegram, delayNoticeMs,
      interruptedWritersStopped: action === "recover-running",
    }, async (worker) => {
      if (action === "recover-running") return;
      if (action === "retry") {
        if (!argument || !worker.retryTurn(argument)) throw new Error("No eligible failed turn found.");
        return;
      }
      const transport = telegram;
      if (!transport) throw new Error("Synthetic Telegram transport is missing.");
      const shutdown = new AbortController();
      const stop = () => shutdown.abort();
      const signal = shutdown.signal;
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
      async function processQueue(client: NonNullable<typeof transport>) {
        while (!signal.aborted) {
          if (await worker.deliverNext(client, signal)) continue;
          if (signal.aborted) break;
          if (await worker.runNext(AbortSignal.any([signal, AbortSignal.timeout(180_000)]))) continue;
          await delay(250, undefined, { signal });
        }
      }
      try {
        const guardedTelegram = {
          ...telegram,
          async getUpdates(offset: number | undefined, timeout: number, pollingSignal: AbortSignal, topics?: boolean) {
            const batch = await telegram.getUpdates(offset, timeout, pollingSignal, topics);
            for (const update of batch) {
              const event = privateTopicUpdate(update);
              const authorized = event && state.access(event.authorId, event.chatId, event.date);
              // The enrollment exercise permits pending accounts through to the host-only handler.
              if (!authorized && enrollmentEnabled) continue;
              const inFixture = !fixture || (event && "route" in event && event.route.threadId === fixture.threadId
                && (event.kind === "service"
                  || ((event.kind === "message" || event.kind === "edit") && typeof event.text === "string"
                    && fixture.messages.includes(event.text))));
              if (!authorized || !inFixture) {
                console.error("Synthetic polling stopped with an update outside the test grant.");
                throw new TelegramError(409);
              }
            }
            return batch;
          },
        };
        const tasks = [pollTopicIntake(guardedTelegram, state, signal), processQueue(transport)].map(async (task) => {
          try { await task; }
          catch (error) {
            if (!(signal.aborted && error instanceof Error && error.name === "AbortError")) throw error;
          } finally {
            stop();
          }
        });
        const outcomes = await Promise.allSettled(tasks);
        const failure = outcomes.find((outcome) => outcome.status === "rejected");
        if (failure) throw failure.reason;
      } finally {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
      }
    });
  } finally {
    state.close();
  }
}

const execute = process.argv[2] === "serve" ? () => withServiceLease(async () => {
  const root = process.argv[3];
  const botId = Number(process.env.HINKI_STAGE13_TEST_BOT_ID);
  if (!root || !isTelegramId(botId)) throw new Error("Configure the disposable runtime and bot ID.");
  if (process.env.TELEGRAM_BOT_TOKEN?.startsWith(botId + ":")) throw new Error("Configure the disposable bot separately from legacy.");
  reserveBot(openRuntimeWorkspace(root, "synthetic"), botId);
  await main();
}) : main;
await execute().catch((error: unknown) => {
  // Errors containing a Telegram request URL, original or candidate reply must not reach logs.
  if (error instanceof Error && (/^(?:Usage: |Invalid Codex model|Pass the absolute|The pinned|Official ChatGPT|Configure the disposable|Set the token|Set the synthetic context mode|Verify all former|No eligible|No unused invite|No enrolled access|Invalid topic|Unknown Stage|Codex execution ended|Interrupted Codex|Another process|Unexpected knowledge HEAD|Knowledge work tree is dirty|Protected files changed|Authorization changed)/).test(error.message)) {
    console.error(error.message);
  } else {
    console.error("Stage 1.3 command failed. Inspect only the disposable workspace and host state.");
  }
  process.exitCode = 1;
});
