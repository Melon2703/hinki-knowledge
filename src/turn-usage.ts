import assert from "node:assert/strict";
import type { Usage } from "@openai/codex-sdk";

export const usageKeys = [
  "input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens", "reasoning_output_tokens",
] as const;

export function usageDelta(current: Usage, sameThreadPrevious?: Usage) {
  const delta = { ...current };
  for (const key of usageKeys) {
    delta[key] -= sameThreadPrevious?.[key] ?? 0;
    assert(Number.isSafeInteger(delta[key]) && delta[key] >= 0, "Unusable cumulative Codex usage");
  }
  assert(delta.cached_input_tokens <= delta.input_tokens && delta.reasoning_output_tokens <= delta.output_tokens,
    "Unusable Codex usage breakdown");
  return {
    ...delta,
    noncachedInput: delta.input_tokens - delta.cached_input_tokens,
    inputPlusOutput: delta.input_tokens + delta.output_tokens,
  };
}
