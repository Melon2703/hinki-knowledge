# Hinki Knowledge — Implementation Status

Plan v2.6 · 2026-12-15

Checkout `main` at `c74406f` with uncommitted Stage 2.4 follow-up changes.

Current assignment **Stage 2.4 — COMPLETE**

Next eligible action **Resolve the subscription and activation gates before any expert pilot.**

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
| Expert pilot and publication | UNVERIFIED | Verify that the intended subscription permits this unattended workflow, then obtain separate owner activation and applicable v2 consent. Publication requires separate authorization. |

## Latest handoff

- Voice, documents, originals and recovery retain the existing design. JPEG normalization removes metadata, caps decoded size and exposes a scoped read-only derivative. Media subprocesses deny unrelated file contents, network access, out-of-scratch writes and unrelated executables. The real macOS regression allowed scratch data and the specific Whisper model, denied reads of unrelated, sibling and symlinked canaries, blocked loopback, and checked decoder/tool compatibility and the Codex JPEG read/write boundary. It used a second of artificial silence to exercise the changed Whisper profile without re-evaluating transcription. Use native Apple Silicon builds. The Rosetta Pandoc bundle could not start with the narrowed profile. Native Pandoc 3.9 passed.
- Hosted Luna search was tested with only the public IANA query, its URL and the synthetic image. Actual SDK web events exposed action and results fields as well as the query and call ID. These arrive after dispatch. Native search therefore stays disabled in contributor threads. The host admits exact operator-registered public URLs, pins an approved IPv4 address, rejects unsafe destinations and redirects, and saves attributed evidence in the scoped SQLite/checkpoint path. Input from the conversation cannot become a network query or arbitrary URL. This release supports research within the approved catalog. Unregistered URLs and IPv6-only pages are unavailable. Catalog configuration is deliberately excluded from restored outbound authority. See [public link setup](README.md#public-link-retrieval-and-research).
- `pnpm check` passed 68 tests, including the scoped SDK image payload, public DNS, redirect and revocation checks, and durable lookup through a restart, citation commit and disposable checkpoint restore. `git diff --check` passed. The engineering follow-up did not repeat the semantic benchmark. The subsequent live Telegram run was limited to synthetic owner acceptance.
- Legacy data remains in the Stage 2.2 archive at `data/legacy-archive-stage22/`. Prior v1 consent and activation evidence is preserved.

## Owner manual acceptance — 2026-12-15

- The owner used the existing test bot with an isolated synthetic scope and confirmed that the two-topic walkthrough worked, including documents, photo, public lookup, voice and follow-up. The restarted bot returned a 09:00 departure from Kutaisi and preserved the recommendation to skip the canyon in heavy rain.
- The synthetic knowledge workspace contained one route. Its committed history preserved 08:00, 08:30 and 09:00. The current file matched Git revision `759a448` and the SQLite writer checkpoint, with citations to the DOCX and exact edited Telegram version. The test workspace retained the DOCX, photo, voice rendition and IANA snapshot. Seven delivered replies were recorded at inspection.
- The run uncovered a Git commit validator that rejected edited-message turn IDs. The fix accepted the existing edit ID format, recovered the prepared turn from local state and delivered its saved reply. A focused regression now verifies that a knowledge change from an edit can be committed. The full `pnpm check` passed all 68 tests after recovery.
- This was acceptance of the owner's synthetic walkthrough. Invitation onboarding, the default lane and an owner-run checkpoint restore were outside this walkthrough. The test service stopped cleanly after acceptance. The polling lease was released, with zero active turns and zero undelivered replies. Expert processing stayed disabled.
