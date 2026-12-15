import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { assertRuntimeConfiguration, runtimeEnvironment } from "./runtime-workspace.ts";
import type { RuntimeWorkspace } from "./runtime-workspace.ts";
import { pollTopicIntake } from "./topic-bot.ts";
import type { openTopicState } from "./topic-state.ts";
import { isTelegramId, telegramClient } from "./telegram.ts";
import type { withTopicWorker } from "./topic-worker.ts";
import { clearTopicProgress, topicProgress } from "./topic-progress.ts";
import type { TopicActivity } from "./topic-progress.ts";

const data = fileURLToPath(new URL("../data/", import.meta.url));

// The old local poller used this same OS-released SQLite lock.
export async function withServiceLease<T>(work: () => Promise<T>) {
  mkdirSync(data, { mode: 0o700, recursive: true });
  const path = join(data, "poller.sqlite");
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (existing && (!existing.isFile() || existing.nlink !== 1)) throw new Error("Unsafe service lease file.");
  const lock = new DatabaseSync(path);
  try {
    try { lock.exec("BEGIN IMMEDIATE"); }
    catch { throw new Error("Another process owns the service lease."); }
    return await work();
  } finally {
    lock.close();
  }
}

// Called under the shared service lease. A Telegram bot is reserved to one destination.
export function reserveBot(workspace: RuntimeWorkspace, botId: number, legacyCutover = false, syntheticCutover = false) {
  const legacy = lstatSync(join(data, "inbox.sqlite"), { throwIfNoEntry: false });
  if (legacy) {
    if (!legacy.isFile() || legacy.nlink !== 1) throw new Error("Unsafe legacy database file.");
    const db = new DatabaseSync(join(data, "inbox.sqlite"), { readOnly: true });
    try {
      if (db.prepare("SELECT 1 FROM submissions WHERE botId = ? LIMIT 1").get(botId) && !legacyCutover && !syntheticCutover) {
        throw new Error("This Telegram bot appears in the legacy inbox. Use a disposable bot or authorize expert cutover.");
      }
    } finally { db.close(); }
  }
  if (legacyCutover) {
    const archive = join(data, "legacy-archive-stage22", "inbox.sqlite");
    if (workspace.scope === "synthetic" || !lstatSync(archive, { throwIfNoEntry: false })?.isFile()) {
      throw new Error("Expert legacy cutover requires the verified private archive.");
    }
    const db = new DatabaseSync(archive, { readOnly: true });
    try {
      if (db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok"
        || db.prepare("PRAGMA foreign_key_check").all().length) throw new Error("Expert legacy cutover archive failed integrity checks.");
    } finally { db.close(); }
  }
  if (syntheticCutover) {
    const archive = join(workspace.host, "legacy-cutover-backup.sqlite");
    const stat = lstatSync(archive);
    if (workspace.scope !== "synthetic" || !stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077)) {
      throw new Error("Synthetic legacy cutover requires a private backup.");
    }
    for (const path of [join(data, "inbox.sqlite"), archive]) {
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        if (db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok" ||
          db.prepare("PRAGMA foreign_key_check").all().length ||
          db.prepare("SELECT 1 FROM acquisition_jobs j JOIN submissions s ON s.id=j.source WHERE s.botId=? AND j.done=0").get(botId) ||
          db.prepare("SELECT 1 FROM acquisition_outbox o JOIN submissions s ON s.id=o.source WHERE s.botId=? AND o.message IS NULL").get(botId)) {
          throw new Error("Synthetic legacy cutover requires intact stores and an empty local queue.");
        }
      } finally { db.close(); }
    }
  }
  const registryPath = join(data, "topic-bots.sqlite");
  const existing = lstatSync(registryPath, { throwIfNoEntry: false });
  if (existing && (!existing.isFile() || existing.nlink !== 1)) throw new Error("Unsafe bot registry file.");
  const registry = new DatabaseSync(registryPath);
  try {
    registry.exec("CREATE TABLE IF NOT EXISTS reservations (botId INTEGER PRIMARY KEY, root TEXT NOT NULL, scope TEXT NOT NULL) STRICT");
    registry.exec("CREATE UNIQUE INDEX IF NOT EXISTS one_bot_per_root ON reservations(root)");
    registry.prepare("INSERT OR IGNORE INTO reservations VALUES (?, ?, ?)").run(botId, workspace.root, workspace.scope);
    const owner = registry.prepare("SELECT root, scope FROM reservations WHERE botId = ?").get(botId);
    if (owner?.root !== workspace.root || owner.scope !== workspace.scope) {
      throw new Error("Telegram bot belongs to another runtime destination.");
    }
  } finally { registry.close(); }
}

export function hasBotReservation(workspace: RuntimeWorkspace, botId: number) {
  const path = join(data, "topic-bots.sqlite");
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("Unsafe bot registry file.");
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const owner = db.prepare("SELECT root, scope FROM reservations WHERE botId = ?").get(botId);
    if (!owner) return false;
    if (owner.root !== workspace.root || owner.scope !== workspace.scope) {
      throw new Error("Telegram bot belongs to another runtime destination.");
    }
    return true;
  } finally { db.close(); }
}

export function configuredTelegram(botId: number, token: string | undefined, legacyToken?: string, legacyCutover = false) {
  if (!isTelegramId(botId) || !token || !token.startsWith(botId + ":") || !/^\d+:[A-Za-z0-9_-]+$/.test(token)) {
    throw new Error("Configure the Telegram bot ID and token.");
  }
  if (!legacyCutover && legacyToken?.startsWith(botId + ":")) {
    throw new Error("This Telegram bot is configured for legacy use. Use a disposable bot or authorize expert cutover.");
  }
  return telegramClient(token);
}

export async function verifyTelegram(telegram: ReturnType<typeof telegramClient>, botId: number) {
  for (let attempt = 1; ; attempt++) {
    try {
      const identity = await telegram.getMe(AbortSignal.timeout(15_000));
      if (identity.id !== botId || !identity.privateTopics || !identity.userTopics
        || await telegram.webhookConfigured(AbortSignal.timeout(15_000))) {
        throw new Error("Verify Telegram bot ID, Private Topics, user topic creation and disabled webhook.");
      }
      return identity;
    } catch (error) {
      if (!(error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError"))) throw error;
      if (attempt === 3) throw new Error("Verify Telegram connectivity. Bot identity and webhook checks could not reach Telegram.");
      console.error("Telegram startup check timed out or lost its connection. Retrying.");
      await delay(1000);
    }
  }
}

export function verifyCodex(workspace: RuntimeWorkspace, cli: string | undefined) {
  if (!cli || !isAbsolute(cli)) throw new Error("Set the absolute path to the pinned Codex CLI.");
  assertRuntimeConfiguration(workspace);
  const env = runtimeEnvironment(workspace);
  const version = spawnSync(cli, ["--version"], { env, encoding: "utf8", timeout: 10_000 });
  const login = spawnSync(cli, ["login", "status"], { env, encoding: "utf8", timeout: 10_000 });
  if (version.status !== 0 || !/^codex-cli 0\.177\.4\s*$/.test(version.stdout)) throw new Error("The pinned Codex CLI 0.177.4 is required.");
  if (login.status !== 0 || !/logged in using chatgpt/i.test(login.stdout + login.stderr)) {
    throw new Error("Official isolated ChatGPT login is required.");
  }
  return cli;
}

type Worker = Parameters<Parameters<typeof withTopicWorker>[1]>[0];

export async function serveTopics(telegram: ReturnType<typeof telegramClient>, state: ReturnType<typeof openTopicState>,
  runWorker: ((processQueue: (worker: Worker) => Promise<void>) => Promise<void>) | undefined,
  enrollmentEnabled: boolean, shutdown: AbortController) {
  const { signal } = shutdown;
  if (enrollmentEnabled) await telegram.setContributorMenu(signal).catch(() => undefined);
  let activity: TopicActivity | undefined;
  const updateProgress = topicProgress(telegram, state);
  async function showProgress() {
    while (!signal.aborted) {
      await updateProgress(activity, signal);
      await delay(400, undefined, { signal });
    }
  }
  async function processQueue(active: Worker) {
    while (!signal.aborted) {
      if (await active.deliverNext(telegram, signal)) continue;
      if (signal.aborted) break;
      try {
        if (await active.runNext(AbortSignal.any([signal, AbortSignal.timeout(180_000)]),
          (status) => { activity = status; })) continue;
      } finally { activity = undefined; }
      await delay(250, undefined, { signal });
    }
  }
  const tasks = [pollTopicIntake(telegram, state, signal, enrollmentEnabled, runWorker !== undefined)];
  if (runWorker) tasks.push(runWorker(processQueue), showProgress());
  const results = await Promise.allSettled(tasks.map(async (task) => {
    try { await task; }
    catch (error) {
      if (!(signal.aborted && error instanceof Error && error.name === "AbortError")) throw error;
    } finally { shutdown.abort(); }
  }));
  await clearTopicProgress(telegram, state);
  const failure = results.find((result) => result.status === "rejected");
  if (failure) throw failure.reason;
}
