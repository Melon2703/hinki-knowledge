import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

type ProcessTable = Map<number, { parent: number; started: string }>;

export async function codexProcessTable(): Promise<ProcessTable | undefined> {
  // This check relies on Darwin reparenting orphans to launchd (PID 1).
  if (process.platform !== "darwin") return;
  const snapshot = new Promise<ProcessTable | undefined>((resolve) => {
    const probe = execFile("/bin/ps", ["-ax", "-o", "pid=,ppid=,lstart="],
      { env: { LC_ALL: "C", TZ: "UTC" }, timeout: 1_000 }, (error, stdout) => {
        if (error || !probe.pid) return resolve(undefined);
        const table: ProcessTable = new Map();
        for (const line of stdout.trim().split("\n")) {
          const fields = /^\s*(\d+)\s+(\d+)\s+(\S.*?)(?:\s*)$/.exec(line);
          if (!fields) return resolve(undefined);
          const [, pid, parent, started] = fields;
          if (!/^\w{3} \w{3}\s+\d{1,2} \d\d:\d\d:\d\d \d{4}$/.test(started) || table.has(Number(pid))) {
            return resolve(undefined);
          }
          table.set(Number(pid), { parent: Number(parent), started });
        }
        if (table.get(probe.pid)?.parent !== process.pid || !table.has(process.pid) || table.get(1)?.parent !== 0) {
          return resolve(undefined);
        }
        table.delete(probe.pid);
        resolve(table);
      });
  });
  // A restricted host can reject spawning ps synchronously.
  return snapshot.catch(() => undefined);
}

export function possibleCodexWriters(before: ProcessTable, current: ProcessTable, hostPid = process.pid) {
  for (const [pid, { parent, started }] of current) {
    if (pid === 1 || pid === hostPid || (parent !== hostPid && before.get(pid)?.started === started)) continue;
    const ancestor = current.get(parent);
    // Any surviving invocation must have a new root under this host or launchd.
    // A missing parent or a new orphan is ambiguous, even in another process group.
    if (parent === hostPid || parent === 1 || !ancestor) return true;
  }
  return false;
}

export async function verifyCodexWritersStopped(before: ProcessTable) {
  let clear = false;
  for (const deadline = performance.now() + 5_000; performance.now() < deadline;) {
    const current = await codexProcessTable();
    if (!current) return false;
    if (!possibleCodexWriters(before, current)) {
      if (clear) return true;
      clear = true;
    } else {
      clear = false;
    }
    await delay(100);
  }
  return false;
}
