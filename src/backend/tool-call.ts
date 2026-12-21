/**
 * The typed half of a tool call (`ToolCallFields`, ACP's `kind`/`locations`/`content`), derived from
 * a backend's own tool name and arguments.
 *
 * Shared by the live adapters and the importers so a live call and the same call read back from a
 * backend's history carry the same fields. Pure: arguments arrive as `unknown` from a model, so every
 * access is narrowed, nothing throws, and input that does not fit returns no locations or diffs.
 *
 * `title` is never set: the précis the clients already derive from the input is what a title would
 * say. Text results are not copied into `content` either — they are in `result` already, and a
 * second copy would double the transcript.
 */

import type { ToolCallContent, ToolCallFields, ToolCallKind, ToolCallLocation } from "../protocol/events.ts";

const CLAUDE_KINDS: Record<string, ToolCallKind> = {
  Read: "read",
  NotebookRead: "read",
  Edit: "edit",
  MultiEdit: "edit",
  Write: "edit",
  NotebookEdit: "edit",
  Bash: "execute",
  BashOutput: "execute",
  KillShell: "execute",
  Grep: "search",
  Glob: "search",
  LS: "search",
  WebFetch: "fetch",
  WebSearch: "fetch",
  ExitPlanMode: "switch_mode",
};

/** Claude Code's built-in tools. Anything else — MCP tools, Task/Agent, TodoWrite — is `other`. */
export function claudeToolFields(name: string, input: unknown): ToolCallFields {
  const kind = Object.hasOwn(CLAUDE_KINDS, name) ? CLAUDE_KINDS[name]! : "other";
  const args = record(input);
  if (!args) return { kind };

  const path = text(args["file_path"]) ?? text(args["notebook_path"]);
  const line = name === "Read" ? positive(args["offset"]) : undefined;
  const locations: ToolCallLocation[] | undefined = path ? [{ path, ...(line ? { line } : {}) }] : undefined;

  let content: ToolCallContent[] | undefined;
  if (path && name === "Edit") {
    content = replacement(path, args["old_string"], args["new_string"]);
  } else if (path && name === "MultiEdit" && Array.isArray(args["edits"])) {
    content = args["edits"].flatMap((edit) => {
      const each = record(edit);
      return each ? replacement(path, each["old_string"], each["new_string"]) ?? [] : [];
    });
  } else if (path && name === "Write" && typeof args["content"] === "string") {
    content = [{ type: "diff", path, oldText: null, newText: args["content"] }];
  }

  return {
    kind,
    ...(locations ? { locations } : {}),
    ...(content && content.length > 0 ? { content } : {}),
  };
}

const PI_KINDS: Record<string, ToolCallKind> = {
  read: "read",
  edit: "edit",
  write: "edit",
  bash: "execute",
  grep: "search",
  find: "search",
  ls: "search",
};

/**
 * pi's built-in tools (`@earendil-works/pi-coding-agent`). Its edit takes `{ path, edits: [{ oldText,
 * newText }] }`, and still accepts the older single `{ path, oldText, newText }` — both are read.
 * Only the file tools get a location: grep/find/ls name a directory to search, not a file touched.
 */
export function piToolFields(name: string, input: unknown): ToolCallFields {
  const kind = Object.hasOwn(PI_KINDS, name) ? PI_KINDS[name]! : "other";
  const args = record(input);
  if (!args || (name !== "read" && name !== "edit" && name !== "write")) return { kind };
  const path = text(args["path"]);
  if (!path) return { kind };

  const line = name === "read" ? positive(args["offset"]) : undefined;
  const locations: ToolCallLocation[] = [{ path, ...(line ? { line } : {}) }];

  let content: ToolCallContent[] = [];
  if (name === "edit") {
    const edits = Array.isArray(args["edits"]) ? args["edits"] : [];
    content = edits.flatMap((edit) => {
      const each = record(edit);
      return each ? replacement(path, each["oldText"], each["newText"]) ?? [] : [];
    });
    content.push(...(replacement(path, args["oldText"], args["newText"]) ?? []));
  } else if (name === "write" && typeof args["content"] === "string") {
    content = [{ type: "diff", path, oldText: null, newText: args["content"] }];
  }

  return { kind, locations, ...(content.length > 0 ? { content } : {}) };
}

function replacement(path: string, oldText: unknown, newText: unknown): ToolCallContent[] | undefined {
  if (typeof oldText !== "string" || typeof newText !== "string") return undefined;
  return [{ type: "diff", path, oldText, newText }];
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function positive(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}
