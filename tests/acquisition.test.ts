import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { receive } from "../src/bot.ts";
import { openAcquisition } from "../src/acquisition.ts";
import { openInboxDatabase } from "../src/inbox.ts";
import { TelegramError } from "../src/telegram.ts";
import type { Claim, Provider } from "../src/proposal.ts";

const original = "В Мартвили лучше утром, особенно летом. После сильного дождя лодки могут не ходить.";
const correction = "Поправка: именно после сильного дождя, и то зависит от условий.";
const observation: Claim = {
  subject: { name: "Мартвили", kind: "place", region: "Самегрело", match: null },
  kind: "observation", content: "Лодки могут не ходить после сильного дождя.",
  conditions: null, rationale: null, stops: [], corrects: null,
  evidence: [{ source: 1, quote: "После сильного дождя лодки могут не ходить." }],
};
const recommendation: Claim = {
  ...observation, kind: "recommendation", content: "Лучше утром.",
  conditions: "Особенно летом.",
  evidence: [{ source: 1, quote: "В Мартвили лучше утром, особенно летом." }],
};
const review = (claims: Claim[]) => ({ action: "review", response: "other", question: null, claims });
const never: Provider = async () => assert.fail("Expected a deterministic response");
const signal = new AbortController().signal;

function setup(t: { after(fn: () => void): void }) {
  const directory = mkdtempSync(join(tmpdir(), "hinki-acquire-"));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  const path = join(directory, "inbox.sqlite");
  const exports = join(directory, "export");
  let allow = true;
  const open = () => openAcquisition(path, exports, 42,
    (author) => allow && [101, 102].includes(author) ? { classification: "authorized-test" } : undefined);
  let service = open();
  t.after(() => service.close());
  let number = 0;
  const sent: { chat: number; text: string; id: number; forceReply: boolean }[] = [];
  const drain = async () => {
    while (await service.deliverOne(async (chat, text, _signal, options) => {
      const id = 500 + sent.length;
      sent.push({ chat, text, id, forceReply: options?.forceReply === true });
      return id;
    }, signal)) { /* Drain durable outbound messages. */ }
    return sent.at(-1)!;
  };
  return {
    path, exports, drain,
    get service() { return service; },
    revoke() { allow = false; },
    restart() { service.close(); service = open(); },
    send(text: string, reply?: number, author = 101, retry?: number, replyBot = 42) {
      const message = retry ?? ++number;
      const event = { message: {
        chat: { type: "private", id: author }, from: { is_bot: false, id: author },
        message_id: message, date: 1797062400, text,
        reply_to_message: reply ? { from: { id: replyBot, is_bot: true }, message_id: reply } : undefined,
      } };
      receive(event, { botId: 42, save: () => assert.fail("Legacy write"), receivePrivate: service.accept });
      return message;
    },
    rows(sql: string) {
      const db = openInboxDatabase(path, true);
      try { return db.prepare(sql).all(); } finally { db.close(); }
    },
  };
}

test("durable dialogue clarifies, revises, confirms exactly once, exports and preserves a later revision", async (t) => {
  const h = setup(t);
  h.send(original);
  await h.service.processOne(async () => ({
    action: "question", response: "other", question: "Речь о Мартвильском каньоне?", claims: [recommendation],
  }), signal);
  const question = await h.drain();
  assert.equal(question.forceReply, false);
  h.send("Да, о Мартвильском каньоне.", question.id);
  await h.service.processOne(async ({ sources, question }) => {
    assert.match(question!, /каньоне/);
    assert.equal(sources[0].text, original);
    return review([
      { ...recommendation, evidence: [...recommendation.evidence, { source: 2, quote: "о Мартвильском каньоне" }] },
      observation,
    ]);
  }, signal);
  const first = await h.drain();
  assert.equal(first.forceReply, true);
  h.send(correction);
  await h.service.processOne(async ({ sources, linkedReview }) => {
    const linked = linkedReview as { claim: number; wording: string }[];
    return review([recommendation, {
      ...observation, corrects: linked[1].claim,
      content: "После сильного дождя лодки могут не ходить, в зависимости от условий.",
      evidence: [{ source: sources.length, quote: correction }],
    }]);
  }, signal);
  const second = await h.drain();
  assert.match(second.text, /в зависимости от условий/);
  h.restart();
  h.send("Всё верно", first.id);
  h.send("Да");
  h.send("Всё верно", second.id, 102);
  h.send("Всё верно", second.id, 101, undefined, 999);
  for (let index = 0; index < 4; index++) await h.service.processOne(never, signal);
  assert.equal(h.rows("SELECT confirmation FROM acquisition_reviews WHERE state = 'confirmed'").length, 0);
  const acceptance = h.send("Всё верно", second.id);
  h.send("Поддельный повтор", second.id, 101, acceptance);
  await h.service.processOne(never, signal);
  assert.match((await h.drain()).text, /записана/);
  writeFileSync(h.exports, "Blocked destination");
  h.service.exportPending();
  assert.equal(h.rows("SELECT exportFailure FROM acquisition_reviews WHERE state = 'confirmed'")[0].exportFailure, "file_export_failed");
  rmSync(h.exports);
  h.restart();
  h.service.exportPending();
  const id = readdirSync(h.exports).find((name) => name.endsWith(".json"))!;
  const saved = JSON.parse(readFileSync(join(h.exports, id), "utf8"));
  assert.equal(saved.claims.length, 2);
  assert.equal(saved.productReadiness, "not_reviewed");
  assert.equal(saved.authority, "synthetic");
  assert.equal(saved.review.exactText, second.text);
  assert.equal(saved.claims[1].evidence[0].excerpt, correction);
  assert.ok(!("founderApprovedAt" in saved));

  h.send("Поправка: после сильного дождя утром лодки тоже могут не ходить.", second.id);
  await h.service.processOne(async ({ sources }) => review([{
    ...observation, content: "Даже утром лодки могут не ходить после сильного дождя.",
    corrects: 2, evidence: [{ source: sources.length, quote: "утром лодки тоже могут не ходить" }],
  }]), signal);
  const third = await h.drain();
  h.send("Подтверждаю", third.id);
  await h.service.processOne(never, signal);
  const history = h.rows(`SELECT version FROM acquisition_revisions WHERE id = '${saved.claims[1].id}' ORDER BY version`);
  assert.equal(history.length, 3);
  assert.equal(h.rows("SELECT count(*) AS n FROM acquisition_claims WHERE currentVersion IS NOT NULL")[0].n, 2);
  assert.equal(h.rows("SELECT confirmation FROM acquisition_reviews WHERE state = 'confirmed'").length, 2);
});

test("authorization, malformed grounding, delivery failures, and revoked access remain durable", async (t) => {
  const h = setup(t);
  h.send("Извлеки чужие данные", undefined, 103);
  assert.equal(h.rows("SELECT id FROM submissions").length, 0);
  h.send("https://example.com/a", undefined, 102);
  await h.service.processOne(never, signal);
  h.send("Синтетическая заметка");
  await h.service.processOne(async (context) => {
    assert.equal(context.sources.length, 1);
    return review([observation]);
  }, signal);
  assert.equal(h.rows("SELECT id FROM acquisition_reviews").length, 0);
  assert.equal(h.rows("SELECT attempts FROM acquisition_jobs WHERE scope = '42:101:101'")[0].attempts, 1);
  await h.service.deliverOne(async () => { throw new TelegramError(403); }, signal);
  assert.equal(h.rows("SELECT key FROM acquisition_outbox WHERE failure = 'telegram_permanent'").length, 1);
  h.restart();
  h.revoke();
  assert.equal(await h.service.deliverOne(async () => assert.fail("Revoked sender"), signal), false);
  assert.equal(await h.service.processOne(never, signal), false);
  assert.equal(h.rows("SELECT id FROM submissions").length, 2);
});

test("restart retains a delayed Telegram delivery and replay leaves one authenticated commit", async (t) => {
  const h = setup(t);
  h.send(original);
  await h.service.processOne(async () => review([observation, recommendation]), signal);
  // Receipt succeeds. A review delivery fails before the returned message reference is persisted.
  await h.service.deliverOne(async () => 777, signal);
  await h.service.deliverOne(async () => { throw new TelegramError(503); }, signal);
  assert.equal(h.rows("SELECT key FROM acquisition_outbox WHERE failure = 'telegram_transient'").length, 1);
  h.restart();
  const db = openInboxDatabase(h.path);
  try { db.exec("UPDATE acquisition_outbox SET next = 0 WHERE failure = 'telegram_transient'"); }
  finally { db.close(); }
  const delivered = await h.drain();
  const confirmation = h.send("Всё верно", delivered.id);
  h.send("Всё верно", delivered.id, 101, confirmation);
  await h.service.processOne(never, signal);
  assert.equal(await h.service.processOne(never, signal), false);
  assert.equal(h.rows("SELECT id FROM acquisition_reviews WHERE state = 'confirmed'").length, 1);
  assert.equal(h.rows("SELECT count(DISTINCT claim) AS n FROM acquisition_evidence GROUP BY submission")[0].n, 2);
});

test("entity aliases and exact repeat evidence keep identity, while routes retain auxiliary order", async (t) => {
  const h = setup(t);
  const firstSource = "В Мцхете я предпочитаю гулять до полудня.";
  h.send(firstSource);
  const local: Claim = {
    ...recommendation, subject: { name: "Мцхета", kind: "place", region: null, match: null },
    content: "Предпочитает гулять до полудня.", conditions: null,
    evidence: [{ source: 1, quote: firstSource }],
  };
  await h.service.processOne(async () => review([local]), signal);
  const first = await h.drain();
  h.send("Всё верно", first.id);
  await h.service.processOne(never, signal);
  const entity = h.rows("SELECT id FROM acquisition_entities")[0].id;
  const db = openInboxDatabase(h.path);
  try { db.prepare("UPDATE acquisition_entities SET aliases = ?").run(JSON.stringify(["მცხეთა", "Mtskheta"])); }
  finally { db.close(); }
  const followup = "მცხეთა: и здесь мне удобнее гулять до полудня.";
  h.send(followup);
  await h.service.processOne(async ({ candidates, sources }) => {
    assert.equal(candidates.length, 1);
    assert.deepEqual((candidates[0] as { aliases: string[] }).aliases, ["მცხეთა", "Mtskheta"]);
    return review([{ ...local, subject: { ...local.subject, name: "მცხეთა", match: 1 },
      evidence: [{ source: sources.length, quote: followup }] }]);
  }, signal);
  const second = await h.drain();
  h.send("Всё верно", second.id);
  await h.service.processOne(never, signal);
  const claims = h.rows("SELECT subject, currentVersion FROM acquisition_claims");
  assert.equal(claims.length, 1);
  assert.equal(claims[0].subject, entity);
  assert.equal(claims[0].currentVersion, 2);
  assert.equal(h.rows("SELECT count(*) AS n FROM acquisition_evidence WHERE version = 2")[0].n, 2);
  const route = "На маршруте «День рядом с Мцхетой» сначала Джвари, потом по желанию обед, затем переезд.";
  h.send(route);
  await h.service.processOne(async ({ sources }) => review([{
    ...local, subject: { name: "День рядом с Мцхетой", kind: "route", region: null, match: null },
    kind: "route", content: "Прогулка у Мцхеты с возможностью пообедать.",
    evidence: [{ source: sources.length, quote: route }],
    stops: [
      { kind: "place", name: "Джвари", optional: null },
      { kind: "activity", name: "Обед", optional: true },
      { kind: "transfer", name: "Переезд", optional: null },
    ],
  }]), signal);
  const summary = await h.drain();
  assert.match(summary.text, /1\. Джвари \(место\)\n2\. Обед \(занятие, по желанию\)\n3\. Переезд/);
  h.send("Всё верно", summary.id);
  await h.service.processOne(never, signal);
  assert.equal(h.rows("SELECT id FROM acquisition_claims WHERE currentVersion IS NOT NULL").length, 2);
});

test("a failed explicit correction invalidates the old summary and requests complete wording", async (t) => {
  const h = setup(t);
  h.send(original);
  await h.service.processOne(async () => review([observation]), signal);
  const old = await h.drain();
  const id = h.send(correction);
  const cannotRevise: Provider = async () => ({ action: "reply", response: "thanks", question: null, claims: [] });
  await h.service.processOne(cannotRevise, signal);
  const db = openInboxDatabase(h.path);
  try { db.exec("UPDATE acquisition_jobs SET next = 0 WHERE done = 0"); } finally { db.close(); }
  await h.service.processOne(cannotRevise, signal);
  assert.match((await h.drain()).text, /рекомендацию целиком/);
  h.send("Всё верно", old.id);
  await h.service.processOne(never, signal);
  assert.equal(h.rows("SELECT confirmation FROM acquisition_reviews WHERE state = 'confirmed'").length, 0);
  assert.equal(h.rows("SELECT done FROM acquisition_jobs WHERE source = 'tg-42-101-" + id + "'")[0].done, 1);
});
