import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { before, type TestContext } from "node:test";
import { WorkerBackend } from "../../src/backend/worker/index.ts";
import { fakeProvider } from "./sandbox-fixture.ts";

const backendModule = new URL("./worker-fixture.ts", import.meta.url).href;
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));
const firstRemovalWaits = 'echo "remove $1" >> "$LOG/calls"; if mkdir "$LOG/first" 2>/dev/null; then while [ -d "$LOG" ] && [ ! -e "$LOG/go" ]; do sleep 0.02; done; echo "removed $1" >> "$LOG/calls"; fi';

before(() => { execFileSync(process.execPath, ["scripts/build-worker.mjs"]); });

function setup(t: TestContext, removeScript?: string) {
  const f = fakeProvider(t, undefined, removeScript);
  assert.ok(f.support.supported);
  const backend = new WorkerBackend({ backendModule, stateRoot: f.stateRoot, isolationMode: () => "sandbox" as const, sandbox: () => f.support });
  const start = async (options: { stateDir?: string; signal?: AbortSignal } = {}) => {
    const session = await backend.create({ scope: f.scope, stateDir: f.state, emit: () => {}, ...options });
    t.after(() => session.dispose());
    return session;
  };
  return { ...f, provider: f.support.provider, start, spec: join(f.state, "sandbox.json"),
    finishRemoval: () => writeFileSync(join(dirname(f.scope), "log", "go"), "") };
}

test("a Revive waits for the previous VM's removal and keeps its own spec", { timeout: 20_000 }, async (t) => {
  const f = setup(t, firstRemovalWaits);
  const first = await f.start();
  const name = first.sandbox!.name;
  await first.dispose();
  const reviving = f.start();
  await settle();
  const pending = f.calls();
  f.finishRemoval();
  await reviving;
  await settle();
  assert.deepEqual(pending, ["create", `exec ${name} ${f.scope}`, `remove ${name}`]);
  assert.deepEqual(f.calls(), [...pending, `removed ${name}`, "create", `exec ${name} ${f.scope}`]);
  assert.equal(existsSync(f.spec), true);
});

test("a start of another session does not wait for a removal", { timeout: 20_000 }, async (t) => {
  const f = setup(t, firstRemovalWaits);
  await (await f.start()).dispose();
  const stateDir = join(f.stateRoot, "sessions", "s2", "backend");
  mkdirSync(stateDir, { recursive: true });
  await f.start({ stateDir });
  assert.equal(f.calls().some((call) => call.startsWith("removed")), false);
  f.finishRemoval();
});

test("a Revive removes a VM that a Shell still holds, and the Shell's exit does not remove the new VM", { timeout: 20_000 }, async (t) => {
  const f = setup(t);
  const first = await f.start();
  const name = first.sandbox!.name;
  const release = first.sandbox!.hold();
  await first.dispose();
  await f.start();
  release();
  await settle();
  const run = ["create", `exec ${name} ${f.scope}`];
  assert.deepEqual(f.calls(), [...run, `remove ${name}`, ...run]);
  assert.equal(existsSync(f.spec), true);
});

test("a start aborted during a removal creates no VM and does not block the next start", { timeout: 20_000 }, async (t) => {
  const f = setup(t, firstRemovalWaits);
  await (await f.start()).dispose();
  const controller = new AbortController();
  const aborted = assert.rejects(f.start({ signal: controller.signal }), /abort/i);
  await settle();
  controller.abort();
  await aborted;
  assert.equal(f.calls().filter((call) => call === "create").length, 1);
  assert.equal(f.calls().some((call) => call.startsWith("removed")), false);
  const next = f.start();
  await settle();
  f.finishRemoval();
  await next;
  assert.equal(f.calls().filter((call) => call === "create").length, 2);
  assert.equal(existsSync(f.spec), true);
});

test("a failed removal does not block a Revive", { timeout: 20_000 }, async (t) => {
  const f = setup(t, 'echo "remove $1" >> "$LOG/calls"; exit 1');
  const first = await f.start();
  const name = first.sandbox!.name;
  await first.dispose();
  await f.start();
  await settle();
  const run = ["create", `exec ${name} ${f.scope}`];
  assert.deepEqual(f.calls(), [...run, `remove ${name}`, `remove ${name}`, ...run]);
  assert.equal(existsSync(f.spec), true);
});

test("a retry after a failed worker start waits for the failed start's VM removal", { timeout: 20_000 }, async (t) => {
  const f = setup(t, firstRemovalWaits);
  const { nodePath } = f.provider;
  f.provider.nodePath = "/bin/false";
  await assert.rejects(f.start());
  f.provider.nodePath = nodePath;
  const retrying = f.start();
  await settle();
  const pending = f.calls();
  f.finishRemoval();
  await retrying;
  await settle();
  assert.equal(pending.filter((call) => call === "create").length, 1);
  assert.equal(existsSync(f.spec), true);
});
