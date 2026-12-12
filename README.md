# Hinki Knowledge

Private local intake for travel knowledge about Georgia. The expert sends text to a Telegram bot. The founder retrieves submissions and explicitly starts any Codex work. This workspace is independent of [Hinki](https://github.com/Melon2703/hinki).

## Local setup

Use Node.js 24.3 or later and pnpm 11.20.0. Open this directory in Codex, or run `codex` here and choose **Sign in with ChatGPT** if prompted.

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm inbox list
```

`pnpm check` type-checks the project and runs offline tests with synthetic updates and temporary databases. The bot uses Node's built-in HTTP client, TypeScript support and SQLite. Node 24.3 emits an experimental warning for SQLite.

### Configure Telegram

1. In Telegram, open [@BotFather](https://t.me/BotFather) and use `/newbot` to create a dedicated bot. Disable group invitations for it with `/setjoingroups`.
2. Create a local `.env` from the placeholder. Open it in your editor and set `TELEGRAM_BOT_TOKEN` to the BotFather token. Edit the file directly to keep the token out of chat and shell history. For an existing bot, ensure no other polling process or webhook is using the token.

   ```sh
   umask 077
   cp -n .env.example .env
   chmod 600 .env
   ```

3. Run `pnpm bot` from this directory. Anyone who opens the bot's private chat can send text. Share the bot link with contributors. Stop the local process with Ctrl+C, and restart it with the same `pnpm bot` command. A Telegram API 409 usually indicates another poller or a webhook.

### Smoke test

Send a harmless sample in the bot's private chat, such as `Проверка Hinki https://example.com/`. Expect a Russian receipt containing a submission ID. Read the item locally, stop and restart the bot, then read the same ID again. The inbox should contain one row for that message. Keep the sample synthetic until the expert has agreed to use Telegram and any cloud processing.

```sh
pnpm inbox list
pnpm inbox show <submission-id>
```

Replace `<submission-id>` with the ID from the receipt or list before running the command. Every item in this slice is pending. The list shows metadata only. The show command prints the original text and its provenance as JSON. `authorId` identifies the Telegram account that submitted it. Confirm original authorship separately for forwarded material. Start a Codex task manually when ready to work on a selected item.

## Intake behavior

- The bot accepts messages from any human sender in a private chat. The bot accepts plain text and pasted URLs, up to 4,096 UTF-16 code units, and ignores callbacks and edited messages. Send a new message to supply a correction.
- Originals are stored in `data/inbox.sqlite`. A stable ID derived from the bot, chat and message IDs deduplicates redelivery. The receipt follows the SQLite commit. A crash before Telegram confirms the update can repeat a receipt. A reply failure can leave a stored item without a receipt. Check the inbox before asking for a resend.
- If a write fails, the poller leaves the submission unconfirmed and retries. Telegram keeps unconfirmed updates for at most 24 hours. Run the bot while the Mac and network are available. The existing inbox remains readable while the bot is stopped. [Telegram Bot API](https://core.telegram.org/bots/api#getting-updates)
- `.env`, `data/` and `knowledge/` are Git-ignored. Keep them local and private. Polling uses Telegram's servers, and a founder-initiated Codex task may send selected context to OpenAI.

## Codex verification and status

- **Stage 1.** Verified local file edits and web research from the desktop workspace on macOS arm64. `codex --version` reported `0.172.0`, `codex login status` reported `Logged in using ChatGPT`, and the desktop usage check reported Plus with five-hour and weekly windows. See `/status` in an active CLI session or the Codex usage dashboard for current allowance. [Authentication](https://developers.openai.com/codex/auth) · [Codex usage limits](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan)
- **Stage 2, text intake.** Verified against offline fixtures, including write failure, redelivery, restart and preservation of original text. A live Telegram test confirmed that a synthetic message from an approved account was stored and remained readable after restarting the bot.
- **Integration boundary.** Codex provides CLI, SDK and app-server interfaces. This workspace uses native, founder-initiated Codex tasks. The Sign in with ChatGPT integration terms restrict triggering an authenticated user's requests from another user's activity. Permission for any future native autonomous workflow requires verification for its exact integration. No project code calls a model. [Codex as a platform](https://developers.openai.com/blog/codex-as-a-platform) · [Sign in with ChatGPT Terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) · [OpenAI Terms of Use](https://openai.com/policies/terms-of-use/)

After the live smoke test, take one consented submission through a founder-initiated draft and review cycle.
