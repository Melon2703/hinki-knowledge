import { createHash } from "node:crypto";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isTelegramId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function privateEnvelope(message: unknown) {
  if (!isRecord(message)) return;
  const { chat, from, message_id: messageId, date, text } = message;
  if (
    !isRecord(chat) || chat.type !== "private" || !isTelegramId(chat.id)
    || !isRecord(from) || from.is_bot !== false || !isTelegramId(from.id)
    || !isTelegramId(messageId) || !isTelegramId(date) || date > 253402300799
  ) return;

  return { chatId: chat.id, authorId: from.id, messageId, date, text };
}

export function privateMessage(update: unknown) {
  if (!isRecord(update) || !isRecord(update.message)) return;
  const envelope = privateEnvelope(update.message);
  if (!envelope || update.message.message_thread_id !== undefined
    || (update.message.is_topic_message !== undefined && update.message.is_topic_message !== false)) return;
  const reply = update.message.reply_to_message;
  const replyTo = isRecord(reply) && isRecord(reply.from) && reply.from.is_bot === true
    && isTelegramId(reply.from.id) && isTelegramId(reply.message_id)
    ? { botId: reply.from.id, messageId: reply.message_id } : undefined;
  return { ...envelope, replyTo };
}

export type TopicRoute = { chatId: number; threadId: number | null };

function threadOf(message: Record<string, unknown>) {
  const { message_thread_id: id, is_topic_message: marked } = message;
  if (marked !== undefined && typeof marked !== "boolean") return;
  if (isTelegramId(id)) return id;
  if (id === undefined && marked !== true) return null;
}

function replyReference(message: unknown) {
  if (!isRecord(message) || !isTelegramId(message.message_id)
    || !isRecord(message.chat) || !isRecord(message.from)
    || !isTelegramId(message.chat.id) || !isTelegramId(message.from.id)
    || typeof message.from.is_bot !== "boolean") return;
  const threadId = threadOf(message);
  const version = isTelegramId(message.edit_date) ? message.edit_date : undefined;
  return {
    chatId: message.chat.id, threadId, messageId: message.message_id,
    ...(version === undefined ? {} : { editDate: version, textDigest: telegramTextDigest(message.text) }),
    senderId: message.from.id, isBot: message.from.is_bot,
  };
}

export function telegramTextDigest(text: unknown) {
  if (typeof text === "string") return createHash("sha256").update(JSON.stringify(text)).digest("hex");
}

function topicService(message: Record<string, unknown>) {
  const kind = (["forum_topic_created", "forum_topic_edited", "forum_topic_closed", "forum_topic_reopened",
    "general_forum_topic_hidden", "general_forum_topic_unhidden"] as const)
    .find((key) => isRecord(message[key]));
  if (!kind) return;
  const details = message[kind] as Record<string, unknown>;
  const name = typeof details.name === "string" && details.name.length <= 256 ? details.name : undefined;
  return { kind, name };
}

export function privateTopicUpdate(update: unknown) {
  if (!isRecord(update) || !isTelegramId(update.update_id)) return;
  const edited = update.message === undefined;
  const message = edited ? update.edited_message : update.message;
  if (!isRecord(message)) return;
  const envelope = privateEnvelope(message);
  if (!envelope) return;
  const service = topicService(message);
  const threadId = threadOf(message);
  const base = { ...envelope, updateId: update.update_id };
  if (threadId === undefined || (threadId === null && service && service.kind.startsWith("forum_"))) {
    return { kind: "malformed-topic" as const, ...base };
  }
  const forwarded = isRecord(message.forward_origin) ? message.forward_origin : undefined;
  const routed = {
    ...base, route: { chatId: base.chatId, threadId },
    isTopicMessage: typeof message.is_topic_message === "boolean" ? message.is_topic_message : undefined,
    replyTo: replyReference(message.reply_to_message),
    forwarded,
  };
  if (edited) {
    const editDate = message.edit_date;
    if (!isTelegramId(editDate) || editDate > 253402300799 || editDate < envelope.date) return;
    return { kind: "edit" as const, ...routed, editDate };
  }
  if (service) return { kind: "service" as const, ...routed, service };
  const attachment = ["animation", "audio", "document", "paid_media", "photo", "sticker", "video",
    "video_note", "voice", "contact", "dice", "game", "poll", "venue", "location", "story"]
    .some((key) => Object.hasOwn(message, key));
  return { kind: "message" as const, ...routed, attachment };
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

export type ReplyOptions = { forceReply?: boolean };

export function telegramClient(token: string) {
  async function call(
    method: "getUpdates" | "sendMessage" | "sendChatAction" | "getMe" | "getWebhookInfo",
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

  function routeParameters(route: TopicRoute) {
    if (!isTelegramId(route.chatId) || (route.threadId !== null && !isTelegramId(route.threadId))) {
      throw new Error("Invalid Telegram destination.");
    }
    return { chat_id: route.chatId, message_thread_id: route.threadId ?? undefined };
  }

  async function send(route: TopicRoute, text: string, signal: AbortSignal, options?: ReplyOptions) {
    return call("sendMessage", {
      ...routeParameters(route), text, link_preview_options: { is_disabled: true },
      reply_markup: options?.forceReply ? { force_reply: true, input_field_placeholder: "Всё верно или ваша поправка" } : undefined,
    }, 10_000, signal);
  }

  function isPrivateDelivery(result: unknown, chatId: number): result is Record<string, unknown> & { message_id: number } {
    return isRecord(result) && isTelegramId(result.message_id) && isRecord(result.chat)
      && result.chat.id === chatId && result.chat.type === "private";
  }

  return {
    async getUpdates(offset: number | undefined, timeout: number, signal: AbortSignal, topics = false) {
      const result = await call("getUpdates", {
        offset, timeout, allowed_updates: topics ? ["message", "edited_message"] : ["message"],
      }, (timeout + 10) * 1000, signal);
      if (!Array.isArray(result)) throw new Error("Invalid Telegram update batch.");
      return result as unknown[];
    },
    async getMe(signal: AbortSignal) {
      const result = await call("getMe", {}, 10_000, signal);
      if (!isRecord(result) || !isTelegramId(result.id) || result.is_bot !== true
        || typeof result.username !== "string" || !/^[A-Za-z0-9_]{5,32}$/.test(result.username)) {
        throw new Error("Telegram bot identity is invalid.");
      }
      return { id: result.id, username: result.username, privateTopics: result.has_topics_enabled === true,
        userTopics: result.allows_users_to_create_topics === true };
    },
    async webhookConfigured(signal: AbortSignal) {
      const result = await call("getWebhookInfo", {}, 10_000, signal);
      if (!isRecord(result) || typeof result.url !== "string") throw new Error("Invalid Telegram webhook status.");
      return result.url !== "";
    },
    async reply(chatId: number, text: string, signal: AbortSignal, options?: ReplyOptions) {
      const result = await send({ chatId, threadId: null }, text, signal, options);
      if (isPrivateDelivery(result, chatId)) return result.message_id;
    },
    async replyToTopic(route: TopicRoute, text: string, signal: AbortSignal) {
      const result = await send(route, text, signal);
      if (!isPrivateDelivery(result, route.chatId) || threadOf(result) !== route.threadId) {
        throw new Error("Telegram did not confirm the requested delivery route.");
      }
      return result.message_id;
    },
    async typeInTopic(route: TopicRoute, signal: AbortSignal) {
      const result = await call("sendChatAction", { ...routeParameters(route), action: "typing" }, 3_000, signal);
      if (result !== true) throw new Error("Telegram did not confirm the chat action.");
    },
  };
}
