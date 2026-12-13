import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createSubmissionsTable, getSubmission, inboxTransaction, saveSubmission } from "./inbox.ts";
import { isTelegramId, TelegramError } from "./telegram.ts";
import type { privateTopicUpdate, telegramClient } from "./telegram.ts";

type TopicUpdate = NonNullable<ReturnType<typeof privateTopicUpdate>>;
type AcceptedUpdate = Extract<TopicUpdate, { kind: "message" | "service" }>;
type TestGrant = { classification: "authorized-test"; id: string; from: number };
type Topic = { id: number; botId: number; chatId: number; authorId: number; grantId: string;
  topicKey: string; threadId: number | null; label: string | null };
type Turn = { id: string; topicId: number; finalRevision: string | null; sessionId: string | null };
type Session = { threadId: string; runtimeKey: string; lastTurnId: string };
type Delivery = {
  turnId: string; position: number; topicId: number; textJson: string; attempts: number;
};

function initialize(db: DatabaseSync) {
  inboxTransaction(db, () => {
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all();
    if (tables.some(({ name }) => name === "topic_schema")) {
      if (db.prepare("SELECT version FROM topic_schema").get()?.version === 1) return;
      throw new Error("Unsupported topic database version.");
    }
    if (tables.length) throw new Error("Topic state requires a dedicated database.");
    createSubmissionsTable(db);
    db.exec(`
      CREATE TABLE topic_schema (version INTEGER PRIMARY KEY CHECK (version = 1)) STRICT;
      INSERT INTO topic_schema VALUES (1);
      CREATE TABLE topics (
        id INTEGER PRIMARY KEY, botId INTEGER NOT NULL, chatId INTEGER NOT NULL,
        authorId INTEGER NOT NULL, grantId TEXT NOT NULL,
        topicKey TEXT NOT NULL, threadId INTEGER, label TEXT, labelMessageId INTEGER NOT NULL DEFAULT 0,
        currentSession TEXT REFERENCES native_sessions(threadId),
        UNIQUE (botId, chatId, authorId, grantId, topicKey)
      ) STRICT;
      CREATE TABLE topic_updates (
        botId INTEGER NOT NULL, chatId INTEGER NOT NULL, updateId INTEGER NOT NULL, date INTEGER NOT NULL,
        topicId INTEGER NOT NULL REFERENCES topics(id), messageId INTEGER NOT NULL,
        isTopicMessage INTEGER, replyJson TEXT, serviceJson TEXT, sourceId TEXT REFERENCES submissions(id),
        PRIMARY KEY (botId, updateId, date), UNIQUE (botId, chatId, messageId), UNIQUE (sourceId)
      ) STRICT;
      CREATE TABLE topic_turns (
        id TEXT NOT NULL PRIMARY KEY, topicId INTEGER NOT NULL REFERENCES topics(id),
        finalRevision TEXT, sessionId TEXT REFERENCES native_sessions(threadId)
      ) STRICT;
      CREATE TABLE topic_turn_inputs (
        turnId TEXT NOT NULL REFERENCES topic_turns(id), position INTEGER NOT NULL,
        sourceId TEXT NOT NULL UNIQUE REFERENCES topic_updates(sourceId),
        PRIMARY KEY (turnId, position)
      ) STRICT;
      CREATE TABLE native_sessions (
        threadId TEXT NOT NULL PRIMARY KEY, topicId INTEGER NOT NULL REFERENCES topics(id),
        runtimeKey TEXT NOT NULL, lastTurnId TEXT NOT NULL REFERENCES topic_turns(id)
      ) STRICT;
      CREATE TABLE topic_outbox (
        turnId TEXT NOT NULL REFERENCES topic_turns(id), position INTEGER NOT NULL,
        topicId INTEGER NOT NULL REFERENCES topics(id), textJson TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sending','sent','failed')),
        attempts INTEGER NOT NULL DEFAULT 0, nextAt INTEGER NOT NULL DEFAULT 0,
        uncertain INTEGER NOT NULL DEFAULT 0, messageId INTEGER, errorCode INTEGER,
        PRIMARY KEY (turnId, position)
      ) STRICT;
      CREATE INDEX topic_outbox_order ON topic_outbox(topicId, state);
    `);
  });
}

/** Host-only state for a disposable synthetic environment. A changed grant must receive a new ID. */
export function openTopicState(path: string, options: {
  botId: number;
  grantFor: (authorId: number) => TestGrant | undefined;
  now?: () => number;
}) {
  const { botId, grantFor, now = Date.now } = options;
  if (!isTelegramId(botId)) throw new Error("Invalid Telegram bot ID.");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try {
    closeSync(openSync(path, "wx", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA synchronous = EXTRA; PRAGMA foreign_keys = ON");
    initialize(db);
  } catch (error) {
    db.close();
    throw error;
  }

  function access(authorId: number, chatId: number, date?: number) {
    if (!isTelegramId(authorId) || authorId !== chatId) return;
    const grant = grantFor(authorId);
    if (grant?.classification !== "authorized-test" || !grant.id
      || !Number.isSafeInteger(grant.from) || grant.from <= 0 || grant.from > now()
      || (date !== undefined && date < Math.floor(grant.from / 1000))) return;
    return grant.id;
  }

  function topic(id: number) {
    const row = db.prepare(`
      SELECT id, botId, chatId, authorId, grantId, topicKey, threadId, label
      FROM topics WHERE id = ? AND botId = ?
    `).get(id, botId) as Topic | undefined;
    if (row && access(row.authorId, row.chatId) === row.grantId) return row;
  }

  function accept(event: AcceptedUpdate) {
    const { chatId, authorId, date, messageId, updateId, isTopicMessage, route } = event;
    const text = event.text;
    if (event.kind === "message" && (typeof text !== "string" || !text.trim()
      || text.length > 4096 || /^\/start(?:\s|$)/.test(text))) return;
    return inboxTransaction(db, () => {
      const grantId = access(authorId, chatId, date);
      if (!grantId) return;
      // Update IDs can restart after inactivity. Redelivery retains the original message date.
      if (db.prepare(`
        SELECT 1 FROM topic_updates WHERE botId = ? AND (
          (updateId = ? AND date = ?) OR (chatId = ? AND messageId = ?)
        )
      `).get(botId, updateId, date, chatId, messageId)) return;
      const threadId = route.threadId;
      const topicKey = threadId === null ? "default" : `thread:${threadId}`;
      const sourceId = event.kind === "message" ? `tg-${botId}-${chatId}-${messageId}` : null;
      if (sourceId && db.prepare("SELECT 1 FROM submissions WHERE id = ?").get(sourceId)) return;
      const topicArgs = [botId, chatId, authorId, grantId, topicKey] as const;
      db.prepare(`
        INSERT INTO topics (botId, chatId, authorId, grantId, topicKey, threadId) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (botId, chatId, authorId, grantId, topicKey) DO NOTHING
      `).run(...topicArgs, threadId);
      const { id: topicId } = db.prepare(`
        SELECT id FROM topics WHERE botId = ? AND chatId = ? AND authorId = ? AND grantId = ? AND topicKey = ?
      `).get(...topicArgs) as { id: number };
      if (sourceId && typeof text === "string") {
        saveSubmission(db, {
          id: sourceId, botId, chatId, authorId, messageId, text,
          sentAt: new Date(date * 1000).toISOString(), receivedAt: new Date(now()).toISOString(),
        });
      }
      db.prepare(`
        INSERT INTO topic_updates
          (botId, chatId, updateId, date, topicId, messageId, isTopicMessage, replyJson, serviceJson, sourceId)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(botId, chatId, updateId, date, topicId, messageId,
        isTopicMessage === undefined ? null : Number(isTopicMessage),
        event.replyTo ? JSON.stringify(event.replyTo) : null,
        event.kind === "service" ? JSON.stringify(event.service) : null, sourceId);
      if (event.kind === "service" && event.service.name !== undefined) {
        db.prepare(`
          UPDATE topics SET label = ?, labelMessageId = ? WHERE id = ? AND labelMessageId < ?
        `).run(event.service.name, messageId, topicId, messageId);
      }
      if (!sourceId) return;
      db.prepare("INSERT INTO topic_turns (id, topicId) VALUES (?, ?)").run(sourceId, topicId);
      db.prepare("INSERT INTO topic_turn_inputs (turnId, position, sourceId) VALUES (?, 0, ?)").run(sourceId, sourceId);
      return sourceId;
    });
  }

  function pendingTurns() {
    const turns = db.prepare(`
      SELECT id, topicId, finalRevision, sessionId FROM topic_turns WHERE finalRevision IS NULL ORDER BY rowid
    `).all() as Turn[];
    return turns.filter(({ topicId }) => topic(topicId));
  }

  function turnInputs(turnId: string) {
    const turn = db.prepare("SELECT topicId FROM topic_turns WHERE id = ?").get(turnId);
    if (!turn || !topic(Number(turn.topicId))) return [];
    const rows = db.prepare(`
      SELECT u.sourceId, u.updateId, u.isTopicMessage, u.replyJson
      FROM topic_turn_inputs i JOIN topic_updates u USING (sourceId)
      WHERE i.turnId = ? ORDER BY i.position
    `).all(turnId) as { sourceId: string; updateId: number; isTopicMessage: number | null; replyJson: string | null }[];
    return rows.map(({ sourceId, updateId, isTopicMessage, replyJson }) => ({
      source: getSubmission(db, sourceId)!, updateId,
      isTopicMessage: isTopicMessage === null ? undefined : Boolean(isTopicMessage),
      replyTo: replyJson === null ? undefined : JSON.parse(replyJson) as AcceptedUpdate["replyTo"],
    }));
  }

  function session(topicId: number, runtimeKey: string) {
    if (!topic(topicId)) return;
    return db.prepare(`
      SELECT s.threadId, s.runtimeKey, s.lastTurnId
      FROM topics t JOIN native_sessions s ON s.threadId = t.currentSession
      WHERE t.id = ? AND s.runtimeKey = ?
    `).get(topicId, runtimeKey) as Session | undefined;
  }

  // The caller supplies a successful result after its knowledge commit (or a validated no-change turn).
  // The Stage 1.3 worker owns prepare/commit/recovery and is the only intended caller outside tests.
  function finalizeTurn(turnId: string, result: {
    revision: string; threadId: string; runtimeKey: string; chunks: readonly string[];
  }) {
    const { revision, threadId, runtimeKey, chunks } = result;
    if (!revision || !threadId || !runtimeKey || !chunks.length
      || chunks.some((chunk) => !chunk.trim() || chunk.length > 4096)) {
      throw new Error("Invalid completed turn.");
    }
    const encoded = chunks.map((chunk) => JSON.stringify(chunk));
    return inboxTransaction(db, () => {
      const turn = db.prepare("SELECT * FROM topic_turns WHERE id = ?").get(turnId) as Turn | undefined;
      if (!turn || !topic(turn.topicId)) throw new Error("Turn access is unavailable.");
      const previous = db.prepare("SELECT * FROM native_sessions WHERE threadId = ?").get(threadId);
      if (previous && (previous.topicId !== turn.topicId || previous.runtimeKey !== runtimeKey)) {
        throw new Error("Native thread belongs to another topic or runtime.");
      }
      if (turn.finalRevision !== null) {
        const saved = db.prepare("SELECT textJson FROM topic_outbox WHERE turnId = ? ORDER BY position").all(turnId);
        if (turn.finalRevision !== revision || turn.sessionId !== threadId
          || saved.length !== encoded.length || saved.some((row, index) => row.textJson !== encoded[index])) {
          throw new Error("Completed turn conflicts with the saved result.");
        }
        return;
      }
      db.prepare(`
        INSERT INTO native_sessions (threadId, topicId, runtimeKey, lastTurnId) VALUES (?, ?, ?, ?)
        ON CONFLICT (threadId) DO UPDATE SET lastTurnId = excluded.lastTurnId
      `).run(threadId, turn.topicId, runtimeKey, turnId);
      db.prepare("UPDATE topics SET currentSession = ? WHERE id = ?").run(threadId, turn.topicId);
      db.prepare("UPDATE topic_turns SET finalRevision = ?, sessionId = ? WHERE id = ?").run(revision, threadId, turnId);
      const insert = db.prepare("INSERT INTO topic_outbox (turnId, position, topicId, textJson) VALUES (?, ?, ?, ?)");
      encoded.forEach((body, position) => insert.run(turnId, position, turn.topicId, body));
    });
  }

  async function deliverNext(telegram: Pick<ReturnType<typeof telegramClient>, "replyToTopic">, signal: AbortSignal) {
    signal.throwIfAborted();
    const entry = inboxTransaction(db, () => {
      const ready = db.prepare(`
        SELECT o.* FROM topic_outbox o WHERE o.state = 'pending' AND o.nextAt <= ?
          AND NOT EXISTS (
            SELECT 1 FROM topic_outbox earlier
            WHERE earlier.topicId = o.topicId AND earlier.rowid < o.rowid AND earlier.state != 'sent'
          )
        ORDER BY o.rowid
      `).all(now()) as Delivery[];
      const row = ready.find(({ topicId }) => topic(topicId));
      if (row) db.prepare(`
        UPDATE topic_outbox SET state = 'sending', attempts = attempts + 1 WHERE turnId = ? AND position = ?
      `).run(row.turnId, row.position);
      return row;
    });
    if (!entry) return false;
    const destination = topic(entry.topicId);
    if (!destination || signal.aborted) {
      db.prepare(`
        UPDATE topic_outbox SET state = 'pending', attempts = attempts - 1 WHERE turnId = ? AND position = ?
      `).run(entry.turnId, entry.position);
      return false;
    }
    const { chatId, threadId } = destination;
    let messageId: number;
    try {
      messageId = await telegram.replyToTopic({ chatId, threadId }, JSON.parse(entry.textJson) as string, signal);
      if (!isTelegramId(messageId)) throw new Error("Invalid Telegram delivery reference.");
    } catch (error) {
      const errorCode = error instanceof TelegramError ? error.code : null;
      const rejected = errorCode !== null && errorCode >= 400 && errorCode < 500;
      const permanent = rejected && errorCode !== 429;
      const backoff = Math.max(5000 * 2 ** entry.attempts, error instanceof TelegramError ? error.retryAfter * 1000 : 0);
      db.prepare(`
        UPDATE topic_outbox SET state = ?, nextAt = ?, uncertain = max(uncertain, ?), errorCode = ?
        WHERE turnId = ? AND position = ?
      `).run(permanent || entry.attempts + 1 >= 4 ? "failed" : "pending",
        Math.min(now() + backoff, Number.MAX_SAFE_INTEGER), Number(!rejected), errorCode, entry.turnId, entry.position);
      return true;
    }
    db.prepare(`
      UPDATE topic_outbox SET state = 'sent', messageId = ?, errorCode = NULL WHERE turnId = ? AND position = ?
    `).run(messageId, entry.turnId, entry.position);
    return true;
  }

  return { access, accept, topic, pendingTurns, turnInputs, session, finalizeTurn, deliverNext, close: () => db.close() };
}
