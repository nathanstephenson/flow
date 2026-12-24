// The contract between the app's state layer and its components. It exists as its own file so the
// two can be built against one another without either guessing.
//
// The shape is driven by one fact about the reducer: a streamed `message` or `thinking` event carries
// the whole accumulated text each time, so on every frame `reduce` returns a fresh ViewState and a
// fresh `entries` array, while the Entry objects that did not change keep their identity. A single
// getSnapshot() returning ViewState would therefore re-render every subscriber twenty times a second.
// Splitting it into three surfaces — chrome, the key list, and one entry at a time — means a
// streaming snapshot re-renders exactly one row.
import type { Entry, ViewState } from "../../../src/client/reduce.ts";
import type { LinkState } from "../../../src/client/connection.ts";
import type { AgentPermissionMode, Capabilities, EffortLevel, ModelInfo } from "../../../src/protocol/events.ts";
import type { SessionStatus } from "../../../src/protocol/commands.ts";
import type { Branch } from "../../../src/protocol/git.ts";

/**
 * Everything the pane header and composer need, and nothing that changes as text streams in.
 *
 * Shallow-compared before it is published, so a four-thousand-token assistant snapshot arriving
 * twenty times a second produces zero header renders.
 */
export type Chrome = {
  status: SessionStatus;
  backend: string | undefined;
  scope: string | undefined;
  capabilities: Capabilities | undefined;
  model: ModelInfo | undefined;
  effort: EffortLevel | undefined;
  permissionMode?: AgentPermissionMode | undefined;
  /** Absent when the Scope is not a repository, which is how the header hides the control. */
  branch: Branch | undefined;
  /** Set when the Scope is a worktree the host made, so the header can still name the Project. */
  worktree: true | undefined;
  contextUsage: ViewState["contextUsage"];
  endedReason: string | undefined;
  /**
   * No `lastSeq` here, deliberately. `reduce` stamps it from the event's own seq on every single
   * event, so including it would make Chrome differ on every streamed frame and the shallow compare
   * could never suppress a publish — which is the entire reason this snapshot is separate from the
   * transcript. Resume bookkeeping belongs to the store and to connection.ts, and no part of the
   * chrome displays a sequence number.
   */

  /** Depth only. The Steering Queue itself belongs to the Session Host (ADR 0002). */
  queueDepth: number;
  queuedMessages?: { id: string | undefined; text: string; attachments?: string[]; fromSessionId?: string }[] | undefined;
  /**
   * Subagents running or waiting right now.
   *
   * A count, not the Subagents themselves. Chrome is compared by shallow identity, so a derived
   * array would be a fresh object every tick and could never be suppressed — the same trap the
   * `lastSeq` note above describes. Anything wanting the Subagents reads the transcript surface.
   */
  activeSubagents: number;
  /**
   * Background Calls running right now (ADR 0021).
   *
   * A count for the reason above, and a second one rather than added into `activeSubagents` because
   * only that one has a pane behind it: a backgrounded `Bash` counted there would offer a reader a
   * card that does not exist.
   */
  activeBackgroundCalls: number;
  /**
   * The Enquiry blocking this turn, whole, or undefined.
   *
   * An object on a shallow-compared snapshot, which the note above appears to forbid — but what that
   * note refuses is a *derived* value, an array rebuilt on every tick that can never compare equal to
   * the one before it. This is the opposite: `reduce` mints it once, when the Enquiry is first asked,
   * and carries the same reference through every streamed frame until something terminal drops it.
   * Its identity changes exactly twice per Enquiry, which is the contract `model` and `capabilities`
   * already hold here.
   *
   * Whole rather than an id, because the Composer is handed `chrome` and nothing else — it has no
   * `getEntry`, and giving it one so it could fetch a body it could have been handed is a second data
   * channel for a single object.
   */
  asking: ViewState["asking"];
  /**
   * The Permission Prompt blocking this turn, whole, or undefined.
   *
   * Held to the same contract as `asking` and safe for the same reason: `reduce` mints it once and
   * carries the reference until something terminal drops it. It is deliberately *not* a list even
   * though several prompts can be open at once — an array rebuilt on each arrival is precisely what
   * the `activeSubagents` note above refuses. The reducer promotes the next one instead.
   *
   * All it carries is the id and the tool name. What the call would actually do reads off the
   * transcript surface, from the `tool` Entry sharing that id — the one place a component may go
   * looking, because the row is already on screen above the composer.
   */
  authorising: ViewState["authorising"];
  /**
   * The Agent Session's Todo List, or undefined when there is none.
   *
   * An array on a shallow-compared snapshot, safe for the reason `asking` is: `reduce` keeps the same
   * reference while a snapshot repeats what it already holds, so it changes only when the list does.
   */
  todoList: ViewState["todoList"];
  /** Set while the backend is summarising the Conversation Context. A boolean, so it compares. */
  compacting: boolean;
  /** The MCP servers a turn waits for before it starts. */
  waitingForMcp: ViewState["waitingForMcp"];
  /**
   * Whether anybody has said anything yet — what the overflow menu hides Rename on, since a Summary
   * Model has nothing to name in an empty Agent Session. A boolean, so it compares.
   */
  spoken: boolean;
  /** Transport state, so the UI can say the Session Host has gone rather than appear idle. */
  link: LinkState;
};

/**
 * A live view of one Agent Session's Presentation Transcript.
 *
 * Owned by the registry, not by a component: a store created in a component is disposed by
 * StrictMode's double mount and by every switch to another Agent Session, and each disposal replays
 * the whole transcript. `subscribe` must be idempotent and must never start the transport — `acquire` does.
 */
export type TranscriptHistory = {
  /** Number of reduced entries before the loaded suffix (not filtered parent-only rows). */
  earlier: number;
  loading: boolean;
  loadingOlder: boolean;
  error: string | undefined;
};

/** What the current query found. The Session Host searches the whole record; only the matches are loaded. */
export type TranscriptMatches = {
  keys: readonly string[];
  /** Ordinal of the first row `keys` covers. */
  start: number;
  /** Matches before `start`. */
  earlier: number;
  /** Until the whole record has been searched. */
  searching: boolean;
  loadingEarlier: boolean;
  error: string | undefined;
};

export type AgentSessionView = {
  readonly sessionId: string;

  subscribeChrome(listener: () => void): () => void;
  getChrome(): Chrome;

  /**
   * Identity-stable while entries only grow, so a transcript that is merely streaming does not
   * re-render. A new array is published only when an entry is added.
   */
  /**
   * Measure before reactive subscribers commit. Prefix extensions additionally call before
   * mutation, with the impending oldest ordinal, since unrelated React work can read ahead.
   */
  subscribeBeforeTranscript(listener: (earlier?: number) => void): () => void;
  subscribeTranscript(listener: () => void): () => void;
  getKeys(): readonly string[];
  /** Loaded rows plus related activity cards outside the tail, for the Agents surface. */
  getActivityKeys(): readonly string[];
  getHistory(): TranscriptHistory;
  /** Load one backward page. Concurrent readers share the same request. */
  loadOlder(): Promise<void>;

  /** Lowercased; empty for none. A new query cancels the requests of the one before it. */
  setQuery(query: string): void;
  /** Identity-stable while the matches do not change. */
  getMatches(): TranscriptMatches;
  loadEarlierMatches(): void;
  retrySearch(): void;

  /** Keyed by `entryKey(entry)` — kind and id, because an id is only unique within a kind. */
  getEntry(key: string): Entry | undefined;

  /** Sequence boundary delivered by the transport, not proof that its outcome was rendered. */
  getLastSeq(): number;
  /**
   * Call after paint with the keys actually rendered (after search/producer filtering) and
   * summary.attention.observedSeq, not the latest transport seq. Requires an exact outcome proof
   * on a rendered row and delivery through that boundary. Unloaded unrelated history is irrelevant;
   * older pages remain explicit. Only auto-acknowledge Unread: Needs input has no proof of its own,
   * but the host can report the latest outcome boundary while an older input remains unresolved.
   */
  canObserveThrough(requiredOutcomeSeq: number, renderedKeys: readonly string[]): boolean;
};

/**
 * Hands out views and keeps them alive across remounts.
 *
 * Release is grace-perioded rather than immediate for the same reason ownership sits here: React
 * unmounts and remounts freely, and a transport torn down on unmount means a full replay on the way
 * back in.
 */
export type AgentSessionViewRegistry = {
  acquire(sessionId: string): AgentSessionView;
  release(sessionId: string): void;
};
