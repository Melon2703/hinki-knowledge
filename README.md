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

Send a harmless sample in the bot's private chat, such as `Проверка Hinki https://example.com/`. Expect «Материал получен. Спасибо!». Find the submission ID in the local inbox, stop and restart the bot, then read the same ID again. The inbox should contain one row for that message.

```sh
pnpm inbox list
pnpm inbox show <submission-id>
```

Replace `<submission-id>` with the ID from the receipt or list before running the command. Every item in this slice is pending. The list shows metadata only. The show command prints the original text and its provenance as JSON. `authorId` identifies the Telegram account that submitted it. Confirm original authorship separately for forwarded material. Start a Codex task manually when ready to work on a selected item.

## Intake behavior

- The bot accepts messages from any human sender in a private chat. The bot accepts plain text and pasted URLs, up to 4,096 UTF-16 code units, and ignores callbacks and edited messages. Send a new message to supply a correction.
- Originals are stored in `data/inbox.sqlite`. A stable ID derived from the bot, chat and message IDs deduplicates redelivery. The receipt follows the SQLite commit. The bot retries a transient send failure once when the API asks for at most five seconds of backoff. A lost response or a crash before Telegram confirms the update can repeat a receipt. A persistent reply failure can leave a stored item without a receipt. Check the inbox before asking for a resend.
- If a write fails, the poller leaves the submission unconfirmed and retries. Telegram keeps unconfirmed updates for at most 24 hours. Run the bot while the Mac and network are available. The existing inbox remains readable while the bot is stopped. [Telegram Bot API](https://core.telegram.org/bots/api#getting-updates)
- `.env`, `data/` and `knowledge/` are Git-ignored. Keep them local and private. Polling uses Telegram's servers, and a founder-initiated Codex task may send selected context to OpenAI.

## Temporary testing access

The owner approved a public code repository and unrestricted sender access in the bot's private chats as temporary exceptions to the Stage 2 implementation plan. Use synthetic or explicitly authorized non-sensitive material during this test. Anyone who finds the bot can submit material, so sender identity and submission content require review. The inbox remains local and is available through the founder's CLI.

Restrict intake to authorized contributors and confirm repository and data access controls before processing confidential expert material or enabling autonomous AI execution. The current testing setup is not ready for confidential use or production.

## Codex verification and status

- **Stage 1.** Verified local file edits and web research from the desktop workspace on macOS arm64. `codex --version` reported `0.172.0`, `codex login status` reported `Logged in using ChatGPT`, and the desktop usage check reported Plus with five-hour and weekly windows. See `/status` in an active CLI session or the Codex usage dashboard for current allowance. [Authentication](https://developers.openai.com/codex/auth) · [Codex usage limits](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan)
- **Stage 2, text intake, complete for testing.** Offline checks cover write failure, network recovery, rate-limited and blocked receipts, redelivery, restart, exact text and independent CLI retrieval. A live Telegram test preserved one synthetic pasted-link message and its provenance. The founder confirmed receiving the receipt in Telegram. The founder's CLI returned the same record after a restart and with the service stopped.
- **Integration boundary.** Codex provides CLI, SDK and app-server interfaces. This workspace uses native, founder-initiated Codex tasks. The Sign in with ChatGPT integration terms restrict triggering an authenticated user's requests from another user's activity. Permission for any future native autonomous workflow requires verification for its exact integration. No project code calls a model. [Codex as a platform](https://developers.openai.com/blog/codex-as-a-platform) · [Sign in with ChatGPT Terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) · [OpenAI Terms of Use](https://openai.com/policies/terms-of-use/)

Stage 3 requires explicit founder authorization.
