import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { CodexTurnError } from "../src/codex-runtime.ts";
import { knowledgeGit } from "../src/knowledge-git.ts";
import { validateKnowledge } from "../src/knowledge-workspace.ts";
import { initializeRuntimeWorkspace } from "../src/runtime-workspace.ts";
import { TelegramError, privateTopicUpdate } from "../src/telegram.ts";
import { pollTopicIntake } from "../src/topic-bot.ts";
import { openTopicState } from "../src/topic-state.ts";
import { withTopicWorker } from "../src/topic-worker.ts";

type WorkerOptions = Parameters<typeof withTopicWorker>[0];
type Runtime = WorkerOptions["runtime"];
const usage = {
  input_tokens: 12, cached_input_tokens: 2, cache_write_input_tokens: 0, output_tokens: 3, reasoning_output_tokens: 1,
};
const clock = 1_800_000_001_000;
const signal = new AbortController().signal;
const place = { id: "79b61a32-f10f-45cf-8db0-fa6dbb82e964", kind: "place", name: "Тихий сад" };
const route = { id: "ce8535da-ed39-4a1a-ae06-bf820268133e", kind: "route", name: "Утро в саду" };

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "hinki-worker-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const workspace = initializeRuntimeWorkspace(join(directory, "runtime"), "synthetic");
  const git = knowledgeGit(workspace);
  const initial = git.head();
  const path = join(workspace.host, "topics.sqlite");
  let time = clock;
  let active = true;
  let state = open();
  t.after(() => state.close());
  function open() {
    return openTopicState(path, {
      botId: 7, now: () => time,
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
    workspace, git, sql, initial, update,
    get state() { return state; },
    revoke() { active = false; },
    advance() { time += 60_000; },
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
