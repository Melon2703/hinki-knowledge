# Hinki Knowledge

This repository develops travel knowledge about Georgia for Hinki. The legacy Telegram service uses local Ollama for autonomous dialogue, SQLite for originals, queue state and confirmed knowledge, and derived Markdown/JSON exports.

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
tree. A crash or a failed stream without verified shutdown pauses the durable
worker. The worker reconciles prepared results independently of native thread
storage. See the [official Codex SDK documentation](https://developers.openai.com/codex/sdk/).

## Stage 1.2 offline topic check

```sh
node --test tests/topic-state.test.ts
```

The fixtures exercise topic polling, SQLite reopen, grants and Telegram
request bodies without credentials. The topic intake uses its own host-only
database outside the checkout and Codex workspace. It accepts one original per
queued turn using the trusted synthetic account allowlist and start time.
`pnpm bot` remains the legacy unthreaded entry point.

Explicit routes carry the observed thread ID in every send or typing request.
The default lane omits the thread field. A send is recorded as delivered after
Telegram returns a message ID for the expected private chat and lane. Ambiguous
results can leave a visible duplicate on retry. A permanent failure holds
later deliveries in that topic while delivery continues for other topics.
[Telegram message transport](https://core.telegram.org/bots/api#sendmessage)
and [typing transport](https://core.telegram.org/bots/api#sendchataction)
describe the Bot API fields.

## Stage 1.3 synthetic topic demo

```sh
node --test tests/topic-worker.test.ts
```

The offline check drives fake Telegram polling through SQLite intake, a fake
Codex runtime, actual local Git commits and the outbox. It also covers prepared
turn recovery, cancellation and delivery retry. For a live run, use only a
founder-authorized disposable bot with Private Topics enabled and a single
authorized test account. Start with a fresh private directory outside Git
checkouts and system temporary directories. Use a host shell on macOS so the
CLI can apply its Seatbelt profile.

```sh
runtime="$HOME/hinki-runtime-stage13"
cli="$(find "$PWD/node_modules/.pnpm" -type f -path '*/vendor/*/bin/codex' -print -quit)"
node eval/stage13-demo.ts init "$runtime"
env -i HOME="$runtime/home" CODEX_HOME="$runtime/codex-home" TMPDIR="$runtime/tool-tmp" PATH=/usr/bin:/bin "$cli" login
node eval/stage13-demo.ts auth "$runtime" "$cli"
```

Supply `HINKI_STAGE13_TEST_BOT_TOKEN` through the host's private environment.
Set `HINKI_STAGE13_TEST_BOT_ID` to that bot's numeric ID,
`HINKI_STAGE13_TEST_AUTHOR_ID` to the test account's numeric ID,
`HINKI_STAGE13_TEST_GRANT_ID` to a unique synthetic grant identifier and
`HINKI_STAGE13_TEST_GRANT_FROM_MS` to the Unix time in milliseconds when the
grant began. Set the cutoff before sending demo messages. Keep these settings
fixed across restarts. The worker binds the database and Git checkpoint to
this single test scope and to the chosen model, effort and context mode.
The default is GPT-6 Luna at `medium`. Set `HINKI_CODEX_MODEL` and
`HINKI_CODEX_REASONING_EFFORT` in the host environment to select one
configuration at startup. The Sol rollback uses `gpt-6.2-sol` and `medium`.
Use a matching checkpoint for recovery. To change configuration, stop the
worker, preserve the previous runtime and use a fresh synthetic checkpoint.
The demo defaults to inline context. Set `HINKI_STAGE13_TEST_CONTEXT=file` to
use the protected file as the context entry point on a fresh synthetic
checkpoint. Keep the mode fixed for the entire demo.

```sh
node eval/stage13-demo.ts serve "$runtime" "$cli"
```

Create two explicit topics, A and B. Send the following turns one at a time,
waiting for each reply. Stop with Ctrl-C after step 2 and run the same
`serve` command again before step 3.

| Step | Topic | Synthetic message |
| --- | --- | --- |
| 1 | A | В Тихом саду лучше утром, пока нет очереди. После дождя глиняная тропа скользкая. |
| 2 | B | Для своего маршрута «Утро в саду» я бы включила Тихий сад первой остановкой, а потом поехала на автобусе к смотровой. |
| 3 | A | Уточню: очередь бывает только по выходным. Про скользкую тропу всё верно. |
| 4 | B | Что теперь учесть в маршруте у Тихого сада? |
| 5 | A | Спасибо! |

```sh
node eval/stage13-demo.ts inspect "$runtime"
git --git-dir="$runtime/host/knowledge.git" log --format='%h %B' --name-status
```

Verify two different session numbers, the same session number on each topic
after restart, and a delivered reply for each turn. Read the committed files
for the same place ID, the route's authored stop order, the weekend queue
correction and the preserved rain condition. Check for a natural follow-up
question and that topic B's revisit reflects the correction. The greeting or
thanks turn should show equal base and final revisions. Keep the resulting
dialogue, Git summaries and token counts within the synthetic run.

### Synthetic worker recovery

On startup the worker reconciles prepared turns against the trusted base,
expected tree and host commit trailer before allowing another writer. For an
interrupted running turn, confirm that all prior Codex processes and their
descendants are stopped. If uncertain, reboot the host before recovery. Then
run `node eval/stage13-demo.ts recover-running "$runtime" --writers-stopped`.
Recovery restores the base, invalidates the affected native session and
retains the originals for retry. A failed turn can be requeued with
`node eval/stage13-demo.ts retry "$runtime" <turn-id>` after inspection.

Ordinary delivery retries use the outbox. A send left unresolved by a crash
holds that lane as uncertain. Inspect Telegram and the outbox before any
manual resend. A committed turn held after grant revocation, an unexpected
HEAD or a changed protected file requires operator inspection. Preserve the
runtime directory and SQLite state for diagnosis. For disk-full failures,
restore free space before resuming. Machine sleep stops progress and Telegram
updates can expire while the service is down. The tests cover application
interruptions, with no power-loss durability measurement.

## Stage 1.4 synthetic resource benchmark

Run from the checkout in a macOS host shell. For each sample, initialize a
fresh private synthetic runtime outside Git checkouts and system temporary
directories, and sign in with its own official ChatGPT login as in the
Stage 1.3 runbook. Use the bundled CLI 0.177.4. Each line of benchmark
output contains counters and status only. Keep any captured output and
native session files inside the private runtime.

```sh
node eval/stage14-benchmark.ts first "$runtime" "$cli" gpt-6.2-sol medium inline
node eval/stage14-benchmark.ts resume "$runtime" "$cli" gpt-6.2-sol medium inline
node eval/stage14-benchmark.ts holdout "$runtime" "$cli" gpt-6.2-sol medium inline
```

The first two commands replay the five Stage 1.3 originals with a process
restart after B1. The third sends a longer authored route in a new topic.
The SDK is native. The harness injects private-topic updates and uses an
in-process outbox receiver. The authorized live Telegram smoke is separate.
Review the committed files and private reply/source evidence in the runtime
against the originals. For the holdout, check stop order, transfer and meal
stops, the dry-weather detour, workshop availability, the independent bridge
recommendation and the unresolved turn. Do not resume a failed sample as if it
were a successful first attempt.

The example pins GPT-6.2 Sol at `medium` as the reference. Use the same model
and effort arguments for all phases of a sample. For the context comparison,
replace `inline` with `file` in all three commands.
Both modes write the exact same protected metadata file and use the same
instructions for source citations, Git and UUIDs. Inline mode also includes
the file contents in the SDK input. Keep the mode fixed across the restart.
Verify the model and effort from native evidence and compare the same six turns,
including the held-out route. Repeat the five core turns per mode in fresh
workspaces, subject to the subscription limit. Stop on auth or quota errors.
Check usage deltas, elapsed time, completed tool item categories, attempts and
native continuity alongside the human review.

For a model and effort comparison, use the final inline mode and an existing
matched reference. The [Luna evaluation](docs/stage14-luna-evaluation.md)
records the phase gates, results and cost calculation.

The CLI's terminal usage is a thread snapshot. Add same-thread deltas across
turns and keep cached input and reasoning as breakdowns of input and output.
An all-zero report can represent missing usage. The SDK does not expose all
internal requests, compaction, effective model settings or quota consumption
in this stream. SDK wall time includes process startup and tooling. The
controlled queue delay measures intake-to-dispatch without contention.

## Legacy operation and recovery

`pnpm bot` starts the legacy service and reads the ignored `.env`; live operation requires founder authorization. The `inbox`, `acquisition` and `knowledge` pnpm commands provide legacy inspection and recovery. Inspect queue and review state before retrying. Keep `data/`, generated `knowledge/` exports and credentials private. Before migrating a database, make a consistent SQLite backup, verify it read-only with `PRAGMA integrity_check`, and test recovery on a disposable copy. Retain the original, existing exports and approval history.

Run `git show 72d9ccb049cbff8a151a3fc4527abd16d5e1c8d6:README.md` for the legacy operating commands, recovery details and historical Ollama and Telegram evaluation findings.
