import type { Branch, TourExcerpt } from "./git.ts";

/**
 * The Agent Event union — the product boundary. Everything a client renders arrives as one of
 * these, from every Backend Adapter, over the wire.
 *
 * Events are upsert-by-id snapshots, not deltas: `message` and `thinking` carry the whole
 * accumulated text so far, replacing any earlier event with the same id. pi emits snapshots
 * natively and Claude emits per-message objects plus deltas, so snapshots are the shape both can
 * produce losslessly. Deriving deltas from pi's snapshots would need prefix-diffing.
 */

/**
 * How hard a model is asked to think on a turn. The union of both SDKs' vocabularies — Claude
 * offers low through max, pi offers off through xhigh — with no invented equivalences between
 * them: a model declares only the levels it actually serves.
 */
export type EffortLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/**
 * What one Backend Adapter can reach, as `GET /api/models` reports it.
 *
 * In the protocol rather than beside the probe that fills it in, for the reason `Settings` is: the
 * Providers section renders this and cannot import a module that opens Backend Sessions. Beside
 * `ModelInfo` because it is a list of them and a name for why the list might be empty.
 */
export type BackendModels = {
  backend: string;
  autoCompaction?: Capabilities["autoCompaction"];
  models: ModelInfo[];
  /**
   * Why the list is empty, when it is empty for a reason rather than because there are no models.
   *
   * A string a person reads, not a code: the causes are a CLI that is not logged in, an optional
   * dependency this build does not carry, a binary that is not on PATH. Nothing a client could
   * usefully branch on, and everything it should say out loud so the reader knows to type an id
   * rather than wonder at an empty list.
   */
  problem?: string;
};

export type ModelInfo = {
  id: string;
  contextWindow?: number;
  provider?: string;
  label?: string;
  /**
   * Effort levels this model serves. Absent or empty means it has no effort control — Claude's
   * haiku reports none — and clients hide the control rather than offering a setting that does
   * nothing. Effort lives on the model rather than on Capabilities because that is where both
   * SDKs put it: Claude reports it per entry from `supportedModels()`, and pi's available thinking
   * levels follow whichever model is selected.
   */
  effortLevels?: EffortLevel[];
  /**
   * Set when this model can be shown an Attachment.
   *
   * On the model rather than on Capabilities for the reason `effortLevels` is: it is where both SDKs
   * put it. pi's model registry declares `input: ("text" | "image")[]` per entry, so a session that
   * can see an image on one model cannot on the next — a per-session flag would start lying the
   * moment someone switched. Claude's `supportedModels()` reports no such field because every model
   * it serves can, which its adapter states outright the way it already states `providers`.
   *
   * Absent means a client refuses a paste rather than offering one the turn would fail on.
   */
  acceptsImages?: true;
};

/**
 * One Skill: a named prompt a backend expands when a message begins with it.
 *
 * A fact about the Scope, not about the Agent Session, which is why it is fetched rather than
 * carried on `Capabilities` or written into a transcript. The list is read from disk — a `skills/`
 * directory, a `.claude/commands` file — and is stale the moment someone edits one, so a copy
 * embedded in an append-only record would be wrong forever and wrong for every session at once.
 *
 * `argumentHint` is the backend's own summary of what may follow the name. Optional because most
 * take nothing, and an empty string is not the same as no hint at all.
 */
export type Skill = {
  name: string;
  description: string;
  argumentHint?: string;
};

/**
 * The Skills one Scope offers through one Backend Adapter, as `GET /api/skills` reports it.
 *
 * An envelope with a reason rather than a bare `Skill[]`, which is the difference between this and
 * the `list_skills` Command beside it. That one reads a Backend Session that is *already there*, so
 * its only failures are "Dormant" and "this adapter has no notion of Skills" — and for both, an empty
 * list is the true answer. This has a failure class that one never had: it opens a Backend Session of
 * its own, which fails when a CLI is not logged in, is not on PATH, or does not come up in time.
 * Answering `[]` for those would be a confident lie told to somebody who may have just written a
 * Skill, so the shape follows `BackendModels`: a 200 carrying a `problem`, never a status code.
 *
 * The Scope travels back with the answer because the client asked about a path it is still typing.
 * A reply that did not name its own Scope could be applied to the next one by a slow round trip.
 */
export type ScopeSkills = {
  backend: string;
  scope: string;
  skills: Skill[];
  /** Why the list is empty, when it is empty for a reason. Prose for a reader, as `BackendModels`. */
  problem?: string;
};

/**
 * What a Backend Adapter can be asked to do, declared per Agent Session. Clients hide controls a
 * backend cannot serve rather than breaking on them. `providers` is what distinguishes the two
 * backends in practice: Claude reports one, pi reports several.
 */
export type Capabilities = {
  providers: string[];
  models: ModelInfo[];
  compaction: boolean;
  autoCompaction?: "startup" | "model-change";
  /** Set when a Fork of this Agent Session can start with its Conversation Context. */
  fork: boolean;
  /** Set when the Conversation Context can return to just before one of its user messages. */
  rewind?: boolean;
  /** Set when the Scope's files can also return to their state at one of its user messages. */
  rewindFiles?: boolean;
  /**
   * Set when this Backend Adapter reports Subagents. False is not "this backend has no subagents"
   * but "this backend does not tell us about them" — the distinction `effortLevels` draws for a
   * model with no Effort. A client hides the affordance rather than showing an empty tree.
   */
  subagents: boolean;
  /**
   * Set when this Backend Adapter can carry an Enquiry to a human and an answer back. False is not
   * "this backend's models never ask" but "this backend has no channel to ask through" — the same
   * distinction `subagents` draws. A client hides the affordance rather than rendering a question
   * nothing can answer.
   */
  enquiries: boolean;
  /**
   * Set when this Backend Adapter can hold a tool call open on a human's authorisation — a
   * Permission Prompt. False is not "this backend runs nothing dangerous" but "this backend cannot
   * be asked before it acts", which is the harder fact: a client hides the affordance, and a reader
   * should understand that such a session authorises nothing because it asks nothing.
   */
  permissions: boolean;
};

/**
 * What one model cost an Agent Session so far. A Subagent runs under its own entry, which is the
 * only place its tokens are reported at all.
 *
 * `id` is the model as a reader would name it (`claude-haiku-4-5`), not the versioned key the
 * backend arrived at it by. `cached` is the read-from-cache share of `tokens` — billed, but at a
 * fraction of the rate, and on a long session the majority of the count.
 */
export type ModelSpend = { id: string; tokens: number; cached: number; costUSD: number };

/**
 * Everything billed for an Agent Session so far.
 *
 * Cumulative, not per-turn: the backend reports a running total, so a client replaces this reading
 * rather than adding to it. `tokens` and `cached` are sums over `models`, carried rather than
 * derived so a client that shows only the total does not have to know how to add one up.
 */
export type Spend = { tokens: number; cached: number; costUSD: number; models: ModelSpend[] };

export type TurnEndReason = "complete" | "aborted" | "error";

/**
 * Who produced an event within a turn.
 *
 * Absent means the Agent Session's own model, which is the overwhelmingly common case and the reason
 * this is optional rather than a required `"self" | Subagent`: every event written before this
 * existed reduces identically, so no Presentation Transcript needs migrating — and ADR 0001 forbids
 * rewriting one anyway.
 *
 * `subagentId` is the callId of the tool call that spawned the Subagent (ADR 0015), so this and
 * the `tool` Entry a reader can already see address the same thing.
 */
export type Producer = { subagentId: string };

/** What a waiting Subagent is waiting on. A variant, so the type refuses a wait with no object. */
export type SubagentWait =
  /** The Provider is not answering — a rate limit, or a retry in flight. */
  | "provider"
  /** A Subagent of its own has not come back. */
  | "child"
  /** A human has not yet answered a Permission Prompt. */
  | "permission";

/**
 * A Subagent's whole state, as a snapshot (ADR 0015).
 *
 * The terminal states reuse TurnEndReason's three words verbatim: a Subagent ends the way a turn
 * does, and inventing a second vocabulary for the same three outcomes is how two front-ends drift.
 */
export type SubagentState =
  | { state: "running" }
  | { state: "waiting"; on: SubagentWait }
  | { state: TurnEndReason };

/**
 * A Background Call's whole state, as a snapshot (ADR 0021).
 *
 * Terminal states reuse TurnEndReason's three words for the reason SubagentState does, and there is
 * deliberately no `waiting`: the three `system` messages a Background Call settles through report a
 * status the adapter already collapses to these four words, and none of them says what a
 * backgrounded shell is blocked on. A variant nothing can populate is a variant a front-end renders
 * never.
 */
export type BackgroundCallState = { state: "running" } | { state: TurnEndReason };

/**
 * One choice offered for a Question.
 *
 * `label` is what the choice is and `description` is why someone would pick it; both are the model's
 * own words. `preview` is carried because the tool's schema has it and a transcript is durable, but
 * nothing renders it yet: across every run of `spikes/ask-user-question.ts` the model populated
 * `label` and `description` and nothing else, so its shape is still unobserved rather than known.
 */
export type QuestionOption = {
  label: string;
  description?: string;
  preview?: string;
};

/**
 * One of an Enquiry's questions, as the tool call posed it.
 *
 * `header` names the decision in a word or two and `question` is the sentence asked. Both are
 * carried because neither is derived from the other: a picker shows the sentence, and a progress row
 * with four sentences in it is unreadable.
 *
 * `multiSelect` is honoured rather than flattened. A model that asked for several answers and got one
 * back would act on a constraint the human never agreed to.
 */
export type Question = {
  header: string;
  question: string;
  multiSelect: boolean;
  options: QuestionOption[];
};

/**
 * What became of an Enquiry. A variant rather than a status beside a nullable `answers`, so the type
 * refuses an answered Enquiry with nothing in it and an open one carrying answers.
 *
 * `aborted` reuses TurnEndReason's word verbatim, as SubagentState does: an Enquiry ends the way a
 * turn does when the work stops and nobody can say what the human would have chosen. There is no
 * `error` — an Enquiry that fails is a turn that failed, and is reported as one.
 *
 * `answers` is index-aligned with `questions`, one entry per Question. The inner array is the labels
 * chosen — one for a single-select, several for a multiSelect — or the human's own words where they
 * typed instead of choosing. Free text is deliberately not marked as such: the Options are in this
 * same snapshot, so a reader that wants to know whether an answer was one of the offered ones can
 * see for itself, and a flag would be a second source of truth about it.
 */
export type EnquiryState =
  | { state: "asked" }
  | { state: "answered"; answers: string[][] }
  | { state: "aborted" };

/**
 * What a human decided about one tool call.
 *
 * `always` is `allow` plus a Standing Authorisation: the tool runs now, and is never prompted for
 * again on this machine. Carried as its own word rather than as an `allow` beside a flag, because a
 * transcript is durable and a reader scrolling back should be able to see which click widened what
 * the machine pre-approves.
 */
export type AgentPermissionMode = "ask" | "auto" | "always";

export type PermissionDecision = "allow" | "always" | "deny";

/**
 * What became of a Permission Prompt. A variant rather than a status beside a nullable decision, so
 * the type refuses a decided prompt with nothing decided and an open one carrying a decision.
 *
 * `aborted` reuses TurnEndReason's word verbatim, as `EnquiryState` and `SubagentState` do: the work
 * stopped and nobody can say what the human would have chosen. There is no `error` — a prompt that
 * fails is a turn that failed, and is reported as one.
 */
export type PermissionState =
  | { state: "asked" }
  | { state: "decided"; decision: PermissionDecision }
  | { state: "aborted" };

export type NoticeLevel = "info" | "warn" | "error";

/**
 * What sort of thing a tool call does — ACP v1's `ToolKind`, exactly as ACP defines it. A client
 * picks an icon and outcome wording from it; anything ACP has no word for (MCP tools, Subagents, the
 * Todo List) is `other`, and a client still recognises those by tool name.
 */
export type ToolCallKind =
  | "read"
  | "edit"
  | "delete"
  | "move"
  | "search"
  | "execute"
  | "think"
  | "fetch"
  | "switch_mode"
  | "other";

/** A file a tool call touches — ACP's `ToolCallLocation`. `line` is 1-based when known. */
export type ToolCallLocation = { path: string; line?: number };

/**
 * What a tool call produced, in ACP's shape. Only ACP's `content` and `diff` variants: `terminal`
 * waits for embedded terminals (NAT-108) and `session` for ACP agents (NAT-118), so neither is typed
 * here until something emits it. A `diff` with `oldText: null` is a new file.
 */
export type ToolCallContent =
  | {
      type: "content";
      content: { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
    }
  | { type: "diff"; path: string; oldText: string | null; newText: string };

/**
 * The typed half of an ACP `ToolCall`, carried on Flow's `tool_*` events beside the untyped
 * `input`/`update`/`result` — which are ACP's `rawInput`/`rawOutput`. Every field is optional:
 * transcripts are append-only and those written before these fields existed never carry them, so a
 * client must fall back to reading the name and input.
 *
 * On `tool_updated` and `tool_ended` a field that is present **replaces** the earlier value, as in
 * ACP — a `content` or `locations` array replaces the whole collection; an absent field leaves the
 * earlier value alone.
 */
export type ToolCallFields = {
  kind?: ToolCallKind;
  title?: string;
  locations?: ToolCallLocation[];
  content?: ToolCallContent[];
};

/**
 * One item of a Todo List: the agent's own words for a step of its work, and how far it has got.
 *
 * `priority` is ACP's field and Claude's tools have no such thing, so it is optional rather than
 * invented: a Claude snapshot leaves it unset.
 */
export type TodoItem = {
  content: string;
  status: "pending" | "in_progress" | "completed";
  priority?: "high" | "medium" | "low";
};

export type AgentEvent =
  /**
   * `worktree` is set when the Scope is one the Session Host cut, rather than a directory its owner
   * named. Reported here as well as on `SessionSummary` — the same two channels `capabilities`
   * uses, and for the same reason: a client reducing a transcript needs it without asking, and one
   * listing sessions needs it without subscribing. Both are `record.worktree`, so they cannot
   * disagree.
   */
  | {
      type: "session_started";
      backend: string;
      scope: string;
      capabilities: Capabilities;
      permissionMode?: AgentPermissionMode;
      worktree?: true;
    }
  | { type: "capabilities_changed"; capabilities: Capabilities }
  /**
   * `attachments` are ids, never bytes. A Presentation Transcript is read in full on every load and
   * replayed on every Revive (ADR 0001), so a line of it carrying megabytes of base64 would make the
   * record unreadable and unbounded — the bytes live beside it and are fetched when shown.
   */
  | { type: "user_message"; id: string; text: string; note?: string; attachments?: string[]; fromSessionId?: string }
  | { type: "turn_started"; turnId: string }
  /**
   * `producer` on these five is what attributes a Subagent's work to it (ADR 0015). Absent means
   * the Agent Session's own model. Deliberately not on `turn_started`/`turn_ended` — a Subagent is
   * not a turn and does not end one — nor on `notice`, which is Flow talking, not a model.
   */
  | { type: "message"; id: string; text: string; final: boolean; producer?: Producer }
  | { type: "thinking"; id: string; text: string; final: boolean; producer?: Producer }
  | { type: "diff_excerpts"; messageId: string; excerpts: Record<string, TourExcerpt> }
  /**
   * Images the agent showed the human with `show_image` (CONTEXT.md: Shown Image). Host-owned: the
   * Session Host copies the bytes beside the transcript, so `images` are ids the attachments route
   * serves, never paths. `callId` is the `show_image` call's own id, so the image card and the tool
   * row are one row. Never part of the Conversation Context.
   */
  | { type: "shown_image"; callId: string; images: string[]; caption?: string }
  /**
   * One Artifact Revision the agent showed the human with `show_artifact` (CONTEXT.md: Artifact).
   * Host-owned: the Session Host copied the HTML and its assets into
   * `artifacts/<artifactId>/r<revision>/`, and `files` names what it stored there — the HTML and the
   * stored asset names, never paths in the Scope. `callId` is the call's own id, so the Artifact card
   * and the tool row are one row. The comments are not here: they change, and live beside the
   * Artifact (ADR 0051). Never part of the Conversation Context.
   */
  | { type: "shown_artifact"; callId: string; artifactId: string; revision: number; title: string; files: { html: string; assets: string[] } }
  /**
   * `input` is ACP's `rawInput` and `result` its `rawOutput`; the optional `ToolCallFields` are the
   * typed rest of an ACP `ToolCall` (see `ToolCallFields` for replace-on-update and the fallback
   * old transcripts need).
   */
  | ({ type: "tool_started"; callId: string; name: string; input: unknown; producer?: Producer } & ToolCallFields)
  | ({ type: "tool_updated"; callId: string; update: unknown; producer?: Producer } & ToolCallFields)
  | ({ type: "tool_ended"; callId: string; result: unknown; isError: boolean; producer?: Producer } & ToolCallFields)
  /**
   * One Subagent, wholly (ADR 0015). `subagentId` is the callId of the spawning tool call, so
   * this and the `tool_started` beside it address the same thing.
   *
   * `name` is the subagent's declared identity where a backend reports one and the tool name where
   * it does not, so a client always has something to print. `description` is the brief it was given.
   * `model` and `effort` are what it resolved to, which later changes to the parent do not touch.
   *
   * Repeated on every transition, latest-wins — never a started/ended pair, so a client joining at
   * `since: N` holds a lifecycle it can complete.
   *
   * `producer` is the Subagent that spawned this one, absent for one the Agent Session spawned.
   */
  | ({ type: "subagent"; subagentId: string; name: string; description?: string; model?: string; effort?: EffortLevel; producer?: Producer } & SubagentState)
  /**
   * Instructions a Subagent received from the model that spawned it: its first brief and every
   * message sent to it later. The Backend Adapter reports these, because a model sends them inside
   * the Backend Session, where the Session Host never sees them. `producer` is the Subagent that
   * received them. Not a `user_message`: that is what the human sent, and the host owns it.
   */
  | { type: "subagent_instruction"; id: string; text: string; producer: Producer }
  /**
   * One Background Call, wholly — a tool call the Backend Session goes on running past the turn that
   * made it, reporting back into a later one (ADR 0021).
   *
   * `callId` is that tool call's own id, so this and the `tool_started` beside it address the same
   * thing: ADR 0015's single id space, which `subagent` and `permission` already follow. Not the
   * CLI's `task_id`, which is mapped to this rather than adopted.
   *
   * `tool` is the name, and **nothing else is carried**. Not the input: `tool_started` already put
   * it in this transcript under this id, and a Presentation Transcript is read in full on every load
   * (ADR 0001) — the same reason `permission` carries only a name. Which is also why a front-end
   * *keeps* the tool row here rather than suppressing it as it does a Subagent's: for a backgrounded
   * `Bash` that row is the only place the command lives.
   *
   * Repeated on every transition, latest-wins — never a launched/settled pair. A client joining at
   * `since: N` sees one snapshot and holds a lifecycle it can complete; with a pair it would either
   * miss the launch and never know the Call existed, or see the launch, never the end, and spin
   * forever with nothing addressable to stop it. It is also what lets the Session Host append a
   * terminal snapshot for a Call nothing was left to close.
   *
   * `producer` is carried on **every** snapshot including the terminal one — a Subagent can
   * background a `Bash` — because `producerKey` in the web client decides which surface the card
   * belongs to, and a snapshot that dropped it would move the card as it settled.
   */
  | ({ type: "background_call"; callId: string; tool: string; producer?: Producer } & BackgroundCallState)
  /**
   * One Enquiry, wholly — every Question of one question tool call and what came of them.
   *
   * `askId` is the callId of the tool call that asked, so this and the `tool` Entry beside it address
   * the same thing: the rule ADR 0015 sets for a Subagent, and available here for the same reason.
   * `spikes/ask-user-question.ts` confirmed the SDK supplies it, and that the assistant message
   * carrying the `tool_use` block lands *before* the permission callback — so the call is already in
   * the transcript by the time this is emitted.
   *
   * Repeated on every transition, latest-wins — never an asked/answered pair, so a client joining at
   * `since: N` holds a lifecycle it can complete, and one replaying a week-old transcript never
   * offers an answer box for a promise that died with its Backend Session.
   *
   * The answers are carried **here** rather than read back off the `tool_ended`, and that is not a
   * convenience. The SDK's tool result is prose — *"The user answered: "…"="zod", …"* — so the
   * structure is gone by the time it returns, and a front-end rendering an answered Enquiry from the
   * tool call alone would be parsing an English sentence to find out what its own user clicked.
   *
   * `producer` is here for the reason `SubagentWait`'s `"permission"` is (ADR 0015): a Subagent can
   * ask, and a second breaking change to a shipped protocol for a case we already expect is the worse
   * trade. Populated only where the SDK attributes the callback, which for a Subagent it has not yet
   * been observed to do.
   */
  | ({
      type: "enquiry";
      askId: string;
      questions: Question[];
      producer?: Producer;
      /** Origin shown above a relayed Enquiry without changing the model's Questions. */
      context?: string;
    } & EnquiryState)
  /**
   * One Permission Prompt, wholly — a tool call held open on a human's authorisation.
   *
   * `callId` is the tool call's own id, so this and the `tool_started` beside it address the same
   * thing: the rule ADR 0015 sets for a Subagent and ADR 0016 reuses for an Enquiry. That the call
   * lands in the transcript *before* the permission callback is what lets a front-end fold this onto
   * the row already showing it rather than adding a second one.
   *
   * Repeated on every transition, latest-wins — never an asked/decided pair, so a client joining at
   * `since: N` holds a lifecycle it can complete, and one replaying a week-old transcript never
   * offers buttons for a promise that died with its Backend Session.
   *
   * `tool` is the name and **nothing else is carried**. Not the input: `tool_started` already put it
   * in this same transcript under this same id, and a Presentation Transcript is read in full on
   * every load (ADR 0001) — an authorised `Write` would otherwise write its file into the record
   * twice, which is the mistake `attachments` are ids to avoid. The name is carried because a
   * composer is handed the chrome and nothing else, and cannot fetch a body it could have been
   * handed.
   *
   * `producer` identifies ordinary Pi Subagents; Claude supplies it only when the SDK does.
   * A background Subagent prompt may outlive the parent turn but remains answerable here.
   */
  | ({
      type: "permission";
      callId: string;
      tool: string;
      producer?: Producer;
      /** Origin shown in the shared Permission Prompt. */
      context?: string;
      /** False for a one-call authorization such as a direct Workflow tool. Defaults to true. */
      allowAlways?: boolean;
      /** Exact boundary of the decision, shown beside relayed Workflow Permission Prompts. */
      authorizationScope?: string;
    } & PermissionState)
  /**
   * The Agent Session's Todo List, wholly — the agent's own checklist for its work.
   *
   * A snapshot, latest-wins, never a delta: the rule `subagent`, `enquiry`, `permission` and
   * `background_call` follow, so a client joining at `since: N` holds the whole list from the last
   * one it sees. **An empty `entries` means the list was removed**; there is no separate event for it.
   *
   * `callId` is the todo tool call that produced this snapshot, so a front-end can show the snapshot
   * on the `tool` row it came from. Optional because not every backend's list arrives through a tool
   * call — ACP reports its plan with no call id at all.
   *
   * Only the Agent Session's own model feeds it, which is why there is no `producer`: a Subagent's
   * todo calls stay ordinary tool rows.
   *
   * Named `plan` on the wire because that is ACP's name for it. In the domain it is the Todo List,
   * since "plan" already means a Plan Limit and Claude's plan mode.
   */
  | { type: "plan"; entries: TodoItem[]; callId?: string }
  | { type: "turn_ended"; turnId: string; reason: TurnEndReason }
  | { type: "queue_changed"; pending: string[]; ids?: string[]; attachments?: string[][]; fromSessionIds?: (string | null)[] }
  /**
   * `used`/`window` are occupancy: how full the Conversation Context is, and so what the next turn
   * has room to do. `spend` is a different measure — everything billed for this Agent Session so
   * far, across every model, **including Subagents**, whose own conversations never enter the
   * Conversation Context and so are invisible to `used`.
   *
   * Optional because only a backend that reports per-model usage can supply it.
   */
  | { type: "context_usage"; used: number; window: number; spend?: Spend }
  /**
   * The Conversation Context was compacted — the backend replaced part of what the model can see
   * with a summary of it.
   *
   * Not host-owned: compaction is the backend's, and Flow only reports it (ADR 0001 —
   * `Conversation Context` is "compacted and owned by the backend"). Nothing here touches the
   * Presentation Transcript, which is why this is the only trace of it a reader ever gets. Until
   * this event existed the whole thing happened invisibly, and a session's `used` would simply fall
   * by two thirds between one turn and the next with nothing to explain it.
   *
   * `trigger` separates the compaction a backend ran on its own from one a human asked for, because
   * they answer different questions: automatic means the window filled up, manual means somebody
   * decided it should. `after` is optional because a backend that reports the boundary need not
   * report what it cost — pi says only that it finished.
   */
  | { type: "compacted"; trigger: "auto" | "manual"; before: number; after?: number }
  /**
   * A compaction is in flight, or has stopped being.
   *
   * Separate from `compacted` because they answer different questions and arrive at different times.
   * `compacted` is the record of one that landed, and it is a row a reader can scroll back to.
   * This is a state that lasts while the backend summarises — which is a model call, and long enough
   * that without it someone who asked for a compaction watches nothing happen and asks again.
   *
   * Not a row, then, and never rendered as one: it drives the chrome, the way `queue_changed` does.
   * `active: false` arrives whatever the outcome, including one that failed or compacted nothing,
   * because the alternative is a spinner nobody can stop.
   *
   * Each backend reports what it can see. pi announces its own compactions before they start, so it
   * says so for automatic ones too; the Claude SDK reports only the boundary after the fact, so
   * there it means "a human asked for this and it has not come back yet".
   */
  | { type: "compacting"; active: boolean }
  /** A turn waits for these MCP servers to connect. Empty when it stops waiting without starting. */
  | { type: "mcp_waiting"; servers: string[] }
  | { type: "model_changed"; model: ModelInfo }
  | { type: "effort_changed"; effort: EffortLevel }
  | { type: "permission_mode_changed"; mode: AgentPermissionMode }
  | { type: "branch_changed"; branch: Branch }
  | { type: 'workflow_spend'; executionId: string; spend: Spend }
  | { type: "notice"; level: NoticeLevel; text: string; sessionId?: string }
  | { type: "session_dormant"; reason: string }
  | { type: "session_settled" }
  /** `scope` is where the Agent Session is now bound; it changes only after a relocation (ADR 0036). */
  | { type: "revived"; fromSeq: number; scope?: string }
  /** The Conversation Context, files, or both, went back to just before `userMessageId`. */
  | { type: "rewound"; userMessageId: string; restore: RewindRestore }
  /** This Agent Session is a Fork. The events before this one are copied from the source. */
  | { type: "forked"; fromSessionId: string; userMessageId: string }
  | { type: "session_ended"; reason: string };

export type RewindRestore = "conversation" | "files" | "both";

export type AgentEventType = AgentEvent["type"];

/**
 * Events the Session Host owns and a Backend Adapter must never emit. The queue lives above the
 * backend (ADR 0002), the host records what the human sent, revival is a host concern, and the
 * branch is moved by the host on the Scope — no SDK is told, and none could report it truthfully.
 *
 * A value rather than only a type, because the conformance suite needs the same list at runtime.
 * It used to hand-copy it and had already fallen a member behind (`session_dormant`), which is a
 * gap that widens silently every time this union grows: the type would refuse an adapter emitting
 * one of these, and the suite would not notice an adapter that did.
 */
export const HOST_OWNED_EVENT_TYPES = [
  "user_message",
  "queue_changed",
  "revived",
  "session_dormant",
  "session_settled",
  "session_ended",
  "branch_changed",
  "workflow_spend",
  "rewound",
  "forked",
  "diff_excerpts",
  "shown_image",
  "shown_artifact",
  "mcp_waiting",
] as const;

export type HostOwnedEventType = (typeof HOST_OWNED_EVENT_TYPES)[number];

export type BackendEvent = Exclude<AgentEvent, { type: HostOwnedEventType }>;

/** An Agent Event as stored in a Presentation Transcript: ordered, addressable, replayable. */
export type LoggedEvent = {
  seq: number;
  sessionId: string;
  at: string;
  event: AgentEvent;
};
