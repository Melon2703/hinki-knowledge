import { realpathSync } from "node:fs";
import { relative } from "node:path";
import { Codex } from "@openai/codex-sdk";
import type { Input, ModelReasoningEffort, ThreadEvent, ThreadOptions, Usage } from "@openai/codex-sdk";
import { readNativeTurnMetrics } from "./codex-session-metrics.ts";
import type { NativeTurnMetrics } from "./codex-session-metrics.ts";
import { codexProcessTable, verifyCodexWritersStopped } from "./codex-writer-exit.ts";
import { assertRuntimeConfiguration, readRegularFile, runtimeEnvironment } from "./runtime-workspace.ts";
import type { RuntimeWorkspace } from "./runtime-workspace.ts";

type Thread = {
  runStreamed(input: Input, options: { signal?: AbortSignal }): Promise<{ events: AsyncIterable<ThreadEvent> }>;
};

type ThreadClient = {
  startThread(options: ThreadOptions): Thread;
  resumeThread(id: string, options: ThreadOptions): Thread;
};

export type CodexTurnResult = {
  threadId: string; reply: string; usage: Usage; nativeMetrics?: NativeTurnMetrics; verifyWriterStopped?: () => Promise<boolean>;
};
export type CodexToolItem = "command_execution" | "file_change" | "mcp_tool_call" | "web_search";
export const knowledgeCodexSettings = { model: "gpt-6-luna", modelReasoningEffort: "medium" } as const;
type CodexSettings = { model: string; modelReasoningEffort: ModelReasoningEffort };
const reasoningEfforts: readonly ModelReasoningEffort[] = [
  "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent",
];

export function resolveCodexSettings(model?: string, effort?: string): CodexSettings {
  const selectedModel = model ?? knowledgeCodexSettings.model;
  const selectedEffort = effort ?? knowledgeCodexSettings.modelReasoningEffort;
  const modelReasoningEffort = reasoningEfforts.find((value) => value === selectedEffort);
  if (!/^[a-z0-9][a-z0-9._-]{0,99}$/.test(selectedModel) || !modelReasoningEffort) {
    throw new Error("Invalid Codex model or reasoning effort.");
  }
  return { model: selectedModel, modelReasoningEffort };
}

export class CodexTurnError extends Error {
  readonly candidateThreadId?: string;
  readonly processExitedCleanly: boolean;
  readonly accessPaused: boolean;

  constructor(message: string, candidateThreadId?: string, processExitedCleanly = false, accessPaused = false) {
    super(message);
    this.name = "CodexTurnError";
    this.candidateThreadId = candidateThreadId;
    this.processExitedCleanly = processExitedCleanly;
    this.accessPaused = accessPaused;
  }
}

function abortedTurn(candidate: string | undefined, writerStopped: boolean) {
  const error = new CodexTurnError("Codex turn was aborted", candidate, writerStopped);
  error.name = "AbortError";
  return error;
}

export function createCodexRuntime(workspace: RuntimeWorkspace, settings: CodexSettings = knowledgeCodexSettings,
  client?: ThreadClient, codexPathOverride?: string) {
  const options: ThreadOptions = {
    ...settings,
    workingDirectory: workspace.cwd,
    skipGitRepoCheck: true,
    approvalPolicy: "never",
    webSearchMode: "disabled",
  };

  return {
    async run(input: string, { threadId, signal, images, onThreadStarted, onToolItemCompleted, onHostedWebItem, authorizeHostedWeb, onWebActivity }: {
      threadId?: string; signal?: AbortSignal; images?: readonly string[]; onThreadStarted?: (id: string) => void;
      onToolItemCompleted?: (type: CodexToolItem) => void;
      onHostedWebItem?: (item: unknown) => void;
      authorizeHostedWeb?: () => boolean;
      onWebActivity?: (running: boolean) => void;
    } = {}): Promise<CodexTurnResult> {
      if (signal?.aborted) throw abortedTurn(threadId, true);
      for (const path of images ?? []) {
        if (!/^media\/[a-f0-9]{64}\.jpg$/.test(relative(workspace.cwd, path))
          || (!client && (realpathSync(path) !== path || readRegularFile(path, 640_000).length < 3))) {
          throw new CodexTurnError("Native image is outside the approved media projection", undefined, true);
        }
      }
      const sdk = client ?? (() => {
        assertRuntimeConfiguration(workspace);
        return new Codex({ env: runtimeEnvironment(workspace), codexPathOverride });
      })();
      let candidate = threadId;
      let observedThread = false;
      let reply: string | undefined;
      let usage: Usage | undefined;
      let failure: string | undefined;
      let processExitedCleanly = false;
      let accessPaused = false;
      const accessFailure = /\b(?:401|403|429|unauthorized|forbidden|quota|rate[ -]limit|usage[ -]limit|authentication|login required)\b/i;
      const observeWriters = !client && Boolean(onHostedWebItem);
      const writerBaseline = observeWriters ? await codexProcessTable() : undefined;
      const verifyWriterStopped = observeWriters
        ? async () => Boolean(writerBaseline && await verifyCodexWritersStopped(writerBaseline))
        : undefined;
      if (signal?.aborted) throw abortedTurn(candidate, true);
      if (onHostedWebItem && !authorizeHostedWeb?.()) {
        throw new CodexTurnError("Hosted web search is not authorized.", undefined, true);
      }
      let streamSettled = false;
      async function consumeStream() {
        const turnOptions: ThreadOptions = onHostedWebItem ? { ...options, webSearchMode: "live" } : options;
        const thread = threadId ? sdk.resumeThread(threadId, turnOptions) : sdk.startThread(turnOptions);
        const payload: Input = images?.length ? [
          { type: "text", text: input },
          ...images.map((path) => ({ type: "local_image" as const, path })),
        ] : input;
        const { events } = await thread.runStreamed(payload, { signal });
        const webCalls = new Set<string>();
        for await (const event of events) {
          if (signal?.aborted) continue;
          switch (event.type) {
            case "thread.started":
              if (candidate && candidate !== event.thread_id) failure ??= "Codex returned an unexpected thread ID";
              candidate = event.thread_id;
              observedThread = true;
              onThreadStarted?.(candidate);
              break;
            case "item.started":
              if (onHostedWebItem && event.item.type === "web_search") {
                webCalls.add(event.item.id);
                onWebActivity?.(true);
              }
              break;
            case "item.completed":
              if (event.item.type === "web_search") {
                if (webCalls.delete(event.item.id) && !webCalls.size) onWebActivity?.(false);
                onHostedWebItem?.(event.item);
              }
              if (event.item.type === "command_execution" || event.item.type === "file_change"
                || event.item.type === "mcp_tool_call" || event.item.type === "web_search") {
                onToolItemCompleted?.(event.item.type);
              }
              if (event.item.type === "agent_message"
                && (event.item.phase === undefined || event.item.phase === "final_answer")) {
                reply = event.item.text;
              }
              break;
            case "turn.completed":
              if (usage) failure ??= "Codex returned multiple terminal successes";
              usage = event.usage;
              break;
            case "turn.failed":
            case "error":
              failure ??= "Codex reported a failed turn";
              accessPaused ||= accessFailure.test(event.type === "error" ? event.message : event.error.message);
              break;
          }
        }
        processExitedCleanly = true;
      }
      const startedAt = Date.now();
      const stream = consumeStream().catch((error: unknown) => {
        accessPaused ||= error instanceof Error && accessFailure.test(error.message);
        failure ??= "Codex stream did not exit cleanly";
      }).finally(() => { streamSettled = true; });
      if (onHostedWebItem && signal) {
        // A CLI or descendant with inherited pipes can keep the SDK iterator blocked.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const deadline = Promise.withResolvers<void>();
        const startDeadline = () => { timer = setTimeout(deadline.resolve, 5_000); };
        if (signal.aborted) startDeadline();
        else signal.addEventListener("abort", startDeadline, { once: true });
        try { await Promise.race([stream, deadline.promise]); }
        finally {
          signal.removeEventListener("abort", startDeadline);
          clearTimeout(timer);
        }
      } else {
        await stream;
      }
      if (signal?.aborted || (onHostedWebItem && !authorizeHostedWeb?.())) {
        // SDK AbortError and stdout EOF can precede even the direct child's exit.
        const stopped = streamSettled && await verifyWriterStopped?.() === true;
        throw abortedTurn(candidate, stopped);
      }
      if (failure || !observedThread || !candidate || !usage || !reply?.trim()) {
        throw new CodexTurnError(failure ?? "Codex turn ended without a thread ID, successful terminal event and final reply",
          candidate, processExitedCleanly, accessPaused);
      }
      const nativeMetrics = client ? undefined : readNativeTurnMetrics(workspace.codexHome, candidate, startedAt);
      return { threadId: candidate, reply, usage, ...(nativeMetrics && { nativeMetrics }),
        ...(verifyWriterStopped && { verifyWriterStopped }) };
    },
  };
}
