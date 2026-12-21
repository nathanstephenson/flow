/**
 * Turning a file-editing tool call into something readable.
 *
 * Shared with the browser the same way the reducer is: types only, so stripping leaves standalone
 * ESM. Kept out of the DOM so it can be tested directly.
 */

import type { DiffHunk, DiffLine } from "../protocol/git.ts";
import type { ToolCallContent } from "../protocol/events.ts";

export type EditDiff = {
  path?: string;
  removed: string[];
  added: string[];
};

/**
 * Recognises the file-editing tools whose output people actually read. Claude's Edit carries
 * `old_string`/`new_string`; Write carries `content` with nothing removed.
 */
export function editDiff(input: unknown): EditDiff | undefined {
  if (!input || typeof input !== "object") return undefined;
  const record = input as Record<string, unknown>;

  const before = typeof record["old_string"] === "string" ? record["old_string"] : undefined;
  const after =
    typeof record["new_string"] === "string"
      ? record["new_string"]
      : typeof record["content"] === "string"
        ? record["content"]
        : undefined;

  if (before === undefined && after === undefined) return undefined;

  return {
    ...(typeof record["file_path"] === "string" ? { path: record["file_path"] } : {}),
    removed: lines(before),
    added: lines(after),
  };
}

/**
 * Every file change a tool call made, for display. The call's own `diff` content where the backend
 * reported it — one per edit, so a MultiEdit is several — and otherwise the legacy reading of its
 * input, which is all a transcript written before typed tool calls has. `oldText: null` is a new
 * file, so nothing is removed.
 */
export function toolDiffs(call: { input: unknown; content?: readonly ToolCallContent[] }): EditDiff[] {
  const typed = (call.content ?? []).flatMap((item): EditDiff[] =>
    item.type === "diff" ? [{ path: item.path, removed: lines(item.oldText ?? undefined), added: lines(item.newText) }] : [],
  );
  if (typed.length > 0) return typed;
  const legacy = editDiff(call.input);
  return legacy ? [legacy] : [];
}

export type DiffLineKind = "added" | "removed" | "context";
export type TextDiffLine = { text: string; kind: DiffLineKind };

/** Above this many line pairs the changed middle is not compared; it shows as removed then added. */
const LINE_DIFF_LIMIT = 1_000_000;

/**
 * A line-level diff of two fragments with no line numbers — what ACP's `diff` content and Claude's
 * Edit carry. Shared lines become context, so each change shows where it happens.
 */
export function lineDiff(removed: readonly string[], added: readonly string[]): TextDiffLine[] {
  let start = 0;
  while (start < removed.length && start < added.length && removed[start] === added[start]) start++;
  let end = 0;
  while (
    end < removed.length - start &&
    end < added.length - start &&
    removed[removed.length - 1 - end] === added[added.length - 1 - end]
  ) end++;

  const before = removed.slice(start, removed.length - end);
  const after = added.slice(start, added.length - end);
  const context = (text: string): TextDiffLine => ({ text, kind: "context" });
  return [
    ...removed.slice(0, start).map(context),
    ...middleDiff(before, after),
    ...removed.slice(removed.length - end).map(context),
  ];
}

function middleDiff(before: readonly string[], after: readonly string[]): TextDiffLine[] {
  const rows = before.length;
  const cols = after.length;
  if (rows * cols > LINE_DIFF_LIMIT) {
    return [
      ...before.map((text): TextDiffLine => ({ text, kind: "removed" })),
      ...after.map((text): TextDiffLine => ({ text, kind: "added" })),
    ];
  }

  const common = new Uint32Array((rows + 1) * (cols + 1));
  const at = (i: number, j: number) => i * (cols + 1) + j;
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = cols - 1; j >= 0; j--) {
      common[at(i, j)] = before[i] === after[j]
        ? common[at(i + 1, j + 1)]! + 1
        : Math.max(common[at(i + 1, j)]!, common[at(i, j + 1)]!);
    }
  }

  const out: TextDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < rows || j < cols) {
    if (i < rows && j < cols && before[i] === after[j]) {
      out.push({ text: before[i++]!, kind: "context" });
      j++;
    } else if (j >= cols || (i < rows && common[at(i + 1, j)]! >= common[at(i, j + 1)]!)) {
      out.push({ text: before[i++]!, kind: "removed" });
    } else {
      out.push({ text: after[j++]!, kind: "added" });
    }
  }
  return out;
}

/**
 * Labelled fences may contain just +/- fragments. Without a label, require a unified file header
 * and hunk, so ordinary tool output is not mistaken for changes. Keep every byte, including
 * newlines, for copying and search highlighting.
 */
export function textDiff(text: string, lang?: string): TextDiffLine[] | undefined {
  const labelled = Boolean(lang?.trim());
  if (!labelled) {
    const fileHeader = /^--- [^\n]*\n\+\+\+ [^\n]*\n/m.test(text);
    const hunkHeader = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m.test(text);
    if (!fileHeader || !hunkHeader) return undefined;
  }

  let remainingOld = 0;
  let remainingNew = 0;
  return (text.match(/[^\n]*\n|[^\n]+$/g) ?? []).map((line): TextDiffLine => {
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      remainingOld = Number(hunk[1] ?? 1);
      remainingNew = Number(hunk[2] ?? 1);
      return { text: line, kind: "context" };
    }
    const inHunk = remainingOld > 0 || remainingNew > 0;
    let kind: DiffLineKind = "context";
    if (inHunk || labelled) {
      // ---/+++ are file headers outside a hunk, but valid removed/added content inside one.
      if (line.startsWith("-") && (inHunk || !line.startsWith("--- "))) kind = "removed";
      if (line.startsWith("+") && (inHunk || !line.startsWith("+++ "))) kind = "added";
    }
    if (inHunk) {
      if (kind === "removed" || line.startsWith(" ")) remainingOld = Math.max(0, remainingOld - 1);
      if (kind === "added" || line.startsWith(" ")) remainingNew = Math.max(0, remainingNew - 1);
    }
    return { text: line, kind };
  });
}

export function numberedDiff(text: string): { deleted: boolean; hunks: DiffHunk[] } {
  const hunks: DiffHunk[] = [];
  let hunk: DiffHunk | undefined;
  let old = 0;
  let next = 0;
  for (const line of text.split("\n")) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      hunk = { oldStart: Number(header[1]), oldCount: Number(header[2] ?? 1), newStart: Number(header[3]), newCount: Number(header[4] ?? 1), lines: [{ kind: "context", text: line }] };
      hunks.push(hunk);
      old = hunk.oldStart;
      next = hunk.newStart;
    } else if (!hunk) continue;
    else if (line.startsWith("-")) hunk.lines.push({ kind: "removed", text: line, old: old++ });
    else if (line.startsWith("+")) hunk.lines.push({ kind: "added", text: line, new: next++ });
    else if (line.startsWith(" ")) hunk.lines.push({ kind: "context", text: line, old: old++, new: next++ });
    else if (line.startsWith("\\")) hunk.lines.push({ kind: "context", text: line });
  }
  return { deleted: /^\+\+\+ \/dev\/null$/m.test(text), hunks };
}

export function excerptHunks(hunks: DiffHunk[], deleted: boolean, range?: { from: number; to: number }): DiffHunk[] {
  if (!range) return hunks;
  return hunks.filter(hunk => {
    const start = deleted ? hunk.oldStart : hunk.newStart;
    const end = start + Math.max(deleted ? hunk.oldCount : hunk.newCount, 1) - 1;
    return start <= range.to && end >= range.from;
  }).map(hunk => trimHunk(hunk, deleted, range.from - EXCERPT_CONTEXT, range.to + EXCERPT_CONTEXT));
}

const EXCERPT_CONTEXT = 3;

function trimHunk(hunk: DiffHunk, deleted: boolean, from: number, to: number): DiffHunk {
  const [header, ...body] = hunk.lines;
  let next = deleted ? hunk.oldStart : hunk.newStart;
  const kept = body.filter(line => {
    const numbered = deleted ? line.old : line.new;
    const at = numbered ?? next;
    if (numbered !== undefined) next = numbered + 1;
    return at >= from && at <= to;
  });
  if (kept.length === body.length) return hunk;
  const side = (numbered: (line: DiffLine) => number | undefined, start: number, count: number) => {
    const numbers = kept.map(numbered).filter(at => at !== undefined);
    return numbers.length > 0 ? { start: numbers[0]!, count: numbers.length } : { start: count === 0 ? start : Math.max(start - 1, 0), count: 0 };
  };
  const old = side(line => line.old, hunk.oldStart, hunk.oldCount);
  const added = side(line => line.new, hunk.newStart, hunk.newCount);
  const text = header!.text.replace(/^@@ [^@]* @@/, `@@ -${old.start},${old.count} +${added.start},${added.count} @@`);
  return { oldStart: old.start, oldCount: old.count, newStart: added.start, newCount: added.count, lines: [{ ...header!, text }, ...kept] };
}

export function hunksUnchanged(excerpt: DiffHunk[], current: DiffHunk[]): boolean {
  const body = (hunk: DiffHunk) => `\n${hunk.lines.slice(1).map(line => line.text).join("\n")}\n`;
  const now = current.map(body);
  return excerpt.every(hunk => now.some(text => text.includes(body(hunk))));
}

function lines(text: string | undefined): string[] {
  if (!text) return [];
  const split = text.split("\n");
  while (split.length > 0 && split[split.length - 1] === "") split.pop();
  return split;
}
