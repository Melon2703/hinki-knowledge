import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { openAcquisition } from "../src/acquisition.ts";
import { receive } from "../src/bot.ts";
import { openInboxDatabase } from "../src/inbox.ts";
import { localModel } from "../src/proposal.ts";

const [model, digest] = process.argv.slice(2);
const generate = localModel(model, digest);
const signal = AbortSignal.timeout(180_000);
process.umask(0o077);
const root = resolve("data/eval");
mkdirSync(root, { recursive: true, mode: 0o700 });
const local = mkdtempSync(join(root, "cycle-"));
const path = join(local, "inbox.sqlite");
const directory = join(local, "exports");
const botId = 42;
const author = 101;
const source = "На тропе к водопаду в Сванетии в мае иногда лежит снег.";
const open = () => openAcquisition(path, directory, botId, (id) => id === author ? { classification: "authorized-test" } : undefined);
let service = open();
let messages = 100;
let last = { text: "", id: 0 };
function receiveFixture(text: string, reply?: number) {
  receive({
    message: {
      chat: { type: "private", id: author }, from: { id: author, is_bot: false },
      message_id: ++messages, date: Math.floor(Date.now() / 1000), text,
      reply_to_message: reply ? { message_id: reply, from: { id: botId, is_bot: true } } : undefined,
    },
  }, { botId, save: () => assert.fail("legacy intake"), receivePrivate: service.accept });
}
async function outbound() {
  while (await service.deliverOne(async (chat, text) => {
    assert.equal(chat, author);
    last = { text, id: ++messages };
    return last.id;
  }, signal)) { /* Deliver all queued synthetic replies. */ }
}
try {
  receiveFixture(source);
  await service.processOne(generate, signal);
  await outbound();
  assert.match(last.text, /Сванети/iu);
  assert.match(last.text, /снег/iu);
  assert.match(last.text, /мае/iu);
  assert.match(last.text, /иногда|может/iu);
  assert.doesNotMatch(last.text, /всегда|небезопас|закрыт/iu);
  const exactReview = last.text;
  service.close();
  service = open();
  receiveFixture("Всё верно", last.id);
  await service.processOne(async () => assert.fail("Confirmation must be deterministic"), signal);
  await outbound();
  service.exportPending();
  assert.match(last.text, /записана/u);
  const file = readdirSync(directory).find((name) => name.endsWith(".json"));
  assert.ok(file);
  const record = JSON.parse(readFileSync(join(directory, file), "utf8"));
  assert.equal(record.review.exactText, exactReview);
  assert.equal(record.claims.length, 1);
  assert.equal(record.claims[0].entity.name, "Сванетия");
  assert.equal(record.claims[0].kind, "observation");
  assert.equal(record.claims[0].evidence[0].excerpt, source);
  const db = openInboxDatabase(path, true);
  try {
    assert.equal(db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
    assert.equal(db.prepare("SELECT count(*) AS n FROM acquisition_claims WHERE currentVersion IS NOT NULL").get()?.n, 1);
  } finally { db.close(); }
  console.log(JSON.stringify({ verified: true, model, directory: local, record }, null, 2));
} finally {
  service.close();
}
