import type { Entry } from "../../../src/client/reduce.ts";
import { resultText } from "./tool-display.ts";

export type SentMessage = { sessionId: string | undefined; text: string; failed: boolean };

export function sentMessage(entry: Extract<Entry, { kind: "tool" }>): SentMessage | undefined {
  const name = entry.name.replace(/^mcp__flow_sessions__/, "");
  if (name !== "session_send" && name !== "session_create") return undefined;
  const input = entry.input as { sessionId?: unknown; text?: unknown } | null;
  if (typeof input?.text !== "string") return undefined;
  const result = toolResultJson(entry.result);
  const sessionId = name === "session_send" ? input.sessionId : result?.sessionId;
  if (name === "session_send" && typeof sessionId !== "string") return undefined;
  return {
    sessionId: typeof sessionId === "string" ? sessionId : undefined,
    text: input.text,
    failed: entry.status === "error" || result?.delivery === "not-sent",
  };
}

export function namedReceipts(keys: readonly string[], getEntry: (key: string) => Entry | undefined): string[] {
  const named = new Set<string>();
  const receipts: [string, string][] = [];
  for (const key of keys) {
    const entry = getEntry(key);
    if (entry?.kind === "tool") {
      const sessionId = sentMessage(entry)?.sessionId;
      if (sessionId !== undefined) named.add(sessionId);
    } else if (entry?.kind === "notice" && entry.sessionId !== undefined && entry.text === `Created Agent Session ${entry.sessionId}`) {
      receipts.push([key, entry.sessionId]);
    }
  }
  return receipts.filter(([, sessionId]) => named.has(sessionId)).map(([key]) => key);
}

function toolResultJson(result: unknown): { sessionId?: unknown; delivery?: unknown } | undefined {
  try {
    return JSON.parse(resultText(result) ?? "") as { sessionId?: unknown; delivery?: unknown };
  } catch {
    return undefined;
  }
}
