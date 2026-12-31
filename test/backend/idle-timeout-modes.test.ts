import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import test, { before } from "node:test";
import { WorkerBackend } from "../../src/backend/worker/index.ts";
import { SessionHost } from "../../src/daemon/host.ts";
import { TranscriptStore } from "../../src/daemon/store.ts";
import { detectFilesystemIsolationSupport } from "../../src/isolation/support.ts";
import { fakeProvider } from "./sandbox-fixture.ts";

const HOUR = 60 * 60 * 1000;
const backendModule = new URL("./worker-fixture.ts", import.meta.url).href;

before(() => { execFileSync(process.execPath, ["scripts/build-worker.mjs"]); });

for (const { name, mode, sharing } of [
  { name: "no isolation", mode: "none", sharing: "session" },
  { name: "Bubblewrap", mode: "bubblewrap", sharing: "session" },
  { name: "a Sandbox for each Agent Session", mode: "sandbox", sharing: "session" },
  { name: "the Shared Sandbox", mode: "sandbox", sharing: "shared" },
] as const) {
  test(`the Idle Timeout stops the worker with ${name}, and a message Revives it`, async (t) => {
    const f = fakeProvider(t);
    if (mode === "bubblewrap") {
      const support = await detectFilesystemIsolationSupport({ stateRoot: f.stateRoot });
      if (!support.supported) return t.skip(support.reason);
    }
    mkdirSync(join(f.stateRoot, "worktrees"), { recursive: true });
    let timeout: number | undefined;
    const host = new SessionHost({ store: new TranscriptStore(f.stateRoot), idleTimeout: () => timeout, projectRoot: () => f.scope,
      filesystemIsolationMode: () => mode, sandboxSupport: () => f.support, sandboxSharing: () => sharing });
    host.registerBackend(Object.defineProperty(new WorkerBackend({ backendModule, stateRoot: f.stateRoot, isolationMode: () => mode,
      sandbox: () => f.support, sharedSandbox: () => host.sharedSandbox() }), "name", { value: "pi" }));
    try {
      const id = await host.create({ scope: f.scope, backend: "pi", permissionMode: "always" });
      const status = () => host.list().find((entry) => entry.id === id)!.status;
      const idle = async () => { while (status() !== "idle") await new Promise((resolve) => setTimeout(resolve, 20)); };
      const later = () => Date.now() + 5 * HOUR;
      const removed = () => f.calls().filter((call) => call.startsWith("remove")).length;

      await host.send(id, "wake-up", "now");
      await idle();
      timeout = HOUR;
      await host.applyIdleTimeout(undefined, later());
      assert.equal(status(), "idle", "a pending wake-up crosses the worker channel");

      timeout = undefined;
      await host.settle(id);
      await host.send(id, "hello", "now");
      await idle();
      const before = mode === "sandbox" ? removed() : 0;
      await host.applyIdleTimeout(undefined, later());
      if (mode === "sandbox" && sharing === "session") {
        assert.equal(status(), "idle");
        assert.equal(removed(), before);
        timeout = HOUR;
        await host.applyIdleTimeout(undefined, later());
        await new Promise((resolve) => setTimeout(resolve, 200));
        assert.equal(removed(), before + 1);
      } else if (mode === "sandbox") assert.equal(removed(), before);
      assert.equal(status(), "dormant");

      await host.send(id, "again", "now");
      await idle();
    } finally { await host.shutdown(); }
  });
}
