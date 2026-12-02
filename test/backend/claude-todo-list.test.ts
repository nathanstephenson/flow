import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import type { Query, SDKMessage, query } from "@anthropic-ai/claude-agent-sdk";

import { AsyncQueue } from "../../src/backend/claude/async-queue.ts";
import { ClaudeBackend } from "../../src/backend/claude/index.ts";
import { TodoList } from "../../src/backend/claude/todo-list.ts";
import { HOST_OWNED_EVENT_TYPES, type BackendEvent, type TodoItem } from "../../src/protocol/events.ts";

/**
 * The Todo List, from Claude's todo tools to `plan` snapshots.
 *
 * Driven with SDK-shaped messages: the `Task*` tools sit behind `CLAUDE_CODE_ENABLE_TASKS`, so
 * these shapes come from `sdk-tools.d.ts` rather than a recorded run.
 */

const todos = (...items: [string, TodoItem["status"]][]) => items.map(([content, status]) => ({ content, status }));

describe("the Todo List tracker", () => {
  it("takes a TodoWrite input as the whole list, dropping activeForm", () => {
    const list = new TodoList();
    const snapshot = list.settle("TodoWrite", { todos: [
      { content: "Read", status: "completed", activeForm: "Reading" },
      { content: "Write", status: "in_progress", activeForm: "Writing" },
    ] }, { oldTodos: [], newTodos: [] }, false);
    assert.deepEqual(snapshot, todos(["Read", "completed"], ["Write", "in_progress"]));
  });

  it("reports an emptied TodoWrite list as an empty snapshot", () => {
    const list = new TodoList();
    list.settle("TodoWrite", { todos: [{ content: "Read", status: "pending", activeForm: "Reading" }] }, undefined, false);
    assert.deepEqual(list.settle("TodoWrite", { todos: [] }, undefined, false), []);
  });

  it("builds a list from TaskCreate and TaskUpdate, in creation order", () => {
    const list = new TodoList();
    assert.deepEqual(list.settle("TaskCreate", { subject: "One", description: "" }, { task: { id: "1", subject: "One" } }, false),
      todos(["One", "pending"]));
    assert.deepEqual(list.settle("TaskCreate", { subject: "Two", description: "" }, { task: { id: "2", subject: "Two" } }, false),
      todos(["One", "pending"], ["Two", "pending"]));
    assert.deepEqual(list.settle("TaskUpdate", { taskId: "2", status: "in_progress" },
      { success: true, taskId: "2", updatedFields: ["status"] }, false), todos(["One", "pending"], ["Two", "in_progress"]));
    assert.deepEqual(list.settle("TaskUpdate", { taskId: "1", subject: "First" },
      { success: true, taskId: "1", updatedFields: ["subject"] }, false), todos(["First", "pending"], ["Two", "in_progress"]));
  });

  it("drops a deleted task", () => {
    const list = new TodoList();
    list.settle("TaskCreate", { subject: "One" }, { task: { id: "1", subject: "One" } }, false);
    list.settle("TaskCreate", { subject: "Two" }, { task: { id: "2", subject: "Two" } }, false);
    assert.deepEqual(list.settle("TaskUpdate", { taskId: "1", status: "deleted" }, { success: true, taskId: "1", updatedFields: [] }, false),
      todos(["Two", "pending"]));
  });

  it("reseeds the whole list from TaskList, which is how it recovers after a Revive", () => {
    const list = new TodoList();
    assert.deepEqual(list.settle("TaskList", {}, { tasks: [
      { id: "7", subject: "Old", status: "completed", blockedBy: [] },
      { id: "8", subject: "Current", status: "in_progress", blockedBy: [] },
    ] }, false), todos(["Old", "completed"], ["Current", "in_progress"]));
    assert.deepEqual(list.settle("TaskUpdate", { taskId: "8", status: "completed" }, { success: true, taskId: "8", updatedFields: [] }, false),
      todos(["Old", "completed"], ["Current", "completed"]));
  });

  it("ignores an update to a task it never saw", () => {
    const list = new TodoList();
    list.settle("TaskCreate", { subject: "One" }, { task: { id: "1", subject: "One" } }, false);
    assert.equal(list.settle("TaskUpdate", { taskId: "99", status: "completed" }, { success: true, taskId: "99", updatedFields: [] }, false), undefined);
  });

  it("changes nothing for a failed call", () => {
    const list = new TodoList();
    assert.equal(list.settle("TodoWrite", { todos: [{ content: "A", status: "pending" }] }, undefined, true), undefined);
    list.settle("TaskCreate", { subject: "One" }, { task: { id: "1", subject: "One" } }, false);
    assert.equal(list.settle("TaskUpdate", { taskId: "1", status: "completed" }, { success: false, taskId: "1", updatedFields: [], error: "no" }, false), undefined);
    assert.deepEqual(list.snapshot(), todos(["One", "pending"]));
  });

  it("reports nothing when the list did not change", () => {
    const list = new TodoList();
    const input = { todos: [{ content: "A", status: "pending", activeForm: "A-ing" }] };
    assert.ok(list.settle("TodoWrite", input, undefined, false));
    assert.equal(list.settle("TodoWrite", input, undefined, false), undefined);
    assert.equal(list.settle("TaskGet", { taskId: "1" }, { task: null }, false), undefined);
  });
});

async function sessionFixture(t: TestContext) {
  const messages = new AsyncQueue<SDKMessage>();
  const events: BackendEvent[] = [];
  const backend = new ClaudeBackend({ allowedTools: [], query: (() => ({
    [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
    supportedModels: async () => [{ value: "sonnet", supportedEffortLevels: ["high"] }],
    getContextUsage: async () => ({ totalTokens: 0, maxTokens: 100 }),
    close: () => messages.close(),
  }) as unknown as Query) as typeof query });
  const session = await backend.create({ scope: "/tmp", emit: (event) => events.push(event) });
  t.after(() => session.dispose());
  const drain = () => new Promise<void>((resolve) => setImmediate(resolve));
  const call = async (id: string, name: string, input: unknown, parent: string | null = null) => {
    messages.push({ type: "assistant", parent_tool_use_id: parent, message: { id: `message-${id}`, content: [
      { type: "tool_use", id, name, input },
    ] } } as unknown as SDKMessage);
    await drain();
  };
  const answer = async (id: string, result: unknown, options: { parent?: string | null; isError?: boolean } = {}) => {
    messages.push({ type: "user", parent_tool_use_id: options.parent ?? null,
      message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok", ...(options.isError ? { is_error: true } : {}) }] },
      tool_use_result: result } as unknown as SDKMessage);
    await drain();
  };
  const plans = () => events.filter((event) => event.type === "plan");
  return { call, answer, events, plans };
}

describe("a Claude session's Todo List", () => {
  it("follows a successful TodoWrite with a plan snapshot naming the call", async (t) => {
    const f = await sessionFixture(t);
    await f.call("todo-1", "TodoWrite", { todos: [{ content: "Plan", status: "in_progress", activeForm: "Planning" }] });
    assert.deepEqual(f.plans(), [], "nothing before the result");
    await f.answer("todo-1", { oldTodos: [], newTodos: [] });

    assert.deepEqual(f.plans(), [{ type: "plan", entries: todos(["Plan", "in_progress"]), callId: "todo-1" }]);
    const types = f.events.map((event) => event.type);
    assert.ok(types.indexOf("tool_ended") < types.indexOf("plan"), "the snapshot follows the tool_ended");
  });

  it("emits a snapshot per Task call that changes the list", async (t) => {
    const f = await sessionFixture(t);
    await f.call("c1", "TaskCreate", { subject: "One", description: "" });
    await f.answer("c1", { task: { id: "1", subject: "One" } });
    await f.call("c2", "TaskUpdate", { taskId: "1", status: "completed" });
    await f.answer("c2", { success: true, taskId: "1", updatedFields: ["status"] });
    await f.call("c3", "TaskGet", { taskId: "1" });
    await f.answer("c3", { task: null });

    assert.deepEqual(f.plans().map((event) => event.type === "plan" && [event.callId, event.entries]), [
      ["c1", todos(["One", "pending"])],
      ["c2", todos(["One", "completed"])],
    ]);
  });

  it("emits nothing for a denied or failed todo call", async (t) => {
    const f = await sessionFixture(t);
    await f.call("todo-1", "TodoWrite", { todos: [{ content: "Plan", status: "pending", activeForm: "Planning" }] });
    await f.answer("todo-1", undefined, { isError: true });
    assert.deepEqual(f.plans(), []);
  });

  it("leaves a Subagent's todo calls as ordinary tool rows", async (t) => {
    const f = await sessionFixture(t);
    await f.call("agent", "Agent", { subagent_type: "general-purpose", description: "help" });
    await f.call("todo-1", "TodoWrite", { todos: [{ content: "Sub", status: "pending", activeForm: "Subbing" }] }, "agent");
    await f.answer("todo-1", { oldTodos: [], newTodos: [] }, { parent: "agent" });

    assert.deepEqual(f.plans(), []);
    assert.ok(f.events.some((event) => event.type === "tool_ended" && event.callId === "todo-1"));
  });

  it("is a backend event, not one the Session Host owns", () => {
    assert.equal((HOST_OWNED_EVENT_TYPES as readonly string[]).includes("plan"), false);
  });
});
