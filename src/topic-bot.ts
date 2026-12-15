import { pollUpdates } from "./bot.ts";
import { topicControl } from "./topic-enrollment.ts";
import type { openTopicState } from "./topic-state.ts";
import { privateTopicCallback, privateTopicUpdate } from "./telegram.ts";
import type { ReplyOptions, telegramClient, TopicRoute } from "./telegram.ts";

const welcome = "Привет! Создайте тему для места, маршрута или вопроса о Грузии. В теме можно писать обычными сообщениями и возвращаться к разговору позже.";
const textOnly = "Пока я принимаю только текст. Пришлите, пожалуйста, описание или ссылку сообщением.";
const invalidText = "Пришлите непустой текст длиной до 4096 символов.";
const unknownEdit = "Я не нашёл исходное сообщение. Пришлите уточнение новым сообщением в этой теме.";

export function pollTopicIntake(
  telegram: Pick<ReturnType<typeof telegramClient>, "getUpdates" | "replyToTopic">
    & Partial<Pick<ReturnType<typeof telegramClient>, "answerCallback" | "removeButtons">>,
  state: Pick<ReturnType<typeof openTopicState>, "access" | "accept" | "control" | "enrollment" | "topicProcessingStatus">,
  signal: AbortSignal,
  enrollmentEnabled = true,
  mediaEnabled = false,
) {
  type Notice = NonNullable<ReturnType<typeof state.enrollment.command>>;
  const buttons = Boolean(telegram.answerCallback && telegram.removeButtons);
  async function notice(route: TopicRoute, body: string, options?: ReplyOptions) {
    try {
      return await telegram.replyToTopic(route, body, signal, options);
    } catch {
      if (!signal.aborted) console.error("Telegram topic notice failed.");
    }
  }
  async function show(authorId: number, route: TopicRoute, result: Notice) {
    if (result.enrollmentId && !state.enrollment.isEnrolled(authorId, route.chatId, result.enrollmentId)) return;
    const id = await notice(route, result.text, result.keyboard ? { keyboard: result.keyboard } : undefined);
    if (!id) return;
    if (result.card) state.enrollment.noteCard(authorId, route, result.card, id);
    if (result.prompt) state.enrollment.notePrompt(authorId, route.chatId, route.threadId, result.prompt, id);
    return true;
  }
  return pollUpdates({
    getUpdates: (offset, timeout, pollingSignal) => telegram.getUpdates(offset, timeout, pollingSignal, true),
  }, async (update) => {
    const query = privateTopicCallback(update);
    if (query) {
      const interaction = "interaction" in query ? query.interaction : undefined;
      const result = interaction && enrollmentEnabled && buttons
        ? state.enrollment.callback({ ...interaction, updateId: query.updateId },
          Boolean(state.access(interaction.authorId, interaction.route.chatId)),
          () => state.topicProcessingStatus(interaction.authorId, interaction.route)) : undefined;
      await telegram.answerCallback?.(query.id, result ? result.text : "Эта кнопка больше недоступна.", signal)
        .catch(() => undefined);
      if (interaction && result?.next) {
        if (await show(interaction.authorId, interaction.route, result.next)) {
          await telegram.removeButtons?.(interaction.route.chatId, interaction.messageId, signal).catch(() => undefined);
        }
      }
      return;
    }
    const event = privateTopicUpdate(update);
    if (!event || event.authorId !== event.chatId) return;
    const { text, authorId, chatId, date } = event;
    const authorized = () => state.access(authorId, chatId, date, event.updateId);
    if (event.kind === "malformed-topic") {
      if (authorized()) console.error("Telegram update rejected because its topic route is invalid.");
      return;
    }

    const { route } = event;
    if (!event.attachment && typeof text === "string" && topicControl(text)) {
      if (event.kind !== "message" || event.forwarded) return;
      const active = Boolean(authorized());
      if (active && (!state.control(event) || !authorized())) return;
      const result = enrollmentEnabled && state.enrollment.command(event, text, active, buttons);
      if (!result && active && /^\s*\/start\b/i.test(text)) await notice(route, welcome);
      if (result) await show(authorId, route, result);
      return;
    }
    if (!authorized()) return;
    if (event.kind === "service") {
      state.accept(event);
      return;
    }

    if (event.attachment && !mediaEnabled) {
      if (state.control(event) && authorized()) await notice(route, textOnly);
    } else if (event.attachment || typeof text === "string") {
      if (!event.attachment && typeof text === "string" && (!text.trim() || text.length > 4096)) {
        if (state.control(event) && authorized()) await notice(route, invalidText);
        return;
      }
      if (state.accept(event) === false && state.control(event) && authorized()) await notice(route, unknownEdit);
    }
  }, signal);
}
