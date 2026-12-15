import type { NativeTurnMetrics } from "./codex-session-metrics.ts";
import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createSubmissionsTable, getSubmission, inboxTransaction, saveSubmission } from "./inbox.ts";
import { initializeEnrollment, initializeEnrollmentButtons, topicControl, topicEnrollment } from "./topic-enrollment.ts";
import { isTelegramId, TelegramError, telegramTextDigest } from "./telegram.ts";
import type { privateTopicUpdate, telegramClient } from "./telegram.ts";
import type { MediaRecord } from "./topic-media.ts";
import { nativeEvidenceSeed, publicEvidence } from "./topic-research.ts";
import type { PublicPage, PublicSnapshot } from "./topic-research.ts";
import type { TopicRoute } from "./telegram.ts";
import { usageDelta } from "./turn-usage.ts";

type TopicUpdate = NonNullable<ReturnType<typeof privateTopicUpdate>>;
type AcceptedUpdate = Extract<TopicUpdate, { kind: "message" | "service" | "edit" }>;
type TestGrant = { classification: "authorized-test"; id: string; from: number };
type Topic = { id: number; botId: number; chatId: number; authorId: number; grantId: string;
  topicKey: string; threadId: number | null; label: string | null };
type Turn = { id: string; topicId: number; finalRevision: string | null; sessionId: string | null };
const maxBatchSize = 16;

type ReadyTurn = { id: string; topicId: number; feedback: string | null; readyAt: number; orderId: number };
type PendingSource = { id: string; topicId: number; queuedAt: number; segment: number;
  batchSegment: number; locked: number; status: string | null; nextAt: number | null; feedback: string | null; orderId: number };
type Session = { threadId: string; runtimeKey: string; lastTurnId: string };
type Delivery = {
  turnId: string; position: number; topicId: number; textJson: string; attempts: number;
};
export type PreparedReply = {
  tree: string; threadId: string; chunks: string[];
  usage: import("@openai/codex-sdk").Usage;
};
export type ActiveTurn = {
  turnId: string; topicId: number; attempt: number; base: string; runtimeKey: string;
  expectedThread: string | null; candidate: string | null; contextDigest: string; gitDigest: string;
  status: "running" | "prepared"; preparedJson: string | null; feedback: string | null;
};

function initialize(db: DatabaseSync) {
  inboxTransaction(db, () => {
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all();
    if (tables.some(({ name }) => name === "topic_schema")) {
      const version = db.prepare("SELECT version FROM topic_schema").get()?.version;
      if (version === 2) return;
      if (version === 1) { migrateConversation(db); return; }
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
    migrateConversation(db);
  });
}

function migrateConversation(db: DatabaseSync) {
  db.exec(`
    ALTER TABLE topics ADD COLUMN batchSegment INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE topic_turns ADD COLUMN segment INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE topic_turns ADD COLUMN queuedAt INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE topic_turns ADD COLUMN locked INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE topic_turns ADD COLUMN delayNotified INTEGER NOT NULL DEFAULT 0;
    CREATE INDEX topic_turns_pending ON topic_turns(topicId) WHERE finalRevision IS NULL;
    ALTER TABLE topic_updates RENAME TO topic_updates_v1;
    ALTER TABLE topic_turn_inputs RENAME TO topic_turn_inputs_v1;
    CREATE TABLE topic_updates (
      botId INTEGER NOT NULL, chatId INTEGER NOT NULL, updateId INTEGER NOT NULL, date INTEGER NOT NULL,
      topicId INTEGER NOT NULL REFERENCES topics(id), messageId INTEGER NOT NULL,
      isTopicMessage INTEGER, replyJson TEXT, serviceJson TEXT, sourceId TEXT UNIQUE REFERENCES submissions(id),
      editDate INTEGER, editedFrom TEXT REFERENCES submissions(id), forwardJson TEXT, textDigest TEXT,
      PRIMARY KEY (botId, updateId, date)
    ) STRICT;
    CREATE UNIQUE INDEX topic_message_original ON topic_updates(botId, chatId, messageId) WHERE editDate IS NULL;
    CREATE INDEX topic_source_versions ON topic_updates(topicId, messageId, editDate);
    INSERT INTO topic_updates (botId, chatId, updateId, date, topicId, messageId, isTopicMessage, replyJson, serviceJson, sourceId)
      SELECT botId, chatId, updateId, date, topicId, messageId, isTopicMessage, replyJson, serviceJson, sourceId FROM topic_updates_v1;
    CREATE TABLE topic_turn_inputs (
      turnId TEXT NOT NULL REFERENCES topic_turns(id), position INTEGER NOT NULL,
      sourceId TEXT NOT NULL UNIQUE REFERENCES topic_updates(sourceId),
      PRIMARY KEY (turnId, position)
    ) STRICT;
    INSERT INTO topic_turn_inputs SELECT * FROM topic_turn_inputs_v1;
    DROP TABLE topic_turn_inputs_v1;
    DROP TABLE topic_updates_v1;
    CREATE TABLE topic_controls (
      botId INTEGER NOT NULL, updateId INTEGER NOT NULL, date INTEGER NOT NULL,
      PRIMARY KEY (botId, updateId, date)
    ) STRICT;
    DROP TABLE topic_schema;
    CREATE TABLE topic_schema (version INTEGER PRIMARY KEY CHECK (version = 2)) STRICT;
    INSERT INTO topic_schema VALUES (2);
  `);
  initializeEnrollment(db);
}

function initializeExecution(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS topic_link_entities (
      sourceId TEXT PRIMARY KEY REFERENCES topic_updates(sourceId), entities TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS topic_media (
      sourceId TEXT PRIMARY KEY REFERENCES topic_updates(sourceId), descriptor TEXT NOT NULL,
      rawHash TEXT, rawBytes INTEGER, renditionHash TEXT, renditionBytes INTEGER, extractor TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ready','failed','unavailable')),
      error TEXT, elapsedMs INTEGER
    ) STRICT;
    CREATE INDEX IF NOT EXISTS topic_media_cache ON topic_media(rawHash, extractor) WHERE status = 'ready';
    CREATE TABLE IF NOT EXISTS topic_public_sources (
      id TEXT PRIMARY KEY, snapshot TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS topic_hosted_sources (
      turnId TEXT NOT NULL REFERENCES topic_turns(id), attempt INTEGER NOT NULL,
      evidenceId TEXT NOT NULL REFERENCES topic_public_sources(id),
      PRIMARY KEY (turnId, attempt, evidenceId)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS topic_research (
      turnId TEXT PRIMARY KEY REFERENCES topic_turns(id), pageKey TEXT NOT NULL, url TEXT NOT NULL, publisher TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('pending','available','unavailable')),
      evidenceId TEXT REFERENCES topic_public_sources(id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS topic_research_cache ON topic_research(url, publisher) WHERE outcome = 'available';
    CREATE TABLE IF NOT EXISTS topic_progress_messages (
      topicId INTEGER PRIMARY KEY REFERENCES topics(id), messageId INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS topic_writer (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1), binding TEXT NOT NULL, revision TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS topic_execution (
      turnId TEXT PRIMARY KEY REFERENCES topic_turns(id), status TEXT NOT NULL
        CHECK (status IN ('running','prepared','retry','failed','completed')),
      attempt INTEGER NOT NULL, base TEXT NOT NULL, runtimeKey TEXT NOT NULL,
      expectedThread TEXT, candidate TEXT, contextDigest TEXT NOT NULL, gitDigest TEXT NOT NULL,
      preparedJson TEXT, nextAt INTEGER NOT NULL DEFAULT 0, feedback TEXT
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS topic_one_active
      ON topic_execution ((1)) WHERE status IN ('running','prepared');
    CREATE TABLE IF NOT EXISTS topic_activation (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      inviteId TEXT NOT NULL UNIQUE REFERENCES topic_invites(id), approvedAt INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS topic_attempt_metrics (
      turnId TEXT NOT NULL REFERENCES topic_turns(id), startedAt INTEGER NOT NULL,
      attempt INTEGER NOT NULL, batchSize INTEGER NOT NULL, queueMs INTEGER NOT NULL,
      elapsedMs INTEGER, outcome TEXT NOT NULL, usageSnapshot TEXT, usageDelta TEXT
    ) STRICT;
  `);
  if (!db.prepare("PRAGMA table_info(topic_attempt_metrics)").all().some(({ name }) => name === "nativeMetrics")) {
    db.exec("ALTER TABLE topic_attempt_metrics ADD COLUMN nativeMetrics TEXT");
  }
  if (!db.prepare("PRAGMA table_info(topic_activation)").all().some(({ name }) => name === "authorizedAt")) {
    db.exec("ALTER TABLE topic_activation ADD COLUMN authorizedAt INTEGER");
  }
}

/** Host-only state. A workspace binds a single processing grant. */
export function openTopicState(path: string, options: {
  botId: number;
  grantFor: (authorId: number) => TestGrant | undefined;
  now?: () => number;
  batching?: { quietMs: number; capMs: number };
  expertProcessing?: boolean;
  syntheticEnrollmentAuthor?: number;
}) {
  const { botId, grantFor, now = Date.now } = options;
  const { quietMs, capMs } = options.batching ?? { quietMs: 4_000, capMs: 15_000 };
  if (!Number.isSafeInteger(quietMs) || !Number.isSafeInteger(capMs) || quietMs < 0 || capMs < quietMs) {
    throw new Error("Invalid topic batching intervals.");
  }
  if (!isTelegramId(botId)) throw new Error("Invalid Telegram bot ID.");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try {
    closeSync(openSync(path, "wx", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("Unsafe topic database file.");
  }
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA synchronous = EXTRA; PRAGMA foreign_keys = ON");
    initialize(db);
    inboxTransaction(db, () => {
      initializeExecution(db);
      initializeEnrollmentButtons(db);
    });
  } catch (error) {
    db.close();
    throw error;
  }

  const syntheticOnboarding = options.syntheticEnrollmentAuthor !== undefined;
  const enrollment = topicEnrollment(db, botId, now, options.expertProcessing === true || syntheticOnboarding,
    options.syntheticEnrollmentAuthor);

  function access(authorId: number, chatId: number, date?: number, updateId?: number) {
    if (!isTelegramId(authorId) || authorId !== chatId) return;
    const syntheticGrant = grantFor(authorId);
    if (syntheticOnboarding && (authorId !== options.syntheticEnrollmentAuthor || !syntheticGrant)) return;
    const grant = options.expertProcessing || syntheticOnboarding ? enrollment.activeGrant(authorId) : syntheticGrant;
    if (!grant?.id || !Number.isSafeInteger(grant.from) || grant.from <= 0 || grant.from > now()) return;
    const cutoff = Math.floor(grant.from / 1000);
    // Telegram timestamps are in seconds. Only a later update can enter during the consent second.
    if (date !== undefined && (date < cutoff || (date === cutoff && grant.classification === "expert"
      && (grant.consentUpdateId === null || updateId === undefined || updateId <= grant.consentUpdateId)))) return;
    return syntheticOnboarding ? syntheticGrant?.id : grant.id;
  }

  function topic(id: number) {
    const row = db.prepare(`
      SELECT id, botId, chatId, authorId, grantId, topicKey, threadId, label
      FROM topics WHERE id = ? AND botId = ?
    `).get(id, botId) as Topic | undefined;
    if (row && access(row.authorId, row.chatId) === row.grantId) return row;
  }

  function hostedResearchConsent(topicId: number) {
    if (!options.expertProcessing && !syntheticOnboarding) return;
    const destination = topic(topicId);
    const grant = destination && enrollment.activeGrant(destination.authorId);
    return grant ? enrollment.webConsent(grant.id) : undefined;
  }

  function control(event: AcceptedUpdate) {
    return inboxTransaction(db, () => {
      const grantId = access(event.authorId, event.chatId, event.date, event.updateId);
      if (!grantId || db.prepare("INSERT OR IGNORE INTO topic_controls VALUES (?, ?, ?)")
        .run(botId, event.updateId, event.date).changes !== 1) return false;
      db.prepare(`
        UPDATE topics SET batchSegment = batchSegment + 1
        WHERE botId = ? AND chatId = ? AND authorId = ? AND grantId = ?
      `).run(botId, event.chatId, event.authorId, grantId);
      return true;
    });
  }

  function accept(event: Exclude<AcceptedUpdate, { kind: "edit" }>): string | undefined;
  function accept(event: AcceptedUpdate): string | false | undefined;
  function accept(event: AcceptedUpdate) {
    const { chatId, authorId, date, messageId, updateId, isTopicMessage, route, text, forwarded } = event;
    const editDate = event.kind === "edit" ? event.editDate : null;
    const descriptor = event.kind !== "service" && event.attachment ? JSON.stringify(event.attachment) : null;
    const links = event.kind !== "service" && event.links ? JSON.stringify(event.links) : null;
    if (descriptor && Buffer.byteLength(descriptor) > 131_072) return;
    if (event.kind !== "service" && (typeof text === "string" ? text.length > 4096
      || (!descriptor && (!text.trim() || topicControl(text))) : !descriptor)) return;
    return inboxTransaction(db, () => {
      const grantId = access(authorId, chatId, date, updateId);
      if (!grantId) return;
      // Update IDs can restart after inactivity. Redelivery retains the event timestamp.
      if (db.prepare(`
        SELECT 1 FROM topic_updates WHERE botId = ? AND (
          (updateId = ? AND date = ?) OR (? IS NULL AND chatId = ? AND messageId = ? AND editDate IS NULL)
        ) UNION ALL SELECT 1 FROM topic_controls WHERE botId = ? AND updateId = ? AND date = ?
      `).get(botId, updateId, editDate ?? date, editDate, chatId, messageId, botId, updateId, date)) return;
      const threadId = route.threadId;
      const topicKey = threadId === null ? "default" : `thread:${threadId}`;
      const originalId = `tg-${botId}-${chatId}-${messageId}`;
      const sourceId = event.kind === "service" ? null
        : editDate === null ? originalId : `${originalId}-edit-${editDate}-${updateId}`;
      const serviceJson = event.kind === "service" ? JSON.stringify(event.service) : null;
      const forwardJson = forwarded ? JSON.stringify(forwarded) : null;
      if ([text, serviceJson, forwardJson, descriptor, links].some((part) => typeof part === "string" && enrollment.containsToken(part))) return;
      if (sourceId && db.prepare("SELECT 1 FROM submissions WHERE id = ?").get(sourceId)) return;
      const topicArgs = [botId, chatId, authorId, grantId, topicKey] as const;
      if (!editDate) db.prepare(`
        INSERT INTO topics (botId, chatId, authorId, grantId, topicKey, threadId) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (botId, chatId, authorId, grantId, topicKey) DO NOTHING
      `).run(...topicArgs, threadId);
      const destination = db.prepare(`
        SELECT id, batchSegment FROM topics WHERE botId = ? AND chatId = ? AND authorId = ? AND grantId = ? AND topicKey = ?
      `).get(...topicArgs);
      if (!destination) return editDate ? false : undefined;
      const topicId = Number(destination.id);
      const segment = Number(destination.batchSegment) + Number(editDate !== null);
      if (editDate && !db.prepare(`
        SELECT 1 FROM topic_updates WHERE topicId = ? AND sourceId = ? AND date = ? AND editDate IS NULL
      `).get(topicId, originalId, date)) return false;
      const receivedAt = now();
      if (sourceId) {
        saveSubmission(db, {
          id: sourceId, botId, chatId, authorId, messageId, text: typeof text === "string" ? text : "",
          sentAt: new Date((editDate ?? date) * 1000).toISOString(), receivedAt: new Date(receivedAt).toISOString(),
        });
      }
      db.prepare(`
        INSERT INTO topic_updates
          (botId, chatId, updateId, date, topicId, messageId, isTopicMessage, replyJson, serviceJson, sourceId,
           editDate, editedFrom, forwardJson, textDigest)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(botId, chatId, updateId, editDate ?? date, topicId, messageId,
        isTopicMessage === undefined ? null : Number(isTopicMessage),
        event.replyTo ? JSON.stringify(event.replyTo) : null, serviceJson, sourceId,
        editDate, editDate === null ? null : originalId, forwardJson, editDate ? telegramTextDigest(text) ?? null : null);
      if (event.kind === "service" && event.service.name !== undefined) {
        db.prepare(`
          UPDATE topics SET label = ?, labelMessageId = ? WHERE id = ? AND labelMessageId < ?
        `).run(event.service.name, messageId, topicId, messageId);
      }
      if (!sourceId) return;
      if (descriptor) db.prepare("INSERT INTO topic_media (sourceId, descriptor) VALUES (?, ?)").run(sourceId, descriptor);
      if (links) db.prepare("INSERT INTO topic_link_entities VALUES (?, ?)").run(sourceId, links);
      if (editDate) db.prepare("UPDATE topics SET batchSegment = ? WHERE id = ?").run(segment + 1, topicId);
      db.prepare("INSERT INTO topic_turns (id, topicId, queuedAt, segment, locked) VALUES (?, ?, ?, ?, ?)")
        .run(sourceId, topicId, receivedAt, segment, Number(Boolean(editDate) || quietMs === 0));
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

  function progressHeads() {
    const rows = db.prepare(`SELECT t.id AS turnId, t.topicId, t.queuedAt FROM topic_turns t
      JOIN topics p ON p.id = t.topicId LEFT JOIN topic_execution e ON e.turnId = t.id
      WHERE p.botId = ? AND t.finalRevision IS NULL
        AND (e.status IS NULL OR e.status IN ('running','prepared','retry'))
        AND NOT EXISTS (SELECT 1 FROM topic_turns earlier
          WHERE earlier.topicId = t.topicId AND earlier.finalRevision IS NULL AND earlier.rowid < t.rowid)
        AND NOT EXISTS (SELECT 1 FROM topic_turn_inputs i JOIN topic_media m USING(sourceId)
          WHERE i.turnId = t.id AND m.status = 'failed')
        AND NOT EXISTS (SELECT 1 FROM topic_outbox o WHERE o.topicId = t.topicId AND o.state != 'sent')
      ORDER BY t.rowid`).all(botId) as { turnId: string; topicId: number; queuedAt: number }[];
    return rows.flatMap((row) => {
      const route = topic(row.topicId);
      return route ? [{ ...row, route, received: now() - row.queuedAt < 1_800 }] : [];
    });
  }

  function progressMessages() {
    return db.prepare(`SELECT p.id AS topicId, p.chatId, p.threadId, m.messageId
      FROM topic_progress_messages m JOIN topics p ON p.id = m.topicId WHERE p.botId = ?`)
      .all(botId) as { topicId: number; chatId: number; threadId: number | null; messageId: number }[];
  }

  function topicProcessingStatus(authorId: number, route: TopicRoute) {
    const grantId = access(authorId, route.chatId);
    if (!grantId) return "Доступ пока закрыт. Проверьте согласия или обратитесь к владельцу.";
    const target = db.prepare(`SELECT id FROM topics WHERE botId = ? AND authorId = ? AND chatId = ?
      AND grantId = ? AND threadId IS ?`).get(botId, authorId, route.chatId, grantId, route.threadId);
    if (!target) return "В этой теме пока нет сообщений в обработке.";
    const delivery = db.prepare("SELECT state FROM topic_outbox WHERE topicId = ? AND state != 'sent' ORDER BY rowid LIMIT 1")
      .get(target.id);
    if (delivery?.state === "failed") return "Ответ ожидает проверки доставки владельцем.";
    if (delivery) return "Ответ ожидает доставки.";
    const turn = db.prepare(`SELECT t.id, e.status FROM topic_turns t LEFT JOIN topic_execution e ON e.turnId = t.id
      WHERE t.topicId = ? AND t.finalRevision IS NULL ORDER BY t.rowid LIMIT 1`).get(target.id);
    if (!turn) return "В этой теме сейчас нечего обрабатывать.";
    if (turn.status === "failed" || db.prepare(`SELECT 1 FROM topic_turn_inputs i
      JOIN topic_media m USING (sourceId) WHERE i.turnId = ? AND m.status = 'failed'`).get(turn.id)) {
      return "Сообщение сохранено, но нужна помощь владельца.";
    }
    return "Сообщение сохранено. Обработка идёт или ожидает очереди.";
  }

  function turnInputs(turnId: string) {
    const turn = db.prepare("SELECT topicId FROM topic_turns WHERE id = ?").get(turnId);
    if (!turn || !topic(Number(turn.topicId))) return [];
    const rows = db.prepare(`
      SELECT u.sourceId, u.updateId, u.isTopicMessage, u.replyJson, u.editDate, u.editedFrom, u.forwardJson, l.entities
      FROM topic_turn_inputs i JOIN topic_updates u USING (sourceId)
      LEFT JOIN topic_link_entities l USING (sourceId)
      WHERE i.turnId = ? ORDER BY i.position
    `).all(turnId) as { sourceId: string; updateId: number; isTopicMessage: number | null; replyJson: string | null;
      editDate: number | null; editedFrom: string | null; forwardJson: string | null; entities: string | null }[];
    const media = db.prepare("SELECT * FROM topic_media WHERE sourceId = ?");
    return rows.map(({ sourceId, updateId, isTopicMessage, replyJson, editDate, editedFrom, forwardJson, entities }) => ({
      source: getSubmission(db, sourceId)!, updateId, editDate, editedFrom,
      media: media.get(sourceId) as MediaRecord | undefined,
      links: entities === null ? undefined : JSON.parse(entities) as AcceptedUpdate["links"],
      forwarded: forwardJson === null ? undefined : JSON.parse(forwardJson) as AcceptedUpdate["forwarded"],
      isTopicMessage: isTopicMessage === null ? undefined : Boolean(isTopicMessage),
      replyTo: replyJson === null ? undefined : JSON.parse(replyJson) as AcceptedUpdate["replyTo"],
    }));
  }

  function updateMedia(turnId: string, media: MediaRecord, notice?: string) {
    return inboxTransaction(db, () => {
      const member = db.prepare(`SELECT t.topicId FROM topic_turns t JOIN topic_turn_inputs i ON i.turnId = t.id
        WHERE t.id = ? AND i.sourceId = ? AND t.finalRevision IS NULL`).get(turnId, media.sourceId);
      if (!member || !topic(Number(member.topicId))) return false;
      const updated = db.prepare(`UPDATE topic_media
        SET rawHash = ?, rawBytes = ?, renditionHash = ?, renditionBytes = ?, extractor = ?,
          status = ?, error = ?, elapsedMs = ?
        WHERE sourceId = ? AND status = 'pending' AND (rawHash IS NULL OR rawHash = ?)`)
        .run(media.rawHash, media.rawBytes, media.renditionHash, media.renditionBytes, media.extractor,
          media.status, media.error, media.elapsedMs, media.sourceId, media.rawHash);
      if (updated.changes !== 1) throw new Error("Unexpected media state or immutable original changed.");
      if (notice) {
        db.prepare(`INSERT OR IGNORE INTO topic_outbox (turnId, position, topicId, textJson)
          SELECT turnId, -1 - position, ?, ? FROM topic_turn_inputs WHERE turnId = ? AND sourceId = ?`)
          .run(member.topicId!, JSON.stringify(notice), turnId, media.sourceId);
      }
      return true;
    });
  }

  function cachedMedia(topicId: number, rawHash: string, extractor: string) {
    const authorized = topic(topicId);
    if (!authorized) return;
    return db.prepare(`SELECT m.* FROM topic_media m JOIN topic_updates u USING (sourceId)
      JOIN topics p ON p.id = u.topicId
      WHERE p.botId = ? AND p.chatId = ? AND p.authorId = ? AND p.grantId = ?
        AND m.status = 'ready' AND m.rawHash = ? AND m.extractor = ? LIMIT 1`)
      .get(botId, authorized.chatId, authorized.authorId, authorized.grantId, rawHash, extractor) as MediaRecord | undefined;
  }

  function finishBuiltInReply(turnId: string, revision: string, reply: string) {
    return inboxTransaction(db, () => {
      const row = db.prepare(`SELECT topicId, queuedAt FROM topic_turns WHERE id = ? AND locked = 1 AND finalRevision IS NULL
        AND NOT EXISTS (SELECT 1 FROM topic_execution WHERE turnId = ?)`).get(turnId, turnId);
      if (!row || !topic(Number(row.topicId))) return false;
      db.prepare("UPDATE topic_turns SET finalRevision = ? WHERE id = ?").run(revision, turnId);
      db.prepare("INSERT INTO topic_outbox (turnId, position, topicId, textJson) VALUES (?, 0, ?, ?)")
        .run(turnId, row.topicId!, JSON.stringify(reply));
      const startedAt = now();
      db.prepare(`INSERT INTO topic_attempt_metrics (turnId, startedAt, attempt, batchSize, queueMs, outcome)
        VALUES (?, ?, 0, 1, ?, 'built-in')`).run(turnId, startedAt, Math.max(0, startedAt - Number(row.queuedAt)));
      return true;
    });
  }

  function finishUnavailable(turnId: string, revision: string) {
    return inboxTransaction(db, () => {
      const row = db.prepare("SELECT topicId FROM topic_turns WHERE id = ? AND finalRevision IS NULL").get(turnId);
      if (!row || !topic(Number(row.topicId))) return false;
      return db.prepare(`UPDATE topic_turns SET finalRevision = ? WHERE id = ?
        AND NOT EXISTS (SELECT 1 FROM topic_turn_inputs i LEFT JOIN topic_media m USING (sourceId)
          WHERE i.turnId = ? AND (m.status IS NULL OR m.status != 'unavailable'))`)
        .run(revision, turnId, turnId).changes === 1;
    });
  }

  function session(topicId: number, runtimeKey: string) {
    if (!topic(topicId)) return;
    return db.prepare(`
      SELECT s.threadId, s.runtimeKey, s.lastTurnId
      FROM topics t JOIN native_sessions s ON s.threadId = t.currentSession
      WHERE t.id = ? AND s.runtimeKey = ?
    `).get(topicId, runtimeKey) as Session | undefined;
  }

  function bindWriter(binding: string, initialRevision: string) {
    return inboxTransaction(db, () => {
      const persisted = db.prepare("SELECT * FROM topic_writer WHERE singleton = 1").get();
      const key = JSON.stringify([botId, binding]);
      if (!persisted) {
        if (!initialRevision) throw new Error("A new writer requires the original empty knowledge commit.");
        db.prepare("INSERT INTO topic_writer VALUES (1, ?, ?)").run(key, initialRevision);
        return initialRevision;
      }
      if (persisted.binding !== key) throw new Error("Workspace belongs to a different scope or runtime configuration.");
      return String(persisted.revision);
    });
  }

  function activeTurn() {
    return db.prepare(`
      SELECT e.*, t.topicId FROM topic_execution e JOIN topic_turns t ON t.id = e.turnId
      WHERE e.status IN ('running','prepared')
    `).get() as ActiveTurn | undefined;
  }

  function readyBatches() {
    const pending = db.prepare(`
      SELECT t.id, t.topicId, t.queuedAt, t.segment, t.locked, t.rowid AS orderId,
        p.batchSegment, e.status, e.nextAt, e.feedback
      FROM topic_turns t JOIN topics p ON p.id = t.topicId LEFT JOIN topic_execution e ON t.id = e.turnId
      WHERE p.botId = ? AND t.finalRevision IS NULL
        AND NOT EXISTS (SELECT 1 FROM topic_outbox o WHERE o.topicId = t.topicId AND o.state != 'sent')
      ORDER BY t.rowid
    `).all(botId) as PendingSource[];
    const byTopic = new Map<number, PendingSource[]>();
    for (const row of pending) {
      const rows = byTopic.get(row.topicId) ?? [];
      rows.push(row);
      byTopic.set(row.topicId, rows);
    }
    const failedMedia = db.prepare(`SELECT 1 FROM topic_turn_inputs i JOIN topic_media m USING (sourceId)
      WHERE i.turnId = ? AND m.status = 'failed'`);
    const ready: (ReadyTurn & { members: string[] })[] = [];
    const time = now();
    for (const rows of byTopic.values()) {
      const first = rows[0];
      const members = [first.id];
      let readyAt = first.nextAt ?? first.queuedAt;
      if (!first.locked) {
        const deadline = first.queuedAt + capMs;
        readyAt = Math.min(deadline, first.queuedAt + quietMs);
        for (const row of rows.slice(1, maxBatchSize)) {
          if (row.segment !== first.segment || row.locked || row.queuedAt >= readyAt) break;
          members.push(row.id);
          readyAt = Math.min(deadline, row.queuedAt + quietMs);
        }
        if (members.length === maxBatchSize) readyAt = rows[maxBatchSize - 1].queuedAt;
        else if (first.segment !== first.batchSegment) readyAt = Math.min(readyAt, rows[members.length]?.queuedAt ?? time);
      }
      // Failed, running and prepared turns at the head block only their own topic.
      if (first.status !== null && first.status !== "retry") continue;
      if (failedMedia.get(first.id)) continue;
      if (readyAt <= time) ready.push({ ...first, readyAt, members });
    }
    return ready.sort((a, b) => a.readyAt - b.readyAt || a.orderId - b.orderId);
  }

  function lockNextBatch(allowTopic: (id: number) => unknown) {
    return inboxTransaction(db, () => {
      const ready = readyBatches().find(({ topicId }) => topic(topicId) && allowTopic(topicId));
      if (!ready) return;
      // Persist exact membership before projecting context. A restart resumes this same batch.
      const move = db.prepare("UPDATE topic_turn_inputs SET turnId = ?, position = ? WHERE turnId = ?");
      const remove = db.prepare("DELETE FROM topic_turns WHERE id = ?");
      ready.members.slice(1).forEach((id, index) => {
        move.run(ready.id, index + 1, id);
        remove.run(id);
      });
      db.prepare("UPDATE topic_turns SET locked = 1 WHERE id = ?").run(ready.id);
      return ready;
    });
  }

  function claimTurn(turnId: string, base: string, runtimeKey: string, contextDigest: string, gitDigest: string) {
    return inboxTransaction(db, () => {
      const ready = readyBatches().find(({ id, members }) => id === turnId && members.length === 1);
      if (!ready || !topic(ready.topicId)) throw new Error("Turn is unavailable to claim.");
      db.prepare("UPDATE topic_turns SET locked = 1 WHERE id = ?").run(turnId);
      const expectedThread = session(ready.topicId, runtimeKey)?.threadId ?? null;
      db.prepare(`
        INSERT INTO topic_execution
          (turnId, status, attempt, base, runtimeKey, expectedThread, contextDigest, gitDigest)
        VALUES (?, 'running', 1, ?, ?, ?, ?, ?)
        ON CONFLICT (turnId) DO UPDATE SET status = 'running', attempt = attempt + 1,
          base = excluded.base, runtimeKey = excluded.runtimeKey, expectedThread = excluded.expectedThread,
          contextDigest = excluded.contextDigest, gitDigest = excluded.gitDigest, candidate = NULL
      `).run(turnId, base, runtimeKey, expectedThread, contextDigest, gitDigest);
      const turn = activeTurn()!;
      db.prepare(`
        INSERT INTO topic_attempt_metrics (turnId, startedAt, attempt, batchSize, queueMs, outcome)
        SELECT ?, ?, ?, count(*), max(0, ? - (SELECT queuedAt FROM topic_turns WHERE id = ?)),
          'running' FROM topic_turn_inputs WHERE turnId = ?
      `).run(turnId, now(), turn.attempt, now(), turnId, turnId);
      return turn;
    });
  }

  function noteCandidate(turnId: string, threadId?: string) {
    if (threadId && threadId.length <= 200) {
      db.prepare("UPDATE topic_execution SET candidate = ? WHERE turnId = ? AND status = 'running'").run(threadId, turnId);
    }
  }

  function checkThread(topicId: number, runtimeKey: string, threadId: string, expectedThread: string | null) {
    const previous = db.prepare("SELECT * FROM native_sessions WHERE threadId = ?").get(threadId);
    if ((expectedThread && expectedThread !== threadId)
      || (previous && (previous.topicId !== topicId || previous.runtimeKey !== runtimeKey || expectedThread !== threadId))) {
      throw new Error("Native thread is unexpected or belongs to a prior session.");
    }
  }

  function recordUsage(turn: ActiveTurn, threadId: string, usage: PreparedReply["usage"], nativeMetrics?: NativeTurnMetrics) {
    const previous = turn.expectedThread && db.prepare(`
      SELECT e.preparedJson FROM native_sessions s JOIN topic_execution e ON e.turnId = s.lastTurnId
      WHERE s.threadId = ? AND e.status = 'completed'
    `).get(turn.expectedThread);
    const researchUsage = turn.expectedThread && db.prepare(`SELECT usageSnapshot FROM topic_attempt_metrics
      WHERE turnId = ? AND attempt = ? AND outcome = 'research' ORDER BY rowid DESC LIMIT 1`)
      .get(turn.turnId, turn.attempt - 1)?.usageSnapshot;
    const baseline = researchUsage ? JSON.parse(String(researchUsage)) as PreparedReply["usage"]
      : previous ? (JSON.parse(String(previous.preparedJson)) as PreparedReply).usage : undefined;
    let delta;
    try {
      checkThread(turn.topicId, turn.runtimeKey, threadId, turn.expectedThread);
      if (!turn.expectedThread || baseline) delta = usageDelta(usage, baseline);
    } catch {
      // Preserve the raw snapshot when the provider counter cannot be differenced.
    }
    db.prepare(`
      UPDATE topic_attempt_metrics SET elapsedMs = max(0, ? - startedAt),
        usageSnapshot = ?, usageDelta = ?, nativeMetrics = ?
      WHERE rowid = (SELECT max(rowid) FROM topic_attempt_metrics WHERE turnId = ?)
    `).run(now(), JSON.stringify(usage), delta ? JSON.stringify(delta) : null,
      nativeMetrics ? JSON.stringify(nativeMetrics) : null, turn.turnId);
  }

  function prepareTurn(turnId: string, result: PreparedReply) {
    return inboxTransaction(db, () => {
      const turn = activeTurn();
      if (!turn || turn.turnId !== turnId || turn.status !== "running" || !topic(turn.topicId)) {
        throw new Error("Turn is unavailable to prepare.");
      }
      checkThread(turn.topicId, turn.runtimeKey, result.threadId, turn.expectedThread);
      db.prepare(`UPDATE topic_attempt_metrics SET outcome = 'prepared'
        WHERE rowid = (SELECT max(rowid) FROM topic_attempt_metrics WHERE turnId = ?)`).run(turnId);
      db.prepare("UPDATE topic_execution SET status = 'prepared', preparedJson = ?, candidate = ? WHERE turnId = ?")
        .run(JSON.stringify(result), result.threadId, turnId);
    });
  }

  function failTurn(turn: ActiveTurn, feedback: string, retry: boolean, retryAfterWebWithdrawal = false) {
    return inboxTransaction(db, () => {
      if (activeTurn()?.turnId !== turn.turnId) throw new Error("Active turn changed during recovery.");
      db.prepare("UPDATE topics SET currentSession = NULL WHERE id = ? AND currentSession = ?")
        .run(turn.topicId, turn.expectedThread);
      // A withdrawal still gets one no-web attempt after the ordinary attempt budget.
      const status = retry && turn.attempt < (retryAfterWebWithdrawal ? 4 : 3) && topic(turn.topicId) ? "retry" : "failed";
      db.prepare(`
        UPDATE topic_execution SET status = ?, feedback = ?, preparedJson = NULL, nextAt = ? WHERE turnId = ?
      `).run(status, feedback, now() + 5_000 * 2 ** (turn.attempt - 1), turn.turnId);
      db.prepare(`
        UPDATE topic_attempt_metrics SET outcome = ?, elapsedMs = coalesce(elapsedMs, max(0, ? - startedAt))
        WHERE rowid = (SELECT max(rowid) FROM topic_attempt_metrics WHERE turnId = ?)
      `).run(status, now(), turn.turnId);
      return status === "failed";
    });
  }

  function researchFor(turnId: string) {
    return db.prepare(`SELECT r.pageKey, r.url, r.publisher, r.outcome, r.evidenceId, s.snapshot
      FROM topic_research r JOIN topic_turns t ON t.id = r.turnId
      LEFT JOIN topic_public_sources s ON s.id = r.evidenceId WHERE t.id = ?`).get(turnId) as {
      pageKey: string; url: string; publisher: string; outcome: "pending" | "available" | "unavailable";
      evidenceId: string | null; snapshot: string | null;
    } | undefined;
  }

  function saveHostedEvidence(turn: ActiveTurn, snapshots: readonly PublicSnapshot[]) {
    return inboxTransaction(db, () => {
      const active = activeTurn();
      if (active?.turnId !== turn.turnId || active.attempt !== turn.attempt
        || active.status !== "running" || !topic(turn.topicId)) throw new Error("Research turn is unavailable.");
      const permission = hostedResearchConsent(turn.topicId);
      const consent = options.expertProcessing ? permission?.command : undefined;
      if ((options.expertProcessing || syntheticOnboarding) && !permission) throw new Error("Hosted research consent is unavailable.");
      for (const snapshot of snapshots) {
        if (snapshot.native?.seed !== nativeEvidenceSeed(turn.turnId, turn.attempt)
          || snapshot.native.consent !== consent) {
          throw new Error("Hosted evidence does not match its turn.");
        }
        const sealed = JSON.stringify(snapshot);
        const { id } = publicEvidence(sealed);
        db.prepare("INSERT INTO topic_public_sources VALUES (?, ?)").run(id, sealed);
        db.prepare("INSERT INTO topic_hosted_sources VALUES (?, ?, ?)").run(turn.turnId, turn.attempt, id);
      }
    });
  }

  function hostedEvidenceFor(turn: ActiveTurn) {
    return db.prepare(`SELECT s.id, s.snapshot FROM topic_hosted_sources h
      JOIN topic_public_sources s ON s.id = h.evidenceId WHERE h.turnId = ? AND h.attempt = ?`)
      .all(turn.turnId, turn.attempt).map((row) => {
        const evidence = publicEvidence(String(row.snapshot));
        if (row.id !== evidence.id || evidence.snapshot.native?.seed !== nativeEvidenceSeed(turn.turnId, turn.attempt)) {
          throw new Error("Hosted evidence identity changed.");
        }
        return evidence;
      });
  }

  function deferResearch(turn: ActiveTurn, page: PublicPage) {
    return inboxTransaction(db, () => {
      if (activeTurn()?.turnId !== turn.turnId || !topic(turn.topicId)) throw new Error("Research turn is unavailable.");
      db.prepare("INSERT INTO topic_research VALUES (?, ?, ?, ?, 'pending', NULL)")
        .run(turn.turnId, page.key, page.url, page.label);
      db.prepare(`UPDATE topic_execution SET status = 'retry', preparedJson = NULL, nextAt = ?, feedback = NULL
        WHERE turnId = ?`).run(now(), turn.turnId);
      db.prepare(`UPDATE topic_attempt_metrics SET outcome = 'research'
        WHERE rowid = (SELECT max(rowid) FROM topic_attempt_metrics WHERE turnId = ?)`).run(turn.turnId);
    });
  }

  function cachedPublicPage(topicId: number, page: PublicPage) {
    const destination = topic(topicId);
    if (!destination) return;
    const found = db.prepare(`SELECT s.snapshot, s.id FROM topic_research r JOIN topic_public_sources s ON s.id = r.evidenceId
      JOIN topic_turns t ON t.id = r.turnId JOIN topics p ON p.id = t.topicId
      WHERE r.url = ? AND r.publisher = ? AND r.outcome = 'available' AND p.botId = ? AND p.grantId = ?
        AND p.authorId = ? AND p.chatId = ? ORDER BY r.rowid DESC LIMIT 1`)
      .get(page.url, page.label, botId, destination.grantId, destination.authorId, destination.chatId);
    if (!found) return;
    const { snapshot, id } = publicEvidence(String(found.snapshot));
    if (id !== found.id) throw new Error("Public source identity changed.");
    if (Date.now() - Date.parse(snapshot.retrievedAt) <= 86_400_000) return snapshot;
  }

  function completeResearch(turnId: string, snapshot?: PublicSnapshot) {
    return inboxTransaction(db, () => {
      const row = db.prepare("SELECT topicId FROM topic_turns WHERE id = ?").get(turnId);
      if (!row || !topic(Number(row.topicId))) return;
      const request = researchFor(turnId);
      if (!request || request.outcome !== "pending") throw new Error("Unexpected public research state.");
      let evidenceId: string | null = null;
      if (snapshot) {
        if (snapshot.url !== request.url || snapshot.publisher !== request.publisher) throw new Error("Public page does not match its request.");
        const sealed = JSON.stringify(snapshot);
        evidenceId = publicEvidence(sealed).id;
        db.prepare("INSERT OR IGNORE INTO topic_public_sources VALUES (?, ?)").run(evidenceId, sealed);
      }
      db.prepare("UPDATE topic_research SET outcome = ?, evidenceId = ? WHERE turnId = ?")
        .run(evidenceId ? "available" : "unavailable", evidenceId, turnId);
    });
  }

  function retryTurn(turnId: string, allowTopic: (id: number) => unknown = topic) {
    return inboxTransaction(db, () => {
      const row = db.prepare("SELECT topicId FROM topic_turns WHERE id = ?").get(turnId);
      if (!row || !topic(Number(row.topicId)) || !allowTopic(Number(row.topicId))) return false;
      const media = db.prepare(`UPDATE topic_media SET status = 'pending', error = NULL WHERE status = 'failed'
        AND sourceId IN (SELECT sourceId FROM topic_turn_inputs WHERE turnId = ?)`).run(turnId);
      const execution = db.prepare(`
        UPDATE topic_execution SET status = 'retry', attempt = 0, nextAt = 0 WHERE turnId = ? AND status = 'failed'
      `).run(turnId);
      return media.changes > 0 || execution.changes === 1;
    });
  }

  function retryDelivery(turnId: string, allowTopic: (id: number) => unknown = topic) {
    return inboxTransaction(db, () => {
      const row = db.prepare(`SELECT topicId, position, state FROM topic_outbox
        WHERE turnId = ? AND state != 'sent' ORDER BY position LIMIT 1`).get(turnId);
      if (!row || row.state !== "failed" || !topic(Number(row.topicId)) || !allowTopic(Number(row.topicId))) return false;
      return db.prepare(`UPDATE topic_outbox SET state = 'pending', nextAt = 0, attempts = 0
        WHERE turnId = ? AND position = ?`).run(turnId, row.position!).changes === 1;
    });
  }

  function transcript(topicId: number, beforeTurnId: string) {
    if (!topic(topicId)) return [];
    const turns = db.prepare(`
      SELECT id FROM topic_turns WHERE topicId = ? AND finalRevision IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM topic_attempt_metrics m WHERE m.turnId = topic_turns.id AND m.attempt = 0)
        AND rowid < (SELECT rowid FROM topic_turns WHERE id = ? AND topicId = ?)
      ORDER BY rowid DESC LIMIT 4
    `).all(topicId, beforeTurnId, topicId).reverse();
    return turns.map(({ id }) => ({
      messages: turnInputs(String(id)).map(({ source }) => ({ id: source.id, text: source.text })),
      replies: (db.prepare(`
        SELECT textJson, messageId, state FROM topic_outbox WHERE turnId = ? ORDER BY position
      `).all(id) as { textJson: string; messageId: number | null; state: string }[]).map((row) => ({
        text: JSON.parse(row.textJson) as string, messageId: row.messageId, delivered: row.state === "sent",
      })),
    }));
  }

  function editContext(topicId: number, sourceId: string, originalId: string) {
    if (!topic(topicId)) return;
    const previous = db.prepare(`
      SELECT u.sourceId, i.turnId FROM topic_updates u LEFT JOIN topic_turn_inputs i USING (sourceId)
      WHERE u.topicId = ? AND (u.sourceId = ? OR u.editedFrom = ?)
        AND u.rowid < (SELECT rowid FROM topic_updates WHERE sourceId = ?)
      ORDER BY u.rowid DESC LIMIT 1
    `).get(topicId, originalId, originalId, sourceId);
    if (typeof previous?.sourceId !== "string") return;
    const source = getSubmission(db, previous.sourceId)!;
    return { id: source.id, text: source.text, turnId: previous.turnId, originalId };
  }

  function linkedReply(topicId: number, reply?: AcceptedUpdate["replyTo"]) {
    const route = topic(topicId);
    if (!route || !reply || reply.chatId !== route.chatId || reply.threadId !== route.threadId) return;
    if (reply.isBot && reply.senderId === botId) {
      const row = db.prepare("SELECT textJson, turnId, position FROM topic_outbox WHERE topicId = ? AND messageId = ? AND state = 'sent'")
        .get(topicId, reply.messageId);
      if (row) return { text: JSON.parse(String(row.textJson)) as string, delivered: true, turnId: String(row.turnId), chunk: Number(row.position) };
    }
    if (!reply.isBot && reply.senderId === route.authorId) {
      const row = db.prepare(`
        SELECT u.sourceId, i.turnId FROM topic_updates u LEFT JOIN topic_turn_inputs i USING (sourceId)
        WHERE u.topicId = ? AND u.messageId = ? AND u.editDate IS ? AND u.textDigest IS ?
        ORDER BY u.rowid DESC LIMIT 1
      `).get(topicId, reply.messageId, reply.editDate ?? null, reply.textDigest ?? null);
      if (typeof row?.sourceId === "string") {
        const original = getSubmission(db, row.sourceId)!;
        return { id: original.id, text: original.text, turnId: typeof row.turnId === "string" ? row.turnId : undefined };
      }
    }
  }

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
      const execution = db.prepare("SELECT * FROM topic_execution WHERE turnId = ?").get(turnId);
      const writer = db.prepare("SELECT revision FROM topic_writer WHERE singleton = 1").get();
      if (writer && turn.finalRevision === null) {
        const prepared = execution?.status === "prepared"
          ? JSON.parse(String(execution.preparedJson)) as PreparedReply : undefined;
        if (!prepared || execution?.base !== writer.revision || execution?.runtimeKey !== runtimeKey
          || prepared.threadId !== threadId || JSON.stringify(prepared.chunks) !== JSON.stringify(chunks)) {
          throw new Error("Turn has no matching prepared result.");
        }
      }
      const previous = db.prepare("SELECT * FROM native_sessions WHERE threadId = ?").get(threadId);
      if (previous && (previous.topicId !== turn.topicId || previous.runtimeKey !== runtimeKey)) {
        throw new Error("Native thread belongs to another topic or runtime.");
      }
      if (turn.finalRevision !== null) {
        const saved = db.prepare("SELECT textJson FROM topic_outbox WHERE turnId = ? AND position >= 0 ORDER BY position").all(turnId);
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
      if (writer) {
        db.prepare("UPDATE topic_execution SET status = 'completed' WHERE turnId = ?").run(turnId);
        db.prepare("UPDATE topic_writer SET revision = ? WHERE singleton = 1").run(revision);
        db.prepare(`UPDATE topic_attempt_metrics SET outcome = 'completed'
          WHERE rowid = (SELECT max(rowid) FROM topic_attempt_metrics WHERE turnId = ?)`).run(turnId);
      }
    });
  }

  function recoverDeliveries() {
    db.prepare("UPDATE topic_outbox SET state = 'failed', uncertain = 1 WHERE state = 'sending'").run();
  }

  async function deliverNext(telegram: Pick<ReturnType<typeof telegramClient>, "replyToTopic">, signal: AbortSignal,
    allowTopic: (id: number) => unknown = topic, safeReply: (text: string) => boolean = () => true) {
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
      const row = ready.find(({ topicId }) => topic(topicId) && allowTopic(topicId));
      if (row) db.prepare(`
        UPDATE topic_outbox SET state = 'sending', attempts = attempts + 1 WHERE turnId = ? AND position = ?
      `).run(row.turnId, row.position);
      return row;
    });
    if (!entry) return false;
    const destination = topic(entry.topicId);
    if (!destination || !allowTopic(destination.id) || signal.aborted) {
      db.prepare(`
        UPDATE topic_outbox SET state = 'pending', attempts = attempts - 1 WHERE turnId = ? AND position = ?
      `).run(entry.turnId, entry.position);
      return false;
    }
    const { chatId, threadId } = destination;
    const body: unknown = JSON.parse(entry.textJson);
    if (typeof body !== "string" || !body.trim() || body.length > 4096 || !safeReply(body)) {
      throw new Error("Unsafe saved reply. Delivery is held for inspection.");
    }
    let messageId: number;
    try {
      messageId = await telegram.replyToTopic({ chatId, threadId }, body, signal);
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

  return { access, accept, control, enrollment, topic, hostedResearchConsent, pendingTurns, turnInputs, session, finalizeTurn, deliverNext, recoverDeliveries,
    progressHeads, progressMessages, topicProcessingStatus,
    noteProgress(topicId: number, messageId: number) {
      db.prepare("INSERT INTO topic_progress_messages VALUES (?, ?)").run(topicId, messageId);
    },
    forgetProgress(topicId: number, messageId: number) {
      db.prepare("DELETE FROM topic_progress_messages WHERE topicId = ? AND messageId = ?").run(topicId, messageId);
    },
    bindWriter, activeTurn, lockNextBatch, claimTurn, noteCandidate, recordUsage, checkThread, prepareTurn, failTurn, retryTurn, retryDelivery,
    transcript, linkedReply, editContext, updateMedia, cachedMedia, finishUnavailable, finishBuiltInReply,
    researchFor, deferResearch, cachedPublicPage, completeResearch, saveHostedEvidence, hostedEvidenceFor,
    verifyIntegrity() {
      if (db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok"
        || db.prepare("PRAGMA foreign_key_check").all().length) throw new Error("Topic SQLite integrity check failed.");
    },
    takeDelayNotice(turnId: string) {
      const turn = activeTurn();
      if (turn?.turnId !== turnId || turn.status !== "running" || !topic(turn.topicId)) return false;
      return db.prepare("UPDATE topic_turns SET delayNotified = 1 WHERE id = ? AND delayNotified = 0").run(turnId).changes === 1;
    },
    close: () => db.close() };
}
