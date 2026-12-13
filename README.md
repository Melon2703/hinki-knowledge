# Hinki Knowledge

This repository develops travel knowledge about Georgia for Hinki. The working code is the legacy Telegram intake and acquisition service. It uses local Ollama for autonomous dialogue, SQLite for originals, queue state and confirmed knowledge, and derived Markdown/JSON exports.

The target uses Telegram Private Topics and native threads through the official Codex SDK. SQLite retains originals and operational state, while canonical knowledge lives in files tracked by private local Git. The [implementation plan](docs/implementation-plan.md) defines the architecture, security boundaries and migration roadmap. The Hinki product repository and database are read-only for this work.

## Development

Use Node.js 24.3 or later and the pnpm version pinned in `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm check
```

The checks run TypeScript validation and offline tests. To start a migration assignment, open a fresh Codex chat in this checkout and enter `Execute Phase 0`. For later assignments, use the exact stage ID from [Section 14](docs/implementation-plan.md#14-execution-roadmap--one-coherent-assignment-per-codex-chat) after verifying its prerequisites, for example `Execute Stage 1.1`.

## Stage 1.1 synthetic runtime check

Use a fresh, private directory outside Git checkouts and system temporary
directories. On macOS, run the sandbox check from the host so Codex can apply
its own Seatbelt profile. After a frozen install, locate the bundled Codex CLI
and use its official ChatGPT login for this synthetic workspace.

```sh
runtime="$HOME/hinki-runtime-stage11"
cli="$(find "$PWD/node_modules/.pnpm" -type f -path '*/vendor/*/bin/codex' -print -quit)"
node eval/stage11-smoke.ts init "$runtime"
env -i HOME="$runtime/home" CODEX_HOME="$runtime/codex-home" TMPDIR="$runtime/tool-tmp" PATH=/usr/bin:/bin "$cli" login
node eval/stage11-smoke.ts start "$runtime" "$cli"
node eval/stage11-smoke.ts resume "$runtime" "$cli"
node eval/stage11-smoke.ts second-topic "$runtime" "$cli"
node eval/stage11-smoke.ts cancel "$runtime" "$cli"
```

Each invocation is a new Node process. The live check needs an official
ChatGPT session and sends synthetic fixtures to Codex. The `sandbox` action on
a separate fresh initialized directory runs only file and loopback canaries.
Keep the runtime directories private. The smoke check saves synthetic replies
and native thread state under `host/` and creates a sibling synthetic canary
scope and file. The [runtime template](agent/AGENTS.md) and [file
contract](agent/domain.md) describe the working directory and format.

The SDK adapter drains the stream, requires a successful terminal event and
final reply, and propagates cancellation. The pinned SDK signals its direct
CLI child. The cancellation probe checks a delayed write from a simple command
tree. An abort or failed stream leaves the candidate thread and edits
unfinalized. The durable worker must establish that writers have stopped
before validating, rolling back, or reusing the workspace. Stage 1.1 initializes
an empty host Git commit and exposes validation, while turn commits and
rollback belong to Stage 1.3.

## Stage 1.2 offline topic check

```sh
node --test tests/topic-state.test.ts
```

The fixtures exercise topic polling, SQLite reopen, grants and Telegram
request bodies without credentials. The topic intake uses its own host-only
database outside the checkout and Codex workspace. It accepts one original per
queued turn using the trusted synthetic account allowlist and start time.
`pnpm bot` remains the legacy unthreaded entry point. Stage 1.3 connects the
topic intake to the durable Codex worker in an authorized synthetic setup.

Explicit routes carry the observed thread ID in every send or typing request.
The default lane omits the thread field. A send is recorded as delivered after
Telegram returns a message ID for the expected private chat and lane. Ambiguous
results can leave a visible duplicate on retry. A permanent failure holds
later deliveries in that topic while delivery continues for other topics.
[Telegram message transport](https://core.telegram.org/bots/api#sendmessage)
and [typing transport](https://core.telegram.org/bots/api#sendchataction)
describe the Bot API fields.

## Legacy operation and recovery

`pnpm bot` starts the legacy service and reads the ignored `.env`; live operation requires founder authorization. The `inbox`, `acquisition` and `knowledge` pnpm commands provide legacy inspection and recovery. Inspect queue and review state before retrying. Keep `data/`, generated `knowledge/` exports and credentials private. Before migrating a database, make a consistent SQLite backup, verify it read-only with `PRAGMA integrity_check`, and test recovery on a disposable copy. Retain the original, existing exports and approval history.

Run `git show 72d9ccb049cbff8a151a3fc4527abd16d5e1c8d6:README.md` for the legacy operating commands, recovery details and historical Ollama and Telegram evaluation findings.
