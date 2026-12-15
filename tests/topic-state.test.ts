import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { once } from "node:events";
import { Worker } from "node:worker_threads";
import type { TestContext } from "node:test";
import { receive } from "../src/bot.ts";
import { openInbox } from "../src/inbox.ts";
import { pollTopicIntake } from "../src/topic-bot.ts";
import { openTopicState } from "../src/topic-state.ts";
import { MediaSizeError, privateTopicUpdate, telegramClient } from "../src/telegram.ts";
import type { InlineKeyboard } from "../src/telegram.ts";
import { clearTopicProgress, topicProgress } from "../src/topic-progress.ts";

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

function setup(t: TestContext, batching = { quietMs: 0, capMs: 0 }) {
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
    const state = openTopicState(path, { botId, batching, grantFor: (id) => grants.get(id), now: () => time });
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
  const forwarded = { type: "hidden_user", date: date - 60, sender_user_name: "Синтетический автор" };
  const b = fixture(31, 20, { forward_origin: forwarded, reply_to_message: {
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
      assert.equal(reader.list().length, 5);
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
  assert.deepEqual(turns.map(({ topicId }) => state.topic(topicId)?.topicKey), ["thread:10", "thread:20", "default", "thread:10", "thread:10"]);
  assert.deepEqual(calls[0].allowed_updates, ["message", "edited_message", "callback_query"]);
  const editInput = state.turnInputs(turns[4].id)[0];
  assert.equal(editInput.source.text, "FIXTURE_EDIT");
  assert.equal(editInput.editedFrom, turns[0].id);
  assert.equal(editInput.editDate, date + 2);
  assert.equal(state.accept(parsedEdit), undefined);
  assert.equal(state.turnInputs(turns[0].id)[0].updateId, a.update_id);
  assert.equal(state.turnInputs(turns[0].id)[0].isTopicMessage, true);
  assert.deepEqual(state.turnInputs(turns[1].id)[0].forwarded, forwarded);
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

test("batch cap, topic control, and a replacement grant bound durable membership", (t) => {
  const { open, advance, grants } = setup(t, { quietMs: 4_000, capMs: 15_000 });
  const state = open();
  const ids = [accept(state, fixture(30, 10))];
  for (const id of [31, 32, 33, 34]) {
    advance(3_000);
    ids.push(accept(state, fixture(id, 10)));
  }
  advance(2_999);
  assert.equal(state.lockNextBatch(state.topic), undefined);
  advance(1);
  const capped = state.lockNextBatch(state.topic)!;
  assert.deepEqual(state.turnInputs(capped.id).map(({ source }) => source.id), ids);
  finish(state, capped.id, "cap-thread");

  const before = accept(state, fixture(40, 20));
  const boundary = privateTopicUpdate(fixture(41, undefined, { text: "/start" }));
  assert.ok(boundary?.kind === "message");
  assert.equal(state.control(boundary), true);
  assert.equal(state.control(boundary), false);
  const after = accept(state, fixture(42, 20));
  const controlBatch = state.lockNextBatch(state.topic)!;
  assert.equal(controlBatch.id, before);
  assert.deepEqual(state.turnInputs(controlBatch.id).map(({ source }) => source.id), [before]);
  const previous = grants.get(user)!;
  grants.set(user, { ...previous, id: "replacement-grant" });
  const replacement = accept(state, fixture(43, 20))!;
  advance(4_000);
  assert.equal(state.lockNextBatch(state.topic)?.id, replacement);
  assert.deepEqual(state.turnInputs(replacement).map(({ source }) => source.id), [replacement]);
  assert.deepEqual(state.turnInputs(after!), []);
});

test("invites use getMe, allow a single concurrent claimant, and retain only the digest", async (t) => {
  const { open, path } = setup(t);
  const state = open();
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.match(url, /\/getMe$/);
    return Response.json({ ok: true, result: { id: botId, is_bot: true, username: "disposable_hinki_bot" } });
  });
  const identity = await telegramClient("42:synthetic").getMe(signal());
  assert.equal(identity.id, botId);
  const invite = state.enrollment.create(identity.username);
  const link = new URL(invite.link);
  assert.equal(link.pathname, "/disposable_hinki_bot");
  const token = link.searchParams.get("start")!;
  assert.equal(token.length, 38);
  const sync = new Int32Array(new SharedArrayBuffer(4));
  const moduleUrl = new URL("../src/topic-state.ts", import.meta.url).href;
  const workers = [other, other + 1].map((account) => new Worker(`
    import { parentPort, workerData } from "node:worker_threads";
    import { openTopicState } from ${JSON.stringify(moduleUrl)};
    const { account, botId, path, sync, token, date } = workerData;
    const state = openTopicState(path, { botId, grantFor: () => undefined, now: () => (date + 100) * 1000 });
    Atomics.add(sync, 0, 1);
    Atomics.notify(sync, 0);
    while (Atomics.load(sync, 0) < 2) Atomics.wait(sync, 0, 1, 5000);
    const response = state.enrollment.command({
      authorId: account, chatId: account, messageId: 1, updateId: account, date,
    }, "/start " + token);
    parentPort.postMessage(Boolean(response?.prompt));
    state.close();
  `, { eval: true, workerData: { account, botId, path, sync, token, date } }));
  t.after(() => Promise.all(workers.map((worker) => worker.terminate())));
  const results = await Promise.all(workers.map(async (worker) => (await once(worker, "message"))[0]));
  assert.equal(results.filter(Boolean).length, 1);
  const [enrolled] = state.enrollment.list();
  assert.equal(enrolled.status, "enrolled");
  assert.equal(enrolled.role, "expert");
  assert.equal(enrolled.authorId, results[0] ? other : other + 1);
  assert.equal(enrolled.consents, 0);
  assert.equal(JSON.stringify(enrolled).includes(token), false);
  const reader = new DatabaseSync(path, { readOnly: true });
  t.after(() => reader.close());
  const stored = reader.prepare("SELECT * FROM topic_invites").get();
  assert.equal(String(stored?.digest).length, 64);
  assert.equal(JSON.stringify(stored).includes(token), false);
  assert.equal(state.enrollment.revokeAccess(invite.id), true);
  assert.equal(state.enrollment.revokeAccess(invite.id), false);
  const replacement = state.enrollment.create(identity.username);
  const replacementToken = new URL(replacement.link).searchParams.get("start")!;
  const result = state.enrollment.command({
    authorId: other, chatId: other, date, messageId: 5, updateId: 5,
  }, "/start " + replacementToken);
  assert.ok(result?.prompt);
  assert.equal(state.enrollment.list()[1].status, "enrolled");
});

test("pending enrollment and separate versioned consents stay outside the archive and queue", async (t) => {
  const { open, path, advance } = setup(t);
  const state = open();
  const expired = state.enrollment.create("disposable_hinki_bot");
  advance(48 * 60 * 60_000);
  const revoked = state.enrollment.create("disposable_hinki_bot");
  assert.equal(state.enrollment.revoke(revoked.id), true);
  const invite = state.enrollment.create("disposable_hinki_bot");
  const start = (link: string) => "/start " + new URL(link).searchParams.get("start");
  const pending = (id: number, text: string, lane = 10) => fixture(id, lane, {
    chat: { id: other, type: "private" }, from: { id: other, is_bot: false }, text,
  });
  const stop = new AbortController();
  const notices: { chatId: number; text: string }[] = [];
  const batches = [
    [pending(9, "DO_NOT_ARCHIVE"), pending(10, start(expired.link)), pending(11, start(revoked.link)),
      pending(12, "/start malformed")],
    [pending(20, start(invite.link)), pending(20, start(invite.link)),
      fixture(21, 10, { text: invite.link }), pending(22, "STILL_PENDING")],
    [pending(23, "/consent_cloud_v2"), pending(26, "/consent_sources_v2")],
    [pending(31, "/consent_cloud_v2"), pending(33, "NEVER_SEND_TO_CODEX"), pending(34, "/start"),
      pending(35, "/consent_sources_v2"), pending(36, "/start")],
    Array.from({ length: 7 }, (_, index) => pending(40 + index, "/start malformed")),
  ];
  await pollTopicIntake({
    async getUpdates() {
      const batch = batches.shift();
      advance(60_000);
      if (!batch) stop.abort();
      return batch ?? [];
    },
    async replyToTopic(route, text) {
      assert.equal(route.threadId, 10);
      notices.push({ chatId: route.chatId, text });
      return [15, 16, 17, 24, 25, 27, 30, 32, 37, 38][notices.length - 1] ?? 100 + notices.length;
    },
  }, state, AbortSignal.any([stop.signal, signal()]));
  assert.equal(new Set(notices.slice(0, 3).map(({ text }) => text)).size, 1);
  assert.equal(notices.every(({ chatId, text }) => chatId === other && !text.includes("?start=")), true);
  assert.ok(notices.some(({ text }) => text.includes("/consent_sources_v2")));
  assert.ok(notices.some(({ text }) => text.includes("/consent_cloud_v2")));
  assert.ok(notices.some(({ text }) => text.includes("Согласия сохранены")));
  assert.equal(notices.length, 11 + 5);
  assert.equal(state.access(other, other), undefined);
  assert.equal(state.pendingTurns().length, 0);
  const reader = new DatabaseSync(path, { readOnly: true });
  t.after(() => reader.close());
  assert.equal(reader.prepare("SELECT count(*) AS n FROM submissions").get()?.n, 0);
  const evidence = reader.prepare("SELECT command, messageId, promptMessageId FROM topic_consents ORDER BY rowid").all();
  assert.deepEqual(evidence.map((row) => [row.command, row.messageId, row.promptMessageId]), [
    ["/consent_sources_v2", 26, 24], ["/consent_cloud_v2", 31, 30],
  ]);
  assert.deepEqual(state.enrollment.list().map(({ status, consents }) => [status, consents]),
    [["expired", 0], ["revoked", 0], ["enrolled", 2]]);
});

test("native consent cards bind actions to the delivered bot message and persist before callback acknowledgment", async (t) => {
  const { open, path } = setup(t);
  const owner = open();
  const activeAt = date + 100;
  const state = openTopicState(path, {
    botId, grantFor: () => undefined, expertProcessing: true, now: () => activeAt * 1000,
  });
  t.after(() => state.close());
  let inviteId = "";
  const stop = new AbortController();
  const reader = new DatabaseSync(path, { readOnly: true });
  t.after(() => reader.close());
  const cards: { id: number; text: string; keyboard: InlineKeyboard }[] = [];
  const acks: string[] = [];
  const removed: number[] = [];
  let persistedAtAck: unknown;
  const ticket = (index: number, action: string, update: number, overrides: Record<string, unknown> = {}) => {
    const shown = cards[index];
    const data = shown.keyboard.inline_keyboard.flat().find((button) => button.callback_data.endsWith(":" + action))!.callback_data;
    return { update_id: update, callback_query: { id: String(update), from: { id: other, is_bot: false }, data,
      message: { message_id: shown.id, date, message_thread_id: 10, chat: { type: "private", id: other },
        from: { id: botId, is_bot: true }, ...overrides } } };
  };
  const contributorMessage = (id: number) => fixture(id, 10, {
    date: activeAt, chat: { id: other, type: "private" }, from: { id: other, is_bot: false },
  });
  let poll = 0;
  await pollTopicIntake({
    async getUpdates() {
      switch (poll++) {
        case 0: {
          const invite = owner.enrollment.create("disposable_hinki_bot", true);
          inviteId = invite.id;
          const token = new URL(invite.link).searchParams.get("start");
          return [fixture(20, 10, { text: "/start " + token, chat: { id: other, type: "private" },
            from: { id: other, is_bot: false } })];
        }
        case 1: return [ticket(0, "yes", 121, { message_thread_id: 11 }),
          ticket(0, "yes", 122, { from: { id: 99, is_bot: true } }),
          ticket(0, "yes", 123, { chat: { id: user, type: "private" } }), ticket(0, "yes", 124)];
        case 2: return [ticket(0, "no", 125), contributorMessage(25), ticket(1, "yes", 126)];
        case 3: return [ticket(2, "no", 127)];
        case 4:
          assert.equal(state.access(other, other), inviteId);
          assert.equal(state.enrollment.webConsentCommand(inviteId), undefined);
          return [ticket(3, "web", 128)];
        case 5: return [ticket(4, "yes", 129)];
        case 6:
          assert.equal(state.enrollment.webConsentCommand(inviteId), "/consent_web_v1");
          return [ticket(5, "web", 130)];
        case 7: return [ticket(6, "no", 131)];
        case 8: return [ticket(7, "status", 132), contributorMessage(33)];
        default: stop.abort(); return [];
      }
    },
    async replyToTopic(route, text, _abort, options) {
      assert.deepEqual(route, { chatId: other, threadId: 10 });
      assert.ok(options?.keyboard);
      assert.doesNotMatch(text, /\/consent_\w+_v\d+|hinki_[a-zA-Z0-9_-]{32}/);
      const id = 500 + cards.length;
      cards.push({ id, text, keyboard: options.keyboard });
      return id;
    },
    async answerCallback(id, text) {
      acks.push(text);
      if (id === "126") {
        assert.equal(reader.prepare("SELECT inviteId, consentUpdateId FROM topic_activation").get()?.inviteId, inviteId);
        assert.equal(reader.prepare("SELECT consentUpdateId FROM topic_activation").get()?.consentUpdateId, 126);
      }
      if (id === "124") {
        persistedAtAck = reader.prepare("SELECT decision, terms, messageId FROM topic_enrollment_cards WHERE updateId = 124").get();
      }
    },
    async removeButtons(_chatId, id) { removed.push(id); },
  }, state, AbortSignal.any([stop.signal, signal()]));
  assert.equal(acks.filter((ack) => ack.includes("недоступна")).length, 4);
  assert.equal(removed.length, 7);
  assert.match(acks.at(-1) ?? "", /В этой теме/);
  assert.ok(persistedAtAck && typeof persistedAtAck === "object");
  assert.equal((persistedAtAck as { decision: string }).decision, "accept");
  assert.equal((persistedAtAck as { messageId: number }).messageId, cards[0].id);
  assert.match(String((persistedAtAck as { terms: string }).terms), /сохранять присланные/);
  assert.equal(state.enrollment.webConsentCommand(inviteId), undefined);
  assert.equal(state.enrollment.activeGrant(other)?.id, inviteId);
  assert.match(cards[2].text, /Доступ открыт[\s\S]*не может проверить каждый/);
  assert.deepEqual(reader.prepare(`SELECT decision FROM topic_enrollment_cards
    WHERE screen = '/consent_web_v1' AND decision IS NOT NULL ORDER BY rowid`).all().map((row) => row.decision),
  ["decline", "accept", "decline"]);
  assert.equal(state.pendingTurns().length, 1);
  assert.deepEqual(reader.prepare("SELECT messageId FROM submissions").all().map((row) => row.messageId), [33]);
});

test("temporary progress is routed, throttled, ignores a stale turn and clears durable handles", async (t) => {
  const { open, grants, advance } = setup(t, { quietMs: 4_000, capMs: 15_000 });
  const state = open();
  const a = accept(state, fixture(201, 11))!;
  const b = accept(state, fixture(202, 22))!;
  const heads = state.progressHeads();
  let now = 0;
  const calls: unknown[][] = [];
  const transport = {
    async replyToTopic(route: { threadId: number | null }, text: string, _signal: AbortSignal, options?: { silent?: boolean }) {
      calls.push(["send", route.threadId, text, options?.silent]);
      return 500 + route.threadId!;
    },
    async editProgress(_chat: number, id: number, text: string) { calls.push(["edit", id, text]); },
    async deleteProgress(_chat: number, id: number) { calls.push(["delete", id]); },
    async typeInTopic() { assert.fail("Typing fallback is unnecessary."); },
  };
  const update = topicProgress(transport, state, () => now);
  await update(undefined, signal());
  await update(undefined, signal());
  assert.deepEqual(calls, [["send", 11, "Сообщение получено…", true], ["send", 22, "Сообщение получено…", true]]);
  const active = { topicId: heads[0].topicId, turnId: a, phase: "voice" as const };
  await update(active, signal());
  assert.equal(calls.length, 2);
  advance(3_000);
  now += 3_000;
  await update({ ...active, turnId: b }, signal());
  await update(active, signal());
  assert.deepEqual(calls.at(-1), ["edit", 522, "Сообщение в очереди…"]);
  now += 2_000;
  await update(active, signal());
  assert.deepEqual(calls.at(-1), ["edit", 511, "Расшифровываю аудио…"]);
  finish(state, a, "thread-a");
  now += 2_000;
  await update(active, signal());
  assert.deepEqual(calls.at(-1), ["delete", 511]);
  grants.delete(user);
  await clearTopicProgress({ ...transport, async deleteProgress() { throw new Error("Network unavailable"); } }, open());
  assert.equal(state.progressMessages()[0]?.messageId, 522);
  await clearTopicProgress(transport, open());
  assert.deepEqual(calls.at(-1), ["delete", 522]);
  assert.deepEqual(state.progressMessages(), []);
});

test("expert invite approval, required consent, and the release switch independently gate processing", (t) => {
  const { open, path } = setup(t);
  const owner = open();
  const now = (date + 200) * 1000 + 500;
  const serviceOptions = { botId, grantFor: () => undefined, now: () => now, expertProcessing: true };
  const state = openTopicState(path, serviceOptions);
  const offline = openTopicState(path, { ...serviceOptions, now: () => now + 60_000, expertProcessing: false });
  t.after(() => { state.close(); offline.close(); });
  const command = (messageId: number, text: string) => state.enrollment.command({
    authorId: other, chatId: other, date, messageId, updateId: messageId,
  }, text);
  function acceptRequired(link: string, firstId: number) {
    const first = command(firstId, "/start " + new URL(link).searchParams.get("start"));
    assert.ok(first?.prompt);
    assert.equal(state.access(other, other), undefined);
    state.enrollment.notePrompt(other, other, 10, first.prompt, firstId + 1);
    const next = command(firstId + 2, "/consent_sources_v2");
    assert.ok(next?.prompt);
    assert.equal(state.access(other, other), undefined);
    state.enrollment.notePrompt(other, other, 10, next.prompt, firstId + 3);
    command(firstId + 4, "/consent_cloud_v2");
  }

  const legacy = owner.enrollment.create("disposable_hinki_bot");
  acceptRequired(legacy.link, 1);
  assert.equal(state.enrollment.activation(), undefined);
  assert.equal(state.access(other, other), undefined);
  assert.throws(() => owner.enrollment.create("disposable_hinki_bot", true), /already has an invite or enrollment/);
  assert.equal(owner.enrollment.revokeAccess(legacy.id), true);

  const invite = owner.enrollment.create("disposable_hinki_bot", true);
  assert.throws(() => state.enrollment.create("disposable_hinki_bot", true), /already has an invite or enrollment/);
  // Let the enrollment rate limit reset and simulate a restart of the polling connection.
  const cutoff = Math.floor(now / 1000);
  const reopened = openTopicState(path, { ...serviceOptions, now: () => now + 60_000 });
  t.after(() => reopened.close());
  const token = new URL(invite.link).searchParams.get("start");
  const event = { authorId: other, chatId: other, date: cutoff + 60 };
  const first = reopened.enrollment.command({ ...event, messageId: 10, updateId: 10 }, "/start " + token);
  assert.ok(first?.prompt);
  reopened.enrollment.notePrompt(other, other, 10, first.prompt, 11);
  const cloud = reopened.enrollment.command({ ...event, messageId: 12, updateId: 12 }, "/consent_sources_v2");
  assert.ok(cloud?.prompt);
  reopened.enrollment.notePrompt(other, other, 10, cloud.prompt, 13);
  assert.equal(reopened.access(other, other), undefined);
  reopened.enrollment.command({ ...event, messageId: 14, updateId: 14 }, "/consent_cloud_v2");
  assert.equal(reopened.access(other, other), invite.id);
  assert.equal(offline.access(other, other), undefined);
  assert.equal(reopened.enrollment.webConsentCommand(invite.id), undefined);
  assert.equal(reopened.access(other, other, event.date - 1, 100), undefined);
  assert.equal(reopened.access(other, other, event.date, 13), undefined);
  assert.equal(reopened.access(other, other, event.date, 14), undefined);
  assert.equal(reopened.access(other, other + 1, event.date, 15), undefined);
  assert.equal(reopened.access(other, other, event.date, 15), invite.id);
  assert.equal(reopened.access(other, other, event.date + 1), invite.id);
  assert.equal(owner.enrollment.revokeAccess(invite.id), true);
  assert.equal(reopened.access(other, other), undefined);
  assert.throws(() => owner.enrollment.create("disposable_hinki_bot", true), /already has an invite or enrollment/);
});

test("self-onboarding restores the same synthetic grant only for its configured account", (t) => {
  const { open, path, grants } = setup(t);
  const original = open();
  const turn = accept(original, fixture(501, 10))!;
  finish(original, turn, "existing-test-thread");
  const state = openTopicState(path, {
    botId, grantFor: (id) => grants.get(id), syntheticEnrollmentAuthor: user, now: () => (date + 100) * 1000,
  });
  t.after(() => state.close());
  assert.equal(state.access(user, user), undefined);
  const legacy = state.enrollment.create("disposable_hinki_bot");
  const invite = state.enrollment.create("disposable_hinki_bot", true);
  const redeem = (id: number, link: string) => state.enrollment.command({
    authorId: id, chatId: id, date, messageId: 1, updateId: 1,
  }, "/start " + new URL(link).searchParams.get("start"), false, true);
  assert.equal(redeem(other, invite.link), undefined);
  assert.equal(redeem(user, legacy.link)?.card, undefined);
  const source = redeem(user, invite.link);
  assert.ok(source?.card);
  const route = { chatId: user, threadId: 10 };
  function acceptCard(notice: NonNullable<typeof source>, messageId: number) {
    assert.ok(notice.card && notice.keyboard);
    state.enrollment.noteCard(user, route, notice.card, messageId);
    return state.enrollment.callback({ botId, authorId: user, route, messageId, updateId: messageId,
      data: notice.keyboard.inline_keyboard[0][0].callback_data }, Boolean(state.access(user, user)));
  }
  const cloud = acceptCard(source, 2)?.next;
  assert.ok(cloud);
  assert.equal(state.access(user, user), undefined);
  const web = acceptCard(cloud, 3)?.next;
  assert.ok(web);
  assert.equal(state.access(user, user), "fixture-grant");
  const topicId = 1;
  assert.equal(state.session(topicId, "runtime-fixture-v1")?.threadId, "existing-test-thread");
  assert.equal(state.hostedResearchConsent(topicId), undefined);
  acceptCard(web, 4);
  assert.equal(state.hostedResearchConsent(topicId)?.command, "/consent_web_v1");
});

test("enrollment schema upgrade retains the legacy approved writer identity and cutoff", (t) => {
  const { open, path } = setup(t);
  const old = open();
  const invite = old.enrollment.create("disposable_hinki_bot");
  const event = { authorId: other, chatId: other, date };
  const acceptCommand = (messageId: number, text: string) =>
    old.enrollment.command({ ...event, messageId, updateId: messageId }, text);
  const source = acceptCommand(1, "/start " + new URL(invite.link).searchParams.get("start"));
  assert.ok(source?.prompt);
  old.enrollment.notePrompt(other, other, null, source.prompt, 2);
  const cloud = acceptCommand(3, "/consent_sources_v2");
  assert.ok(cloud?.prompt);
  old.enrollment.notePrompt(other, other, null, cloud.prompt, 4);
  acceptCommand(5, "/consent_cloud_v2");
  old.close();

  const approvedAt = (date + 100) * 1000;
  const authorizedAt = approvedAt + 60_000;
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      ALTER TABLE topic_invites DROP COLUMN ownerApprovedAt;
      ALTER TABLE topic_activation DROP COLUMN consentUpdateId;
    `);
    db.prepare("INSERT INTO topic_activation (singleton, inviteId, approvedAt, authorizedAt) VALUES (1, ?, ?, ?)")
      .run(invite.id, approvedAt, authorizedAt);
  } finally { db.close(); }

  const upgraded = openTopicState(path, { botId, grantFor: () => undefined, expertProcessing: true, now: () => authorizedAt });
  t.after(() => upgraded.close());
  assert.deepEqual({ ...upgraded.enrollment.activation() }, { id: invite.id, authorId: other, approvedAt });
  assert.equal(upgraded.access(other, other, authorizedAt / 1000, 100), undefined);
  assert.equal(upgraded.access(other, other, authorizedAt / 1000 + 1), invite.id);
});

test("media intake acknowledges only after retaining the descriptor, exact caption and hidden link", async (t) => {
  const { open } = setup(t);
  const state = open();
  const controller = new AbortController();
  const first = fixture(800, 12, {
    text: undefined, caption: "Ссылка", caption_entities: [{ type: "text_link", offset: 0, length: 6, url: "https://example.test/a?x=%2F" }],
    voice: { file_id: "fixture-voice", file_unique_id: "fixture-bytes", file_size: 120, duration: 6, mime_type: "audio/ogg" },
  });
  const unauthorized = fixture(801, 12, {
    ...first.message, message_id: 801, from: { id: other, is_bot: false }, chat: { id: other, type: "private" },
  });
  await pollTopicIntake({
    async getUpdates(offset) {
      if (offset === undefined) return [first, first, unauthorized];
      assert.equal(offset, unauthorized.update_id + 1);
      const [turn] = state.pendingTurns();
      assert.equal(state.pendingTurns().length, 1);
      const [input] = state.turnInputs(turn.id);
      assert.equal(input.source.text, "Ссылка");
      assert.equal(input.links?.[0].url, "https://example.test/a?x=%2F");
      assert.equal(input.media?.status, "pending");
      assert.equal(JSON.parse(input.media!.descriptor).uniqueId, "fixture-bytes");
      controller.abort();
      return [];
    },
    async replyToTopic() { assert.fail("Intake cannot send a media success reply."); },
  }, state, controller.signal, false, true);
});

test("Telegram attachment download bounds the trusted route and checks access after getFile", async (t) => {
  const download = telegramClient("42:fixture").downloadAttachment;
  const descriptor = { kind: "voice", fileId: "fixture", uniqueId: "fixture-unique", metadata: {} };
  let calls = 0;
  let path = "voice/file_1.oga";
  let active = true;
  let revoke = false;
  let declaredSize = 3;
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    calls++;
    assert.equal(options.redirect, "error");
    assert.equal(new URL(url).hostname, "api.telegram.org");
    if (url.endsWith("/getFile")) {
      if (revoke) active = false;
      return Response.json({ ok: true, result: { file_path: path, file_unique_id: descriptor.uniqueId, file_size: declaredSize } });
    }
    assert.match(url, /\/file\/bot42:fixture\/voice\/file_1\.oga$/);
    return new Response(Buffer.from([1, 2, 3]));
  });
  assert.deepEqual(await download({ ...descriptor, size: 3 }, signal(), () => active), Buffer.from([1, 2, 3]));
  assert.equal(calls, 2);
  path = "voice/../file.oga";
  await assert.rejects(download(descriptor, signal(), () => active), /Invalid Telegram attachment/);
  assert.equal(calls, 3);
  path = "voice/file_1.oga";
  declaredSize = 20_000_000;
  await assert.rejects(download(descriptor, signal(), () => active), MediaSizeError);
  assert.equal(calls, 4);
  declaredSize = 4;
  await assert.rejects(download(descriptor, signal(), () => active), /Incomplete Telegram attachment/);
  assert.equal(calls, 6);
  revoke = true;
  await assert.rejects(download(descriptor, signal(), () => active), /Invalid Telegram attachment/);
  assert.equal(calls, 7);
});
