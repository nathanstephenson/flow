import { createHash } from "node:crypto";
import type { Entry } from "../client/reduce.ts";
import { sentMessage } from "../client/sent-message.ts";
import { toolOutcome } from "../client/tool-display.ts";
import type { ToolCallContent } from "../protocol/events.ts";
import type { IndexedEntry } from "../protocol/presentation.ts";

type Tool = Extract<Entry, { kind: "tool" }>;

const INLINE_LIMIT = 2_048;
/** More than any closed surface shows of an argument. */
const ARGUMENT_LIMIT = 1_000;

const sent = new WeakMap<Entry, Entry>();

/** A presentation frame or page as a client that fetches large tool payloads itself receives it (ADR 0029). */
export function omitPayloads<T extends { entries: IndexedEntry[]; related?: IndexedEntry[] }>(frame: T): T {
  return { ...frame, entries: frame.entries.map(omit), ...(frame.related ? { related: frame.related.map(omit) } : {}) };
}

function omit(item: IndexedEntry): IndexedEntry {
  let entry = sent.get(item.entry);
  if (!entry) {
    entry = item.entry.kind === "tool" ? omitPayload(item.entry) : item.entry;
    sent.set(item.entry, entry);
  }
  return entry === item.entry ? item : { ...item, entry };
}

/** A failed call opens itself, a sent message has no closed state, and a prompt shows its whole input. */
function omitPayload(entry: Tool): Tool {
  if (entry.status === "error" || entry.authorisation === "asked" || sentMessage(entry)) return entry;
  const json = JSON.stringify(entry);
  if (json.length <= INLINE_LIMIT) return entry;
  const { update: _update, result: _result, content, ...rest } = entry;
  const outcome = toolOutcome(entry);
  return {
    ...rest,
    input: clip(entry.input),
    ...(content ? { content: content.flatMap(withoutText) } : {}),
    omitted: {
      hash: createHash("sha1").update(json).digest("base64url"),
      ...(outcome === undefined ? {} : { outcome }),
    },
  };
}

function clip(value: unknown): unknown {
  if (typeof value === "string") return value.slice(0, ARGUMENT_LIMIT);
  if (Array.isArray(value)) return value.map(clip);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clip(item)]));
}

/** What `toolKind` reads: which files changed, and whether each is new. */
function withoutText(item: ToolCallContent): ToolCallContent[] {
  return item.type === "diff" ? [{ ...item, oldText: item.oldText === null ? null : "", newText: "" }] : [];
}
