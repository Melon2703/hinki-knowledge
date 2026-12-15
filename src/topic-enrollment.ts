import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { inboxTransaction } from "./inbox.ts";
import { isTelegramId } from "./telegram.ts";
import type { InlineKeyboard, TopicRoute } from "./telegram.ts";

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
const web = {
  command: "/consent_web_v1",
  terms: "Я отдельно соглашаюсь на встроенный веб-поиск OpenAI Codex для проверки общедоступных сведений. Codex формирует запросы и выбирает адреса страниц с учётом текущего и предыдущих сообщений и накопленных заметок. Запросы могут передаваться внешним поисковым службам, а адреса страниц — внешним сайтам. Hinki не может проверить каждый такой запрос до отправки. Hinki инструктирует Codex использовать минимум общедоступных сведений и исключать личные данные, закрытые ссылки, неопубликованные материалы, пароли, токены и лишние детали переписки. Это правило для помощника, а не техническая гарантия: возможна непреднамеренная передача деталей запроса. Для встроенного поиска это согласие заменяет прежнее описание передачи данных внешним источникам в облачном согласии. Оно не разрешает раскрывать конфиденциальные сведения. Вы можете продолжать без встроенного поиска и обратиться к владельцу Hinki для отзыва согласия и остановки дальнейшей обработки.",
} as const;
const consents = [sources, cloud, web] as const;

const unavailable = "Приглашение недействительно или уже использовано. Попросите владельца Hinki прислать новую ссылку.";
const pending = "Согласия сохранены. Доступ пока закрыт. Обратитесь к владельцу Hinki.";
const readyToChat = "Доступ открыт. Можно писать в существующей теме или создать новую.";

export function initializeEnrollmentButtons(db: DatabaseSync) {
  if (!db.prepare("PRAGMA table_info(topic_invites)").all().some(({ name }) => name === "ownerApprovedAt")) {
    db.exec("ALTER TABLE topic_invites ADD COLUMN ownerApprovedAt INTEGER");
  }
  if (!db.prepare("PRAGMA table_info(topic_activation)").all().some(({ name }) => name === "consentUpdateId")) {
    db.exec("ALTER TABLE topic_activation ADD COLUMN consentUpdateId INTEGER");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS topic_enrollment_cards (
      token TEXT PRIMARY KEY, inviteId TEXT NOT NULL REFERENCES topic_invites(id),
      messageId INTEGER NOT NULL, threadId INTEGER, screen TEXT NOT NULL, terms TEXT,
      decision TEXT CHECK (decision IN ('accept','decline')), decidedAt INTEGER, updateId INTEGER,
      usable INTEGER NOT NULL DEFAULT 1 CHECK (usable IN (0,1))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS topic_enrollment_card_scope ON topic_enrollment_cards(inviteId);
  `);
}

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
type Card = { token: string; inviteId: string; screen: string; terms?: string };
type Notice = { text: string; enrollmentId?: string; prompt?: Prompt; keyboard?: InlineKeyboard; card?: Card };

type CommandEvent = { authorId: number; chatId: number; messageId: number; updateId: number; date: number };

export function topicControl(text: string) {
  return /^\s*\/(?:start|consent_[a-z0-9_]+)(?:@\w+)?(?:\s|$)/i.test(text);
}

export function topicEnrollment(db: DatabaseSync, botId: number, now: () => number, expertProcessing: boolean, syntheticEnrollmentAuthor?: number) {
  function enrollment(authorId: number, chatId: number) {
    return db.prepare(`
      SELECT id, startDate, startMessageId FROM topic_invites
      WHERE botId = ? AND authorId = ? AND chatId = ? AND consumedAt IS NOT NULL AND accessRevokedAt IS NULL
    `).get(botId, authorId, chatId) as { id: string; startDate: number; startMessageId: number } | undefined;
  }

  function buttonDecision(id: string, consent: typeof consents[number]) {
    return db.prepare(`SELECT decision FROM topic_enrollment_cards
      WHERE inviteId = ? AND screen = ? AND terms = ? AND decision IS NOT NULL ORDER BY rowid DESC LIMIT 1`)
      .get(id, consent.command, consent.terms);
  }

  function accepted(id: string, consent: typeof consents[number]) {
    const latest = buttonDecision(id, consent);
    if (latest) return latest.decision === "accept";
    return db.prepare("SELECT 1 FROM topic_consents WHERE inviteId = ? AND command = ? AND terms = ?")
      .get(id, consent.command, consent.terms) !== undefined;
  }

  function activateIfConsented(id: string, updateId: number) {
    if (!accepted(id, sources) || !accepted(id, cloud)) return;
    const at = now();
    db.prepare(`
      INSERT OR IGNORE INTO topic_activation (singleton, inviteId, approvedAt, authorizedAt, consentUpdateId)
      SELECT 1, id, ?, ?, ? FROM topic_invites WHERE id = ? AND botId = ?
        AND ownerApprovedAt IS NOT NULL AND ownerApprovedAt <= consumedAt
        AND revokedAt IS NULL AND accessRevokedAt IS NULL
    `).run(at, at, updateId, id, botId);
  }

  function activeGrant(authorId: number) {
    const row = db.prepare(`
      SELECT i.id, a.authorizedAt, a.consentUpdateId FROM topic_activation a JOIN topic_invites i ON i.id = a.inviteId
      WHERE i.botId = ? AND i.authorId = ? AND i.chatId = ? AND i.role = 'expert' AND a.authorizedAt IS NOT NULL
        AND i.consumedAt IS NOT NULL AND i.revokedAt IS NULL AND i.accessRevokedAt IS NULL
    `).get(botId, authorId, authorId);
    if (row && accepted(String(row.id), sources) && accepted(String(row.id), cloud)) {
      return { id: String(row.id), from: Number(row.authorizedAt), consentUpdateId: row.consentUpdateId as number | null,
        classification: "expert" as const };
    }
  }

  function card(id: string, screen: string, active: boolean): Notice {
    const consent = consents.find(({ command }) => command === screen);
    const token = randomBytes(16).toString("base64url");
    const button = (text: string, action: string) => ({ text, callback_data: `hk:${token}:${action}` });
    const base = { enrollmentId: id, card: { token, inviteId: id, screen, terms: consent?.terms } };
    if (consent) {
      const requiredAlreadyAccepted = consent !== web && accepted(id, consent);
      const label = consent === sources ? "Хранение и использование материалов"
        : consent === cloud ? "Обработка в OpenAI Codex" : "Веб-поиск по желанию";
      const choices = requiredAlreadyAccepted ? [] : consent === web
        ? [[button("Разрешить веб-поиск", "yes"), button("Без веб-поиска", "no")]]
        : [[button("Принимаю", "yes"), button("Не принимаю", "no")]];
      return { ...base, text: `${consent === web && active ? readyToChat + "\n\n" : ""}${label}\n\n${consent.terms}`,
        keyboard: { inline_keyboard: [...choices, [button("Настройки", "back")]] } };
    }
    const webStatus = accepted(id, web) ? "разрешён" : "выключен";
    const ready = accepted(id, sources) && accepted(id, cloud);
    const intro = active ? readyToChat
      : ready ? pending : "Для работы нужны согласия на хранение и обработку материалов.";
    return { ...base, text: `${intro}\nВеб-поиск ${webStatus}.\n\n${screen === "help"
      ? "Пишите в теме обычными сообщениями. Если обработка зависла, напишите владельцу Hinki: он может проверить очередь и повторить обработку сохранённого сообщения. К нему также можно обратиться за отзывом основных согласий и удалением данных."
      : "Здесь можно прочитать условия и изменить разрешение на веб-поиск."}`,
      keyboard: { inline_keyboard: [
        [button("Хранение материалов", "sources"), button("Облачная обработка", "cloud")],
        [button("Веб-поиск", "web"), button("Помощь", "help")],
        [button("Проверить обработку", "status")],
      ] } };
  }

  function status(id: string, processingActive: boolean, buttons = false): Notice {
    const next = consents.find((consent) => !accepted(id, consent));
    if (buttons) return card(id, next && !processingActive && (next !== web || !buttonDecision(id, web))
      ? next.command : "settings", processingActive);
    const intro = next === web
      ? (processingActive ? readyToChat : pending)
      : "Аккаунт привязан. Доступ пока закрыт.";
    return next
      ? { text: `${intro}\n\n${next.terms}\n\nЕсли согласны, отправьте ${next.command}.`,
        enrollmentId: id, prompt: { id, command: next.command } }
      : { text: processingActive
        ? "Согласие на веб-поиск сохранено. Вы можете продолжать разговор в существующей теме или создать новую."
        : pending, enrollmentId: id };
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

  function command(event: CommandEvent, text: string, processingActive = false, buttons = false): Notice | undefined {
    const { authorId, chatId, messageId, updateId, date } = event;
    if (!isTelegramId(authorId) || authorId !== chatId) return;
    const [action, ...args] = text.trim().split(/\s+/);
    return inboxTransaction(db, () => {
      const current = enrollment(authorId, chatId);
      if (processingActive && !current) return;
      if (action === "/start") {
        if (!allowAttempt(authorId)) return;
        if (!args.length && current) return status(current.id, processingActive, buttons);
        if (syntheticEnrollmentAuthor !== undefined && authorId !== syntheticEnrollmentAuthor) return;
        const token = args[0];
        if (args.length !== 1 || !tokenPattern.test(token)) return { text: unavailable };
        const row = db.prepare(`
          SELECT id FROM topic_invites WHERE botId = ? AND digest = ?
            AND (? IS NULL OR ownerApprovedAt IS NOT NULL)
        `).get(botId, digest(token), syntheticEnrollmentAuthor ?? null);
        if (!row) return { text: unavailable };
        const id = String(row.id);
        if (current) return current.id === id ? status(id, processingActive, buttons) : { text: unavailable };
        const result = db.prepare(`
          UPDATE topic_invites SET consumedAt = ?, authorId = ?, chatId = ?, startMessageId = ?, startDate = ?
          WHERE id = ? AND expiresAt > ? AND consumedAt IS NULL AND revokedAt IS NULL
        `).run(now(), authorId, chatId, messageId, date, id, now());
        return result.changes === 1 ? status(id, false, buttons) : { text: unavailable };
      }
      if (!current || args.length || messageId <= current.startMessageId || date < current.startDate
        || !allowAttempt(authorId)) return;
      const consent = consents.find(({ command }) => command === action);
      if (!consent) return;
      if ((consent !== sources && !accepted(current.id, sources))
        || (consent === web && !accepted(current.id, cloud))) return status(current.id, processingActive);
      const prompt = db.prepare(`SELECT messageId, terms FROM topic_consent_prompts
        WHERE inviteId = ? AND command = ?`).get(current.id, action);
      if (!prompt || prompt.terms !== consent.terms || messageId <= Number(prompt.messageId)) return status(current.id, processingActive);
      db.prepare(`
        INSERT INTO topic_consents VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (inviteId, command) DO NOTHING
      `).run(current.id, consent.command, consent.terms, messageId, updateId, date, now(), prompt.messageId);
      if (consent === cloud) activateIfConsented(current.id, updateId);
      return status(current.id, processingActive || (expertProcessing && Boolean(activeGrant(authorId))));
    });
  }

  return {
    command,
    noteCard(authorId: number, route: TopicRoute, shown: Card, messageId: number) {
      if (enrollment(authorId, route.chatId)?.id !== shown.inviteId || !isTelegramId(messageId)) return;
      db.prepare(`INSERT INTO topic_enrollment_cards(token, inviteId, messageId, threadId, screen, terms)
        VALUES (?, ?, ?, ?, ?, ?)`).run(shown.token, shown.inviteId, messageId, route.threadId, shown.screen, shown.terms ?? null);
    },
    callback(event: { botId: number; authorId: number; route: TopicRoute; messageId: number; data: string; updateId: number },
      active: boolean, checkStatus: () => string = () => "Доступ пока закрыт. Проверьте согласия или обратитесь к владельцу.") {
      const match = /^hk:([A-Za-z0-9_-]{22}):(yes|no|back|sources|cloud|web|help|status)$/.exec(event.data);
      if (!match || event.botId !== botId || event.authorId !== event.route.chatId) return;
      return inboxTransaction(db, () => {
        const current = enrollment(event.authorId, event.route.chatId);
        if (!current) return;
        const row = db.prepare(`SELECT * FROM topic_enrollment_cards WHERE inviteId = ? ORDER BY rowid DESC LIMIT 1`).get(current.id);
        const [, token, action] = match;
        if (!row || row.usable !== 1 || row.token !== token || row.messageId !== event.messageId || row.threadId !== event.route.threadId) return;
        const consent = consents.find(({ command }) => command === row.screen);
        if (!consent) {
          const screens = { sources: sources.command, cloud: cloud.command, web: web.command, help: "help" } as const;
          if (row.screen !== "settings" && row.screen !== "help") return;
          if (action === "status") return { text: checkStatus(), next: undefined };
          if (!Object.hasOwn(screens, action)) return;
          const next = screens[action as keyof typeof screens];
          return { text: "", next: card(current.id, next, active) };
        }
        if (row.terms !== consent.terms) return;
        if (action === "back") return { text: "", next: card(current.id, "settings", active) };
        if (action !== "yes" && action !== "no") return;
        const nextScreen = (accept: boolean) => accept && consent === sources ? cloud.command
          : accept && consent === cloud ? web.command : "settings";
        if (row.decision) return { text: "Выбор уже сохранён.", next: card(current.id, nextScreen(row.decision === "accept"), active) };
        if (consent !== web && accepted(current.id, consent)) return;
        if ((consent !== sources && !accepted(current.id, sources))
          || (consent === web && !accepted(current.id, cloud))) {
          return { text: "Сначала подтвердите предыдущие условия.", next: status(current.id, active, true) };
        }
        db.prepare(`UPDATE topic_enrollment_cards SET decision = ?, decidedAt = ?, updateId = ? WHERE token = ?`)
          .run(action === "yes" ? "accept" : "decline", now(), event.updateId, token);
        if (consent === cloud && action === "yes") activateIfConsented(current.id, event.updateId);
        const processingActive = active || (expertProcessing && Boolean(activeGrant(event.authorId)));
        return { text: action === "yes" ? "Согласие сохранено." : "Отказ сохранён.",
          next: card(current.id, nextScreen(action === "yes"), processingActive) };
      });
    },
    activation() {
      return db.prepare(`
        SELECT i.id, i.authorId, a.approvedAt FROM topic_activation a
        JOIN topic_invites i ON i.id = a.inviteId
        WHERE i.botId = ?
      `).get(botId) as { id: string; authorId: number; approvedAt: number } | undefined;
    },
    activeGrant,
    webConsentCommand(inviteId: string) {
      return accepted(inviteId, web) ? web.command : undefined;
    },
    webConsent(inviteId: string) {
      if (!accepted(inviteId, web)) return;
      const lastWithdrawal = db.prepare(`SELECT token FROM topic_enrollment_cards
        WHERE inviteId = ? AND screen = ? AND terms = ? AND decision = 'decline' ORDER BY rowid DESC LIMIT 1`)
        .get(inviteId, web.command, web.terms);
      return { command: web.command, withdrawal: lastWithdrawal ? String(lastWithdrawal.token) : null };
    },
    isEnrolled(authorId: number, chatId: number, id: string) {
      return enrollment(authorId, chatId)?.id === id;
    },
    notePrompt(authorId: number, chatId: number, threadId: number | null, prompt: Prompt, messageId: number) {
      const current = enrollment(authorId, chatId);
      const consent = consents.find(({ command }) => command === prompt.command);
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
    create(username: string, ownerApproved = false) {
      if (!/^[A-Za-z0-9_]{5,32}$/.test(username)) throw new Error("Invalid Telegram bot username.");
      const id = randomUUID();
      const token = "hinki_" + randomBytes(24).toString("base64url");
      const at = now();
      inboxTransaction(db, () => {
        if (ownerApproved && (db.prepare("SELECT 1 FROM topic_activation").get() || db.prepare(`
          SELECT 1 FROM topic_invites WHERE botId = ? AND revokedAt IS NULL AND accessRevokedAt IS NULL
            AND (consumedAt IS NOT NULL OR expiresAt > ?)
            AND (? IS NULL OR consumedAt IS NOT NULL OR ownerApprovedAt IS NOT NULL)
        `).get(botId, at, syntheticEnrollmentAuthor ?? null))) throw new Error("This expert workspace already has an invite or enrollment.");
        db.prepare("INSERT INTO topic_invites (id, botId, digest, role, expiresAt, ownerApprovedAt) VALUES (?, ?, ?, 'expert', ?, ?)")
          .run(id, botId, digest(token), at + 48 * 60 * 60_000, ownerApproved ? at : null);
      });
      return { id, link: `https://t.me/${username}?start=${token}` };
    },
    list() {
      const rows = db.prepare(`
        SELECT id, role, expiresAt, authorId, chatId, consumedAt, revokedAt, accessRevokedAt,
          CASE WHEN accessRevokedAt IS NOT NULL OR revokedAt IS NOT NULL THEN 'revoked'
            WHEN consumedAt IS NOT NULL THEN 'enrolled'
            WHEN expiresAt <= ? THEN 'expired' ELSE 'unused' END AS status
        FROM topic_invites i WHERE botId = ? ORDER BY rowid
      `).all(now(), botId) as { id: string; role: string; expiresAt: number; authorId: number | null; chatId: number | null;
        consumedAt: number | null; revokedAt: number | null; accessRevokedAt: number | null; status: string }[];
      return rows.map((row) => ({
        ...row, consents: consents.filter((consent) => accepted(row.id, consent)).length,
      }));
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
