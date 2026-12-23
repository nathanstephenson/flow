import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { before } from "node:test";
import { WorkerBackend } from "../../src/backend/worker/index.ts";
import { SharedSandbox, workflowBuilderFolder } from "../../src/isolation/shared-sandbox.ts";
import { fakeHostClaude, fakeProvider } from "./sandbox-fixture.ts";
import { SessionHost } from "../../src/daemon/host.ts";
import { TranscriptStore } from "../../src/daemon/store.ts";
import { SummaryModelSpare, summariseToName } from "../../src/daemon/summariser.ts";
import type { AgentBackend } from "../../src/backend/types.ts";
import type { BackendEvent } from "../../src/protocol/events.ts";

const backendModule = new URL("./worker-fixture.ts", import.meta.url).href;
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

before(() => { execFileSync(process.execPath, ["scripts/build-worker.mjs"]); });

function shared(t: import("node:test").TestContext) {
  const f = fakeProvider(t);
  let projectRoot: string | undefined = f.scope;
  const vm = new SharedSandbox(f.stateRoot, () => projectRoot);
  const backend = new WorkerBackend({ backendModule, stateRoot: f.stateRoot, isolationMode: () => "sandbox" as const, sandbox: () => f.support, sharedSandbox: () => vm });
  const stateDir = (id: string) => { const path = join(f.stateRoot, "sessions", id, "backend"); mkdirSync(path, { recursive: true }); return path; };
  const dir = (path: string) => { mkdirSync(path, { recursive: true }); return path; };
  return { f, vm, backend, stateDir, dir, setProjectRoot: (path: string | undefined) => { projectRoot = path; } };
}

test("two sessions under the Project Root share one VM, which is removed only when the host closes it", async (t) => {
  const { f, vm, backend, stateDir, dir } = shared(t);
  const other = dir(join(f.scope, "b"));
  const a = await backend.create({ scope: f.scope, stateDir: stateDir("s1"), emit: () => {} });
  const events: BackendEvent[] = [];
  const b = await backend.create({ scope: other, stateDir: stateDir("s2"), emit: (event) => events.push(event) });
  const name = f.spec().name;
  assert.match(name, /^flow-shared-[0-9a-f]{16}$/);
  assert.equal(a.sandbox, b.sandbox);
  const writable = f.spec().additionalWorkspaces.filter((mount) => !mount.readOnly).map((mount) => mount.path);
  for (const path of [join(f.stateRoot, "worktrees"), join(f.stateRoot, "sessions"), workflowBuilderFolder()]) assert.ok(writable.includes(path), path);
  assert.equal(f.spec().workspace, f.scope);
  await a.dispose();
  await settle();
  await b.prompt("permission-mode");
  assert.ok(events.some((event) => event.type === "message" && event.id === "permission-mode"));
  await b.dispose();
  await settle();
  assert.deepEqual(f.calls(), ["create", `exec ${name} ${f.scope}`, `exec ${name} ${other}`]);
  await vm.close();
  assert.deepEqual(f.calls().slice(3), [`remove ${name}`]);
});

test("a shared session outside the Project Root, or with no Project Root, is refused before any provider call", async (t) => {
  const { f, backend, stateDir, dir, setProjectRoot } = shared(t);
  const outside = dir(join(f.stateRoot, "..", "elsewhere"));
  await assert.rejects(backend.create({ scope: outside, stateDir: stateDir("s1"), emit: () => {} }), new RegExp(`not under the Project Root ${f.scope}`));
  setProjectRoot(undefined);
  await assert.rejects(backend.create({ scope: f.scope, stateDir: stateDir("s1"), emit: () => {} }), /needs a Project Root/);
  assert.throws(() => f.calls(), /ENOENT/);
});

test("a Worktree Scope and a builder Scope use the shared VM", async (t) => {
  const { f, vm, backend, stateDir, dir } = shared(t);
  const worktree = dir(join(f.stateRoot, "worktrees", "repo", "branch"));
  const builder = mkdtempSync(join(workflowBuilderFolder(), "test-"));
  t.after(() => rmSync(builder, { recursive: true, force: true }));
  const a = await backend.create({ scope: worktree, stateDir: stateDir("s1"), emit: () => {} });
  const b = await backend.create({ scope: builder, tools: "none", emit: () => {} });
  await Promise.all([a.dispose(), b.dispose()]);
  await vm.close();
  const name = f.spec().name;
  assert.deepEqual(f.calls(), ["create", `exec ${name} ${worktree}`, `exec ${name} ${builder}`, `remove ${name}`]);
});

test("a mount change re-creates an idle VM and is refused while a session holds it", async (t) => {
  const { f, vm, backend, stateDir, dir, setProjectRoot } = shared(t);
  const a = await backend.create({ scope: f.scope, stateDir: stateDir("s1"), emit: () => {} });
  const next = dir(join(f.stateRoot, "..", "next"));
  setProjectRoot(next);
  await assert.rejects(backend.create({ scope: next, stateDir: stateDir("s2"), emit: () => {} }), /in use/);
  await a.dispose();
  const b = await backend.create({ scope: next, stateDir: stateDir("s2"), emit: () => {} });
  await b.dispose();
  await vm.close();
  const name = f.spec().name;
  assert.equal(f.spec().workspace, next);
  assert.deepEqual(f.calls(), ["create", `exec ${name} ${f.scope}`, `remove ${name}`, "create", `exec ${name} ${next}`, `remove ${name}`]);
});

test("a mount change evicts holds that allow it, and records each start", async (t) => {
  const { f, vm, backend, stateDir, dir, setProjectRoot } = shared(t);
  let a: Awaited<ReturnType<typeof backend.create>> | undefined;
  a = await backend.create({ scope: f.scope, stateDir: stateDir("s1"), emit: () => {}, evict: () => void a?.dispose() });
  const next = dir(join(f.stateRoot, "..", "next"));
  setProjectRoot(next);
  const b = await backend.create({ scope: next, stateDir: stateDir("s2"), emit: () => {} });
  await b.dispose();
  await vm.close();
  assert.equal(f.spec().workspace, next);
  const name = f.spec().name;
  assert.deepEqual(f.calls(), ["create", `exec ${name} ${f.scope}`, `remove ${name}`, "create", `exec ${name} ${next}`, `remove ${name}`]);
  const starts = readFileSync(join(f.stateRoot, "timings.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(starts.map((start) => [start.kind, start.isolation, start.sharing]), [["start", "sandbox", "shared"], ["start", "sandbox", "shared"]]);
});

test("a shared spec left by a crash is removed before create", async (t) => {
  const { f, vm, backend, stateDir, dir } = shared(t);
  writeFileSync(join(dir(join(f.stateRoot, "sandbox")), "shared.json"), "{}");
  await (await backend.create({ scope: f.scope, stateDir: stateDir("s1"), emit: () => {} })).dispose();
  await vm.close();
  assert.deepEqual(f.calls().slice(0, 2), [`remove ${f.spec().name}`, "create"]);
});

test("a Summary Model naming session starts in the shared VM", async (t) => {
  const { f, vm, backend } = shared(t);
  const errors: unknown[] = [];
  const create = backend.create.bind(backend);
  backend.create = (options) => create(options).catch((error: unknown) => { errors.push(error); throw error; });
  await summariseToName({ backend, modelId: "fixture-model", text: "hello", timeoutMs: 10_000 });
  assert.deepEqual(errors.map(String), []);
  assert.equal(f.calls()[0], "create");
  await vm.close();
});

function hosted(t: import("node:test").TestContext) {
  const { f, dir } = shared(t);
  const root = join(f.stateRoot, "..");
  const claude = fakeHostClaude(join(root, "native"), "1.0.0");
  const paths = { claudeSkills: dir(join(root, "claude", "skills")), piSkills: dir(join(root, "pi", "skills")), piPackage: dir(join(root, "pi-package")) };
  delete f.support.provider.claudePath;
  const store = new TranscriptStore(f.stateRoot);
  const host = new SessionHost({ store, projectRoot: () => f.scope, filesystemIsolationMode: () => "sandbox", sandboxSharing: () => "shared" });
  const register = (backend: "claude" | "pi", options: { piPackage?: string; readablePaths?: string[] } = {}) => host.registerBackend(new WorkerBackend({
    backend, backendModule, stateRoot: f.stateRoot, isolationMode: () => "sandbox", sandbox: () => f.support, sharedSandbox: () => host.sharedSandbox(),
    env: { CLAUDE_CONFIG_DIR: join(root, "claude"), PI_CODING_AGENT_DIR: join(root, "pi") },
    backendRuntime: () => backend === "claude" ? { claudePath: claude.link } : { piPackage: options.piPackage ?? paths.piPackage },
    ...(options.readablePaths ? { readablePaths: options.readablePaths } : {}) }));
  const count = (call: string) => f.calls().filter((line) => line.startsWith(call)).length;
  return { f, host, register, claude, paths, count };
}

for (const order of [["claude", "pi"], ["pi", "claude"]] as const) {
  test(`${order.join(" then ")} start in one VM that mounts what both need`, async (t) => {
    const { f, host, register, claude, paths, count } = hosted(t);
    register("claude");
    register("pi");
    try {
      for (const backend of order) await host.create({ scope: f.scope, backend });
      assert.deepEqual([count("create"), count("remove")], [1, 0]);
      for (const path of [claude.versions, ...Object.values(paths)]) {
        assert.deepEqual(f.spec().additionalWorkspaces.filter((mount) => mount.path === path), [{ path, readOnly: true }]);
      }
    } finally { await host.shutdown(); }
    assert.deepEqual([count("create"), count("remove")], [1, 1]);
  });
}

const broken: [string, { piPackage?: string; readablePaths?: string[] }][] = [["package", { piPackage: "/missing/pi" }], ["asset", { readablePaths: ["/missing/asset"] }]];
for (const [name, options] of broken) {
  test(`a missing Pi ${name} does not stop Claude`, async (t) => {
    const { f, host, register, count } = hosted(t);
    t.mock.method(console, "error", () => {});
    register("claude");
    register("pi", options);
    try {
      await host.create({ scope: f.scope, backend: "claude" });
      await assert.rejects(host.create({ scope: f.scope, backend: "pi" }), /ENOENT/);
      assert.deepEqual([count("create"), count("remove")], [1, 0]);
    } finally { await host.shutdown(); }
  });
}

test("a mount change evicts the idle Summary Model spare", async (t) => {
  const { f, vm, backend, stateDir, dir, setProjectRoot } = shared(t);
  const spare = new SummaryModelSpare();
  spare.warm(backend, { backend: "pi", modelId: "fixture-model" });
  await settle();
  const next = dir(join(f.stateRoot, "..", "next"));
  setProjectRoot(next);
  await (await backend.create({ scope: next, stateDir: stateDir("s1"), emit: () => {} })).dispose();
  spare.dispose();
  await vm.close();
  assert.deepEqual(f.calls().filter((call) => !call.startsWith("exec")).map((call) => call.split(" ")[0]), ["create", "remove", "create", "remove"]);
});

test("a mount change waits for a naming in progress", async (t) => {
  const { f, vm, backend, stateDir, dir, setProjectRoot } = shared(t);
  let prompted!: () => void, answer!: () => void;
  const prompting = new Promise<void>((resolve) => { prompted = resolve; }), answered = new Promise<void>((resolve) => { answer = resolve; });
  const naming: AgentBackend = { name: "pi", create: async (options) => {
    const session = await backend.create(options);
    session.prompt = async () => {
      prompted();
      await answered;
      options.emit({ type: "message", id: "name", text: "Add retry to the uploader", final: true });
      options.emit({ type: "turn_ended", turnId: "name", reason: "complete" });
    };
    return session;
  } };
  const model = { backend: "pi", modelId: "fixture-model" }, spare = new SummaryModelSpare();
  spare.warm(naming, model);
  const name = spare.name(naming, model, "hello");
  await prompting;
  const next = dir(join(f.stateRoot, "..", "next"));
  setProjectRoot(next);
  const session = backend.create({ scope: next, stateDir: stateDir("s1"), emit: () => {} });
  await settle();
  assert.equal(f.calls().filter((call) => call.startsWith("remove")).length, 0);
  answer();
  assert.equal(await name, "Add retry to the uploader");
  await (await session).dispose();
  spare.dispose();
  await vm.close();
  assert.deepEqual(f.calls().filter((call) => !call.startsWith("exec")).map((call) => call.split(" ")[0]), ["create", "remove", "create", "remove"]);
});
