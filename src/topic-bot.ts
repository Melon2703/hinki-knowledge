import { pollUpdates } from "./bot.ts";
import type { openTopicState } from "./topic-state.ts";
import { privateTopicUpdate } from "./telegram.ts";
import type { telegramClient } from "./telegram.ts";

const welcome = "Привет! Создайте тему для места, маршрута или вопроса о Грузии. В теме можно писать обычными сообщениями и возвращаться к разговору позже.";
const textOnly = "Пока я принимаю только текст. Пришлите, пожалуйста, описание или ссылку сообщением.";
const invalidText = "Пришлите непустой текст длиной до 4096 символов.";

export function pollTopicIntake(
  telegram: Pick<ReturnType<typeof telegramClient>, "getUpdates" | "replyToTopic">,
  state: Pick<ReturnType<typeof openTopicState>, "access" | "accept">,
  signal: AbortSignal,
) {
  return pollUpdates(telegram, async (update) => {
    const event = privateTopicUpdate(update);
    if (!event || !state.access(event.authorId, event.chatId, event.date)) return;
    if (event.kind === "malformed-topic") {
      console.error("Telegram update rejected because its topic route is invalid.");
      return;
    }
    if (event.kind === "edit") return; // Immutable edit intake is added in Stage 2.1.
    if (event.kind === "service") {
      state.accept(event);
      return;
    }

    const { text } = event;
    let notice: string;
    if (typeof text !== "string") {
      if (!event.attachment) return;
      notice = textOnly;
    } else if (/^\/start(?:\s|$)/.test(text)) {
      notice = welcome;
    } else if (!text.trim() || text.length > 4096) {
      notice = invalidText;
    } else {
      state.accept(event);
      return;
    }

    if (!state.access(event.authorId, event.chatId, event.date)) return;
    try {
      await telegram.replyToTopic(event.route, notice, signal);
    } catch {
      if (!signal.aborted) console.error("Telegram topic notice failed.");
    }
  }, signal);
}
