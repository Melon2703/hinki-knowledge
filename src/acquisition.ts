import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { DatabaseSync } from "node:sqlite";
import { getSubmission, openInboxDatabase, saveSubmission } from "./inbox.ts";
import type { Submission } from "./inbox.ts";
import { proposalSchema } from "./proposal.ts";
import type { Claim, Context, Provider } from "./proposal.ts";
import { TelegramError } from "./telegram.ts";
import type { ReplyOptions } from "./telegram.ts";

export type Grant = { classification: "authorized-test" } | {
  classification: "expert"; consentAt: string; rights: string; consentReference: string;
};
type Access = (author: number) => Grant | undefined;
type Job = { source: string; scope: string; replyTo: number | null; grant: string; attempts: number };
type Delivery = { key: string; scope: string; source: string; text: string; attempts: number };
type Entity = { id: string; name: string; kind: Claim["subject"]["kind"]; region: string | null; aliases: string[] };
type RecordBody = Omit<Claim, "subject" | "evidence" | "corrects" | "stops"> & {
  schemaVersion: 1;
  entity: Entity;
  stops: (Claim["stops"][number] & { entityId: string | null })[];
  evidence: { submissionId: string; excerpt: string }[];
};
type Revision = { id: string; version: number; body: string; base: number | null };
type Review = { id: string; state: string; text: string; confirmation: string | null; confirmedAt: string | null };
type Sender = (chat: number, text: string, signal: AbortSignal, options?: ReplyOptions) => Promise<number | undefined>;

const confirmed = /^(?:подтверждаю|подтверждаю,? всё верно|да,? вс[её] верно|вс[её] верно|да,? правильно|верно)[.!]?$/iu;
const ambiguous = /^(?:да|нет|ок|ага|согласна)[.!]?$/iu;
const correctionText = /^(?:поправка|уточнение|исправление)\s*[:—-]/iu;
const declined = /^(?:не подтверждаю|отклоняю|отмена)[.!]?$/iu;
const normalized = (value: string) => value.normalize("NFKC").toLowerCase().trim().replace(/\s+/gu, " ");
const scopeOf = (s: Submission, grant: Grant) => {
  const identity = `${s.botId}:${s.chatId}:${s.authorId}`;
  if (grant.classification === "authorized-test") return identity;
  const consent = createHash("sha256").update(JSON.stringify(grant)).digest("hex");
  return `${identity}:${consent}`;
};
const parse = <T>(value: string) => JSON.parse(value) as T;
const replies = {
  greeting: "Привет! Расскажите о поездке по Грузии или спросите, чем я могу помочь.",
  purpose: "Я записываю ваш опыт поездок по Грузии. Могу уточнить условия и показать вам смысл записи для проверки.",
  thanks: "Спасибо!",
  other: "Если хотите поделиться опытом поездки по Грузии, я на связи.",
};
const restatementQuestion = "Можете написать рекомендацию целиком с учётом поправки?";
const reviewInstruction = "Если всё верно, ответьте на это сообщение «Всё верно». Если нужны правки, напишите их ответом на это сообщение.";
class InvalidProposal extends Error {}

const stopKind = { place: "место", activity: "занятие", transfer: "переезд" };

function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function migrate(db: DatabaseSync) {
  transaction(db, () => {
    db.exec("CREATE TABLE IF NOT EXISTS acquisition_schema (version INTEGER PRIMARY KEY) STRICT");
    const version = db.prepare("SELECT version FROM acquisition_schema").get()?.version;
    if (version === 1) return;
    if (version !== undefined) throw new Error("Unsupported acquisition database.");
    db.exec(`
      CREATE TABLE acquisition_jobs (
        source TEXT PRIMARY KEY REFERENCES submissions(id), scope TEXT NOT NULL,
        replyTo INTEGER, grant TEXT NOT NULL, question TEXT, done INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0, next INTEGER NOT NULL DEFAULT 0, failure TEXT
      ) STRICT;
      CREATE INDEX acquisition_jobs_scope ON acquisition_jobs(scope, done);
      CREATE TABLE acquisition_outbox (
        key TEXT PRIMARY KEY, scope TEXT NOT NULL, source TEXT NOT NULL REFERENCES submissions(id),
        text TEXT NOT NULL, message INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
        next INTEGER NOT NULL DEFAULT 0, failure TEXT
      ) STRICT;
      CREATE TABLE acquisition_reviews (
        id TEXT PRIMARY KEY REFERENCES acquisition_outbox(key), scope TEXT NOT NULL, text TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending', confirmation TEXT REFERENCES submissions(id),
        confirmedAt TEXT, exported INTEGER NOT NULL DEFAULT 0, exportFailure TEXT
      ) STRICT;
      CREATE INDEX acquisition_reviews_scope ON acquisition_reviews(scope, state);
      CREATE TABLE acquisition_entities (
        id TEXT PRIMARY KEY, scope TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL,
        normalized TEXT NOT NULL, region TEXT, aliases TEXT NOT NULL DEFAULT '[]'
      ) STRICT;
      CREATE INDEX acquisition_entities_scope ON acquisition_entities(scope, kind, normalized);
      CREATE TABLE acquisition_claims (
        id TEXT PRIMARY KEY, scope TEXT NOT NULL, subject TEXT NOT NULL REFERENCES acquisition_entities(id),
        currentVersion INTEGER
      ) STRICT;
      CREATE TABLE acquisition_revisions (
        id TEXT NOT NULL REFERENCES acquisition_claims(id), version INTEGER NOT NULL,
        review TEXT NOT NULL REFERENCES acquisition_reviews(id), base INTEGER, body TEXT NOT NULL,
        PRIMARY KEY (id, version)
      ) STRICT;
      CREATE INDEX acquisition_revisions_review ON acquisition_revisions(review);
      CREATE TABLE acquisition_evidence (
        claim TEXT NOT NULL, version INTEGER NOT NULL,
        submission TEXT NOT NULL REFERENCES submissions(id), excerpt TEXT NOT NULL,
        PRIMARY KEY (claim, version, submission, excerpt),
        FOREIGN KEY (claim, version) REFERENCES acquisition_revisions(id, version)
      ) STRICT;
      INSERT INTO acquisition_schema VALUES (1);
    `);
  });
}

function render(body: RecordBody) {
  const { entity, content, conditions, rationale, stops } = body;
  return [
    `${entity.name}${entity.region ? ` (${entity.region})` : ""} — ${content}`,
    conditions && `Условия: ${conditions}`, rationale && `Причина: ${rationale}`,
    stops.length > 0 && stops.map((stop, index) =>
      `${index + 1}. ${stop.name} (${stopKind[stop.kind]}${stop.optional === true ? ", по желанию" : stop.optional === false ? ", обязательная остановка" : ""})`).join("\n"),
  ].filter(Boolean).join("\n");
}

export function openAcquisition(path: string, directory: string, botId: number, access: Access) {
  const db = openInboxDatabase(path);
  try {
    db.exec("PRAGMA foreign_keys = ON");
    migrate(db);
  } catch (error) {
    db.close();
    throw error;
  }

  function outbox(job: Job, suffix: string, text: string) {
    const key = `${job.source}:${suffix}`;
    db.prepare("INSERT OR IGNORE INTO acquisition_outbox(key, scope, source, text) VALUES (?, ?, ?, ?)")
      .run(key, job.scope, job.source, text);
    return key;
  }

  function accept(item: Submission, replyTo?: number) {
    const grant = item.botId === botId && item.authorId === item.chatId && access(item.authorId);
    if (!grant) return;
    return transaction(db, () => {
      if (getSubmission(db, item.id)) return;
      const scope = scopeOf(item, grant);
      const overloaded = db.prepare(`
        SELECT
          (SELECT count(*) FROM acquisition_jobs WHERE done = 0) >= 200 OR
          (SELECT count(*) FROM acquisition_jobs WHERE scope = ? AND
            (done = 0 OR source IN (SELECT id FROM submissions WHERE receivedAt > ?))) >= 12 AS full
      `).get(scope, new Date(Date.parse(item.receivedAt) - 60_000).toISOString())?.full;
      if (overloaded) return { chatId: item.chatId, text: "Сейчас очередь заполнена. Повторите сообщение позже." };
      saveSubmission(db, item);
      db.prepare("INSERT INTO acquisition_jobs(source, scope, replyTo, grant) VALUES (?, ?, ?, ?)")
        .run(item.id, scope, replyTo ?? null, JSON.stringify(grant));
      outbox({ source: item.id, scope, replyTo: null, grant: "", attempts: 0 }, "receipt",
        "Сообщение получено.");
    });
  }

  function authorized(job: { source: string; scope: string; grant?: string }) {
    const source = getSubmission(db, job.source);
    if (!source || source.botId !== botId || source.authorId !== source.chatId) return;
    const grant = access(source.authorId);
    if (!grant || scopeOf(source, grant) !== job.scope) return;
    const snapshot = job.grant ?? db.prepare("SELECT grant FROM acquisition_jobs WHERE source = ?").get(job.source)?.grant;
    if (JSON.stringify(grant) !== snapshot) return;
    return source;
  }

  function revisions(review: string) {
    return db.prepare("SELECT id, version, body, base FROM acquisition_revisions WHERE review = ? ORDER BY rowid")
      .all(review) as Revision[];
  }

  function linkedReview(job: Job, plainCorrection = false) {
    if (!job.replyTo && !plainCorrection) return;
    const query = `
      SELECT r.id, r.state, r.text, r.confirmation, r.confirmedAt
      FROM acquisition_reviews r JOIN acquisition_outbox o ON o.key = r.id
      WHERE r.scope = ? AND o.message IS NOT NULL
    `;
    if (job.replyTo) return db.prepare(query + " AND o.message = ?").get(job.scope, job.replyTo) as Review | undefined;
    const active = db.prepare(query + " AND r.state = 'pending' LIMIT 2").all(job.scope) as Review[];
    return active.length === 1 ? active[0] : undefined;
  }

  function finish(job: Job, question?: string) {
    db.prepare("UPDATE acquisition_jobs SET done = 1, question = ?, failure = NULL WHERE source = ?")
      .run(question ?? null, job.source);
  }

  function invalidate(job: Job) {
    db.prepare("UPDATE acquisition_reviews SET state = 'stale' WHERE scope = ? AND state = 'pending'")
      .run(job.scope);
  }

  function confirm(job: Job, linked: Review) {
    const items = revisions(linked.id);
    for (const item of items) {
      const change = db.prepare("UPDATE acquisition_claims SET currentVersion = ? WHERE id = ? AND scope = ? AND currentVersion IS ?")
        .run(item.version, item.id, job.scope, item.base);
      if (change.changes !== 1) throw new Error("Review revision is stale.");
    }
    const at = new Date().toISOString();
    db.prepare("UPDATE acquisition_reviews SET state = 'confirmed', confirmation = ?, confirmedAt = ? WHERE id = ?")
      .run(job.source, at, linked.id);
    outbox(job, "answer", "Спасибо, ваша рекомендация записана.");
  }

  function contextFor(job: Job, source: Submission, linked?: Review) {
    const related = linked ? revisions(linked.id) : [];
    const recent = db.prepare(`
      SELECT source, question FROM acquisition_jobs
      WHERE scope = ? AND done = 1 AND grant = ? ORDER BY rowid DESC LIMIT 5
    `).all(job.scope, job.grant);
    const restatement = recent[0]?.question === restatementQuestion;
    const reviewSources = related.flatMap((row) => parse<RecordBody>(row.body).evidence.map((e) => e.submissionId));
    const sources: Submission[] = [];
    let remaining = Math.max(0, 4400 - source.text.length);
    const contextIds = restatement ? [] : [...reviewSources, ...recent.map((row) => String(row.source))];
    for (const id of new Set(contextIds)) {
      const original = getSubmission(db, id);
      const grant = db.prepare("SELECT grant FROM acquisition_jobs WHERE source = ?").get(id)?.grant;
      if (!original || grant !== job.grant || scopeOf(original, parse<Grant>(job.grant)) !== job.scope
        || original.text.length > remaining || sources.length >= 5) continue;
      sources.push(original);
      remaining -= original.text.length;
    }
    sources.sort((left, right) => left.messageId - right.messageId).push(source);
    const candidates = db.prepare(`
      SELECT id, name, kind, region, aliases FROM acquisition_entities
      WHERE scope = ? ORDER BY rowid DESC LIMIT 100
    `).all(job.scope)
      .map((row) => ({ ...row, aliases: parse<string[]>(String(row.aliases)) }) as Entity)
      .filter((entity) => [entity.name, ...entity.aliases].some((name) =>
        sources.some((item) => normalized(item.text).includes(normalized(name)))))
      .slice(0, 6);
    const known = candidates.map(({ id, ...entity }, index) => ({
      ...entity, candidate: index + 1,
      claims: (db.prepare(`
        SELECT r.id, r.body FROM acquisition_claims c
        JOIN acquisition_revisions r ON r.id = c.id AND r.version = c.currentVersion
        JOIN acquisition_reviews v ON v.id = r.review
        JOIN acquisition_outbox o ON o.key = v.id
        JOIN acquisition_jobs j ON j.source = o.source
        WHERE c.scope = ? AND c.subject = ? AND j.grant = ? ORDER BY r.rowid DESC LIMIT 2
      `).all(job.scope, id, job.grant) as { id: string; body: string }[])
        .map(({ body }) => ({ wording: render(parse<RecordBody>(body)).slice(0, 220) })),
    }));
    const question = recent[0]?.question;
    const context: Context = {
      sources: sources.map((item, index) => ({ source: index + 1, text: item.text })),
      question: typeof question === "string" && !restatement ? question : undefined,
      focus: linked && correctionText.test(source.text.trim()) ? "correction" : undefined,
      linkedReview: related.map(({ body }, index) => ({ claim: index + 1, wording: render(parse<RecordBody>(body)).slice(0, 550) })),
      candidates: known,
    };
    return { context, sources, related, candidates };
  }

  function entityFor(job: Job, candidate: Claim["subject"], candidates: Entity[], batch: Map<string, Entity>) {
    const name = normalized(candidate.name);
    const matches = candidates.filter((entity) => entity.kind === candidate.kind
      && [entity.name, ...entity.aliases].some((alias) => normalized(alias) === name)
      && normalized(entity.region ?? "") === normalized(candidate.region ?? ""));
    const match = matches.length === 1 ? matches[0] : undefined;
    if (candidate.match && (!match || match.id !== candidates[candidate.match - 1]?.id)) throw new InvalidProposal("Entity match is unsupported.");
    // Regionless or competing identities remain distinct between review batches.
    if (match && (candidate.region || candidate.match)) return match;
    const key = JSON.stringify([candidate.kind, name, normalized(candidate.region ?? "")]);
    const same = batch.get(key);
    if (same) return same;
    const entity = { id: randomUUID(), name: candidate.name, kind: candidate.kind, region: candidate.region, aliases: [] };
    db.prepare("INSERT INTO acquisition_entities(id, scope, name, kind, normalized, region) VALUES (?, ?, ?, ?, ?, ?)")
      .run(entity.id, job.scope, entity.name, entity.kind, name, entity.region);
    batch.set(key, entity);
    return entity;
  }

  function persist(job: Job, input: ReturnType<typeof contextFor>, raw: unknown, linked?: Review) {
    const proposal = proposalSchema.parse(raw);
    const correction = input.context.focus === "correction" && linked && ["pending", "confirmed"].includes(linked.state);
    if (correction && proposal.action === "reply") throw new InvalidProposal("An explicit correction requires a revised summary or a question.");
    if (correction && proposal.claims.length === 1 && input.related.length === 1 && proposal.claims[0].corrects === null) {
      const before = parse<RecordBody>(input.related[0].body);
      const after = proposal.claims[0];
      if (before.kind === after.kind && before.entity.kind === after.subject.kind
        && normalized(before.entity.name) === normalized(after.subject.name)) after.corrects = 1;
    }
    if (correction && proposal.action === "review" && !proposal.claims.some((claim) => claim.corrects !== null)) {
      throw new InvalidProposal("The reviewed correction must identify the original claim.");
    }
    const currentIndex = input.sources.length;
    if (proposal.action === "review" && !input.context.question && !linked) {
      proposal.claims = proposal.claims.filter((claim) => claim.evidence.some((entry) => entry.source === currentIndex));
    }
    if (proposal.action === "reply") {
      if (proposal.claims.length || proposal.question !== null) throw new InvalidProposal("Invalid reply proposal.");
      outbox(job, "answer", replies[proposal.response]);
      return finish(job);
    }
    if (proposal.action === "question" && (!proposal.question || !proposal.question.endsWith("?")
      || /https?:|@|парол|токен|паспорт|телефон|код из/i.test(proposal.question))) {
      throw new InvalidProposal("Invalid question proposal.");
    }
    if ((proposal.action === "review" && (!proposal.claims.length || proposal.question !== null))
      || (proposal.claims.length && !proposal.claims.some((claim) => claim.evidence.some((e) => e.source === currentIndex)))) {
      throw new InvalidProposal("Proposal has no new evidence or mismatched action.");
    }

    const linkedBodies = input.related.map((row) => ({ row, body: parse<RecordBody>(row.body) }));
    const batch = new Map<string, Entity>();
    const seen = new Set<string | number>();
    const items = proposal.claims.map(({ subject, stops, evidence, corrects, ...claim }) => {
      if ((claim.kind === "route") !== (stops.length > 0) || (stops.length && subject.kind !== "route")) {
        throw new InvalidProposal("Invalid route claim.");
      }
      const sources = evidence.map(({ source, quote }) => {
        const original = input.sources[source - 1];
        if (!original?.text.includes(quote)) throw new InvalidProposal("Evidence is absent from original.");
        return { submissionId: original.id, excerpt: quote };
      });
      const previous = corrects ? input.related[corrects - 1] : undefined;
      if (corrects && (!previous || !linked || !["pending", "confirmed"].includes(linked.state)
        || !evidence.some((e) => e.source === currentIndex))) throw new InvalidProposal("Correction is unbound.");
      const prior = previous && parse<RecordBody>(previous.body).entity;
      if (prior && (normalized(prior.name) !== normalized(subject.name) || prior.kind !== subject.kind
        || normalized(prior.region ?? "") !== normalized(subject.region ?? "") || (subject.match && input.candidates[subject.match - 1]?.id !== prior.id))) {
        throw new InvalidProposal("Correction changes entity identity.");
      }
      const linkedEntities = [...new Map(linkedBodies.map(({ body }) => [body.entity.id, body.entity])).values()]
        .filter((entity) => normalized(entity.name) === normalized(subject.name) && entity.kind === subject.kind
          && normalized(entity.region ?? "") === normalized(subject.region ?? ""));
      const linkedEntity = linkedEntities.length === 1 && !subject.match ? linkedEntities[0] : undefined;
      const entity = prior ?? linkedEntity ?? entityFor(job, subject, input.candidates, batch);
      const body: RecordBody = {
        schemaVersion: 1, ...claim, entity, evidence: [...new Map(sources.map((e) => [JSON.stringify(e), e])).values()],
        stops: stops.map((stop) => ({
          ...stop, entityId: stop.kind === "place" ? entityFor(job, {
            kind: "place", name: stop.name, region: null, match: null,
          }, input.candidates, batch).id : null,
        })),
      };
      const meaning = ({ evidence: _evidence, entity, ...semantic }: RecordBody) =>
        JSON.stringify({ subject: entity.id, ...semantic });
      const fingerprint = meaning(body);
      if (seen.has(fingerprint) || (corrects && seen.has(corrects))) throw new InvalidProposal("Repeated claim in review.");
      seen.add(fingerprint);
      if (corrects) seen.add(corrects);
      const sameMeaning = (prior: RecordBody) => meaning(prior) === fingerprint;
      const equivalent = linked?.state === "pending" && linkedBodies.find(({ body }) => sameMeaning(body));
      const existing = previous ?? (equivalent ? equivalent.row : undefined) ?? (db.prepare(`
        SELECT r.id, r.version, r.body, r.base
        FROM acquisition_claims c JOIN acquisition_revisions r ON r.id = c.id AND r.version = c.currentVersion
        WHERE c.scope = ? AND c.subject = ?
      `).all(job.scope, entity.id) as Revision[]).find((row) => sameMeaning(parse<RecordBody>(row.body)));
      const id = existing?.id ?? randomUUID();
      const current = db.prepare("SELECT currentVersion FROM acquisition_claims WHERE id = ? AND scope = ?")
        .get(id, job.scope)?.currentVersion as number | null | undefined;
      if (previous && (linked?.state === "confirmed" ? current !== previous.version : current !== previous.base)) {
        throw new InvalidProposal("Correction targets an old revision.");
      }
      if (existing && !previous) {
        const old = parse<RecordBody>(existing.body).evidence;
        body.evidence = [...new Map([...old, ...body.evidence].map((e) => [JSON.stringify(e), e])).values()];
      }
      return { id, current, body };
    });

    if (linked?.state === "pending" && proposal.claims.some((claim) => claim.corrects !== null)) {
      for (const { row, body } of linkedBodies) {
        if (!items.some((item) => item.id === row.id)) items.push({ id: row.id, current: row.base, body });
      }
    }
    if (new Set(items.map((item) => item.id)).size !== items.length || items.length > 5) {
      throw new InvalidProposal("Review contains competing revisions.");
    }
    invalidate(job);
    const wording = proposal.action === "question" ? proposal.question!
      : `Правильно ли я записала?\n\n${items.map(({ body }) => render(body)).join("\n\n")}\n\n${reviewInstruction}`;
    if (wording.length > 4050) throw new InvalidProposal("Review does not fit one message.");
    const review = outbox(job, "answer", wording);
    if (items.length) {
      db.prepare("INSERT INTO acquisition_reviews(id, scope, text, state) VALUES (?, ?, ?, ?)")
        .run(review, job.scope, wording, proposal.action === "review" ? "pending" : "clarifying");
    }
    for (const { id, current, body } of items) {
      db.prepare("INSERT OR IGNORE INTO acquisition_claims(id, scope, subject) VALUES (?, ?, ?)")
        .run(id, job.scope, body.entity.id);
      const version = Number(db.prepare("SELECT coalesce(max(version), 0) + 1 AS v FROM acquisition_revisions WHERE id = ?").get(id)?.v);
      db.prepare("INSERT INTO acquisition_revisions VALUES (?, ?, ?, ?, ?)").run(id, version, review, current ?? null, JSON.stringify(body));
      for (const evidence of body.evidence) db.prepare("INSERT INTO acquisition_evidence VALUES (?, ?, ?, ?)")
        .run(id, version, evidence.submissionId, JSON.stringify(evidence.excerpt));
    }
    finish(job, proposal.action === "question" ? wording : undefined);
  }

  async function processOne(model: Provider, signal: AbortSignal) {
    const jobs = db.prepare(`
      SELECT j.* FROM acquisition_jobs j WHERE j.done = 0 AND j.attempts < 4 AND j.next <= ?
      AND NOT EXISTS (SELECT 1 FROM acquisition_jobs p WHERE p.scope = j.scope AND p.done = 0 AND p.rowid < j.rowid)
      ORDER BY j.rowid
    `).all(Date.now()) as Job[];
    const job = jobs.find((candidate) => authorized(candidate));
    if (!job) return false;
    const source = authorized(job)!;
    const plainCorrection = correctionText.test(source.text.trim());
    const linked = linkedReview(job, plainCorrection);
    let failure = "proposal_or_commit";
    try {
      const text = source.text.trim();
      if (confirmed.test(text) || ambiguous.test(text) || declined.test(text) || /^(?:https?:\/\/\S+\s*)+$/iu.test(text)) {
        transaction(db, () => {
          if (linked?.state === "pending" && confirmed.test(text)) confirm(job, linked);
          else if (linked?.state === "pending" && declined.test(text)) {
            invalidate(job);
            outbox(job, "answer", "Хорошо, оставлю эту запись без подтверждения.");
          } else if (/^https?:\/\//iu.test(text)) {
            outbox(job, "answer", "Ссылка сохранена в сообщении. Я её не открывала. Если хотите, расскажите, что в ней важно для поездки.");
          } else {
            outbox(job, "answer", "Выберите «Ответить» в меню сообщения с последним итогом, затем отправьте «Всё верно». Поправку можно написать обычным текстом.");
          }
          finish(job);
        });
      } else {
        const input = contextFor(job, source, linked);
        failure = "local_generation_failed";
        const result = await model(input.context, signal);
        signal.throwIfAborted();
        failure = "proposal_or_commit";
        transaction(db, () => {
          const current = linkedReview(job, plainCorrection);
          if (!authorized(job) || db.prepare("SELECT done FROM acquisition_jobs WHERE source = ?").get(job.source)?.done !== 0
            || current?.id !== linked?.id || current?.state !== linked?.state) throw new Error("Work context changed.");
          persist(job, input, result, linked);
        });
      }
    } catch (error) {
      if (signal.aborted) return false;
      transaction(db, () => {
        const attempts = job.attempts + 1;
        if (plainCorrection && linked && error instanceof InvalidProposal && attempts >= 2) {
          invalidate(job);
          outbox(job, "clarify-correction", restatementQuestion);
          finish(job, restatementQuestion);
          return;
        }
        db.prepare("UPDATE acquisition_jobs SET attempts = ?, next = ?, failure = ? WHERE source = ? AND done = 0")
          .run(attempts, Date.now() + 5000 * 2 ** attempts, failure, job.source);
        if (attempts === 1) outbox(job, "delay", "Сообщение сохранено. Сейчас не получается его обработать. Попробую вернуться к нему позже.");
        if (attempts === 4) outbox(job, "deferred", "Сообщение сохранено. После нескольких попыток обработка приостановлена.");
      });
    }
    return true;
  }

  async function deliverOne(send: Sender, signal: AbortSignal) {
    const entries = db.prepare(`
      SELECT * FROM acquisition_outbox WHERE message IS NULL AND attempts < 4 AND next <= ? ORDER BY rowid
    `).all(Date.now()) as Delivery[];
    const entry = entries.find((item) => authorized(item));
    if (!entry) return false;
    const source = authorized(entry)!;
    try {
      const record = db.prepare("SELECT state FROM acquisition_reviews WHERE id = ?").get(entry.key);
      const message = await send(source.chatId, entry.text, signal,
        record?.state === "pending" ? { forceReply: true } : undefined);
      if (!message) throw new Error("Telegram delivery reference is missing.");
      db.prepare("UPDATE acquisition_outbox SET message = ?, failure = NULL WHERE key = ?").run(message, entry.key);
    } catch (error) {
      if (signal.aborted) return false;
      const permanent = error instanceof TelegramError && error.code >= 400 && error.code < 500 && error.code !== 429;
      const wait = error instanceof TelegramError ? error.retryAfter * 1000 : 0;
      db.prepare("UPDATE acquisition_outbox SET attempts = ?, next = ?, failure = ? WHERE key = ?")
        .run(permanent ? 4 : entry.attempts + 1, Date.now() + Math.max(wait, 5000 * 2 ** entry.attempts),
          permanent ? "telegram_permanent" : "telegram_transient", entry.key);
    }
    return true;
  }

  function exportPending() {
    const entries = db.prepare("SELECT id, confirmation, confirmedAt, text FROM acquisition_reviews WHERE state = 'confirmed' AND exported = 0")
      .all() as Review[];
    for (const entry of entries) {
      try {
        const jobs = db.prepare(`
          SELECT o.source, j.grant FROM acquisition_outbox o JOIN acquisition_jobs j ON j.source = o.source WHERE o.key = ?
        `).get(entry.id)!;
        const grant = parse<Grant>(String(jobs.grant));
        const data = {
          schemaVersion: 1, classification: grant.classification,
          authority: grant.classification === "expert" ? "expert" : "synthetic",
          factualVerification: "not_independently_verified", productReadiness: "not_reviewed",
          review: { submissionId: entry.confirmation, confirmedAt: entry.confirmedAt, exactText: entry.text },
          claims: revisions(entry.id).map(({ id, version, body }) => ({ id, version, ...parse<RecordBody>(body) })),
        };
        const json = JSON.stringify(data, null, 2);
        mkdirSync(directory, { mode: 0o700, recursive: true });
        const name = entry.id.replace(/[^a-z0-9-]/giu, "-");
        for (const [extension, content] of [
          ["json", `${json}\n`],
          ["md", `# Подтверждённая запись\n\n${data.claims.map((claim) => render(claim)).join("\n\n")}\n\n` +
            `Источники и подтверждение — в ${name}.json.\n`],
        ]) {
          const target = join(directory, `${name}.${extension}`);
          const temporary = `${target}.tmp`;
          writeFileSync(temporary, content, { mode: 0o600 });
          renameSync(temporary, target);
        }
        db.prepare("UPDATE acquisition_reviews SET exported = 1, exportFailure = NULL WHERE id = ?").run(entry.id);
      } catch {
        db.prepare("UPDATE acquisition_reviews SET exportFailure = 'file_export_failed' WHERE id = ?").run(entry.id);
      }
    }
  }

  async function run(model: Provider, send: Sender, signal: AbortSignal) {
    const controller = new AbortController();
    const stop = AbortSignal.any([signal, controller.signal]);
    const repeat = async (work: () => Promise<boolean>, interval: number) => {
      while (!stop.aborted) {
        if (!await work()) await delay(interval, undefined, { signal: stop }).catch(() => stop.throwIfAborted());
      }
    };
    const tasks = [
      repeat(() => processOne(model, stop), 300),
      repeat(() => deliverOne(send, stop), 400),
      repeat(async () => { exportPending(); return false; }, 5000),
    ];
    try {
      await Promise.race(tasks);
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      controller.abort();
      await Promise.allSettled(tasks);
    }
  }

  return { accept, processOne, deliverOne, exportPending, run, close: () => db.close() };
}
