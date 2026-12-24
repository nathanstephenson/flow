import { useCallback, useEffect, useState, type RefObject } from "react";
import { flushSync } from "react-dom";

import type { Entry } from "@client/reduce.ts";
import { useHost } from "@/host.tsx";

type Tool = Extract<Entry, { kind: "tool" }>;

/**
 * A tool call in full. The Entry itself where it was sent whole; otherwise it is read while the
 * section is open, kept after it closes, and read again only when the call has changed.
 */
export function useToolCall(
  sessionId: string,
  entry: Tool,
  open: boolean,
  body: RefObject<HTMLElement | null>,
): { call: Tool | undefined; error: string | undefined; retry: () => void } {
  const { connection } = useHost();
  const [loaded, setLoaded] = useState<{ hash: string; call: Tool }>();
  const [error, setError] = useState<string>();
  const { id } = entry;
  const hash = entry.omitted?.hash;
  const wanted = open && error === undefined && hash !== undefined && hash !== loaded?.hash;

  // `hash` is not a dependency: a call that streams changes faster than one read of it completes.
  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    connection.readToolCall(sessionId, id, controller.signal).then(
      (call) => {
        if (!controller.signal.aborted) holdScroll(body.current, () => setLoaded({ hash, call }));
      },
      (reason: unknown) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
      },
    );
    return () => controller.abort();
  }, [wanted, loaded, connection, sessionId, id, body]);

  return {
    call: hash === undefined ? entry : loaded?.call,
    error: hash === undefined ? undefined : error,
    retry: useCallback(() => setError(undefined), []),
  };
}

/** The transcript turns off scroll anchoring, so content that arrives above the reader must not push them. */
function holdScroll(body: HTMLElement | null, change: () => void): void {
  const scroller = body?.closest(".transcript-scroller");
  const before = body?.getBoundingClientRect().bottom ?? 0;
  flushSync(change);
  if (body && scroller && before <= scroller.getBoundingClientRect().top) {
    scroller.scrollTop += body.getBoundingClientRect().bottom - before;
  }
}
