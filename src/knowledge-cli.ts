import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { inboxPath } from "./inbox.ts";
import { openKnowledge, WorkflowError } from "./knowledge.ts";

const directory = fileURLToPath(new URL("../knowledge/", import.meta.url));
const usage = `Usage:
  pnpm knowledge list
  pnpm knowledge show <id>
  pnpm knowledge start <synthetic|authorized-test> <submission-id> [...]
  pnpm knowledge dismiss <id> "<reason>"
  pnpm knowledge draft <id> <base-revision> <markdown-file> [related-submission-id ...]
  pnpm knowledge prepare <id> <revision> [question-file]
  pnpm knowledge record <id> <reply-submission-id>
  pnpm knowledge save <id> <revision>`;

function revision(value: string, minimum = 0) {
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < minimum) {
    throw new WorkflowError("Invalid revision.");
  }
  return number;
}

function run(workflow: ReturnType<typeof openKnowledge>, args: string[]) {
  const [command, id, value, file, ...rest] = args;
  if (command === "list" && args.length === 1) return workflow.list();
  if (command === "show" && args.length === 2) return workflow.show(id);
  if (command === "start" && (id === "synthetic" || id === "authorized-test") && args.length >= 3) {
    return { id: workflow.start(id, args.slice(2)) };
  }
  if (command === "dismiss" && args.length === 3) {
    workflow.dismiss(id, value);
    return { id, state: "completed" };
  }
  if (command === "draft" && args.length >= 4) {
    return { revision: workflow.draft(id, revision(value), readFileSync(file, "utf8"), rest) };
  }
  if (command === "prepare" && (args.length === 3 || args.length === 4)) {
    return workflow.prepare(id, revision(value), file === undefined ? undefined : readFileSync(file, "utf8"));
  }
  if (command === "record" && args.length === 3) return workflow.record(id, value);
  if (command === "save" && args.length === 3) return { path: workflow.save(id, revision(value, 1)) };
  throw new WorkflowError(usage);
}

process.umask(0o077);
try {
  const workflow = openKnowledge(inboxPath, directory);
  try {
    console.log(JSON.stringify(run(workflow, process.argv.slice(2)), null, 2));
  } finally {
    workflow.close();
  }
} catch (error) {
  console.error(error instanceof WorkflowError ? error.message : "Could not complete the local knowledge command.");
  process.exitCode = 1;
}
