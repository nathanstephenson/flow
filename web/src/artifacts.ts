import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { readEventStream } from "@client/connection.ts";
import type { ArtifactAnchor, ArtifactCommentsChanged, ArtifactSummary, ArtifactThread } from "../../src/protocol/artifacts.ts";
import { authenticatedFetch } from "@/authentication.ts";

/**
 * The browser's end of the Artifact routes (ADR 0051): fetch helpers, and one live subscription per
 * Agent Session to comment changes. Comments never travel in the transcript stream, so this is the
 * only way a second tab hears about a reply.
 */

const base = (sessionId: string) => `/api/sessions/${encodeURIComponent(sessionId)}/artifacts`;

async function json<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `Request failed (${response.status})`);
  }
  return (await response.json()) as T;
}

export async function listArtifacts(sessionId: string): Promise<ArtifactSummary[]> {
  return (await json<{ artifacts: ArtifactSummary[] }>(await authenticatedFetch(base(sessionId)))).artifacts;
}

export type ArtifactDocument = { html: string; nonce: string; revision: number; title: string };

export async function fetchArtifactDocument(sessionId: string, artifactId: string, revision: number): Promise<ArtifactDocument> {
  return await json<ArtifactDocument>(await authenticatedFetch(
    `${base(sessionId)}/${encodeURIComponent(artifactId)}/revisions/${revision}/document`, { cache: "no-store" }));
}

export async function fetchThreads(sessionId: string, artifactId: string): Promise<ArtifactThread[]> {
  return (await json<{ threads: ArtifactThread[] }>(await authenticatedFetch(`${base(sessionId)}/${encodeURIComponent(artifactId)}/comments`))).threads;
}

const write = (method: string, body: unknown): RequestInit => ({
  method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

export async function startThread(sessionId: string, artifactId: string, input: { body: string; anchor?: ArtifactAnchor; revision: number }): Promise<ArtifactThread> {
  return (await json<{ thread: ArtifactThread }>(await authenticatedFetch(`${base(sessionId)}/${encodeURIComponent(artifactId)}/comments`, write("POST", input)))).thread;
}

export async function replyToThread(sessionId: string, artifactId: string, threadId: string, input: { body: string; revision: number }): Promise<ArtifactThread> {
  return (await json<{ thread: ArtifactThread }>(await authenticatedFetch(
    `${base(sessionId)}/${encodeURIComponent(artifactId)}/comments/${encodeURIComponent(threadId)}/replies`, write("POST", input)))).thread;
}

export async function setResolved(sessionId: string, artifactId: string, threadId: string, resolved: boolean): Promise<ArtifactThread> {
  return (await json<{ thread: ArtifactThread }>(await authenticatedFetch(
    `${base(sessionId)}/${encodeURIComponent(artifactId)}/comments/${encodeURIComponent(threadId)}`, write("PATCH", { resolved })))).thread;
}

export async function deleteComment(sessionId: string, artifactId: string, threadId: string, commentId: string): Promise<void> {
  await json<unknown>(await authenticatedFetch(
    `${base(sessionId)}/${encodeURIComponent(artifactId)}/comments/${encodeURIComponent(threadId)}/replies/${encodeURIComponent(commentId)}`, { method: "DELETE" }));
}

type Listener = (change: ArtifactCommentsChanged) => void;
const streams = new Map<string, { listeners: Set<Listener>; stop: () => void }>();

/** Hear every comment change on one Agent Session's Artifacts. One stream per Agent Session, shared. */
export function subscribeArtifactComments(sessionId: string, listener: Listener): () => void {
  let stream = streams.get(sessionId);
  if (!stream) {
    const listeners = new Set<Listener>();
    let stopped = false;
    let controller: AbortController | undefined;
    void (async () => {
      let attempt = 0;
      while (!stopped) {
        controller = new AbortController();
        try {
          const response = await authenticatedFetch(`${base(sessionId)}/events`, { signal: controller.signal });
          if (response.status === 401 || response.status === 404) return;
          if (response.ok && response.body) {
            attempt = 0;
            for await (const change of readEventStream<ArtifactCommentsChanged>(response.body)) {
              for (const each of listeners) each(change);
            }
          }
        } catch {
          // Reconnect below.
        }
        if (stopped) return;
        attempt += 1;
        await new Promise((resolve) => setTimeout(resolve, Math.min(30_000, 1_000 * 2 ** Math.min(attempt, 5))));
      }
    })();
    stream = { listeners, stop: () => { stopped = true; controller?.abort(); } };
    streams.set(sessionId, stream);
  }
  stream.listeners.add(listener);
  const owned = stream;
  return () => {
    owned.listeners.delete(listener);
    if (owned.listeners.size === 0) {
      owned.stop();
      streams.delete(sessionId);
    }
  };
}

type ListState = { artifacts: ArtifactSummary[] | undefined; error: string | undefined };
type ListStore = { state: ListState; listeners: Set<() => void>; refresh: () => void; stop: () => void };
const lists = new Map<string, ListStore>();

/**
 * The session's Artifacts, shared by every card and pane showing them, refetched when a comment
 * changes or when a caller sees a revision the list does not have yet.
 */
function listStore(sessionId: string): ListStore {
  const existing = lists.get(sessionId);
  if (existing) return existing;
  let generation = 0;
  const store: ListStore = {
    state: { artifacts: undefined, error: undefined },
    listeners: new Set(),
    refresh: () => {
      const mine = ++generation;
      listArtifacts(sessionId).then(
        (artifacts) => { if (mine === generation) { store.state = { artifacts, error: undefined }; for (const each of store.listeners) each(); } },
        (failure: unknown) => { if (mine === generation) { store.state = { ...store.state, error: failure instanceof Error ? failure.message : String(failure) }; for (const each of store.listeners) each(); } },
      );
    },
    stop: () => {},
  };
  store.stop = subscribeArtifactComments(sessionId, () => store.refresh());
  store.refresh();
  lists.set(sessionId, store);
  return store;
}

export function useArtifactList(sessionId: string): ListState & { refresh: () => void } {
  const store = listStore(sessionId);
  const subscribe = useCallback((listener: () => void) => {
    const current = listStore(sessionId);
    current.listeners.add(listener);
    return () => {
      current.listeners.delete(listener);
      if (current.listeners.size === 0) {
        // Kept briefly, so a card scrolling out and back in does not refetch.
        setTimeout(() => {
          if (current.listeners.size > 0 || lists.get(sessionId) !== current) return;
          current.stop();
          lists.delete(sessionId);
        }, 5_000);
      }
    };
  }, [sessionId]);
  const state = useSyncExternalStore(subscribe, () => listStore(sessionId).state);
  return { ...state, refresh: store.refresh };
}

/** One Artifact's threads, kept live. */
export function useArtifactThreads(sessionId: string, artifactId: string): { threads: ArtifactThread[] | undefined; replace: (threads: ArtifactThread[]) => void } {
  const [threads, setThreads] = useState<ArtifactThread[]>();
  useEffect(() => {
    let cancelled = false;
    setThreads(undefined);
    fetchThreads(sessionId, artifactId).then((list) => { if (!cancelled) setThreads(list); }, () => { if (!cancelled) setThreads([]); });
    const stop = subscribeArtifactComments(sessionId, (change) => {
      if (change.artifactId === artifactId) setThreads(change.threads);
    });
    return () => { cancelled = true; stop(); };
  }, [sessionId, artifactId]);
  return { threads, replace: setThreads };
}
