# Hinki Knowledge

A local Telegram intake and structured acquisition service for travel experience in Georgia. The Stage 3 controller uses Ollama in the background. SQLite retains original text, input work, outbound messages, draft revisions, checked evidence, review actions and canonical claims. Expert confirmation records the contributor's position. Editorial readiness, factual verification, source rights and Hinki catalog publication are separate decisions.

## Start and stop

Install Node 24.3 or later and the pnpm version in `package.json`. Run `pnpm install --frozen-lockfile` and `pnpm check`. The checks are offline and use a fake provider for dialogue tests. The Telegram bot token belongs in a private, ignored `.env` file. Set restrictive permissions with `chmod 600 .env`.

Start Ollama in a local Terminal session with Metal access. Use the existing local model store if appropriate or the ignored per-project store used during evaluation.

```sh
umask 077
mkdir -p data/ollama-models
OLLAMA_HOST=127.0.0.1:11434 OLLAMA_NO_CLOUD=1 OLLAMA_NUM_PARALLEL=1 \
  OLLAMA_MAX_LOADED_MODELS=1 OLLAMA_MODELS="$PWD/data/ollama-models" ollama serve
```

Verify the server log reports a loopback listener and cloud disabled. Set `HINKI_OLLAMA_PORT` if using another local port. Query `curl -fsS http://127.0.0.1:11434/api/tags` for the exact model tag and full digest. Keep the pin fixed when comparing models.

For a **synthetic test**, set `HINKI_AUTONOMOUS=1`, `HINKI_TEST_IDS=<your numeric Telegram user ID>`, `HINKI_TEST_FROM=<ISO timestamp at the start of authorized testing>`, `HINKI_MODEL=<local tag>` and `HINKI_MODEL_DIGEST=<full digest>` in `.env`. Run `pnpm bot`. Send non-sensitive invented material in the private chat. If the bot asks a question, answer normally. The summary asks Telegram to open a linked reply field. If it does not open, choose **Reply** in that summary’s message menu and reply “Всё верно” or write a correction. An explicit unthreaded “Поправка: …” can supply a correction to the only active delivered review. Unthreaded “Всё верно”, an unrelated “да”, reactions and old reviews cannot confirm anything.

Press Ctrl+C to stop the bot and Ollama. Restart with the same configuration to resume queued work. The bot will use a local SQLite lock to reject a second poller sharing this workspace. During Mac sleep or downtime, Telegram can retain unconsumed updates for up to 24 hours. The service is active only while the processes and network are available. See the [Telegram Bot API](https://core.telegram.org/bots/api) and [Ollama local FAQ](https://docs.ollama.com/faq).

Set `HINKI_AUTONOMOUS=0` for intake-only operation. The allowlist is enforced by default. `HINKI_OPEN_INTAKE=1` with an empty allowlist enables bounded legacy public test intake only. It has no model access. To revoke access, stop the bot, remove the ID or local expert consent entry and restart. Do not enable open intake with confidential materials.

Leave expert mode disabled until the founder authorizes a consented pilot. `HINKI_EXPERTS=1` reads `data/contributors.json` (mode 600), an array of records with numeric `authorId`, ISO `consentAt`, `rights` and `consentReference`. Each record must refer to actual consent for Telegram collection, local AI processing, intended reuse and rights. Use a private local consent reference, never a credential. Test and expert grants cannot share an ID simultaneously. A changed grant starts a new context. No real contributor ID or consent is preconfigured.

## What happens on a turn

- Private authorized text is committed with its queue entry and an independent receipt. Work runs in arrival order per contributor. Generation is serial, bounded and scoped to recent permitted originals, relevant aliases, known claims and the linked review. Links are kept as references without opening them.
- Ollama receives numbered source fragments and returns a constrained proposal. Code resolves only known references and reconstructs verbatim excerpts from the original text. It validates excerpt integrity and material actions before writing. Exact excerpts establish provenance. Contributor review and semantic evaluation establish whether the meaning was preserved.
- Questions and review messages have separate roles. Draft claims remain provisional until the exact delivered revision is explicitly confirmed by the same contributor. Confirmation and canonical promotion commit in one transaction. Later corrections keep earlier evidence and history. A pending explicit correction is visible in local inspection.
- Outbound messages have durable keys and store Telegram message IDs after delivery. A lost HTTP response may make Telegram deliver a duplicate on retry. Only a tracked current review can commit, and a replay cannot create another semantic commit.
- The first work failure sends a neutral delay notice. After four failed attempts, later processing for that contributor pauses until recovery. Rate-limited and transient outbound errors back off. Permanent outbound failures stay visible.
- JSON and Markdown are derived after database commit. A file error leaves the confirmed record recoverable and does not become a success claim about export.

## Local inspection and recovery

```sh
pnpm inbox list
pnpm inbox show <submission-id>
pnpm acquisition status
pnpm acquisition show <review-id>
pnpm acquisition retry <source-or-outbound-id>
pnpm acquisition skip <exhausted-source-id>
pnpm acquisition export
pnpm acquisition alias <entity-id> "<verified alias>"
pnpm knowledge list
pnpm knowledge show <legacy-case-id>
```

Use `retry` while the bot is stopped when practical. A skipped job retains the original and the operator status. Generated files are in `knowledge/acquisition/`. Markdown summarizes the reviewed statements, and JSON carries the claim IDs, revisions, checked excerpts, provenance and exact review. SQLite at `data/inbox.sqlite` is authoritative. `pnpm knowledge` without a command lists the original manual operations for legacy recovery. The old `save` command applies only to legacy cases and records the founder decision for those cases.

Before the first acquisition migration, the bot makes a private SQLite backup in `data/backups/` and checks that it opens and passes `integrity_check`. Apply further backup or retention operations with the bot stopped. Use SQLite's backup command, not a filesystem copy of a live database. Verify the backup by opening it read-only and running `PRAGMA integrity_check`. To restore, verify a disposable copy first, stop the bot, retain the current DB as a private rollback copy, and restore from the verified copy. Regenerate derived files as needed and retain historical exports separately. Before a real pilot, agree on retention and deletion with the contributor and apply that agreement to the database, exports, Telegram messages and backups. Removing an allowlist entry stops processing but does not erase history.

## Evaluation

```sh
pnpm check
pnpm eval <model-tag> <full-digest> all
pnpm eval <model-tag> <full-digest> holdout
HINKI_EVAL_FOCUS=1 pnpm eval <model-tag> <full-digest> martvili,ambiguous,revision 2
node eval/cycle.ts <model-tag> <full-digest>
```

The 22 synthetic fixtures include six held-out scenarios. The harness logs per-case failures, token counts, timing, grounded units, qualifiers and outcomes. A unit is matched at most once per expected regex and output claim. Qualifiers are counted separately. The regex metrics are screening proxies requiring semantic review, particularly for paraphrases, attribution, route order and missing context. They do not represent real-world accuracy. Model-only link cases exercise the model, whereas the app routes pure links without inference. Runs use one model at a time. Logs belong under ignored `data/eval/`.

`tests/projection.test.ts` exercises a synthetic place and an authored route against the product's [content contract](https://github.com/Melon2703/hinki/blob/591c7dbe068c54877df500274d3ef66395adb62a/docs/technical/content-data.md) and [catalog migration](https://github.com/Melon2703/hinki/blob/591c7dbe068c54877df500274d3ef66395adb62a/supabase/migrations/20261204000000_create_catalog.sql). The preview carries local identity, authored order and auxiliary stops. It reports missing catalog identity, approvals, source rights and reviewed text. Conditional claims remain in the local contract. The preview has no importer behavior.

## Stage 3 verification status

The baseline at `2b462d1` passed 9 tests on Node 24.3.0 and pnpm 11.20.0. A checked SQLite backup preserved the five original submissions. A separate backup of the historical validation database retained its five submissions, two cases, five source associations and confirmed version 2. Running the additive migration twice on that copy preserved all three legacy tables row for row and created no acquisition jobs.

Ollama 0.18.1 ran locally on the 16 GiB Mac. Free space was 51 GiB before model downloads. The sandboxed runner could not initialize Metal. A temporary loopback-only native runner with cloud features disabled loaded 4B on the GPU at the 4,096-token context. Ollama reported 3.3 GiB for 4B and 1.8 GiB for 1.7B, with all layers of both models on Metal. The 4B process showed roughly 3.5 GB in `ollama ps`. Free memory readings ranged from 19% to 43% during spot checks. The runner reported zero free swap and the command sandbox denied independent swap inspection. The registry returned HTTP 412 for the tested Qwen 3.5 4B tags with the installed CLI, so the comparison used two Qwen 3 weights.

| Model and pin | Schema and exact excerpts | Unit precision proxy | Unit recall proxy | Qualifier proxy | Dialogue action | Entity | Route | Correction | Warm median / p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `qwen3:4b` Q4_K_M, `359d7dd4bcda` | 22/22 | 20/26 | 20/20 | 34/34 | 19/22 | 2/3 | 0/1 | 0/1 | 11.0 / 21.4 s |
| `qwen3:1.7b` Q4_K_M, `8f68893c685c` | 22/22 | 12/16 | 12/20 | 17/34 | 15/22 | 2/3 | 0/1 | 0/1 | 2.9 / 5.4 s |

The full prompt v3 comparison used 4,096 context tokens, 1,400 generation tokens, temperature 0, seed 42, and thinking disabled in the request. Full digests and per-case outputs are in `data/eval/qwen3-4b-v3.jsonl` and `data/eval/qwen3-1.7b-v3.jsonl`. The first 4B baseline request had a warm runner from earlier checks. A separate cold request took 5.91 s with 3.24 s reported for loading; the first 1.7B benchmark request took 2.89 s with 1.46 s for loading. Aggregate generation was 24.3 and 60.6 tokens/s respectively. A few 4B timings include queue contention from the interactive smoke test. The initial literal-quote prompt produced corrupt excerpts; numbered fragments removed that copying failure.

4B is the provisional synthetic-test configuration. Neither model cleared the quality gate. Manual reading found errors the regex proxies missed, including 4B reversing the time-of-day rationale in Martvili, copying an unsupported rationale from a prompt example, and retaining a categorical boat cancellation despite a correction. Both lost authored route detail and sometimes made a normal chat or a bare link into material. The application handles bare links deterministically, checks scoped references and requires delivered review confirmation before committing. Semantic equivalence is deduplicated only when known identity and normalized structure agree exactly. Possible conflicts and ambiguous identities need contributor or editorial resolution. The pilot remains gated on better semantic results and consent.

The two targeted 4B repeats covered Martvili, ambiguous identity and correction, using focused correction context. The result was 6/6 schema-and-excerpt valid, 6/8 matched output units, 8/14 qualifier checks, 0/2 ambiguous-identity abstentions and 0/2 correction bindings. Raw output is in `data/eval/qwen3-4b-v3-repeat.jsonl`.

Software verification passed all 18 offline tests. The Ollama-backed synthetic cycle produced a Svaneti observation preserving “in May” and “sometimes,” processed a scripted explicit confirmation after reopening SQLite, and wrote Markdown/JSON with the exact excerpt. A separate Mtskheta cycle verified transport and persistence but revealed degraded wording. Both cycles used synthetic transport and confirmation. SQLite backup/restore checks preserved a pending Telegram review and the confirmed synthetic record in disposable copies.

The authorized live Telegram trial delivered a Vardzia review. The first wording corrupted the place name, and the model failed to apply a short August correction. The bot preserved both originals, closed the unsuitable review and successfully generated a new review from the contributor's full restatement. Unlinked confirmation messages stayed in the inbox without committing the claim. The transport now requests a linked reply field for new summaries, and automated tests verify the Telegram request and message reference. A live client check of that new UI path is pending.

## Qwen3.5 9B local upgrade

The exact target is the official [qwen3.5:9b-q4_K_M](https://ollama.com/library/qwen3.5:9b-q4_K_M). Ollama 0.18.1 reproduced HTTP 412 on this tag with a message requiring a newer version. The workspace uses the verified [Ollama 0.40.22 release](https://github.com/ollama/ollama/releases/tag/v0.40.22) side by side with the existing installation. The Darwin archive SHA-256 is `52d17a0e4611b998c30aab437361a93503e0a9d0c9dc89e8f7eec21794aaa042`. The extracted binary is in ignored `data/ollama-v0.40.22/`.

Start the server from a local Terminal with Metal access:

```sh
OLLAMA_HOST=127.0.0.1:11436 OLLAMA_NO_CLOUD=1 OLLAMA_NOPRUNE=1 \
  OLLAMA_MODELS="$PWD/data/ollama-models" OLLAMA_NUM_PARALLEL=1 \
  OLLAMA_MAX_LOADED_MODELS=1 data/ollama-v0.40.22/ollama serve
```

In a second Terminal:

```sh
export OLLAMA_HOST=127.0.0.1:11436 HINKI_OLLAMA_PORT=11436
tag=qwen3.5:9b-q4_K_M
data/ollama-v0.40.22/ollama pull "$tag"
digest=$(curl -fsS http://127.0.0.1:11436/api/tags | jq -er --arg tag "$tag" '.models[] | select(.name == $tag) | .digest')
HINKI_OLLAMA_THINK=0 HINKI_OLLAMA_NUM_PREDICT=1400 pnpm eval "$tag" "$digest" all
```

The baseline keeps prompt v3, the same schema, 4,096 context tokens, seed 42 and temperature zero. `HINKI_OLLAMA_THINK=1` enables a local thinking run. `HINKI_OLLAMA_NUM_PREDICT` defaults to 1,400 and can be set up to 4,096. The evaluation logs the actual request options and termination reason. Thinking content is excluded from application and evaluation logs. The contributor allowlist and synthetic-only settings remain required for Telegram verification.
