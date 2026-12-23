import type { AttentionRaised, Command, SessionSummary } from "../protocol/commands.ts";
import type { BranchList } from "../protocol/git.ts";
import type { LoggedEvent } from "../protocol/events.ts";
import type { Entry } from "./reduce.ts";
import type { PresentationPage, PresentationSearch, PresentationSearchRange, PresentationSnapshot, PresentationUpdate } from "../protocol/presentation.ts";

/**
 * A client's view of the Session Host. Every front-end reaches the daemon through this shape, so
 * none can quietly grow a shortcut into a session object.
 */
export type Connection = {
  command<T = unknown>(command: Command): Promise<T>;
  /** The same array as the last call while the Session Host reports the list unchanged. */
  listSessions(): Promise<SessionSummary[]>;
  /**
   * What a Scope could be switched to, or have a worktree cut from.
   *
   * Here rather than left to each front-end's own fetch because a non-browser client has no other way to
   * reach a GET, and the alternative — making the list a Command — would put a query that changes outside
   * Flow through the door meant for things that change it.
   */
  branches(scope: string): Promise<BranchList>;
  /** Replay from `since`, then follow. Returns an unsubscribe. */
  subscribe(options: SubscribeOptions): () => void;
  /** Reduced entries, backward from an exclusive ordinal; never historical activity replay. */
  readPresentation(sessionId: string, before: number, signal?: AbortSignal): Promise<PresentationPage>;
  /** One tool call in full, where the transcript carried it with `omitted` set. */
  readToolCall(sessionId: string, callId: string, signal?: AbortSignal): Promise<Extract<Entry, { kind: "tool" }>>;
  /** The latest matches in the range. The query arrives already lowercased. */
  searchPresentation(sessionId: string, query: string, range: PresentationSearchRange, signal?: AbortSignal): Promise<PresentationSearch>;
  /** Current state and a tail snapshot first, then reduced changes. Reconnect refreshes loaded rows. */
  subscribePresentation(options: PresentationSubscribeOptions): () => void;
  /** New Attention raises from now on, with no replay. Returns an unsubscribe. */
  subscribeAttention(onRaise: (raised: AttentionRaised) => void): () => void;
};

export type PresentationSubscribeOptions = {
  sessionId: string;
  /** Evaluated on each connection attempt, including after older pages have been loaded. */
  start: () => number | undefined;
  onSnapshot: (snapshot: PresentationSnapshot) => void;
  onUpdate: (update: PresentationUpdate) => void;
  onError?: (error: Error) => void;
  onLink?: (link: LinkState) => void;
  silenceMs?: number;
};

/**
 * How the event stream is doing, for a caller that wants to say so. Only "gone" is terminal: the
 * others are stages of a loop that keeps trying, so a UI can distinguish "quiet" from "broken".
 */
export type LinkState = "connecting" | "live" | "retrying" | "gone";

export type SubscribeOptions = {
  sessionId: string;
  since: number;
  onEntry: (entry: LoggedEvent) => void;
  onError?: (error: Error) => void;
  /** Link transitions. Optional, so a caller that does not care needs no change. */
  onLink?: (link: LinkState) => void;
  /**
   * Silence watchdog, defaulting to SILENCE_MS. Overridable so the reconnect path can be tested in
   * milliseconds rather than in three quarters of a minute.
   */
  silenceMs?: number;
};

/** Reconnect backoff floor and ceiling, jittered so several clients do not retry in lockstep. */
const BACKOFF_MIN_MS = 500;
const BACKOFF_MAX_MS = 8_000;

/**
 * The Session Host sends no heartbeat, so at this layer a stream that has gone quiet is
 * indistinguishable from an Agent Session with nothing to say. docs/remote-access.md documents `--address 0.0.0.0`
 * for containers, where a proxy's idle timeout drops a quiet stream without telling either end.
 * Treating silence as death costs one resumed reconnect when the stream was merely idle, and is the
 * only thing that recovers the case where it was real.
 */
const SILENCE_MS = 45_000;

/**
 * Statuses no amount of retrying fixes: the Agent Session does not exist or has been reaped (404),
 * or this client may not read it (401/403 — in the browser, the /auth handoff was never completed
 * or its cookie has gone). Retrying these is a hot loop against a wall, so the link goes "gone".
 */
const FATAL_STATUS = new Set([401, 403, 404]);

export function connect(options: { url: string; token?: string | undefined; authenticationRequired?: (response: Response) => void }): Connection {
  // In the browser there is no token to put in a header: it is the HttpOnly cookie the /auth handoff
  // set, which is the whole reason that handoff exists (ADR 0004). Both of these are spread
  // conditionally rather than assigned `undefined`, because exactOptionalPropertyTypes is on.
  const headers: Record<string, string> = options.token
    ? { authorization: `Bearer ${options.token}` }
    : {};
  const credentials = options.token ? {} : { credentials: "same-origin" as const };
  let listed: { etag: string; sessions: SessionSummary[] } | undefined;

  async function readPart<T>(sessionId: string, part: string, signal: AbortSignal | undefined): Promise<T> {
    const response = await fetch(`${options.url}/api/sessions/${encodeURIComponent(sessionId)}/presentation${part}`, {
      headers, ...credentials, ...(signal ? { signal } : {}),
    });
    await requireOk(response, options.token, options.authenticationRequired);
    return await response.json() as T;
  }

  return {
    async command<T>(command: Command): Promise<T> {
      const response = await fetch(`${options.url}/api/command`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        ...credentials,
        body: JSON.stringify(command),
      });
      await requireOk(response, options.token, options.authenticationRequired);
      return ((await response.json()) as { result: T }).result;
    },

    async listSessions(): Promise<SessionSummary[]> {
      const held = listed;
      const response = await fetch(`${options.url}/api/sessions`, {
        headers: held ? { ...headers, "if-none-match": held.etag } : headers,
        ...credentials,
      });
      if (held && response.status === 304) return held.sessions;
      await requireOk(response, options.token, options.authenticationRequired);
      const sessions = (await response.json()) as SessionSummary[];
      const etag = response.headers.get("etag");
      listed = etag ? { etag, sessions } : undefined;
      return sessions;
    },

    async branches(scope: string): Promise<BranchList> {
      const url = `${options.url}/api/branches?scope=${encodeURIComponent(scope)}`;
      const response = await fetch(url, { headers, ...credentials });
      await requireOk(response, options.token, options.authenticationRequired);
      return (await response.json()) as BranchList;
    },

    readPresentation: (sessionId, before, signal) =>
      readPart<PresentationPage>(sessionId, `?before=${before}&limit=400&payloads=omit`, signal),

    readToolCall: (sessionId, callId, signal) =>
      readPart(sessionId, `/tool?call=${encodeURIComponent(callId)}`, signal),

    searchPresentation(sessionId, query, range, signal) {
      const params = new URLSearchParams({ q: query });
      for (const [key, value] of Object.entries(range)) if (value !== undefined) params.set(key, String(value));
      return readPart<PresentationSearch>(sessionId, `/search?${params}`, signal);
    },

    subscribePresentation({ sessionId, start, onSnapshot, onUpdate, onError, onLink, silenceMs }) {
      const events = `${options.url}/api/sessions/${encodeURIComponent(sessionId)}/presentation/events`;
      let stopped = false;
      let stream: AbortController | undefined;
      let wake: (() => void) | undefined;
      let attempt = 0;
      void (async () => {
        while (!stopped) {
          onLink?.("connecting");
          const controller = new AbortController();
          stream = controller;
          let silent = false;
          const arm = () => setTimeout(() => { silent = true; controller.abort(); }, silenceMs ?? SILENCE_MS);
          let watchdog = arm();
          const receivedChunk = () => { clearTimeout(watchdog); watchdog = arm(); };
          const openedAt = Date.now();
          try {
            const from = start();
            const response = await fetch(`${events}?limit=400&payloads=omit${from === undefined ? "" : `&start=${from}`}`, {
              headers, ...credentials, signal: controller.signal,
            });
            if (!response.ok || !response.body) {
              const error = await responseError(response, options.token, options.authenticationRequired);
              if (FATAL_STATUS.has(response.status)) { onLink?.("gone"); onError?.(error); return; }
              throw error;
            }
            let ready = false;
            for await (const frame of readEventStream<PresentationSnapshot | PresentationUpdate>(response.body, receivedChunk)) {
              if (stopped) return;
              if (frame.type === "snapshot") {
                onSnapshot(frame);
                ready = true;
                // A 200 response is not current activity until its snapshot has actually arrived.
                onLink?.("live");
              } else {
                if (!ready) throw new Error("Presentation stream did not begin with a snapshot");
                onUpdate(frame);
              }
            }
          } catch (error) {
            if (stopped) return;
            if (!silent) onError?.(error instanceof Error ? error : new Error(String(error)));
          } finally {
            clearTimeout(watchdog);
          }
          if (stopped) return;
          attempt = Date.now() - openedAt >= BACKOFF_MIN_MS ? 1 : attempt + 1;
          onLink?.("retrying");
          await new Promise<void>(resolve => {
            const timer = setTimeout(resolve, backoffMs(attempt));
            wake = () => { clearTimeout(timer); resolve(); };
          });
          wake = undefined;
        }
      })();
      return () => { stopped = true; stream?.abort(); wake?.(); };
    },

    subscribeAttention(onRaise) {
      let stopped = false;
      let stream: AbortController | undefined;
      let wake: (() => void) | undefined;
      let attempt = 0;
      void (async () => {
        while (!stopped) {
          const controller = new AbortController();
          stream = controller;
          const arm = () => setTimeout(() => controller.abort(), SILENCE_MS);
          let watchdog = arm();
          const receivedChunk = () => { clearTimeout(watchdog); watchdog = arm(); };
          const openedAt = Date.now();
          try {
            const response = await fetch(`${options.url}/api/attention/events`, {
              headers, ...credentials, signal: controller.signal,
            });
            if (FATAL_STATUS.has(response.status)) return;
            if (response.ok && response.body) {
              for await (const raised of readEventStream<AttentionRaised>(response.body, receivedChunk)) {
                if (stopped) return;
                onRaise(raised);
              }
            }
          } catch {
            if (stopped) return;
          } finally {
            clearTimeout(watchdog);
          }
          if (stopped) return;
          attempt = Date.now() - openedAt >= BACKOFF_MIN_MS ? 1 : attempt + 1;
          await new Promise<void>(resolve => {
            const timer = setTimeout(resolve, backoffMs(attempt));
            wake = () => { clearTimeout(timer); resolve(); };
          });
          wake = undefined;
        }
      })();
      return () => { stopped = true; stream?.abort(); wake?.(); };
    },

    subscribe({ sessionId, since, onEntry, onError, onLink, silenceMs }: SubscribeOptions): () => void {
      const events = `${options.url}/api/sessions/${encodeURIComponent(sessionId)}/events`;
      const silence = silenceMs ?? SILENCE_MS;
      let lastSeq = since;
      let attempt = 0;
      let stopped = false;
      let stream: AbortController | undefined;
      let wake: (() => void) | undefined;

      const stop = (): void => {
        stopped = true;
        stream?.abort();
        wake?.();
      };

      void (async () => {
        while (!stopped) {
          onLink?.("connecting");
          // One controller per attempt: both the watchdog and stop() abort the *current* stream.
          const controller = new AbortController();
          stream = controller;
          // Whether the abort below was the watchdog's rather than a real fault.
          let silent = false;
          const arm = (): ReturnType<typeof setTimeout> =>
            setTimeout(() => {
              silent = true;
              controller.abort();
            }, silence);
          let watchdog = arm();
          const openedAt = Date.now();
          try {
            // Resume, never replay. `since` is exclusive — SessionLog.since(seq) is slice(seq) —
            // and reduce stamps lastSeq from the entry's own seq, so this is exactly where we left
            // off with no off-by-one. Asking for 0 again would re-append every notice and every
            // Dormant/Settled marker, because their Entry ids are derived from the transcript's
            // length at the time (reduce.ts) and so differ on a second pass over a state that
            // already holds them.
            const response = await fetch(`${events}?since=${lastSeq}`, {
              headers,
              ...credentials,
              signal: controller.signal,
            });
            if (!response.ok || !response.body) {
              const error = await responseError(response, options.token, options.authenticationRequired);
              if (FATAL_STATUS.has(response.status)) {
                onLink?.("gone");
                onError?.(error);
                return;
              }
              throw error;
            }
            onLink?.("live");
            for await (const entry of readEventStream(response.body)) {
              clearTimeout(watchdog);
              watchdog = arm();
              if (entry.seq > lastSeq) lastSeq = entry.seq;
              onEntry(entry);
            }
            // Falling out of that loop is a lost link too, not an ending: the host closes a stream
            // only when it shuts down or the Agent Session is reaped.
          } catch (error) {
            if (stopped) return;
            // A watchdog abort is this code's own doing, and the reconnect is the whole response to
            // it — reporting it would put "operation aborted" in front of the user every SILENCE_MS
            // that an Agent Session had nothing to say.
            if (!silent) onError?.(error instanceof Error ? error : new Error(String(error)));
          } finally {
            clearTimeout(watchdog);
          }
          if (stopped) return;
          // A link that lasted counts as healthy, so the next drop backs off from the floor again;
          // one that dies on arrival keeps escalating.
          attempt = Date.now() - openedAt >= BACKOFF_MIN_MS ? 1 : attempt + 1;
          onLink?.("retrying");
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, backoffMs(attempt));
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
          wake = undefined;
        }
      })();

      return stop;
    },
  };
}

function backoffMs(attempt: number): number {
  const ceiling = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** (attempt - 1));
  // Jitter over the upper half of the window: still monotonic in `attempt`, but two clients that
  // dropped together do not come back together.
  return Math.round(ceiling * (0.5 + Math.random() / 2));
}

/** Minimal SSE reader: enough for `id:`/`data:` frames, which is all the host emits. */
export async function* readEventStream<T = LoggedEvent>(body: ReadableStream<Uint8Array>, onChunk?: () => void): AsyncGenerator<T> {
  const decoder = new TextDecoder();
  let buffer = "";

  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    onChunk?.();
    buffer += decoder.decode(chunk, { stream: true });
    let split = buffer.indexOf("\n\n");
    while (split !== -1) {
      const frame = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      const data = frame
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice("data:".length).trim())
        .join("");
      if (data) yield JSON.parse(data) as T;
      split = buffer.indexOf("\n\n");
    }
  }
}

/**
 * OIDC 401s carry an explicit login endpoint. A command is never replayed: its refused response is
 * handled first, then a fresh top-level navigation starts authentication. Bearer clients and legacy
 * local mode never take this browser-only path.
 */
async function requireOk(response: Response, token: string | undefined, authenticationRequired?: (response: Response) => void): Promise<void> {
  if (!response.ok) throw await responseError(response, token, authenticationRequired);
}

/** A refusal's `code`, when the host sent one, is kept on the Error so a client can act on it. */
async function responseError(response: Response, token: string | undefined, authenticationRequired?: (response: Response) => void): Promise<Error> {
  if (!token) authenticationRequired?.(response);
  const code = await response.clone().json().then((body: unknown) => (body as { code?: unknown } | null)?.code, () => undefined);
  const error = new Error(await describe(response));
  return typeof code === "string" ? Object.assign(error, { code }) : error;
}

async function describe(response: Response): Promise<string> {
  const body = await response.text().catch(() => "");
  // A proxy timeout says nothing about whether the host accepted or finished a command.
  if (response.status === 524) {
    return "524 Proxy timed out. Accepted commands may still be running. Check their status before retrying.";
  }

  const status = `${response.status} ${safeErrorText(response.statusText)}`.trim();
  const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType === "text/html" || contentType === "application/xhtml+xml") return status;

  let detail = "";
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed && typeof parsed === "object" && "error" in parsed && typeof parsed.error === "string") {
      detail = safeErrorText(parsed.error);
    }
  } catch {
    // Only plain text (or an untyped response) is useful without a JSON error envelope.
    if (!contentType || contentType === "text/plain") detail = safeErrorText(body);
  }
  return detail ? `${status}: ${detail}` : status;
}

/** Keep toasts single-line and short; never show markup, even from a mislabeled proxy response. */
function safeErrorText(text: string): string {
  if (/[<>]/.test(text)) return "";
  const normalized = text.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  const limit = 240;
  return normalized.length > limit ? `${normalized.slice(0, limit - 1)}…` : normalized;
}
