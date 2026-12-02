import assert from "node:assert/strict";
import { it } from "node:test";

import { piTodoTool } from "../../src/backend/pi/todo-list.ts";
import type { BackendEvent, TodoItem } from "../../src/protocol/events.ts";

it("reports the whole Todo List a todo_write call sends, on that call", async () => {
  const events: BackendEvent[] = [];
  const tool = piTodoTool((event) => events.push(event));
  const todos: TodoItem[] = [
    { content: "Read the code", status: "completed" },
    { content: "Write the test", status: "in_progress", priority: "high" },
  ];
  await tool.execute("call-1", { todos }, undefined, undefined, undefined as never);
  await tool.execute("call-2", { todos: [] }, undefined, undefined, undefined as never);
  assert.deepEqual(events, [
    { type: "plan", entries: todos, callId: "call-1" },
    { type: "plan", entries: [], callId: "call-2" },
  ]);
});
