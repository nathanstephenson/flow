import { useCallback, useState } from "react";

import { parsePinnedSessions } from "@/presentation/rail-sections.ts";

export type ClosedParents = {
  closed: ReadonlySet<string>;
  setOpen: (sessionId: string, open: boolean) => void;
};

export type OpenSettled = {
  open: ReadonlySet<string>;
  setOpen: (sessionId: string, open: boolean) => void;
};

export function useClosedParents(): ClosedParents {
  const [closed, setClosed] = useStoredSet("flow.rail-closed-parents");
  const setOpen = useCallback((sessionId: string, open: boolean) => setClosed(sessionId, !open), [setClosed]);
  return { closed, setOpen };
}

export function useOpenSettled(): OpenSettled {
  const [open, setOpen] = useStoredSet("flow.rail-open-settled");
  return { open, setOpen };
}

function useStoredSet(key: string): [ReadonlySet<string>, (sessionId: string, member: boolean) => void] {
  const [ids, setIds] = useState(() => parsePinnedSessions(read(key)));

  const setMember = useCallback(
    (sessionId: string, member: boolean) => {
      setIds((current) => {
        if (current.has(sessionId) === member) return current;
        const next = new Set(current);
        if (member) next.add(sessionId);
        else next.delete(sessionId);
        write(key, next);
        return next;
      });
    },
    [key],
  );

  return [ids, setMember];
}

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, ids: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(key, JSON.stringify([...ids]));
  } catch {
    return;
  }
}
