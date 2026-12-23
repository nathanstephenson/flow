import { describe, it } from "node:test";
import assert from "node:assert/strict";

import type { TodoItem } from "../../../src/protocol/events.ts";
import { todoChanges, todoCount, todoPrecis, todoProgress } from "./todo-list.ts";
import { toolKind } from "../../../src/client/tool-display.ts";

const items: TodoItem[] = [
  { content: "Read the code", status: "completed" },
  { content: "Write the test", status: "in_progress" },
  { content: "Make it pass", status: "pending" },
];

describe("Todo List presentation", () => {
  it("counts what is done and names the item in progress", () => {
    const progress = todoProgress(items);
    assert.equal(progress.done, 1);
    assert.equal(progress.total, 3);
    assert.equal(progress.current?.content, "Write the test");
    assert.equal(progress.finished, false);
    assert.equal(todoCount(items), "1/3");
  });

  it("falls back to the next pending item when nothing is in progress", () => {
    assert.equal(todoProgress([items[0]!, items[2]!]).current?.content, "Make it pass");
  });

  it("is finished only when every item is completed", () => {
    const done = items.map((item) => ({ ...item, status: "completed" as const }));
    assert.equal(todoProgress(done).finished, true);
    assert.equal(todoProgress(done).current, undefined);
    assert.equal(todoProgress([]).finished, false);
  });

  it("précises a tool row by what it left", () => {
    assert.equal(todoPrecis(items), "Updated todos · 1/3");
    assert.equal(todoPrecis([]), "Cleared todos");
  });

  it("treats Claude's Task tools as todo tools, and TaskGet as not", () => {
    for (const name of ["TodoWrite", "TaskCreate", "TaskUpdate", "TaskList"]) assert.equal(toolKind(name), "todo", name);
    assert.equal(toolKind("TaskGet"), "other");
    assert.equal(toolKind("Task"), "agent");
  });
});

describe("what one Todo List report changed", () => {
  const a = (status: TodoItem["status"]): TodoItem => ({ content: "a", status });
  const b = (status: TodoItem["status"]): TodoItem => ({ content: "b", status });

  it("is the whole list when there was no list before", () => {
    assert.deepEqual(todoChanges(undefined, [a("pending"), b("pending")]), [a("pending"), b("pending")]);
  });

  it("is only the items that are new or changed status", () => {
    assert.deepEqual(todoChanges([a("in_progress"), b("pending")], [a("completed"), b("pending")]), [a("completed")]);
    assert.deepEqual(todoChanges([a("pending")], [a("pending"), b("pending")]), [b("pending")]);
  });

  it("is the whole list when nothing changed, so the row is never empty", () => {
    assert.deepEqual(todoChanges([a("pending")], [a("pending")]), [a("pending")]);
  });
});
