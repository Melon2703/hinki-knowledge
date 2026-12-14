# Hinki Knowledge — Implementation Status

Plan v2.6 · 2026-12-14

Checkout `main` at `e1de869` with uncommitted Stage 2.4 changes. Stage 2.1 and 2.2 changes are committed at this revision.

Current assignment **Stage 2.4 — PARTIAL**

Next eligible action **Resolve Stage 2.4 public link and research gates, plus the photo scope decision, before Manual Acceptance.**

## Ledger

| Assignment or gate | Status | Evidence |
| --- | --- | --- |
| Phase 0 and Stages 1.1–1.3 | PASS | [Historical verification ledger](https://github.com/Melon2703/hinki-knowledge/blob/2467ca40640b6f266fd70062a425e797a9f025d4/IMPLEMENTATION_STATUS.md). |
| Stage 1.4 | PASS | [Luna evaluation](docs/stage14-luna-evaluation.md). GPT-6 Luna Medium inline and SDK/CLI 0.177.4 remain the defaults. |
| Stage 2.1 and Stage 2.2 engineering | PASS | [Committed verification evidence](https://github.com/Melon2703/hinki-knowledge/blob/e1de869/IMPLEMENTATION_STATUS.md). Offline startup, deterministic topic and recovery checks, scoped macOS CLI probes and text/legacy restores. |
| Stage 2.4 media intake, preparation and checkpoints | PASS | Mac host tools processed synthetic OGG/Opus, Markdown, DOCX and PDF. Disposable checkpoint restored committed media evidence and rejected modified raw bytes. |
| Stage 2.4 bounded public link retrieval and research | UNVERIFIED | URL metadata is durable. Public retrieval, external evidence retention and release-safe research are missing. Native search remains disabled. |
| Stage 2.4 photo interpretation | UNVERIFIED | The pinned SDK accepts a `local_image` input and CLI 0.177.4 advertises `exec --image`. Luna pixel interpretation remains unverified. Host retention and a routed limitation notice are available. Explicit owner scope decision required if leaving photos off. |
| Owner Manual Acceptance | UNVERIFIED | Intended Telegram account and client, real media routing, contributor experience, final permission profile, speech meaning and integrated Luna handling. See the [acceptance runbook](README.md#owner-synthetic-acceptance). |
| Expert pilot and publication | UNVERIFIED | Conclude release checks and verify that the intended subscription permits this specific unattended workflow. Separate authorization and v2 contributor consent are required before expert activation. Publication requires separate authorization. |

## Latest handoff

- Authorized attachments and exact captions, edits, forwarding data and link targets enter SQLite before update acknowledgement. Only the host contacts the fixed Telegram Bot API file endpoint. Verified originals and derived renditions are immutable and scope-local. Normal retries reuse ready renditions. Source and checkpoint validation verify parent relationships and hashes. Held media errors use the routed outbox and `pnpm bot status` reports the failure category, size and preparation time.
- `pnpm check` passed TypeScript and 64 tests, including targeted regressions for descriptor-before-offset intake, Telegram path/size checks, revocation during lookup, interrupted download, media edit linkage, honest unavailable delivery and a disposable media checkpoint restore that rejects corruption. The isolated CLI 0.177.4 canary passed in synthetic and expert-shaped fixture roots, with four expected allows and twelve denials each. It proved scoped rendition reads and denied rendition changes, raw blob access, unrelated scopes, protected state and arbitrary loopback access.
- Host spot checks used FFmpeg 9.0, whisper.cpp 1.8.3 with multilingual small, Poppler 26.11.0 and Pandoc 3.9. The eight-second synthetic Russian voice fixture took 7.33 seconds to prepare, including tool startup and model fingerprinting. It preserved the 08:00 departure, route order and rain qualifier. It misspelled the second place name and flagged low decoder scores in that segment. Owner acceptance still needs representative speech. DOCX preserved a list and time in a table. PDF preserved page order and flagged a blank text layer on page two. No live Telegram operation, cloud model invocation or real expert access was performed.
- The SDK exposes `cached` and `live` search modes. Its pinned search event exposes a query and call identifiers after dispatch. That event does not establish pre-dispatch controls on private content or provide the page evidence needed for durable citations. An isolated synthetic probe can verify hosted capability and source metadata. A release-safe native path still needs enforceable disclosure and evidence controls, or a narrow host-mediated retrieval path with destination, DNS, connection and redirect validation. The runtime continues to disable native web search and shell networking.
- Legacy data remains in the Stage 2.2 archive at `data/legacy-archive-stage22/`. Retain it privately. Prior v1 consent and activation evidence is preserved. Real processing requires new v2 consent and fresh owner activation. Review [local media setup](README.md#local-media-preparation) and [recovery](README.md#status-recovery-and-checkpoints) for limits, commands and deletion scope.
