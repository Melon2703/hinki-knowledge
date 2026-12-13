import { Codex } from "@openai/codex-sdk";
import type { ModelReasoningEffort, ThreadEvent, ThreadOptions, Usage } from "@openai/codex-sdk";
import { assertRuntimeConfiguration, runtimeEnvironment } from "./runtime-workspace.ts";
import type { RuntimeWorkspace } from "./runtime-workspace.ts";

type Thread = {
  runStreamed(input: string, options: { signal?: AbortSignal }): Promise<{ events: AsyncIterable<ThreadEvent> }>;
};

type ThreadClient = {
  startThread(options: ThreadOptions): Thread;
  resumeThread(id: string, options: ThreadOptions): Thread;
};

export type CodexTurnResult = { threadId: string; reply: string; usage: Usage };

export class CodexTurnError extends Error {
  readonly candidateThreadId?: string;

  constructor(message: string, candidateThreadId?: string) {
    super(message);
    this.name = "CodexTurnError";
    this.candidateThreadId = candidateThreadId;
  }
}

export function createCodexRuntime(
  workspace: RuntimeWorkspace,
  settings: { model?: string; modelReasoningEffort?: ModelReasoningEffort } = {},
  client?: ThreadClient,
) {
  const options: ThreadOptions = {
    model: settings.model,
    modelReasoningEffort: settings.modelReasoningEffort,
    workingDirectory: workspace.cwd,
    skipGitRepoCheck: true,
    approvalPolicy: "never",
    webSearchMode: "disabled",
  };

  return {
    async run(input: string, { threadId, signal }: { threadId?: string; signal?: AbortSignal } = {}): Promise<CodexTurnResult> {
      signal?.throwIfAborted();
      const sdk = client ?? (() => {
        assertRuntimeConfiguration(workspace);
        return new Codex({ env: runtimeEnvironment(workspace) });
      })();
      let candidate = threadId;
      let observedThread = false;
      let reply: string | undefined;
      let usage: Usage | undefined;
      let failure: string | undefined;
      try {
        const thread = threadId ? sdk.resumeThread(threadId, options) : sdk.startThread(options);
        const { events } = await thread.runStreamed(input, { signal });
        for await (const event of events) {
          switch (event.type) {
            case "thread.started":
              if (candidate && candidate !== event.thread_id) failure ??= "Codex returned an unexpected thread ID";
              candidate = event.thread_id;
              observedThread = true;
              break;
            case "item.completed":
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
              break;
          }
        }
      } catch {
        failure ??= "Codex stream did not exit cleanly";
      }
      if (signal?.aborted) {
        const error = new CodexTurnError("Codex turn was aborted", candidate);
        error.name = "AbortError";
        throw error;
      }
      if (failure || !observedThread || !candidate || !usage || !reply?.trim()) {
        throw new CodexTurnError(failure ?? "Codex turn ended without a thread ID, successful terminal event and final reply", candidate);
      }
      return { threadId: candidate, reply, usage };
    },
  };
}
