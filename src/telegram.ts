export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isTelegramId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function privateMessage(update: unknown) {
  if (!isRecord(update) || !isRecord(update.message)) return;
  const { chat, from, message_id: messageId, date, text } = update.message;
  if (
    !isRecord(chat) || chat.type !== "private" || !isTelegramId(chat.id)
    || !isRecord(from) || from.is_bot !== false || !isTelegramId(from.id)
    || !isTelegramId(messageId) || !isTelegramId(date) || date > 253402300799
  ) return;

  return { chatId: chat.id, authorId: from.id, messageId, date, text };
}

export class TelegramError extends Error {
  readonly code: number;
  readonly retryAfter: number;

  constructor(code: number, retryAfter = 0) {
    super(`Telegram API error (${code})`);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export function telegramClient(token: string) {
  async function call(
    method: "getUpdates" | "sendMessage",
    body: Record<string, unknown>,
    timeout: number,
    signal: AbortSignal,
  ): Promise<unknown> {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    });
    const result: unknown = await response.json().catch(() => undefined);
    if (response.ok && isRecord(result) && result.ok === true) return result.result;
    const code = isRecord(result) && isTelegramId(result.error_code)
      ? result.error_code
      : response.status;
    const parameters = isRecord(result) && isRecord(result.parameters) ? result.parameters : {};
    const retryAfter = isTelegramId(parameters.retry_after) ? parameters.retry_after : 0;
    throw new TelegramError(code, retryAfter);
  }

  return {
    async getUpdates(offset: number | undefined, timeout: number, signal: AbortSignal) {
      const result = await call("getUpdates", {
        offset, timeout, allowed_updates: ["message"],
      }, (timeout + 10) * 1000, signal);
      if (!Array.isArray(result)) throw new Error("Invalid Telegram update batch.");
      return result as unknown[];
    },
    async reply(chatId: number, text: string, signal: AbortSignal) {
      await call("sendMessage", { chat_id: chatId, text }, 10_000, signal);
    },
  };
}
