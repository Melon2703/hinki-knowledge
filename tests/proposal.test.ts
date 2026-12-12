import assert from "node:assert/strict";
import { test } from "node:test";
import { localModel } from "../src/proposal.ts";

const digest = "a".repeat(64);
const model = "test:1b";
const context = { sources: [{ source: 1, text: "В Мцхете тише утром. В августе особенно." }], candidates: [] };
const envelope = (value: unknown, done_reason = "stop") =>
  new Response(JSON.stringify({ done: true, done_reason, message: { content: JSON.stringify(value) } }));
const inventory = () => new Response(JSON.stringify({ models: [{ name: model, digest, size: 12345 }] }));
const proposal = {
  action: "review", question: null, response: "other",
  claims: [{
    subject: { name: "Мцхета", kind: "place", region: null, match: null },
    kind: "observation", content: "Тише утром.", conditions: "Особенно в августе.", rationale: null,
    stops: [], corrects: null, evidence: [{ source: 1, fragment: 1 }, { source: 1, fragment: 2 }],
  }],
};

test("Ollama adapter pins local weights and resolves fragments to exact originals", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/api\/(tags|chat)$/);
    assert.equal(options.redirect, "error");
    if (url.endsWith("/tags")) return inventory();
    const body = JSON.parse(String(options.body));
    assert.equal(body.options.num_ctx, 4096);
    assert.equal(body.options.num_predict, 1400);
    assert.equal(body.stream, false);
    const input = JSON.parse(body.messages[1].content);
    assert.deepEqual(input.sources[0].fragments.map((part: { text: string }) => part.text),
      ["В Мцхете тише утром.", "В августе особенно."]);
    return envelope(proposal);
  });
  const result = await localModel(model, digest)(context, AbortSignal.timeout(1000));
  assert.deepEqual((result as { claims: { evidence: unknown }[] }).claims[0].evidence, [
    { source: 1, quote: "В Мцхете тише утром." }, { source: 1, quote: "В августе особенно." },
  ]);
});

test("Ollama adapter rejects unavailable, malformed, truncated, oversized and ungrounded answers", async (t) => {
  let response: () => Response;
  t.mock.method(globalThis, "fetch", async (url: string) => url.endsWith("/tags") ? inventory() : response());
  const provider = localModel(model, digest);
  const generate = () => provider(context, AbortSignal.timeout(1000));
  response = () => new Response("", { status: 503 });
  await assert.rejects(generate, /Local generation failed/);
  response = () => new Response("{invalid envelope");
  await assert.rejects(generate, SyntaxError);
  response = () => envelope(proposal, "length");
  await assert.rejects(generate, /truncated/);
  response = () => new Response("x".repeat(70_000));
  await assert.rejects(generate, /Oversized/);
  response = () => envelope({ ...proposal, claims: [{ ...proposal.claims[0], evidence: [{ source: 1, fragment: 3 }] }] });
  await assert.rejects(generate, /outside the provided fragments/);
  assert.throws(() => localModel("test:cloud", digest), /local model/);
});
