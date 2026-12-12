import { randomBytes, randomUUID } from "node:crypto";
import {
  closeSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { getSubmission, openInboxDatabase } from "./inbox.ts";
import type { Submission } from "./inbox.ts";

export class WorkflowError extends Error {}

type Reply = {
  submissionId: string;
  kind: "confirmation" | "correction" | "answer";
  recordedAt: string;
};

type Prompt = {
  code: string;
  revision: number;
  kind: "review" | "question";
  content: string;
  preparedAt: string;
  reply?: Reply;
};

type Draft = {
  revision: number;
  body: string;
  sources: string[];
  createdAt: string;
  founderApprovedAt?: string;
};

type KnowledgeCase = {
  id: string;
  startedAt: string;
  classification: "synthetic" | "authorized-test";
  contributor: Pick<Submission, "botId" | "chatId" | "authorId">;
  sources: string[];
  drafts: Draft[];
  prompts: Prompt[];
  dismissal?: { reason: string; at: string };
};

function current(item: KnowledgeCase, revision: number) {
  if (item.dismissal || item.drafts.length !== revision) {
    throw new WorkflowError("This is not the current revision.");
  }
  return item.drafts.at(-1);
}

function confirmation(item: KnowledgeCase, draft: Draft) {
  return item.prompts.find((prompt) =>
    prompt.revision === draft.revision && prompt.reply?.kind === "confirmation");
}

function needsRevision(item: KnowledgeCase, draft: Draft) {
  return item.sources.some((id) => !draft.sources.includes(id));
}

function state(item: KnowledgeCase) {
  const draft = item.drafts.at(-1);
  if (item.dismissal || draft?.founderApprovedAt) return "completed";
  if (draft && !needsRevision(item, draft) && confirmation(item, draft)) return "reviewed";
  return "in-progress";
}

function safeText(text: string, maximum: number) {
  if (!text.trim() || text.includes("\0") || text.length > maximum) {
    throw new WorkflowError(`Use nonempty text without NULs, up to ${maximum} characters.`);
  }
  return text.trim();
}

function promptText(kind: Prompt["kind"], content: string, code: string) {
  return kind === "review"
    ? `Посмотрите, пожалуйста, этот черновик.\n\n${content}\n\nПришлите боту «Подтверждаю ${code}» или «Правка ${code}» с поправкой со следующей строки.`
    : `${content}\n\nПришлите боту «Ответ ${code}» и ваш ответ со следующей строки.`;
}

export function openKnowledge(path: string, directory: string) {
  const db = openInboxDatabase(path);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS knowledge_cases (
        id TEXT PRIMARY KEY NOT NULL,
        record TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS knowledge_sources (
        submissionId TEXT PRIMARY KEY NOT NULL REFERENCES submissions(id),
        caseId TEXT NOT NULL REFERENCES knowledge_cases(id)
      ) STRICT;
    `);
  } catch (error) {
    db.close();
    throw error;
  }

  function transaction<T>(operation: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function get(id: string): KnowledgeCase {
    const row = db.prepare("SELECT record FROM knowledge_cases WHERE id = ?").get(id);
    if (!row) throw new WorkflowError("Knowledge ID not found.");
    return JSON.parse(String(row.record)) as KnowledgeCase;
  }

  function update(item: KnowledgeCase) {
    db.prepare("UPDATE knowledge_cases SET record = ? WHERE id = ?").run(JSON.stringify(item), item.id);
  }

  function submission(id: string) {
    const source = getSubmission(db, id);
    if (!source) throw new WorkflowError("Submission not found.");
    return source;
  }

  function owner(id: string) {
    return db.prepare("SELECT caseId FROM knowledge_sources WHERE submissionId = ?").get(id)?.caseId;
  }

  function verifyContributor(item: KnowledgeCase, source: Submission) {
    const { botId, chatId, authorId } = item.contributor;
    if (source.botId !== botId || source.chatId !== chatId || source.authorId !== authorId) {
      throw new WorkflowError("Submission is from a different bot, chat or contributor.");
    }
  }

  function linkSource(item: KnowledgeCase, id: string) {
    verifyContributor(item, submission(id));
    const existing = owner(id);
    if (existing === item.id) return false;
    if (existing) throw new WorkflowError("Submission already belongs to another knowledge record.");
    db.prepare("INSERT INTO knowledge_sources VALUES (?, ?)").run(id, item.id);
    return true;
  }

  function attach(item: KnowledgeCase, id: string) {
    if (linkSource(item, id)) item.sources.push(id);
  }

  return {
    close: () => db.close(),
    list() {
      const cases = db.prepare("SELECT record FROM knowledge_cases ORDER BY rowid").all();
      const pending = db.prepare(`
        SELECT id, authorId, sentAt FROM submissions
        WHERE NOT EXISTS (SELECT 1 FROM knowledge_sources WHERE submissionId = submissions.id)
        ORDER BY receivedAt, id
      `).all();
      return {
        pending,
        records: cases.map(({ record }) => {
          const item = JSON.parse(String(record)) as KnowledgeCase;
          return {
            id: item.id, state: state(item), classification: item.classification,
            revision: item.drafts.length, sources: item.sources,
            latestApprovedRevision: item.drafts.findLast((draft) => draft.founderApprovedAt)?.revision,
          };
        }),
      };
    },
    show(id: string) {
      const item = get(id);
      const ids = db.prepare("SELECT submissionId FROM knowledge_sources WHERE caseId = ? ORDER BY rowid").all(id);
      return { ...item, state: state(item), originals: ids.map((row) => submission(String(row.submissionId))) };
    },
    start(classification: KnowledgeCase["classification"], ids: string[]) {
      return transaction(() => {
        const sources = [...new Set(ids)];
        if (sources.length === 0) throw new WorkflowError("Select at least one submission.");
        const owners = sources.map(owner);
        const existing = owners[0];
        if (existing && owners.every((id) => id === existing)) {
          const item = get(String(existing));
          if (item.classification !== classification) throw new WorkflowError("Source classification differs.");
          return item.id;
        }
        if (owners.some(Boolean)) throw new WorkflowError("Use the existing record to add related submissions.");
        const { botId, chatId, authorId } = submission(sources[0]);
        const item: KnowledgeCase = {
          id: `hk-${randomUUID()}`, startedAt: new Date().toISOString(), classification,
          contributor: { botId, chatId, authorId }, sources: [], drafts: [], prompts: [],
        };
        db.prepare("INSERT INTO knowledge_cases VALUES (?, ?)").run(item.id, JSON.stringify(item));
        sources.forEach((id) => attach(item, id));
        update(item);
        return item.id;
      });
    },
    dismiss(id: string, reason: string) {
      return transaction(() => {
        const item = get(id);
        current(item, 0);
        item.dismissal = { reason: safeText(reason, 1000), at: new Date().toISOString() };
        update(item);
      });
    },
    draft(id: string, base: number, markdown: string, sourceIds: string[]) {
      return transaction(() => {
        const item = get(id);
        const body = safeText(markdown, 3700);
        const latest = item.drafts.at(-1);
        // The previous command may have committed before its output reached the founder.
        if (!item.dismissal && latest?.body === body && !needsRevision(item, latest)
          && (base === latest.revision || base === latest.revision - 1)
          && sourceIds.every((sourceId) => latest.sources.includes(sourceId))) return latest.revision;
        current(item, base);
        sourceIds.forEach((sourceId) => attach(item, sourceId));
        item.drafts.push({
          revision: base + 1, createdAt: new Date().toISOString(), body, sources: [...item.sources],
        });
        update(item);
        return base + 1;
      });
    },
    prepare(id: string, revision: number, question?: string) {
      return transaction(() => {
        const item = get(id);
        const draft = current(item, revision);
        const kind = question === undefined ? "review" : "question";
        if (draft?.founderApprovedAt || (kind === "review" && (!draft || needsRevision(item, draft)
          || confirmation(item, draft)))) throw new WorkflowError("A current, unconfirmed draft is required for review.");
        const content = question === undefined ? draft!.body : safeText(question, 3700);
        let prompt = item.prompts.find((entry) => entry.revision === revision && entry.kind === kind
          && entry.content === content && !entry.reply);
        if (!prompt) {
          prompt = {
            code: randomBytes(8).toString("hex"), revision, kind, content, preparedAt: new Date().toISOString(),
          };
          item.prompts.push(prompt);
          update(item);
        }
        return { recipient: item.contributor, text: promptText(kind, content, prompt.code) };
      });
    },
    record(id: string, sourceId: string) {
      return transaction(() => {
        const item = get(id);
        const source = submission(sourceId);
        verifyContributor(item, source);
        const match = /^(Подтверждаю|Правка|Ответ) ([a-f0-9]{16})(?:\r?\n([\s\S]*))?$/u.exec(source.text.trim());
        const prompt = match && item.prompts.find((entry) => entry.code === match[2]);
        if (!match || !prompt) throw new WorkflowError("Reply does not match a prepared Telegram message.");
        if (prompt.reply?.submissionId === sourceId) return prompt.reply;
        const draft = current(item, prompt.revision);
        if (prompt.reply || draft?.founderApprovedAt
          || Date.parse(source.sentAt) < Math.floor(Date.parse(prompt.preparedAt) / 1000) * 1000) {
          throw new WorkflowError("Reply is stale or the prompt already has a recorded reply.");
        }
        const [ , action, , detail ] = match;
        const kind = action === "Подтверждаю" ? "confirmation" : action === "Правка" ? "correction" : "answer";
        if ((prompt.kind === "question") !== (kind === "answer")
          || (kind === "confirmation" ? detail !== undefined : !detail?.trim())) {
          throw new WorkflowError("Reply action or text does not match the prompt.");
        }
        if (kind === "confirmation" && (!draft || needsRevision(item, draft)
          || confirmation(item, draft))) throw new WorkflowError("Only the current unchanged draft can be confirmed.");
        if (!linkSource(item, sourceId)) throw new WorkflowError("Reply is already linked as source material.");
        if (kind !== "confirmation") item.sources.push(sourceId);
        prompt.reply = { submissionId: sourceId, kind, recordedAt: new Date().toISOString() };
        update(item);
        return prompt.reply;
      });
    },
    save(id: string, revision: number) {
      const markdown = transaction(() => {
        const item = get(id);
        const draft = item.drafts[revision - 1];
        const reviewed = draft && confirmation(item, draft)?.reply;
        if (!draft || !reviewed) throw new WorkflowError("Expert confirmation is required before saving.");
        if (!draft.founderApprovedAt) {
          current(item, revision);
          if (needsRevision(item, draft)) throw new WorkflowError("The draft has unincorporated source material.");
          draft.founderApprovedAt = new Date().toISOString();
          update(item);
        }
        const { text: _replyText, ...reviewSource } = submission(reviewed.submissionId);
        const sources = draft.sources.map((sourceId) => {
          const { text: _sourceText, ...reference } = submission(sourceId);
          return reference;
        });
        const metadata = {
          id, revision, classification: item.classification, status: "expert-confirmed-founder-reviewed",
          contributor: item.contributor, draftCreatedAt: draft.createdAt, sources,
          expertReview: { ...reviewed, source: reviewSource }, founderApprovedAt: draft.founderApprovedAt,
        };
        return `${draft.body}\n\n## Provenance\n\n\`\`\`json\n${JSON.stringify(metadata, null, 2)}\n\`\`\`\n`;
      });

      const folder = join(directory, id);
      const destination = join(folder, `v${revision}.md`);
      try {
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        writeRevision(destination, markdown);
      } catch (error) {
        const detail = error instanceof WorkflowError ? error.message : "Markdown export failed.";
        throw new WorkflowError(`${detail} Founder approval is recorded. Retry save for this revision after fixing the destination.`);
      }
      return destination;
    },
  };
}

function writeRevision(destination: string, markdown: string) {
  const temporary = `${destination}.${randomUUID()}.tmp`;
  const fd = openSync(temporary, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, markdown, "utf8");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      // Publish a complete file exclusively. Concurrent or retried saves must leave it unchanged.
      linkSync(temporary, destination);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (!readFileSync(destination).equals(Buffer.from(markdown))) {
        throw new WorkflowError("An existing Markdown file differs and was preserved.");
      }
    }
  } finally {
    unlinkSync(temporary);
  }
}
