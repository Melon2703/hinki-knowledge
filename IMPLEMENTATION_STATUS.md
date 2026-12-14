# Hinki Knowledge — Implementation Status

Plan v2.4 · Stage 1.4 · 2026-12-14

Checkout `main` at `740312bd2659c5a015c107cfdafa0277b784846f` at entry, with the owner's v2.4 plan edit in the working tree. This revision contains the Stage 1.3 live evidence below.

Current stage **COMPLETE**. Stage 1.3 remains **PASS**. Stage 2.1 is eligible as a separate assignment.

## Stage 1.4 handoff

| Exit gate | Result | Evidence |
| --- | --- | --- |
| Account for native SDK usage | **PASS** | The pinned SDK forwards CLI events. The tagged [CLI JSON output processor](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/exec/src/event_processor_with_jsonl_output.rs#L125) uses the latest thread total. The [core restores the previous snapshot on resume](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/src/session/mod.rs#L1978) and [adds reported usage](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/protocol/src/protocol.rs#L2676). Summed provider response records in the synthetic rollout exactly matched SDK deltas for all six native baseline turns, across three threads. The [provider usage mapping](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/codex-api/src/sse/responses.rs#L120) maps cached input and cache writes as input details and reasoning as an output detail. Missing detail counters can appear as zero. |
| Fresh matched baseline and candidate | **PASS** | Both modes completed a fresh six-turn Sol `medium` run with the same prompt revision, originals and restart boundary. Native records confirmed model, effort and SDK deltas. See the [commands](README.md#stage-14-synthetic-resource-benchmark). |
| Measured repeatable reduction and semantic quality | **PASS** | Inline reduced verified input in the initial matched pair and the independent five-turn repeat at the final prompt revision. Both modes preserved native continuity, critical knowledge and ordinary dialogue. Noncached input and wall time varied. |
| Repository and CLI isolation | **PASS** | `pnpm check` passed TypeScript and 45 tests with the opt-in inline path. Pinned CLI Seatbelt probe passed with 3 permitted and 10 denied synthetic operations in the host shell. |
| Native continuity and live Telegram smoke | **PASS** | Both labelled A/B threads resumed after process restart in the matched Sol samples. In the founder-authorized Telegram smoke, one explicit topic received two replies on the same native Sol `medium` thread using inline context. |

### Controlled Sol comparison

The SDK default and the synthetic demo now request GPT-6.2 Sol at `medium`.
The earlier Astra and Luna samples are excluded from the Sol comparison.
Their files and SQLite state were preserved outside the checkout. The Astra
sample corroborates the pinned SDK accounting. The Luna sample stopped after
the host rolled back a rejected route edit. The interrupted Astra inline
sample was preserved without recovery or reuse. The Sol samples start with
fresh workspaces, Git and SQLite and new native thread mappings. The official
ChatGPT login remains in the isolated Codex home.

The first Sol file-context sample completed all six turns on first attempt
with one input and one delivered reply per turn. Native turn contexts recorded
`gpt-6.2-sol` and `medium` on all six, and 35 native response records matched the
SDK deltas. The ordinary thanks made no knowledge edit. A and B each resumed
their own thread after the process restart, and B used A's weekend-only queue
correction while preserving the rain caveat. The held-out route retained the
authored sequence, time, optional conditions and uncertain turn at the mill.

| First sample | Input | Cached input | Noncached input | Output | Reasoning (within output) | Wall time (s) | Native responses |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| File, five-turn core | 467,655 | 433,024 | 34,631 | 2,947 | 170 | 111.8 | 25 |
| File, held-out route | 196,551 | 172,288 | 24,263 | 3,271 | 243 | 81.4 | 10 |
| File, six-turn total | 664,206 | 605,312 | 58,894 | 6,218 | 413 | 193.2 | 35 |
| Initial inline, five-turn core | 463,831 | 393,344 | 70,487 | 2,952 | 77 | 112.7 | 24 |
| Initial inline, held-out route | 132,561 | 111,488 | 21,073 | 2,038 | 94 | 55.2 | 7 |
| Initial inline, six-turn total | 596,392 | 504,832 | 91,560 | 4,990 | 171 | 167.9 | 31 |

The initial inline sample reduced six-turn input 10.2% and raised noncached
input 55.5%. Five-turn input fell 0.8% and noncached input rose 103.5%.
Most of the apparent overall reduction came from the held-out route. Native
tool records show continued reads of the current-turn file and avoidable Git
or Python calls on this host. Zero compaction events were observed in these
two complete samples. A file repeat and an intermediate inline sample each
stopped on A1 when the model cited a source filename hash instead of the
immutable source ID. The host rejected and rolled back both edits.

Both modes now carry the same actionable source-ID, Git and UUID guidance.
With those shared instructions, the first matched pair gave these results.

| Shared guidance | Input | Cached input | Noncached input | Output | Reasoning (within output) | Wall time (s) | Native responses |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| File, five-turn core | 400,886 | 343,808 | 57,078 | 2,201 | 42 | 94.9 | 22 |
| Inline, five-turn core | 322,078 | 282,624 | 39,454 | 1,973 | 14 | 86.4 | 18 |
| File, six-turn total | 544,868 | 478,720 | 66,148 | 4,414 | 129 | 152.7 | 30 |
| Inline, six-turn total | 453,260 | 395,136 | 58,124 | 4,442 | 180 | 150.2 | 25 |

Inline reduced core input by 19.7% and noncached input by 30.9%, with six-turn
reductions of 16.8% and 12.1% respectively. Both modes completed all six turns
on the first attempt and retained the held-out route's conditions, order and
uncertain turn. The inline thanks took one native response and zero tool
items. Some contributor replies in both modes contained internal source
citations. After scoping citations to knowledge files, a fresh matched pair
completed all six turns per mode on the first attempt, and all twelve replies
kept the internal IDs out. Native rollout evidence confirmed GPT-6.2 Sol at
`medium`; per-response counts again matched the SDK deltas.

| Current instructions | Input | Cached input | Noncached input | Output | Reasoning (within output) | Wall time (s) | Native responses |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| File, five-turn core | 432,092 | 397,440 | 34,652 | 2,962 | 104 | 113.6 | 23 |
| Inline, five-turn core | 390,487 | 353,408 | 37,079 | 3,027 | 33 | 109.2 | 21 |
| File, held-out route | 149,825 | 130,048 | 19,777 | 2,370 | 109 | 63.1 | 8 |
| Inline, held-out route | 129,421 | 108,672 | 20,749 | 2,359 | 184 | 60.8 | 7 |
| File, six-turn total | 581,917 | 527,488 | 54,429 | 5,332 | 213 | 176.7 | 31 |
| Inline, six-turn total | 519,908 | 462,080 | 57,828 | 5,386 | 217 | 170.0 | 28 |
| File, five-turn repeat | 379,239 | 339,840 | 39,399 | 1,931 | 24 | 86.6 | 21 |
| Inline, five-turn repeat | 350,637 | 303,872 | 46,765 | 2,609 | 65 | 101.2 | 19 |

Inline reduced core input by 9.6% and six-turn input by 10.7%. Noncached
input increased 7.0% and 6.2% respectively. Both modes preserved the correction,
topic continuity and authored route. The independent repeat reduced core
input by 7.5%, with noncached input up 18.4%. Inline handled thanks in one
native request with no tool calls or knowledge change in both samples.
Thanks input was 20,238 versus 42,588 on the first pair and 21,247 versus
41,148 on the repeat.

Across the two matched five-turn pairs, inline reduced input **8.7%** and
used four fewer model responses (40 versus 44). It used 13.2% more noncached
input and 5.1% more aggregate wall time. The first six-turn pair was 3.8%
faster with inline. Total input savings were repeatable on this workload.
The samples give no reliable claim about quota savings or overall latency.
Selected inline as the demo default on the strength of the repeatable total
input reduction, the ordinary-turn savings and the passed correctness gates.
Both final pairs completed all turns on first attempt, with exact projected
originals, no visible internal citation IDs, no recorded compaction and zero
cache writes reported. Per-turn counters and native response evidence remain
in the private sample runtimes. Verified source authority, route sequence
and qualifiers, correction accuracy and the no-change commits by reviewing
the actual replies, files, sources and Git history.

### Authorized Telegram smoke

The founder authorized the same bot and test account as Stage 1.3. Preflight
confirmed a clean queue, Private Topics and topic creation, and an empty
webhook. The exact synthetic challenge established the test-account and topic
allowlist. The server accepted two exact originals, delivered two replies in
that topic and stopped cleanly. Read-only inspection matched both source
projections to SQLite. The first turn created one sourced place record that
preserved the stroller access and rain conditions. The thanks turn resumed
the same Sol `medium` thread and left the revision unchanged. Delivery
uncertainty and visible internal source citations were both zero. The
private runtime retains the source, Git, reply and native usage evidence.

### Historical reference

The historical Stage 1.3 figures below are thread snapshots. The following increments are derived within each resumed thread under the pinned accounting semantics. Original rollout details were unavailable for correlation.

| Turn | Input | Cached input | Noncached input | Output |
| --- | ---: | ---: | ---: | ---: |
| A1 | 64,890 | 53,888 | 11,002 | 561 |
| B1 | 108,265 | 91,776 | 16,489 | 1,015 |
| A2 | 69,318 | 61,056 | 8,262 | 381 |
| B2 | 35,626 | 33,024 | 2,602 | 173 |
| A3 | 37,998 | 36,480 | 1,518 | 88 |
| Historical derived total | **316,097** | **276,224** | **39,873** | **2,218** |

The derived input-plus-output total is **318,315**. The 628,196 reported sum counts earlier snapshots again. These are usage counters and provide no direct subscription quota conversion.

- The runner uses the authorized synthetic worker, exact fixture originals, one message per turn, an actual process restart, and the durable outbox with an in-process receiver. It records completed tool item categories, SDK and host wall time, controlled intake-to-dispatch delay, attempt, batch size and same-thread deltas. Store sample outputs and native logs with the disposable runtime.
- Preserve restart continuity, exact originals, authorized isolation and no-change semantics in later stages. Compare matched per-turn input and noncached input alongside output, elapsed time, retries and quality. To roll back inline context in the demo, set `HINKI_STAGE13_TEST_CONTEXT=file` with the same Sol model and effort on a fresh synthetic checkpoint.

## Stage ledger

| Gate | Result | Evidence |
| --- | --- | --- |
| Phase 0 | **PASS** | Baseline 18 offline tests. Official SDK and CLI 0.177.4 verified with ChatGPT login, native start and restart resume, active abort and macOS isolation. Authorized disposable bot checks on macOS and iOS observed explicit numeric lanes, correct replies, route stability after restart, rename and edit, and deleted-topic API 400. Neither client exposed a separate General lane. |
| 1.1 A. SDK adapter | **PASS** | [Adapter tests](tests/codex-runtime.test.ts) verify the pinned stream contract. Live [smoke](eval/stage11-smoke.ts) observed separate native IDs, resumed in a fresh process and recovered a dialogue-only marker. The delayed synthetic write was absent after active cancellation. |
| 1.1 B. Workspace and permissions | **PASS** | [Workspace tests](tests/knowledge-workspace.test.ts) cover protected paths and linked files, immutable source projections, private Git and record validation. CLI sandbox and authenticated SDK checks each allowed three fixture operations and denied ten, including other scopes, protected files and loopback. |
| 1.1 C. Initial Knowledge Engineer | **PASS** | Live synthetic route, fresh-process correction and second-topic turns preserved source versions, stop IDs and order, material conditions and open questions. See [smoke](eval/stage11-smoke.ts). |
| 1.2 A/B/default and malformed topics | **PASS** | [Fake Telegram fixtures](tests/topic-state.test.ts) cover interleaved A/B/default input, same-topic welcome, attachment notices and typing. Default sends omit the route field. Marked messages with absent or unusable numeric routes produce a redacted report and no source or send. |
| 1.2 Exact originals, replay and access | **PASS** | Fixtures verify exact text including whitespace, Unicode and embedded NUL, source identity across replay under changed content/route, update deduplication, reply metadata, rejection of groups, bots, unauthorized accounts and pre-grant messages, and isolation by account and grant. An injected enqueue failure rolls back the original and leaves the offset unconfirmed. A separate read connection sees committed originals before the successful offset advances. |
| 1.2 Session persistence | **PASS** | Fixtures close and reopen SQLite, then read separate A/B/default thread mappings. A rename, late creation service event and simulated 30-day gap leave the original topic identity intact. A different runtime key or grant cannot resume the old mapping. All native IDs in these fixtures are synthetic. |
| 1.2 Outbound delivery and activation | **PASS** | Fixtures reopen the pending outbox, verify exact ordered chunks and delivered IDs, hold only the affected topic after permanent 400, and keep the same destination after mismatch and 429. Delivery rechecks the grant. The topic path is unconnected to the production entry point. A legacy inbox is refused by topic initialization. |
| 1.2 New live transport observations | **UNVERIFIED** | This assignment's exit gate uses fake Telegram fixtures. No live bot or client was run in Stage 1.2. Default-lane behavior and visible typing remain unobserved on a real client. |
| 1.3 A. Prepare, host Git and atomic finalization | **PASS** | [Worker fixtures](tests/topic-worker.test.ts) save an exact prepared reply before changing HEAD, then verify a single two-file commit, stable parent and host trailer. Before finalization the outbox is empty. No-edit recovery preserves the base revision and reconstructs the exact reply across ordered chunks. |
| 1.3 A. Recovery, cancellation, invalid edits and delivery | **PASS** | Injected exceptions after preparation and after Git commit recover across a SQLite reopen without rerunning the fake runtime. A changed prepared tree at base rolls back. Valid dirty content without a journal and an unrelated HEAD pause the writer. Fixtures cover a second writer, delayed writes during fake cancellation, a paused unverified shutdown, clean-session recovery with a same-topic transcript, a linked-file rejection, revocation before and after commit, and outbox-only retry after Telegram 429. |
| 1.3 B. Offline synthetic trajectory and restart | **PASS** | Fake Telegram polling acknowledged five stored originals across A/B. The fixture closed and reopened SQLite after the first two replies. It observed two separate fake thread mappings, three Git commits, five delivered replies and two unchanged revisions. It covers a natural follow-up question, a correction and a cross-topic revisit using the committed file. |
| 1.3 B. Disposable CLI isolation | **PASS** | `node eval/stage13-demo.ts init "$runtime"` and `node eval/stage11-smoke.ts sandbox "$runtime" "$cli"` on the host measured 3 allowed and 10 denied synthetic file/network checks with pinned CLI 0.177.4. The first attempt inside the managed shell failed with `sandbox_apply: Operation not permitted`. The host-shell run passed. This check involved no model inference or Telegram. |
| 1.3 B. Live native SDK and Telegram A/B | **PASS** | Official ChatGPT login verified using pinned SDK/CLI 0.177.4. The owner explicitly authorized temporary synthetic use of the same bot configured for the main service. Telegram identified that single bot by ID, confirmed Private Topics and user topic creation, and reported an empty queue and no webhook before startup. The live run used the Phase 0 test account and guarded polling. Five original messages and five replies completed with zero uncertain deliveries. A and B used distinct native threads and each thread resumed after the service process restarted. Three host commits and two no-change turns were verified. The synthetic service exited cleanly after the fifth reply. |

## Stage 1.3 handoff

- [Serial worker](src/topic-worker.ts) binds one synthetic account and grant to a dedicated SQLite file and Git work tree. It projects exact originals, sends the latest revision with the turn context, journals candidate thread and prepared response, validates exact bytes, and adopts a successful thread only in the finalization transaction. A separate SQLite writer lock is released by the OS. The Git writer uses local blobs and trees, a host-generated `Turn-ID` trailer and compare-and-swap on the main ref. SQLite uses `synchronous=EXTRA` and Git commit operations request fsync. Power-loss durability remains unmeasured.
- [Offline example](tests/topic-worker.test.ts) uses A's “В Тихом саду лучше утром, пока нет очереди” and a follow-up about a rain alternative. B records the place as a route stop. A corrects the queue to weekends and B revisits the weekend condition while the rain condition remains. Example paths are `places/quiet-garden.md` and `routes/garden-morning.md`. Boundary fixtures recover `Turn-ID: tg-7-42-201` for a two-file commit. These excerpts, IDs and token counts are synthetic fixture results.
- [Demo runbook](README.md#stage-13-synthetic-topic-demo) documents a disposable service and recovery commands. A native abort or unclean SDK exit holds the running turn until the operator verifies prior writers have stopped. The deterministic cancellation test simulates verified writer shutdown. The previous Stage 1.1 native probe checked one actual command tree; active native cancellation through the Stage 1.3 service remains unverified. A crash during an outbox send holds only that lane as uncertain.
- Baseline `pnpm check` passed with 29 tests before changes. Final `pnpm check` passed TypeScript and 41 tests on Node 24.3.0 and pnpm 11.20.0. `git diff --check` passed. No production entry point change, legacy migration, expert activation, publication or remote push took place.
- The live run used the commands documented in the demo runbook: `node eval/stage13-demo.ts auth "$runtime" "$cli"`, `node eval/stage13-demo.ts serve "$runtime" "$cli"` twice under the same grant, and `node eval/stage13-demo.ts inspect "$runtime"`. Host Git history and read-only SQLite inspection confirmed one delivery per turn, the expected lane on each result, exact SQLite originals matching all five source projections, and two native mappings across restart. The demo poller now stops on a batch outside the synthetic grant before acknowledging the batch. The separate-bot condition was superseded by the owner’s explicit authorization for this run. No real expert materials were processed.

### Live synthetic evidence

| Turn | Observed result | Host revision | Telegram reply ID | Input / cached input / output tokens |
| --- | --- | --- | --- | --- |
| A1 | Saved the morning and rain advice and asked how the contributor plans the walk after rain. | `8285f4d` | 54 | 64,890 / 53,888 / 561 |
| B1 | Saved the authored sequence and asked which viewpoint the contributor meant. | `42d3423` | 57 | 108,265 / 91,776 / 1,015 |
| A2 after restart | Scoped the queue to weekends and preserved the slippery clay trail after rain. | `146f799` | 60 | 134,208 / 114,944 / 942 |
| B2 after restart | Used A's correction in the route answer. “В будни ради очереди торопиться не нужно.” It also retained the warning about rain. | `146f799` (no change) | 62 | 143,891 / 124,800 / 1,188 |
| A3 after restart | Replied “Пожалуйста! Спасибо за уточнения 😊”. | `146f799` (no change) | 63 | 172,206 / 151,424 / 1,030 |

The three commits form a single chain from `dceca70` and each carries the host turn trailer for its original. `places/tikhiy-sad.md` retains its UUID and cites the exact A1 and A2 originals. `routes/utro-v-sadu.md` cites B1 and keeps the ordered garden, bus transfer and unresolved viewpoint. Its garden stop references the existing place UUID. The host validator passed against the final files. The original handoff summed the SDK snapshots as 623,460 input, 536,832 cached input and 4,736 output. The Stage 1.4 handoff gives the incremental interpretation. Reported reasoning and cache-write counts were zero. Stage 1.3 `pnpm check` passed TypeScript and all 41 tests.
