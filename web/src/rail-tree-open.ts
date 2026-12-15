import { useCallback, useState } from "react";

import { parsePinnedSessions } from "@/presentation/rail-sections.ts";

const KEY = "flow.rail-closed-parents";

export type ClosedParents = {
  closed: ReadonlySet<string>;
  setOpen: (sessionId: string, open: boolean) => void;
};

export function useClosedParents(): ClosedParents {
  const [closed, setClosed] = useState(() => parsePinnedSessions(read()));

  const setOpen = useCallback((sessionId: string, open: boolean) => {
    setClosed((current) => {
      if (current.has(sessionId) !== open) return current;
      const next = new Set(current);
      if (open) next.delete(sessionId);
      else next.add(sessionId);
      write(next);
      return next;
    });
  }, []);

  return { closed, setOpen };
}

function read(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function write(closed: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify([...closed]));
  } catch {
    return;
  }
}
