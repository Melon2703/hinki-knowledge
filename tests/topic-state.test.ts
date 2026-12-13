import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { receive } from "../src/bot.ts";
import { openInbox } from "../src/inbox.ts";
import { pollTopicIntake } from "../src/topic-bot.ts";
import { openTopicState } from "../src/topic-state.ts";
import { privateTopicUpdate, telegramClient } from "../src/telegram.ts";

const botId = 42;
const user = 5_000_000_001;
const other = user + 1;
const date = 1_797_062_400;
const signal = () => AbortSignal.timeout(2000);
const original = "  Синтетическая поездка 🏔️\nhttps://example.test/route\u0000 конец  ";
const fixture = (id: number, threadId?: number, extra: Record<string, unknown> = {}) => ({
  update_id: id + 100,
  message: {
    message_id: id, date, from: { id: user, is_bot: false }, chat: { id: user, type: "private" },
    text: original,
    ...(threadId === undefined ? {} : { message_thread_id: threadId, is_topic_message: true }),
    ...extra,
  },
});

function setup(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "hinki-topic-"));
  const states = new Set<ReturnType<typeof openTopicState>>();
  t.after(() => {
    for (const state of states) state.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const path = join(directory, "topics.sqlite");
  const grants = new Map([[user, { classification: "authorized-test" as const, id: "fixture-grant", from: date * 1000 }]]);
  let time = (date + 100) * 1000;
  const open = () => {
    const state = openTopicState(path, { botId, grantFor: (id) => grants.get(id), now: () => time });
    states.add(state);
    return { ...state, close() {
      if (states.delete(state)) state.close();
    } };
  };
  return { path, grants, open, advance: (milliseconds: number) => { time += milliseconds; } };
}

function accept(state: ReturnType<typeof openTopicState>, update: ReturnType<typeof fixture>) {
  const event = privateTopicUpdate(update);
  assert.ok(event?.kind === "message" || event?.kind === "service");
  return state.accept(event);
}

function finish(state: ReturnType<typeof openTopicState>, turnId: string, threadId: string, chunks = ["Синтетический ответ"]) {
  state.finalizeTurn(turnId, { revision: "fixture-revision", runtimeKey: "runtime-fixture-v1", threadId, chunks });
}

function requestBody(request: RequestInit) {
  return JSON.parse(String(request.body)) as Record<string, unknown>;
}

test("topic polling retains exact ordered originals and scoped reply metadata before acknowledging offsets", async (t) => {
  const { open, path } = setup(t);
  const state = open();
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const stop = new AbortController();
  const labeledA = fixture(10, 10, { text: undefined, forum_topic_created: { name: "Синтетика A" } });
  const labeledB = fixture(20, 20, { text: undefined, forum_topic_created: { name: "Синтетика B" } });
  const a = fixture(30, 10);
  const b = fixture(31, 20, { reply_to_message: {
    ...labeledB.message, message_id: 29, from: { id: botId, is_bot: true },
  } });
  const general = fixture(32);
  const reply = fixture(33, 10, { reply_to_message: a.message });
  const duplicatedUpdate = { ...fixture(80, 20), update_id: a.update_id };
  const duplicatedMessage = { ...fixture(30, 20, { text: "duplicate" }), update_id: 191 };
  const malformed = fixture(92, undefined, { is_topic_message: true, text: "MALFORMED_CANARY" });
  const invalidNumericRoute = fixture(93, 0, { is_topic_message: false, text: "BAD_THREAD_CANARY" });
  const unauthorized = fixture(94, 10, {
    from: { id: other, is_bot: false }, chat: { id: other, type: "private" }, text: "UNAUTHORIZED_CANARY",
  });
  const spoofed = fixture(95, 10, { from: { id: user, is_bot: true } });
  const mismatched = fixture(96, 10, { from: { id: user, is_bot: false }, chat: { id: other, type: "private" } });
  const group = fixture(97, 10, { chat: { id: user, type: "group" } });
  const predatesGrant = fixture(98, 10, { date: date - 1, text: "PRE_GRANT_CANARY" });
  const start = fixture(99, 20, { text: "/start FIXTURE_ARGUMENT" });
  const attachment = fixture(100, 10, { text: undefined, photo: [] });
  const edit = { update_id: 201, edited_message: { ...a.message, edit_date: date + 2, text: "FIXTURE_EDIT" } };
  const parsedEdit = privateTopicUpdate(edit);
  assert.equal(parsedEdit?.kind, "edit");
  assert.equal(parsedEdit.editDate, date + 2);
  const errors = t.mock.method(console, "error", () => undefined);
  const calls: Record<string, unknown>[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, request: RequestInit) => {
    const body = requestBody(request);
    calls.push(body);
    if (calls.length === 1) {
      assert.match(url, /getUpdates$/);
      return Response.json({ ok: true, result: [labeledA, labeledB, a, b, general, reply,
        duplicatedUpdate, duplicatedMessage, malformed, invalidNumericRoute, unauthorized, spoofed,
        mismatched, group, predatesGrant, start, attachment, edit] });
    }
    if (url.endsWith("/sendMessage")) {
      assert.deepEqual(state.pendingTurns().map(({ id }) => id), [30, 31, 32, 33].map((id) => `tg-${botId}-${user}-${id}`));
      return Response.json({ ok: true, result: { message_id: 250, chat: a.message.chat,
        message_thread_id: body.message_thread_id, is_topic_message: true } });
    }
    assert.equal(body.offset, 202);
    // A new SQLite connection sees committed originals before Telegram discards the updates.
    const reader = openInbox(path, true);
    try {
      assert.equal(reader.list().length, 4);
      assert.equal(reader.get(`tg-${botId}-${user}-30`)?.text, original);
    } finally {
      reader.close();
    }
    stop.abort();
    return Response.json({ ok: true, result: [] });
  });

  await pollTopicIntake(telegramClient("42:synthetic"), state, AbortSignal.any([stop.signal, signal()]));
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.slice(1, 3).map((body) => body.message_thread_id), [20, 10]);
  assert.match(String(calls[1].text), /Создайте тему/);
  assert.match(String(calls[2].text), /только текст/);
  assert.equal(errors.mock.callCount(), 2);
  assert.doesNotMatch(JSON.stringify(errors.mock.calls.map((call) => call.arguments)), /CANARY/);
  const turns = state.pendingTurns();
  assert.deepEqual(turns.map(({ topicId }) => state.topic(topicId)?.topicKey), ["thread:10", "thread:20", "default", "thread:10"]);
  assert.equal(state.turnInputs(turns[0].id)[0].updateId, a.update_id);
  assert.equal(state.turnInputs(turns[0].id)[0].isTopicMessage, true);
  assert.deepEqual(state.turnInputs(turns[1].id)[0].replyTo,
    { chatId: user, threadId: 20, messageId: 29, senderId: botId, isBot: true });
  assert.deepEqual(state.turnInputs(turns[3].id)[0].replyTo,
    { chatId: user, threadId: 10, messageId: 30, senderId: user, isBot: false });
  assert.equal(receive(a, { botId, save: () => assert.fail("Explicit topic reached the legacy inbox") }), undefined);
});

test("a failed turn enqueue rolls back its original and leaves the update unconfirmed for replay", async (t) => {
  const { open, path } = setup(t);
  const state = open();
  const db = new DatabaseSync(path);
  t.after(() => db.close());
  db.exec(`CREATE TRIGGER fail_enqueue BEFORE INSERT ON topic_turn_inputs
    BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END;`);
  const stop = new AbortController();
  const log = t.mock.method(console, "error", () => stop.abort());
  const update = fixture(30, 10);
  const fetchMock = t.mock.method(globalThis, "fetch", async (url: string, request: RequestInit) => {
    assert.match(url, /getUpdates$/);
    assert.equal(requestBody(request).offset, undefined);
    return Response.json({ ok: true, result: [update] });
  });
  await pollTopicIntake(telegramClient("42:synthetic"), state, AbortSignal.any([stop.signal, signal()]));
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal(log.mock.callCount(), 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM submissions").get()?.n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM topic_updates").get()?.n, 0);
  assert.deepEqual(state.pendingTurns(), []);
  db.exec("DROP TRIGGER fail_enqueue");
  state.close();
  assert.equal(accept(open(), update), `tg-${botId}-${user}-30`);
});

test("native sessions survive restart, rename and inactivity and remain isolated by route, runtime and grant", (t) => {
  const { open, grants, advance } = setup(t);
  const state = open();
  const a = accept(state, fixture(30, 10))!;
  const b = accept(state, fixture(31, 20))!;
  const general = accept(state, fixture(32))!;
  const [turnA, turnB, turnDefault] = state.pendingTurns();
  const topicA = turnA.topicId;
  finish(state, a, "fixture-native-A");
  assert.throws(() => finish(state, b, "fixture-native-A"), /another topic or runtime/);
  finish(state, b, "fixture-native-B");
  finish(state, general, "fixture-native-default");
  finish(state, a, "fixture-native-A"); // Same result after an uncertain finalize call.
  assert.throws(() => finish(state, a, "fixture-native-A", ["изменённый ответ"]), /conflicts/);
  state.close();

  const reopened = open();
  const runtimeKey = "runtime-fixture-v1";
  accept(reopened, fixture(40, 10, { text: undefined, forum_topic_edited: { name: "Синтетика A, новое название" } }));
  accept(reopened, fixture(10, 10, { text: undefined, forum_topic_created: { name: "Предыдущее название" } }));
  assert.equal(reopened.topic(topicA)?.label, "Синтетика A, новое название");
  const gap = 30 * 86_400;
  advance(gap * 1000);
  const next = accept(reopened, { ...fixture(41, 10, { date: date + gap }), update_id: 130 });
  assert.ok(next);
  assert.deepEqual(reopened.pendingTurns().map(({ id, topicId }) => [id, topicId]), [[next, topicA]]);
  const session = reopened.session(topicA, runtimeKey);
  assert.ok(session);
  assert.deepEqual({ ...session }, { threadId: "fixture-native-A", runtimeKey, lastTurnId: a });
  assert.equal(reopened.session(turnB.topicId, runtimeKey)?.threadId, "fixture-native-B");
  assert.equal(reopened.session(turnDefault.topicId, runtimeKey)?.threadId, "fixture-native-default");
  assert.equal(reopened.session(topicA, "runtime-fixture-v2"), undefined);
  assert.equal(reopened.turnInputs(a)[0].source.text, original);

  grants.delete(user);
  assert.deepEqual(reopened.pendingTurns(), []);
  assert.deepEqual(reopened.turnInputs(a), []);
  assert.equal(reopened.session(topicA, runtimeKey), undefined);
  assert.throws(() => finish(reopened, next, "fixture-native-A"), /access/);

  grants.set(user, { classification: "authorized-test", id: "replacement-grant", from: (date + gap) * 1000 });
  grants.set(other, { classification: "authorized-test", id: "replacement-grant", from: date * 1000 });
  assert.equal(accept(reopened, fixture(30, 10)), undefined);
  accept(reopened, fixture(42, 10, { date: date + gap }));
  const otherAccount = fixture(42, 10, {
    date: date + gap, from: { id: other, is_bot: false }, chat: { id: other, type: "private" },
  });
  assert.equal(accept(reopened, otherAccount), undefined);
  assert.ok(accept(reopened, { ...otherAccount, update_id: 400 }));
  const replacement = reopened.pendingTurns();
  assert.equal(replacement.length, 2);
  assert.notEqual(replacement[0].topicId, replacement[1].topicId);
  assert.ok(replacement.every(({ topicId }) => topicId !== topicA && !reopened.session(topicId, runtimeKey)));
});

test("outbox restarts with exact destinations, preserves chunk order, and never falls back after topic loss", async (t) => {
  const { open, path } = setup(t);
  const state = open();
  const a = accept(state, fixture(30, 10))!;
  const b = accept(state, fixture(31, 20))!;
  const general = accept(state, fixture(32))!;
  finish(state, a, "fixture-A", ["Задание A, часть 1", "Задание A, часть 2"]);
  finish(state, b, "fixture-B", ["Задание B\u0000", "Часть 2 🏔️"]);
  finish(state, general, "fixture-default");
  state.close();

  const calls: Record<string, unknown>[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, request: RequestInit) => {
    const body = requestBody(request);
    assert.equal(body.chat_id, user);
    calls.push(body);
    if (url.endsWith("/sendChatAction")) return Response.json({ ok: true, result: true });
    if (body.message_thread_id === 10) return Response.json({ ok: false, error_code: 400 }, { status: 400 });
    return Response.json({ ok: true, result: {
      message_id: 500 + calls.length, chat: { id: user, type: "private" }, message_thread_id: body.message_thread_id,
    } });
  });

  const resumed = open();
  const telegram = telegramClient("42:synthetic");
  await telegram.typeInTopic({ chatId: user, threadId: 20 }, signal());
  await telegram.typeInTopic({ chatId: user, threadId: null }, signal());
  for (let i = 0; i < 4; i++) assert.equal(await resumed.deliverNext(telegram, signal()), true);
  assert.equal(await resumed.deliverNext(telegram, signal()), false);
  assert.deepEqual(calls.map((body) => body.message_thread_id), [20, undefined, 10, 20, 20, undefined]);
  assert.deepEqual(calls.slice(2).map((body) => body.text), [
    "Задание A, часть 1", "Задание B\u0000", "Часть 2 🏔️", "Синтетический ответ",
  ]);
  assert.equal(Object.hasOwn(calls.at(-1)!, "message_thread_id"), false);
  const reader = new DatabaseSync(path, { readOnly: true });
  t.after(() => reader.close());
  assert.deepEqual(reader.prepare("SELECT state, messageId FROM topic_outbox ORDER BY rowid").all()
    .map(({ state, messageId }) => [state, messageId]), [["failed", null], ["pending", null],
    ["sent", 504], ["sent", 505], ["sent", 506]]);
  assert.equal(reader.prepare("SELECT errorCode FROM topic_outbox WHERE state = 'failed'").get()?.errorCode, 400);
});

test("outbox records uncertain delivery, keeps the same route on retry, and rechecks the grant", async (t) => {
  const { open, advance, grants, path } = setup(t);
  const state = open();
  const a = accept(state, fixture(30, 10))!;
  finish(state, a, "fixture-A");
  const calls: Record<string, unknown>[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, request: RequestInit) => {
    calls.push(requestBody(request));
    if (calls.length === 1) return Response.json({ ok: true, result: {
      message_id: 501, chat: { id: user, type: "private" }, message_thread_id: 20,
    } });
    if (calls.length === 2) return Response.json({ ok: false, error_code: 429,
      parameters: { retry_after: 20 } }, { status: 429 });
    return Response.json({ ok: true, result: { message_id: 502, chat: { id: user, type: "private" }, message_thread_id: 10 } });
  });
  const telegram = telegramClient("42:synthetic");
  assert.equal(await state.deliverNext(telegram, signal()), true);
  assert.equal(await state.deliverNext(telegram, signal()), false);
  state.close();
  advance(5000);
  const resumed = open();
  assert.equal(await resumed.deliverNext(telegram, signal()), true);
  advance(19_000);
  assert.equal(await resumed.deliverNext(telegram, signal()), false);

  const grant = grants.get(user)!;
  grants.delete(user);
  advance(1000);
  assert.equal(await resumed.deliverNext(telegram, signal()), false);
  grants.set(user, grant);
  assert.equal(await resumed.deliverNext(telegram, signal()), true);
  assert.deepEqual(calls.map((body) => body.message_thread_id), [10, 10, 10]);
  const reader = new DatabaseSync(path, { readOnly: true });
  t.after(() => reader.close());
  assert.deepEqual(Object.values(reader.prepare("SELECT state, uncertain, attempts, messageId FROM topic_outbox").get()!),
    ["sent", 1, 3, 502]);
});

test("topic startup refuses a legacy inbox and transport rejects invalid destinations before sending", async (t) => {
  const { path } = setup(t);
  const legacy = openInbox(path);
  t.after(() => legacy.close());
  assert.throws(() => openTopicState(path, { botId, grantFor: () => undefined }), /dedicated database/);
  assert.deepEqual(legacy.list(), []);
  const fetchMock = t.mock.method(globalThis, "fetch", () => assert.fail("Invalid route reached Telegram"));
  const telegram = telegramClient("42:synthetic");
  await assert.rejects(telegram.replyToTopic({ chatId: user, threadId: 0 }, "синтетика", signal()), /Invalid Telegram destination/);
  assert.equal(fetchMock.mock.callCount(), 0);
});
