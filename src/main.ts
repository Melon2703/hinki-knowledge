import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { createCodexRuntime, resolveCodexSettings } from "./codex-runtime.ts";
import { initializeRuntimeWorkspace, openRuntimeWorkspace } from "./runtime-workspace.ts";
import type { RuntimeScope } from "./runtime-workspace.ts";
import { TelegramError, isTelegramId } from "./telegram.ts";
import { createPublicRetriever, loadPublicPages } from "./topic-research.ts";
import { createMediaPreparer } from "./topic-media.ts";
import { openTopicState } from "./topic-state.ts";
import { topicPromptVersion, withTopicWorker } from "./topic-worker.ts";
import { backupTopics, restoreTopics, topicDatabaseName } from "./topic-checkpoint.ts";
import { configuredTelegram, hasBotReservation, reserveBot, serveTopics, verifyCodex, verifyTelegram, withServiceLease } from "./topic-service.ts";
import { clearTopicProgress } from "./topic-progress.ts";

process.umask(0o077);
const shutdown = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => shutdown.abort());

function inspect(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    console.table(db.prepare(`
      SELECT t.id AS turn, p.threadId AS lane, coalesce(e.status, CASE WHEN t.finalRevision IS NULL THEN 'queued' ELSE 'completed' END) AS status, e.attempt,
        (SELECT count(*) FROM topic_turn_inputs WHERE turnId = t.id) AS batchSize,
        t.finalRevision AS revision,
        (SELECT count(*) FROM topic_outbox WHERE turnId = t.id AND state = 'sent') AS sent,
        (SELECT count(*) FROM topic_outbox WHERE turnId = t.id AND state = 'failed') AS failed,
        (SELECT count(*) FROM topic_outbox WHERE turnId = t.id AND uncertain = 1) AS uncertain
      FROM topic_turns t JOIN topics p ON p.id = t.topicId LEFT JOIN topic_execution e ON e.turnId = t.id
      ORDER BY t.rowid DESC LIMIT 100
    `).all());
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'topic_media'").get()) {
      console.table(db.prepare(`
        SELECT i.turnId, m.sourceId, m.status, m.error, m.rawBytes, m.elapsedMs
        FROM topic_media m JOIN topic_turn_inputs i USING (sourceId)
        ORDER BY m.rowid DESC LIMIT 100
      `).all());
    }
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'topic_research'").get()) {
      console.table(db.prepare(`
        SELECT turnId, outcome, evidenceId FROM topic_research ORDER BY rowid DESC LIMIT 100
      `).all());
    }
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'topic_hosted_sources'").get()) {
      console.table(db.prepare(`
        SELECT turnId, attempt, count(*) AS hostedSources FROM topic_hosted_sources
        GROUP BY turnId, attempt ORDER BY max(rowid) DESC LIMIT 100
      `).all());
    }
    const hasNativeMetrics = db.prepare("PRAGMA table_info(topic_attempt_metrics)").all()
      .some(({ name }) => name === "nativeMetrics");
    console.log(JSON.stringify(db.prepare(`
      SELECT turnId, attempt, batchSize, queueMs, elapsedMs, outcome, usageSnapshot, usageDelta,
        ${hasNativeMetrics ? "nativeMetrics" : "NULL AS nativeMetrics"}
      FROM topic_attempt_metrics ORDER BY rowid DESC LIMIT 100
    `).all(), null, 2));
  } finally { db.close(); }
}

async function main() {
  const [action = "serve", root = process.env.HINKI_TOPIC_ROOT, argument, confirmation] = process.argv.slice(2);
  const scope = (process.env.HINKI_TOPIC_SCOPE ?? "synthetic") as RuntimeScope;
  if (!root) throw new Error("Set the absolute runtime root in HINKI_TOPIC_ROOT or pass it after the command.");
  if (action === "init") {
    initializeRuntimeWorkspace(root, scope);
    return;
  }
  if (action === "restore") {
    if (!argument) throw new Error("Pass the absolute checkpoint directory.");
    await withServiceLease(async () => { await restoreTopics(root, scope, argument); });
    return;
  }
  const workspace = openRuntimeWorkspace(root, scope, ["status", "recover-running", "access:revoke"].includes(action));
  const path = join(workspace.host, topicDatabaseName);
  const restored = join(workspace.host, "restored-offline");
  const real = scope !== "synthetic";
  const syntheticWeb = process.env.HINKI_TOPIC_SYNTHETIC_WEB === "1";
  if (syntheticWeb && real) throw new Error("Configure the hosted web option only in a synthetic scope.");
  const expertProcessing = real && process.env.HINKI_TOPIC_REAL_PROCESSING === "1";
  const legacyCutover = real && process.env.HINKI_TOPIC_LEGACY_CUTOVER === "1";
  if (action === "backup") {
    if (!argument) throw new Error("Pass the absolute checkpoint directory.");
    await withServiceLease(() => backupTopics(workspace, argument));
    return;
  }
  if (action === "status") {
    inspect(path);
    if (existsSync(restored)) console.log("Restored scope is held offline.");
    return;
  }
  const botId = Number(process.env.HINKI_TOPIC_BOT_ID);
  if (!isTelegramId(botId)) throw new Error("Configure the Telegram bot ID.");
  const authorId = Number(process.env.HINKI_TOPIC_TEST_AUTHOR_ID);
  const syntheticOnboarding = process.env.HINKI_TOPIC_SYNTHETIC_ONBOARDING === "1";
  if (syntheticOnboarding && (real || syntheticWeb || !isTelegramId(authorId))) {
    throw new Error("Configure the synthetic onboarding account with independent web consent.");
  }
  const grantId = process.env.HINKI_TOPIC_TEST_GRANT_ID;
  const from = Number(process.env.HINKI_TOPIC_TEST_GRANT_FROM_MS);
  const enrollmentEnabled = real || syntheticOnboarding || process.env.HINKI_TOPIC_TEST_ENROLLMENT === "1";
  const context = process.env.HINKI_TOPIC_CONTEXT ?? "inline";
  const delayNoticeMs = Number(process.env.HINKI_TOPIC_DELAY_NOTICE_MS ?? 30_000);
  if (!["inline", "file"].includes(context) || !isTelegramId(delayNoticeMs)) throw new Error("Invalid topic runtime settings.");

  const openState = () => openTopicState(path, {
    expertProcessing, botId, syntheticEnrollmentAuthor: syntheticOnboarding ? authorId : undefined,
    grantFor: (id) => !real && id === authorId && grantId
      ? { classification: "authorized-test", id: grantId, from } : undefined,
    batching: {
      quietMs: Number(process.env.HINKI_TOPIC_QUIET_MS ?? 4_000),
      capMs: Number(process.env.HINKI_TOPIC_CAP_MS ?? 15_000),
    },
  });

  if (["access:revoke", "invite:revoke", "invite:list"].includes(action)) {
    if (!existsSync(path)) throw new Error("No initialized topic state found.");
    const state = openState();
    try {
      if (action === "invite:list") {
        console.table(state.enrollment.list().map(({ id, status, authorId, expiresAt, consents }) =>
          ({ id, status, authorId, expiresAt, consents, webConsent: Boolean(state.enrollment.webConsentCommand(String(id))) })));
      } else if (!argument || !(action === "access:revoke"
        ? state.enrollment.revokeAccess(argument) : state.enrollment.revoke(argument))) {
        throw new Error("No eligible invite or enrollment found.");
      }
    } finally { state.close(); }
    return;
  }

  if (action === "invite:create") {
    if (!enrollmentEnabled) throw new Error("Enable onboarding for this scope before creating an invite.");
    if (real && !expertProcessing) throw new Error("Expert invitations require the initial production release.");
    if (!hasBotReservation(workspace, botId) || !existsSync(path)) {
      throw new Error("Start the bot before creating an invitation.");
    }
    if (existsSync(restored)) throw new Error("Restored scope is held offline.");
    const telegram = configuredTelegram(botId, process.env.HINKI_TOPIC_BOT_TOKEN, process.env.TELEGRAM_BOT_TOKEN,
      legacyCutover || (!real && process.env.HINKI_TOPIC_SYNTHETIC_CUTOVER === "1"));
    const identity = await verifyTelegram(telegram, botId);
    if (existsSync(restored)) throw new Error("Restored scope is held offline.");
    if (!existsSync(path)) throw new Error("No initialized topic state found.");
    const state = openState();
    try {
      state.verifyIntegrity();
      const invite = state.enrollment.create(identity.username, real || syntheticOnboarding);
      console.log(invite.id);
      console.log(invite.link);
    } finally { state.close(); }
    return;
  }

  await withServiceLease(async () => {
    if (action === "restore:release") {
      if (argument !== "--reconciled-live-state" || !existsSync(restored)) throw new Error("Reconcile live authorization and delivery before releasing the restored scope.");
      unlinkSync(restored);
      return;
    }
    if (existsSync(restored)) throw new Error("Restored scope is held offline.");
    if (!["serve", "auth", "recover-running", "retry", "outbox:retry"].includes(action)) {
      throw new Error("Unknown topic operator command. See README.md.");
    }
    if (action === "auth") {
      verifyCodex(workspace, process.env.HINKI_CODEX_CLI);
      console.log("Pinned Codex CLI and isolated ChatGPT login verified.");
      return;
    }
    if (action === "recover-running" && argument !== "--writers-stopped") throw new Error("Verify all former writers have stopped before passing --writers-stopped.");
    if (action === "outbox:retry" && confirmation !== "--delivery-checked") throw new Error("Check Telegram delivery before retrying the saved reply.");
    const syntheticCutover = !real && action === "serve" && process.env.HINKI_TOPIC_SYNTHETIC_CUTOVER === "1";
    if (syntheticCutover) {
      verifyCodex(workspace, process.env.HINKI_CODEX_CLI);
      if (!isTelegramId(authorId) || !grantId || !isTelegramId(from) || from > Date.now()) {
        throw new Error("Configure the authorized synthetic grant.");
      }
    }
    const telegram = action === "serve"
      ? configuredTelegram(botId, process.env.HINKI_TOPIC_BOT_TOKEN, process.env.TELEGRAM_BOT_TOKEN, legacyCutover || syntheticCutover) : undefined;
    if (telegram) await verifyTelegram(telegram, botId);
    if (telegram && syntheticCutover && !hasBotReservation(workspace, botId)) {
      if (Date.now() - from > 120_000) throw new Error("Synthetic legacy cutover requires a fresh grant timestamp.");
      if ((await telegram.getUpdates(undefined, 0, AbortSignal.timeout(15_000), true)).length) {
        throw new Error("Synthetic legacy cutover found pending Telegram updates. Service remains stopped.");
      }
    }
    if (telegram) reserveBot(workspace, botId, legacyCutover, syntheticCutover);
    const state = openState();
    try {
      state.verifyIntegrity();
      if (action === "serve" && telegram) await clearTopicProgress(telegram, state);
      if (real && !expertProcessing && action === "serve" && telegram) {
        console.log("Expert onboarding only. Processing is disabled.");
        await serveTopics(telegram, state, undefined, true, shutdown);
        return;
      }
      const getGrant = () => {
        if (!real) return { authorId, grantId, from };
        const activation = state.enrollment.activation();
        if (activation) return { authorId: activation.authorId, grantId: activation.id, from: activation.approvedAt };
      };
      const settings = resolveCodexSettings(process.env.HINKI_CODEX_MODEL, process.env.HINKI_CODEX_REASONING_EFFORT);
      const cli = action === "serve" ? verifyCodex(workspace, process.env.HINKI_CODEX_CLI) : undefined;
      const catalog = join(workspace.host, "public-pages.json");
      const withWorker = <T>(grant: ReturnType<typeof getGrant>, work: Parameters<typeof withTopicWorker<T>>[1]) => {
        if (!grant || !isTelegramId(grant.authorId) || !grant.grantId || !isTelegramId(grant.from) || grant.from > Date.now()
          || (real && !expertProcessing)) throw new Error("Configure the authorized processing grant.");
        const hostedAtStartup = syntheticWeb || (real && state.enrollment.webConsentCommand(grant.grantId));
        const pages = !syntheticOnboarding && !hostedAtStartup && action === "serve" && existsSync(catalog) ? loadPublicPages(catalog) : undefined;
        return withTopicWorker({
          workspace, state, runtime: createCodexRuntime(workspace, settings, undefined, cli),
          authorId: grant.authorId, grantId: grant.grantId,
          runtimeKey: `codex-sdk-0.177.4-${settings.model}-${settings.modelReasoningEffort}-${topicPromptVersion}-${context}-${grant.from}${syntheticWeb ? "-synthetic-web" : ""}`,
          inlineContext: context === "inline", statusTransport: telegram, delayNoticeMs,
          syntheticWeb, publicPages: pages, retrievePublicPage: pages && createPublicRetriever(pages),
          prepareMedia: telegram && createMediaPreparer(workspace, telegram.downloadAttachment, {
            ffmpeg: process.env.HINKI_FFMPEG, whisper: process.env.HINKI_WHISPER_CLI, model: process.env.HINKI_WHISPER_MODEL,
            pdfInfo: process.env.HINKI_PDFINFO, pdfToText: process.env.HINKI_PDFTOTEXT, pandoc: process.env.HINKI_PANDOC,
          }),
          interruptedWritersStopped: action === "recover-running",
        }, work);
      };
      if (telegram) {
        const grant = getGrant();
        if (!real && !syntheticOnboarding && grant && !state.access(grant.authorId, grant.authorId)) throw new Error("The processing grant is inactive.");
        console.log("Codex topic service is running. Press Ctrl+C to stop.");
        await serveTopics(telegram, state, async (processQueue) => {
          let current = grant;
          while (!current && !shutdown.signal.aborted) {
            await delay(250, undefined, { signal: shutdown.signal });
            current = getGrant();
          }
          if (!shutdown.signal.aborted) await withWorker(current, processQueue);
        }, enrollmentEnabled, shutdown);
        return;
      }
      await withWorker(getGrant(), async (worker) => {
        if (action === "recover-running") return;
        if (!argument || !(action === "retry" ? worker.retryTurn(argument) : worker.retryDelivery(argument))) {
          throw new Error("No eligible failed turn or delivery found.");
        }
      });
    } finally { state.close(); }
  });
}

await main().catch((error: unknown) => {
  if (error instanceof TelegramError) console.error(error.message);
  else if (error instanceof Error && /^(?:Set the absolute|Pass the absolute|No eligible|No initialized|Configure the|Another process|Unsafe (?:saved reply|prepared reply|service lease file|topic database file|legacy database file|bot registry file)|Invalid (?:topic|Codex)|Unexpected (?:Codex|knowledge|local knowledge)|Knowledge (?:work tree|Git operation)|Protected files changed|Authorization changed|Official isolated|The pinned|Telegram (?:bot belongs|service configuration)|Verify (?:Telegram|all former)|This Telegram bot|Expert legacy cutover|Synthetic legacy cutover|Enable onboarding|Start the bot|This expert workspace|Expert invitations require|Restored scope|Reconcile live|Check Telegram|Codex (?:access|execution)|Interrupted (?:Codex|turn)|The processing grant|SQLite and knowledge|Media bytes do not match|Media rendition provenance|Media projection changed|Unexpected media state|Recover the interrupted|Checkpoint (?:scope|Git|SQLite)|Workspace belongs|Unknown topic)/.test(error.message)) {
    console.error(error.message);
  } else console.error("Topic service stopped. Inspect runtime configuration, storage integrity and interrupted work.");
  process.exitCode = 1;
});
