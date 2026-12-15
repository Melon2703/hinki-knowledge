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

export const attachmentLimit = 16_000_000;
export type TelegramAttachment = {
  kind: string;
  fileId?: string;
  uniqueId?: string;
  size?: number;
  filename?: string;
  mime?: string;
  duration?: number;
  mediaGroup?: string;
  metadata: unknown;
};

function attachmentOf(message: Record<string, unknown>): TelegramAttachment | undefined {
  const kind = ["animation", "audio", "document", "paid_media", "photo", "sticker", "video",
    "video_note", "voice", "contact", "dice", "game", "poll", "venue", "location", "story"]
    .find((key) => Object.hasOwn(message, key));
  if (!kind) return;
  const metadata = message[kind];
  const variants = Array.isArray(metadata) ? metadata : [metadata];
  const file = variants.filter(isRecord).reduce<Record<string, unknown> | undefined>((best, item) => {
    const area = (image: Record<string, unknown>) => Number(image.width ?? 0) * Number(image.height ?? 0);
    return !best || area(item) > area(best) ? item : best;
  }, undefined);
  return {
    kind, metadata, fileId: typeof file?.file_id === "string" ? file.file_id : undefined,
    uniqueId: typeof file?.file_unique_id === "string" ? file.file_unique_id : undefined,
    size: isTelegramId(file?.file_size) ? file.file_size : undefined,
    filename: typeof file?.file_name === "string" ? file.file_name : undefined,
    mime: typeof file?.mime_type === "string" ? file.mime_type : undefined,
    duration: isTelegramId(file?.duration) ? file.duration : undefined,
    mediaGroup: typeof message.media_group_id === "string" ? message.media_group_id : undefined,
  };
}

export type TopicRoute = { chatId: number; threadId: number | null };
export type InlineKeyboard = { inline_keyboard: { text: string; callback_data: string }[][] };

function threadOf(message: Record<string, unknown>) {
  const { message_thread_id: id, is_topic_message: marked } = message;
  if (marked !== undefined && typeof marked !== "boolean") return;
  if (isTelegramId(id)) return id;
  if (id === undefined && marked !== true) return null;
}

export function privateTopicCallback(update: unknown) {
  if (!isRecord(update) || !isTelegramId(update.update_id) || !isRecord(update.callback_query)) return;
  const { id, from, message, data } = update.callback_query;
  if (typeof id !== "string" || !id.length || id.length > 128) return;
  const base = { id, updateId: update.update_id };
  if (!isRecord(from) || from.is_bot !== false || !isTelegramId(from.id)
    || !isRecord(message) || !isTelegramId(message.date) || !isTelegramId(message.message_id)
    || !isRecord(message.chat) || message.chat.type !== "private" || message.chat.id !== from.id
    || !isRecord(message.from) || message.from.is_bot !== true || !isTelegramId(message.from.id)
    || typeof data !== "string" || Buffer.byteLength(data) > 64) return base;
  const threadId = threadOf(message);
  if (threadId === undefined) return base;
  return { ...base, interaction: { authorId: from.id, botId: message.from.id, messageId: message.message_id,
    route: { chatId: from.id, threadId }, data } };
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
    ...(version === undefined ? {} : { editDate: version, textDigest: telegramTextDigest(message.text ?? message.caption) }),
    senderId: message.from.id, isBot: message.from.is_bot,
  };
}

export function telegramTextDigest(text: unknown) {
  if (typeof text === "string") return createHash("sha256").update(JSON.stringify(text)).digest("hex");
}

type LinkEntity = { type: "url" | "text_link"; offset: number; length: number; url?: string };

function linkEntities(value: unknown): LinkEntity[] | undefined {
  if (!Array.isArray(value)) return;
  const links = value.flatMap<LinkEntity>((entity) => {
    if (!isRecord(entity) || (entity.type !== "url" && entity.type !== "text_link")
      || !Number.isSafeInteger(entity.offset) || Number(entity.offset) < 0 || !isTelegramId(entity.length)) return [];
    if (entity.type === "text_link" && (typeof entity.url !== "string" || entity.url.length > 4096)) return [];
    return [{ type: entity.type, offset: Number(entity.offset), length: entity.length,
      ...(entity.type === "text_link" ? { url: entity.url as string } : {}) }];
  });
  if (links.length) return links;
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
    text: envelope.text ?? message.caption,
    attachment: attachmentOf(message),
    links: linkEntities(envelope.text === undefined ? message.caption_entities : message.entities),
  };
  if (edited) {
    const editDate = message.edit_date;
    if (!isTelegramId(editDate) || editDate > 253402300799 || editDate < envelope.date) return;
    return { kind: "edit" as const, ...routed, editDate };
  }
  if (service) return { kind: "service" as const, ...routed, service };
  return { kind: "message" as const, ...routed };
}

export class MediaSizeError extends Error {}

export class TelegramError extends Error {
  readonly code: number;
  readonly retryAfter: number;

  constructor(code: number, retryAfter = 0) {
    super(`Telegram API error (${code})`);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export type ReplyOptions = { forceReply?: boolean; keyboard?: InlineKeyboard; silent?: boolean };

export function telegramClient(token: string) {
  async function call(
    method: "getUpdates" | "sendMessage" | "sendChatAction" | "getMe" | "getWebhookInfo" | "getFile"
      | "answerCallbackQuery" | "editMessageReplyMarkup" | "editMessageText" | "deleteMessage" | "setMyCommands",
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
      disable_notification: options?.silent || undefined,
      reply_markup: options?.keyboard ?? (options?.forceReply ? { force_reply: true, input_field_placeholder: "Всё верно или ваша поправка" } : undefined),
    }, options?.silent ? 3_000 : 10_000, signal);
  }

  function isPrivateDelivery(result: unknown, chatId: number): result is Record<string, unknown> & { message_id: number } {
    return isRecord(result) && isTelegramId(result.message_id) && isRecord(result.chat)
      && result.chat.id === chatId && result.chat.type === "private";
  }

  return {
    async downloadAttachment(attachment: TelegramAttachment, signal: AbortSignal, authorized: () => boolean) {
      if (!attachment.fileId || !attachment.uniqueId || !authorized()) throw new Error("Attachment unavailable.");
      const result = await call("getFile", { file_id: attachment.fileId }, 10_000, signal);
      if (!isRecord(result) || result.file_unique_id !== attachment.uniqueId || !authorized()
        || typeof result.file_path !== "string"
        || !result.file_path.split("/").every((part) => /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(part))) {
        throw new Error("Invalid Telegram attachment reference.");
      }
      if (isTelegramId(result.file_size) && result.file_size > attachmentLimit) throw new MediaSizeError();
      const response = await fetch(`https://api.telegram.org/file/bot${token}/${result.file_path}`, {
        redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new TelegramError(response.status);
      }
      const reader = response.body.getReader();
      const chunks: Buffer[] = [];
      let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!authorized()) throw new Error("Attachment authorization expired.");
          size += value.length;
          if (size > attachmentLimit) throw new MediaSizeError();
          chunks.push(Buffer.from(value));
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }
      const expected = [attachment.size, result.file_size].filter(isTelegramId);
      if (!size || expected.some((length) => length !== size)) throw new Error("Incomplete Telegram attachment.");
      return Buffer.concat(chunks, size);
    },
    async getUpdates(offset: number | undefined, timeout: number, signal: AbortSignal, topics = false) {
      const result = await call("getUpdates", {
        offset, timeout, allowed_updates: topics ? ["message", "edited_message", "callback_query"] : ["message"],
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
    async replyToTopic(route: TopicRoute, text: string, signal: AbortSignal, options?: ReplyOptions) {
      const result = await send(route, text, signal, options);
      if (!isPrivateDelivery(result, route.chatId) || threadOf(result) !== route.threadId) {
        throw new Error("Telegram did not confirm the requested delivery route.");
      }
      return result.message_id;
    },
    async answerCallback(id: string, text: string, signal: AbortSignal) {
      await call("answerCallbackQuery", { callback_query_id: id, text, cache_time: 0 }, 2_000, signal);
    },
    async setContributorMenu(signal: AbortSignal) {
      await call("setMyCommands", { scope: { type: "all_private_chats" },
        commands: [{ command: "start", description: "Настройки и помощь" }] }, 3_000, signal);
    },
    async removeButtons(chatId: number, messageId: number, signal: AbortSignal) {
      await call("editMessageReplyMarkup", { chat_id: chatId, message_id: messageId,
        reply_markup: { inline_keyboard: [] } }, 3_000, signal);
    },
    async editProgress(chatId: number, messageId: number, text: string, signal: AbortSignal) {
      await call("editMessageText", { chat_id: chatId, message_id: messageId, text }, 3_000, signal);
    },
    async deleteProgress(chatId: number, messageId: number, signal: AbortSignal) {
      await call("deleteMessage", { chat_id: chatId, message_id: messageId }, 3_000, signal);
    },
    async typeInTopic(route: TopicRoute, signal: AbortSignal) {
      const result = await call("sendChatAction", { ...routeParameters(route), action: "typing" }, 3_000, signal);
      if (result !== true) throw new Error("Telegram did not confirm the chat action.");
    },
  };
}
