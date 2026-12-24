import assert from "node:assert/strict";
import { test } from "node:test";
import type { Entry } from "../src/client/reduce.ts";
import { namedReceipts } from "../src/client/sent-message.ts";

const receipt = (sessionId: string): Entry => ({ kind: "notice", id: "n", level: "info", text: `Created Agent Session ${sessionId}`, sessionId });
const create = (result?: unknown): Entry => ({ kind: "tool", id: "t", name: "mcp__flow_sessions__session_create", input: { text: "Go" }, status: result ? "complete" : "running", result });
const created = (sessionId: string) => create([{ type: "text", text: JSON.stringify({ sessionId, delivery: "accepted" }) }]);

function hidden(entries: Record<string, Entry>): string[] {
  return namedReceipts(Object.keys(entries), (key) => entries[key]);
}

test("a receipt is hidden when a session_create bubble names its session", () => {
  assert.deepEqual(hidden({ "tool:t": created("new"), "notice:1": receipt("new") }), ["notice:1"]);
});

test("a receipt stays while no bubble names its session", () => {
  assert.deepEqual(hidden({ "tool:t": create(), "notice:1": receipt("new") }), []);
  assert.deepEqual(hidden({ "tool:t": created("other"), "notice:1": receipt("new") }), []);
});

test("other notices with a session are not hidden", () => {
  assert.deepEqual(hidden({ "tool:t": created("new"), "notice:1": { kind: "notice", id: "n", level: "info", text: "Created by Agent Session new", sessionId: "new" } }), []);
});
