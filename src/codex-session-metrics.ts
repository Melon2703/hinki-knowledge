import { closeSync, constants, existsSync, fstatSync, openSync, readdirSync, readSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const count = z.number().int().nonnegative();
const usage = z.object({
  input_tokens: count, cached_input_tokens: count, cache_write_input_tokens: count,
  output_tokens: count, reasoning_output_tokens: count,
});
const window = z.object({ used_percent: z.number().nonnegative(), window_minutes: count, resets_at: count });
const limits = z.object({
  limit_id: z.string().nullable().optional(), plan_type: z.string().nullable().optional(),
  primary: window.nullish(), secondary: window.nullish(),
});
const record = z.object({
  timestamp: z.iso.datetime(), type: z.string(),
  payload: z.object({
    type: z.string().optional(), turn_id: z.string().optional(), thread_id: z.string().optional(),
    response_id: z.string().min(1).optional(), turn_token_usage: usage.optional(),
    rate_limits: limits.nullish(),
  }),
});

type LimitSnapshot = { observedAt: string; limits: z.infer<typeof limits> };
export type NativeTurnMetrics = {
  modelCalls: number;
  turnUsage: z.infer<typeof usage>;
  firstLimitSnapshot?: LimitSnapshot;
  lastLimitSnapshot?: LimitSnapshot;
};

// Native rollouts are optional and their format can change independently of the SDK.
// Keep this lookup bounded, host-only, and outside the critical path for correctness.
export function readNativeTurnMetrics(codexHome: string, threadId: string, startedAt: number): NativeTurnMetrics | undefined {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(threadId)) return;
  try {
    const createdAt = Number.parseInt(threadId.replaceAll("-", "").slice(0, 12), 16);
    const paths = [0, -1, 1].flatMap((day) => {
      // The filename date is local to the CLI, while UUIDv7 timestamps are UTC.
      const date = new Date(createdAt + day * 86_400_000).toISOString().slice(0, 10).replaceAll("-", "/");
      const directory = join(codexHome, "sessions", date);
      return (existsSync(directory) ? readdirSync(directory) : [])
        .filter((name) => name.startsWith("rollout-") && name.endsWith("-" + threadId + ".jsonl"))
        .map((name) => join(directory, name));
    });
    if (paths.length !== 1) return;
    const fd = openSync(paths[0]!, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let lines: string[];
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1) return;
      const size = Math.min(stat.size, 512 * 1024);
      const bytes = Buffer.alloc(size);
      if (readSync(fd, bytes, 0, size, stat.size - size) !== size) return;
      lines = bytes.toString("utf8").split("\n");
      if (size < stat.size) lines.shift();
    } finally { closeSync(fd); }

    let turnId: string | undefined;
    let complete = false;
    let turnUsage: NativeTurnMetrics["turnUsage"] | undefined;
    let firstLimitSnapshot: LimitSnapshot | undefined;
    let lastLimitSnapshot: LimitSnapshot | undefined;
    const responses = new Set<string>();
    for (const line of lines) {
      if (!/"(?:task_started|task_complete|token_count|token_usage_record)"/.test(line)) continue;
      const parsed = record.safeParse(JSON.parse(line));
      if (!parsed.success) continue;
      const { timestamp, type, payload } = parsed.data;
      if (type === "event_msg" && payload.type === "task_started") {
        turnId = Date.parse(timestamp) >= startedAt ? payload.turn_id : undefined;
        complete = false;
        responses.clear();
        turnUsage = firstLimitSnapshot = lastLimitSnapshot = undefined;
      } else if (turnId && !complete) {
        if (type === "event_msg" && payload.type === "task_complete") {
          complete = payload.turn_id === turnId;
        } else if (type === "token_usage_record" && payload.thread_id === threadId && payload.turn_id === turnId
          && payload.response_id && payload.turn_token_usage) {
          responses.add(payload.response_id);
          turnUsage = payload.turn_token_usage;
        } else if (type === "event_msg" && payload.type === "token_count" && payload.rate_limits
          && (payload.rate_limits.primary || payload.rate_limits.secondary)) {
          lastLimitSnapshot = { observedAt: timestamp, limits: payload.rate_limits };
          firstLimitSnapshot ??= lastLimitSnapshot;
        }
      }
    }
    if (complete && turnUsage && responses.size) {
      return { modelCalls: responses.size, turnUsage, firstLimitSnapshot, lastLimitSnapshot };
    }
  } catch {
    // Missing, truncated or unreadable local telemetry cannot block a reply.
  }
}
