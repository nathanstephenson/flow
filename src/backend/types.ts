import type { AutoCompaction } from "../protocol/settings.ts";
import type { PlanLimitWindows } from "../protocol/plan-limits.ts";
import type { AttachmentMediaType } from "../protocol/attachments.ts";
import type { ImportableConversation } from "../protocol/imports.ts";
import type {
  AgentEvent,
  BackendEvent,
  Capabilities,
  EffortLevel,
  PermissionDecision,
  AgentPermissionMode,
  Skill,
  Spend,
} from "../protocol/events.ts";

/**
 * One Attachment's bytes on their way to a model.
 *
 * base64 rather than a path, because neither SDK has a local-path image source — Claude's takes
 * base64, a URL or a Files API id, and pi's takes base64 — so a path would only mean every adapter
 * reading the same file the same way. The Session Host reads it once instead.
 */
export type PromptAttachment = {
  mediaType: AttachmentMediaType;
  /** base64, without a data-URL prefix. */
  data: string;
};

export type ReadOnlyScope = "mounted" | "tools";

export type BackendCreateOptions = {
  /** Captured policy for scheduled ownership; trusted host use only. */
  isolationMode?: import("../protocol/settings.ts").FilesystemIsolationMode;
  /** Host-owned startup cancellation; never serialized into a worker or exposed to the model. */
  signal?: AbortSignal;
  /** Host-only: asks the holder to dispose this session so a Shared Sandbox can be re-created. Never serialized into a worker. */
  evict?: () => void;
  /** Restricted host-mediated authoring. Overrides all other tool configuration, including tools:none. */
  workflowBuilder?: import("./workflow-builder.ts").WorkflowBuilder;
  workflow?: import("./workflow-tools.ts").WorkflowParent;
  /** Host-mediated communication between independent Agent Sessions; parent tools only. */
  sessionTools?: import("./session-tools.ts").SessionTools;
  piAuth?: import("./pi/model-auth.ts").PiModelAuth;
  refreshModels?: boolean;
  mcp?: import("./mcp.ts").McpSession;
  scope: string;
  autoCompaction?: AutoCompaction;
  /** Optional model for compaction summaries, independent of the main model. */
  compactionModelId?: string;
  modelId?: string;
  effort?: EffortLevel;
  permissionMode?: AgentPermissionMode;
  /** Resume token from a previous Backend Session, when reviving a Dormant Agent Session. */
  resume?: string;
  /** With `resume`: the Conversation Context ends just before this user message id. */
  resumeBefore?: string;
  /** A directory this adapter may keep its own session state in, beside our transcript. */
  stateDir?: string;
  /**
   * What this Agent Session had already spent before this Backend Session opened.
   *
   * Spend is cumulative for the Agent Session, and a backend can only count its own run: a Revive
   * starts a fresh one, whose counters begin at zero. Without this the meter drops back to what the
   * newest Backend Session has spent, which reads as the bill resetting itself.
   */
  priorSpend?: Spend;
  /**
   * The Standing Authorisations in force when this Backend Session opened — tools to run without
   * raising a Permission Prompt, on top of whatever the adapter pre-approves.
   *
   * A snapshot, deliberately. The Settings have one owner and are read *through* it (ADR 0009), which
   * rejected the observer shape a live-updating list would need; so a grant made in another Agent
   * Session is not pushed here. The cost is one extra prompt in a session that was already running,
   * which then honours it for the rest of its life — and every session started afterwards reads the
   * grant from the Settings.
   */
  standingAuthorisations?: readonly string[];
  /**
   * Run no tools at all — a one-shot text call rather than an agent.
   *
   * The only caller is the Summary Model (ADR 0020), whose Backend Session holds no Presentation
   * Transcript and whose words nobody sees. Two things go wrong without it. A pre-approved tool
   * would let a session nobody is watching read the Scope's files to answer a question about three
   * words of text; and an unapproved one would raise a Permission Prompt into an event sink with no
   * human behind it, holding the turn open until the caller's timeout.
   *
   * So an adapter honouring this must **deny** a tool call, not park it. Denying is the half that
   * lets the turn end.
   *
   * Not a list. "Which tools" is a question a Standing Authorisation already answers for the
   * sessions people work in, and a second, subtler mechanism for saying it would be one more place
   * for the two to disagree.
   */
  tools?: "none";
  readOnly?: ReadOnlyScope;
  emit: (event: BackendEvent) => void;
  /** Fatal execution loss, not an ordinary model error. The host interrupts and makes it Dormant. */
  onFailure?: (error: Error) => void;
};

/**
 * One live Backend Session. `prompt` always means "now" — the Steering Queue lives in the Session
 * Host (ADR 0002), so an adapter never queues on the host's behalf.
 */
export type WorkflowSubagentOptions = {
  id: string;
  name: string;
  instructions: string;
  skill?: { name: string; invocation: string };
  input: import("../protocol/workflows.ts").Json;
  modelId: string;
  effort: EffortLevel;
  permissionMode: "ask" | "auto-accept";
  emit: (activity: { subagentId: string; event: BackendEvent | { type: "spend"; spend: Spend } }) => void;
};

export interface WorkflowSubagentHandle {
  readonly done: Promise<string>;
  answerEnquiry(askId: string, answers: string[][]): Promise<boolean>;
  answerPermission(callId: string, decision: PermissionDecision): Promise<boolean>;
  cancel(): Promise<void>;
}

export interface BackendSession {
  /** Sandbox mode: the Agent Session's VM, shared with its Workflow code (ADR 0032). */
  readonly sandbox?: import("../isolation/sandbox.ts").Sandbox | undefined;
  refreshMcp?(): Promise<void>;
  startWorkflowSubagent?(options: WorkflowSubagentOptions): WorkflowSubagentHandle;
  readonly capabilities: Capabilities;
  /** The running total reported on `context_usage`, current before `turn_ended`. */
  readonly spend?: Spend | undefined;
  /** Whether the backend has scheduled itself a later turn, which would be lost with this Backend Session. */
  readonly wakeupPending?: boolean;
  /** Opaque token allowing a later Revive to continue this Conversation Context. */
  resumeToken(): string | undefined;
  /**
   * The promise may span the entire turn, depending on the SDK. The Session Host acknowledges
   * accepted human messages without awaiting it; turn events own occupancy and completion.
   * One-shot callers such as the Summary Model may still await this promise directly.
   *
   * `attachments` reach only the model a turn actually runs on. An adapter is handed them without
   * being asked whether it can use them: whether the selected model accepts an image is already
   * declared on `ModelInfo.acceptsImages`, and the host refuses a send that contradicts it, so an
   * adapter that receives them has already been told they are servable.
   */
  /** `messageId` is the host's `user_message` id, kept so the message can be a Rewind target. */
  prompt(text: string, attachments?: PromptAttachment[], messageId?: string): Promise<void>;
  abort(): Promise<void>;
  setModel(modelId: string): Promise<void>;
  /**
   * Asking for a level the current model does not serve is not an error: the adapter clamps to the
   * nearest one it can serve and reports what it settled on with `effort_changed`.
   */
  setEffort(effort: EffortLevel): Promise<void>;
  setPermissionMode?(mode: AgentPermissionMode): Promise<void>;
  /**
   * Compact the Conversation Context now.
   *
   * Optional, and paired with `capabilities.compaction`: an adapter that cannot serve one omits the
   * method and declares `false`, and clients hide the control rather than offering something that
   * breaks. Present-but-declared-false is not a state worth having, so the host checks the flag and
   * never the method.
   *
   * Reports through events like everything else — a `compacted` when it lands, a `notice` when it
   * does not. The promise resolving means the request was made, not that the summary exists.
   *
   * **Opens a turn and closes it**, exactly as `prompt` does: `turn_started` before this returns,
   * `turn_ended` whatever the outcome. A compaction is a model call that runs for minutes, and the
   * Steering Queue orders the messages behind it on that pair alone. An adapter that opens one and
   * never closes it pins the Agent Session in `running` and refuses everything sent afterwards.
   */
  compact?(instructions?: string): Promise<void>;
  /** Return the Scope's files to their state at a user message. Throws and changes nothing if it cannot. */
  rewindFiles?(messageId: string): Promise<void>;
  /**
   * The Skills this Agent Session's Scope offers.
   *
   * Asked each time rather than cached, because the answer is a directory listing and a human who
   * has just written a Skill expects to find it without restarting anything. An adapter that has no
   * notion of them omits this, and the composer offers none.
   *
   * Only Skills — never the backend's own built-in commands. A CLI's `/model`, `/clear` or `/config`
   * would be a second way to change state the Session Host already owns, able to disagree with it.
   */
  skills?(): Promise<Skill[]>;
  planLimits?(): Promise<PlanLimitWindows[]>;
  /**
   * Answer an Enquiry this Backend Session is holding open.
   *
   * Optional, and paired with `capabilities.enquiries` exactly as `compact` is paired with
   * `capabilities.compaction`: an adapter with no channel to ask through omits the method and
   * declares `false`, and the host gates on the flag and never on the method.
   *
   * Answers `false` when there is no such open Enquiry — one already answered, one abandoned when a
   * turn was aborted, or an `askId` a client read out of a week-old transcript. Not an error: a stale
   * answer is an ordinary race, and the host turns it into a refusal a human can read.
   *
   * Reports through events like everything else. The terminal `enquiry` snapshot is what a reader
   * sees, and the promise resolving means the answer reached the backend, not that the model has
   * acted on it.
   */
  answerEnquiry?(askId: string, answers: string[][]): Promise<boolean>;
  /**
   * Decide a Permission Prompt this Backend Session is holding open.
   *
   * Optional, and paired with `capabilities.permissions` the way the two methods above are paired
   * with their flags: an adapter that cannot be asked before it acts omits the method and declares
   * `false`. The host gates on the flag and never on the method.
   *
   * Answers `false` when there is no such open prompt — one already decided, one abandoned with a
   * torn turn, or a `callId` a client read out of an old transcript. An ordinary race, and the host
   * turns it into a refusal a human can read. It is also the signal that **nothing must be
   * persisted**: a stale `always` must not leave a Standing Authorisation behind.
   *
   * `always` is honoured *within this Backend Session* by the adapter, which stops asking about the
   * tool. Granting it beyond this session is not the adapter's business — the Settings have one owner
   * (ADR 0009), and it is not a Backend Adapter.
   */
  answerPermission?(callId: string, decision: PermissionDecision): Promise<boolean>;
  dispose(): Promise<void>;
}

/** One recorded conversation, translated into the Agent Events a Presentation Transcript replays (ADR 0047). */
export type ImportedConversation = {
  title: string;
  /** Whether the source named the conversation itself, rather than the title being its first prompt. */
  named: boolean;
  startedAt: string;
  updatedAt: string;
  events: Array<{ at: string; event: AgentEvent }>;
};

/** Store one prompt image and answer its Attachment id, or `undefined` for a media type Flow cannot hold. */
export type StoreImage = (mediaType: string, base64: string) => string | undefined;

export interface AgentBackend {
  readonly name: string;
  /** Mounts needed for later attachment to a non-evictable Shared Sandbox. */
  scheduledSandboxMounts?(scope: string): { writable: string[]; readable: string[] };
  /** Mounts a new Shared Sandbox needs, so that this backend can start in it later. */
  sharedSandboxMounts?(scope: string): { writable: string[]; readable: string[] };
  create(options: BackendCreateOptions): Promise<BackendSession>;
  shutdown?(): Promise<void>;
  /** Move this backend's records in `stateDir` from Scope `from` to Scope `to`, with no Backend Session running. */
  relocate?(stateDir: string, from: string, to: string): void;
  /** Copy a Conversation Context for a Fork. Returns the resume token for `to`. */
  fork?(from: { stateDir: string; scope: string; resume: string }, to: { stateDir: string; scope: string }): string;
  /** The conversations this backend's own tool recorded in `scope`, newest first, for Import (ADR 0047). */
  listImports?(scope: string): Promise<ImportableConversation[]>;
  /** One recorded conversation, translated. Throws when there is no such conversation. */
  readImport?(scope: string, conversationId: string, storeImage: StoreImage): ImportedConversation;
  /** Copy one recorded conversation's Conversation Context into `stateDir`. Returns the resume token. */
  copyImport?(stateDir: string, scope: string, conversationId: string): string;
}
