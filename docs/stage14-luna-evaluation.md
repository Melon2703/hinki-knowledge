# Stage 1.4 extension — GPT-6 Luna inference efficiency

Evaluation date: 2026-12-14. Baseline: Stage 1.4 checkpoint `4ba98e2`.
Use the existing Sol Medium inline samples from that checkpoint. The original
Sol context experiment and authorized Telegram evidence are preserved in the
checkpoint's `IMPLEMENTATION_STATUS.md`.

## Method

The pinned Codex SDK and CLI 0.177.4 ran through the isolated official ChatGPT
login with a clean synthetic knowledge workspace for each sample. The existing
Sol reference uses prompt revision 4. The first Luna sample used the same
instructions. Revision 5 adds a common instruction to keep local file paths
and links out of contributor replies. The harness supplies the same inputs and
inline context, restarts
the process after A1/B1, then resumes both native threads and runs the longer
route in a new topic. It uses an in-process Telegram receiver. Start with
Medium, review the initial place and authored route before resuming, and check
the correction, cross-topic revisit and ordinary thanks before the held-out
route. Evaluate Low only after Medium clears the critical checks.

```sh
node eval/stage14-benchmark.ts first "$runtime" "$cli" gpt-6-luna medium inline
node eval/stage14-benchmark.ts resume "$runtime" "$cli" gpt-6-luna medium inline
node eval/stage14-benchmark.ts holdout "$runtime" "$cli" gpt-6-luna medium inline
```

A full sample has four knowledge outcomes: place capture, authored route,
correction and held-out route. Charge all six turns to that workload, including
the cross-topic answer and ordinary thanks. Count an outcome only after checking
its source projections, committed files and reply. The checks include provenance,
identity and qualifier fidelity, ordered route details, same-topic continuity,
a concise no-change thanks, and no leaked internal citation IDs. Report failed
attempt consumption separately from a complete matched sample.

Use per-turn SDK snapshot differences within the same native thread. Cross-check
with summed native provider responses and count those responses as model calls.
Cached input is part of input, and reasoning is part of output. Latency is elapsed
wall time, including local SDK startup and host work. The sequential harness
does not measure production queue contention.

## Pricing

Standard rates verified on 2026-12-14, per million tokens. The first estimate
uses published Codex credit-equivalent rates. The secondary USD estimate uses
Standard short-context API rates. The runs used ChatGPT sign-in. Account charges,
included allowance consumption, and credit purchase prices were not measured.

| Model | Codex credit rates (uncached / cached / output) | Standard API USD rates (uncached / cached / output) |
| --- | ---: | ---: |
| GPT-6.2 Sol | 50 / 2.5 / 250 | \$2 / \$0.10 / \$10 |
| GPT-6 Luna | 2.5 / 0.25 / 12.5 | \$0.10 / \$0.01 / \$0.50 |

Multiply the three disjoint token counts by their rates and divide by one
million. Codex credits carry no separate cache-write charge. The API estimate
uses the Standard tier for requests at or below 272K input tokens and applies
only to samples with zero reported cache writes. [Codex token rates](https://learn.chatgpt.com/docs/pricing?codex-pricing-plans=individual#token-rates)
[OpenAI API pricing](https://developers.openai.com/api/docs/pricing)

## Prior Luna Low failure

The earlier exploratory Luna Low sample used the older file-context prompt.
It completed the place turn. During the route turn, two shell here-document
writes hit the temporary-file restriction and the fallback Python command hit
the macOS developer-tools stub. The host rejected the result and rolled back
the attempt. Those tool errors demonstrate environment friction, with
insufficient evidence to isolate a model capability limit. Prompt revision 4
provides inline context, exact source-ID instructions, a working UUID command
and explicit host ownership of Git. The current evaluation preserves the
sandbox and validator.

The first Luna Medium sample with the final Stage 1.4 prompt committed both
initial records on the first attempts. It preserved the garden's queue and rain
conditions and the authored route order, linked place identity and unresolved
viewpoint. Both replies linked to absolute paths under the local runtime. This
exposed host filesystem information in the in-process reply fixture. The
sample stopped after B1. Revision 5 addresses the missing reply instruction
without changing the knowledge format, source validation, tools or permissions.
The coding-oriented reply style is a possible explanation for the links. The
sample by itself cannot establish how often they would recur.

The worker now also checks the final reply on the host before preparing it or
committing knowledge. It rejects file URLs and recognizable local filesystem
paths, including absolute Markdown links and scoped knowledge/source paths.
The existing rollback restores the base and retains the original for retry.
Public HTTP(S) links and the bytes of accepted replies are preserved. The
regression fixture exercises rejection and successful retry. This is a check
for recognizable paths rather than a general sensitive-data detector.
The revised Medium run preceded this host check. Its replies passed independent
inspection, and the Low run exercised the check on the native path.

## Matched observations

| Sample | Turns / knowledge outcomes | Input | Cached | Output | Model calls | Retries | Wall time | Estimated credits | API-equivalent USD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Sol Medium, reference | 6 / 4 | 519,908 | 462,080 | 5,386 | 28 | 0 | 170.0 s | 5.3931 | \$0.2157 |
| Sol Medium, core repeat | 5 / 3 | 350,637 | 303,872 | 2,609 | 19 | 0 | 101.2 s | 3.7502 | \$0.1500 |
| Luna Medium, revision 5 | 6 / 4 | 401,636 | 346,112 | 5,817 | 27 | 0 | 170.5 s | 0.2981 | \$0.0119 |
| Luna Medium, matched core | 5 / 3 | 292,224 | 255,744 | 2,397 | 20 | 0 | 94.9 s | 0.1851 | \$0.00740 |
| Luna Low, matched core | 5 / 3 | 418,743 | 362,240 | 2,459 | 22 | 0 | 107.5 s | 0.2626 | \$0.01050 |

Six-turn cost per correct knowledge outcome was 1.3483 estimated credits
(\$0.05393 API-equivalent) for Sol Medium and 0.0745 (\$0.00298) for Luna
Medium, 94.5% lower. Luna Medium used 22.7% less total input and more output.
End-to-end elapsed time was similar. The held-out route took 75.6 s on Luna
Medium versus 60.8 s on the Sol reference. The initial rejected Medium
sample consumed another 0.1799 estimated credits (\$0.00720) across two
turns and is excluded from the successful comparison.

Luna Medium preserved source IDs, the garden's linked identity and the
weekend correction, and drew on the updated rain and weekend advice in the
other topic. Thanks required one model response, zero tools and no commit.
It added a short acknowledgment of the earlier details, where Sol replied
with a simple thanks. The route held-out review found the authored order and
transfer times, the lunch and optional workshop, the dry-weather waterfall
detour, the independent bridge recommendation and the unresolved
turn at the mill. Luna noted the ambiguous viewpoint and mill turn in the
knowledge files. Its place reply asked about adapting the walk after rain.
No revised Medium replies exposed local links or source handles.

Luna Low correctly acquired the first three outcomes and used the revised
advice after the restart. It replied naturally to thanks and did not edit
knowledge on either reply-only turn. Neither its place reply nor its route
reply asked a follow-up. The pivotal difference was cost on the same five
turns, up 41.8%, with two more model calls and 12.6 s more elapsed time.
On B1 it asked for a broad tool inventory. The roughly 41 KB result entered
its history and subsequent request inputs rose from about 13K to 22–25K.
A here-document attempt was denied by the sandbox, then the model completed
the edit with the native patch tool. This explains observed workflow friction
and spend without establishing a general quality limit for Low.

Stopped Low before the holdout. To beat Medium's full sample cost it would
have needed to complete the longer route in under 0.0355 estimated credits,
about 31% of what Medium used for that route. Low had already spent more
than Medium on the simpler authored route. Its holdout quality remains
unmeasured. No extra Sol benchmark was run.

## Selection and rollback

Select GPT-6 Luna at `medium` with inline context for the synthetic runtime.
It cleared the six quality cases and had the lowest measured cost among
configurations with a qualified result. The adapter applies one startup
configuration to native start and resume. There is no per-message routing.

One fresh Luna trajectory per effort provides directional evidence. Cache
conditions were observed through token counters, and initial cache state was
uncontrolled. Sol's baseline predates the short reply-privacy instruction.
The study measured synthetic records and replies. The prior Sol Telegram
smoke remains the live transport evidence.

To roll back, stop the synthetic worker and preserve its runtime. Start
with `HINKI_CODEX_MODEL=gpt-6.2-sol` and
`HINKI_CODEX_REASONING_EFFORT=medium` using inline context on a matching
checkpoint or a fresh synthetic runtime. The runtime binding prevents an
automatic resume under a different model, effort or prompt revision.
Recover an interrupted turn under its original configuration before changing
the checkpoint.

Verification: `pnpm check` passed TypeScript and 50 tests. Native rollout
records confirmed model and effort, per-request inputs within the
short-context tier and matching SDK deltas. The final scoped originals and
projections matched, with expected Git commit counts and uninterrupted topic
identity across the process restart.
