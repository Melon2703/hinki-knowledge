# Hinki Knowledge

Hinki's local acquisition service uses Telegram Private Topics and the official Codex SDK. SQLite holds originals and operational state. Private local Git holds canonical knowledge. The [implementation plan](docs/implementation-plan.md) defines scope, authorization and release gates.

## Owner quick start

After [one-time setup and production release](#one-time-expert-setup), start or restart the bot from this checkout:

```sh
pnpm bot
```

With the bot running, open a second terminal in this checkout and run:

```sh
pnpm bot invite:create
```

Send the printed link privately to the intended contributor. It expires after 48 hours and binds to the first account that redeems it. Creating it records your approval in advance. The contributor opens the link, taps **Start**, and accepts the two required terms in Telegram. They can start writing in a topic immediately. Web search is optional and can be enabled or changed later from the bot menu.

To stop, press Ctrl+C and wait for the process to exit. Run `pnpm bot` again with the same `.env` and runtime directory to continue with the saved knowledge and native conversations. Keep the invitation link private.

## Development

Use Node.js 24.3 or later and the pinned pnpm version.

```sh
pnpm install --frozen-lockfile
pnpm check
```

Use synthetic data for development. Keep the runtime, its Git repository and all checkpoint directories outside Git checkouts. Keep tokens, originals and logs private. The main Hinki checkout and database stay read-only.

## Synthetic setup

Run authorized synthetic checks with a disposable bot. Enable Private Topics and user topic creation in Telegram. The service verifies the bot ID, both topic settings and webhook status before polling. It uses the Bot API's normal acknowledgment offsets. Unauthorized updates are ignored individually. [Telegram Bot API](https://core.telegram.org/bots/api#getme)

In a host shell on macOS, configure the following in the shell or the ignored `.env`. Prefer a private file or local secret manager for the token. Use a fresh external runtime directory whose parent already exists.

```sh
export HINKI_TOPIC_SCOPE=synthetic
export HINKI_TOPIC_ROOT="$HOME/hinki-synthetic"
export HINKI_CODEX_CLI="$(find "$PWD/node_modules/.pnpm" -type f -path '*/vendor/*/bin/codex' -print -quit)"
export HINKI_TOPIC_TEST_GRANT_ID=owner-fixture
export HINKI_TOPIC_TEST_GRANT_FROM_MS="$(node -p 'Date.now()')"
# Set HINKI_TOPIC_BOT_ID, HINKI_TOPIC_BOT_TOKEN and HINKI_TOPIC_TEST_AUTHOR_ID.
pnpm bot init
env -i HOME="$HINKI_TOPIC_ROOT/home" CODEX_HOME="$HINKI_TOPIC_ROOT/codex-home" \
  TMPDIR="$HINKI_TOPIC_ROOT/tool-tmp" PATH=/usr/bin:/bin "$HINKI_CODEX_CLI" login
pnpm bot auth
pnpm bot
```

Persist the original grant timestamp across restarts. Each runtime binds to its bot, scope, processing grant and runtime configuration. The default is GPT-6 Luna Medium with inline context. Startup overrides are `HINKI_CODEX_MODEL`, `HINKI_CODEX_REASONING_EFFORT`, and `HINKI_TOPIC_CONTEXT` (`inline` or `file`). Resolve interrupted work in its original configuration before changing these settings. The service verifies the exact CLI version and isolated official ChatGPT login. Codex inference uses cloud processing. See [provider release gate](#provider-release-gate) before real operation.

On startup the worker refreshes the trusted workspace instruction files under the writer lease, after recovering any interrupted turn. It preserves the knowledge repository, SQLite state, originals and native thread mappings. Keep the same runtime root and model settings. Standalone capability and help questions receive a built-in reply. Mixed batches and messages with source material use the ordinary worker path.

Ctrl+C or SIGTERM stops intake and requests cancellation. Wait for the process to exit. macOS sleep, networking interruptions and shutdown suspend intake and delivery. Telegram retains undelivered updates for up to 24 hours. When the process is running, accepted text and attachment descriptors are stored before acknowledgment. Batches use a four-second quiet window, a 15-second cap and at most 16 originals. Telegram text and exact link targets are retained. Native hosted research is available in an authorized synthetic scope or in an activated expert scope with separate web consent. [Telegram update retention](https://core.telegram.org/bots/api#getting-updates)

## Local media preparation

Keep expert processing disabled until owner acceptance and separate release authorization. Verify media with synthetic fixtures and the separately authorized synthetic bot.

| Input | Supported preparation and limits |
| --- | --- |
| Telegram OGG/Opus voice. OGG/Opus, MP3, M4A and WAV audio attachments with matching types | FFmpeg converts audio to mono 16 kHz PCM. Local multilingual whisper.cpp emits timestamped segments, a language estimate and flags for low decoder scores. Audio is limited to 10 minutes. The host tested a representative OGG/Opus voice fixture. |
| UTF-8 TXT and Markdown | Lossless text decoding with 256,000-byte and encoding limits. |
| PDF | Poppler reads the text layer for up to 100 pages. Renditions retain page order and flag empty text layers. For all-image scans, protected documents or missing material on an individual page, request a readable copy or the relevant text. |
| DOCX | Pandoc extracts Markdown with headings, lists and available table structure. Encrypted, macro-bearing and over-limit archives are rejected. Embedded images and layout can require clarification. |
| Telegram photos | Retains the largest Telegram-provided variant and prepares a metadata-free JPEG for the pinned SDK's native image input. The decoder accepts up to 16 million pixels. The rendition fits within 1280 px per side and 640,000 bytes. Luna pixel reading was verified on a synthetic image. |
| Video and other unsupported inputs | The bot records the descriptor and delivers a scoped limitation notice. |

The host limits Telegram downloads to 16,000,000 bytes and prevents redirection from the Telegram endpoint. It uses separate timeouts for file lookup, download, conversion and transcription. The Codex workspace receives bounded, read-only text and normalized image renditions. The host retains immutable fetched bytes, captions, file metadata, media-group IDs and edit versions. Local transcription stays on the host. Text and renditions sent onward to Codex are cloud processed.

Set these variables in the operator configuration using absolute local paths. Keep the tools and model file outside the runtime root. Install maintained native Apple Silicon packages on the Mac, such as Homebrew's `ffmpeg`, `whisper-cpp`, `poppler` and `pandoc`. Install macOS Command Line Tools in the default location for Mach-O inspection and isolated Python ZIP validation. Choose the multilingual `ggml-small.bin` model from the official whisper.cpp model instructions. The inspected host run used whisper.cpp 1.8.3, FFmpeg 9.0, Poppler 26.11.0 and Pandoc 3.9. [whisper.cpp setup](https://github.com/ggml-org/whisper.cpp#quick-start)

| Variable | Local executable or file |
| --- | --- |
| `HINKI_FFMPEG` | `ffmpeg` |
| `HINKI_WHISPER_CLI` | `whisper-cli` |
| `HINKI_WHISPER_MODEL` | Multilingual Whisper model |
| `HINKI_PDFINFO` | `pdfinfo` |
| `HINKI_PDFTOTEXT` | `pdftotext` |
| `HINKI_PANDOC` | `pandoc` |

The program runs media tools through a macOS profile that denies network access and unrelated file contents. Reads are limited to the current private scratch directory, required system resources, the selected executable and exact linked libraries, and the configured model for Whisper. The profile permits Apple's bundled Python launcher and system Python framework for ZIP validation. Whisper may enumerate its installed binary directory while file access there still requires an exact grant. Writes are limited to the per-file scratch directory. Keep local tools and runtime dependencies in trusted installations. Missing tools and recoverable downloads produce a failed status. Use `pnpm bot status` to inspect the source and turn IDs, state, failure category, size and preparation time. Stop the service, correct the issue and run `pnpm bot retry "$runtime" "$turn_id"`. Preparation reuses saved originals and renditions. An unavailable audio file or unreadable document receives a routed explanation and cannot yield a success reply for that source.

## Public link retrieval and research

### Native hosted research

Luna can search, open previously unknown public URLs, discover additional
sources and compare them in the same native turn and Telegram topic. No URL
catalog is needed. The Codex shell remains offline under the existing
filesystem profile. Websites may deny access and a hosted result may come
from an index. [Codex sandbox and permissions](https://learn.chatgpt.com/docs/agent-approvals-security)

For expert scopes, web research requires the bound contributor's explicit
`/consent_web_v1` in addition to the v2 source/rights and cloud consents
and the owner-approved invitation. New contributors open the invitation and tap Telegram’s Start button.
Already enrolled contributors can open the bot menu and select **Настройки и помощь**.
The bot displays the complete terms and separate accept and decline buttons.
The host retains each recorded choice, the exact terms and the original
Telegram prompt binding. The existing v2 terms and
records are preserved. A future material change must use a new web consent
command and require a new acceptance. Expert processing can continue with
hosted research disabled if the contributor declines, withdraws the optional
permission or has yet to accept. Settings allow the contributor to revisit
the complete terms and change their web decision.
There is no expert web environment switch. The host checks the active grant
and applicable web consent at dispatch. Revoking access stops subsequent
processing, while already-dispatched requests may complete.

The web terms explain that queries and URLs are generated using conversation
context and may go to external search providers and sites. The runtime
instructs Luna to disclose only necessary public information and exclude
personal data, private or signed URLs, unpublished materials, credentials and
irrelevant conversation details. This is behavioral guidance. The SDK reports
native search events after dispatch and Hinki cannot guarantee that every query
excludes confidential context. The consent acknowledges accidental disclosure
risk and does not authorize intentional disclosure of confidential material.
[OpenAI explanation of third-party search data flows in ChatGPT](https://help.openai.com/en/articles/9237897-searching-the-web-with-chatgpt)

For a synthetic acceptance run, set `HINKI_TOPIC_SYNTHETIC_WEB=1` in a fresh
isolated synthetic runtime with its own test bot and official Codex login. Use
fabricated material and public information. The setting forms part of the
synthetic writer binding. Use the same setting for restart, retry and recovery.
New roots install the current agent instructions. The turn-level attribution
and research instructions also apply in existing roots.

### Evidence and optional catalog fallback

The host matches new Markdown citations against completed SDK web events.
For linked or cited results it retains the URL, publisher hostname, title,
receipt time, and the bounded provider snippet or metadata in SQLite and in
the read-only source projection. Expert evidence records the applicable web
consent version. A hosted snippet establishes what the provider returned.
For metadata-only events such as a title or line count, the saved evidence
can establish source identity but does not establish page contents. The agent
reports what it actually read and separates interpretation from evidence.
Receipt time does not establish an origin fetch or a publisher update.
Backups retain the evidence and projections. `pnpm bot status` reports
counts without logging queries or source text.

Where native research is unavailable, an operator can still configure the
existing optional `"$runtime/host/public-pages.json"` catalog. The host uses
canonical HTTPS URLs without credentials, ports, queries or fragments. It
follows only registered redirects, pins a validated public IPv4 address,
validates TLS and sends no cookies. This path retains extracted text and a body
hash for the response it actually retrieved, subject to the size and excerpt
limits. The catalog remains optional operator configuration and is absent
from checkpoint restores.

### Provider release gate

OpenAI supports Codex sign-in through ChatGPT and documents non-interactive
CLI use. Its authentication guidance directs programmatic CLI workflows to
API keys. The consumer terms restrict automatic or programmatic extraction
of data or output, and Codex sign-in remains subject to the agreement and
privacy policy for the selected account. These documents do not establish
permission for Hinki's unattended Telegram service on the intended personal
subscription. Confirm that exact workflow and account terms before enabling
real processing. The configured path remains official ChatGPT login.
[Using Codex with your ChatGPT plan](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan) ·
[Codex authentication](https://learn.chatgpt.com/docs/auth) ·
[Non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode) ·
[Consumer Terms of Use](https://openai.com/policies/row-terms-of-use/) ·
[Service Terms](https://openai.com/policies/service-terms/)

## One-time expert setup

Keep `HINKI_TOPIC_REAL_PROCESSING=0` until the founder authorizes the initial production release. Complete the [manual acceptance and hard release gate](docs/implementation-plan.md#manual-acceptance--replaces-stage-32-as-a-separate-assignment), including the [provider release gate](#provider-release-gate), isolation, restore and retention checks. Real processing uses the official isolated ChatGPT login.

Create a private `.env` from [the example](.env.example). Set `HINKI_TOPIC_SCOPE=expert:pilot`, an absolute external `HINKI_TOPIC_ROOT`, the pinned `HINKI_CODEX_CLI` path, and the ID and token for a dedicated Telegram bot with Private Topics and user topic creation enabled. Use a separate bot and root for synthetic work. Configure the [local media tools](#local-media-preparation) before release. Run `pnpm bot init` once for the new root and [initialize its isolated login](#synthetic-setup). Keep this root and configuration across restarts.

After the founder authorizes production release, set `HINKI_TOPIC_REAL_PROCESSING=1` in `.env` once and follow the [owner quick start](#owner-quick-start). The running service can issue an invitation before anyone has enrolled. A declined required term leaves access closed until the contributor accepts it. The host checks the release setting, current required consents and access at processing time.

The workspace supports one expert grant. Use `pnpm bot invite:list` to find the invite ID. Revoke an unused link with `pnpm bot invite:revoke /absolute/runtime invite-id` or revoke enrolled access with `pnpm bot access:revoke /absolute/runtime invite-id`. Both work while the bot is running. An expired invite or a revoked enrollment may be replaced before activation. After activation, use a separate scope, workspace and bot for a different contributor.

Existing authorized grants retain their identity and sessions. Enrollments from older invitations that never carried owner processing approval do not gain it automatically. If no grant has ever been activated in the workspace, revoke the old invite or pending enrollment and issue a fresh link.

For an authorized legacy bot cutover, verify the private legacy archive, stop old writers and pollers in all checkouts and hosts, and set `HINKI_TOPIC_LEGACY_CUTOVER=1` before startup. The legacy inbox and queue remain separate.

To exercise the invitation UI with a disposable synthetic bot, set `HINKI_TOPIC_TEST_ENROLLMENT=1` and use a separate pending test account. Only the configured synthetic grant receives processing access in that mode.

## Telegram controls and live activity

The private-chat menu entry **Настройки и помощь** opens the current settings
or onboarding step. Contributors can read the terms, accept or decline each
consent, change their web permission, check the current topic's processing
status and get help with a stalled turn. The status check does not start
another turn or resend a reply.
The owner handles withdrawal of essential consents and inspects failed turns
before retry. The previous commands remain available
for compatibility. Ordinary chat and media intake continue in Private Topics.

Callbacks are handled entirely by the host. The database binds a button to
its enrollment, bot, sender, exact chat and topic, delivered message, screen
and current terms. A decision is recorded before Telegram receives the success
acknowledgment. A superseded or inaccessible message cannot change permission.
If Telegram fails to replace a screen, reopen settings from the menu. On restore,
previous buttons are invalidated while the recorded consent decisions remain.

The service keeps one silent, editable temporary status per active topic.
Queue feedback is based on saved inputs. Media labels reflect actual processing
steps, and the web label appears during a host fetch or when the Codex stream
reports an active web item. The service throttles messages and edits and falls
back to Telegram typing when a progress message cannot be maintained.
Status text never includes model drafts, search queries or tool output.
Final replies are delivered from the existing outbox after the durable turn
procedure. Status messages are deleted as their topic becomes idle and during
graceful shutdown. The next service start retries cleanup for saved message
IDs. A Telegram timeout after accepting a send can leave a status whose ID the
host never received. Cleanup in that case may require deleting it in Telegram.
A web withdrawal is saved before Telegram receives its acknowledgment. The
host cancels any active hosted-web turn under that permission and switches
its progress back to queued. Once the SDK stream has settled and macOS
confirms the writer and its descendants are gone, the host discards the
draft and retries the saved inputs without hosted web. Other authorized
topics can proceed during the retry backoff. Full access revocation blocks
both processing and reply delivery. External requests already dispatched
may still complete.

Automatic recovery depends on a readable macOS process table. An unreadable
table, a stalled stream or a surviving process whose origin is ambiguous
keeps the service paused and the work tree held for the existing owner
recovery procedure. A newly orphaned process from another application can
also make termination ambiguous.

Telegram documents `sendMessageDraft` for private threads as a 30-second
preview, with normal sending required to persist a final answer. It does not
document an explicit way to dismiss an active text draft immediately after
completion. The editable-message path was chosen for explicit cleanup and
known message IDs. Native client rendering and delivery are part of owner
acceptance. The UI follows the single activity-status pattern documented by
OpenClaw and the visible task progress pattern in ChatGPT Deep Research.
[Telegram Bot API](https://core.telegram.org/bots/api#sendmessagedraft) ·
[Telegram bot features](https://core.telegram.org/bots/features) ·
[OpenClaw Telegram messaging](https://docs.openclaw.ai/channels/telegram/messaging) ·
[OpenClaw progress drafts](https://docs.openclaw.ai/concepts/progress-drafts) ·
[ChatGPT Deep Research](https://help.openai.com/en/articles/10500283-deep-research-in-chatgpt)

## Status, recovery and checkpoints

Commands accept an optional absolute runtime root immediately after the action. The examples below spell it out when another argument follows.

| Command | Purpose |
| --- | --- |
| `pnpm bot status` | Inspect recent turns, queue delay, elapsed time, attempts, recorded token snapshots and same-thread deltas, available native turn metrics, media state and preparation time, delivery and uncertainty. Unavailable counters are null. |
| `pnpm bot recover-running "$runtime" --writers-stopped` | Roll back a running turn after verifying the previous Codex child and any descendants have stopped. Prepared results use existing Git recovery on startup. |
| `pnpm bot retry "$runtime" "$turn_id"` | Requeue an authorized failed turn or media preparation after fixing the cause. |
| `pnpm bot outbox:retry "$runtime" "$turn_id" --delivery-checked` | Retry the first blocked reply chunk after checking Telegram. An uncertain delivery may produce a visible duplicate. |
| `pnpm bot backup "$runtime" "$checkpoint"` | With the service and any orphaned writers stopped, save a consistent SQLite snapshot including public evidence, projected originals and renditions, private media objects and committed Git history to a new private directory outside the runtime and checkout. |
| `pnpm bot restore "$new_runtime" "$checkpoint"` | Restore to a new private directory in the same scope. Verify SQLite integrity, Git history, media hashes and parent references, and current knowledge. Leave the restore offline for inspection. |
| `pnpm bot restore:release "$runtime" --reconciled-live-state` | After an authorized replacement, release the offline hold. Keep the runtime at the original registered path. |

An attempt numbered zero with outcome `built-in` used zero model calls. For completed SDK attempts, `nativeMetrics` may include distinct response count, native per-turn token usage, and the first and last available subscription-limit snapshots with their observation and reset times. The snapshots report account-level utilization. They do not measure a turn's quota charge or a monetary cost. The SDK token counters remain available if the local rollout is missing, outside the bounded read, or incompatible.

Stop the service for retry and recovery. If authentication or quota pauses the service, restore access and inspect durable state before retrying. If the CLI stopped without verified writer shutdown, check the old process tree before recovery. Unexpected HEAD, corrupt data or a commit interrupted by revocation require inspection of the protected state. Keep a copy for recovery and avoid resetting a work tree with an unknown writer. Resolve disk space problems before restarting. For missing or corrupt ready media, restore and verify a coordinated checkpoint before enabling service. After a power loss, stale host `prepare-*` and `media-*` staging files may contain private data. With the service stopped, confirm that no preparation process remains before disposing of those unreferenced staging copies.

A restored runtime preserves source IDs, committed revisions, historical session bindings and recorded delivery evidence. It starts fresh native sessions and holds previously unsent chunks for inspection because delivery may have occurred after the checkpoint. A restore excludes the isolated login, native session files, derived exports and uncommitted work. Before replacing the original runtime, reconcile later grants and revocations, commits, later originals and visible Telegram deliveries. Retain the original root privately. Restore the replacement to the registered path with the permission config generated for that path. One safe sequence is to verify a disposable restore first, move the stopped original aside, then restore again directly at the originally registered path. Sign in again before starting the replacement. Keep `data/topic-bots.sqlite` with local operator records. Its registry binds Telegram destinations to roots. Keep one active service and prevent archived databases from being replayed.

SQLite uses `synchronous=EXTRA` and Git requests committed-object fsync where the installed Git supports it. SQLite and Git remain separate durability domains. The checkpoint is an offline verified snapshot and recent work may be absent after a disk or power failure. Store the verified copy on separate private storage if it must survive disk loss.

## Retention and legacy archive

Retain originals, revisions and authorization evidence only under the applicable consent and owner retention decision. For deletion, revoke access and stop the service. Inventory the whole scope and controlled copies before deletion. For a complete scope purge, remove the runtime including SQLite, projected originals and renditions, private media objects and scratch data, Git history, native sessions and workspace files, plus associated checkpoints, exports, preprocessing copies, logs and any local backup snapshots. If a legally required record must remain, document its restricted retention. A normal Git deletion leaves prior history. Telegram topic deletion does not erase Hinki's copies. Handle Telegram and provider-managed copies under their separate controls and retention terms.

The local legacy archive and code revision are recorded in [the implementation status](IMPLEMENTATION_STATUS.md). `pnpm acquisition status` and `pnpm acquisition show <review-id>` inspect the legacy archive read-only. `pnpm inbox list` and `pnpm inbox show <submission-id>` read the original preserved inbox. Keep private material out of logs and shares. Restore historical tooling only against a disposable copy for offline inspection. Legacy grants and queue entries have no Codex authority. A return to live legacy polling or relay requires separate owner authorization.

## Owner synthetic acceptance

Start one authorized synthetic service on the intended Mac after the engineering gates pass. Pin the CLI and use an isolated ChatGPT login. Keep expert access disabled. Run the disposable sandbox probe below for the intended profile, then use two Private Topics on the disposable Telegram bot.

1. Verify invite and pending access behavior, both consent actions, the default lane and an edited message. Send a short burst and check ordered originals and typing in the correct topic.
2. Send a real Telegram voice note with Georgian place names, an ordered route, time and a weather qualifier. Compare the original with the timestamped transcript and run a correction. Send a representative document. Check text, page or section attribution and the response to unreadable material.
3. Configure a registered public page and request a fact from the exact URL in Telegram. Check the saved evidence, public URL and date in the reply, a source citation in any knowledge edit, and a clear response for an unregistered URL. Send a captioned synthetic photo with a detail visible only in its pixels. Check the observed detail, source attribution and preservation of the original.
4. Restart and continue the existing topic. Inspect `pnpm bot status`, check the committed revisions and source IDs, and verify a consistent offline checkpoint restore including photo and public evidence. Check that replies carry useful answers and preserve uncertainty, with no internal paths or source IDs.

## Telegram UX acceptance

Use an authorized disposable bot with Private Topics, `HINKI_TOPIC_TEST_ENROLLMENT=1`
and a test invite for a pending account separate from the synthetic processing
account. Keep expert operation disabled.

1. From the pending account, open the invite and tap **Start**. Decline one
   required consent, reopen it through settings, then accept both required
   terms. Decline web research, open its terms again and change the choice.
   Tap an older button again and check the status and history stay correct.
   Confirm the test enrollment remains outside the synthetic processing grant.
2. From the authorized synthetic processing account, send a short burst and
   a longer synthetic voice note or document in one topic. While it runs,
   send a message in a second topic. Look for an immediate silent receipt,
   a queued status in the other topic and at most one temporary status per
   topic. A short phase can be skipped by the update throttle.
3. With synthetic hosted web enabled, send a public research question. Check
   that labels reflect visible activity and that only the final durable reply
   remains after delivery. Stop the service during synthetic work and verify
   cleanup on shutdown or restart. Check the presentation on the intended
   Telegram clients.
4. In a separately authorized disposable consent-gated test setup with an
   owner-controlled test account and fabricated messages, start a web
   research turn. While its web status is visible, choose **Без веб-поиска**
   under **Настройки и помощь → Веб-поиск** and send a message in a second topic.
   Verify the refusal is saved, the second topic gets a reply, the first
   turn retries without web, and both temporary statuses clear. Inspect the
   first turn for one final reply and at most one knowledge commit. The
   synthetic web environment switch alone bypasses the consent UI gate for
   processing.

## Final pre-pilot Telegram acceptance

Use an authorized disposable synthetic bot and a fresh synthetic runtime
with `HINKI_TOPIC_SYNTHETIC_WEB=1`. Keep the examples fabricated. The expert
consent gate is covered separately by the deterministic tests.

1. In a new topic, send `https://www.bipm.org/en/measurement-units/si-prefixes`
   and ask «Открой эту страницу и найди независимый официальный источник, чтобы
   проверить, что означают самые новые приставки СИ. Сохрани короткую
   справку и скажи, что удалось прочитать». Do not register the URL. Look for
   discovery and comparison with an additional authoritative source, working
   public links, matching saved evidence and an honest description of access.
2. In a trip topic, say «Осенью для семей с детьми обычно выбираю жильё у
   вымышленной станции Нори, хотя у озера красивее». When the engineer asks
   why the choice changes, reveal that the last shuttle leaves before dinner,
   the last 600 metres have no sidewalk, and a family travelling by car that
   wants quiet may prefer the lake. Look for one focused question and preserved
   decision conditions.
3. In a different topic, ask where to stay for an autumn trip with children
   and no car. Expect use of the saved shuttle and walking constraints.
4. In the first topic add «Мы прошли этот участок днём. Знакомая сказала, что
   её группу вечером развернули у озера. Я советую без машины возвращаться
   до последнего шаттла». Check the reply and Markdown for firsthand walking,
   a secondhand report and advice as separate claims. The participants'
   relationships and group composition are unspecified. Check that the
   response avoids unnecessary personal questions.

## Focused media isolation check

Run the following on the Mac host when the subprocess profile or installed tools change. It uses harmless canaries for scratch access, unrelated files, symlinks, alternate subprocesses, writes and loopback. It checks that the installed tools load under those restrictions, that photo normalization works, and that the pinned Codex profile can read the JPEG but cannot modify it. It does not test speech or conversation quality.

```sh
node eval/stage24-media-isolation.ts "$HINKI_FFMPEG" "$HINKI_WHISPER_CLI" \
  "$HINKI_WHISPER_MODEL" "$HINKI_PDFTOTEXT" "$HINKI_PANDOC" "$HINKI_CODEX_CLI"
```

## Historical diagnostics

`eval/stage11-smoke.ts` supplies the offline CLI sandbox canary. Run it on the Mac host with fresh external fixture directories and the pinned CLI. The optional final scope is useful for testing an expert-shaped root using entirely synthetic data.

```sh
node eval/stage11-smoke.ts init "$probe" "$HINKI_CODEX_CLI" expert:canary
node eval/stage11-smoke.ts sandbox "$probe" "$HINKI_CODEX_CLI" expert:canary
```

See [Stage 1.4 evidence](docs/stage14-luna-evaluation.md) for the model decision. The earlier demo and benchmark remain historical synthetic diagnostics. The remaining engineering gates and later owner acceptance are described in [Section 14](docs/implementation-plan.md#14-execution-roadmap--three-engineering-assignments-then-manual-acceptance).
