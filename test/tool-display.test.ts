import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Entry } from "../src/client/reduce.ts";
import { chainSummary, resultText, toolHead, toolKind, toolOutcome } from "../src/client/tool-display.ts";

type Tool = Extract<Entry, { kind: "tool" }>;
const tool = (patch: Partial<Tool>): Tool => ({ kind: "tool", id: "t", name: "Bash", input: {}, status: "complete", ...patch });

describe("how a tool call is shown", () => {
  it("names the kind of tool for its icon", () => {
    assert.equal(toolKind("Bash"), "shell");
    assert.equal(toolKind("Read"), "read");
    assert.equal(toolKind("MultiEdit"), "edit");
    assert.equal(toolKind("Grep"), "search");
    assert.equal(toolKind("Glob"), "list");
    assert.equal(toolKind("WebFetch"), "web");
    assert.equal(toolKind("mcp__github__get_me"), "mcp");
    assert.equal(toolKind("Something"), "other");
  });

  it("reads result text from strings and content blocks", () => {
    assert.equal(resultText("a\nb"), "a\nb");
    assert.equal(resultText([{ type: "text", text: "a" }, { type: "image" }, { type: "text", text: "b" }]), "a\nb");
    assert.equal(resultText({ content: [{ type: "text", text: "c" }] }), "c");
    assert.equal(resultText({ exitCode: 0 }), undefined);
  });

  it("sums up a finished call only where it can", () => {
    assert.equal(toolOutcome(tool({ status: "error" })), "failed");
    assert.equal(toolOutcome(tool({ status: "running" })), undefined);
    assert.equal(toolOutcome(tool({ name: "Read", result: "one\ntwo\n" })), "2 lines");
    assert.equal(toolOutcome(tool({ name: "Glob", result: "a.ts" })), "1 file");
    assert.equal(toolOutcome(tool({ name: "Grep", result: [{ type: "text", text: "x\ny\nz" }] })), "3 results");
    assert.equal(toolOutcome(tool({ name: "Bash", result: "output" })), undefined);
    assert.equal(toolOutcome(tool({ name: "Edit", input: { old_string: "a", new_string: "b\nc" } })), "+2 −1");
  });
});

describe("how a typed tool call is shown", () => {
  it("lets the ACP kind decide the icon, for a tool whose name says nothing", () => {
    assert.equal(toolKind("run_it", { callKind: "execute" }), "shell");
    assert.equal(toolKind("x", { callKind: "read" }), "read");
    assert.equal(toolKind("x", { callKind: "search" }), "search");
    assert.equal(toolKind("x", { callKind: "fetch" }), "web");
    assert.equal(toolKind("x", { callKind: "delete" }), "delete");
    assert.equal(toolKind("x", { callKind: "move" }), "move");
    assert.equal(toolKind("x", { callKind: "think" }), "think");
    assert.equal(toolKind("x", { callKind: "switch_mode" }), "other");
    assert.equal(toolKind("x", { callKind: "edit" }), "edit");
    // A kind that contradicts the name wins.
    assert.equal(toolKind("Read", { callKind: "execute" }), "shell");
  });

  it("calls an edit that only creates files a write", () => {
    const created = { type: "diff" as const, path: "n.ts", oldText: null, newText: "x" };
    const changed = { type: "diff" as const, path: "a.ts", oldText: "a", newText: "b" };
    assert.equal(toolKind("edit_file", { callKind: "edit", content: [created] }), "write");
    assert.equal(toolKind("edit_file", { callKind: "edit", content: [created, changed] }), "edit");
  });

  it("keeps the icons Claude and pi rows had, kind or not", () => {
    assert.equal(toolKind("Glob", { callKind: "search" }), "list");
    assert.equal(toolKind("ls", { callKind: "search" }), "list");
    assert.equal(toolKind("Grep", { callKind: "search" }), "search");
    assert.equal(toolKind("NotebookEdit", { callKind: "edit" }), "write");
    assert.equal(toolKind("Write", { callKind: "edit", content: [{ type: "diff", path: "a", oldText: null, newText: "x" }] }), "write");
    assert.equal(toolKind("Bash", { callKind: "execute" }), "shell");
    assert.equal(toolKind("WebSearch", { callKind: "fetch" }), "web");
  });

  it("names MCP tools, Subagents and the Todo List by name, which ACP has no kind for", () => {
    assert.equal(toolKind("mcp__github__get_me", { callKind: "other" }), "mcp");
    assert.equal(toolKind("mcp__fs__read", { callKind: "read" }), "mcp");
    assert.equal(toolKind("Agent", { callKind: "other" }), "agent");
    assert.equal(toolKind("Task", { callKind: "other" }), "agent");
    assert.equal(toolKind("TodoWrite", { callKind: "other" }), "todo");
  });

  it("sums the outcome over every typed diff, and words it by the ACP kind", () => {
    assert.equal(toolOutcome(tool({
      name: "MultiEdit",
      input: { old_string: "ignored", new_string: "ignored" },
      content: [
        { type: "diff", path: "a", oldText: "a\nb", newText: "c" },
        { type: "diff", path: "a", oldText: null, newText: "d\ne\nf" },
      ],
    })), "+4 −2");
    assert.equal(toolOutcome(tool({ name: "cat_it", callKind: "read", result: "one\ntwo" })), "2 lines");
    assert.equal(toolOutcome(tool({ name: "Glob", callKind: "search", result: "a.ts" })), "1 file");
  });
});

describe("what a Tool Chain did", () => {
  it("names the actions in order of first use", () => {
    const calls = [tool({ name: "Bash" }), tool({ name: "Read" }), tool({ name: "Bash" }), tool({ name: "Grep" }), tool({ name: "Glob" })];
    assert.equal(chainSummary(calls).actions, "Ran 2 commands, read 1 file, searched 2 times");
  });

  it("counts tools it has no verb for as other tools", () => {
    assert.equal(chainSummary([tool({ name: "mcp__x__y" }), tool({ name: "Odd" })]).actions, "Used 2 tools");
    assert.equal(chainSummary([tool({ name: "Edit" }), tool({ name: "Odd" })]).actions, "Edited 1 file, used 1 other tool");
  });

  it("is calm about failures that later calls recovered from", () => {
    assert.deepEqual(
      [chainSummary([tool({ status: "error" }), tool({ status: "error" }), tool({})]).failed, chainSummary([tool({ status: "error" }), tool({})]).lastFailed],
      [2, false],
    );
    assert.equal(chainSummary([tool({}), tool({ status: "error" })]).lastFailed, true);
  });
});

describe("the head line of a tool card", () => {
  it("shows a shell command as a prompt line", () => {
    assert.equal(toolHead(tool({ name: "Bash", input: { command: "npm test", description: "Run tests" } })), "$ npm test");
  });

  it("shows a read path and a search pattern with its place", () => {
    assert.equal(toolHead(tool({ name: "Read", input: { file_path: "/a/b.ts" } })), "/a/b.ts");
    assert.equal(toolHead(tool({ name: "Grep", input: { pattern: "foo", path: "src" } })), "foo in src");
    assert.equal(toolHead(tool({ name: "Glob", input: { pattern: "**/*.ts" } })), "**/*.ts");
  });

  it("has nothing for other tools or missing fields", () => {
    assert.equal(toolHead(tool({ name: "Edit", input: { file_path: "/a" } })), undefined);
    assert.equal(toolHead(tool({ name: "Bash", input: {} })), undefined);
  });
});
