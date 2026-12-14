import { execFileSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";

const systemReads = ["/System/Library", "/usr/lib", "/usr/share/icu", "/usr/share/locale",
  "/Library/Apple/System/Library", "/private/var/db/dyld", "/System/Volumes/Preboot/Cryptexes/OS/System/Library"];
const xcodePython = "/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework";
export const mediaPython = "/Library/Developer/CommandLineTools/usr/bin/python3";

function expand(path: string, loader: string, executable: string) {
  if (path.startsWith("@loader_path/")) return resolve(dirname(loader), path.slice(13));
  if (path.startsWith("@executable_path/")) return resolve(dirname(executable), path.slice(17));
  return path;
}

function canonicalFile(path: string) {
  try {
    const canonical = realpathSync(path);
    if (statSync(canonical).isFile()) return canonical;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export function mediaExecutableFiles(tool: string) {
  const canonical = canonicalFile(tool);
  if (!canonical) throw new Error("Media executable is unavailable.");
  const executable: string = canonical;
  const files = new Set<string>();

  function inspect(path: string, inheritedPaths: string[]) {
    if (systemReads.some((root) => path.startsWith(root + "/")) || files.has(path)) return;
    if (files.size >= 512) throw new Error("Media executable dependency limit exceeded.");
    files.add(path);
    const load = execFileSync("/usr/bin/otool", ["-l", path], {
      env: { PATH: "/usr/bin:/bin", LC_ALL: "C" }, encoding: "utf8", timeout: 5_000, maxBuffer: 1_000_000,
    });
    const paths = [...load.matchAll(/cmd LC_RPATH\s+cmdsize \d+\s+path (.+?) \(offset \d+\)/g)]
      .map(([, value]) => expand(value, path, executable)).concat(inheritedPaths).filter(isAbsolute);
    for (const [, value] of load.matchAll(/cmd LC_(?:LOAD|LOAD_WEAK|REEXPORT|LAZY_LOAD|LOAD_UPWARD)_DYLIB\s+cmdsize \d+\s+name (.+?) \(offset \d+\)/g)) {
      const candidates = value.startsWith("@rpath/") ? paths.map((root) => resolve(root, value.slice(7)))
        : [expand(value, path, executable)];
      for (const candidate of candidates) {
        if (!isAbsolute(candidate) || systemReads.some((root) => candidate.startsWith(root + "/"))) continue;
        const dependency = canonicalFile(candidate);
        if (dependency) {
          inspect(dependency, paths);
          break;
        }
      }
    }
  }
  inspect(executable, []);
  const python = tool === mediaPython;
  const launcher = python ? canonicalFile(resolve(dirname(executable), "../Resources/Python.app/Contents/MacOS/Python")) : undefined;
  if (launcher) inspect(launcher, []);
  return { executable, files: [...files], python, launcher };
}

export function mediaSandboxProfile(tool: ReturnType<typeof mediaExecutableFiles>, scratch: string, model?: string) {
  const roots = [...systemReads, realpathSync(scratch)];
  if (tool.python) roots.push(xcodePython);
  const readable = tool.files.map((path) => `(literal ${JSON.stringify(path)})`);
  if (model) {
    // GGML enumerates its executable directory for backends. The directory entry grant
    // permits that enumeration while child files still require their own exact grants.
    readable.push(`(literal ${JSON.stringify(dirname(tool.executable))})`, `(literal ${JSON.stringify(realpathSync(model))})`);
  }
  readable.push(...roots.map((path) => `(subpath ${JSON.stringify(path)})`), '(literal "/")', '(literal "/dev/null")', '(literal "/dev/urandom")');
  const executables = [tool.executable, tool.launcher].filter(Boolean)
    .map((path) => `(literal ${JSON.stringify(path)})`).join(" ");
  return `(version 1) (allow default)
    (deny network*)
    (deny process-exec (require-not (require-any ${executables})))
    (deny file-read-data (require-not (require-any ${readable.join(" ")})))
    (deny file-write* (require-not (subpath ${JSON.stringify(realpathSync(scratch))})))`;
}
