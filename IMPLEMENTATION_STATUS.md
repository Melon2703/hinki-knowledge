# Hinki Knowledge — Implementation Status

Plan v2.6 · 2026-12-14

Checkout `main` at `2467ca4`. Stage 2.2 changes are uncommitted alongside the existing Stage 2.1 work and v2.6 plan edit.

Current assignment **Stage 2.2 — COMPLETE**

Next eligible assignment **Stage 2.4 — Multimodal Acquisition & External Research**

## Ledger

| Assignment or gate | Status | Evidence |
| --- | --- | --- |
| Phase 0 and Stages 1.1–1.3 | PASS | [Historical verification ledger](https://github.com/Melon2703/hinki-knowledge/blob/2467ca40640b6f266fd70062a425e797a9f025d4/IMPLEMENTATION_STATUS.md). |
| Stage 1.4 | PASS | [Luna evaluation](docs/stage14-luna-evaluation.md). GPT-6 Luna Medium inline and SDK/CLI 0.177.4 remain the defaults. |
| Stage 2.1 | PASS | Prior 57 tests and disposable CLI verification. Invitation and text batching, immutable edits, prior replies, routed delivery and versioned consent. v1 → v2 migration verified offline on a disposable copy. |
| Stage 2.2 engineering | PASS | TypeScript and 60 tests via `pnpm check`. Offline startup with scripted Telegram and Codex CLI, real host sandbox probes in both fixture scopes, verified text and legacy restores. |
| Stage 2.4 | Pending | Add bounded media/research, update consent and verify affected isolation and checkpoint surfaces. |
| Owner Manual Acceptance | UNVERIFIED | Intended Telegram client, default lane and edit events, enrolled-account UX and visible typing, selected Luna over actual Telegram, and effective final real profile. Complete before real release. |
| Expert pilot and publication | Pending authorization | Separate owner release, contributor consent and owner activation. Publication requires separate authorization. |

## Latest handoff

- `pnpm bot` now starts the scoped Codex service. It verifies Telegram identity, Private Topics, user topic creation and webhook state. A shared SQLite lease excludes the historical same-checkout poller. Separate scope roots, a bot registry and a single grant binding protect each runtime. Real processing defaults to disabled. Activation requires both current consent records, explicit owner authorization and a separate processing switch. Only messages after the activation second qualify. Revocation blocks new processing and delivery and requests cancellation of an active expert turn. A prepared commit with changed authorization remains held for operator inspection.
- `pnpm check` passed with 60 tests. The offline startup smoke initialized via `pnpm bot init` and used the production entry point, actual SDK process adapter, scripted CLI and mocked Bot API. A mixed batch stored one authorized original, delivered one reply to its exact private topic, and rejected a competing poller. SIGTERM stopped the process. No live Telegram, model invocation or real activation occurred.
- Actual pinned macOS CLI sandbox probes ran on the host for disposable synthetic and expert-shaped profiles. Each produced three expected allows and ten denials, covering protected sources/instructions, unrelated and other-scope files, fake secrets, Git and loopback. Verify the intended production root, login and final tool profile after 2.4 and before acceptance. OpenAI directs programmatic CLI workflows to API-key authentication and restricts automated extraction under its consumer terms. Whether the unattended Telegram workflow is permitted on the intended subscription remains unverified before release. [Codex authentication](https://learn.chatgpt.com/docs/auth), [OpenAI consumer terms](https://openai.com/en-GB/policies/row-terms-of-use/)
- Coordinated text checkpoint restore verified SQLite integrity and foreign keys, matching Git history and committed tree, exact original text, delivery evidence, fresh session selection and held uncertain chunks. The checkpoint excludes isolated login/native session files and derived exports. Status shows queue delay, batch size, attempt, outcome and per-thread usage; failed attempts without observed usage remain null. The [operator runbook](README.md#status-recovery-and-checkpoints) covers recovery, retention, cutover and Mac downtime.
- Legacy archive-only decision. The ignored local archive `data/legacy-archive-stage22/` contains a SQLite backup, three earlier SQLite backups and the tracked legacy code at `2467ca4`. A disposable restore verified integrity and references. The current archive has 10 originals, five jobs tagged `authorized-test`, five originals without a job classification, 12 delivered outbox entries, two reviews (pending and stale), two revisions and two evidence references. No pending jobs, undelivered outbox, confirmed reviews or current legacy exports were found. Unknown originals and existing archives remain preserved. No import or legacy replay was authorized. The original store was retained.
