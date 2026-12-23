import type { Entry } from "./reduce.ts";
import type { ToolCallContent, ToolCallKind } from "../protocol/events.ts";
import { toolDiffs } from "./diff.ts";

export type ToolKind =
  | "shell"
  | "read"
  | "write"
  | "edit"
  | "delete"
  | "move"
  | "search"
  | "list"
  | "web"
  | "think"
  | "agent"
  | "todo"
  | "mcp"
  | "other";

const KINDS: [RegExp, ToolKind][] = [
  [/^mcp__/, "mcp"],
  [/^(bash|shell|exec|run_?command)$/, "shell"],
  [/^(read|read_?file|view|notebookread)$/, "read"],
  [/^(write|write_?file|create_?file|notebookedit)$/, "write"],
  [/^(edit|multi_?edit|str_replace(_based_edit_tool|_editor)?|apply_?patch)$/, "edit"],
  [/^(grep|search|ripgrep)$/, "search"],
  [/^(glob|ls|list|find|list_?directory)$/, "list"],
  [/^(web_?fetch|web_?search|fetch)$/, "web"],
  [/^(task|agent)$/, "agent"],
  [/^(todo_?write|task_?(create|update|list))$/, "todo"],
];

/** What ACP has no kind for, so the name is all there is to go on even when a `kind` is present. */
const NAMED_ONLY = new Set<ToolKind>(["mcp", "agent", "todo"]);

/**
 * Each ACP kind, and the finer kinds of ours it covers. The first is what the ACP kind alone means;
 * the name may pick a finer one from the rest — a Glob is ACP `search` but lists files, a Write is
 * ACP `edit` but creates one — so a Claude or pi row keeps the icon it had before kinds existed.
 */
const FROM_ACP: Record<ToolCallKind, readonly ToolKind[]> = {
  read: ["read"],
  edit: ["edit", "write"],
  delete: ["delete"],
  move: ["move"],
  search: ["search", "list"],
  execute: ["shell"],
  think: ["think"],
  fetch: ["web"],
  switch_mode: ["other"],
  other: ["other"],
};

/**
 * The kind of tool, for its icon and outcome wording. The backend's ACP `kind` decides where it gave
 * one; the name decides where it did not — every row of a transcript written before kinds existed —
 * and for what ACP has no word for (MCP tools, Subagents, the Todo List). ACP `other` says nothing,
 * so it falls back to the name as well.
 */
export function toolKind(name: string, call?: { callKind?: ToolCallKind; content?: readonly ToolCallContent[] }): ToolKind {
  const lower = name.toLowerCase();
  const named = KINDS.find(([pattern]) => pattern.test(lower))?.[1] ?? "other";
  const kind = call?.callKind;
  if (kind === undefined || kind === "other" || NAMED_ONLY.has(named)) return named;
  if (kind === "edit") {
    const diffs = (call?.content ?? []).filter((item) => item.type === "diff");
    if (diffs.length > 0) return diffs.every((diff) => diff.oldText === null) ? "write" : "edit";
  }
  const covered = FROM_ACP[kind] ?? ["other"];
  return covered.includes(named) ? named : covered[0]!;
}

/** The text of a result: a plain string, or the text blocks of a content array. */
export function resultText(result: unknown): string | undefined {
  if (typeof result === "string") return result;
  const blocks = Array.isArray(result)
    ? result
    : result !== null && typeof result === "object" && Array.isArray((result as { content?: unknown }).content)
      ? (result as { content: unknown[] }).content
      : undefined;
  if (!blocks) return undefined;
  const texts = blocks.flatMap((block) =>
    block !== null && typeof block === "object" && typeof (block as { text?: unknown }).text === "string"
      ? [(block as { text: string }).text]
      : [],
  );
  return texts.length > 0 ? texts.join("\n") : undefined;
}

function count(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  return text.split("\n").filter((line) => line.trim() !== "").length;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** What a finished call came to, in a few words for the end of its row. Undefined when unsure. */
export function toolOutcome(entry: Extract<Entry, { kind: "tool" }>): string | undefined {
  if (entry.omitted) return entry.omitted.outcome;
  if (entry.status === "error") return "failed";
  if (entry.status !== "complete") return undefined;
  const diffs = toolDiffs(entry);
  if (diffs.length > 0) {
    const added = diffs.reduce((sum, diff) => sum + diff.added.length, 0);
    const removed = diffs.reduce((sum, diff) => sum + diff.removed.length, 0);
    return `+${added} −${removed}`;
  }
  const lines = count(resultText(entry.result));
  if (lines === undefined) return undefined;
  switch (toolKind(entry.name, entry)) {
    case "read": return plural(lines, "line");
    case "list": return plural(lines, "file");
    case "search": return plural(lines, "result");
    default: return undefined;
  }
}

type Tool = Extract<Entry, { kind: "tool" }>;

const ACTIONS: Partial<Record<ToolKind, (n: number) => string>> = {
  shell: (n) => `ran ${plural(n, "command")}`,
  read: (n) => `read ${plural(n, "file")}`,
  write: (n) => `created ${plural(n, "file")}`,
  edit: (n) => `edited ${plural(n, "file")}`,
  delete: (n) => `deleted ${plural(n, "file")}`,
  move: (n) => `moved ${plural(n, "file")}`,
  search: (n) => `searched ${plural(n, "time")}`,
  web: (n) => `fetched ${plural(n, "page")}`,
  agent: (n) => `ran ${plural(n, "Subagent")}`,
  todo: () => "updated the Todo List",
};

const actionOf = (kind: ToolKind): ToolKind | undefined => (kind === "list" ? "search" : ACTIONS[kind] ? kind : undefined);

/** What a Tool Chain did, and whether its calls ended well: a failure a later call recovered from is not red. */
export function chainSummary(calls: readonly Tool[]): { actions: string; failed: number; lastFailed: boolean } {
  const counts = new Map<ToolKind, number>();
  let other = 0;
  for (const call of calls) {
    const action = actionOf(toolKind(call.name, call));
    if (action === undefined) other += 1;
    else counts.set(action, (counts.get(action) ?? 0) + 1);
  }
  const parts = [...counts].map(([kind, n]) => ACTIONS[kind]!(n));
  if (other > 0) parts.push(`used ${plural(other, parts.length > 0 ? "other tool" : "tool")}`);
  const actions = parts.join(", ");
  return {
    actions: actions.charAt(0).toUpperCase() + actions.slice(1),
    failed: calls.filter((call) => call.status === "error").length,
    lastFailed: calls.at(-1)?.status === "error",
  };
}

function field(input: unknown, key: string): string | undefined {
  if (input === null || typeof input !== "object") return undefined;
  const value = (input as Record<string, unknown>)[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** The one line a reader wants from a call's input, where the tool is known well enough to pick it. */
export function toolHead(entry: Tool): string | undefined {
  const input = entry.input;
  switch (toolKind(entry.name, entry)) {
    case "shell": {
      const command = field(input, "command");
      return command === undefined ? undefined : `$ ${command}`;
    }
    case "read":
      return field(input, "file_path") ?? field(input, "path");
    case "search":
    case "list": {
      const pattern = field(input, "pattern");
      const path = field(input, "path");
      return pattern === undefined ? undefined : path === undefined ? pattern : `${pattern} in ${path}`;
    }
    default:
      return undefined;
  }
}
