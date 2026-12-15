# Hinki Knowledge — Implementation Status

Plan v2.6 · 2026-12-15

Checkout `main` at `340fe70` with the expert onboarding and startup changes.

Current assignment **Telegram session cost and Knowledge Engineer behavior — deterministic engineering PASS**

Next eligible action **Run synthetic Telegram UX acceptance on the intended clients. Confirm provider entitlement and obtain separate founder production release authorization before issuing a real invitation.**

## Ledger

| Assignment or gate | Status | Evidence |
| --- | --- | --- |
| Phase 0 and Stages 1.1–1.3 | PASS | [Historical verification ledger](https://github.com/Melon2703/hinki-knowledge/blob/2467ca40640b6f266fd70062a425e797a9f025d4/IMPLEMENTATION_STATUS.md). |
| Stage 1.4 | PASS | [Luna evaluation](docs/stage14-luna-evaluation.md). GPT-6 Luna Medium inline and SDK/CLI 0.177.4 remain the defaults. |
| Stages 2.1 and 2.2 engineering | PASS | [Committed evidence](https://github.com/Melon2703/hinki-knowledge/blob/e1de869/IMPLEMENTATION_STATUS.md). |
| Stage 2.4 media intake, preparation and checkpoints | PASS | [Prior evidence](https://github.com/Melon2703/hinki-knowledge/blob/c74406f/IMPLEMENTATION_STATUS.md) plus focused subprocess and photo-profile checks on the Mac. |
| Stage 2.4 bounded public URL retrieval and research | PASS | One synthetic Luna compatibility probe confirmed hosted search and URL open. Private sessions use the approved public URL catalog with host-controlled HTTPS retrieval and durable evidence. The real host request retrieved IANA's Example Domains page. |
| Stage 2.4 photo interpretation | PASS | In the same synthetic Luna call, the pinned SDK sent one harmless image and the model identified the random six-digit code from the pixels. The worker attaches only normalized current-turn photo projections. |
| Owner Manual Acceptance | PASS | The owner confirmed the synthetic Telegram walkthrough worked, including the correct route after restart. Evidence below. [Acceptance runbook](README.md#owner-synthetic-acceptance). |
| Native autonomous research in an isolated synthetic scope | PASS | Pinned SDK/CLI 0.177.4, official ChatGPT login, Luna Medium. Independently found IANA starting from a new RFC URL. A fresh BIPM/NIST comparison on the final retention path committed two matched sources in one turn. |
| Native autonomous research in an expert scope | PASS, deterministic | The normal path enables the existing native SDK tool only for an activated expert grant with exact delivered `/consent_web_v1` terms accepted. No expert catalog is required. Offline tests used fabricated material and a fake SDK stream. |
| Expert onboarding and startup simplification | PASS, deterministic | Live invitation creation, automatic consent-gated activation, release denial and ordinary restart verified with offline fixtures. |
| Active-turn web consent withdrawal | PASS, deterministic and process-level | Verified cancellation, rollback, no-web retry, other-topic processing, progress cleanup and the unchanged fail-closed gate. The Telegram client scenario remains UNVERIFIED. |
| Proactive knowledge acquisition | PASS, limited synthetic sample | The final Orebi dialogue elicited decision criteria, saved the answer, reused it in a second topic and closed the conversation without a follow-up. See observations below. |
| Attribution correction | PASS, one synthetic turn | Original Dadi relationship error was in canonical Markdown only. A fresh Iori turn kept firsthand, reported and recommended material separate in both Telegram text and Git. |
| Final Telegram acceptance | UNVERIFIED | [Owner scenario](README.md#final-pre-pilot-telegram-acceptance) is ready. |
| Expert pilot and publication | UNVERIFIED | Verify the intended account's entitlement for this unattended workflow, then obtain separate founder production release authorization and the applicable contributor consents. Publication requires separate authorization. |

## Telegram session cost and Knowledge Engineer behavior

- Standalone exact help questions use a built-in reply with a durable outbox, no model attempt, and no source projection or knowledge edit. Mixed messages still use the native thread. The worker refreshes trusted instructions under the writer lock after recovery while retaining the existing writer key and native mappings.
- The status command exposes native per-turn response counts, token usage and available limit snapshots when the bounded local rollout reader can attribute them to a completed SDK attempt. The reader reproduced four calls, 59,551 input tokens and 440 output tokens from the audited historical turn. Account-level snapshots do not measure a per-turn quota charge.
- The repository check passed with 78 tests passing, zero failures and one skip because the Darwin process table was unavailable. No new model calls or semantic benchmarks ran.
- **UNVERIFIED in live service.** The existing synthetic service owns the writer lock and still has the old deployed instructions. The refresh path passed offline; it applies on the next authorized startup after recovery. Live response wording, sandbox editing behavior after the instruction refresh, and resulting token savings were not remeasured.

## Expert onboarding and startup evidence

- The owner CLI writes advance approval at invitation creation. Invite creation uses the already registered Telegram destination and a SQLite transaction independent of the polling lease. The final required consent and activation commit together before the acknowledgment. Optional hosted web permission remains independent. Historical authorizations retain their writer key and cutoff. Older pending invitations receive no new approval during migration.
- Eight focused tests passed. They cover single redemption, durable button evidence, the consent boundary within a Telegram timestamp second, release separation, legacy grant migration, session reuse and web withdrawal. An offline CLI smoke used a disposable checkout, Telegram transport stubs and a fixture login check. It started without an enrollment, issued an invite with the poller lease held, observed the writer attach after required consent, and restarted against the same database.
- `pnpm check` passed with 75 tests passing and one skip because the Darwin process table was unavailable in this environment. The pnpm dependency preflight was disabled to use the installed dependency tree after pnpm requested a non-interactive modules purge. `git diff --check` passed.
- Live Telegram enrollment on the intended clients remains unverified. Provider entitlement and founder production release remain pending. No real expert or provider processing was started. The implementation plan was untouched and semantic benchmarks were not rerun.

## Active-turn web withdrawal evidence

- The installed TypeScript SDK 0.177.4 hands cancellation to Node's
  child-process signal. A local process fixture confirmed that the SDK can
  reject with `AbortError` while its child remains alive. The pinned CLI
  handles `SIGTERM` as a turn interrupt once its handler is active.
  [Pinned CLI interrupt and shutdown code](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/exec/src/lib.rs)
- After the hosted turn's SDK stream settles, the host compares macOS process
  snapshots from before dispatch and after cancellation. It requires the
  service's children and any newly orphaned or unaccounted processes to
  clear before rollback. Darwin reparents orphans to PID 1. An ambiguous
  process, including an unrelated new orphan, or a failed probe retains the
  owner recovery gate. This automatic verification currently requires a
  readable Darwin process table.
  [Darwin process exit and reparenting](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/kern/kern_exit.c)
- The process-level regression used the pinned SDK, a local fixture executable
  and a detached descendant. It confirmed that an early stream error waits
  for the descendant to exit and that a surviving descendant remains
  unverified. Worker tests used fabricated messages and delivered-button
  fixtures. They covered revocation before acknowledgment through the
  existing intake transaction, no-web retry after rollback, another topic
  during backoff, progress cleanup, one commit and one reply, changed
  permission after rapid reacceptance, and complete access revocation.
  Cancellation cannot recall requests already dispatched to external
  services.
- `pnpm check` passed all 75 tests on macOS, including the subprocess test
  with access to the host process table. `git diff --check` passed.
- No live model call or live Telegram polling ran. No real expert was
  activated and no real expert material was processed. Use the
  [Telegram UX acceptance scenario](README.md#telegram-ux-acceptance)
  for client verification.

## Telegram UX evidence

- The normal enrollment path starts with Telegram's invite and Start
  button. In Russian, each card shows the full versioned terms and its own
  choices. The private-chat menu opens settings and help. Optional web
  permission can be declined, enabled later or withdrawn without requiring
  a new owner activation for ordinary acquisition. Required consent and
  owner activation still gate expert processing. The legacy command evidence
  and compatibility paths remain readable. A topic-status button checks the
  current queue or delivery state without starting a model or a retry.
- Callback processing happens in the host. SQLite retains bot/enrollment and
  delivered message bindings, terms, the choice and its update ID. Successful
  decisions are committed before callback acknowledgment. Repeated, wrong-route
  or superseded actions cannot overwrite a saved decision. Completed keyboards
  are cleared when the next screen is delivered. Checkpoint restore preserves
  decisions and invalidates previously delivered buttons.
- One quiet temporary Telegram message per busy topic reflects the oldest
  eligible turn. Actual media and SDK events may refine the status. Labels
  are throttled and scoped to that turn, with typing as the delivery fallback.
  The journal lets startup and shutdown clean up confirmed message IDs. A
  failed Telegram deletion can be retried at startup. A send accepted by
  Telegram whose response was lost can leave an untracked temporary message.
  Final answers still go through Git/SQLite finalization and the existing
  outbox. No model reasoning or partial answer is sent as progress.
- The official Bot API documents private topic draft routing and a 30-second
  native preview. The preview has no documented explicit immediate dismissal
  for this text-status flow. The implementation uses an editable message
  so it can delete the status explicitly. No live Telegram client was exercised.
  See [Telegram UX acceptance](README.md#telegram-ux-acceptance). No real
  expert was activated and no real expert material was processed.
- `pnpm check` passed 73 tests, with targeted coverage of callback binding,
  durable acknowledgment, optional web withdrawal, expert evidence restored
  with button acceptance, progress routing, throttling and recoverable
  cleanup. `git diff --check` passed and the implementation plan was untouched.

## Final pre-pilot evidence

- The separate, optional `/consent_web_v1` updates disclosure for the
  native search feature. It states that Codex draws on conversation and
  stored notes, that search services and sites may receive outbound requests,
  and that Hinki cannot check all queries before dispatch. The instruction
  to minimize public queries and exclude confidential details is behavioral.
  The v2 source/rights and cloud terms, prompt records and prior activations
  remain intact. An existing contributor can accept after `/start` in
  Telegram. Existing native threads continue to work. The dispatch gate
  checks the active grant, owner processing authorization and current web
  consent. Access revocation cuts off further processing.
- Expert results use the existing SQLite, source projection and Git path.
  Evidence includes receipt time, attribution, a snippet or explicit
  metadata label, and the web consent version. A line count or title gives
  source identity only. The agent instructions distinguish page passages
  actually read from snippets, metadata and interpretation. The fallback
  catalog still retains text actually downloaded by Hinki. The filesystem,
  credentials and shell network profile were unchanged.
- Re-read both captured Dadi replies and the committed Markdown. The
  unsupported family relationship was present only in the Markdown sentence
  about the May trip. The word “families” in the Telegram reply described
  intended travelers for the advice. The new instructions apply to written
  records and replies and leave identity, group composition, relationships
  and authorship open when unsupported.
- One fresh synthetic Iori turn ran under the pinned Luna Medium SDK with
  official isolated test login. The saved note and delivered reply
  attributed the dry-week walk to firsthand experience, wet clay to a
  colleague's report, and the lower path to the contributor's recommendation.
  Neither output invented a participant relationship or group composition,
  and the reply contained no unnecessary question. No broader evaluation
  was repeated.
- `pnpm check` passed 71 tests. The targeted offline expert test exercised
  a v2-only active grant, the delivered opt-in, continued native thread
  use, metadata-only evidence with the consent version, revocation before
  finalization and checkpoint restore. The SDK test checked that absent or
  denied host authorization prevents live dispatch. `git diff --check`
  passed and the implementation plan was untouched.
- Verified the current public provider documents on 2026-12-15. ChatGPT
  sign-in and non-interactive Codex are documented. The programmatic
  authentication guidance and consumer restriction on automated extraction
  leave entitlement for this particular subscription-backed unattended
  Telegram workflow unconfirmed. See the [provider release gate](README.md#provider-release-gate).
  No real expert was activated and no real material was processed.

## Prior autonomous research and initiative evidence

- The prior assignment enabled hosted research through
  `HINKI_TOPIC_SYNTHETIC_WEB=1` for a synthetic writer. The same native turn performs search, opens
  sources and prepares knowledge. SQLite and the read-only projections retain
  cited or linked hosted result metadata and bounded snippets. Markdown source
  references are checked against IDs derived from actual SDK results. The host
  records receipt time and does not claim a live refresh or full page archive.
  The RFC 2606 and IANA run exposed that limitation: the open record for the RFC
  could report only a line count through the SDK even though Luna received page
  text. The saved comparison is separately attributable to the model. The
  pinned offline sandbox canary with `web_search="live"` had 4 allowed and
  12 denied operations, including denied unrelated reads, protected writes
  and loopback. The final BIPM/NIST check used one successful model turn and
  retained both cited publishers and their returned metadata or excerpt. The
  model runs used fresh synthetic workspaces and an existing isolated
  synthetic login. No Telegram polling or expert processing ran.
- Before changing instructions, the Lurzhi trail test elicited a question
  about the rationale for choosing the forest after rain in the model draft.
  The three attempts yielded two replies rejected by the local path guard
  and one invalid knowledge edit. No draft was delivered or committed, so
  the hidden wet-slab cue and footwear exception were withheld. In a fresh
  Mziuri check with an initial instruction revision, Luna committed partial
  advice and noted the unknown threshold without asking a question. It
  reused the known general advice in another topic but could not interpret
  the yellow-mark shade cue. It also framed the advice in the first person
  on the cross-topic reply. The explicit stop request closed cleanly.
- The resulting guidance puts the choice-changing question in the same reply
  after checking existing knowledge, treats partial route-variant advice as
  expertise, and calls for plain Telegram replies and public fact research
  where authorized. In the fresh Orebi dialogue, Luna asked what made village
  lodging preferable for families. The synthetic contributor then revealed
  October darkness after 18:00, unlit gravel, small children's pace, an
  illuminated village loop and the summer/school-age alternative. Luna
  saved those conditions with both original IDs in one expertise record,
  separated firsthand advice from independent verification and applied
  the existing advice in another topic without a question. It stopped on
  request. The four turns completed on their first attempt. This is focused
  behavioral evidence. The observed earlier misses and reply retries remain
  relevant to the owner acceptance.
- In the fresh Dadi ferry dialogue, Luna kept the conflicting weekday
  observations separately, asked what differed and which cue mattered, then
  recorded the car versus pedestrian distinction, the observed water mark
  and the unknown schedule. It treated that event as a single observation
  and preserved both source references. It did infer that the May group was
  the author's family. The contributor had said only that their group went
  on foot. This is a residual attribution error in the sample.
- `pnpm check` passed all 70 tests, including native event gating, the
  expert SDK guard, retained source identity, prepared recovery and backup /
  restore. `git diff --check` passed. The implementation plan was untouched.
## Stage 2.4 handoff (historical)

- Voice, documents, originals and recovery retain the existing design. JPEG normalization removes metadata, caps decoded size and exposes a scoped read-only derivative. Media subprocesses deny unrelated file contents, network access, out-of-scratch writes and unrelated executables. The real macOS regression allowed scratch data and the specific Whisper model, denied reads of unrelated, sibling and symlinked canaries, blocked loopback, and checked decoder/tool compatibility and the Codex JPEG read/write boundary. It used a second of artificial silence to exercise the changed Whisper profile without re-evaluating transcription. Use native Apple Silicon builds. The Rosetta Pandoc bundle could not start with the narrowed profile. Native Pandoc 3.9 passed.
- During Stage 2.4, hosted Luna search was tested with only the public IANA query, its URL and the synthetic image. Actual SDK web events exposed action and results fields as well as the query and call ID. These arrive after dispatch. Native search therefore stays disabled in contributor threads. The host admits exact operator-registered public URLs, pins an approved IPv4 address, rejects unsafe destinations and redirects, and saves attributed evidence in the scoped SQLite/checkpoint path. Input from the conversation cannot become a network query or arbitrary URL. Stage 2.4 supported research within the approved catalog. Unregistered URLs and IPv6-only pages are unavailable. Catalog configuration is deliberately excluded from restored outbound authority. See [public link setup](README.md#public-link-retrieval-and-research).
- `pnpm check` passed 68 tests, including the scoped SDK image payload, public DNS, redirect and revocation checks, and durable lookup through a restart, citation commit and disposable checkpoint restore. `git diff --check` passed. The engineering follow-up did not repeat the semantic benchmark. The subsequent live Telegram run was limited to synthetic owner acceptance.
- Legacy data remains in the Stage 2.2 archive at `data/legacy-archive-stage22/`. Prior v1 consent and activation evidence is preserved.

## Owner manual acceptance — 2026-12-15

- The owner used the existing test bot with an isolated synthetic scope and confirmed that the two-topic walkthrough worked, including documents, photo, public lookup, voice and follow-up. The restarted bot returned a 09:00 departure from Kutaisi and preserved the recommendation to skip the canyon in heavy rain.
- The synthetic knowledge workspace contained one route. Its committed history preserved 08:00, 08:30 and 09:00. The current file matched Git revision `759a448` and the SQLite writer checkpoint, with citations to the DOCX and exact edited Telegram version. The test workspace retained the DOCX, photo, voice rendition and IANA snapshot. Seven delivered replies were recorded at inspection.
- The run uncovered a Git commit validator that rejected edited-message turn IDs. The fix accepted the existing edit ID format, recovered the prepared turn from local state and delivered its saved reply. A focused regression now verifies that a knowledge change from an edit can be committed. The full `pnpm check` passed all 68 tests after recovery.
- This was acceptance of the owner's synthetic walkthrough. Invitation onboarding, the default lane and an owner-run checkpoint restore were outside this walkthrough. The test service stopped cleanly after acceptance. The polling lease was released, with zero active turns and zero undelivered replies. Expert processing stayed disabled.
