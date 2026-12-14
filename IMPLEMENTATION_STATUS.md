# Hinki Knowledge — Implementation Status

Plan v2.4 · Stage 1.4 cost-efficiency extension · 2026-12-14

Checkout at `4ba98e2` on entry. Stage 1.4 and its Luna cost-efficiency
extension are **COMPLETE**. Stage 2.1 has not started.

| Stage | Status | Evidence |
| --- | --- | --- |
| Phase 0 | **PASS** | Pinned native Codex authentication, restart, abort, and macOS sandbox probes. Disposable Telegram Private Topics preflight passed. |
| 1.1 | **PASS** | Isolated workspace and SDK lifecycle verified with live synthetic acquisition and scoped canaries. |
| 1.2 | **PASS** | Offline topic routing, persisted originals, replay protection, access and outbox tests. The default Telegram lane and visible typing remain unverified on real clients. |
| 1.3 | **PASS** | Authorized A/B synthetic Telegram demo. Five replies, distinct resumed threads, three Git commits, and two unchanged revisions. Durable recovery and outbox retries covered offline. |
| 1.4 | **PASS** | Sol Medium inline reduced input 8.7% over matched core pairs. The authorized Sol inline Telegram smoke delivered two replies, with one committed record and one unchanged revision. |
| 1.4 Luna evaluation | **PASS** | Luna Medium passed all six synthetic turns, at 0.0745 estimated Codex credits per correct knowledge outcome versus 1.3483 for Sol Medium. Luna Low used 41.8% more estimated credits on the matched core and stopped before the holdout. |

The previous evidence, including the Sol context comparison and Telegram smoke,
is retained in `git show 4ba98e2:IMPLEMENTATION_STATUS.md`. The
[Luna evaluation](docs/stage14-luna-evaluation.md) contains the model comparison,
current rates, and reproducibility notes.

- Default: GPT-6 Luna at `medium`, inline context. The SDK and persisted
  session binding use one startup selection. To roll back to Sol Medium, use
  the environment overrides and a matching or fresh synthetic checkpoint
  described in the evaluation.
- The host now rejects contributor replies containing local paths before
  preparing the reply or committing knowledge. The existing rollback flow
  preserves the original. The sandbox and source validator remain unchanged.
- `pnpm check` passed TypeScript and all 50 tests. The Luna comparison used
  an in-process receiver and did not activate live Telegram. Costs are
  rate-card estimates. Account debits, quota conversion and real-expert
  generalization remain unmeasured.
- Keep synthetic runtime evidence, private sources, credentials, and sessions
  outside development Git. Power-loss durability and real expert processing
  remain outside the evidence recorded here.
