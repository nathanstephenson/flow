import type {
  AgentEvent,
  Capabilities,
  EffortLevel,
  LoggedEvent,
  ModelInfo,
  NoticeLevel,
  Producer,
  Question,
  Spend,
  SubagentWait,
  TodoItem,
  ToolCallContent,
  ToolCallFields,
  ToolCallKind,
  ToolCallLocation,
} from "../protocol/events.ts";
import type { SessionLifecycle, SessionStatus } from "../protocol/commands.ts";
import type { Branch, TourExcerpt } from "../protocol/git.ts";
import { compactTokens } from "./context-usage.ts";
import { deriveStatus } from "./status.ts";

/**
 * The reducer every front-end shares. The CLI and the web UI import this same function, which is
 * what stops them drifting.
 *
 * Pure and order-dependent only on `seq`: replaying a Presentation Transcript twice gives the same
 * state, and a client joining at `since: N` converges with one that saw everything.
 */

export type ToolStatus = "running" | "complete" | "error";

/** Flattened from SubagentState, so an Entry stays a flat record like every other one. */
export type SubagentStatus = "running" | "waiting" | "complete" | "aborted" | "error";

/** Flattened from EnquiryState, for the reason SubagentStatus is flattened from SubagentState. */
export type EnquiryStatus = "asked" | "answered" | "aborted";

/** Flattened from BackgroundCallState, for the same reason. No `waiting`: nothing reports one. */
export type BackgroundCallStatus = "running" | "complete" | "aborted" | "error";

/**
 * The Enquiry blocking this turn: what is being asked, and the id to answer it under.
 *
 * The whole thing rather than an id, because it reaches the web client's Chrome and the composer is
 * handed Chrome and nothing else — a component fetching the body out of the transcript when it could
 * have been handed it is a second data channel for one object.
 *
 * That is safe on a shallow-compared snapshot only because of how it is maintained: `reduce` mints
 * this once, when the Enquiry is first asked, and carries the *same reference* through every
 * streamed frame until something terminal drops it. What `activeSubagents` refuses is a value
 * rebuilt per tick, which could never compare equal to the one before it; this is the opposite, and
 * it holds the same contract `model` and `capabilities` already do.
 */
export type OpenEnquiry = { askId: string; questions: Question[]; context?: string; producer?: Producer };

/** Flattened from PermissionState, for the reason EnquiryStatus is flattened from EnquiryState. */
export type Authorisation = "asked" | "allowed" | "always" | "denied";

/**
 * The Permission Prompt blocking this turn: which tool wants to run, and the id to decide it under.
 *
 * The whole thing rather than an id, for the reason `OpenEnquiry` is whole — the composer is handed
 * Chrome and nothing else. Which is *all* it is: what the call would do reads off the `tool` Entry
 * this shares an id with, and `toolSummary` already turns that into a line both front-ends print.
 *
 * Maintained under the same contract as `asking`, and it has to be: minted once when the prompt is
 * first raised and then held by reference, so a repeated `asked` snapshot cannot republish a
 * shallow-compared chrome.
 */
export type OpenPermission = { callId: string; tool: string; context?: string; allowAlways?: boolean; authorizationScope?: string; producer?: Producer };

/** `rewound` marks an entry a Rewind took out of the Conversation Context. It stays in the Presentation Transcript. */
export type Entry = ({ rewound?: true }) & (
  /** `attachments` are ids; a front-end fetches the bytes from the Session Host to show them. */
  /** `at`: when the message was logged. */
  | { kind: "user"; id: string; text: string; note?: string; attachments?: string[]; at?: string; fromSessionId?: string; producer?: Producer }
  /** `endedAt`: when the turn ended, on the parent's last message of that turn only. */
  | { kind: "assistant"; id: string; text: string; final: boolean; producer?: Producer; endedAt?: string; excerpts?: Record<string, TourExcerpt> }
  | { kind: "thinking"; id: string; text: string; final: boolean; producer?: Producer }
  | {
      kind: "tool";
      id: string;
      name: string;
      input: unknown;
      update?: unknown;
      result?: unknown;
      status: ToolStatus;
      /**
       * The typed half of the call, where the backend reported it (`ToolCallFields`). Absent on
       * every row from a transcript written before these existed, so a front-end falls back to the
       * name and `input`. Each is replaced whole by a later event that carries it. `callKind` is the
       * event's `kind`, renamed because `kind` is what tells Entries apart.
       */
      callKind?: ToolCallKind;
      title?: string;
      locations?: ToolCallLocation[];
      content?: ToolCallContent[];
      /**
       * What a human decided about this call, where they were asked at all (ADR 0018).
       *
       * **Absent is the common case and means nobody was asked** — the tool was pre-approved or
       * carried a Standing Authorisation. It is not "denied", and a front-end must not render it as
       * a decision: most rows in most transcripts have none.
       *
       * Folded onto this Entry rather than given one of its own, which is the whole shape of the
       * feature in the reducer. A Permission Prompt is *about* this call and shares its id, and the
       * row a reader needs is the one already naming the tool and précising its arguments — a second
       * row would print `WebFetch https://…` and then `Permission: allowed` underneath it. The
       * alternative was an Entry kind that suppressed this one, the way an Enquiry's does, at the
       * cost of a case in four exhaustive switches to say less.
       *
       * `status` stays what the *call* did, and the two are independent readings: a denied call ends
       * `error`, because it did (the model got a refusal it can read), and an allowed one that then
       * failed says so too. Neither can be derived from the other.
       */
      authorisation?: Authorisation;
      /** Relay-only prompt metadata, retained so oldest-first promotion preserves its choices. */
      permissionContext?: string;
      allowAlways?: boolean;
      authorizationScope?: string;
      producer?: Producer;
      /**
       * The Todo List as this call left it, where this call was the one that produced a `plan`
       * snapshot. Lets the row show a checklist rather than the raw input, and is what a Rewind
       * reads the list back from.
       */
      todos?: TodoItem[];
      /** Where this was a `show_image` call: the Shown Images it put in the transcript, by Attachment-style id. */
      shown?: { images: string[]; caption?: string };
      /**
       * Where this was a `show_artifact` call: the Artifact Revision it put in the transcript. The
       * document itself is fetched by id when the reader opens it; the comments are not here at all.
       */
      artifact?: { artifactId: string; revision: number; title: string };
      /**
       * Never set by `reduce`. The Session Host sets it on an Entry it sends without its large
       * payload, with what a closed row needs from that payload (ADR 0029). `hash` identifies the
       * whole Entry, so a client knows when a payload it fetched is out of date.
       */
      omitted?: { hash: string; outcome?: string };
    }
  /**
   * One Subagent (ADR 0015). `id` is the spawning tool call's id, so this Entry and the `tool`
   * Entry beside it are two views of one thing: the tool row is what the parent asked for, and this
   * is what the subagent is doing about it. Two Entries rather than fields on one because `upsert`
   * is keyed on kind and id, and the two arrive from different events at different rates.
   */
  | {
      kind: "subagent";
      id: string;
      name: string;
      description?: string;
      model?: string;
      effort?: EffortLevel;
      status: SubagentStatus;
      waitingOn?: SubagentWait;
      producer?: Producer;
      /**
       * When the Subagent was first reported, and when it stopped.
       *
       * The only Entry carrying time, and deliberately so: a Subagent is the one thing here a
       * reader watches rather than reads, so how long it has been going is part of its state. Every
       * other Entry's moment is its position in the transcript.
       *
       * Taken from the event's own `at`, which the store otherwise discards. `startedAt` survives
       * every later snapshot — upsert replaces the Entry wholesale, so it has to be carried forward
       * explicitly or each snapshot would reset the clock.
       */
      startedAt: string;
      /** Absent while it is still working. Set once, by the snapshot that ends it. */
      endedAt?: string;
    }
  /**
   * One Background Call (ADR 0021). `id` is the id of the tool call the Backend Session is running
   * past the turn that made it, so this Entry and the `tool` Entry beside it are two views of one
   * thing — that row is the launch, and this is the work it started.
   *
   * Unlike a Subagent's, **the tool row is kept rather than suppressed.** A Subagent's row repeats
   * the brief its card already carries; a backgrounded `Bash`'s row carries the command, which is
   * nowhere else in the transcript, and its result well carries the launch receipt that `BashOutput`
   * is later pointed at. See `ownKeys` in web/src/presentation/subagent-rows.ts.
   */
  | {
      kind: "background_call";
      id: string;
      tool: string;
      status: BackgroundCallStatus;
      producer?: Producer;
      /**
       * When the Call was launched, and when it stopped.
       *
       * Carried for the reason a Subagent's are, and needed more: this is the only surface a
       * Background Call has, and "running" without "for how long" is what ADR 0016 recorded as the
       * gap — a Call working for minutes while the Agent Session reads Idle.
       */
      startedAt: string;
      /** Absent while it is still running. Set once, by the snapshot that ends it. */
      endedAt?: string;
    }
  /**
   * One Enquiry: every Question one `AskUserQuestion` call asked, and what came of them.
   *
   * `id` is the `askId`, which is the asking tool call's id — so this Entry and the `tool` Entry
   * beside it are two views of one thing, as a Subagent's two are (ADR 0015). The front-ends show
   * this one and suppress that one, for the reason `subagent-rows.ts` already gives: the two are
   * adjacent, carry the same brief, and only one of them carries a status.
   *
   * `answers` comes off the Enquiry's own snapshot rather than the tool result, because the SDK's
   * result is prose — *"The user answered: "…"="zod""* — and a front-end reading that would be
   * parsing an English sentence to find out what its own user clicked.
   *
   * No timestamps, unlike `subagent`. A Subagent is watched because it progresses; an Enquiry does
   * not — it is open or it is not, and how long it has been open changes nothing a reader can do
   * about it. Its moment is its position in the transcript, like every other Entry's.
   */
  | {
      kind: "enquiry";
      id: string;
      questions: Question[];
      status: EnquiryStatus;
      /** Present only on `answered`, index-aligned with `questions`. */
      answers?: string[][];
      context?: string;
      producer?: Producer;
    }
  | { kind: "notice"; id: string; level: NoticeLevel; text: string; sessionId?: string }
  /**
   * Going Dormant, Settling and Reviving are structural facts about an Agent Session's life, not
   * messages about it — ADR 0003 calls a Revive "a visible marker". Collapsing them into `notice`
   * meant the meaning was carried only by a text string, so every front-end had to recover it by
   * sniffing a prefix. Kept distinct, `applyEvent`'s exhaustive switch makes a front-end that has
   * not thought about markers a compile error.
   *
   * Compaction joins them for the same reason and one more: it is the only one of the four that is
   * a fact about the Conversation Context rather than the Agent Session, and a reader needs to tell
   * "the model was given a summary of what it had read" apart from "this session stopped".
   */
  | { kind: "marker"; id: string; marker: "dormant" | "settled" | "revived" | "compacted" | "rewound" | "forked"; text: string; fromSessionId?: string });

function combinedSpend(values: Spend[]): Spend {
  const result: Spend = { tokens: 0, cached: 0, costUSD: 0, models: [] };
  for (const value of values) {
    result.tokens += value.tokens; result.cached += value.cached; result.costUSD += value.costUSD;
    for (const model of value.models) {
      const prior = result.models.find(item => item.id === model.id);
      if (prior) { prior.tokens += model.tokens; prior.cached += model.cached; prior.costUSD += model.costUSD; }
      else result.models.push({ ...model });
    }
  }
  return result;
}

export type ViewState = {
  /**
   * Derived, never assigned by an arm — `reduce` works it out from the three fields below through
   * the same `deriveStatus` the Session Host calls.
   *
   * Held on the state rather than computed by every reader because the web client's Chrome is
   * compared per key by identity, and a getter would be a fresh value each time.
   */
  status: SessionStatus;
  /** This reducer's mirror of `SessionRecord.lifecycle`. Not on the Chrome. */
  lifecycle: SessionLifecycle;
  /** This reducer's mirror of `SessionRecord.turnInFlight`. Not on the Chrome. */
  turnInFlight: boolean;
  backend?: string;
  scope?: string;
  capabilities?: Capabilities;
  model?: ModelInfo;
  effort?: EffortLevel;
  permissionMode?: import("../protocol/events.ts").AgentPermissionMode;
  /** Absent when the Scope is not a repository, which is how a front-end hides the control. */
  branch?: Branch;
  /**
   * Set when the Scope is a worktree the Session Host made.
   *
   * Carried so a front-end can name the Project: a worktree Scope ends `<repo>/<branch>`, and one
   * showing only the last segment would name the branch and drop the repository.
   */
  worktree?: true;
  entries: Entry[];
  queue: string[];
  queuedMessages?: { id: string | undefined; text: string; attachments?: string[]; fromSessionId?: string }[];
  contextUsage?: { used: number; window: number; spend?: Spend };
  parentSpend?: Spend;
  workflowSpend?: Record<string, Spend>;
  spend?: Spend;
  /**
   * Subagents running or waiting right now.
   *
   * Carried rather than derived because the front-ends need it per frame while a subagent streams,
   * and counting it from `entries` there would be a scan of the whole transcript on every tick. Kept
   * current in `case "subagent"` instead, which runs a few times a turn.
   *
   * A number, not a list: it reaches the web client's Chrome, which is shallow-compared by identity,
   * so a fresh array would defeat the suppression that keeps a streaming snapshot from re-rendering
   * the chrome. See `sameChrome` in web/src/store/agent-session-view.ts.
   */
  activeSubagents: number;
  /**
   * Background Calls running right now (ADR 0021).
   *
   * A second count rather than folded into `activeSubagents`, because the two are shown in different
   * places: that one drives the Subagents surface, and a backgrounded `Bash` counted there would
   * promise a card in a pane that has none. Both feed `working()`, which is the one question that
   * does not care which of them is busy.
   *
   * A number for the reason `activeSubagents` is one.
   */
  activeBackgroundCalls: number;
  /**
   * The Enquiry blocking this turn, or absent.
   *
   * Drives the lockout: while this is set the composer may only answer it, in both front-ends. So
   * **everything that ends a turn or a Backend Session clears it** — not only the Enquiry's own
   * terminal snapshot, but `turn_ended`, `session_dormant`, `session_settled` and `session_ended`
   * too. A torn turn that left this set would lock the composer with no key that unlocks it, which
   * is the one failure of this feature a human could not recover from without reloading.
   */
  /*
   * `| undefined` explicitly, unlike every other optional here, because this one is *cleared* on
   * five different paths and `exactOptionalPropertyTypes` refuses an assigned `undefined` otherwise.
   * The alternative is an `omitAsking` helper beside `omitCompacting` called from all five — more
   * ceremony than the distinction earns, since nothing reads "absent" differently from "undefined".
   */
  asking?: OpenEnquiry | undefined;
  /**
   * The Permission Prompt blocking this turn, or absent.
   *
   * Drives the same lockout `asking` does and is cleared by the same five paths, for the same reason:
   * a prompt left set over a torn turn locks the composer on buttons that settle nothing.
   *
   * **The oldest open one, not a list.** One assistant message can carry several tool calls, so
   * several prompts can be open at once — they are decided oldest-first, and deciding one promotes
   * the next. Kept as a single value rather than a queue because this reaches a chrome compared by
   * identity per key: an array rebuilt on each arrival could never compare equal, and would
   * re-render the chrome on every streamed token. That is what `activeSubagents` is a number to
   * avoid. Held `undefined` rather than empty for the same reason, so a session that never sees a
   * prompt never republishes on the five clearing paths either.
   */
  authorising?: OpenPermission | undefined;
  /**
   * Set while the backend is summarising the Conversation Context.
   *
   * A boolean rather than a count: two compactions cannot overlap, because the host refuses a
   * second one while a turn is in flight and a compaction is not a turn to queue behind.
   */
  compacting?: true;
  /** The MCP servers a turn waits for before it starts. */
  waitingForMcp?: string[] | undefined;
  /**
   * Whether anybody has said anything yet.
   *
   * A boolean rather than a count, and set rather than derived from `entries`, for the reason
   * `activeSubagents` is a number: it reaches the web client's Chrome, which is shallow-compared,
   * so scanning `entries` in `chromeOf` would be work on every streamed frame to answer a question
   * that changes exactly once in a session's life.
   *
   * What it is for is the Rename item in the pane's overflow menu: a Summary Model cannot name a
   * session with nothing in it, and the front-ends hide what cannot apply rather than offering
   * something that comes back as a refusal.
   */
  spoken?: true;
  /**
   * The Agent Session's Todo List, or absent when there is none.
   *
   * It reaches the web client's Chrome, so it keeps its identity while it says the same thing: a
   * repeated snapshot does not mint a fresh array. `| undefined` explicitly, as `asking` is, because
   * it is cleared on more than one path.
   *
   * It outlives turns and Revives — only a new snapshot, a conversation Rewind, or a `user_message`
   * after every item is done changes it.
   */
  todoList?: TodoItem[] | undefined;
  endedReason?: string;
  lastSeq: number;
};

export function initialState(): ViewState {
  return {
    status: "idle",
    lifecycle: "live",
    turnInFlight: false,
    entries: [],
    queue: [],
    activeSubagents: 0,
    activeBackgroundCalls: 0,
    lastSeq: 0,
  };
}

/** Running and waiting are both live work; the three terminal states are not. */
function isActive(status: SubagentStatus): boolean {
  return status === "running" || status === "waiting";
}

export function reduceAll(entries: Iterable<LoggedEvent>, from: ViewState = initialState()): ViewState {
  let state = from;
  for (const entry of entries) state = reduce(state, entry);
  return state;
}

/** The parent's last message since the last user message gets the turn's end time. */
function stampTurnEnd(entries: Entry[], at: string): Entry[] {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]!;
    if (entry.kind === "user" && entry.producer === undefined) return entries;
    if (entry.kind === "assistant" && entry.producer === undefined) {
      if (entry.endedAt === at) return entries;
      const next = entries.slice();
      next[index] = { ...entry, endedAt: at };
      return next;
    }
  }
  return entries;
}

export function reduce(state: ViewState, entry: LoggedEvent): ViewState {
  /*
   * The cast is deliberate. `applyEvent`'s switch is exhaustive over `AgentEvent` and has no
   * `default` arm, which is what makes a new event type a compile error in every front-end — the
   * property the Entry union's comment relies on, and worth keeping.
   *
   * But a Presentation Transcript is durable and replayed in full forever (ADR 0001), so at runtime
   * it can hold an event *this build* has never heard of: one written before a rename, or by a newer
   * daemon against an older client. Such an event falls through the switch and `applyEvent` returns
   * undefined — and spreading that replaced the entire view with `{ lastSeq }`. No status, no
   * entries, no scope: one unrecognised line silently emptied a session.
   *
   * `lastSeq` still advances, because the event *was* consumed. Only its meaning is unavailable.
   */
  const next = applyEvent(state, entry.event, entry.at) as ViewState | undefined;
  if (next === undefined) return { ...state, lastSeq: entry.seq };
  if (next === state) return state;
  /*
   * Derived here rather than in the arms, through the function the Session Host also calls, so the
   * rail and the pane cannot disagree about what a session is doing. They used to be two switch
   * statements maintained by hand, which is what let the rail say settled while the pane said idle.
   */
  return {
    ...next,
    status: deriveStatus({
      lifecycle: next.lifecycle,
      turnInFlight: next.turnInFlight,
      // Independent producers can still need input after the parent turn ends, but their
      // requests do not occupy that turn.
      awaiting: (next.asking !== undefined && next.asking.producer === undefined) ||
        (next.authorising !== undefined && next.authorising.producer === undefined),
    }),
    lastSeq: entry.seq,
  };
}

function applyEvent(state: ViewState, event: AgentEvent, at: string): ViewState {
  switch (event.type) {
    case "session_started":
      return {
        ...state,
        backend: event.backend,
        scope: event.scope,
        capabilities: event.capabilities,
        ...(event.permissionMode ? { permissionMode: event.permissionMode } : {}),
        ...(event.worktree === undefined ? {} : { worktree: event.worktree }),
      };

    case "capabilities_changed":
      return { ...state, capabilities: event.capabilities };

    case "user_message":
      return {
        ...state,
        spoken: true,
        // A finished list has said what it had to; it goes when the human moves on.
        ...(state.todoList?.every((item) => item.status === "completed") ? { todoList: undefined } : {}),
        entries: upsert(state.entries, {
          kind: "user",
          id: event.id,
          ...(event.fromSessionId === undefined
            ? { text: event.text }
            : { text: event.text.slice(event.text.indexOf("\n") + 1), fromSessionId: event.fromSessionId }),
          ...(event.note === undefined ? {} : { note: event.note }),
          ...(event.attachments === undefined ? {} : { attachments: event.attachments }),
          at,
        }),
      };

    case "subagent_instruction":
      return { ...state, entries: upsert(state.entries, { kind: "user", id: event.id, text: event.text, producer: event.producer, at }) };

    case "turn_started":
      return { ...state, turnInFlight: true, ...doneWaitingForMcp(state) };

    case "message":
      return {
        ...state,
        entries: upsert(state.entries, {
          kind: "assistant",
          id: event.id,
          text: event.text,
          final: event.final,
          ...producerOf(event),
        }),
      };

    case "diff_excerpts":
      return {
        ...state,
        entries: state.entries.map((entry) => entry.kind === "assistant" && entry.id === event.messageId ? { ...entry, excerpts: event.excerpts } : entry),
      };

    case "thinking":
      return {
        ...state,
        entries: upsert(state.entries, {
          kind: "thinking",
          id: event.id,
          text: event.text,
          final: event.final,
          ...producerOf(event),
        }),
      };

    case "tool_started": {
      // A `shown_image` or `shown_artifact` can be logged before the backend reports the call it came from.
      const shown = state.entries.find((entry) => entry.kind === "tool" && entry.id === event.callId);
      return {
        ...state,
        entries: upsert(state.entries, {
          kind: "tool",
          id: event.callId,
          name: event.name,
          input: event.input,
          status: "running",
          ...toolFieldsOf(event),
          ...producerOf(event),
          ...(shown?.kind === "tool" && shown.shown ? { shown: shown.shown } : {}),
          ...(shown?.kind === "tool" && shown.artifact ? { artifact: shown.artifact } : {}),
        }),
      };
    }

    case "shown_image": {
      const shown = { images: event.images, ...(event.caption === undefined ? {} : { caption: event.caption }) };
      const known = state.entries.some((entry) => entry.kind === "tool" && entry.id === event.callId);
      return {
        ...state,
        entries: known
          ? patchTool(state.entries, event.callId, (tool) => ({ ...tool, shown }))
          : [...state.entries, { kind: "tool", id: event.callId, name: "show_image", input: {}, status: "complete", shown }],
      };
    }

    case "shown_artifact": {
      const artifact = { artifactId: event.artifactId, revision: event.revision, title: event.title };
      const known = state.entries.some((entry) => entry.kind === "tool" && entry.id === event.callId);
      return {
        ...state,
        entries: known
          ? patchTool(state.entries, event.callId, (tool) => ({ ...tool, artifact }))
          : [...state.entries, { kind: "tool", id: event.callId, name: "show_artifact", input: {}, status: "complete", artifact }],
      };
    }

    case "tool_updated":
      return { ...state, entries: patchTool(state.entries, event.callId, (tool) => ({ ...tool, update: event.update, ...toolFieldsOf(event) })) };

    case "tool_ended":
      return {
        ...state,
        entries: patchTool(state.entries, event.callId, (tool) => ({
          ...tool,
          result: event.result,
          status: event.isError ? "error" : "complete",
          ...toolFieldsOf(event),
        })),
      };

    case "subagent": {
      // Snapshots repeat, so the count moves on the *transition* rather than on each arrival: a
      // Subagent reporting `running` twice must not count twice.
      const previous = state.entries.find(
        (entry): entry is Extract<Entry, { kind: "subagent" }> =>
          entry.kind === "subagent" && entry.id === event.subagentId,
      );
      const wasActive = previous !== undefined && isActive(previous.status);
      const nowActive = isActive(event.state);
      // Carried forward, not re-read: a running Subagent reports repeatedly, and taking `at` each
      // time would keep resetting when it started. Cleared if it somehow resumes, so a live
      // Subagent never shows an end.
      const endedAt = nowActive ? undefined : (previous?.endedAt ?? at);
      return {
        ...state,
        activeSubagents: state.activeSubagents + (nowActive ? 1 : 0) - (wasActive ? 1 : 0),
        entries: upsert(state.entries, {
          kind: "subagent",
          id: event.subagentId,
          name: event.name,
          ...(event.description === undefined ? {} : { description: event.description }),
          ...(event.model === undefined ? {} : { model: event.model }),
          ...(event.effort === undefined ? {} : { effort: event.effort }),
          ...(event.producer === undefined ? {} : { producer: event.producer }),
          status: event.state,
          // Only ever set alongside "waiting", so a Subagent that resumes drops it rather than
          // carrying a stale object it is no longer waiting on.
          ...(event.state === "waiting" ? { waitingOn: event.on } : {}),
          startedAt: previous?.startedAt ?? at,
          ...(endedAt === undefined ? {} : { endedAt }),
        }),
      };
    }

    case "background_call": {
      const previous = state.entries.find(
        (entry): entry is Extract<Entry, { kind: "background_call" }> =>
          entry.kind === "background_call" && entry.id === event.callId,
      );
      // The same transition rule the arm above spells out, and for the same reason: a Background
      // Call settles through two messages in one tick, so a terminal snapshot arrives twice.
      const wasActive = previous?.status === "running";
      const nowActive = event.state === "running";
      const endedAt = nowActive ? undefined : (previous?.endedAt ?? at);
      return {
        ...state,
        activeBackgroundCalls: state.activeBackgroundCalls + (nowActive ? 1 : 0) - (wasActive ? 1 : 0),
        entries: upsert(state.entries, {
          kind: "background_call",
          id: event.callId,
          tool: event.tool,
          status: event.state,
          ...producerOf(event),
          startedAt: previous?.startedAt ?? at,
          ...(endedAt === undefined ? {} : { endedAt }),
        }),
      };
    }

    case "enquiry": {
      const open = event.state === "asked";
      /*
       * Minted once and then held by reference, which is what makes it safe on a shallow-compared
       * snapshot: a repeated `asked` snapshot must not produce a fresh object, or the web client's
       * chrome would republish on every one. Compared on the id rather than deep-equality because
       * the id is what identifies an Enquiry and its questions cannot change under it.
       */
      const asking =
        open && state.asking?.askId === event.askId
          ? state.asking
          : open
            ? {
                askId: event.askId,
                questions: event.questions,
                ...(event.context === undefined ? {} : { context: event.context }),
                ...(event.producer === undefined ? {} : { producer: event.producer }),
              }
            : state.asking?.askId === event.askId
              ? undefined
              : state.asking;

      return {
        ...state,
        ...(asking === undefined ? { asking: undefined } : { asking }),
        entries: upsert(state.entries, {
          kind: "enquiry",
          id: event.askId,
          questions: event.questions,
          status: event.state,
          ...(event.state === "answered" ? { answers: event.answers } : {}),
          ...(event.context === undefined ? {} : { context: event.context }),
          ...(event.producer === undefined ? {} : { producer: event.producer }),
        }),
      };
    }

    case "permission": {
      const open = event.state === "asked";
      /*
       * Held by reference exactly as `asking` is, and for the same reason — a repeated `asked`
       * snapshot must not mint a fresh object, or the web client's chrome republishes on each one.
       *
       * The difference is the promotion. Several prompts can be open at once, so a decision on the
       * one in hand hands over to the next still-open call rather than clearing outright: `entries`
       * is scanned for a `tool` row still `asked`, which is the transcript's own record of what is
       * waiting. That scan runs a few times a turn, not per frame. A prompt arriving while another is
       * in hand changes nothing here — it is already in `entries`, and will be promoted in its turn.
       */
      const authorising = open
        ? (state.authorising ?? {
            callId: event.callId,
            tool: event.tool,
            ...(event.context === undefined ? {} : { context: event.context }),
            ...(event.allowAlways === undefined ? {} : { allowAlways: event.allowAlways }),
            ...(event.authorizationScope === undefined ? {} : { authorizationScope: event.authorizationScope }),
            ...(event.producer === undefined ? {} : { producer: event.producer }),
          })
        : state.authorising?.callId === event.callId
          ? nextAwaiting(state.entries, event.callId)
          : state.authorising;

      return {
        ...state,
        ...(authorising === undefined ? { authorising: undefined } : { authorising }),
        entries: patchTool(state.entries, event.callId, (tool) => ({
          ...tool,
          authorisation: authorisationOf(event),
          ...(event.context === undefined ? {} : { permissionContext: event.context }),
          ...(event.allowAlways === undefined ? {} : { allowAlways: event.allowAlways }),
          ...(event.authorizationScope === undefined ? {} : { authorizationScope: event.authorizationScope }),
        })),
      };
    }

    case "plan": {
      const todoList = event.entries.length === 0 ? undefined
        : state.todoList !== undefined && sameTodos(state.todoList, event.entries) ? state.todoList : event.entries;
      const callId = event.callId;
      const tool = callId === undefined ? undefined
        : state.entries.find((entry) => entry.kind === "tool" && entry.id === callId);
      const stale = tool?.kind === "tool" && !(tool.todos !== undefined && sameTodos(tool.todos, event.entries));
      const entries = stale && callId !== undefined
        ? patchTool(state.entries, callId, (row) => ({ ...row, todos: todoList ?? [] }))
        : state.entries;
      if (todoList === state.todoList && entries === state.entries) return state;
      return { ...state, todoList, entries };
    }

    case "turn_ended":
      return {
        ...state,
        entries: stampTurnEnd(state.entries, at),
        turnInFlight: false,
        asking: state.asking?.producer === undefined ? undefined : state.asking,
        authorising: state.authorising?.producer === undefined ? undefined : state.authorising,
      };

    case "queue_changed": {
      const queuedMessages = event.pending.map((text, index) => {
        const fromSessionId = event.fromSessionIds?.[index] ?? undefined;
        return {
          id: event.ids?.[index],
          text: fromSessionId === undefined ? text : text.slice(text.indexOf("\n") + 1),
          ...(event.attachments?.[index]?.length ? { attachments: event.attachments[index] } : {}),
          ...(fromSessionId === undefined ? {} : { fromSessionId }),
        };
      });
      return {
        ...state,
        queue: [...event.pending],
        queuedMessages: JSON.stringify(state.queuedMessages) === JSON.stringify(queuedMessages) ? state.queuedMessages ?? queuedMessages : queuedMessages,
      };
    }

    case 'workflow_spend': {
      const workflowSpend = { ...state.workflowSpend, [event.executionId]: event.spend };
      const spend = combinedSpend([...(state.parentSpend ? [state.parentSpend] : []), ...Object.values(workflowSpend)]);
      return { ...state, workflowSpend, spend, ...(state.contextUsage ? { contextUsage: { ...state.contextUsage, spend } } : {}) };
    }

    case "context_usage": {
      const spend = event.spend || state.workflowSpend ? combinedSpend([...(event.spend ? [event.spend] : []), ...Object.values(state.workflowSpend ?? {})]) : undefined;
      return {
        ...state,
        ...(event.spend ? { parentSpend: event.spend } : {}),
        ...(spend ? { spend } : {}),
        contextUsage: {
          used: event.used,
          window: event.window,
          ...(spend === undefined ? {} : { spend }),
        },
      };
    }

    case "model_changed":
      return { ...state, model: event.model };

    case "permission_mode_changed":
      return { ...state, permissionMode: event.mode };

    case "effort_changed":
      return { ...state, effort: event.effort };

    case "branch_changed":
      return { ...state, branch: event.branch };

    case "notice":
      return {
        ...state,
        entries: [...state.entries, { kind: "notice", id: `notice-${state.entries.length}`, level: event.level, text: event.text,
          ...(event.sessionId === undefined ? {} : { sessionId: event.sessionId }) }],
      };

    case "compacting":
      // Absent rather than `false`, so Chrome's identity comparison sees the same value it saw
      // before a compaction as after one, rather than a new object every time this arrives.
      return event.active ? { ...state, compacting: true } : omitCompacting(state);

    case "mcp_waiting":
      return event.servers.length ? { ...state, turnInFlight: true, waitingForMcp: event.servers }
        : { ...state, turnInFlight: false, ...doneWaitingForMcp(state) };

    case "compacted":
      return {
        ...omitCompacting(state),
        entries: [
          ...state.entries,
          {
            kind: "marker",
            id: `compacted-${state.entries.length}`,
            marker: "compacted",
            text: compactedLabel(event.trigger, event.before, event.after),
          },
        ],
      };

    case "session_dormant":
      return {
        ...state,
        lifecycle: "dormant",
        turnInFlight: false,
        ...doneWaitingForMcp(state),
        queue: [],
        queuedMessages: [],
        // Neither an Enquiry nor a Permission Prompt can survive its Backend Session: the promise a
        // human would have settled died with it. Same for the two below.
        asking: undefined,
        authorising: undefined,
        entries: [
          ...state.entries,
          { kind: "marker", id: `dormant-${state.entries.length}`, marker: "dormant", text: `Dormant: ${event.reason}` },
        ],
      };

    case "session_settled":
      return {
        ...state,
        lifecycle: "settled",
        turnInFlight: false,
        ...doneWaitingForMcp(state),
        queue: [],
        queuedMessages: [],
        asking: undefined,
        authorising: undefined,
        entries: [
          ...state.entries,
          { kind: "marker", id: `settled-${state.entries.length}`, marker: "settled", text: "Settled" },
        ],
      };

    case "rewound": {
      const from = state.entries.findIndex((entry) => entry.kind === "user" && entry.id === event.userMessageId);
      const text = event.restore === "files" ? "Files rewound" : event.restore === "both" ? "Rewound conversation and files" : "Rewound conversation";
      const conversation = from >= 0 && event.restore !== "files";
      const entries = conversation
        ? state.entries.map((entry, index) => index < from || entry.rewound ? entry : { ...entry, rewound: true as const })
        : state.entries;
      return {
        ...state,
        // The list as the Conversation Context now remembers it: what the last call it still holds left.
        ...(conversation ? { todoList: todoListBefore(entries, state.todoList) } : {}),
        entries: [...entries, { kind: "marker", id: `rewound-${state.entries.length}`, marker: "rewound", text }],
      };
    }

    case "forked":
      return {
        ...state,
        entries: [
          ...state.entries,
          { kind: "marker", id: `forked-${state.entries.length}`, marker: "forked", text: "Forked", fromSessionId: event.fromSessionId },
        ],
      };

    case "revived":
      return {
        ...state,
        ...(event.scope === undefined ? {} : { scope: event.scope }),
        lifecycle: "live",
        turnInFlight: false,
        entries: [
          ...state.entries,
          { kind: "marker", id: `revived-${event.fromSeq}`, marker: "revived", text: `Revived from seq ${event.fromSeq}` },
        ],
      };

    case "session_ended":
      return {
        ...state,
        lifecycle: "ended",
        turnInFlight: false,
        ...doneWaitingForMcp(state),
        endedReason: event.reason,
        asking: undefined,
        authorising: undefined,
      };
  }
}

/**
 * `compacting` dropped, without leaving an explicit `undefined` behind for the spread to carry.
 *
 * `compacted` clears it as well as `compacting: false` does: a backend that reports the boundary but
 * never says it stopped would otherwise leave the chrome saying so forever.
 */
function omitCompacting(state: ViewState): ViewState {
  if (!state.compacting) return state;
  const { compacting: _dropped, ...rest } = state;
  return rest;
}

function doneWaitingForMcp(state: ViewState): Pick<ViewState, "waitingForMcp"> {
  return state.waitingForMcp ? { waitingForMcp: undefined } : {};
}

/**
 * What a compaction marker says.
 *
 * The before-and-after is the whole point of showing it: "Compacted" alone tells a reader something
 * happened without telling them what it bought, and the number they are watching — occupancy — is
 * about to drop for a reason nothing else in the transcript explains. A backend that does not report
 * what it ended at gets the honest half rather than a fabricated arrow.
 *
 * Automatic is the case that needs naming, because it is the one nobody asked for.
 */
function compactedLabel(trigger: "auto" | "manual", before: number, after: number | undefined): string {
  const how = trigger === "auto" ? "Compacted automatically" : "Compacted";
  if (after === undefined) return `${how}, from ${compactTokens(before)} tokens`;
  return `${how}, ${compactTokens(before)} → ${compactTokens(after)} tokens`;
}

/**
 * One `permission` snapshot as the word that goes on the tool row.
 *
 * `always` is kept apart from `allow` rather than flattened to it, because they are not the same
 * thing to a reader scrolling back: one authorised a call, the other authorised every call of that
 * tool on this machine, and only the transcript ever says which click did that.
 */
function authorisationOf(event: Extract<AgentEvent, { type: "permission" }>): Authorisation {
  if (event.state === "asked") return "asked";
  // An abandoned prompt *is* a refusal, and the model was told so — see `abandonAll` in the adapter.
  // Recording it as anything softer would leave a row saying "waiting" over a session that has gone.
  if (event.state === "aborted") return "denied";
  return event.decision === "deny" ? "denied" : event.decision === "always" ? "always" : "allowed";
}

/**
 * The next call still waiting to be authorised, once the one in hand is decided.
 *
 * Read off `entries` rather than tracked, because the transcript is already the record of what is
 * open: a `tool` row still marked `asked` is a prompt nobody has answered. `except` is the call just
 * decided, whose own patch has not been applied yet at the point this runs.
 *
 * Returns the *first* such row, so prompts are decided oldest-first — which is the order they were
 * raised in and the order a human works through them.
 */
function nextAwaiting(entries: Entry[], except: string): OpenPermission | undefined {
  const next = entries.find(
    (entry) => entry.kind === "tool" && entry.id !== except && entry.authorisation === "asked",
  );
  return next?.kind === "tool" ? {
    callId: next.id,
    tool: next.name,
    ...(next.permissionContext === undefined ? {} : { context: next.permissionContext }),
    ...(next.allowAlways === undefined ? {} : { allowAlways: next.allowAlways }),
    ...(next.authorizationScope === undefined ? {} : { authorizationScope: next.authorizationScope }),
    ...(next.producer === undefined ? {} : { producer: next.producer }),
  } : undefined;
}

function sameTodos(left: TodoItem[], right: TodoItem[]): boolean {
  return left === right || (left.length === right.length && left.every((item, index) => {
    const other = right[index]!;
    return item.content === other.content && item.status === other.status && item.priority === other.priority;
  }));
}

/**
 * The Todo List as the last call a Rewind left in the Conversation Context reported it.
 *
 * `current` is returned when that is still the list, so an unchanged chrome is not republished.
 */
function todoListBefore(entries: Entry[], current: TodoItem[] | undefined): TodoItem[] | undefined {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]!;
    if (entry.kind !== "tool" || entry.rewound || entry.todos === undefined) continue;
    if (entry.todos.length === 0) return undefined;
    return current !== undefined && sameTodos(current, entry.todos) ? current : entry.todos;
  }
  return undefined;
}

/** Spread onto an Entry, so an unattributed event does not carry an explicit `producer: undefined`. */
function producerOf(event: { producer?: Producer }): { producer?: Producer } {
  return event.producer === undefined ? {} : { producer: event.producer };
}

/** Upsert by id — the snapshot semantics the event union is built on. */
function upsert(entries: Entry[], entry: Entry): Entry[] {
  const index = entries.findIndex((candidate) => candidate.kind === entry.kind && candidate.id === entry.id);
  if (index < 0) return [...entries, entry];
  const copy = [...entries];
  copy[index] = entry;
  return copy;
}

function patchTool(
  entries: Entry[],
  callId: string,
  patch: (tool: Extract<Entry, { kind: "tool" }>) => Entry,
): Entry[] {
  const index = entries.findIndex((candidate) => candidate.kind === "tool" && candidate.id === callId);
  if (index < 0) return entries;
  const existing = entries[index];
  if (!existing || existing.kind !== "tool") return entries;
  const copy = [...entries];
  copy[index] = patch(existing);
  return copy;
}

/**
 * The typed tool fields an event carries, and only those: an absent field leaves the Entry's earlier
 * value in place, and a present one replaces it whole — ACP's update rule.
 */
function toolFieldsOf(event: ToolCallFields): Omit<ToolCallFields, "kind"> & { callKind?: ToolCallKind } {
  return {
    ...(event.kind === undefined ? {} : { callKind: event.kind }),
    ...(event.title === undefined ? {} : { title: event.title }),
    ...(event.locations === undefined ? {} : { locations: event.locations }),
    ...(event.content === undefined ? {} : { content: event.content }),
  };
}
