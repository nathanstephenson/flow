import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { claudeToolFields, piToolFields } from "../src/backend/tool-call.ts";

describe("a Claude tool call's typed fields", () => {
  it("gives an Edit its kind, file and one diff", () => {
    assert.deepEqual(claudeToolFields("Edit", { file_path: "/r/a.ts", old_string: "a", new_string: "b" }), {
      kind: "edit",
      locations: [{ path: "/r/a.ts" }],
      content: [{ type: "diff", path: "/r/a.ts", oldText: "a", newText: "b" }],
    });
  });

  it("gives a MultiEdit one diff per edit", () => {
    const fields = claudeToolFields("MultiEdit", {
      file_path: "/r/a.ts",
      edits: [{ old_string: "a", new_string: "b" }, { old_string: "c", new_string: "d" }, "junk"],
    });
    assert.equal(fields.kind, "edit");
    assert.deepEqual(fields.content, [
      { type: "diff", path: "/r/a.ts", oldText: "a", newText: "b" },
      { type: "diff", path: "/r/a.ts", oldText: "c", newText: "d" },
    ]);
  });

  it("gives a Write a diff from nothing", () => {
    assert.deepEqual(claudeToolFields("Write", { file_path: "/r/new.ts", content: "x\n" }).content, [
      { type: "diff", path: "/r/new.ts", oldText: null, newText: "x\n" },
    ]);
  });

  it("gives a Read its file and line, and no content", () => {
    assert.deepEqual(claudeToolFields("Read", { file_path: "/r/a.ts", offset: 40, limit: 10 }), {
      kind: "read",
      locations: [{ path: "/r/a.ts", line: 40 }],
    });
  });

  it("names the ACP kind of the other built-ins", () => {
    assert.equal(claudeToolFields("Bash", { command: "ls" }).kind, "execute");
    assert.equal(claudeToolFields("Grep", { pattern: "x" }).kind, "search");
    assert.equal(claudeToolFields("Glob", { pattern: "*.ts" }).kind, "search");
    assert.equal(claudeToolFields("WebFetch", { url: "https://example.com" }).kind, "fetch");
    assert.equal(claudeToolFields("ExitPlanMode", {}).kind, "switch_mode");
    assert.deepEqual(claudeToolFields("Bash", { command: "ls" }), { kind: "execute" });
  });

  it("leaves what ACP has no kind for as other", () => {
    for (const name of ["mcp__github__get_me", "Task", "Agent", "TodoWrite", "toString", "constructor"]) {
      assert.equal(claudeToolFields(name, {}).kind, "other", name);
    }
  });

  it("never throws on input that does not fit", () => {
    for (const input of [undefined, null, "x", 3, [], { file_path: 3 }, { file_path: "" }]) {
      const fields = claudeToolFields("Edit", input);
      assert.deepEqual(fields, { kind: "edit" }, JSON.stringify(input));
    }
    assert.deepEqual(claudeToolFields("Edit", { file_path: "/r/a.ts", old_string: 1, new_string: "b" }), {
      kind: "edit",
      locations: [{ path: "/r/a.ts" }],
    });
    assert.deepEqual(claudeToolFields("MultiEdit", { file_path: "/r/a.ts", edits: "no" }), {
      kind: "edit",
      locations: [{ path: "/r/a.ts" }],
    });
  });
});

describe("a pi tool call's typed fields", () => {
  it("gives an edit one diff per edits[] item, which is pi's argument shape", () => {
    assert.deepEqual(piToolFields("edit", { path: "src/a.ts", edits: [{ oldText: "a", newText: "b" }, { oldText: "c", newText: "d" }] }), {
      kind: "edit",
      locations: [{ path: "src/a.ts" }],
      content: [
        { type: "diff", path: "src/a.ts", oldText: "a", newText: "b" },
        { type: "diff", path: "src/a.ts", oldText: "c", newText: "d" },
      ],
    });
  });

  it("reads pi's older single-edit shape too", () => {
    assert.deepEqual(piToolFields("edit", { path: "src/a.ts", oldText: "a", newText: "b" }).content, [
      { type: "diff", path: "src/a.ts", oldText: "a", newText: "b" },
    ]);
  });

  it("gives a write a diff from nothing, and a read its line", () => {
    assert.deepEqual(piToolFields("write", { path: "n.ts", content: "x" }), {
      kind: "edit",
      locations: [{ path: "n.ts" }],
      content: [{ type: "diff", path: "n.ts", oldText: null, newText: "x" }],
    });
    assert.deepEqual(piToolFields("read", { path: "a.ts", offset: 5 }), { kind: "read", locations: [{ path: "a.ts", line: 5 }] });
  });

  it("names bash and the search tools, without a location", () => {
    assert.deepEqual(piToolFields("bash", { command: "ls" }), { kind: "execute" });
    assert.deepEqual(piToolFields("grep", { pattern: "x", path: "src" }), { kind: "search" });
    assert.deepEqual(piToolFields("find", { pattern: "*.ts" }), { kind: "search" });
    assert.deepEqual(piToolFields("ls", { path: "." }), { kind: "search" });
    assert.deepEqual(piToolFields("subagent", { prompt: "x" }), { kind: "other" });
  });

  it("never throws on input that does not fit", () => {
    for (const input of [undefined, null, "x", [], { path: 1 }, { path: "a.ts", edits: [null, 3, { oldText: 1 }] }]) {
      const fields = piToolFields("edit", input);
      assert.equal(fields.kind, "edit");
      assert.equal(fields.content, undefined, JSON.stringify(input));
    }
  });

  /**
   * Pins the shape `piToolFields` reads against the installed pi: if a pi upgrade renames
   * `edits[].oldText`/`newText` again, this fails instead of edit rows quietly losing their diffs.
   */
  it("reads the edit and write arguments the installed pi declares", () => {
    const entry = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
    const tools = entry.slice(0, entry.lastIndexOf("/dist/") + "/dist/".length) + "core/tools/";
    const edit = readFileSync(`${tools}edit.js`, "utf8");
    const write = readFileSync(`${tools}write.js`, "utf8");
    assert.match(edit, /path: Type\.String/);
    assert.match(edit, /edits: Type\.Array\(replaceEditSchema/);
    assert.match(edit, /oldText: Type\.String/);
    assert.match(edit, /newText: Type\.String/);
    assert.match(write, /path: Type\.String/);
    assert.match(write, /content: Type\.String/);
  });
});
