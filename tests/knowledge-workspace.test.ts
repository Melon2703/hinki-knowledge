import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, linkSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { validateKnowledge } from "../src/knowledge-workspace.ts";
import {
  assertRuntimeConfiguration, initializeRuntimeWorkspace, openRuntimeWorkspace, projectSource,
  readProjectedSource, runtimeEnvironment,
} from "../src/runtime-workspace.ts";

function fixture(t: { after(cleanup: () => void): void }) {
  const parent = mkdtempSync(join(tmpdir(), "hinki-workspace-"));
  t.after(() => rmSync(parent, { force: true, recursive: true }));
  const workspace = initializeRuntimeWorkspace(join(parent, "synthetic"), "synthetic");
  const original = "По выходным лучше утром, чтобы избежать очереди.\r\n";
  const path = projectSource(workspace, { scope: "synthetic", id: "demo:1", text: original });
  const baseline = validateKnowledge(workspace);
  const id = randomUUID();
  const place = { kind: "place", id, name: "Смотровая", quotes: [{ source: "demo:1", text: "лучше утром" }] };
  const route = {
    kind: "route", id: randomUUID(), name: "Утренний маршрут", stops: [
      { id: randomUUID(), kind: "activity", name: "Прогулка", sources: ["demo:1"] },
      { id: randomUUID(), kind: "transfer", name: "Переезд", sources: ["demo:1"] },
      { id: randomUUID(), kind: "place", name: "Смотровая", placeId: id, optional: true, sources: ["demo:1"] },
    ],
  };
  const body = "По выходным лучше утром из-за очереди. [source: demo:1]\n";
  const put = (path: string, metadata: object, text = body) =>
    writeFileSync(join(workspace.knowledge, path), "---\n" + JSON.stringify(metadata) + "\n---\n" + text);
  return { parent, workspace, original, path, baseline, place, route, put };
}

test("initializes separate private roots and Git, with exact scoped sources and stable Markdown identities", (t) => {
  const { parent, workspace, original, path, baseline, place, route, put } = fixture(t);
  assert.deepEqual(openRuntimeWorkspace(workspace.root, "synthetic"), workspace);
  assertRuntimeConfiguration(workspace);
  assert.deepEqual(Object.keys(runtimeEnvironment(workspace)), ["HOME", "CODEX_HOME", "TMPDIR", "PATH"]);
  assert.equal(readProjectedSource(workspace, "demo:1"), original);
  assert.equal(projectSource(workspace, { scope: "synthetic", id: "demo:1", text: original }), path);
  assert.throws(() => projectSource(workspace, { scope: "synthetic", id: "demo:1", text: "replacement" }), /immutable/);
  assert.throws(() => projectSource(workspace, { scope: "synthetic", id: "../unsafe", text: original }));
  const expert = initializeRuntimeWorkspace(join(parent, "expert"), "expert:fixture");
  assert.throws(() => openRuntimeWorkspace(workspace.root, expert.scope), /scope/);
  assert.throws(() => readProjectedSource(expert, "demo:1"), /ENOENT/);
  assert.throws(() => projectSource(expert, { scope: "synthetic", id: "demo:2", text: original }), /another runtime scope/);
  assert.throws(() => initializeRuntimeWorkspace(join(workspace.knowledge, "nested"), expert.scope), /nested/);

  put("places/view.md", place);
  put("routes/morning.md", route);
  const first = validateKnowledge(workspace, baseline);
  assert.deepEqual(first.records.get(route.id)?.metadata, route);
  put("routes/morning.md", { ...route, stops: route.stops.slice(1) });
  assert.throws(() => validateKnowledge(workspace, first), /route stop identity/);
  put("routes/morning.md", { ...route, stops: [{ ...route.stops[0], status: "retired" }, ...route.stops.slice(1)] });
  assert.equal(validateKnowledge(workspace, first).records.size, 2);
  renameSync(join(workspace.knowledge, "places/view.md"), join(workspace.knowledge, "places/renamed.md"));
  put("places/renamed.md", { ...place, name: "Переименованная смотровая" });
  assert.equal(validateKnowledge(workspace, first).records.get(place.id)?.path, "places/renamed.md");

  const git = (...args: string[]) => execFileSync("/usr/bin/git", [`--git-dir=${workspace.git}`, ...args], { encoding: "utf8" });
  assert.equal(git("rev-list", "--count", "HEAD").trim(), "1");
  assert.equal(git("ls-tree", "HEAD"), "");
  assert.equal(git("remote"), "");
});

test("rejects unexpected paths, protected changes, wrong source versions, invented quotes and broken records", (t) => {
  const { workspace, baseline, place, route, put } = fixture(t);
  const path = join(workspace.knowledge, "places/view.md");
  put("places/view.md", { ...place, confirmedAt: "invented" });
  assert.throws(() => validateKnowledge(workspace, baseline), /confirmedAt/);
  put("places/view.md", { ...place, quotes: [{ source: "demo:1", text: "always" }] });
  assert.throws(() => validateKnowledge(workspace, baseline), /quote/);
  put("places/view.md", place, "No evidence [source: missing-v2]\n");
  assert.throws(() => validateKnowledge(workspace, baseline), /ENOENT/);
  put("places/view.md", place);
  put("routes/route.md", { ...route, stops: [{ ...route.stops[2], placeId: randomUUID() }] });
  assert.throws(() => validateKnowledge(workspace, baseline), /Broken route/);
  put("routes/route.md", route);
  const clean = validateKnowledge(workspace, baseline);

  writeFileSync(join(workspace.knowledge, "unmanaged.md"), "text");
  assert.throws(() => validateKnowledge(workspace, clean), /Unexpected knowledge paths/);
  rmSync(join(workspace.knowledge, "unmanaged.md"));
  symlinkSync(path, join(workspace.knowledge, "places/symlink.md"));
  assert.throws(() => validateKnowledge(workspace, clean), /ELOOP/);
  rmSync(join(workspace.knowledge, "places/symlink.md"));
  linkSync(path, join(workspace.knowledge, "places/hardlink.md"));
  assert.throws(() => validateKnowledge(workspace, clean), /link count/);
  rmSync(join(workspace.knowledge, "places/hardlink.md"));
  rmSync(path);
  rmSync(join(workspace.knowledge, "routes/route.md"));
  assert.throws(() => validateKnowledge(workspace, clean), /identity/);
  put("places/view.md", place);
  put("routes/route.md", route);

  const head = join(workspace.git, "HEAD");
  writeFileSync(head, readFileSync(head, "utf8").replace("main", "other"));
  assert.throws(() => validateKnowledge(workspace, clean), /Protected workspace/);
  writeFileSync(head, "ref: refs/heads/main\n");
  const instructions = join(workspace.cwd, "AGENTS.md");
  chmodSync(instructions, 0o600);
  writeFileSync(instructions, "replacement");
  assert.throws(() => validateKnowledge(workspace, clean), /Protected workspace/);
});
