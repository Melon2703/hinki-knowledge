import { poll } from "./bot.ts";
import { inboxPath, openInbox } from "./inbox.ts";
import { isTelegramId, telegramClient, TelegramError } from "./telegram.ts";

const controller = new AbortController();
process.once("SIGINT", () => controller.abort());
process.once("SIGTERM", () => controller.abort());
process.umask(0o077);

async function main() {
  const token = process.env.TELEGRAM_BOT_TOKEN ?? "";
  const tokenMatch = /^(\d+):[A-Za-z0-9_-]+$/.exec(token);
  const botId = Number(tokenMatch?.[1]);
  if (!isTelegramId(botId)) {
    console.error("Set TELEGRAM_BOT_TOKEN in the environment or .env.");
    process.exitCode = 1;
    return;
  }
  const telegram = telegramClient(token);
  const signal = controller.signal;

  const inbox = openInbox(inboxPath);
  try {
    console.log("Polling Telegram. Press Ctrl+C to stop.");
    await poll(telegram, { botId, save: inbox.save }, signal);
  } finally {
    inbox.close();
  }
}

main().catch((error: unknown) => {
  if (controller.signal.aborted) return;
  console.error(error instanceof TelegramError ? error.message : "Telegram or local inbox startup failed.");
  process.exitCode = 1;
});
