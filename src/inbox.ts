import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

export const inboxPath = fileURLToPath(new URL("../data/inbox.sqlite", import.meta.url));

export type Submission = {
  id: string;
  botId: number;
  chatId: number;
  messageId: number;
  authorId: number;
  sentAt: string;
  receivedAt: string;
  text: string;
};

type StoredSubmission = Omit<Submission, "text"> & { textJson: string };

export function createSubmissionsTable(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS submissions (
      id TEXT PRIMARY KEY NOT NULL,
      botId INTEGER NOT NULL,
      chatId INTEGER NOT NULL,
      messageId INTEGER NOT NULL,
      authorId INTEGER NOT NULL,
      sentAt TEXT NOT NULL,
      receivedAt TEXT NOT NULL,
      textJson TEXT NOT NULL
    ) STRICT;
  `);
}

export function inboxTransaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

export function openInboxDatabase(path: string, readOnly = false) {
  if (!readOnly) mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path, { readOnly });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    if (!readOnly) {
      db.exec("PRAGMA synchronous = EXTRA");
      createSubmissionsTable(db);
    }

    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function getSubmission(db: DatabaseSync, id: string): Submission | undefined {
  const row = db.prepare("SELECT * FROM submissions WHERE id = ?").get(id) as StoredSubmission | undefined;
  if (!row) return;
  // JSON escapes embedded NULs, which Node 24.3 truncates when reading SQLite TEXT.
  const { textJson, ...metadata } = row;
  return { ...metadata, text: JSON.parse(textJson) as string };
}

export function saveSubmission(db: DatabaseSync, item: Submission) {
  db.prepare(`
    INSERT INTO submissions
      (id, botId, chatId, messageId, authorId, sentAt, receivedAt, textJson)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO NOTHING
  `).run(
    item.id, item.botId, item.chatId, item.messageId, item.authorId,
    item.sentAt, item.receivedAt, JSON.stringify(item.text),
  );
}

export function openInbox(path: string, readOnly = false) {
  const db = openInboxDatabase(path, readOnly);
  return {
    save: (item: Submission) => saveSubmission(db, item),
    list() {
      return db.prepare(`
        SELECT id, authorId, sentAt, receivedAt
        FROM submissions ORDER BY receivedAt, id
      `).all();
    },
    get(id: string) {
      return getSubmission(db, id);
    },
    close() {
      db.close();
    },
  };
}
