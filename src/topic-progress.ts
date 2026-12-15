import { TelegramError } from "./telegram.ts";
import type { telegramClient } from "./telegram.ts";
import type { openTopicState } from "./topic-state.ts";

export type TopicActivity = {
  turnId: string; topicId: number; phase: "media" | "voice" | "document" | "model" | "web" | "saving";
};
type State = Pick<ReturnType<typeof openTopicState>, "progressHeads" | "progressMessages" | "noteProgress" | "forgetProgress">;
type Transport = Pick<ReturnType<typeof telegramClient>, "replyToTopic" | "editProgress" | "deleteProgress" | "typeInTopic">;
type Message = ReturnType<State["progressMessages"]>[number];
const labels: Record<TopicActivity["phase"], string> = {
  media: "Подготавливаю вложение…", voice: "Расшифровываю аудио…", document: "Извлекаю текст документа…",
  model: "Обрабатываю информацию…", web: "Проверяю сведения в интернете…", saving: "Сохраняю уточнения…",
};

async function clearMessage(telegram: Transport, state: State, message: Message, signal: AbortSignal) {
  try {
    await telegram.deleteProgress(message.chatId, message.messageId, signal);
  } catch (error) {
    if (!(error instanceof TelegramError && error.code === 400)) throw error;
  }
  state.forgetProgress(message.topicId, message.messageId);
}

export async function clearTopicProgress(telegram: Transport, state: State) {
  const signal = AbortSignal.timeout(4_000);
  for (const message of state.progressMessages()) {
    if (signal.aborted) break;
    await clearMessage(telegram, state, message, signal).catch(() => undefined);
  }
}

export function topicProgress(telegram: Transport, state: State, now = Date.now) {
  const sent = new Map<number, { label: string; nextAt: number; typing?: boolean }>();
  let retryAt = 0;
  return async (activity: TopicActivity | undefined, signal: AbortSignal) => {
    if (signal.aborted || now() < retryAt) return;
    const wanted = new Map(state.progressHeads().map((head) => [head.topicId, head]));
    const existing = new Map(state.progressMessages().map((message) => [message.topicId, message]));
    for (const topicId of sent.keys()) if (!wanted.has(topicId) && !existing.has(topicId)) sent.delete(topicId);
    const stale = [...existing.values()].find((message) => !wanted.has(message.topicId) && (sent.get(message.topicId)?.nextAt ?? 0) <= now());
    if (stale) {
      try {
        await clearMessage(telegram, state, stale, signal);
        sent.delete(stale.topicId);
      } catch (error) {
        const delayMs = error instanceof TelegramError && error.retryAfter ? error.retryAfter * 1000 : 5_000;
        sent.set(stale.topicId, { label: "", nextAt: now() + delayMs });
        if (error instanceof TelegramError && error.code === 429) retryAt = now() + delayMs;
      }
      return;
    }
    for (const head of wanted.values()) {
      const label = activity?.topicId === head.topicId && activity.turnId === head.turnId
        ? labels[activity.phase] : head.received ? "Сообщение получено…" : "Сообщение в очереди…";
      const previous = sent.get(head.topicId);
      if (previous?.label === label || (previous && previous.nextAt > now())) continue;
      const old = existing.get(head.topicId);
      try {
        if (previous?.typing) {
          await telegram.typeInTopic(head.route, signal);
          sent.set(head.topicId, { label: "", nextAt: now() + 4_000, typing: true });
          return;
        }
        if (old) await telegram.editProgress(old.chatId, old.messageId, label, signal);
        else {
          const id = await telegram.replyToTopic(head.route, label, signal, { silent: true });
          state.noteProgress(head.topicId, id);
        }
        sent.set(head.topicId, { label, nextAt: now() + 1_800 });
      } catch (error) {
        const limited = error instanceof TelegramError && error.code === 429;
        if (limited) retryAt = now() + Math.max(4, error.retryAfter) * 1000;
        sent.set(head.topicId, { label: "", nextAt: now() + 4_000, typing: previous?.typing || !limited });
        if (!limited && !signal.aborted && state.progressHeads().some((row) => row.turnId === head.turnId)) {
          await telegram.typeInTopic(head.route, signal).catch(() => undefined);
        }
      }
      // Bound writes to Telegram even if many topics become ready together.
      return;
    }
  };
}
