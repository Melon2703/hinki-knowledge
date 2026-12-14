import { fileURLToPath } from "node:url";
import { statSync } from "node:fs";
import { inboxPath, openInboxDatabase } from "./inbox.ts";

process.umask(0o077);
const [command, id] = process.argv.slice(2);
try {
  const archive = new URL("../data/legacy-archive-stage22/inbox.sqlite", import.meta.url);
  const archived = statSync(archive, { throwIfNoEntry: false });
  const db = openInboxDatabase(archived ? fileURLToPath(archive) : inboxPath, true);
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
    } else throw new Error("Usage: pnpm acquisition status | show <review-id>");
  } finally {
    db.close();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Acquisition command failed.");
  process.exitCode = 1;
}
