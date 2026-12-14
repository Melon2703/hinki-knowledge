import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { inboxTransaction } from "./inbox.ts";
import { isTelegramId } from "./telegram.ts";

const tokenPattern = /^hinki_[A-Za-z0-9_-]{32}$/;
const digest = (token: string) => createHash("sha256").update(token).digest("hex");

const sources = {
  command: "/consent_sources_v2",
  terms: "Я разрешаю Hinki сохранять присланные мной тексты, ссылки, голосовые сообщения, аудио, документы, фото и уточнения в том виде, в котором их передаёт Telegram. Hinki может локально готовить расшифровки аудио и извлекать текст документов, хранить эти материалы и производные заметки и использовать их для подготовки публичных туристических рекомендаций. Я вправе передать эти материалы на таких условиях. Публикация оригиналов требует отдельного разрешения. Отозвать согласие и запросить удаление можно у владельца Hinki.",
} as const;
const cloud = {
  command: "/consent_cloud_v2",
  terms: "Я отдельно разрешаю передавать материалы и производные представления, в том числе расшифровки и текст документов, в облачный сервис OpenAI Codex для анализа и ведения базы знаний Hinki. При проверке по внешним источникам Hinki передаёт только необходимые общедоступные сведения. Личные данные, закрытые ссылки и материалы из переписки не передаются сторонним сайтам для поиска. При отзыве Hinki прекращает дальнейшую обработку. Сроки хранения копий у поставщика зависят от его правил.",
} as const;

const unavailable = "Приглашение недействительно или уже использовано. Попросите владельца Hinki прислать новую ссылку.";
const pending = "Согласия сохранены. Доступ появится после подтверждения владельцем Hinki. Пока не присылайте материалы.";

export function initializeEnrollment(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE topic_invites (
      id TEXT PRIMARY KEY, botId INTEGER NOT NULL, digest TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL CHECK (role = 'expert'), expiresAt INTEGER NOT NULL, revokedAt INTEGER,
      consumedAt INTEGER, authorId INTEGER, chatId INTEGER, startMessageId INTEGER, startDate INTEGER,
      accessRevokedAt INTEGER
    ) STRICT;
    CREATE UNIQUE INDEX topic_one_enrollment ON topic_invites(botId, authorId, chatId)
      WHERE consumedAt IS NOT NULL AND accessRevokedAt IS NULL;
    CREATE TABLE topic_consent_prompts (
      inviteId TEXT NOT NULL REFERENCES topic_invites(id), command TEXT NOT NULL,
      messageId INTEGER NOT NULL, threadId INTEGER, terms TEXT NOT NULL,
      PRIMARY KEY (inviteId, command)
    ) STRICT;
    CREATE TABLE topic_consents (
      inviteId TEXT NOT NULL REFERENCES topic_invites(id), command TEXT NOT NULL, terms TEXT NOT NULL,
      messageId INTEGER NOT NULL, updateId INTEGER NOT NULL, date INTEGER NOT NULL, acceptedAt INTEGER NOT NULL,
      promptMessageId INTEGER NOT NULL,
      PRIMARY KEY (inviteId, command)
    ) STRICT;
    CREATE TABLE topic_invite_attempts (
      botId INTEGER NOT NULL, authorId INTEGER NOT NULL, window INTEGER NOT NULL, count INTEGER NOT NULL,
      PRIMARY KEY (botId, authorId)
    ) STRICT;
  `);
}

type Prompt = { id: string; command: string };
type Notice = { text: string; enrollmentId?: string; prompt?: Prompt };

type CommandEvent = { authorId: number; chatId: number; messageId: number; updateId: number; date: number };

export function topicControl(text: string) {
  return /^\s*\/(?:start|consent_[a-z0-9_]+)(?:@\w+)?(?:\s|$)/i.test(text);
}

export function topicEnrollment(db: DatabaseSync, botId: number, now: () => number) {
  function enrollment(authorId: number, chatId: number) {
    return db.prepare(`
      SELECT id, startDate, startMessageId FROM topic_invites
      WHERE botId = ? AND authorId = ? AND chatId = ? AND consumedAt IS NOT NULL AND accessRevokedAt IS NULL
    `).get(botId, authorId, chatId) as { id: string; startDate: number; startMessageId: number } | undefined;
  }

  function status(id: string): Notice {
    const accepted = db.prepare("SELECT command FROM topic_consents WHERE inviteId = ?").all(id);
    const next = [sources, cloud].find(({ command }) => !accepted.some((row) => row.command === command));
    return next
      ? { text: `Аккаунт привязан. Доступ пока закрыт. ${next.terms}\n\nЕсли согласны, отправьте ${next.command}.`,
        enrollmentId: id, prompt: { id, command: next.command } }
      : { text: pending, enrollmentId: id };
  }

  function allowAttempt(authorId: number) {
    const window = Math.floor(now() / 60_000);
    db.prepare("DELETE FROM topic_invite_attempts WHERE botId = ? AND window < ?").run(botId, window);
    if (db.prepare("SELECT count FROM topic_invite_attempts WHERE botId = ? AND authorId = 0").get(botId)?.count === 60
      || db.prepare("SELECT count FROM topic_invite_attempts WHERE botId = ? AND authorId = ?").get(botId, authorId)?.count === 5) return false;
    const increment = db.prepare(`
      INSERT INTO topic_invite_attempts VALUES (?, ?, ?, 1)
      ON CONFLICT (botId, authorId) DO UPDATE SET count = count + 1
    `);
    increment.run(botId, 0, window);
    increment.run(botId, authorId, window);
    return true;
  }

  function command(event: CommandEvent, text: string): Notice | undefined {
    const { authorId, chatId, messageId, updateId, date } = event;
    if (!isTelegramId(authorId) || authorId !== chatId) return;
    const [action, ...args] = text.trim().split(/\s+/);
    return inboxTransaction(db, () => {
      const current = enrollment(authorId, chatId);
      if (action === "/start") {
        if (!allowAttempt(authorId)) return;
        if (!args.length && current) return status(current.id);
        const token = args[0];
        if (args.length !== 1 || !tokenPattern.test(token)) return { text: unavailable };
        const row = db.prepare(`
          SELECT id FROM topic_invites WHERE botId = ? AND digest = ?
        `).get(botId, digest(token));
        if (!row) return { text: unavailable };
        const id = String(row.id);
        if (current) return current.id === id ? status(id) : { text: unavailable };
        const result = db.prepare(`
          UPDATE topic_invites SET consumedAt = ?, authorId = ?, chatId = ?, startMessageId = ?, startDate = ?
          WHERE id = ? AND expiresAt > ? AND consumedAt IS NULL AND revokedAt IS NULL
        `).run(now(), authorId, chatId, messageId, date, id, now());
        return result.changes === 1 ? status(id) : { text: unavailable };
      }
      if (!current || args.length || messageId <= current.startMessageId || date < current.startDate
        || !allowAttempt(authorId)) return;
      const consent = [sources, cloud].find(({ command }) => command === action);
      if (!consent) return;
      if (consent === cloud && !db.prepare("SELECT 1 FROM topic_consents WHERE inviteId = ? AND command = ?")
        .get(current.id, sources.command)) return status(current.id);
      const prompt = db.prepare(`SELECT messageId, terms FROM topic_consent_prompts
        WHERE inviteId = ? AND command = ?`).get(current.id, action);
      if (!prompt || prompt.terms !== consent.terms || messageId <= Number(prompt.messageId)) return status(current.id);
      db.prepare(`
        INSERT INTO topic_consents VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (inviteId, command) DO NOTHING
      `).run(current.id, consent.command, consent.terms, messageId, updateId, date, now(), prompt.messageId);
      return status(current.id);
    });
  }

  return {
    command,
    activation() {
      return db.prepare(`
        SELECT i.id, i.authorId, a.approvedAt FROM topic_activation a
        JOIN topic_invites i ON i.id = a.inviteId
        WHERE i.botId = ?
      `).get(botId) as { id: string; authorId: number; approvedAt: number } | undefined;
    },
    activeGrant(authorId: number) {
      const row = db.prepare(`
        SELECT i.id, a.authorizedAt FROM topic_activation a JOIN topic_invites i ON i.id = a.inviteId
        WHERE i.botId = ? AND i.authorId = ? AND i.chatId = ? AND i.role = 'expert' AND a.authorizedAt IS NOT NULL
          AND i.consumedAt IS NOT NULL AND i.revokedAt IS NULL AND i.accessRevokedAt IS NULL
          AND EXISTS (SELECT 1 FROM topic_consents WHERE inviteId = i.id AND command = ? AND terms = ?)
          AND EXISTS (SELECT 1 FROM topic_consents WHERE inviteId = i.id AND command = ? AND terms = ?)
      `).get(botId, authorId, authorId, sources.command, sources.terms, cloud.command, cloud.terms);
      return row && { id: String(row.id), from: Number(row.authorizedAt), classification: "expert" as const };
    },
    activate(id: string) {
      return inboxTransaction(db, () => db.prepare(`
        INSERT INTO topic_activation (singleton, inviteId, approvedAt, authorizedAt)
        SELECT 1, i.id, ?, ? FROM topic_invites i WHERE i.id = ? AND i.botId = ?
          AND i.consumedAt IS NOT NULL AND i.revokedAt IS NULL AND i.accessRevokedAt IS NULL
          AND EXISTS (SELECT 1 FROM topic_consents WHERE inviteId = i.id AND command = ? AND terms = ?)
          AND EXISTS (SELECT 1 FROM topic_consents WHERE inviteId = i.id AND command = ? AND terms = ?)
        ON CONFLICT(singleton) DO UPDATE SET authorizedAt = excluded.authorizedAt
        WHERE topic_activation.inviteId = excluded.inviteId AND topic_activation.authorizedAt IS NULL
      `).run(now(), now(), id, botId, sources.command, sources.terms, cloud.command, cloud.terms).changes === 1);
    },
    isEnrolled(authorId: number, chatId: number, id: string) {
      return enrollment(authorId, chatId)?.id === id;
    },
    notePrompt(authorId: number, chatId: number, threadId: number | null, prompt: Prompt, messageId: number) {
      const current = enrollment(authorId, chatId);
      const consent = [sources, cloud].find(({ command }) => command === prompt.command);
      if (current?.id !== prompt.id || !consent || !isTelegramId(messageId)) return;
      db.prepare(`
        INSERT INTO topic_consent_prompts VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (inviteId, command) DO NOTHING
      `).run(prompt.id, prompt.command, messageId, threadId, consent.terms);
    },
    containsToken(value: string) {
      for (const match of value.matchAll(/(?=(hinki_[A-Za-z0-9_-]{32}))/g)) {
        if (db.prepare("SELECT 1 FROM topic_invites WHERE digest = ?").get(digest(match[1]))) return true;
      }
      return false;
    },
    create(username: string) {
      if (!/^[A-Za-z0-9_]{5,32}$/.test(username)) throw new Error("Invalid Telegram bot username.");
      const id = randomUUID();
      const token = "hinki_" + randomBytes(24).toString("base64url");
      db.prepare("INSERT INTO topic_invites (id, botId, digest, role, expiresAt) VALUES (?, ?, ?, 'expert', ?)")
        .run(id, botId, digest(token), now() + 48 * 60 * 60_000);
      return { id, link: `https://t.me/${username}?start=${token}` };
    },
    list() {
      return db.prepare(`
        SELECT id, role, expiresAt, authorId, chatId, consumedAt, revokedAt, accessRevokedAt,
          CASE WHEN accessRevokedAt IS NOT NULL OR revokedAt IS NOT NULL THEN 'revoked'
            WHEN consumedAt IS NOT NULL THEN 'enrolled'
            WHEN expiresAt <= ? THEN 'expired' ELSE 'unused' END AS status,
          (SELECT count(*) FROM topic_consents c WHERE c.inviteId = i.id) AS consents
        FROM topic_invites i WHERE botId = ? ORDER BY rowid
      `).all(now(), botId);
    },
    revoke(id: string) {
      return db.prepare("UPDATE topic_invites SET revokedAt = ? WHERE botId = ? AND id = ? AND consumedAt IS NULL AND revokedAt IS NULL")
        .run(now(), botId, id).changes === 1;
    },
    revokeAccess(id: string) {
      return db.prepare("UPDATE topic_invites SET accessRevokedAt = ? WHERE botId = ? AND id = ? AND consumedAt IS NOT NULL AND accessRevokedAt IS NULL")
        .run(now(), botId, id).changes === 1;
    },
  };
}
