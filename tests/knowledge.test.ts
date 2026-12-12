import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { receive } from "../src/bot.ts";
import { openInbox } from "../src/inbox.ts";
import { openKnowledge } from "../src/knowledge.ts";

const original = "  Для старого Тбилиси предлагаю идти от Метехи к баням пешком. После дождя брусчатка скользкая.\n";

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "hinki-knowledge-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const database = join(root, "data", "inbox.sqlite");
  const directory = join(root, "knowledge");
  const open = () => openKnowledge(database, directory);
  let next = 0;

  function receiveText(text: string, authorId = 51, sentAt = Math.floor(Date.now() / 1000), chatId = authorId) {
    const inbox = openInbox(database);
    try {
      const messageId = ++next;
      const reply = receive({
        message: {
          message_id: messageId, date: sentAt,
          chat: { id: chatId, type: "private" }, from: { id: authorId, is_bot: false }, text,
        },
      }, { botId: 42, save: inbox.save });
      assert.match(reply?.text ?? "", /Материал получен/);
      return `tg-42-${chatId}-${messageId}`;
    } finally {
      inbox.close();
    }
  }

  return { root, directory, open, receiveText };
}

function code(text: string) {
  const value = /(?:Подтверждаю|Ответ) ([a-f0-9]{16})/.exec(text)?.[1];
  assert.ok(value);
  return value;
}

test("resumes grouped intake, retains clarification and revisions, and exports only reviewed knowledge", (t) => {
  const { root, directory, open, receiveText } = fixture(t);
  const source = receiveText(original);
  const ordinary = receiveText("Спасибо!");
  const second = receiveText("Это моя прогулка по району, а не экскурсия.");
  const initial = open();
  assert.equal(initial.list().pending.length, 3);
  const id = initial.start("synthetic", [source, second]);
  assert.equal(initial.start("synthetic", [second, source]), id);
  assert.equal(initial.start("synthetic", [source]), id);
  const skipped = initial.start("synthetic", [ordinary]);
  initial.dismiss(skipped, "Acknowledgement without travel knowledge.");
  assert.equal(initial.show(skipped).state, "completed");
  assert.equal(existsSync(directory), false);
  initial.close();

  const work = open();
  try {
    assert.equal(work.show(id).state, "in-progress");
    assert.equal(work.show(id).originals[0].text, original);
    const question = work.prepare(id, 0, "Что посоветуете после дождя?");
    assert.deepEqual(work.prepare(id, 0, "Что посоветуете после дождя?"), question);
    const answer = receiveText(`Ответ ${code(question.text)}\nЯ переношу прогулку на сухой день.`);
    assert.equal(work.record(id, answer).kind, "answer");
    const first = "# Прогулка в Тбилиси\n\nОт Метехи к баням. Эксперт переносит прогулку на сухой день.";
    assert.equal(work.draft(id, 0, first, []), 1);
    assert.equal(work.draft(id, 0, first, []), 1);
    const v1 = code(work.prepare(id, 1).text);
    const correction = receiveText(`Правка ${v1}\nНачинаю рядом с храмом, к храму подниматься не нужно.`);
    assert.equal(work.record(id, correction).kind, "correction");
    assert.throws(() => work.prepare(id, 1), /current, unconfirmed/);
    const body = "# Прогулка от Метехи к баням\n\nАвтор начинает рядом с храмом, без подъёма к нему. После дождя переносит прогулку на сухой день из-за скользкой брусчатки.";
    assert.equal(work.draft(id, 1, body, []), 2);
    const v2 = code(work.prepare(id, 2).text);
    assert.notEqual(v1, v2);
    assert.throws(() => work.record(id, receiveText(`Подтверждаю ${v1}`)), /not the current revision/);
    assert.throws(() => work.record(id, receiveText(`Подтверждаю ${v2}`, 55, undefined, 51)), /different/);
    assert.throws(() => work.record(id, receiveText(`Подтверждаю ${v2}`, 51, 1)), /stale/);
    assert.throws(() => work.record(id, receiveText(`Подтверждаю ${v2}\nНо я указала другой маршрут`)), /does not match/);
    assert.throws(() => work.save(id, 2), /Expert confirmation/);
    const review = receiveText(`Подтверждаю ${v2}`);
    assert.equal(work.record(id, review).kind, "confirmation");
    assert.equal(work.record(id, review).kind, "confirmation");
    assert.equal(work.show(id).state, "reviewed");
    const output = work.save(id, 2);
    const saved = readFileSync(output, "utf8");
    assert.ok(saved.startsWith(body));
    for (const reference of [source, second, answer, correction, review]) assert.ok(saved.includes(reference));
    assert.equal(work.save(id, 2), output);
    assert.equal(work.start("synthetic", [source]), id);
    assert.equal(work.draft(id, 1, body, []), 2);
    assert.equal(work.show(id).state, "completed");
    assert.equal(readFileSync(output, "utf8"), saved);

    cpSync(new URL("../src/", import.meta.url), join(root, "src"), { recursive: true });
    const result = spawnSync(process.execPath, [join(root, "src", "knowledge-cli.ts"), "show", id], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const restored = JSON.parse(result.stdout);
    assert.equal(restored.state, "completed");
    assert.equal(restored.drafts[0].body, first);
    assert.ok(restored.originals.some((item: { id: string }) => item.id === review));
    assert.equal(work.draft(id, 2, body + "\n\nУточнение для новой версии.", []), 3);
    assert.equal(readFileSync(output, "utf8"), saved);
    assert.throws(() => work.save(id, 3), /Expert confirmation/);
    const v3 = code(work.prepare(id, 3).text);
    work.record(id, receiveText(`Подтверждаю ${v3}`));
    assert.notEqual(work.save(id, 3), output);
    assert.equal(readFileSync(output, "utf8"), saved);
  } finally {
    work.close();
  }
});

test("rolls back partial grouping and recovers failed exports without overwriting files", (t) => {
  const { directory, open, receiveText } = fixture(t);
  const own = receiveText(original);
  const other = receiveText("Другой участник", 52);
  const work = open();
  const body = "# Маршрут\n\nРекомендация автора с условиями.";
  let id: string;
  try {
    assert.throws(() => work.start("synthetic", [own, other]), /different/);
    assert.equal(work.list().records.length, 0);
    assert.equal(work.list().pending.length, 2);
    id = work.start("synthetic", [own]);
    assert.throws(() => work.draft(id, 0, body, [other]), /different/);
    assert.equal(work.show(id).drafts.length, 0);
    assert.equal(work.draft(id, 0, body, []), 1);
    assert.throws(() => work.draft(id, 0, body + " Иная версия.", []), /not the current/);
    const reviewCode = code(work.prepare(id, 1).text);
    work.record(id, receiveText(`Подтверждаю ${reviewCode}`));
    const recordDirectory = join(directory, id);
    mkdirSync(directory);
    writeFileSync(recordDirectory, "Blocked directory");
    assert.throws(() => work.save(id, 1), /approval is recorded/);
    assert.equal(work.show(id).state, "completed");
    assert.equal(readFileSync(recordDirectory, "utf8"), "Blocked directory");
    rmSync(recordDirectory);
    mkdirSync(recordDirectory);
    writeFileSync(join(recordDirectory, "v1.md"), "Existing contents");
    assert.throws(() => work.save(id, 1), /differs and was preserved/);
    assert.equal(readFileSync(join(recordDirectory, "v1.md"), "utf8"), "Existing contents");
  } finally {
    work.close();
  }
  rmSync(join(directory, id, "v1.md"));
  const resumed = open();
  try {
    assert.ok(readFileSync(resumed.save(id, 1), "utf8").startsWith(body));
    assert.equal(resumed.show(id).originals[0].text, original);
  } finally {
    resumed.close();
  }
});
