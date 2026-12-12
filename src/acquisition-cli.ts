import { fileURLToPath } from "node:url";
import { inboxPath, openInboxDatabase } from "./inbox.ts";
import { openAcquisition } from "./acquisition.ts";

process.umask(0o077);
const [command, id, value] = process.argv.slice(2);
try {
  const db = openInboxDatabase(inboxPath, !["retry", "skip", "alias"].includes(command));
  try {
    const schema = db.prepare("SELECT name FROM sqlite_master WHERE name = 'acquisition_schema'").get();
    if (!schema) throw new Error("Acquisition database has not been initialized.");
    if (command === "status") console.log(JSON.stringify({
      jobs: db.prepare("SELECT source, done, attempts, failure FROM acquisition_jobs ORDER BY rowid DESC LIMIT 100").all(),
      delivery: db.prepare("SELECT key, attempts, failure FROM acquisition_outbox WHERE message IS NULL LIMIT 100").all(),
      reviews: db.prepare("SELECT id, state, exported, exportFailure FROM acquisition_reviews ORDER BY rowid DESC LIMIT 100").all(),
    }, null, 2));
    else if (command === "show" && id) {
      console.log(JSON.stringify({
        review: db.prepare("SELECT * FROM acquisition_reviews WHERE id = ?").get(id),
        revisions: db.prepare(`
          SELECT r.id, r.version, r.base, json(r.body) AS body, c.currentVersion,
            EXISTS(SELECT 1 FROM acquisition_revisions pending
              JOIN acquisition_reviews review ON review.id = pending.review
              WHERE pending.id = r.id AND pending.base = r.version AND review.state IN ('pending','clarifying')) AS pendingCorrection
          FROM acquisition_revisions r JOIN acquisition_claims c ON c.id = r.id WHERE r.review = ?
        `).all(id).map((row) => ({ ...row, body: JSON.parse(String(row.body)) })),
      }, null, 2));
    } else if (command === "retry" && id) {
      db.exec("BEGIN IMMEDIATE");
      const jobs = db.prepare("UPDATE acquisition_jobs SET attempts = 0, next = 0 WHERE source = ? AND done = 0 AND failure IS NOT NULL").run(id);
      const deliveries = db.prepare("UPDATE acquisition_outbox SET attempts = 0, next = 0 WHERE key = ? AND message IS NULL AND failure IS NOT NULL").run(id);
      db.exec("COMMIT");
      console.log(JSON.stringify({ jobs: Number(jobs.changes), deliveries: Number(deliveries.changes) }));
    } else if (command === "skip" && id) {
      const result = db.prepare("UPDATE acquisition_jobs SET done = 1, failure = 'operator_skipped' WHERE source = ? AND done = 0 AND attempts = 4").run(id);
      console.log(JSON.stringify({ skipped: Number(result.changes) }));
    } else if (command === "alias" && id && value?.trim() && value.length <= 120 && !/[\p{Cc}]/u.test(value)) {
      db.exec("BEGIN IMMEDIATE");
      const entity = db.prepare("SELECT aliases FROM acquisition_entities WHERE id = ?").get(id);
      if (!entity) throw new Error("Entity ID not found.");
      const aliases = [...new Set([...JSON.parse(String(entity.aliases)) as string[], value.trim()])];
      if (aliases.length > 12) throw new Error("An entity can have up to twelve verified aliases.");
      db.prepare("UPDATE acquisition_entities SET aliases = ? WHERE id = ?").run(JSON.stringify(aliases), id);
      db.exec("COMMIT");
      console.log(JSON.stringify({ id, aliases }));
    } else if (command === "export") {
      const directory = fileURLToPath(new URL("../knowledge/acquisition/", import.meta.url));
      const acquisition = openAcquisition(inboxPath, directory, 0, () => undefined);
      try { acquisition.exportPending(); } finally { acquisition.close(); }
      const pending = db.prepare("SELECT count(*) AS n FROM acquisition_reviews WHERE state = 'confirmed' AND exported = 0").get()?.n;
      console.log(JSON.stringify({ pending }));
      if (pending) process.exitCode = 1;
    } else throw new Error(`Usage: pnpm acquisition status | show <review-id> | retry <source-or-delivery-id> | skip <source-id> | alias <entity-id> "<verified alias>" | export`);
  } finally {
    db.close();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Acquisition command failed.");
  process.exitCode = 1;
}
