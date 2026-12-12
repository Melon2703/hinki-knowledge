import { statSync } from "node:fs";
import { inboxPath, openInbox } from "./inbox.ts";

function main() {
  const [command, id, ...rest] = process.argv.slice(2);
  if (rest.length || !(command === "list" && !id || command === "show" && id)) {
    console.error("Usage: pnpm inbox list | pnpm inbox show <submission-id>");
    process.exitCode = 1;
    return;
  }
  const inbox = statSync(inboxPath, { throwIfNoEntry: false }) && openInbox(inboxPath, true);
  try {
    if (command === "list") {
      console.log(JSON.stringify(inbox?.list() ?? [], null, 2));
      return;
    }
    const item = id && inbox?.get(id);
    if (item) {
      console.log(JSON.stringify(item, null, 2));
    } else {
      console.error("Submission not found.");
      process.exitCode = 1;
    }
  } finally {
    inbox?.close();
  }
}

try {
  main();
} catch {
  console.error("Could not read the local inbox.");
  process.exitCode = 1;
}
