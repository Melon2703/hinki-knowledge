import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { knowledgeGit, knowledgeTreeId } from "./knowledge-git.ts";
import { validateKnowledge } from "./knowledge-workspace.ts";
import { getSubmission } from "./inbox.ts";
import { canonicalRoot, decodeUtf8, initializeRuntimeWorkspace, readProjectedSourceRecord, readRegularFile } from "./runtime-workspace.ts";
import type { RuntimeScope, RuntimeWorkspace } from "./runtime-workspace.ts";
import { mediaProjection, mediaStorePath, photoProjection, verifyMediaRecord } from "./topic-media.ts";
import type { MediaRecord } from "./topic-media.ts";
import { nativeEvidenceSeed, publicEvidence } from "./topic-research.ts";
import { withWriterLock } from "./topic-worker.ts";

export const topicDatabaseName = "stage13-topics.sqlite";

function checkedDatabase(path: string) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("Unsafe checkpoint database file.");
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    if (db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok"
      || db.prepare("PRAGMA foreign_key_check").all().length) throw new Error("Checkpoint SQLite integrity check failed.");
    if (db.prepare("SELECT 1 FROM topic_execution WHERE status IN ('running','prepared')").get()) {
      throw new Error("Recover the interrupted turn before checkpointing.");
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function verifyCheckpointState(workspace: RuntimeWorkspace, db: DatabaseSync) {
  const git = knowledgeGit(workspace);
  const head = git.head();
  const details = git.commitDetails(head);
  const writer = db.prepare("SELECT revision FROM topic_writer WHERE singleton = 1").get();
  if ((writer ? writer.revision !== head : details.parents.length !== 0 || details.message !== "Initialize knowledge workspace\n")
    || knowledgeTreeId(validateKnowledge(workspace).files) !== details.tree) {
    throw new Error("SQLite and knowledge Git checkpoints differ.");
  }
  git.checkHistory();
  const linkEntities = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'topic_link_entities'").get()
    ? db.prepare("SELECT entities FROM topic_link_entities WHERE sourceId = ?") : undefined;
  const publicSources = new Map<string, ReturnType<typeof publicEvidence>["snapshot"]>();
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'topic_public_sources'").get()) {
    for (const record of db.prepare("SELECT id, snapshot FROM topic_public_sources").iterate()) {
      const { id, snapshot } = publicEvidence(String(record.snapshot));
      if (id !== record.id) throw new Error("Checkpoint public source identity differs.");
      publicSources.set(id, snapshot);
    }
    for (const record of db.prepare("SELECT url, publisher, outcome, evidenceId FROM topic_research").iterate()) {
      if (record.outcome !== "available" && record.evidenceId === null) continue;
      const snapshot = publicSources.get(String(record.evidenceId));
      if (record.outcome !== "available" || snapshot?.url !== record.url || snapshot?.publisher !== record.publisher) {
        throw new Error("Checkpoint public source differs from its request.");
      }
    }
  }
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'topic_hosted_sources'").get()) {
    const linked = new Set<string>();
    const consentAtTurn = db.prepare(`
      SELECT 1 FROM topic_turns t JOIN topics p ON p.id = t.topicId
      JOIN topic_invites i ON i.id = p.grantId AND i.botId = p.botId
        AND i.authorId = p.authorId AND i.chatId = p.chatId
      JOIN topic_activation a ON a.inviteId = i.id
      JOIN topic_consents c ON c.inviteId = i.id
      JOIN topic_consent_prompts q ON q.inviteId = c.inviteId AND q.command = c.command
        AND q.terms = c.terms AND q.messageId = c.promptMessageId
      WHERE t.id = ? AND c.command = ? AND max(c.acceptedAt, a.approvedAt) <= ?
    `);
    const buttonConsentAtTurn = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'topic_enrollment_cards'").get()
      ? db.prepare(`SELECT 1 FROM topic_turns t JOIN topics p ON p.id = t.topicId
        JOIN topic_invites i ON i.id = p.grantId AND i.botId = p.botId AND i.authorId = p.authorId AND i.chatId = p.chatId
        JOIN topic_activation a ON a.inviteId = i.id
        JOIN topic_enrollment_cards c ON c.inviteId = i.id
        WHERE t.id = ? AND c.screen = ? AND c.decision = 'accept' AND c.terms IS NOT NULL
          AND max(c.decidedAt, a.approvedAt) <= ?`) : undefined;
    for (const row of db.prepare("SELECT turnId, attempt, evidenceId FROM topic_hosted_sources").iterate()) {
      const id = String(row.evidenceId);
      const snapshot = publicSources.get(id);
      const native = snapshot?.native;
      if (!snapshot || native?.seed !== nativeEvidenceSeed(String(row.turnId), Number(row.attempt))
        || (workspace.scope === "synthetic" ? native.consent !== undefined
          : !native.consent || !(consentAtTurn.get(row.turnId, native.consent, Date.parse(snapshot.retrievedAt))
            || buttonConsentAtTurn?.get(row.turnId, native.consent, Date.parse(snapshot.retrievedAt))))) {
        throw new Error("Checkpoint hosted evidence differs from its turn.");
      }
      linked.add(id);
    }
    for (const [id, snapshot] of publicSources) {
      if (snapshot.native && !linked.has(id)) throw new Error("Checkpoint hosted evidence is unbound.");
    }
  }
  for (const file of readdirSync(workspace.sources)) {
    const projection = JSON.parse(decodeUtf8(readRegularFile(join(workspace.sources, file), 1_048_576)));
    const { id } = projection;
    if (typeof id !== "string" || createHash("sha256").update(id).digest("hex") + ".json" !== file) {
      throw new Error("Checkpoint projected source identity is invalid.");
    }
    const source = readProjectedSourceRecord(workspace, id);
    const external = publicSources.get(id);
    if (external) {
      const { text, ...attribution } = external;
      if (text !== source.text || JSON.stringify(attribution) !== JSON.stringify(source.external) || source.links) {
        throw new Error("Checkpoint projected public evidence differs from SQLite.");
      }
    } else if (source.external || getSubmission(db, id)?.text !== source.text
      || linkEntities?.get(id)?.entities !== JSON.stringify(source.links)) {
      throw new Error("Checkpoint projected original differs from SQLite.");
    }
  }
  const projectedMedia = new Map<string, MediaRecord>();
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'topic_media'").get()) {
    const records = db.prepare("SELECT * FROM topic_media").all() as MediaRecord[];
    for (const media of records) {
      verifyMediaRecord(workspace, media);
      if (media.status === "ready") {
        projectedMedia.set(createHash("sha256").update(media.sourceId).digest("hex") + ".json", media);
      }
    }
  }
  const mediaDirectory = join(workspace.cwd, "media");
  if (existsSync(mediaDirectory)) {
    if (!lstatSync(mediaDirectory).isDirectory()) throw new Error("Unsafe media projection directory.");
    for (const name of readdirSync(mediaDirectory)) {
      const original = projectedMedia.get(name.replace(/\.jpg$/, ".json"));
      const expected = original && (name.endsWith(".jpg") ? photoProjection(workspace, original) : mediaProjection(workspace, original));
      if (!expected || !readRegularFile(join(mediaDirectory, name), 2_000_000).equals(expected)
        || (original && name.endsWith(".json") && photoProjection(workspace, original)
          && !existsSync(join(mediaDirectory, name.replace(/\.json$/, ".jpg"))))) {
        throw new Error("Checkpoint media projection differs from its durable rendition.");
      }
    }
  }
  return head;
}

function copyDirectory(source: string, target: string) {
  function validate(path: string) {
    const stat = lstatSync(path);
    if (stat.isDirectory()) for (const name of readdirSync(path)) validate(join(path, name));
    else if (!stat.isFile() || stat.nlink !== 1) throw new Error("Unexpected checkpoint file type.");
  }
  validate(source);
  cpSync(source, target, { recursive: true, errorOnExist: true, force: false });
}

export async function backupTopics(workspace: RuntimeWorkspace, destination: string) {
  const target = canonicalRoot(destination, true);
  await withWriterLock(workspace, async () => {
    const db = checkedDatabase(join(workspace.host, topicDatabaseName));
    try {
      const revision = verifyCheckpointState(workspace, db);
      mkdirSync(target, { mode: 0o700 });
      await backup(db, join(target, topicDatabaseName));
      chmodSync(join(target, topicDatabaseName), 0o600);
      checkedDatabase(join(target, topicDatabaseName)).close();
      copyDirectory(workspace.git, join(target, "knowledge.git"));
      copyDirectory(workspace.sources, join(target, "sources"));
      if (existsSync(mediaStorePath(workspace))) copyDirectory(mediaStorePath(workspace), join(target, "media-store"));
      if (existsSync(join(workspace.cwd, "media"))) copyDirectory(join(workspace.cwd, "media"), join(target, "media"));
      writeFileSync(join(target, "checkpoint.json"), JSON.stringify({ scope: workspace.scope, revision }) + "\n",
        { mode: 0o400, flag: "wx" });
    } finally { db.close(); }
  });
}

export async function restoreTopics(destination: string, scope: RuntimeScope, checkpoint: string) {
  if (!isAbsolute(checkpoint)) throw new Error("Checkpoint path must be absolute.");
  if (!lstatSync(checkpoint).isDirectory() || (lstatSync(checkpoint).mode & 0o077)) throw new Error("Checkpoint must be a private directory.");
  const meta = JSON.parse(readRegularFile(join(checkpoint, "checkpoint.json"), 1024).toString());
  if (meta.scope !== scope || !/^[a-f0-9]{40}$/.test(meta.revision)) throw new Error("Checkpoint scope or revision is invalid.");
  const db = checkedDatabase(join(checkpoint, topicDatabaseName));
  try {
    const workspace = initializeRuntimeWorkspace(destination, scope);
    writeFileSync(join(workspace.host, "restored-offline"), "Reconcile live authorization and delivery before service release.\n",
      { mode: 0o400, flag: "wx" });
    const path = join(workspace.host, topicDatabaseName);
    await backup(db, path);
    chmodSync(path, 0o600);
    rmSync(workspace.git, { recursive: true });
    copyDirectory(join(checkpoint, "knowledge.git"), workspace.git);
    copyDirectory(join(checkpoint, "sources"), workspace.sources);
    if (existsSync(join(checkpoint, "media-store"))) copyDirectory(join(checkpoint, "media-store"), mediaStorePath(workspace));
    if (existsSync(join(checkpoint, "media"))) copyDirectory(join(checkpoint, "media"), join(workspace.cwd, "media"));
    const git = knowledgeGit(workspace);
    if (git.head() !== meta.revision) throw new Error("Checkpoint Git revision differs from its manifest.");
    git.restore(meta.revision);
    checkedDatabase(path).close();
    const restored = new DatabaseSync(path);
    try {
      verifyCheckpointState(workspace, restored);
      if (restored.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'topic_enrollment_cards'").get()) {
        restored.exec("UPDATE topic_enrollment_cards SET usable = 0");
      }
      restored.exec(`
        BEGIN IMMEDIATE;
        UPDATE topics SET currentSession = NULL;
        UPDATE topic_outbox SET state = 'failed', uncertain = 1 WHERE state IN ('pending','sending');
        COMMIT;
      `);
    } finally { restored.close(); }
    checkedDatabase(path).close();
    return workspace;
  } finally { db.close(); }
}
