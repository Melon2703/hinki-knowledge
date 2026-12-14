# Hinki Knowledge

Hinki's local acquisition service uses Telegram Private Topics and the official Codex SDK. SQLite holds originals and operational state. Private local Git holds canonical knowledge. The [implementation plan](docs/implementation-plan.md) defines scope, authorization and release gates.

## Development

Use Node.js 24.3 or later and the pinned pnpm version.

```sh
pnpm install --frozen-lockfile
pnpm check
```

Use synthetic data for development. Keep the runtime, its Git repository and all checkpoint directories outside Git checkouts. Keep tokens, originals and logs private. The main Hinki checkout and database stay read-only.

## Start the local service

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

Persist the original grant timestamp across restarts. Each runtime binds to its bot, scope, processing grant and runtime configuration. The default is GPT-6 Luna Medium with inline context. Startup overrides are `HINKI_CODEX_MODEL`, `HINKI_CODEX_REASONING_EFFORT`, and `HINKI_TOPIC_CONTEXT` (`inline` or `file`). Resolve interrupted work in its original configuration before any change. The service verifies the exact CLI version and isolated official login. Codex inference uses cloud processing. OpenAI documents subscription sign-in, directs programmatic CLI workflows to API key authentication, and restricts automated extraction under its consumer terms. Confirm that this unattended Telegram workflow is permitted on the intended subscription before real release. The service uses the agreed ChatGPT login path. [Codex authentication](https://learn.chatgpt.com/docs/auth), [OpenAI consumer terms](https://openai.com/en-GB/policies/row-terms-of-use/)

Ctrl+C or SIGTERM stops intake and requests cancellation. Wait for the process to exit. macOS sleep, networking interruptions and shutdown suspend intake and delivery. Telegram retains undelivered updates for up to 24 hours. When the process is running, accepted text is stored before acknowledgment. Batches use a four-second quiet window, a 15-second cap and at most 16 originals. Text and links as text are supported. Telegram attachment intake and external research are Stage 2.4 work. [Telegram update retention](https://core.telegram.org/bots/api#getting-updates)

## Expert enrollment and activation

Expert onboarding and processing require separate owner authorization under the implementation plan. Processing is disabled by default. Configure an external expert root, e.g. `HINKI_TOPIC_SCOPE=expert:pilot`, and a Telegram destination separate from synthetic operation. The initial service supports one expert grant per workspace. To reuse the legacy bot, verify the current legacy archive, stop all old writers and pollers, and set `HINKI_TOPIC_LEGACY_CUTOVER=1` in the expert configuration after founder authorization. The old SQLite archive and queue remain separate. The shared lease covers this checkout's historical and current startup paths. Stop pollers in other checkouts or hosts as part of cutover.

- Run `pnpm bot init`, then `pnpm bot invite:create` from a stopped service. The one-time invite link appears at creation. Send it privately after authorization.
- Run `pnpm bot serve` with real processing disabled for host-only onboarding. Telegram records the two separate consent actions after delivering their terms. `pnpm bot invite:list` reports invite ID and consent count without the link.
- After the release checks, confirm the enrolled account through your intended private contact and stop the service. Record owner authorization with `pnpm bot access:activate "$invite_id" --owner-authorized-release`. Enable processing explicitly with `HINKI_TOPIC_REAL_PROCESSING=1`, initialize official login for that isolated root, and restart. Only messages from the bound account dated after the activation second can enter the expert queue.
- Use `pnpm bot invite:revoke "$invite_id"` for an unused invite or `pnpm bot access:revoke "$invite_id"` for enrolled access. These commands can run while serving. A revoked enrollment can be replaced before first activation. A different contributor after activation requires a separate scope, workspace and Telegram destination. An already-dispatched external request may complete while revocation takes effect.

To exercise the invitation UX with a disposable bot, set `HINKI_TOPIC_TEST_ENROLLMENT=1` in synthetic configuration and use a separate pending test account. Only the configured synthetic grant receives processing access in this mode.

## Status, recovery and checkpoints

Commands accept an optional absolute runtime root immediately after the action. The examples below spell it out when another argument follows.

| Command | Purpose |
| --- | --- |
| `pnpm bot status` | Inspect recent turns, queue delay, elapsed time, attempts, recorded token snapshots and same-thread deltas, delivery and uncertainty. Unavailable counters are null. |
| `pnpm bot recover-running "$runtime" --writers-stopped` | Roll back a running turn after verifying the previous Codex child and any descendants have stopped. Prepared results use existing Git recovery on startup. |
| `pnpm bot retry "$runtime" "$turn_id"` | Requeue an authorized terminally failed turn after fixing the cause. |
| `pnpm bot outbox:retry "$runtime" "$turn_id" --delivery-checked` | Retry the first blocked reply chunk after checking Telegram. An uncertain delivery may produce a visible duplicate. |
| `pnpm bot backup "$runtime" "$checkpoint"` | With the service and any orphaned writers stopped, save a consistent SQLite snapshot, projected originals and committed Git history to a new private directory outside the runtime and checkout. |
| `pnpm bot restore "$new_runtime" "$checkpoint"` | Restore to a new private directory in the same scope. Verify SQLite integrity, Git history and current knowledge. Leave the restore offline for inspection. |
| `pnpm bot restore:release "$runtime" --reconciled-live-state` | After an authorized replacement, release the offline hold. Keep the runtime at the original registered path. |

Stop the service for retry and recovery. If authentication or quota pauses the service, restore access and inspect durable state before retrying. If the CLI stopped without verified writer shutdown, check the old process tree before recovery. Unexpected HEAD, corrupt data or a commit interrupted by revocation require inspection of the protected state. Keep a copy for recovery and avoid resetting a work tree with an unknown writer. Resolve disk space problems before restarting.

A restored runtime preserves source IDs, committed revisions, historical session bindings and recorded delivery evidence. It starts fresh native sessions and holds previously unsent chunks for inspection because delivery may have occurred after the checkpoint. A restore excludes the isolated login, native session files, derived exports and uncommitted work. Before replacing the original runtime, reconcile later grants and revocations, commits, later originals and visible Telegram deliveries. Retain the original root privately. Restore the replacement to the registered path with the permission config generated for that path. One safe sequence is to verify a disposable restore first, move the stopped original aside, then restore again directly at the originally registered path. Sign in again before starting the replacement. Keep `data/topic-bots.sqlite` with local operator records. Its registry binds Telegram destinations to roots. Keep one active service and prevent archived databases from being replayed.

SQLite uses `synchronous=EXTRA` and Git requests committed-object fsync where the installed Git supports it. SQLite and Git remain separate durability domains. The checkpoint is an offline verified snapshot and recent work may be absent after a disk or power failure. Store the verified copy on separate private storage if it must survive disk loss.

## Retention and legacy archive

Retain originals, revisions and authorization evidence only under the applicable consent and owner retention decision. For deletion, revoke access and stop the service. Inventory the whole scope and controlled copies before deletion. For a complete scope purge, remove the runtime including SQLite, projected originals, Git history, native sessions and workspace files, plus associated checkpoints, exports, preprocessing copies, logs and any local backup snapshots. If a legally required record must remain, document its restricted retention. A normal Git deletion leaves prior history. Telegram topic deletion does not erase Hinki's copies. Handle Telegram and provider-managed copies under their separate controls and retention terms.

The local legacy archive and code revision are recorded in [the implementation status](IMPLEMENTATION_STATUS.md). `pnpm acquisition status` and `pnpm acquisition show <review-id>` inspect the legacy archive read-only. `pnpm inbox list` and `pnpm inbox show <submission-id>` read the original preserved inbox. Keep private material out of logs and shares. Restore historical tooling only against a disposable copy for offline inspection. Legacy grants and queue entries have no Codex authority. A return to live legacy polling or relay requires separate owner authorization.

## Historical diagnostics

`eval/stage11-smoke.ts` supplies the offline CLI sandbox canary. Run it on the Mac host with fresh external fixture directories and the pinned CLI. The optional final scope is useful for testing an expert-shaped root using entirely synthetic data.

```sh
node eval/stage11-smoke.ts init "$probe" "$HINKI_CODEX_CLI" expert:canary
node eval/stage11-smoke.ts sandbox "$probe" "$HINKI_CODEX_CLI" expert:canary
```

See [Stage 1.4 evidence](docs/stage14-luna-evaluation.md) for the model decision. The earlier demo and benchmark remain historical synthetic diagnostics. The next engineering assignment and later owner acceptance are described in [Section 14](docs/implementation-plan.md#14-execution-roadmap--three-engineering-assignments-then-manual-acceptance).
