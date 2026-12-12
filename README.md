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

Replace `<submission-id>` with the ID from the receipt or list before running the command. The inbox list shows metadata only. See the knowledge workflow for processing states. The show command prints the original text and its provenance as JSON. `authorId` identifies the Telegram account that submitted it. Confirm original authorship separately for forwarded material. Start a Codex task manually when ready to work on a selected item.

## Intake behavior

- The bot accepts messages from any human sender in a private chat. The bot accepts plain text and pasted URLs, up to 4,096 UTF-16 code units, and ignores callbacks and edited messages. Send a new message to supply a correction.
- Originals are stored in `data/inbox.sqlite`. A stable ID derived from the bot, chat and message IDs deduplicates redelivery. The receipt follows the SQLite commit. The bot retries a transient send failure once when the API asks for at most five seconds of backoff. A lost response or a crash before Telegram confirms the update can repeat a receipt. A persistent reply failure can leave a stored item without a receipt. Check the inbox before asking for a resend.
- If a write fails, the poller leaves the submission unconfirmed and retries. Telegram keeps unconfirmed updates for at most 24 hours. Run the bot while the Mac and network are available. The existing inbox remains readable while the bot is stopped. [Telegram Bot API](https://core.telegram.org/bots/api#getting-updates)
- `.env`, `data/` and `knowledge/` are Git-ignored. Keep them local and private. Polling uses Telegram's servers, and a founder-initiated Codex task may send selected context to OpenAI.

## Temporary testing access

The owner approved a public code repository and unrestricted sender access in the bot's private chats as temporary exceptions to the Stage 2 implementation plan. Use synthetic or explicitly authorized non-sensitive material during this test. Anyone who finds the bot can submit material, so sender identity and submission content require review. The inbox remains local and is available through the founder's CLI.

Restrict intake to authorized contributors and confirm repository and data access controls before processing confidential expert material or enabling autonomous AI execution. The current testing setup is not ready for confidential use or production.

## Develop knowledge with Codex

Open this workspace in Codex signed in with ChatGPT. Start each processing task yourself, for example, “Process submission <id> in the Stage 3 workflow and prepare a draft for my review.” For the temporary test, confirm that the selected material is synthetic or authorized and non-sensitive before showing its text to Codex. For real materials, record the contributor's consent and source reuse rights, verify access controls, and restrict intake before handling confidential materials.

1. Find the relevant IDs with `pnpm knowledge list`. Read only selected originals with `pnpm inbox show <submission-id>`. Search `knowledge/` for the same place, route or advice, and use `pnpm knowledge show <id>` for candidate records. Start with `pnpm knowledge start synthetic <submission-id> [more-ids...]` or use `authorized-test` for authorized non-sensitive material. Keep a single contributor per record. Starting with already linked sources returns the existing ID. Use that ID when revising an existing record. For greetings or messages without useful travel content, use `pnpm knowledge dismiss <id> "<reason>"` before creating a draft.
2. Write a short Russian Markdown draft in an ignored file such as `data/review.md`. Include the recommendation or route, the author's reasoning, practical conditions and material uncertainty. Attribute claims and mark independent facts, inferences and unresolved points explicitly when present. Put consent and reuse notes in the draft when applicable. Keep the text under 3,700 UTF-16 code units so it fits a Telegram message with reply instructions. With no existing revision, run `pnpm knowledge draft <id> 0 data/review.md`. For changes use the current revision as the base and append any newly selected source IDs to that command. Prior revisions remain available.
3. For a material gap, write the question in an ignored file and use `pnpm knowledge prepare <id> <revision> data/question.txt`. Use revision `0` to ask before drafting. For expert review, omit the question file to prepare the exact stored revision. Check the displayed Telegram contributor and approve the displayed text before copying its `text` value into that contributor's verified private Telegram conversation. The contributor replies to the intake bot using the short instruction at the end. The prepared message and its recipient are recorded locally. The founder handles delivery and verifies the recipient.
4. Find the contributor's reply in the inbox and run `pnpm knowledge record <id> <reply-submission-id>`. The stored reply must come from the source's bot, private chat and contributor. Its code identifies the question or exact draft. Record replies before creating a new revision. If the contributor answers a question or corrects the draft, read the original answer and create a new revision. Send the revised draft for confirmation using its new code. If the contributor notices a mistake after confirming, ask for it in a new bot message and attach it to a new draft. An explicit confirmation of the current unchanged draft moves the record to `reviewed`.
5. Review the confirmed draft for fidelity, source rights and unresolved claims. The founder then explicitly runs `pnpm knowledge save <id> <revision>`. This records founder approval and writes `knowledge/<id>/v<revision>.md`. Each file includes a Russian body and structured provenance with source IDs, Telegram author and message references, timestamps, review status and the confirmation reference. Read the Markdown or run `pnpm knowledge show <id>` from a fresh session for the originals, questions and revision history. Expert confirmation records the contributor's position. Independent factual verification, catalog readiness and publication require their own decisions.

`pnpm knowledge list` shows pending submissions and records in progress, reviewed or completed. Completed records include dismissals and revisions approved by the founder. The approval is committed in SQLite before Markdown export, so a write error can leave a completed record without its file. Correct the filesystem problem and rerun `save` for that revision. SQLite is the source of truth for originals, drafts, exchanges and approvals. The Markdown export is repeatable and refuses to overwrite different bytes. Keep `data/` and `knowledge/` together when moving the workspace. Semantic deduplication is a Codex review step. A submission ID can belong to one record, and each record has a single Telegram contributor.

Stage 3 is verified for synthetic text and recorded review. The Stage 3 test drives the real intake parser and SQLite using synthetic Telegram updates. A synthetic walk from Metekhi to Abanotubani went through a clarification, a correction, confirmation of revision 2 and a Markdown export. Reprocessing kept the same ID and file checksum. A fresh Codex session read the export and recovered the route condition and confirmation ID. Live Stage 2 intake was tested separately. The founder manually shares outbound questions and drafts. Telegram replies enter the inbox as ordinary text, and recording them is a local founder action. This stage establishes the baseline for Stage 4. Voice, attachments and external enrichment require separate authorization.

## Codex verification and status

- **Stage 1.** Verified local file edits and web research from the desktop workspace on macOS arm64. `codex --version` reported `0.172.0`, `codex login status` reported `Logged in using ChatGPT`, and the desktop usage check reported Plus with five-hour and weekly windows. See `/status` in an active CLI session or the Codex usage dashboard for current allowance. [Authentication](https://developers.openai.com/codex/auth) · [Codex usage limits](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan)
- **Stage 2, text intake, complete for testing.** Offline checks cover write failure, network recovery, rate-limited and blocked receipts, redelivery, restart, exact text and independent CLI retrieval. A live Telegram test preserved one synthetic pasted-link message and its provenance. The founder confirmed receiving the receipt in Telegram. The founder's CLI returned the same record after a restart and with the service stopped.
- **Integration boundary.** Codex provides CLI, SDK and app-server interfaces. This workspace uses native, founder-initiated Codex tasks. The Sign in with ChatGPT integration terms restrict triggering an authenticated user's requests from another user's activity. Permission for any future native autonomous workflow requires verification for its exact integration. No project code calls a model. [Codex as a platform](https://developers.openai.com/blog/codex-as-a-platform) · [Sign in with ChatGPT Terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) · [OpenAI Terms of Use](https://openai.com/policies/terms-of-use/)
