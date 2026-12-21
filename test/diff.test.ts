import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { editDiff, excerptHunks, hunksUnchanged, lineDiff, numberedDiff, textDiff, toolDiffs } from "../src/client/diff.ts";

describe("text diffs", () => {
  const unified = "diff --git a/a.txt b/a.txt\nindex 123..456 100644\n--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n context\n-old\n+new\n\\ No newline at end of file\n";

  it("colours only changed lines in unified output and leaves metadata neutral", () => {
    const lines = textDiff(unified)!;
    assert.deepEqual(lines.map((line) => line.kind), [
      "context", "context", "context", "context", "context", "context", "removed", "added", "context",
    ]);
    assert.equal(lines.map((line) => line.text).join(""), unified);
  });

  it("accepts explicit diff/patch fragments, including streaming and blank changed lines", () => {
    for (const lang of ["diff", "patch", "DIFF filename.txt"]) {
      assert.deepEqual(textDiff("-old\n+\n+unfinished", lang), [
        { text: "-old\n", kind: "removed" },
        { text: "+\n", kind: "added" },
        { text: "+unfinished", kind: "added" },
      ]);
    }
    assert.deepEqual(textDiff("", "diff"), []);
  });

  it("colours change markers in blocks with any language label", () => {
    const text = "const value = 1;\n-old\n+new\n-\n+\n-negative\n+positive\n -indented\n +indented\n";
    for (const lang of ["ts", "javascript", "python", "text", "unknown", "TS filename.ts"]) {
      const lines = textDiff(text, lang)!;
      assert.deepEqual(lines.map((line) => line.kind), [
        "context", "removed", "added", "removed", "added", "removed", "added", "context", "context",
      ]);
      assert.equal(lines.map((line) => line.text).join(""), text);
      assert.deepEqual(textDiff("+unfinished", lang), [{ text: "+unfinished", kind: "added" }]);
    }
  });

  it("does not colour unlabelled fragments, prose or tool output", () => {
    for (const text of ["+positive\n-negative", "--- a\n+++ b", "@@ -1 +1 @@\n-old\n+new", "", "git status"]) {
      assert.equal(textDiff(text), undefined);
    }
    assert.equal(textDiff("+positive\n-negative", "   "), undefined);
    assert.equal(textDiff("const value = 1;\n -indented\n +indented", "ts")!.every((line) => line.kind === "context"), true);
  });

  it("distinguishes file headers from similarly prefixed content inside hunks", () => {
    const text = "--- a/one\n+++ b/one\n@@ -1 +1 @@\n--- content\n+++ content\n--- a/two\n+++ b/two\n@@ -0,0 +1 @@\n+added\n+ordinary output";
    assert.deepEqual(textDiff(text)!.map((line) => line.kind), [
      "context", "context", "context", "removed", "added", "context", "context", "context", "added", "context",
    ]);
  });

  it("preserves CRLF, empty lines, tabs, HTML and the final newline exactly", () => {
    const text = "--- a\r\n+++ b\r\n@@ -1 +1 @@\r\n-\t<script>\r\n+\tnew\r\n\r\n";
    for (const lang of [undefined, "ts"]) {
      const lines = textDiff(text, lang)!;
      assert.equal(lines.map((line) => line.text).join(""), text);
      assert.equal(lines[3]!.kind, "removed");
      assert.equal(lines[4]!.kind, "added");
    }
  });
});

describe("edit diffs", () => {
  it("reads the shape Claude's Edit tool actually produces", () => {
    // Captured from a real session: {replace_all, file_path, old_string, new_string}.
    const diff = editDiff({
      replace_all: false,
      file_path: "/tmp/gh-demo/greeting.txt",
      old_string: "Hello, world!",
      new_string: "Goodbye, world!",
    });
    assert.deepEqual(diff, {
      path: "/tmp/gh-demo/greeting.txt",
      removed: ["Hello, world!"],
      added: ["Goodbye, world!"],
    });
  });

  it("treats a Write as pure addition", () => {
    assert.deepEqual(editDiff({ file_path: "a.txt", content: "one\ntwo\n" }), {
      path: "a.txt",
      removed: [],
      added: ["one", "two"],
    });
  });

  it("leaves non-editing tools alone", () => {
    assert.equal(editDiff({ file_path: "a.txt" }), undefined);
    assert.equal(editDiff("ls -la"), undefined);
    assert.equal(editDiff(undefined), undefined);
  });
});

describe("numbered diffs", () => {
  const modified = "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n@@ -10,2 +10,0 @@\n-ten\n-eleven\n\\ No newline at end of file\n";

  it("numbers old and new lines in each hunk", () => {
    const { deleted, hunks } = numberedDiff(modified);
    assert.equal(deleted, false);
    assert.deepEqual(hunks[0]!.lines, [
      { kind: "context", text: "@@ -1,3 +1,3 @@" },
      { kind: "context", text: " one", old: 1, new: 1 },
      { kind: "removed", text: "-two", old: 2 },
      { kind: "added", text: "+TWO", new: 2 },
      { kind: "context", text: " three", old: 3, new: 3 },
    ]);
    assert.deepEqual(hunks[1]!.lines.slice(1), [
      { kind: "removed", text: "-ten", old: 10 },
      { kind: "removed", text: "-eleven", old: 11 },
      { kind: "context", text: "\\ No newline at end of file" },
    ]);
  });

  it("numbers added and deleted files", () => {
    assert.deepEqual(numberedDiff("--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1,2 @@\n+a\n+b\n").hunks[0]!.lines.map(line => line.new), [undefined, 1, 2]);
    const gone = numberedDiff("--- a/g.txt\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-a\n-b\n");
    assert.equal(gone.deleted, true);
    assert.deepEqual(gone.hunks[0]!.lines.map(line => line.old), [undefined, 1, 2]);
  });

  it("selects every whole hunk that overlaps the range", () => {
    const { hunks } = numberedDiff(modified);
    assert.deepEqual(excerptHunks(hunks, false), hunks);
    assert.deepEqual(excerptHunks(hunks, false, { from: 3, to: 9 }), [hunks[0]]);
    assert.deepEqual(excerptHunks(hunks, false, { from: 10, to: 10 }), [hunks[1]]);
    assert.deepEqual(excerptHunks(hunks, false, { from: 4, to: 9 }), []);
    const gone = numberedDiff("--- a/g.txt\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-a\n-b\n");
    assert.deepEqual(excerptHunks(gone.hunks, true, { from: 2, to: 2 }), gone.hunks);
  });

  it("trims a hunk to the range and three lines of context", () => {
    const added = numberedDiff(`--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1,20 @@ fn\n${Array.from({ length: 20 }, (_, i) => `+${i + 1}\n`).join("")}`);
    const [hunk] = excerptHunks(added.hunks, false, { from: 10, to: 11 });
    assert.equal(hunk!.lines[0]!.text, "@@ -0,0 +7,8 @@ fn");
    assert.deepEqual([hunk!.newStart, hunk!.newCount, hunk!.oldStart, hunk!.oldCount], [7, 8, 0, 0]);
    assert.deepEqual(hunk!.lines.slice(1).map(line => line.new), [7, 8, 9, 10, 11, 12, 13, 14]);
    const { hunks } = numberedDiff(modified);
    assert.deepEqual(excerptHunks(hunks, false, { from: 2, to: 2 }), [hunks[0]]);
  });

  it("keeps a trimmed excerpt current while its lines are unchanged", () => {
    const added = numberedDiff(`--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1,20 @@\n${Array.from({ length: 20 }, (_, i) => `+${i + 1}\n`).join("")}`);
    const trimmed = excerptHunks(added.hunks, false, { from: 10, to: 10 });
    assert.equal(hunksUnchanged(trimmed, added.hunks), true);
    assert.equal(hunksUnchanged(trimmed, numberedDiff(`--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1,20 @@\n${Array.from({ length: 20 }, (_, i) => `+${i === 9 ? "x" : i + 1}\n`).join("")}`).hunks), false);
  });

  it("finds excerpt hunks that are no longer in the current diff", () => {
    const { hunks } = numberedDiff(modified);
    assert.equal(hunksUnchanged([hunks[0]!], hunks), true);
    assert.equal(hunksUnchanged([hunks[0]!], numberedDiff(modified.replace("+TWO", "+Two")).hunks), false);
    assert.equal(hunksUnchanged([hunks[0]!], []), false);
  });
});

describe("a tool call's diffs", () => {
  it("reads the typed diff content, one per edit, with a new file removing nothing", () => {
    assert.deepEqual(toolDiffs({
      input: { file_path: "ignored.ts", old_string: "x", new_string: "y" },
      content: [
        { type: "diff", path: "a.ts", oldText: "a\nb\n", newText: "c" },
        { type: "content", content: { type: "text", text: "not a diff" } },
        { type: "diff", path: "n.ts", oldText: null, newText: "new\n" },
      ],
    }), [
      { path: "a.ts", removed: ["a", "b"], added: ["c"] },
      { path: "n.ts", removed: [], added: ["new"] },
    ]);
  });

  it("falls back to the input where there is no typed diff, as in an old transcript", () => {
    const input = { file_path: "a.ts", old_string: "a", new_string: "b" };
    assert.deepEqual(toolDiffs({ input }), [editDiff(input)]);
    assert.deepEqual(toolDiffs({ input, content: [{ type: "content", content: { type: "text", text: "x" } }] }), [editDiff(input)]);
    assert.deepEqual(toolDiffs({ input: { command: "ls" } }), []);
  });
});

describe("line diffs", () => {
  it("keeps shared lines as context and puts each change where it happens", () => {
    assert.deepEqual(lineDiff(["a", "b", "c", "d"], ["a", "B", "c", "d", "e"]), [
      { text: "a", kind: "context" },
      { text: "b", kind: "removed" },
      { text: "B", kind: "added" },
      { text: "c", kind: "context" },
      { text: "d", kind: "context" },
      { text: "e", kind: "added" },
    ]);
  });

  it("shows a new file as all added and a deletion as all removed", () => {
    assert.deepEqual(lineDiff([], ["x"]), [{ text: "x", kind: "added" }]);
    assert.deepEqual(lineDiff(["x"], []), [{ text: "x", kind: "removed" }]);
  });

  it("falls back to removed then added when the changed middle is too large to compare", () => {
    const before = Array.from({ length: 2000 }, (_, i) => `old ${i}`);
    const after = Array.from({ length: 2000 }, (_, i) => `new ${i}`);
    const lines = lineDiff(["head", ...before, "tail"], ["head", ...after, "tail"]);
    assert.deepEqual(lines.map((line) => line.kind), [
      "context", ...before.map(() => "removed"), ...after.map(() => "added"), "context",
    ]);
  });
});
