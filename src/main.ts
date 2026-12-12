import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { DatabaseSync, backup } from "node:sqlite";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { openAcquisition } from "./acquisition.ts";
import type { Grant } from "./acquisition.ts";
import { poll } from "./bot.ts";
import { inboxPath, openInboxDatabase, saveSubmission } from "./inbox.ts";
import { localModel } from "./proposal.ts";
import { isTelegramId, telegramClient, TelegramError } from "./telegram.ts";

const controller = new AbortController();
process.once("SIGINT", () => controller.abort());
process.once("SIGTERM", () => controller.abort());
process.umask(0o077);

const exportDirectory = fileURLToPath(new URL("../knowledge/acquisition/", import.meta.url));
const dataDirectory = fileURLToPath(new URL("../data/", import.meta.url));

async function main() {
  const token = process.env.TELEGRAM_BOT_TOKEN ?? "";
  const tokenMatch = /^(\d+):[A-Za-z0-9_-]+$/.exec(token);
  const botId = Number(tokenMatch?.[1]);
  if (!isTelegramId(botId)) throw new Error("Telegram token is missing.");
  const telegram = telegramClient(token);
  const signal = controller.signal;
  const rawIds = (process.env.HINKI_TEST_IDS ?? "").trim();
  const ids = rawIds ? rawIds.split(",").map((id) => Number(id.trim())) : [];
  if (ids.some((id) => !isTelegramId(id))) throw new Error("Invalid test contributor ID.");
  const grants = new Map<number, Grant>(ids.map((id) => [id, { classification: "authorized-test" }]));
  if (process.env.HINKI_EXPERTS === "1") {
    const consent = z.array(z.strictObject({
      authorId: z.int().positive(), consentAt: z.iso.datetime({ offset: true }),
      rights: z.string().trim().min(1).max(1000), consentReference: z.string().trim().min(1).max(500),
    })).max(20).parse(JSON.parse(readFileSync(join(dataDirectory, "contributors.json"), "utf8")));
    for (const { authorId, consentAt, rights, consentReference } of consent) {
      if (grants.has(authorId) || Date.parse(consentAt) > Date.now()) throw new Error("Invalid contributor grant.");
      grants.set(authorId, { classification: "expert", consentAt, rights, consentReference });
    }
  }
  const enabled = process.env.HINKI_AUTONOMOUS === "1" && grants.size > 0;
  const from = process.env.HINKI_TEST_FROM;
  if (enabled && ids.length && (!from || !Number.isFinite(Date.parse(from)))) throw new Error("Set a start time for the synthetic test.");
  const allowed = (author: number, chat: number) => author === chat && grants.has(author);
  const model = enabled ? localModel(process.env.HINKI_MODEL ?? "", process.env.HINKI_MODEL_DIGEST ?? "") : undefined;

  mkdirSync(dataDirectory, { mode: 0o700, recursive: true });
  // An OS-backed SQLite lock is released even after an unclean process exit.
  const lease = new DatabaseSync(join(dataDirectory, "poller.sqlite"));
  try {
    lease.exec("BEGIN EXCLUSIVE");
    const db = openInboxDatabase(inboxPath);
    try {
      if (!model) {
        const open = process.env.HINKI_OPEN_INTAKE === "1" && grants.size === 0 && process.env.HINKI_EXPERTS !== "1";
        console.log("Polling Telegram in intake-only mode. Press Ctrl+C to stop.");
        await poll(telegram, {
          botId, allowed: (author, chat) => (open && author === chat) || allowed(author, chat), save: () => {},
          receivePrivate(item) {
            const minute = new Date(Date.now() - 60_000).toISOString();
            const day = new Date(Date.now() - 86_400_000).toISOString();
            const count = db.prepare(`
              SELECT count(*) AS daily, count(*) FILTER (WHERE receivedAt > ?) AS minute
              FROM submissions WHERE botId = ? AND receivedAt > ?
            `).get(minute, botId, day);
            if (Number(count?.minute) >= 30 || (open && Number(count?.daily) >= 300)) return;
            saveSubmission(db, item);
            return { chatId: item.chatId, text: "Материал получен. Спасибо!" };
          },
        }, signal);
        return;
      }
      if (!db.prepare("SELECT name FROM sqlite_master WHERE name = 'acquisition_schema'").get()) {
        const directory = join(dataDirectory, "backups");
        mkdirSync(directory, { mode: 0o700, recursive: true });
        const destination = join(directory, `before-acquisition-${randomUUID()}.sqlite`);
        await backup(db, destination);
        const restored = new DatabaseSync(destination, { readOnly: true });
        try {
          if (restored.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok") {
            throw new Error("Backup verification failed.");
          }
        } finally {
          restored.close();
        }
      }
    } finally {
      db.close();
    }
    const acquisition = openAcquisition(inboxPath, exportDirectory, botId, (id) => grants.get(id));
    console.log("Polling Telegram for authorized contributors. Press Ctrl+C to stop.");
    const tasks = [
      poll(telegram, {
        botId, allowed, save: () => {},
        receivePrivate(item, reply) {
          const grant = grants.get(item.authorId);
          const start = grant?.classification === "expert" ? grant.consentAt : from;
          if (start && Date.parse(item.sentAt) >= Math.floor(Date.parse(start) / 1000) * 1000) {
            return acquisition.accept(item, reply);
          }
        },
      }, signal),
      acquisition.run(model, telegram.reply, signal),
    ];
    try {
      await Promise.race(tasks);
    } finally {
      controller.abort();
      await Promise.allSettled(tasks);
      acquisition.close();
    }
  } finally {
    lease.close();
  }
}

main().catch((error: unknown) => {
  if (error instanceof TelegramError) console.error(error.message);
  else console.error("Bot stopped. Check the token, local model configuration, database and single-poller lock.");
  process.exitCode = 1;
});
