import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { knowledgeLimits } from "./knowledge-workspace.ts";
import { decodeUtf8, knowledgeDirectories, readRegularFile } from "./runtime-workspace.ts";
import type { RuntimeWorkspace } from "./runtime-workspace.ts";

const objectId = /^[a-f0-9]{40}$/;
const knowledgePath = /^(places|routes|expertise)\/[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const branch = "refs/heads/main";

function hashObject(type: "blob" | "tree" | "commit", bytes: Buffer) {
  return createHash("sha1").update(`${type} ${bytes.length}\0`).update(bytes).digest("hex");
}

export function knowledgeTreeId(files: ReadonlyMap<string, Buffer>) {
  const directories = new Map<string, Map<string, string>>();
  for (const [path, bytes] of files) {
    const [dir, name] = path.split("/");
    if (!directories.has(dir)) directories.set(dir, new Map());
    directories.get(dir)!.set(name, hashObject("blob", bytes));
  }
  function tree(mode: string, entries: ReadonlyMap<string, string>) {
    return hashObject("tree", Buffer.concat([...entries.keys()].sort().flatMap((name) => [
      Buffer.from(`${mode} ${name}\0`), Buffer.from(entries.get(name)!, "hex"),
    ])));
  }
  const root = new Map([...directories].map(([dir, blobs]) => [dir, tree("100644", blobs)]));
  return tree("40000", root);
}

export function knowledgeGit(workspace: RuntimeWorkspace) {
  function checkConfiguration() {
    const lines = decodeUtf8(readRegularFile(join(workspace.git, "config"), 8192)).trimEnd().split("\n");
    const allowed = /^\t(?:repositoryformatversion = 0|filemode = (?:true|false)|bare = false|logallrefupdates = true|worktree = [^\\\r]+|ignorecase = true|precomposeunicode = true)$/;
    if (lines.shift() !== "[core]" || !lines.every((line) => allowed.test(line))
      || !lines.includes("\trepositoryformatversion = 0")
      || ["objects/info/alternates", "objects/info/http-alternates", "info/grafts"].some((name) =>
        lstatSync(join(workspace.git, name), { throwIfNoEntry: false }))) {
      throw new Error("Unexpected local knowledge Git configuration.");
    }
  }

  function git(args: string[], input?: string | Buffer) {
    checkConfiguration();
    try {
      return execFileSync("/usr/bin/git", [
        `--git-dir=${workspace.git}`, `--work-tree=${workspace.knowledge}`,
        "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false",
        "-c", "core.fsync=committed", "-c", "core.fsyncMethod=fsync",
        "-c", "commit.gpgSign=false", ...args,
      ], {
        cwd: workspace.host, input, maxBuffer: 8 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"],
        env: {
          HOME: workspace.home, PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1",
          GIT_AUTHOR_NAME: "Hinki Knowledge Host", GIT_COMMITTER_NAME: "Hinki Knowledge Host",
          GIT_AUTHOR_EMAIL: "host@localhost", GIT_COMMITTER_EMAIL: "host@localhost",
        },
      });
    } catch {
      throw new Error(`Knowledge Git operation failed (${args[0]}).`);
    }
  }

  function oid(value: string) {
    if (!objectId.test(value)) throw new Error("Unexpected knowledge Git object ID.");
    return value;
  }

  function head() {
    if (git(["symbolic-ref", "HEAD"]).toString().trim() !== branch) throw new Error("Unexpected knowledge Git branch.");
    return oid(git(["rev-parse", "--verify", "HEAD^{commit}"]).toString().trim());
  }

  function commitDetails(revision: string) {
    const bytes = git(["cat-file", "commit", oid(revision)]);
    if (hashObject("commit", bytes) !== revision) throw new Error("Knowledge Git commit hash does not match.");
    const raw = bytes.toString();
    const separator = raw.indexOf("\n\n");
    const lines = raw.slice(0, separator).split("\n");
    const tree = oid(lines[0].slice("tree ".length));
    const parents = lines.filter((line) => line.startsWith("parent ")).map((line) => oid(line.slice(7)));
    return { tree, parents, message: raw.slice(separator + 2) };
  }

  function entries(tree: string) {
    const files = new Map<string, string>();
    const listing = git(["ls-tree", "-r", "-t", "-z", oid(tree)]).toString();
    for (const line of listing.split("\0").slice(0, -1)) {
      const [header, path] = line.split("\t");
      const [mode, type, id] = header.split(" ");
      if (mode === "040000" && type === "tree" && knowledgeDirectories.some((name) => name === path)) continue;
      if (mode !== "100644" || type !== "blob" || !knowledgePath.test(path) || files.has(path)
        || files.size >= knowledgeLimits.files) {
        throw new Error("Unexpected entry in trusted knowledge Git tree.");
      }
      files.set(path, oid(id));
    }
    return files;
  }

  function writeTree(files: ReadonlyMap<string, Buffer>) {
    const root = [];
    for (const directory of knowledgeDirectories) {
      const input = [];
      for (const [path, bytes] of files) {
        if (dirname(path) !== directory) continue;
        const blob = oid(git(["hash-object", "-w", "--no-filters", "--stdin"], bytes).toString().trim());
        input.push(`100644 blob ${blob}\t${path.slice(directory.length + 1)}\0`);
      }
      if (!input.length) continue;
      const tree = oid(git(["mktree", "-z"], input.join("")).toString().trim());
      root.push(`040000 tree ${tree}\t${directory}\0`);
    }
    return oid(git(["mktree", "-z"], root.join("")).toString().trim());
  }

  function turnMessage(turnId: string) {
    if (!/^tg-\d+-\d+-\d+(?:-edit-\d+-\d+)?$/.test(turnId)) throw new Error("Invalid host turn ID.");
    return `Apply knowledge turn\n\nTurn-ID: ${turnId}\n`;
  }

  function verify(revision: string, base: string, tree: string, turnId: string) {
    const commit = commitDetails(revision);
    if (commit.tree !== tree || commit.parents.length !== 1 || commit.parents[0] !== base
      || commit.message !== turnMessage(turnId)) throw new Error("Unexpected knowledge HEAD during turn recovery.");
  }

  function commit(base: string, tree: string, turnId: string) {
    if (head() !== base) throw new Error("Knowledge HEAD changed before commit.");
    const revision = oid(git(["commit-tree", oid(tree), "-p", oid(base)], turnMessage(turnId)).toString().trim());
    verify(revision, base, tree, turnId);
    git(["update-ref", branch, revision, base]);
    if (head() !== revision) throw new Error("Knowledge HEAD changed after commit.");
    return revision;
  }

  function restore(base: string) {
    if (head() !== base) throw new Error("Knowledge HEAD changed before rollback.");
    const tree = commitDetails(base).tree;
    const files = entries(tree);
    const staging = mkdtempSync(join(workspace.host, "restore-"));
    try {
      for (const name of knowledgeDirectories) mkdirSync(join(staging, name), { mode: 0o700 });
      const restored = new Map<string, Buffer>();
      let totalBytes = 0;
      for (const [path, id] of files) {
        const bytes = git(["cat-file", "blob", id]);
        totalBytes += bytes.length;
        if (bytes.length > knowledgeLimits.fileBytes || totalBytes > knowledgeLimits.totalBytes) {
          throw new Error("Trusted Git data exceeds the knowledge size limit.");
        }
        restored.set(path, bytes);
        writeFileSync(join(staging, path), bytes, { flag: "wx", mode: 0o600 });
      }
      if (knowledgeTreeId(restored) !== tree) throw new Error("Trusted Git tree bytes do not match the rollback target.");
      if (head() !== base) throw new Error("Knowledge HEAD changed before work tree replacement.");
      // The root is host-selected. Never recurse through a link created in the work tree.
      const previous = lstatSync(workspace.knowledge, { throwIfNoEntry: false });
      if (previous) renameSync(workspace.knowledge, staging + "-discard");
      renameSync(staging, workspace.knowledge);
      rmSync(staging + "-discard", { recursive: true, force: true });
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }

  return { head, commitDetails, writeTree, verify, commit, restore,
    checkHistory: () => git(["fsck", "--full", "--strict", "--no-dangling"]) };
}
