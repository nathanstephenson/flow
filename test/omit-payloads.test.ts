import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Entry } from "../src/client/reduce.ts";
import { chainSummary, toolKind, toolOutcome } from "../src/client/tool-display.ts";
import { fullToolSummary, toolPrecis } from "../src/client/tool-summary.ts";
import { omitPayloads } from "../src/daemon/omit-payloads.ts";

type Tool = Extract<Entry, { kind: "tool" }>;
const BIG = "some text\n".repeat(500);
const tool = (patch: Partial<Tool>): Tool => ({ kind: "tool", id: "t", name: "Bash", input: {}, status: "complete", ...patch });
const omit = (entry: Entry): Entry => omitPayloads({ entries: [{ index: 0, entry }] }).entries[0]!.entry;

const large: Record<string, Tool> = {
  "a read": tool({ name: "Read", input: { file_path: `/deep/${"dir/".repeat(30)}file.ts` }, result: BIG }),
  "a search": tool({ name: "Grep", input: { pattern: "x", path: "/a" }, result: { content: [{ type: "text", text: BIG }] } }),
  "a screenshot": tool({ name: "mcp__browser__shot", input: { url: "http://a" }, result: [{ type: "image", data: "A".repeat(9_000), mimeType: "image/png" }] }),
  "an edit": tool({ name: "Edit", input: { file_path: "/a.ts", old_string: BIG, new_string: `${BIG}one more\n` }, result: "ok" }),
  "a typed new file": tool({ name: "patch", callKind: "edit", input: {}, content: [{ type: "diff", path: "/a.ts", oldText: null, newText: BIG }] }),
  "a typed edit": tool({ name: "patch", callKind: "edit", title: "Change a.ts", input: {}, content: [{ type: "diff", path: "/a.ts", oldText: "a", newText: BIG }] }),
  "a long command": tool({ input: { description: "Build it", command: BIG }, result: "ok" }),
  "a large nested input": tool({ name: "AskUserQuestion", input: { questions: [{ question: "Which?", options: [BIG] }, { question: "Why?" }] } }),
  "a running call": tool({ input: { command: "tail" }, update: BIG, status: "running" }),
  "a Todo List": tool({ name: "TodoWrite", input: { todos: [{ content: BIG }] }, todos: [{ content: "a", status: "pending" }] }),
};

describe("leaving large tool payloads out of what is sent", () => {
  for (const [name, entry] of Object.entries(large)) it(`keeps the closed row of ${name}`, () => {
    const sent = omit(entry) as Tool;
    assert.ok(sent.omitted);
    assert.ok(JSON.stringify(sent).length < JSON.stringify(entry).length / 2);
    assert.equal(sent.result, undefined);
    assert.equal(sent.update, undefined);
    assert.equal(toolPrecis(sent), toolPrecis(entry));
    assert.equal(toolOutcome(sent), toolOutcome(entry));
    assert.equal(toolKind(sent.name, sent), toolKind(entry.name, entry));
    assert.deepEqual(chainSummary([sent]), chainSummary([entry]));
    assert.equal(fullToolSummary(sent.input)?.slice(0, 900), fullToolSummary(entry.input)?.slice(0, 900));
    assert.deepEqual(sent.todos, entry.todos);
  });

  it("sends whole what is small, or shows its payload without being opened", () => {
    for (const entry of [
      tool({ result: "ok" }),
      tool({ result: BIG, status: "error" }),
      tool({ input: { command: BIG }, status: "running", authorisation: "asked" }),
      tool({ name: "mcp__flow_sessions__session_send", input: { sessionId: "s", text: BIG } }),
      { kind: "assistant", id: "a", text: BIG, final: true } satisfies Entry,
    ]) assert.equal(omit(entry), entry);
  });

  it("changes the hash with the call, and with nothing else", () => {
    const hash = (entry: Tool) => (omit(entry) as Tool).omitted!.hash;
    assert.equal(hash(tool({ result: BIG })), hash(tool({ result: BIG })));
    assert.notEqual(hash(tool({ result: BIG })), hash(tool({ result: `${BIG}.` })));
  });

  it("omits from the related entries of a snapshot", () => {
    const { related } = omitPayloads({ entries: [], related: [{ index: 3, entry: tool({ result: BIG }) }] });
    assert.equal(related[0]!.index, 3);
    assert.ok((related[0]!.entry as Tool).omitted);
  });
});
