import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { BackendEvent } from "../../src/protocol/events.ts";
import { FakeBackend, type FakeSession } from "../../src/backend/fake/index.ts";
import { runContract } from "./contract.ts";

const backend = new FakeBackend();

runContract({
  name: "fake",
  turnTimeoutMs: 1_000,
  createSession: (emit, tools) =>
    backend.create({ scope: "/tmp/scope", emit, ...(tools === undefined ? {} : { tools }) }),
  /**
   * Drives a Subagent as well as a plain turn, so the contract's Subagent assertions are
   * exercised rather than skipped. The Fake is the only adapter certain to report one, which is
   * what makes those assertions worth writing at all — and interleaving the child's text with the
   * parent's is the case that breaks anything assuming one producer per turn.
   *
   * Two Subagents, because the two now end differently: a foreground one closes on its own
   * `tool_result`, and a backgrounded one returns at launch and reports back after the turn has
   * ended (ADR 0016). The second is what stops the pairing assertion quietly only ever seeing the
   * easy case. The explorer spawns one of its own, so the producer assertions see a nested Subagent.
   */
  async runTurn(session, text) {
    const fake = session as FakeSession;
    await fake.prompt(text);
    fake.say("o", false);

    const subagent = fake.beginSubagent("explorer", "read a.ts");
    subagent.say("reading", false);
    fake.say("ok", true);
    subagent.useTool("Read", { path: "a.ts" }, "contents");
    subagent.wait("provider");
    subagent.resume();
    subagent.say("reading a.ts: contents", true);
    const nested = fake.beginSubagent("planner", "plan a.ts", { subagentId: subagent.subagentId });
    nested.say("planned", true);
    nested.finish("complete");
    subagent.finish("complete");

    const detached = fake.beginSubagent("watcher", "watch b.ts");
    detached.launch();

    fake.useTool("Read", { path: "a.ts" }, "contents");
    // An edit, so the typed-fields case sees a real `diff` rather than vacuously passing.
    fake.useTool("Edit", { file_path: "a.ts", old_string: "a", new_string: "b" }, "ok");
    fake.completeTurn();

    // After the turn end, which is the point: its card is still running, and this is what closes it.
    detached.say("b.ts is unchanged", true);
    detached.finish("complete");
  },
});

describe("fake tool calls", () => {
  it("give an Edit the kind, location and diff the Claude adapter would", async () => {
    const events: BackendEvent[] = [];
    const session = await backend.create({ scope: "/tmp/scope", emit: (event) => events.push(event) }) as FakeSession;
    await session.prompt("edit");
    session.useTool("Edit", { file_path: "a.ts", old_string: "a", new_string: "b" }, "ok");
    const started = events.find((event) => event.type === "tool_started");
    assert.ok(started?.type === "tool_started");
    assert.equal(started.kind, "edit");
    assert.deepEqual(started.locations, [{ path: "a.ts" }]);
    assert.deepEqual(started.content, [{ type: "diff", path: "a.ts", oldText: "a", newText: "b" }]);
    await session.dispose();
  });
});
