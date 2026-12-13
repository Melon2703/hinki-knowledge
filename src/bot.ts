import { setTimeout as delay } from "node:timers/promises";
import type { Submission } from "./inbox.ts";
import { isRecord, isTelegramId, privateMessage, TelegramError } from "./telegram.ts";
import type { telegramClient } from "./telegram.ts";

type Intake = {
  botId: number;
  allowed?: (authorId: number, chatId: number) => boolean;
  save: (item: Submission) => void;
  receivePrivate?: (item: Submission, replyTo?: number) => { chatId: number; text: string } | undefined;
};

const onboarding = "Привет! Напишите о месте, маршруте или поездке по Грузии обычным сообщением. Ссылку можно вставить в текст. Я подтвержу получение материала.";
const textOnly = "Пока я принимаю только текст. Пришлите, пожалуйста, описание или ссылку текстом.";
const invalidText = "Пришлите непустой текст длиной до 4096 символов.";

export function receive(update: unknown, intake: Intake) {
  const message = privateMessage(update);
  if (!message) return;
  const { chatId, authorId, messageId, date, text } = message;
  if (intake.allowed && !intake.allowed(authorId, chatId)) return;
  if (typeof text !== "string") return { chatId, text: textOnly };
  if (/^\/start(?:\s|$)/.test(text)) return { chatId, text: onboarding };
  if (text.length > 4096 || !text.trim()) return { chatId, text: invalidText };

  const id = `tg-${intake.botId}-${chatId}-${messageId}`;
  const item = {
    id, botId: intake.botId, chatId, messageId, authorId,
    sentAt: new Date(date * 1000).toISOString(),
    receivedAt: new Date().toISOString(),
    text,
  };
  if (intake.receivePrivate) return intake.receivePrivate(item,
    message.replyTo?.botId === intake.botId ? message.replyTo.messageId : undefined);
  intake.save(item);
  return { chatId, text: "Материал получен. Спасибо!" };
}

async function sendReply(
  telegram: ReturnType<typeof telegramClient>,
  reply: { chatId: number; text: string },
  signal: AbortSignal,
) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await telegram.reply(reply.chatId, reply.text, signal);
      return;
    } catch (error) {
      signal.throwIfAborted();
      const transient = !(error instanceof TelegramError)
        || (error.retryAfter <= 5 && (error.code >= 500 || error.code === 429));
      if (attempt === 1 || !transient) break;
      const wait = error instanceof TelegramError ? Math.max(1, error.retryAfter) : 1;
      await delay(wait * 1000, undefined, { signal });
    }
  }
  console.error("Telegram reply failed.");
}

export function poll(telegram: ReturnType<typeof telegramClient>, intake: Intake, signal: AbortSignal) {
  return pollUpdates(telegram, async (update) => {
    const reply = receive(update, intake);
    if (reply) await sendReply(telegram, reply, signal);
  }, signal);
}

export async function pollUpdates(
  telegram: Pick<ReturnType<typeof telegramClient>, "getUpdates">,
  handle: (update: Record<string, unknown>) => Promise<void>,
  signal: AbortSignal,
) {
  let offset: number | undefined;
  let lastProcessedAt = 0;
  while (!signal.aborted) {
    try {
      // Telegram can reset update IDs after a week without updates.
      if (Date.now() - lastProcessedAt >= 86_400_000) offset = undefined;
      const updates = await telegram.getUpdates(offset, 25, signal);
      if (updates.length === 0) offset = undefined;
      for (const update of updates) {
        signal.throwIfAborted();
        if (!isRecord(update) || !isTelegramId(update.update_id) || update.update_id === Number.MAX_SAFE_INTEGER) continue;
        // A failed commit leaves this update unconfirmed so Telegram can redeliver it.
        await handle(update);
        offset = update.update_id + 1;
        lastProcessedAt = Date.now();
      }
    } catch (error) {
      if (signal.aborted) break;
      if (error instanceof TelegramError && [401, 404, 409].includes(error.code)) {
        throw error;
      }
      const detail = error instanceof TelegramError ? error.message : "Network or inbox error";
      console.error(`Polling will retry. ${detail}.`);
      const retryAfter = error instanceof TelegramError ? error.retryAfter : 0;
      await delay(Math.min(Math.max(5, retryAfter), 86_400) * 1000, undefined, { signal })
        .catch((error: unknown) => {
          if (!signal.aborted) throw error;
        });
    }
  }
}
