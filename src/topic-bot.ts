import { pollUpdates } from "./bot.ts";
import { topicControl } from "./topic-enrollment.ts";
import type { openTopicState } from "./topic-state.ts";
import { privateTopicUpdate } from "./telegram.ts";
import type { telegramClient } from "./telegram.ts";

const welcome = "Привет! Создайте тему для места, маршрута или вопроса о Грузии. В теме можно писать обычными сообщениями и возвращаться к разговору позже.";
const textOnly = "Пока я принимаю только текст. Пришлите, пожалуйста, описание или ссылку сообщением.";
const invalidText = "Пришлите непустой текст длиной до 4096 символов.";
const unknownEdit = "Я не нашёл исходное сообщение. Пришлите уточнение новым сообщением в этой теме.";

export function pollTopicIntake(
  telegram: Pick<ReturnType<typeof telegramClient>, "getUpdates" | "replyToTopic">,
  state: Pick<ReturnType<typeof openTopicState>, "access" | "accept" | "control" | "enrollment">,
  signal: AbortSignal,
  enrollmentEnabled = true,
  mediaEnabled = false,
) {
  return pollUpdates({
    getUpdates: (offset, timeout, pollingSignal) => telegram.getUpdates(offset, timeout, pollingSignal, true),
  }, async (update) => {
    const event = privateTopicUpdate(update);
    if (!event || event.authorId !== event.chatId) return;
    const { text, authorId, chatId, date } = event;
    const authorized = () => state.access(authorId, chatId, date);
    if (event.kind === "malformed-topic") {
      if (authorized()) console.error("Telegram update rejected because its topic route is invalid.");
      return;
    }

    const { route } = event;
    async function notice(body: string) {
      try {
        return await telegram.replyToTopic(route, body, signal);
      } catch {
        if (!signal.aborted) console.error("Telegram topic notice failed.");
      }
    }

    if (!event.attachment && typeof text === "string" && topicControl(text)) {
      if (event.kind !== "message" || event.forwarded) return;
      if (authorized()) {
        if (state.control(event) && authorized() && /^\s*\/start\b/i.test(text)) await notice(welcome);
        return;
      }
      if (!enrollmentEnabled) return;
      const result = state.enrollment.command(event, text);
      if (!result || (result.enrollmentId && !state.enrollment.isEnrolled(authorId, chatId, result.enrollmentId))) return;
      const id = await notice(result.text);
      if (result.prompt && id) state.enrollment.notePrompt(authorId, chatId, route.threadId, result.prompt, id);
      return;
    }
    if (!authorized()) return;
    if (event.kind === "service") {
      state.accept(event);
      return;
    }

    if (event.attachment && !mediaEnabled) {
      if (state.control(event) && authorized()) await notice(textOnly);
    } else if (event.attachment || typeof text === "string") {
      if (!event.attachment && typeof text === "string" && (!text.trim() || text.length > 4096)) {
        if (state.control(event) && authorized()) await notice(invalidText);
        return;
      }
      if (state.accept(event) === false && state.control(event) && authorized()) await notice(unknownEdit);
    }
  }, signal);
}
