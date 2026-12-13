# Hinki Knowledge

This repository develops travel knowledge about Georgia for Hinki. The working code is the legacy Telegram intake and acquisition service. It uses local Ollama for autonomous dialogue, SQLite for originals, queue state and confirmed knowledge, and derived Markdown/JSON exports.

The target uses Telegram Private Topics and native threads through the official Codex SDK. SQLite retains originals and operational state, while canonical knowledge lives in files tracked by private local Git. The [implementation plan](docs/implementation-plan.md) defines the architecture, security boundaries and migration roadmap. The Hinki product repository and database are read-only for this work.

## Development

Use Node.js 24.3 or later and the pnpm version pinned in `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm check
```

The checks run TypeScript validation and offline tests. To start a migration assignment, open a fresh Codex chat in this checkout and enter `Execute Phase 0`. For later assignments, use the exact stage ID from [Section 14](docs/implementation-plan.md#14-execution-roadmap--one-coherent-assignment-per-codex-chat) after verifying its prerequisites, for example `Execute Stage 1.1`.

## Legacy operation and recovery

`pnpm bot` starts the legacy service and reads the ignored `.env`; live operation requires founder authorization. The `inbox`, `acquisition` and `knowledge` pnpm commands provide legacy inspection and recovery. Inspect queue and review state before retrying. Keep `data/`, generated `knowledge/` exports and credentials private. Before migrating a database, make a consistent SQLite backup, verify it read-only with `PRAGMA integrity_check`, and test recovery on a disposable copy. Retain the original, existing exports and approval history.

Run `git show 72d9ccb049cbff8a151a3fc4527abd16d5e1c8d6:README.md` for the legacy operating commands, recovery details and historical Ollama and Telegram evaluation findings.
