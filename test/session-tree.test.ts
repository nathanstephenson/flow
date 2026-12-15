import assert from "node:assert/strict";
import { describe, it, beforeEach, afterEach } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FakeBackend } from "../src/backend/fake/index.ts";
import { CommandRefused, SessionHost } from "../src/daemon/host.ts";
import { TranscriptStore } from "../src/daemon/store.ts";

const DAY = 24 * 60 * 60 * 1000;

describe("Agent Session trees", () => {
  let root: string;
  let store: TranscriptStore;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "flow-"));
    store = new TranscriptStore(root);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  async function hostWith(retention: number | "never" = DAY): Promise<{ host: SessionHost; backend: FakeBackend }> {
    const backend = new FakeBackend({ fork: true });
    const host = new SessionHost({ store, retention });
    host.registerBackend(backend);
    await host.load();
    return { host, backend };
  }

  const parentOf = (host: SessionHost, id: string) => host.list().find((summary) => summary.id === id)?.parentId;

  async function chain(host: SessionHost, levels: number): Promise<string[]> {
    const ids: string[] = [];
    for (let level = 0; level < levels; level++) {
      ids.push(await host.create({ scope: tmpdir(), backend: "fake", ...(ids.length ? { parentId: ids.at(-1)! } : {}) }));
    }
    return ids;
  }

  it("creates a Child under a Parent", async () => {
    const { host } = await hostWith();
    const [parent, child] = await chain(host, 2);
    assert.equal(parentOf(host, child!), parent);
    assert.equal(parentOf(host, parent!), undefined);
  });

  it("refuses a missing or Ended Parent", async () => {
    const { host } = await hostWith();
    await assert.rejects(host.create({ scope: tmpdir(), backend: "fake", parentId: "missing" }), CommandRefused);
    const [ended] = await chain(host, 1);
    await host.dispose(ended!);
    await assert.rejects(host.create({ scope: tmpdir(), backend: "fake", parentId: ended! }), CommandRefused);
  });

  it("refuses a tree deeper than three levels", async () => {
    const { host } = await hostWith();
    const [, , third] = await chain(host, 3);
    await assert.rejects(host.create({ scope: tmpdir(), backend: "fake", parentId: third! }), CommandRefused);
    const [top, middle] = await chain(host, 3);
    const [other] = await chain(host, 1);
    await assert.rejects(host.execute({ type: "set_parent", sessionId: other!, parentId: third! }), CommandRefused);
    await assert.rejects(host.execute({ type: "set_parent", sessionId: top!, parentId: other! }), CommandRefused, "the subtree moves with it");
    await host.execute({ type: "set_parent", sessionId: middle!, parentId: other! });
    assert.equal(parentOf(host, middle!), other);
  });

  it("refuses a cycle", async () => {
    const { host } = await hostWith();
    const [top, child] = await chain(host, 2);
    await assert.rejects(host.execute({ type: "set_parent", sessionId: top!, parentId: top! }), CommandRefused);
    await assert.rejects(host.execute({ type: "set_parent", sessionId: top!, parentId: child! }), CommandRefused);
  });

  it("moves a session under a Parent and back to the top level", async () => {
    const { host } = await hostWith();
    const [first] = await chain(host, 1);
    const [second] = await chain(host, 1);
    await host.execute({ type: "set_parent", sessionId: second!, parentId: first! });
    assert.equal(parentOf(host, second!), first);
    await host.execute({ type: "set_parent", sessionId: second!, parentId: null });
    assert.equal(parentOf(host, second!), undefined);
  });

  it("settles all descendants with their Parent and skips ones already Settled", async () => {
    const { host } = await hostWith();
    const [top, child, grandchild] = await chain(host, 3);
    await host.settle(grandchild!);
    const settledAt = host.list().find((summary) => summary.id === grandchild)?.settledAt;
    await new Promise((resolve) => setTimeout(resolve, 2));

    await host.settle(top!);

    for (const id of [top!, child!, grandchild!]) assert.equal(host.statusOf(id), "settled");
    assert.equal(host.list().find((summary) => summary.id === grandchild)?.settledAt, settledAt);
    assert.equal(host.logFor(grandchild!).since(0).filter(({ event }) => event.type === "session_settled").length, 1);
  });

  it("moves Children up to the grandparent when their Parent ends", async () => {
    const { host } = await hostWith();
    const [top, middle, bottom] = await chain(host, 3);
    await host.dispose(middle!);
    assert.equal(parentOf(host, bottom!), top);
    assert.equal(host.statusOf(bottom!), "idle");
    await host.dispose(top!);
    assert.equal(parentOf(host, bottom!), undefined);
  });

  it("moves Children up when their Parent is reaped", async () => {
    const { host } = await hostWith();
    const [top, middle, bottom] = await chain(host, 3);
    await host.settle(middle!);
    await host.revive(bottom!);
    assert.deepEqual(await host.reap(Date.now() + 2 * DAY), [middle]);
    assert.equal(parentOf(host, bottom!), top);
    assert.equal(store.readMeta(bottom!)?.parentId, top);
  });

  it("keeps the Parent across a restart and drops one whose record is gone", async () => {
    const first = await hostWith();
    const [top, child] = await chain(first.host, 2);
    const [orphan] = await chain(first.host, 1);
    store.writeMeta({ ...store.readMeta(orphan!)!, parentId: "gone" });
    await first.host.shutdown();

    const second = await hostWith();
    assert.equal(parentOf(second.host, child!), top);
    assert.equal(parentOf(second.host, orphan!), undefined);
    assert.equal(store.readMeta(orphan!)?.parentId, undefined);
  });

  it("gives a Fork the Parent of its source", async () => {
    const { host, backend } = await hostWith();
    const [top, child] = await chain(host, 2);
    await host.send(child!, "hello", "now");
    backend.latest.completeTurn();
    const message = host.logFor(child!).since(0).find(({ event }) => event.type === "user_message")!.event as { id: string };
    const fork = await host.fork(child!, message.id);
    assert.equal(parentOf(host, fork), top);
  });
});
