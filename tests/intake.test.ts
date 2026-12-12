import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { poll, receive } from "../src/bot.ts";
import { openInbox } from "../src/inbox.ts";
import type { Submission } from "../src/inbox.ts";
import { telegramClient } from "../src/telegram.ts";

const userId = 5000000001;
const botId = 42;
const original = "  Поездка в Грузию 🏔️\nhttps://example.com/route\n";
const submissionId = `tg-${botId}-${userId}-3`;

const update = {
  update_id: 17,
  message: {
    message_id: 3,
    date: 1797062400,
    chat: { id: userId, type: "private" },
    from: { id: userId, is_bot: false },
    text: original,
  },
};

function testDatabase(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "hinki-intake-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "data", "inbox.sqlite");
}

test("stores the exact text and provenance, and keeps the original after reopening and replay", (t) => {
  const path = testDatabase(t);
  const inbox = openInbox(path);
  const intake = { botId, save: inbox.save };
  const preciseOriginal = `${original}a\u0000b`;
  const acknowledgment = receive({ ...update, message: { ...update.message, text: preciseOriginal } }, intake);
  assert.match(acknowledgment?.text ?? "", /Материал получен/);
  const first = inbox.get(submissionId);
  assert.ok(first);
  assert.equal(first.text, preciseOriginal);
  assert.equal(first.authorId, userId);
  assert.equal(first.botId, botId);
  assert.equal(first.chatId, userId);
  assert.equal(first.messageId, 3);
  assert.equal(first.sentAt, new Date(update.message.date * 1000).toISOString());
  assert.ok(Number.isFinite(Date.parse(String(first.receivedAt))));
  inbox.close();

  const restarted = openInbox(path);
  try {
    assert.deepEqual(receive({
      ...update, message: { ...update.message, text: "Changed on replay" },
    }, { ...intake, save: restarted.save }), acknowledgment);
    assert.deepEqual(restarted.get(submissionId), first);
    assert.equal(restarted.list().length, 1);
    assert.ok(!Object.hasOwn(restarted.list()[0], "text"));
  } finally {
    restarted.close();
  }
});

test("ignores bots, groups, callback queries, edits and invalid provenance", () => {
  const intake = { botId, save: () => assert.fail("Unexpected write") };
  const ignored = [
    { ...update, message: { ...update.message, from: { id: userId, is_bot: true } } },
    { ...update, message: { ...update.message, chat: { id: userId, type: "group" } } },
    { ...update, message: { ...update.message, date: Infinity } },
    { ...update, message: { ...update.message, message_id: 0 } },
    { update_id: 17, callback_query: { from: update.message.from, message: update.message } },
    { update_id: 17, edited_message: update.message },
    { update_id: 17, message: { text: original } },
    null,
  ];
  for (const event of ignored) assert.equal(receive(event, intake), undefined);
});

test("onboards and rejects empty, oversized and non-text inputs without writing", () => {
  const intake = { botId, save: () => assert.fail("Unexpected write") };
  const responses = [
    ["/start", /Привет/],
    ["/start d15ce0ffeeda7aba", /Привет/],
    [" \n ", /непустой текст/],
    ["a".repeat(4097), /4096/],
    [undefined, /только текст/],
    [123, /только текст/],
  ] as const;
  for (const [text, pattern] of responses) {
    assert.match(receive({ ...update, message: { ...update.message, text } }, intake)?.text ?? "", pattern);
  }

  const maxText = "a".repeat(4096);
  const save = (item: Submission) => assert.equal(item.text, maxText);
  assert.match(receive({ ...update, message: { ...update.message, text: maxText } }, {
    ...intake, save,
  })?.text ?? "", /Материал получен/);
});

test("polling leaves a failed write unconfirmed, then stores it before replying on redelivery", async (t) => {
  const path = testDatabase(t);
  openInbox(path).close();
  const unwritable = openInbox(path, true);
  const controller = new AbortController();
  const telegram = telegramClient("42:fixture");
  const calls: string[] = [];
  const ignored = { ...update, update_id: 16, message: { ...update.message, from: null } };
  t.mock.method(console, "error", () => controller.abort());
  t.mock.method(globalThis, "fetch", async (url: string, request: RequestInit) => {
    calls.push(new URL(url).pathname.split("/").at(-1) ?? "");
    assert.deepEqual(JSON.parse(String(request.body)), { timeout: 25, allowed_updates: ["message"] });
    return Response.json({ ok: true, result: [ignored, update] });
  });
  await poll(telegram, { botId, save: unwritable.save },
    AbortSignal.any([controller.signal, AbortSignal.timeout(1000)]));
  assert.deepEqual(calls, ["getUpdates"]);
  assert.deepEqual(unwritable.list(), []);
  unwritable.close();
  t.mock.restoreAll();

  const restarted = openInbox(path);
  const retry = new AbortController();
  const recoveredCalls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, request: RequestInit) => {
    const method = new URL(url).pathname.split("/").at(-1) ?? "";
    const body = JSON.parse(String(request.body));
    recoveredCalls.push(method);
    if (method === "sendMessage") {
      const reader = openInbox(path, true);
      try {
        assert.equal(reader.get(submissionId)?.text, original);
      } finally {
        reader.close();
      }
      assert.equal(body.chat_id, userId);
      assert.match(body.text, /Материал получен/);
      return Response.json({ ok: true, result: {} });
    }
    if (recoveredCalls.length === 1) {
      assert.equal(body.offset, undefined);
      return Response.json({ ok: true, result: [ignored, update] });
    }
    assert.equal(body.offset, 18);
    retry.abort();
    return Response.json({ ok: true, result: [] });
  });
  try {
    await poll(telegram, { botId, save: restarted.save },
      AbortSignal.any([retry.signal, AbortSignal.timeout(1000)]));
    assert.deepEqual(recoveredCalls, ["getUpdates", "sendMessage", "getUpdates"]);
    assert.equal(restarted.list().length, 1);
  } finally {
    restarted.close();
  }
});

test("the founder can list and read an item in a separate process without a bot", (t) => {
  const path = testDatabase(t);
  const root = dirname(dirname(path));
  cpSync(new URL("../src/", import.meta.url), join(root, "src"), { recursive: true });
  const cli = join(root, "src", "inbox-cli.ts");
  const inbox = openInbox(path);
  try {
    receive(update, { botId, save: inbox.save });
  } finally {
    inbox.close();
  }

  const list = spawnSync(process.execPath, [cli, "list"], { encoding: "utf8" });
  assert.equal(list.status, 0, list.stderr);
  const [item, ...others] = JSON.parse(list.stdout);
  assert.equal(others.length, 0);
  assert.equal(item.id, submissionId);
  assert.ok(!Object.hasOwn(item, "text"));

  const shown = spawnSync(process.execPath, [cli, "show", submissionId], { encoding: "utf8" });
  assert.equal(shown.status, 0, shown.stderr);
  assert.equal(JSON.parse(shown.stdout).text, original);
});
