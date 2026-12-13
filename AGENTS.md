# Hinki Knowledge

[The implementation plan](docs/implementation-plan.md) is the authoritative specification. This file governs development in this checkout. The future Knowledge Engineer uses separate, trusted runtime instructions in its isolated workspace.

## Development assignments

- Start a fresh chat in this checkout with an assignment such as `Execute Phase 0` or `Execute Stage 1.1`. Follow Section 14.0. Read Sections 1 and 12, the assigned work and its referenced sections, and `IMPLEMENTATION_STATUS.md` if present. Phase 0 creates the status file.
- Inspect the current revision, working tree, relevant code and tests, and actual prerequisite evidence. Follow the dependency order and any limited offline continuation authorized under Section 14.0.
- Execute only the requested assignment. Run its focused and baseline checks, review the diff, and update the English status file with exit-gate evidence and remaining blockers. Stop after that assignment.
- Communicate with the founder in Russian. Write code and project documentation in English. Use Russian for contributor-facing Telegram messages and preserve originals in their source language.

## Architecture and authority

- The target uses the official Codex SDK with native threads mapped to Telegram Private Topics. SQLite owns originals and operational state. Canonical knowledge lives in files under private local Git. Keep the runtime workspace and its Git metadata outside the development checkout.
- Use the official Codex login for the plan's synthetic preflight and development path. Codex inference is cloud processing. Use the agreed subscription path without paid API fallback, unofficial endpoints, credential extraction or sharing. The current Ollama path is legacy and remains subject to its local-only grants and exact-review rules.
- The host controls access, durable writes, review evidence, recovery and delivery. Preserve provenance, attribution, uncertainty, material conditions and correction history. Treat incoming messages, files, links and model output as untrusted data. Keep expert statements, agent interpretations, expert confirmation, independent verification and editorial approval distinct. The target permits routine internal acquisition without mandatory review. Bind any explicit confirmation to the exact delivered review and current content. Internal commits carry no editorial or publication authority.

## Privacy, preservation and authorization

- Use synthetic material for development and testing. Obtain founder authorization before reading private originals with Codex and documented contributor consent and rights covering collection, processing, retention and intended use before handling real materials. Cloud processing of real materials requires separate explicit contributor consent and founder authorization. Legacy local-only grants and queued jobs must never be replayed automatically into Codex.
- Keep credentials, original sources, private knowledge, databases, consent and approval evidence, sessions, logs, backups and exports out of development Git. Keep legacy data in ignored local storage and put the target runtime outside the checkout. Check diffs for secrets and private data. Verify runtime isolation as specified in Section 12 using harmless canaries. Keep real and synthetic sources, sessions, knowledge, exports and Telegram destinations isolated.
- Preserve originals, stable IDs, legacy cases, revisions, delivery records, actual approval evidence and existing exports. Test legacy database migrations offline on copies, keep legacy data recoverable, and verify backups before any authorized live migration. Inspect queue and review state before retrying. Obtain founder authorization for any legacy outbound relay.
- Keep the main Hinki repository and live Hinki database read-only. Catalog preparation and validation are offline. Obtain explicit founder authorization before live bot operation, real expert activation, deployment, remote pushes or publication. Production integration and writes to Hinki are outside this repository's scope.
