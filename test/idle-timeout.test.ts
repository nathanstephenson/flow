import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FakeBackend, type FakeSession } from "../src/backend/fake/index.ts";
import { ConfigStore } from "../src/daemon/config-store.ts";
import { ConfigError } from "../src/daemon/config.ts";
import { SessionHost } from "../src/daemon/host.ts";
import { TranscriptStore } from "../src/daemon/store.ts";

const HOUR = 60 * 60 * 1000;

describe("idle timeout", () => {
  let root: string;
  let scope: string;
  let timeout: number | "never" | undefined;
  let host: SessionHost;
  let backend: FakeBackend;
  let id: string;
  let session: FakeSession;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "flow-idle-"));
    scope = mkdtempSync(join(tmpdir(), "flow-idle-scope-"));
    timeout = undefined;
    backend = new FakeBackend();
    host = new SessionHost({ store: new TranscriptStore(root), idleTimeout: () => timeout });
    host.registerBackend(backend);
    await host.load();
    id = await host.create({ scope, backend: "fake" });
    session = backend.latest;
    await host.send(id, "hello", "now");
    session.completeTurn();
  });

  afterEach(async () => {
    await host.shutdown();
    for (const path of [root, scope]) rmSync(path, { recursive: true, force: true });
  });

  const later = (hours: number) => Date.now() + hours * HOUR;
  const summary = (sessionId = id) => host.list().find((entry) => entry.id === sessionId)!;
  const own = () => Object.assign(session, { sandbox: { name: "own" } });

  it("makes a rested Agent Session Dormant after the default of 4 hours", async () => {
    await host.applyIdleTimeout(undefined, later(3.9));
    assert.equal(summary().status, "idle");

    const before = summary();
    await host.applyIdleTimeout(undefined, later(4.1));
    assert.equal(session.disposed, true);
    assert.equal(summary().status, "dormant");
    assert.equal(summary().restingAt, before.restingAt);
    assert.deepEqual(summary().attention, before.attention);
    assert.deepEqual(host.logFor(id).since(0).at(-1)?.event, { type: "session_dormant", reason: "idle" });
  });

  it("Revives with its Conversation Context on the next message", async () => {
    await host.applyIdleTimeout(undefined, later(5));
    await host.send(id, "again", "now");
    assert.equal(backend.latest.resumedFrom, "fake-resume");
    assert.deepEqual(backend.latest.prompts, ["again"]);
  });

  it("reads the Setting at each sweep", async () => {
    timeout = "never";
    await host.applyIdleTimeout(undefined, later(1000));
    assert.equal(summary().status, "idle");
    timeout = HOUR;
    await host.applyIdleTimeout(undefined, later(1.1));
    assert.equal(summary().status, "dormant");
  });

  it("spares a Sandbox serving one Agent Session unless a timeout is set", async () => {
    own();
    await host.applyIdleTimeout(undefined, later(100));
    assert.equal(summary().status, "idle");
    timeout = 4 * HOUR;
    await host.applyIdleTimeout(undefined, later(5));
    assert.equal(summary().status, "dormant");
  });

  it("includes an Agent Session in the Shared Sandbox by default", async () => {
    const { sandbox } = own();
    Object.assign((host as unknown as { shared: object }).shared, { vm: { sandbox, mounts: [] }, close: async () => {} });
    await host.applyIdleTimeout(undefined, later(5));
    assert.equal(summary().status, "dormant");
  });

  const busy: Record<string, () => unknown> = {
    "a turn in flight": () => host.send(id, "work", "now"),
    "an open Subagent": () => session.beginSubagent("Explore").launch(),
    "an open Background Call": () => session.backgroundCall(),
    "a pending wake-up": () => { session.wakeupPending = true; },
    "no resume token": () => { session.resumeToken = () => undefined; },
    "an occupied Workflow slot": () => { host.workflowOwner = { stop: async () => {}, active: () => 0, occupied: () => true } as unknown as NonNullable<SessionHost["workflowOwner"]>; },
  };
  for (const [reason, arrange] of Object.entries(busy)) {
    it(`leaves an Agent Session with ${reason} Live`, async () => {
      await arrange();
      await host.applyIdleTimeout(undefined, later(100));
      assert.equal(session.disposed, false);
      assert.notEqual(summary().status, "dormant");
    });
  }

  it("leaves an Agent Session with an open Shell Live", async () => {
    await host.applyIdleTimeout((sessionId) => sessionId === id, later(100));
    assert.equal(summary().status, "idle");
  });

  it("delivers messages sent to its Scope while it stops", async () => {
    const other = await host.create({ scope, backend: "fake" });
    const neighbour = backend.latest;
    await host.send(other, "busy", "now");
    let release!: () => void;
    const dispose = session.dispose.bind(session);
    session.dispose = async () => { await new Promise<void>((resolve) => { release = resolve; }); await dispose(); };

    const sleeping = host.applyIdleTimeout(undefined, later(5));
    const sends = [host.send(id, "same", "now"), host.send(other, "neighbour", "now"), host.execute({ type: "settle", sessionId: other })];
    await new Promise((resolve) => setImmediate(resolve));
    release();
    await Promise.all([sleeping, ...sends]);
    assert.deepEqual(backend.latest.prompts, ["same"]);
    assert.deepEqual(neighbour.prompts, ["busy", "neighbour"]);
    assert.equal(summary(other).status, "settled");
  });
});

describe("idle timeout Setting", () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), "flow-idle-settings-")); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });
  const path = () => join(root, "config.json");
  const file = () => JSON.parse(readFileSync(path(), "utf8")) as Record<string, unknown>;

  it("stays absent until set, round-trips, and resets with null", () => {
    const store = new ConfigStore(root);
    store.update({ retention: { settled: "2d" } });
    assert.equal("idleTimeout" in file(), false);
    assert.equal(store.idleTimeout(), undefined);
    for (const [value, ms] of [["90m", 1.5 * HOUR], ["never", "never"]] as const) {
      assert.equal(store.update({ idleTimeout: value }).idleTimeout, value);
      assert.equal(new ConfigStore(root).idleTimeout(), ms);
    }
    store.update({ idleTimeout: null });
    assert.equal("idleTimeout" in file(), false);
  });

  it("refuses zero and nonsense from a client, and ignores them on disk with a warning", () => {
    for (const idleTimeout of ["0h", "soon", ""]) {
      assert.throws(() => new ConfigStore(root).update({ idleTimeout }), ConfigError);
      writeFileSync(path(), JSON.stringify({ idleTimeout }));
      const store = new ConfigStore(root);
      assert.equal(store.idleTimeout(), undefined);
      assert.match(store.warning ?? "", /idleTimeout/);
      rmSync(path());
    }
  });
});
