import assert from "node:assert/strict";
import { test } from "node:test";
import type { Usage } from "@openai/codex-sdk";
import { usageDelta } from "../eval/stage14-benchmark.ts";

const first: Usage = {
  input_tokens: 100, cached_input_tokens: 40, cache_write_input_tokens: 60,
  output_tokens: 10, reasoning_output_tokens: 5,
};

test("stage 1.4 accounting uses same-thread differences and keeps overlapping fields separate", () => {
  assert.deepEqual(usageDelta(first), { ...first, noncachedInput: 60, inputPlusOutput: 110 });
  assert.deepEqual(usageDelta({
    input_tokens: 225, cached_input_tokens: 115, cache_write_input_tokens: 110,
    output_tokens: 30, reasoning_output_tokens: 5,
  }, first), {
    input_tokens: 125, cached_input_tokens: 75, cache_write_input_tokens: 50,
    output_tokens: 20, reasoning_output_tokens: 0, noncachedInput: 50, inputPlusOutput: 145,
  });
});

test("stage 1.4 accounting rejects a regression or an inconsistent breakdown", () => {
  assert.throws(() => usageDelta({ ...first, input_tokens: 99 }, first), /cumulative/);
  assert.throws(() => usageDelta({ ...first, cached_input_tokens: 101 }), /breakdown/);
  assert.throws(() => usageDelta({ ...first, reasoning_output_tokens: 11 }), /breakdown/);
});
