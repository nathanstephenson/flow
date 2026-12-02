import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import type { BackendEvent } from "../../protocol/events.ts";

export const TODO_TOOL = "todo_write";

const parameters = Type.Object({
  todos: Type.Array(Type.Object({
    content: Type.String({ minLength: 1 }),
    status: Type.Union([Type.Literal("pending"), Type.Literal("in_progress"), Type.Literal("completed")]),
    priority: Type.Optional(Type.Union([Type.Literal("high"), Type.Literal("medium"), Type.Literal("low")])),
  })),
});

export function piTodoTool(emit: (event: BackendEvent) => void) {
  return defineTool({
    name: TODO_TOOL,
    label: "Update todo list",
    description: "Replace your todo list for this session with the full list given. Use it to plan and track multi-step work: keep one item in_progress at a time and mark items completed as soon as they are done. Send an empty list to remove it.",
    promptSnippet: "Plan and track multi-step work as a todo list",
    parameters,
    execute: async (callId, { todos }) => {
      emit({ type: "plan", entries: todos, callId });
      return { content: [{ type: "text" as const, text: "Todo list updated." }], details: {} };
    },
  });
}
