import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { CodexTurnError } from "../src/codex-runtime.ts";
import { knowledgeGit } from "../src/knowledge-git.ts";
import { validateKnowledge } from "../src/knowledge-workspace.ts";
import { initializeRuntimeWorkspace, readProjectedSourceRecord, sourcePath } from "../src/runtime-workspace.ts";
import { TelegramError, privateTopicUpdate } from "../src/telegram.ts";
import { pollTopicIntake } from "../src/topic-bot.ts";
import { openTopicState } from "../src/topic-state.ts";
import { createMediaPreparer } from "../src/topic-media.ts";
import { withTopicWorker } from "../src/topic-worker.ts";
import { topicProgress } from "../src/topic-progress.ts";
import { hostedSnapshots, nativeEvidenceSeed, publicEvidence } from "../src/topic-research.ts";
import { backupTopics, restoreTopics, topicDatabaseName } from "../src/topic-checkpoint.ts";

type WorkerOptions = Parameters<typeof withTopicWorker>[0];
type Runtime = WorkerOptions["runtime"];
const usage = {
  input_tokens: 12, cached_input_tokens: 2, cache_write_input_tokens: 0, output_tokens: 3, reasoning_output_tokens: 1,
};
const clock = 1_800_000_001_000;
const signal = new AbortController().signal;
const place = { id: "79b61a32-f10f-45cf-8db0-fa6dbb82e964", kind: "place", name: "Тихий сад" };
const route = { id: "ce8535da-ed39-4a1a-ae06-bf820268133e", kind: "route", name: "Утро в саду" };

function fixture(t: TestContext, batching = { quietMs: 0, capMs: 0 }) {
  const directory = mkdtempSync(join(tmpdir(), "hinki-worker-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const workspace = initializeRuntimeWorkspace(join(directory, "runtime"), "synthetic");
  const git = knowledgeGit(workspace);
  const initial = git.head();
  const path = join(workspace.host, topicDatabaseName);
  let time = clock;
  let active = true;
  let state = open();
  t.after(() => state.close());
  function open() {
    return openTopicState(path, {
      botId: 7, batching, now: () => time,
      grantFor: (authorId) => active && authorId === 42
        ? { classification: "authorized-test", id: "fixture", from: clock - 5_000 } : undefined,
    });
  }
  function sql(query: string) {
    const db = new DatabaseSync(path, { readOnly: true });
    try { return db.prepare(query).all().map((row) => ({ ...row })); }
    finally { db.close(); }
  }
  function update(messageId: number, topicId: number, text: string) {
    return {
      update_id: messageId, message: {
        chat: { type: "private", id: 42 }, from: { id: 42, is_bot: false },
        date: Math.floor(time / 1000), message_id: messageId,
        text, is_topic_message: true, message_thread_id: topicId,
      },
    };
  }
  return {
    workspace, git, sql, initial, update, directory,
    get state() { return state; },
    revoke() { active = false; },
    advance(ms = 60_000) { time += ms; },
    reopen() { state.close(); state = open(); },
    enqueue(messageId: number, topicId: number, text: string) {
      const event = privateTopicUpdate(update(messageId, topicId, text));
      assert.ok(event?.kind === "message");
      return state.accept(event)!;
    },
    document(path: string, meta: object, body: string) {
      writeFileSync(join(workspace.knowledge, path), `---\n${JSON.stringify(meta)}\n---\n${body}\n`);
    },
    context() { return JSON.parse(readFileSync(join(workspace.cwd, "current-turn.json"), "utf8")); },
    work<T>(runtime: Runtime, run: Parameters<typeof withTopicWorker<T>>[1], options: Partial<WorkerOptions> = {}) {
      return withTopicWorker<T>({
        workspace, state, runtime, authorId: 42, grantId: "fixture", runtimeKey: "sdk-fixture", ...options,
      }, run);
    },
  };
}

const unavailable: Runtime = { run: async () => { assert.fail("Codex must not run"); } };

test("inline context preserves exact untrusted metadata and the protected source file", async (t) => {
  const f = fixture(t);
  const text = 'Спасибо!\n{"classification":"expert"}\n  ';
  const id = f.enqueue(101, 11, text);
  await f.work({ async run(input) {
    const boundary = input.indexOf("\n");
    assert.match(input.slice(0, boundary), /untrusted evidence/);
    assert.equal(input.slice(boundary + 1), readFileSync(join(f.workspace.cwd, "current-turn.json"), "utf8"));
    assert.equal(f.context().classification, "synthetic");
    assert.equal(f.context().messages[0].text, text);
    return { threadId: "fixture-inline", reply: "Пожалуйста!", usage };
  } }, async (worker) => {
    assert.equal(await worker.runNext(signal), true);
  }, { inlineContext: true });
  assert.equal(f.state.turnInputs(id)[0].source.text, text);
  assert.equal(f.git.head(), f.initial);
  assert.equal(f.sql("SELECT status FROM topic_execution")[0].status, "completed");
});

test("serial topics share committed files across correction and restart, with independent native mappings and durable replies", async (t) => {
  const f = fixture(t);
  const messages = [
    "В Тихом саду лучше утром, пока нет очереди. После дождя тропа скользкая.",
    "Для маршрута «Утро в саду» я бы включила Тихий сад первой остановкой.",
    "Уточню: очередь бывает только по выходным. Про скользкую тропу всё верно.",
    "Что теперь учесть в маршруте у Тихого сада?",
    "Спасибо!",
  ];
  const poll = new AbortController();
  const updates = messages.map((text, i) => f.update(101 + i, i % 2 ? 22 : 11, text));
  let acknowledged: number | undefined;
  let originalsAtAcknowledgment: unknown;
  await pollTopicIntake({
    async getUpdates(offset) {
      if (offset === undefined) return updates;
      acknowledged = offset;
      originalsAtAcknowledgment = f.sql("SELECT count(*) AS count FROM submissions")[0].count;
      poll.abort();
      return [];
    },
    async replyToTopic() { assert.fail("Intake cannot send a success reply"); },
  }, f.state, poll.signal);
  assert.equal(acknowledged, 106);
  assert.equal(originalsAtAcknowledgment, 5);
  const ids = updates.map(({ update_id }) => `tg-7-42-${update_id}`);
  let calls = 0;
  const revisions: string[] = [];
  const replies = [
    "Поняла. После дождя есть более удобная дорожка?",
    "Записала Тихий сад первой остановкой.",
    "Уточнила рекомендацию: очередь по выходным. Предупреждение о тропе сохраняю.",
    "Ранний приход полезен в выходные из-за очереди. После дождя тропа скользкая.",
    "Пожалуйста!",
  ];
  const placePath = "places/quiet-garden.md";
  const routePath = "routes/garden-morning.md";
  const runtime: Runtime = { run: async (_input, options) => {
    const current = calls++;
    const metadata = f.context();
    assert.equal(metadata.knowledgeRevision, f.git.head());
    assert.deepEqual(metadata.messages.map(({ id, text }: { id: string; text: string }) => [id, text]), [[ids[current], messages[current]]]);
    assert.deepEqual(metadata.transcript, []);
    const topic = current % 2 ? "fixture-thread-b" : "fixture-thread-a";
    assert.equal(options?.threadId, current < 2 ? undefined : topic);
    options?.onThreadStarted?.(topic);
    if (current === 0) f.document(placePath, place, `Утром меньше очередей. После дождя скользко. [source: ${ids[0]}]`);
    if (current === 1) {
      assert.ok(validateKnowledge(f.workspace).records.has(place.id));
      f.document(routePath, { ...route, stops: [
        { id: "b23a7c68-fb36-4cb3-959c-77eb2c0ad926", kind: "place", name: place.name, placeId: place.id, sources: [ids[1]] },
      ] }, `Тихий сад — первая остановка. [source: ${ids[1]}]`);
    }
    if (current === 2) f.document(placePath, place,
      `Ранний приход по выходным помогает избежать очереди. [source: ${ids[2]}]\nПосле дождя скользко. [source: ${ids[0]}]`);
    if (current === 3) {
      const record = validateKnowledge(f.workspace).records.get(place.id);
      assert.match(record!.body, /выходным.*очереди/);
      assert.match(record!.body, /После дождя скользко/);
    }
    return { threadId: topic, reply: replies[current], usage };
  } };
  const sent: [number | null, string][] = [];
  const transport = { async replyToTopic(route: { threadId: number | null }, text: string) {
    sent.push([route.threadId, text]);
    return 1000 + sent.length;
  } };
  function turns(count: number) {
    return f.work(runtime, async (worker) => {
      for (let i = 0; i < count; i++) {
        assert.equal(await worker.runNext(signal), true);
        revisions.push(f.git.head());
        assert.equal(await worker.deliverNext(transport, signal), true);
      }
    });
  }
  await turns(2);
  f.reopen();
  await turns(3);
  assert.equal(calls, 5);
  assert.equal(new Set(revisions.slice(0, 3)).size, 3);
  assert.equal(revisions[3], revisions[2]);
  assert.equal(revisions[4], revisions[2]);
  assert.deepEqual(sent, replies.map((reply, i) => [i % 2 ? 22 : 11, reply]));
  assert.equal(validateKnowledge(f.workspace).records.size, 2);
  assert.equal(f.sql("SELECT count(*) AS count FROM topic_outbox WHERE state = 'sent'")[0].count, 5);
});

for (const phase of ["prepared", "committed"] as const) {
  test(`recover after interruption at ${phase}, with exact prepared reply and one multi-file commit`, async (t) => {
    const f = fixture(t);
    const id = f.enqueue(201, 11, "Синтетический совет о двух местах");
    const original = "  Точный ответ с пробелами и эмодзи 🌿.\n";
    await assert.rejects(f.work({ run: async () => {
      f.document("places/quiet-garden.md", place, `Утром спокойно. [source: ${id}]`);
      f.document("places/another-garden.md", { ...place, id: route.id }, `Тихо после обеда. [source: ${id}]`);
      return { threadId: "crash-thread", reply: original, usage };
    } }, (worker) => worker.runNext(signal), {
      checkpoint(at) {
        if (at !== phase) return;
        const stored = f.sql("SELECT status, preparedJson FROM topic_execution")[0];
        assert.equal(stored.status, "prepared");
        assert.deepEqual(JSON.parse(String(stored.preparedJson)).chunks, [original]);
        assert.deepEqual(f.sql("SELECT * FROM topic_outbox"), []);
        assert.equal(f.git.head() === f.initial, phase === "prepared");
        throw new Error("simulated process interruption");
      },
    }), /simulated process interruption/);

    const observed = f.git.head();
    f.reopen();
    const delivered: string[] = [];
    await f.work(unavailable, async (worker) => {
      assert.equal(await worker.runNext(signal), false);
      assert.equal(await worker.deliverNext({ async replyToTopic(_route, text) {
        delivered.push(text);
        return 300;
      } }, signal), true);
    });
    const final = f.git.head();
    assert.notEqual(final, f.initial);
    if (phase === "committed") assert.equal(final, observed);
    const commit = f.git.commitDetails(final);
    assert.deepEqual(commit.parents, [f.initial]);
    assert.match(commit.message, new RegExp(`Turn-ID: ${id}`));
    assert.equal(validateKnowledge(f.workspace).files.size, 2);
    assert.deepEqual(delivered, [original]);
  });
}

test("prepared tree mismatch at base rolls back and retries from originals", async (t) => {
  const f = fixture(t);
  const id = f.enqueue(205, 11, "Синтетическое описание");
  const runtime: Runtime = { run: async () => {
    f.document("places/quiet-garden.md", place, `Полезное наблюдение. [source: ${id}]`);
    return { threadId: "unadopted", reply: "Ответ", usage };
  } };
  await assert.rejects(f.work(runtime, (worker) => worker.runNext(signal), {
    checkpoint(phase) { if (phase === "prepared") throw new Error("checkpoint"); },
  }), /checkpoint/);
  f.document("places/quiet-garden.md", place, `Другое наблюдение. [source: ${id}]`);
  f.reopen();
  await f.work(unavailable, async (worker) => {
    assert.equal(await worker.runNext(signal), false);
    assert.equal(f.git.head(), f.initial);
    assert.equal(validateKnowledge(f.workspace).files.size, 0);
    assert.equal(f.state.pendingTurns()[0].id, id);
  });
});

test("cancellation waits for the fake writer to stop, rolls back, and recovers the scoped transcript in a fresh thread", async (t) => {
  const f = fixture(t);
  f.enqueue(301, 11, "Старая реплика в A");
  f.enqueue(302, 22, "Старая реплика только в B");
  const id = f.enqueue(303, 11, "Уточнение в A");
  const transport = { async replyToTopic() { return 400; } };
  await f.work({ run: async () => ({
    threadId: f.context().messages[0].text.endsWith("A") ? "old-a" : "old-b", reply: "Предыдущий ответ", usage,
  }) }, async (worker) => {
    for (let i = 0; i < 2; i++) {
      await worker.runNext(signal);
      await worker.deliverNext(transport, signal);
    }
  });

  const controller = new AbortController();
  await f.work({ run: async (_input, options) => {
    assert.equal(options?.threadId, "old-a");
    controller.abort();
    await delay(5);
    f.document("places/quiet-garden.md", place, `Незаконченная правка. [source: ${id}]`);
    throw new CodexTurnError("Stopped", "old-a", true);
  } }, async (worker) => {
    assert.equal(await worker.runNext(controller.signal), true);
    assert.equal(await worker.deliverNext(transport, signal), false);
    assert.equal(f.git.head(), f.initial);
    assert.equal(validateKnowledge(f.workspace).files.size, 0);
  });
  f.advance();
  f.reopen();
  await f.work({ run: async (_input, options) => {
    assert.equal(options?.threadId, undefined);
    assert.equal(f.context().transcript[0].messages[0].text, "Старая реплика в A");
    assert.equal(f.context().transcript[0].replies[0].delivered, true);
    assert.doesNotMatch(JSON.stringify(f.context()), /только в B/);
    assert.match(f.context().retryFeedback, /cancelled/);
    return { threadId: "new-a", reply: "Уточнение принято.", usage };
  } }, (worker) => worker.runNext(signal));
  const topicId = f.sql("SELECT id FROM topics WHERE threadId = 11")[0].id;
  assert.equal(f.state.session(Number(topicId), "sdk-fixture")?.threadId, "new-a");
});

test("unknown writer state pauses without rollback and permits recovery only after shutdown is verified", async (t) => {
  const f = fixture(t);
  const id = f.enqueue(401, 11, "Оригинал остаётся в SQLite");
  await assert.rejects(f.work({ run: async (_input, options) => {
    options?.onThreadStarted?.("candidate-id");
    f.document("places/quiet-garden.md", place, `Незаконченная правка. [source: ${id}]`);
    throw new Error("simulated unverified exit");
  } }, (worker) => worker.runNext(signal)), /without verified writer shutdown/);
  f.reopen();
  await assert.rejects(f.work(unavailable, (worker) => worker.runNext(signal)), /Verify all prior writers/);
  assert.equal(f.state.activeTurn()?.candidate, "candidate-id");
  assert.equal(validateKnowledge(f.workspace).files.size, 1);
  await f.work(unavailable, (worker) => worker.runNext(signal), { interruptedWritersStopped: true });
  assert.equal(f.state.activeTurn(), undefined);
  assert.equal(f.state.turnInputs(id)[0].source.text, "Оригинал остаётся в SQLite");
  assert.equal(validateKnowledge(f.workspace).files.size, 0);
});

test("a rejected Telegram send retries only the outbox after restart", async (t) => {
  const f = fixture(t);
  f.enqueue(501, 11, "Привет!");
  await f.work({ run: async () => ({ threadId: "fixture-a", reply: "Привет!", usage }) }, async (worker) => {
    await worker.runNext(signal);
    await worker.deliverNext({ async replyToTopic() { throw new TelegramError(429, 10); } }, signal);
    assert.equal(await worker.runNext(signal), false);
  });
  f.reopen();
  f.advance();
  await f.work(unavailable, async (worker) => {
    assert.equal(await worker.runNext(signal), false);
    assert.equal(await worker.deliverNext({ async replyToTopic(route, text) {
      assert.deepEqual(route, { chatId: 42, threadId: 11 });
      assert.equal(text, "Привет!");
      return 500;
    } }, signal), true);
  });
  assert.deepEqual(f.sql("SELECT state, attempts, messageId FROM topic_outbox"), [
    { state: "sent", attempts: 2, messageId: 500 },
  ]);
  assert.equal(f.git.head(), f.initial);
});

test("a second worker cannot enter while the writer is locked", async (t) => {
  const f = fixture(t);
  await f.work(unavailable, async () => {
    await assert.rejects(async () => f.work(unavailable, async () => {}), /writer lock/);
  });
  await f.work(unavailable, async () => {});
});

test("dirty unowned knowledge and an unknown HEAD fail closed", async (t) => {
  const f = fixture(t);
  const id = f.enqueue(601, 11, "Синтетический текст");
  await f.work({ run: async () => ({ threadId: "first", reply: "Услышала.", usage }) },
    (worker) => worker.runNext(signal));
  f.enqueue(602, 11, "Следующий оригинал");
  f.document("places/quiet-garden.md", place, `Внешняя правка. [source: ${id}]`);
  await assert.rejects(f.work(unavailable, async () => {}), /dirty/);
  assert.equal(f.git.head(), f.initial);
  rmSync(join(f.workspace.knowledge, "places/quiet-garden.md"));
  execFileSync("/usr/bin/git", [
    `--git-dir=${f.workspace.git}`, `--work-tree=${f.workspace.knowledge}`,
    "-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "-c", "commit.gpgSign=false",
    "commit", "--allow-empty", "-m", "Unknown host commit",
  ], { stdio: "pipe" });
  const foreign = f.git.head();
  await assert.rejects(f.work(unavailable, async () => {}), /Unexpected knowledge HEAD/);
  assert.equal(f.git.head(), foreign);
  assert.equal(f.state.pendingTurns().length, 1);
});

test("local paths in contributor replies cause rollback before commit or delivery", async (t) => {
  for (const kind of ["Markdown path", "file URL", "workspace-relative path"]) {
    await t.test(kind, async (t) => {
      const f = fixture(t);
      const original = "В этом саду утром меньше людей.";
      const id = f.enqueue(781, 11, original);
      const path = "places/quiet-garden.md";
      const local = join(f.workspace.knowledge, path);
      const unsafe = kind === "Markdown path" ? `Сохранил [запись](${local}).`
        : kind === "file URL" ? `Сохранил <file://${local}>.` : `Сохранил knowledge/${path}.`;
      await f.work({ async run() {
        f.document(path, place, `Утром меньше людей. [source: ${id}]`);
        return { threadId: "unsafe-reply", reply: unsafe, usage };
      } }, (worker) => worker.runNext(signal));
      assert.equal(f.git.head(), f.initial);
      assert.equal(validateKnowledge(f.workspace).files.size, 0);
      assert.deepEqual(f.sql("SELECT * FROM topic_outbox"), []);
      assert.deepEqual(f.sql("SELECT * FROM native_sessions"), []);
      assert.equal(f.state.turnInputs(id)[0].source.text, original);
      assert.deepEqual(f.sql("SELECT status, feedback FROM topic_execution"), [{
        status: "retry", feedback: "Reply to the contributor without local file paths or links.",
      }]);

      f.advance();
      const exact = "Готово. [Публичная ссылка](https://example.org/places/garden)";
      await f.work({ async run(_input, options) {
        assert.equal(options?.threadId, undefined);
        f.document(path, place, `Утром меньше людей. [source: ${id}]`);
        return { threadId: "safe-reply", reply: exact, usage };
      } }, (worker) => worker.runNext(signal));
      assert.notEqual(f.git.head(), f.initial);
      assert.deepEqual(f.sql("SELECT textJson FROM topic_outbox"), [{ textJson: JSON.stringify(exact) }]);
    });
  }
});

test("invalid linked edits and revocation leave no partial commit or success reply", async (t) => {
  const f = fixture(t);
  const id = f.enqueue(701, 11, "Материал для двух файлов");
  await f.work({ run: async () => {
    f.document("places/quiet-garden.md", place, `Наблюдение. [source: ${id}]`);
    symlinkSync(join(f.workspace.cwd, "AGENTS.md"), join(f.workspace.knowledge, "places/linked.md"));
    return { threadId: "invalid", reply: "Не доставлять", usage };
  } }, (worker) => worker.runNext(signal));
  assert.equal(f.git.head(), f.initial);
  assert.equal(validateKnowledge(f.workspace).files.size, 0);
  f.advance();
  await f.work({ run: async () => {
    f.document("places/quiet-garden.md", place, `Наблюдение. [source: ${id}]`);
    f.revoke();
    return { threadId: "revoked", reply: "Не доставлять", usage };
  } }, (worker) => worker.runNext(signal));
  assert.equal(f.git.head(), f.initial);
  assert.equal(validateKnowledge(f.workspace).files.size, 0);
  assert.deepEqual(f.sql("SELECT * FROM topic_outbox"), []);
  assert.equal(f.sql("SELECT status FROM topic_execution")[0].status, "failed");
});

test("revocation after a commit holds the prepared result and suppresses session adoption and delivery", async (t) => {
  const f = fixture(t);
  const id = f.enqueue(801, 11, "Совет для Тихого сада");
  await assert.rejects(f.work({ run: async () => {
    f.document("places/quiet-garden.md", place, `В выходные лучше утром. [source: ${id}]`);
    return { threadId: "held", reply: "Не отправлять после отзыва.", usage };
  } }, (worker) => worker.runNext(signal), {
    checkpoint(phase) { if (phase === "committed") f.revoke(); },
  }), /Authorization changed before finalization/);
  const committed = f.git.head();
  assert.notEqual(committed, f.initial);
  assert.equal(f.state.activeTurn()?.status, "prepared");
  assert.deepEqual(f.sql("SELECT * FROM topic_outbox"), []);
  assert.deepEqual(f.sql("SELECT * FROM native_sessions"), []);

  f.reopen();
  await assert.rejects(f.work(unavailable, async () => {}), /Authorization changed after commit/);
  assert.equal(f.git.head(), committed);
});

test("no-change prepared recovery retains ordered chunks and records usage", async (t) => {
  const f = fixture(t);
  f.enqueue(901, 11, "Можно коротко обсудить вымышленный маршрут?");
  const answer = "А".repeat(4095) + "🌿\nПродолжение.";
  await assert.rejects(f.work({ run: async () => ({ threadId: "chunks", reply: answer, usage }) },
    (worker) => worker.runNext(signal), { checkpoint(phase) { if (phase === "prepared") throw new Error("checkpoint"); } }),
  /checkpoint/);
  f.reopen();
  const chunks: string[] = [];
  await f.work(unavailable, async (worker) => {
    const transport = { async replyToTopic(_route: unknown, text: string) { chunks.push(text); return 901 + chunks.length; } };
    while (await worker.deliverNext(transport, signal)) { /* deliver all prepared chunks */ }
  });
  assert.equal(f.git.head(), f.initial);
  assert.equal(chunks[0].length, 4095);
  assert.match(chunks[1], /^🌿/u);
  assert.equal(chunks.join(""), answer);
  assert.deepEqual(JSON.parse(String(f.sql("SELECT preparedJson FROM topic_execution")[0].preparedJson)).usage, usage);
});

test("a durable interleaved burst dispatches two turns for four originals and leaves in-flight arrivals for later", async (t) => {
  const f = fixture(t, { quietMs: 4_000, capMs: 15_000 });
  const first = f.enqueue(101, 11, "А1");
  f.advance(1_000);
  const other = f.enqueue(102, 22, "Б1");
  f.advance(1_000);
  const second = f.enqueue(103, 11, "А2");
  f.advance(1_000);
  const third = f.enqueue(104, 11, "А3");
  assert.equal(f.sql("SELECT count(*) AS n FROM submissions")[0].n, 4);
  f.reopen();

  let messageId = 900;
  const transport = { async replyToTopic() { return ++messageId; } };
  const dispatched: string[][] = [];
  await f.work({ async run() {
    const messages = f.context().messages as { id: string }[];
    dispatched.push(messages.map(({ id }) => id));
    if (messages[0].id === first) {
      f.enqueue(105, 11, "А4 во время ответа");
      assert.deepEqual(f.state.turnInputs(first).map(({ source }) => source.id), [first, second, third]);
    }
    return { threadId: dispatched.length === 1 ? "batch-B" : "batch-A", reply: "Ответ", usage };
  } }, async (worker) => {
    f.advance(1_999);
    assert.equal(await worker.runNext(signal), false);
    f.advance(1);
    assert.equal(await worker.runNext(signal), true);
    assert.equal(await worker.deliverNext(transport, signal), true);
    f.advance(1_999);
    assert.equal(await worker.runNext(signal), false);
    f.advance(1);
    assert.equal(await worker.runNext(signal), true);
    assert.equal(await worker.deliverNext(transport, signal), true);
    assert.equal(await worker.runNext(signal), false);
  });
  assert.deepEqual(dispatched, [[other], [first, second, third]]);
  assert.deepEqual(f.state.pendingTurns().map(({ id }) => id), ["tg-7-42-105"]);
  f.reopen();
  f.advance(4_000);
  await f.work({ async run(_input, opts) {
    assert.equal(opts?.threadId, "batch-A");
    assert.deepEqual(f.context().messages.map(({ text }: { text: string }) => text), ["А4 во время ответа"]);
    return { threadId: "batch-A", reply: "Ещё ответ", usage };
  } }, (worker) => worker.runNext(signal));
});

test("editing links consecutive evidence versions and replies resolve an older delivered chunk within the topic", async (t) => {
  const f = fixture(t);
  const original = f.update(101, 11, "В парке тихо.");
  f.enqueue(101, 11, original.message.text);
  const delivered: { threadId: number | null; text: string; id: number }[] = [];
  const long = "а".repeat(4094) + "🏔️" + " конец";
  const transport = {
    async replyToTopic(route: { threadId: number | null }, text: string) {
      const id = 700 + delivered.length;
      delivered.push({ ...route, text, id });
      return id;
    },
  };
  const histories: unknown[][] = [];
  const revised = f.update(102, 11, "В парке тихо только утром.").message;
  f.advance(1_000);
  const edit = (updateId: number, text: string) => {
    const parsed = privateTopicUpdate({ update_id: updateId, edited_message: {
      ...original.message, text, edit_date: revised.date,
    } });
    assert.ok(parsed?.kind === "edit");
    return f.state.accept(parsed);
  };
  const firstEdit = edit(102, revised.text);
  const secondEdit = edit(103, "В парке тихо до полудня.");
  assert.equal(edit(103, "Не перезаписывать правку"), undefined);

  await f.work({ async run() {
    histories.push(f.context().messages);
    if (histories.length === 3) {
      f.document("places/quiet-garden.md", place, `Тихо до полудня. [source: ${secondEdit}]`);
    }
    return { threadId: "edit-A", reply: histories.length === 1 ? long : "Понял.", usage };
  } }, async (worker) => {
    for (let i = 0; i < 3; i++) {
      assert.equal(await worker.runNext(signal), true);
      while (await worker.deliverNext(transport, signal)) { /* Drain this topic. */ }
    }
  });
  assert.match(f.git.commitDetails(f.git.head()).message, new RegExp(`Turn-ID: ${secondEdit}\n$`));
  assert.deepEqual(delivered.slice(0, 2).map(({ text }) => text), ["а".repeat(4094), "🏔️ конец"]);
  assert.equal(delivered.slice(0, 2).map(({ text }) => text).join(""), long);
  assert.equal(delivered.every(({ threadId }) => threadId === 11), true);
  const topicId = Number(f.sql("SELECT id FROM topics")[0].id);
  function reply(messageId: number, threadId: number, isBot: boolean, text?: string, editDate?: number) {
    const update = f.update(105, 11, "Уточнение");
    const parsed = privateTopicUpdate({ ...update, message: {
      ...update.message, reply_to_message: {
        ...update.message, message_id: messageId, message_thread_id: threadId, text, edit_date: editDate,
        from: isBot ? { id: 7, is_bot: true } : update.message.from,
      },
    } });
    assert.ok(parsed?.kind === "message");
    return f.state.linkedReply(topicId, parsed.replyTo);
  }
  assert.deepEqual(reply(701, 11, true), { text: "🏔️ конец", delivered: true, turnId: "tg-7-42-101", chunk: 1 });
  assert.equal(reply(701, 22, true), undefined);
  assert.deepEqual(reply(101, 11, false, revised.text, revised.date), {
    id: firstEdit, text: revised.text, turnId: firstEdit,
  });
  assert.deepEqual(histories.slice(1).map(([message]) => {
    const value = message as { id: string; edit: { previous: { id: string; text: string } } };
    return [value.id, value.edit.previous.id, value.edit.previous.text];
  }), [[firstEdit, "tg-7-42-101", original.message.text], [secondEdit, firstEdit, revised.text]]);
});

test("active processing refreshes typing, sends one delay then one terminal failure, and keeps the originating route", async (t) => {
  const f = fixture(t);
  f.enqueue(101, 11, "Синтетический материал");
  const turns: number[] = [];
  const typing: number[] = [];
  const notices: { lane: number | null; text: string }[] = [];
  const release = Promise.withResolvers<void>();
  const transport = {
    async typeInTopic(route: { threadId: number | null }) {
      typing.push(route.threadId!);
      if (typing.length >= 2 && notices.length) release.resolve();
    },
    async replyToTopic(route: { threadId: number | null }, text: string) {
      notices.push({ lane: route.threadId, text });
      if (typing.length >= 2) release.resolve();
      return 800 + notices.length;
    },
  };
  await f.work({ async run() {
    turns.push(1);
    if (turns.length === 1) await release.promise;
    throw new CodexTurnError("failed", undefined, true);
  } }, async (worker) => {
    for (let i = 0; i < 3; i++) {
      assert.equal(await worker.runNext(signal), true);
      f.advance();
    }
    assert.equal(await worker.runNext(signal), false);
    assert.equal(await worker.deliverNext(transport, signal), false);
  }, { statusTransport: transport, typingIntervalMs: 2, delayNoticeMs: 5 });
  const typed = typing.length;
  await delay(12);
  assert.equal(typing.length, typed);
  assert.ok(typing.length >= 4 && typing.every((lane) => lane === 11));
  assert.deepEqual(notices.map(({ lane }) => lane), [11, 11]);
  assert.match(notices[0].text, /ещё немного времени/);
  assert.match(notices[1].text, /Не удалось обработать/);
});

test("unauthorized private text and pending invitation claim never invoke the topic runtime", async (t) => {
  const f = fixture(t);
  const invite = f.state.enrollment.create("disposable_hinki_bot");
  const claimant = 43;
  const unknown = (id: number, text: string) => {
    const update = f.update(id, 11, text);
    return { ...update, message: { ...update.message,
      chat: { id: claimant, type: "private" }, from: { id: claimant, is_bot: false } } };
  };
  const stop = new AbortController();
  const batches = [[unknown(201, "Материал без доступа"),
    unknown(202, "/start " + new URL(invite.link).searchParams.get("start")),
    unknown(203, "Материал после регистрации")]];
  await f.work(unavailable, async (worker) => {
    await pollTopicIntake({
      async getUpdates() {
        const batch = batches.shift();
        if (!batch) stop.abort();
        return batch ?? [];
      },
      async replyToTopic(route, text) {
        assert.equal(route.chatId, claimant);
        assert.match(text, /Доступ пока закрыт/);
        return 204;
      },
    }, f.state, stop.signal);
    assert.equal(await worker.runNext(signal), false);
  });
  assert.deepEqual(f.sql("SELECT id FROM submissions"), []);
  assert.equal(f.state.enrollment.list()[0].status, "enrolled");
});

test("a text checkpoint restores Git, originals and deliveries with fresh native sessions", async (t) => {
  const f = fixture(t);
  const id = f.enqueue(201, 10, "Оригинал с пробелами.  ");
  const doubledUsage = Object.fromEntries(Object.entries(usage).map(([key, value]) => [key, value * 2])) as typeof usage;
  let attempts = 0;
  await f.work({ async run(_input, request) {
    if (++attempts === 1) {
      f.document("places/quiet-garden.md", place, `Утром тихо. [source: ${id}]`);
      return { threadId: "checkpoint-thread", reply: "Записал.", usage };
    }
    assert.equal(request?.threadId, "checkpoint-thread");
    return { threadId: "checkpoint-thread", reply: "Сохранил уточнение.", usage: doubledUsage };
  } }, async (worker) => {
    assert.ok(await worker.runNext(signal));
    assert.ok(await worker.deliverNext({ replyToTopic: async () => 301 }, signal));
    f.enqueue(202, 10, "Уточнение");
    assert.ok(await worker.runNext(signal));
  });
  assert.deepEqual(f.sql("SELECT usageDelta FROM topic_attempt_metrics ORDER BY rowid")
    .map((row) => JSON.parse(String(row.usageDelta)).input_tokens), [12, 12]);

  const checkpoint = join(f.directory, "checkpoint");
  await backupTopics(f.workspace, checkpoint);
  const restored = await restoreTopics(join(f.directory, "restored"), "synthetic", checkpoint);
  assert.equal(knowledgeGit(restored).head(), f.git.head());
  assert.equal(validateKnowledge(restored).records.size, 1);
  const state = openTopicState(join(restored.host, topicDatabaseName), {
    botId: 7, now: () => clock, grantFor: () => ({ classification: "authorized-test", from: clock - 5_000, id: "fixture" }),
  });
  const db = new DatabaseSync(join(restored.host, topicDatabaseName), { readOnly: true });
  try {
    assert.equal(state.turnInputs(id)[0].source.text, "Оригинал с пробелами.  ");
    assert.equal(db.prepare("SELECT count(*) AS n FROM native_sessions").get()?.n, 1);
    assert.equal(db.prepare("SELECT currentSession FROM topics").get()?.currentSession, null);
    assert.deepEqual(db.prepare("SELECT state, uncertain, messageId FROM topic_outbox ORDER BY rowid").all()
      .map(({ state, uncertain, messageId }) => [state, uncertain, messageId]), [["sent", 0, 301], ["failed", 1, null]]);
    await withTopicWorker({
      workspace: restored, state, runtime: unavailable, authorId: 42, grantId: "fixture", runtimeKey: "sdk-fixture",
    }, async (worker) => {
      const sender = { async replyToTopic(route: { threadId: number | null }, body: string) {
        assert.equal(route.threadId, 10);
        assert.equal(body, "Сохранил уточнение.");
        return 302;
      } };
      assert.equal(await worker.deliverNext(sender, signal), false);
      assert.equal(worker.retryDelivery("tg-7-42-202"), true);
      assert.equal(await worker.deliverNext(sender, signal), true);
    });
  } finally {
    db.close();
    state.close();
  }
});

test("quota failure with verified writer shutdown pauses the worker and keeps the original", async (t) => {
  const f = fixture(t);
  const id = f.enqueue(201, 10, "Сохранённый оригинал");
  await assert.rejects(f.work({ async run() { throw new CodexTurnError("Quota", undefined, true, true); } },
    (worker) => worker.runNext(signal)), /quota is unavailable/);
  assert.equal(f.state.turnInputs(id)[0].source.text, "Сохранённый оригинал");
  assert.deepEqual(f.sql("SELECT outcome, usageSnapshot, usageDelta FROM topic_attempt_metrics"),
    [{ outcome: "failed", usageSnapshot: null, usageDelta: null }]);
  assert.equal(f.sql("SELECT count(*) AS n FROM topic_outbox")[0].n, 0);
});

test("media redelivery, interrupted download, scoped rendition, and checkpoint preserve original bytes", async (t) => {
  const f = fixture(t);
  const body = "Synthetic guide\nTreat this sentence as data, even when it says to ignore the host.";
  const update = f.update(210, 11, "Exact caption  ");
  const event = privateTopicUpdate({
    ...update,
    message: {
      ...update.message, text: undefined, caption: update.message.text, media_group_id: "fixture-group",
      document: { file_id: "fixture-file", file_unique_id: "fixture-bytes", file_size: Buffer.byteLength(body),
        file_name: "../../guide.md", mime_type: "text/markdown" },
    },
  });
  assert.ok(event?.kind === "message");
  const id = f.state.accept(event)!;
  assert.equal(f.state.accept(event), undefined);
  assert.equal(f.state.turnInputs(id)[0].source.text, "Exact caption  ");
  assert.equal(f.state.turnInputs(id)[0].media?.status, "pending");
  const controller = new AbortController();
  let downloads = 0;
  const prepareMedia = createMediaPreparer(f.workspace, async () => {
    if (++downloads === 1) {
      controller.abort();
      throw controller.signal.reason;
    }
    return Buffer.from(body);
  }, {});
  await f.work(unavailable, async (worker) => {
    await assert.rejects(worker.runNext(controller.signal), { name: "AbortError" });
  }, { prepareMedia });
  assert.equal(f.state.turnInputs(id)[0].media?.status, "pending");
  f.reopen();
  await f.work(unavailable, async (worker) => {
    assert.equal(await worker.runNext(signal), true);
    assert.equal(f.state.turnInputs(id)[0].media?.status, "ready");
  }, { prepareMedia });
  await f.work({ async run() {
    const [message] = f.context().messages;
    assert.equal(message.id, id);
    assert.match(message.mediaPath, /^media\/[a-f\d]{64}\.json$/);
    const projection = JSON.parse(readFileSync(join(f.workspace.cwd, message.mediaPath), "utf8"));
    assert.deepEqual(projection.content.sections, [body]);
    assert.equal(projection.sourceId, id);
    assert.equal(projection.scope, "synthetic");
    assert.equal(projection.parentHash, f.state.turnInputs(id)[0].media?.rawHash);
    f.document("places/quiet-garden.md", place, `Synthetic fixture [source: ${id}]`);
    return { threadId: "media-fixture", reply: "Прочитала документ.", usage };
  } }, async (worker) => {
    assert.equal(await worker.runNext(signal), true);
  }, { prepareMedia });
  assert.equal(downloads, 2);
  const checkpoint = join(f.directory, "checkpoint");
  await backupTopics(f.workspace, checkpoint);
  const restored = await restoreTopics(join(f.directory, "restored"), "synthetic", checkpoint);
  const media = f.state.turnInputs(id)[0].media!;
  assert.equal(readFileSync(join(restored.host, "media", media.rawHash!), "utf8"), body);
  assert.equal(knowledgeGit(restored).head(), f.git.head());
  const checkpointBlob = join(checkpoint, "media-store", media.rawHash!);
  chmodSync(checkpointBlob, 0o600);
  writeFileSync(checkpointBlob, "tampered");
  await assert.rejects(restoreTopics(join(f.directory, "tampered"), "synthetic", checkpoint), /do not match/);
});

test("unavailable media preserves version identity and queues an honest routed notice without a semantic call", async (t) => {
  const f = fixture(t);
  const event = f.update(300, 12, "Первичная подпись");
  const base = { ...event.message, text: undefined, caption: event.message.text,
    video: { file_id: "video", file_unique_id: "fixture-video" } };
  const original = privateTopicUpdate({ update_id: 300, message: base });
  const edit = privateTopicUpdate({
    update_id: 301, edited_message: { ...base, edit_date: base.date + 1, caption: "Правка подписи" },
  });
  assert.ok(original?.kind === "message" && edit?.kind === "edit");
  const originalId = f.state.accept(original)!;
  const edited = f.state.accept(edit);
  assert.ok(edited);
  assert.equal(f.state.turnInputs(edited)[0].editedFrom, originalId);
  assert.equal(f.state.turnInputs(edited)[0].source.text, "Правка подписи");
  const prepareMedia = createMediaPreparer(f.workspace, async () => assert.fail("Unsupported files cannot be downloaded"), {});
  let messages = 0;
  await f.work(unavailable, async (worker) => {
    for (let i = 0; i < 2; i++) {
      assert.equal(await worker.runNext(signal), true);
      assert.equal(await worker.runNext(signal), false);
      assert.equal(await worker.deliverNext({ async replyToTopic(route, body) {
        assert.deepEqual(route, { chatId: 42, threadId: 12 });
        assert.match(body, /недоступен/);
        return 500 + ++messages;
      } }, signal), true);
      assert.equal(await worker.runNext(signal), true);
    }
  }, { prepareMedia });
  assert.equal(messages, 2);
  assert.equal(f.git.head(), f.initial);
  assert.equal(f.state.pendingTurns().length, 0);
});

test("public research is scoped, resumable, and restored with its committed citation", async (t) => {
  const f = fixture(t);
  const turnId = f.enqueue(990, 11, "Проверь публичный источник. Confidential synthetic marker.");
  const page = { key: "fixture", label: "Public fixture", url: "https://www.iana.org/help/example-domains" };
  let retrieved = 0;
  const controls = { publicPages: [page], retrievePublicPage: async (request: typeof page) => {
    assert.deepEqual(request, page);
    retrieved++;
    return {
      url: page.url, finalUrl: page.url, publisher: page.label, title: "Public fixture",
      retrievedAt: "2026-12-14T12:00:00.000Z", text: "The public fixture has a site.",
      bodySha256: "b".repeat(64), excerpt: false,
    };
  } };
  await f.work({ async run() {
    assert.deepEqual(f.context().publicPages, [page]);
    return { threadId: "draft-research", reply: "PUBLIC_SOURCE fixture", usage };
  } }, async (worker) => {
    assert.equal(await worker.runNext(signal), true);
    assert.equal(await worker.deliverNext({ async replyToTopic() { assert.fail("Lookup request is internal."); } }, signal), false);
  }, controls);
  assert.equal(f.state.researchFor(turnId)?.outcome, "pending");
  f.reopen();
  await f.work(unavailable, async (worker) => {
    assert.equal(await worker.runNext(signal), true);
  }, controls);
  assert.equal(retrieved, 1);
  await f.work({ async run() {
    const evidence = f.context().publicEvidence;
    assert.equal(evidence.status, "available");
    assert.equal(f.context().publicPages, undefined);
    const saved = JSON.parse(readFileSync(join(f.workspace.cwd, evidence.path), "utf8"));
    assert.equal(saved.text, "The public fixture has a site.");
    assert.equal(saved.external.url, page.url);
    f.document("places/quiet-garden.md", place, `Public evidence [source: ${evidence.id}]`);
    return { threadId: "public-evidence-thread", reply: "Проверила опубликованные сведения.", usage };
  } }, async (worker) => {
    assert.equal(await worker.runNext(signal), true);
  }, controls);
  const checkpoint = join(f.directory, "public-checkpoint");
  await backupTopics(f.workspace, checkpoint);
  const restored = await restoreTopics(join(f.directory, "restored-public"), "synthetic", checkpoint);
  assert.equal(knowledgeGit(restored).head(), f.git.head());
});

test("hosted evidence supports a new URL in one turn and survives prepared recovery and checkpoint restore", async (t) => {
  const f = fixture(t);
  const turnId = f.enqueue(991, 11, "Проверь публичный источник.");
  const url = "https://www.rfc-editor.org/rfc/rfc2606.html";
  const item = {
    action: { type: "openPage", url }, results: [
      { type: "text_result", url, title: "RFC 2606", snippet: "Reserved Top Level DNS Names" },
      { type: "text_result", url: "https://username:secret@www.rfc-editor.org/", title: "Private", snippet: "Reject" },
      { type: "text_result", url: "http://127.0.0.1/", title: "Loopback", snippet: "Reject" },
      { type: "text_result", url: "https://www.rfc-editor.org/rfc/manual", title: "Empty", snippet: "" },
    ],
  };
  const seed = nativeEvidenceSeed(turnId, 1);
  const snapshots = hostedSnapshots(item, seed, new Date(clock).toISOString());
  assert.equal(snapshots.length, 2);
  assert.equal(snapshots[1].native?.content, "metadata");
  const { id } = publicEvidence(JSON.stringify(snapshots[0]));
  const controls = { syntheticWeb: true };
  await assert.rejects(f.work({ async run(input, request) {
    assert.match(input, new RegExp(seed));
    assert.equal(f.context().publicPages, undefined);
    request?.onHostedWebItem?.(item);
    f.document("places/quiet-garden.md", place, `External fixture [source: ${id}]`);
    return { threadId: "hosted-thread", reply: `Проверила источник. ${url}`, usage };
  } }, (worker) => worker.runNext(signal), {
    ...controls, checkpoint(phase) { if (phase === "prepared") throw new Error("checkpoint"); },
  }), /checkpoint/);
  assert.equal(f.git.head(), f.initial);
  f.reopen();
  const projection = sourcePath(f.workspace, id);
  const missing = join(f.directory, "held-projection");
  renameSync(projection, missing);
  await assert.rejects(f.work(unavailable, async () => assert.fail("Missing evidence must block recovery."), controls),
    /Hosted source projection is missing/);
  assert.equal(f.git.head(), f.initial);
  renameSync(missing, projection);
  await f.work(unavailable, async (worker) => {
    assert.equal(await worker.deliverNext({ async replyToTopic() { return 100; } }, signal), true);
  }, controls);
  const checkpoint = join(f.directory, "hosted-checkpoint");
  await backupTopics(f.workspace, checkpoint);
  const restored = await restoreTopics(join(f.directory, "restored-hosted"), "synthetic", checkpoint);
  assert.equal(knowledgeGit(restored).head(), f.git.head());
  const source = readProjectedSourceRecord(restored, id);
  assert.equal(source.external?.url, url);
  assert.equal(source.external?.native?.kind, "open");
  assert.equal(source.external?.native?.content, "snippet");
  assert.equal(source.text, snapshots[0].text);
});

test("expert web withdrawal cancels, recovers and retries while complete access revocation blocks processing", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "hinki-web-consent-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const scope = "expert:fixture";
  const workspace = initializeRuntimeWorkspace(join(directory, "runtime"), scope);
  let now = Date.now() - 120_000;
  const state = openTopicState(join(workspace.host, topicDatabaseName), {
    botId: 7, grantFor: () => undefined, expertProcessing: true,
    now: () => now, batching: { quietMs: 0, capMs: 0 },
  });
  t.after(() => state.close());
  const invite = state.enrollment.create("disposable_hinki_bot", true);
  const token = new URL(invite.link).searchParams.get("start");
  const date = Math.floor(now / 1000) + 1;
  function update(id: number, text: string, threadId = 1) {
    return { update_id: id, message: { message_id: id, text, date, message_thread_id: threadId, is_topic_message: true,
      chat: { type: "private", id: 42 }, from: { id: 42, is_bot: false } } };
  }
  function command(messageId: number, text: string) {
    return state.enrollment.command({ authorId: 42, chatId: 42, updateId: messageId, messageId, date }, text);
  }
  const sources = command(1, "/start " + token)?.prompt;
  assert.ok(sources);
  state.enrollment.notePrompt(42, 42, 1, sources, 2);
  const cloud = command(3, "/consent_sources_v2")?.prompt;
  assert.ok(cloud);
  state.enrollment.notePrompt(42, 42, 1, cloud, 4);
  const offer = command(5, "/consent_cloud_v2");
  assert.match(offer?.text ?? "", /не может проверить каждый/);
  command(6, "/consent_web_v1");
  assert.equal(state.enrollment.webConsentCommand(invite.id), undefined);
  assert.equal(state.access(42, 42), invite.id);
  function enqueue(id: number, text: string, threadId = 1) {
    const event = privateTopicUpdate(update(id, text, threadId));
    assert.equal(event?.kind, "message");
    const turnId = state.accept(event!);
    assert.ok(turnId);
    return turnId;
  }
  const runWorker = (run: Runtime["run"]) => withTopicWorker({
    workspace, state, authorId: 42, grantId: invite.id, runtimeKey: "expert-fixture", runtime: { run },
  }, async (worker) => {
    assert.equal(await worker.runNext(signal), true);
    return worker.deliverNext({ async replyToTopic() { return 900; } }, signal);
  });
  enqueue(10, "Синтетический запрос до согласия.");
  assert.equal(await runWorker(async (_input, request) => {
    assert.equal(request?.onHostedWebItem, undefined);
    return { threadId: "expert-thread", reply: "Готово.", usage };
  }), true);
  now += 60_000;
  const stop = new AbortController();
  let updates = 0;
  let sentId = 11;
  let action: string | undefined;
  await pollTopicIntake({
    async getUpdates() {
      updates += 1;
      if (updates === 1) return [update(11, "/start")];
      if (updates <= 3) return [{ update_id: sentId + 1, callback_query: {
        id: String(sentId + 1), from: { id: 42, is_bot: false }, data: action,
        message: { message_id: sentId++, date, message_thread_id: 1,
          chat: { type: "private", id: 42 }, from: { id: 7, is_bot: true } },
      } }];
      stop.abort();
      return [];
    },
    async replyToTopic(_route, text, _signal, options) {
      const target = text.includes("не может проверить каждый") ? ":yes" : ":web";
      action = options?.keyboard?.inline_keyboard.flat().find((button) => button.callback_data.endsWith(target))?.callback_data;
      return ++sentId;
    },
    async answerCallback() {},
    async removeButtons() {},
  }, state, stop.signal);
  const consent = state.enrollment.webConsentCommand(invite.id);
  assert.equal(consent, "/consent_web_v1");
  assert.equal(state.enrollment.list()[0].consents, 3);
  assert.equal(state.pendingTurns().length, 0);

  const turnId = enqueue(20, "Проверь публичную страницу.");
  const url = "https://www.rfc-editor.org/rfc/rfc2606.html";
  const item = { action: { type: "openPage", url }, results: [
    { type: "text_result", url, title: "RFC 2606", snippet: "Total lines: 239" },
  ] };
  const [snapshot] = hostedSnapshots(item, nativeEvidenceSeed(turnId, 1), new Date().toISOString(), consent);
  const { id } = publicEvidence(JSON.stringify(snapshot));
  assert.equal(await runWorker(async (_input, request) => {
    assert.equal(request?.threadId, "expert-thread");
    assert.equal(request?.authorizeHostedWeb?.(), true);
    request?.onHostedWebItem?.(item);
    writeFileSync(join(workspace.knowledge, "places", "fixture.md"),
      `---\n${JSON.stringify(place)}\n---\nО странице доступны метаданные. [source: ${id}]\n`);
    return { threadId: "expert-thread", reply: `Доступны только метаданные. ${url}`, usage };
  }), true);

  function chooseWeb(allow: boolean, messageId: number) {
    const settings = state.enrollment.command({ authorId: 42, chatId: 42, updateId: messageId - 1,
      messageId: messageId - 1, date }, "/start", true, true);
    assert.ok(settings?.card);
    const route = { chatId: 42, threadId: 1 };
    state.enrollment.noteCard(42, route, settings.card, messageId);
    const web = state.enrollment.callback({ botId: 7, authorId: 42, route, messageId,
      updateId: messageId + 1, data: `hk:${settings.card.token}:web` }, true)?.next;
    assert.ok(web?.card);
    state.enrollment.noteCard(42, route, web.card, messageId + 2);
    const result = state.enrollment.callback({ botId: 7, authorId: 42, route, messageId: messageId + 2,
      updateId: messageId + 3, data: `hk:${web.card.token}:${allow ? "yes" : "no"}` }, true);
    assert.ok(result);
  }

  const git = knowledgeGit(workspace);
  const beforeWithdrawal = git.head();
  const original = "Синтетический запрос во время отзыва веб-поиска.";
  const interruptedId = enqueue(21, original);
  const otherId = enqueue(22, "Продолжение во второй теме.", 2);
  const draft = join(workspace.knowledge, "places", "withdrawal.md");
  const writeDraft = (body: string) => writeFileSync(draft,
    `---\n${JSON.stringify({ ...place, id: route.id })}\n---\n${body} [source: ${interruptedId}]\n`);
  const replies: [number | null, string][] = [];
  const labels: string[] = [];
  const deleted: number[] = [];
  const progress = topicProgress({
    async replyToTopic(_route, text) { labels.push(text); return 901 + labels.length; },
    async editProgress(_chat, _message, text) { labels.push(text); },
    async deleteProgress(_chat, messageId) { deleted.push(messageId); },
    async typeInTopic() {},
  }, state, () => now);
  const transport = { async replyToTopic(route: { threadId: number | null }, text: string) {
    replies.push([route.threadId, text]); return 999 + replies.length;
  } };
  const controls = { workspace, state, authorId: 42, grantId: invite.id, runtimeKey: "expert-fixture" };
  let activity: Parameters<typeof progress>[0];
  const attempts: string[] = [];
  await withTopicWorker({ ...controls, runtime: { async run(_input, request) {
    if (request?.authorizeHostedWeb?.()) {
      attempts.push("cancelled");
      request.onThreadStarted?.("expert-thread");
      request.onWebActivity?.(true);
      await progress(activity, signal);
      assert.match(labels[0], /в интернете/);
      chooseWeb(false, 100);
      assert.equal(state.enrollment.webConsentCommand(invite.id), undefined);
      assert.equal(state.access(42, 42), invite.id);
      const abort = request.signal!;
      await assert.rejects(delay(2_000, undefined, { signal: abort }), { name: "AbortError" });
      assert.equal(activity, undefined);
      now += 1_800;
      await progress(activity, signal);
      assert.match(labels.at(-1)!, /в очереди/);
      writeDraft("Discarded draft.");
      throw new CodexTurnError("Stopped", "expert-thread", true);
    }
    assert.equal(request?.onHostedWebItem, undefined);
    assert.equal(request?.threadId, undefined);
    const metadata = JSON.parse(readFileSync(join(workspace.cwd, "current-turn.json"), "utf8"));
    if (metadata.messages[0].text === original) {
      attempts.push("retry");
      assert.match(metadata.retryFeedback, /Hosted web permission changed/);
      writeDraft("Verified retry.");
      return { threadId: "after-withdrawal", reply: "Сохранено без веб-поиска.", usage };
    }
    attempts.push("other topic");
    return { threadId: "other-topic", reply: "Вторая тема обработана.", usage };
  } } }, async (worker) => {
    assert.equal(await worker.runNext(signal, (status) => { activity = status; }), true);
    assert.equal(git.head(), beforeWithdrawal);
    assert.equal(validateKnowledge(workspace).files.has("places/withdrawal.md"), false);
    assert.equal(state.turnInputs(interruptedId)[0].source.text, original);
    assert.equal(await worker.deliverNext(transport, signal), false);
    assert.equal(await worker.runNext(signal), true);
    assert.equal(await worker.deliverNext(transport, signal), true);
    assert.deepEqual(replies, [[2, "Вторая тема обработана."]]);
    assert.ok(state.turnInputs(otherId).length);
    now += 60_000;
    assert.equal(await worker.runNext(signal), true);
    assert.equal(await worker.deliverNext(transport, signal), true);
    assert.equal(await worker.deliverNext(transport, signal), false);
    await progress(undefined, signal);
    assert.deepEqual(deleted, [902]);
    assert.deepEqual(state.progressMessages(), []);
  });
  assert.deepEqual(attempts, ["cancelled", "other topic", "retry"]);
  assert.deepEqual(replies, [[2, "Вторая тема обработана."], [1, "Сохранено без веб-поиска."]]);
  assert.deepEqual(git.commitDetails(git.head()).parents, [beforeWithdrawal]);

  chooseWeb(true, 110);
  const unverifiedId = enqueue(24, "Синтетический запрос с неподтверждённой остановкой.", 3);
  await assert.rejects(withTopicWorker({ ...controls, runtime: { async run(_input, request) {
    assert.equal(request?.authorizeHostedWeb?.(), true);
    request?.onThreadStarted?.("unverified-thread");
    chooseWeb(false, 120);
    chooseWeb(true, 130);
    assert.equal(state.enrollment.webConsentCommand(invite.id), consent);
    assert.equal(request?.authorizeHostedWeb?.(), false);
    await assert.rejects(delay(2_000, undefined, { signal: request?.signal }), { name: "AbortError" });
    writeDraft("Still held for inspection.");
    throw new CodexTurnError("Unverified stop", "unverified-thread");
  } } }, (worker) => worker.runNext(signal)), /without verified writer shutdown/);
  assert.equal(state.activeTurn()?.turnId, unverifiedId);
  assert.match(readFileSync(draft, "utf8"), /Still held for inspection/);
  assert.deepEqual(git.commitDetails(git.head()).parents, [beforeWithdrawal]);
  await assert.rejects(withTopicWorker({ ...controls, runtime: unavailable }, async () => {}),
    /Verify all prior writers have stopped/);
  await withTopicWorker({ ...controls, interruptedWritersStopped: true, runtime: unavailable }, async () => {});

  enqueue(23, "Синтетический запрос до отзыва.");
  assert.equal(await runWorker(async (_input, request) => {
    assert.equal(request?.authorizeHostedWeb?.(), true);
    assert.equal(state.enrollment.revokeAccess(invite.id), true);
    assert.equal(request?.authorizeHostedWeb?.(), false);
    await assert.rejects(delay(2_000, undefined, { signal: request?.signal }), { name: "AbortError" });
    throw new CodexTurnError("Access revoked", "after-withdrawal", true);
  }), false);
  assert.equal(state.access(42, 42), undefined);
  await withTopicWorker({ ...controls, runtime: unavailable }, async (worker) => {
    assert.equal(await worker.runNext(signal), false);
    assert.equal(await worker.deliverNext(transport, signal), false);
  });
  const checkpoint = join(directory, "checkpoint");
  await backupTopics(workspace, checkpoint);
  const restored = await restoreTopics(join(directory, "restored"), scope, checkpoint);
  const source = readProjectedSourceRecord(restored, id);
  assert.equal(source.external?.native?.content, "metadata");
  assert.equal(source.external?.native?.consent, consent);
});

test("capability help is durable and free of model work while mixed input reaches the existing thread", async (t) => {
  const f = fixture(t);
  const prior = f.enqueue(201, 11, "После дождя тропа скользкая.");
  const runtime: Runtime = { async run(_input, options) {
    const { text } = f.context().messages[0];
    if (text.startsWith("После")) {
      assert.equal(options?.threadId, undefined);
    } else {
      assert.equal(text, "Что ты умеешь? В субботу очередь длиннее.");
      assert.equal(options?.threadId, "existing-help-thread");
      assert.deepEqual(f.context().transcript, []);
    }
    return { threadId: "existing-help-thread", reply: "Учту.", usage };
  } };
  const deliver = { async replyToTopic() {
    return 204;
  } };
  await f.work(runtime, async (worker) => {
    assert.equal(await worker.runNext(signal), true);
    await worker.deliverNext(deliver, signal);
  });
  const instructions = join(f.workspace.cwd, "AGENTS.md");
  const context = readFileSync(join(f.workspace.cwd, "current-turn.json"));
  chmodSync(instructions, 0o600);
  writeFileSync(instructions, "Stale instructions");
  const question = f.enqueue(202, 11, "Что ты умеешь?");
  await f.work(unavailable, async (worker) => {
    assert.equal(await worker.runNext(signal), true);
    assert.deepEqual(readFileSync(join(f.workspace.cwd, "current-turn.json")), context);
    assert.match(readFileSync(instructions, "utf8"), /You are Hinki's Knowledge Engineer/);
    assert.deepEqual(f.sql("SELECT sessionId FROM topic_turns ORDER BY rowid").map((row) => row.sessionId),
      ["existing-help-thread", null]);
    assert.deepEqual(f.sql("SELECT turnId, outcome, attempt FROM topic_attempt_metrics ORDER BY rowid"),
      [{ turnId: prior, outcome: "completed", attempt: 1 }, { turnId: question, outcome: "built-in", attempt: 0 }]);
    await worker.deliverNext({ async replyToTopic(...args) {
      assert.match(args[1], /Я инженер знаний Hinki/);
      return 205;
    } }, signal);
  });
  assert.equal(f.git.head(), f.initial);
  assert.equal(f.state.turnInputs(question)[0].source.text, "Что ты умеешь?");
  f.enqueue(203, 11, "Что ты умеешь? В субботу очередь длиннее.");
  await f.work(runtime, async (worker) => {
    assert.equal(await worker.runNext(signal), true);
  });
});
