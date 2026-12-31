import { workflowParentServer } from "./workflow-parent.ts";
import { sessionToolsServer, claudeSessionReadTools, SESSION_TOOL_PREFIX } from "./session-tools.ts";
import { workflowBuilderServer, claudeWorkflowBuilderToolNames } from "./workflow-builder.ts";
import { randomUUID } from "node:crypto";
import { claudeAutoCompactionEnv } from "./auto-compaction.ts";
import { spawn, spawnSync } from "node:child_process";

import {
  query,
  type EffortLevel as SdkEffortLevel,
  type HookInput,
  type ModelInfo as SdkModelInfo,
  type Options,
  type Query,
  type SDKControlGetContextUsageResponse,
  type SDKMessage,
  type SDKUserMessage,
  type SpawnOptions,
  type SpawnedProcess,
} from "@anthropic-ai/claude-agent-sdk";

import type { AgentBackend, BackendCreateOptions, BackendSession, PromptAttachment, WorkflowSubagentOptions, WorkflowSubagentHandle, ReadOnlyScope } from "../types.ts";
import type { AutoCompaction } from "../../protocol/settings.ts";
import type { PlanLimitWindows } from "../../protocol/plan-limits.ts";
import { anthropicPlanLimits } from "../plan-limits.ts";
import { ClaudeWorkflowSubagent, spawnWorkflowProcess } from "./workflow-subagent.ts";
import type {
  BackendEvent,
  AgentPermissionMode,
  Capabilities,
  EffortLevel,
  ModelInfo,
  ModelSpend,
  PermissionDecision,
  Producer,
  Skill,
  Spend,
  TurnEndReason,
} from "../../protocol/events.ts";
import { clampEffort, EFFORT_ORDER } from "../effort.ts";
import { AsyncQueue } from "./async-queue.ts";
import { ASK_TOOL, PendingEnquiries, questionsOf } from "./enquiries.ts";
import { claudeMcpServers, refreshClaudeMcp } from "./mcp.ts";
import { PendingPermissions } from "./permissions.ts";
import { StreamedMessages } from "./streamed-message.ts";
import { Subagents, type SubagentBrief } from "./subagents.ts";
import { BackgroundCalls } from "./background-calls.ts";
import { TODO_TOOLS, TodoList } from "./todo-list.ts";
import { claudeToolFields } from "../tool-call.ts";
import { prepareClaudeState, projectKey } from "../worker/claude-state.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { AutoPermissionUnavailable } from "../permission-errors.ts";
import { DIFF_EXCERPT_INSTRUCTIONS } from "../diff-excerpt-instructions.ts";
export { AutoPermissionUnavailable } from "../permission-errors.ts";

type StreamEvent = Extract<SDKMessage, { type: "stream_event" }>["event"];

/**
 * Backend Adapter for the Claude Agent SDK.
 *
 * The lifecycle mismatch is the whole job here: `query()` models a run, we need a session. A
 * never-closing AsyncQueue keeps one run open for the Agent Session's life, and prompts are pushed
 * into it. Streaming input mode is required for `interrupt()` and `setModel()` anyway.
 *
 * Most tools are pre-approved, but `permissionMode: "bypassPermissions"` is still not what does it:
 * it auto-approves *before* `canUseTool` is consulted, which would take away the only place a tool
 * can be held open on a human. So the mode is `"default"`, `allowedTools` carries the pre-approved
 * set, and `canUseTool` catches the fall-through — where it raises a Permission Prompt (ADR 0018) or,
 * for `AskUserQuestion`, an Enquiry (ADR 0016). Either way it always settles, because a callback the
 * CLI is blocked on is a turn that cannot end.
 */

export type ClaudeBackendOptions = {
  query?: typeof query;
  allowedTools?: string[];
  disallowedTools?: string[];
  systemPrompt?: string;
  /** Where the Claude Code CLI lives. Needed in a bundled build; see resolveClaudeExecutable. */
  pathToClaudeCodeExecutable?: string;
};

/**
 * Locate the Claude Code CLI.
 *
 * The Agent SDK spawns the CLI as a child process, and a child needs a real file on disk. Normally
 * the SDK finds it inside its own package, but a single-executable build has no node_modules to
 * look in — so there, Claude Code is a documented prerequisite and we resolve it from PATH.
 */
export function resolveClaudeExecutable(): string | undefined {
  const override = process.env["FLOW_CLAUDE_PATH"];
  if (override) return override;
  if (!isSingleExecutable()) return undefined;

  const found = spawnSync(process.platform === "win32" ? "where" : "which", ["claude"], {
    encoding: "utf8",
  });
  const path = found.stdout?.split("\n")[0]?.trim();
  if (!path) {
    throw new Error(
      "Claude Code was not found on PATH. A Flow binary needs it installed separately: " +
        "npm i -g @anthropic-ai/claude-code (or set FLOW_CLAUDE_PATH).",
    );
  }
  return path;
}

/**
 * Work out what to actually execute when the SDK asks for the CLI.
 *
 * A JS install is run as `<node> <cli-path> ...`, using process.execPath as the interpreter. Inside
 * a single executable, process.execPath is *this binary*, so that spawn re-invokes Flow with
 * the CLI's arguments, argument parsing rejects them, and the exit status surfaces as "Claude Code
 * process exited with code 1". Executing the CLI path directly sidesteps the interpreter entirely.
 *
 * A native install has no interpreter to get wrong: the SDK spawns the binary as the command and
 * args[0] is a real flag. Hoisting args[0] there would execute `--output-format` as a program, and
 * the SDK reports the resulting failure as a libc mismatch, which sends you a long way off course.
 */
export function seaSpawnTarget(options: { command: string; args: string[] }): {
  command: string;
  args: string[];
} {
  if (options.command !== process.execPath) return options;
  const [cliPath, ...rest] = options.args;
  if (!cliPath) return options;
  return { command: cliPath, args: rest };
}

function spawnClaudeDirectly(options: SpawnOptions): SpawnedProcess {
  const target = seaSpawnTarget(options);
  return spawn(target.command, target.args, {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    env: options.env,
    signal: options.signal,
    stdio: ["pipe", "pipe", "pipe"],
  }) as unknown as SpawnedProcess;
}

function isSingleExecutable(): boolean {
  // getBuiltinModule works the same in ESM and in the CommonJS bundle a SEA build produces.
  const sea = process.getBuiltinModule?.("node:sea") as { isSea?(): boolean } | undefined;
  return sea?.isSea?.() ?? false;
}

/**
 * The tool whose call spawns a Subagent, and whose result returns it.
 *
 * `Agent`, not `Task`: the CLI emits `tool_use` with name `Agent`, and the subagent's own tool calls
 * carry that call's id as their `parent_tool_use_id`.
 */
const SUBAGENT_TOOL = "Agent";

/**
 * Who produced an SDK message: the callId of the spawning tool call, or `""` for the Agent Session's
 * own model. A string rather than `string | undefined` so it can key a Map without a sentinel.
 */
function producerOf(sdkMessage: { parent_tool_use_id?: string | null }): string {
  return sdkMessage.parent_tool_use_id ?? "";
}

/** Spread onto an event, so an unattributed one carries no explicit `producer: undefined`. */
function attribution(producer: string): { producer?: Producer } {
  return producer === "" ? {} : { producer: { subagentId: producer } };
}

/**
 * What a Subagent is called and was asked to do, read off the spawning tool call.
 *
 * `subagent_type` is the subagent's declared identity (`Explore`) and `description` the one-line
 * brief; the full `prompt` is deliberately not carried, being the whole instruction rather than
 * something a transcript row can show. Falls back to the tool name so a client always has something
 * to print, which is what the protocol promises.
 */
function promptOf(input: unknown): string | undefined {
  const prompt = (input as { prompt?: unknown } | null)?.prompt;
  return typeof prompt === "string" && prompt !== "" ? prompt : undefined;
}

export function briefOf(input: unknown, inherited: Pick<SubagentBrief, "model" | "effort"> = {},
  agentModels: ReadonlyMap<string, string> = new Map()): SubagentBrief {
  const fields = (input ?? {}) as { subagent_type?: unknown; description?: unknown; model?: unknown; effort?: unknown };
  const name = typeof fields.subagent_type === "string" ? fields.subagent_type : SUBAGENT_TOOL;
  const description = typeof fields.description === "string" ? fields.description : undefined;
  const model = typeof fields.model === "string" ? fields.model : agentModels.get(name) ?? inherited.model;
  const effort = EFFORT_ORDER.find((known) => known === fields.effort) ?? inherited.effort;
  return {
    name,
    ...(description === undefined ? {} : { description }),
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
  };
}

/** The model an `Agent` result says the Subagent ran on, as the picker names it where it can. */
export function resolvedModelOf(result: unknown, aliasOf: ReadonlyMap<string, string>): string | undefined {
  const resolved = (result as { resolvedModel?: unknown } | null | undefined)?.resolvedModel;
  return typeof resolved === "string" ? aliasOf.get(resolved) ?? resolved : undefined;
}

/**
 * Whether an `Agent` tool result is a launch receipt rather than the Subagent's answer.
 *
 * A backgrounded agent — which the SDK documents as the default — returns its `tool_result` at
 * once, carrying an id and an output file instead of a report. Read from `tool_use_result`, the
 * structured `AgentOutput` the SDK asks callers to render from, rather than sniffed out of the
 * result text, which is prose written for the model and free to change.
 *
 * `remote_launched` counts too: it is the same promise about a different machine.
 */
export function isAsyncLaunch(result: unknown): boolean {
  const status = (result as { status?: unknown } | null | undefined)?.status;
  return status === "async_launched" || status === "remote_launched";
}

/** How a settled task reports itself, in the three words a Subagent and a turn already share. */
function outcomeOf(status: string): TurnEndReason | undefined {
  if (status === "completed") return "complete";
  if (status === "failed") return "error";
  if (status === "stopped" || status === "killed") return "aborted";
  return undefined;
}

const DEFAULT_ALLOWED_TOOLS = [
  "Read",
  "Write",
  "Edit",
  "Bash",
  "Glob",
  "Grep",
  "WebFetch",
  "WebSearch",
  "TodoWrite",
  // TodoWrite's successors, behind CLAUDE_CODE_ENABLE_TASKS. Like it, they keep the agent's own
  // checklist and touch nothing outside the session, so asking about one would be noise.
  "TaskCreate",
  "TaskUpdate",
  "TaskList",
  "TaskGet",
  "NotebookEdit",
  // How a backgrounded Bash is read and stopped. Refused until Permission Prompts existed, which
  // was a latent bug — the tool that *started* the job was allowed. They belong here rather than
  // behind a prompt: a poll of a job the human already authorised is not a decision, and asking on
  // every poll would make the most benign pair in the set the loudest.
  "BashOutput",
  "KillShell",
  // Without this a session that reaches plan mode can never leave it: the deny message ends
  // "Continue without it", so the model proceeds read-only instead of surfacing the refusal, and
  // every edit for the rest of the session fails for a reason it cannot name.
  "ExitPlanMode",
  "Skill",
  // Spawns a Subagent. A Subagent's own conversation never enters this session's Conversation
  // Context — only the call and the summary it returns do — so the context meter stays accurate;
  // what it cannot show is what the Subagent spent, which is a different measure.
  "Agent",
];

function readOnlyDeniedTools(readOnly: ReadOnlyScope | undefined): string[] {
  if (!readOnly) return [];
  return ["Write", "Edit", "NotebookEdit", ...(readOnly === "tools" ? ["Bash", "mcp__workflow__bash"] : [])];
}

class ClaudeSession implements BackendSession {
  capabilities: Capabilities = { providers: ["anthropic"], models: [], compaction: true, autoCompaction: "startup", fork: true, rewind: true, rewindFiles: true, subagents: true, enquiries: true, permissions: true };

  private readonly inbox = new AsyncQueue<SDKUserMessage>();
  private readonly emit: (event: BackendEvent) => void;
  private readonly stream: Query;
  private readonly pump: Promise<void>;
  readonly modelsReady: Promise<void>;

  private sdkSessionId = "";
  private turnId: string | undefined;
  /** Set between asking the CLI for a compaction and the `result` that closes it. See `compact`. */
  private compacting = false;
  private disposed = false;
  private readonly workflowSubagents = new Set<WorkflowSubagentHandle>();
  private readonly parentWorkflow: ReturnType<typeof workflowParentServer> | ReturnType<typeof workflowBuilderServer>;
  private readonly parentSessions: ReturnType<typeof sessionToolsServer>;
  private readonly workflowGrants: Set<string>;
  private disposal: Promise<void> | undefined;
  private modelId: string | undefined;
  private bootedModel: string | undefined;
  /** The last model id reported to clients, so the model in force is announced exactly once. */
  private announced: string | undefined;
  /** Alias (`opus[1m]`) keyed by the id the SDK reports once a model is resolved. */
  private aliasOf = new Map<string, string>();
  /** The model each agent definition names, read once per session. `inherit` is left out. */
  private agentModels = new Map<string, string>();
  /** What the human asked for, kept apart from what is in force so a clamp is never destructive. */
  private wantedEffort: EffortLevel | undefined;
  private effort: EffortLevel | undefined;
  /** The assistant message in flight, per producer. See StreamedMessages for why it is not one. */
  private readonly streamed = new StreamedMessages();
  /** Subagents open in this turn, and any turn end waiting on them. */
  private readonly subagents = new Subagents();
  /** Tool calls announced this turn, and the ones the CLI is running past it (ADR 0021). */
  private readonly calls = new BackgroundCalls();
  /** Each Subagent's brief, reported from its `Agent` call, so the same text echoed into its stream is not reported twice. */
  private readonly briefs = new Map<string, string>();
  /** The Agent Session's own Todo List, and the inputs of its todo calls still waiting on a result. */
  private readonly todoList = new TodoList();
  private readonly todoCalls = new Map<string, { name: string; input: unknown }>();
  private readonly enquiries = new PendingEnquiries();
  private readonly permissions = new PendingPermissions();
  /** Spawning call id for each parked ordinary-Subagent permission, through its terminal event. */
  private readonly permissionProducers = new Map<string, string>();
  private permissionMode: AgentPermissionMode;
  /**
   * What runs without being asked about: the pre-approved set, plus the Standing Authorisations this
   * Backend Session was created with.
   *
   * An instance field rather than the local the callback used to close over, because an Always
   * decision has to change what the callback consults — otherwise the grant would be persisted, the
   * next session would honour it, and *this* one would go on asking about a tool the human had just
   * authorised for the machine.
   */
  private readonly allowed: Set<string>;
  /**
   * Everything this Agent Session has spent, across every model and every Backend Session.
   *
   * Seeded from what it had spent before this one opened, because `modelUsage` counts only this
   * `query()` run: on a Revive its counters start at zero, and reporting that alone would read as
   * the bill resetting itself.
   */
  spend: Spend | undefined;
  wakeupPending = false;
  private readonly priorSpend: Spend | undefined;

  private readonly options: BackendCreateOptions;
  private readonly backendOptions: ClaudeBackendOptions;
  private readonly disallowedTools: string[];
  private readonly workflowAutoCompaction: AutoCompaction | undefined;
  private readonly claudeState: ReturnType<typeof prepareClaudeState>;

  constructor(options: BackendCreateOptions, backendOptions: ClaudeBackendOptions,
    claudeState: ReturnType<typeof prepareClaudeState>, resumeAt?: string) {
    this.claudeState = claudeState;
    this.parentWorkflow = options.workflowBuilder ? workflowBuilderServer(options.workflowBuilder)
      : workflowParentServer(options.tools === "none" ? undefined : options.workflow);
    this.parentSessions = sessionToolsServer(options.workflowBuilder || options.tools === "none" ? undefined : options.sessionTools);
    if (options.workflowBuilder) this.capabilities = { ...this.capabilities, subagents: false, enquiries: false, permissions: false };
    if (options.readOnly) this.capabilities = { ...this.capabilities, rewindFiles: false };
    this.disallowedTools = [...backendOptions.disallowedTools ?? [], ...readOnlyDeniedTools(options.readOnly)];
    this.options = options;
    this.permissionMode = options.permissionMode ?? "ask";
    this.backendOptions = backendOptions;
    this.workflowAutoCompaction = structuredClone(options.autoCompaction);
    this.emit = options.emit;
    this.workflowGrants = new Set(options.standingAuthorisations ?? []);
    this.modelId = options.modelId;
    this.wantedEffort = options.effort;
    this.priorSpend = options.priorSpend;
    // Reported before this run has billed anything, so a Revive does not blank the meter it inherits.
    this.spend = options.priorSpend;

    // A one-shot text call pre-approves nothing and authorises nothing — see
    // `BackendCreateOptions.tools`. The deny in `canUseTool` below is the half that makes it hold.
    const builder = options.workflowBuilder;
    const toolless = !builder && options.tools === "none";
    const preApproved = builder ? claudeWorkflowBuilderToolNames : toolless ? [] : [...(backendOptions.allowedTools ?? DEFAULT_ALLOWED_TOOLS).filter((tool) => !this.disallowedTools.includes(tool)), ...(options.workflow ? ["mcp__flow_workflow__workflow_inspect", "mcp__flow_workflow__workflow_recover", "mcp__flow_workflow__workflow_relay_enquiry", "mcp__flow_workflow__workflow_relay_permission"] : [])];
    if (!builder && !toolless && options.sessionTools) preApproved.push(...claudeSessionReadTools);
    this.allowed = new Set(toolless ? [] : [...preApproved, ...(options.standingAuthorisations ?? [])]);
    // `allowedTools` is what the CLI auto-approves before the callback, and it is given only the
    // pre-approved set. A Standing Authorisation is honoured in `canUseTool` instead, so that
    // `disallowedTools` — which an operator meant — still outranks a grant a human clicked.
    const startingEffort = sdkEffort(options.effort);
    const env = claudeAutoCompactionEnv(this.workflowAutoCompaction, claudeState.env) ?? claudeState.env;
    const queryOptions: Options = {
      cwd: options.scope,
      env: builder ? { ...env, ENABLE_TOOL_SEARCH: "false" } : env,
      includePartialMessages: true,
      mcpServers: builder ? this.parentWorkflow : toolless ? {} : { ...claudeMcpServers(options.mcp), ...this.parentWorkflow, ...this.parentSessions },
      // Pre-approval and native Auto can bypass canUseTool. Hooks run before either, so even
      // read-only session tools remain parent-only when the SDK inherits MCP into Subagents.
      ...(!builder && !toolless ? { hooks: { PreToolUse: [...(options.sessionTools ? [{
        matcher: `${SESSION_TOOL_PREFIX}.*`,
        hooks: [async (input: HookInput) => input.hook_event_name === "PreToolUse" && input.agent_id
          ? { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const,
              permissionDecisionReason: "Agent Session tools are available only to the parent Agent Session" } }
          : {}],
      }] : []), {
        // A Subagent's own tool calls are the only place the CLI says which effort it settled on.
        hooks: [async (input) => {
          if (input.hook_event_name === "PreToolUse" && input.agent_id) this.noteSubagentEffort(input.agent_id, input.effort?.level);
          return {};
        }],
      }], Stop: [{
        hooks: [async (input) => {
          if (input.hook_event_name === "Stop") this.wakeupPending = !!input.session_crons?.length;
          return {};
        }],
      }] } } : {}),
      strictMcpConfig: true,
      // NOT bypassPermissions: it auto-approves before canUseTool is consulted, and the SDK warns
      // as much. "default" runs the permission flow, allowedTools auto-approves the pre-approved
      // set, and canUseTool catches only the fall-through so nothing can stall waiting on a prompt.
      permissionMode: "default",
      allowedTools: preApproved,
      ...(this.disallowedTools.length ? { disallowedTools: this.disallowedTools } : {}),
      ...(builder ? {
        tools: [], settingSources: [], skills: [], plugins: [], agents: {},
        settings: { disableAllHooks: true, enabledPlugins: {}, syncClaudeAiSkills: false, syncClaudeAiPlugins: false,
          disableClaudeAiConnectors: true, disableBundledSkills: true },
        systemPrompt: builder.instructions,
      } : { extraArgs: { "append-system-prompt": DIFF_EXCERPT_INSTRUCTIONS }, ...backendOptions.systemPrompt ? { systemPrompt: backendOptions.systemPrompt } : {} }),
      ...(options.modelId ? { model: options.modelId } : {}),
      // Effort is also settable later, but starting with it avoids a first turn at the wrong level
      // while the model list is still in flight. Levels Claude does not have wait for the clamp.
      ...(startingEffort ? { effort: startingEffort } : {}),
      ...(options.resume ? { resume: options.resume } : {}),
      ...(resumeAt ? { resumeSessionAt: resumeAt } : {}),
      ...(builder || toolless || options.readOnly ? {} : { enableFileCheckpointing: true }),
      ...(backendOptions.pathToClaudeCodeExecutable
        ? { pathToClaudeCodeExecutable: backendOptions.pathToClaudeCodeExecutable }
        : {}),
      ...(isSingleExecutable() ? { spawnClaudeCodeProcess: spawnClaudeDirectly } : {}),
      /*
       * The fall-through, and the whole of how a human is asked anything.
       *
       * `AskUserQuestion` is deliberately absent from the pre-approved set: an allowlisted tool is
       * approved before this runs, so putting it there would answer the model's question with
       * silence. It reaches here instead, and so does every tool nobody has authorised.
       *
       * Both cases *park* the callback rather than answering it, which is the whole of what this
       * adapter does differently from one that pre-approves everything — and the whole of its risk.
       * What settles them is a human, through `answerEnquiry` or `answerPermission`; on every path
       * where there will never be one, an abandonment.
       */
      canUseTool: async (toolName: string, input: Record<string, unknown>, extra: { toolUseID: string; agentID?: string; signal: AbortSignal }) => {
        // Denied, never parked. There is no human behind a toolless session, so parking would hold
        // the turn open until the caller gave up on it.
        if (toolless) return { behavior: "deny" as const, message: "This session runs no tools" };
        if (extra.signal.aborted || this.disposed) return { behavior: "deny" as const, message: `${toolName} was not authorised: the permission request was cancelled. Continue without it.` };
        // Restriction precedes permission modes and Standing Authorisations. Never park a builder.
        if (builder) return claudeWorkflowBuilderToolNames.includes(toolName)
          ? { behavior: "allow" as const, updatedInput: input }
          : { behavior: "deny" as const, message: "This workflow builder tool is not enabled" };
        if (extra.agentID && toolName.startsWith(SESSION_TOOL_PREFIX)) return { behavior: "deny" as const,
          message: "Agent Session tools are available only to the parent Agent Session" };
        if (this.disallowedTools.includes(toolName)) return { behavior: "deny" as const, message: `${toolName} is disabled for this session` };
        if (toolName === ASK_TOOL) return await this.ask(extra.toolUseID, input);
        if (this.permissionMode === "always" || this.allowed.has(toolName) || this.workflowGrants.has(toolName)) return { behavior: "allow" as const, updatedInput: input };
        // The SDK calls this field agentID, but for an ordinary Agent it is the task id announced by
        // task_started, not the Agent tool-use id carried as parent_tool_use_id on transcript events.
        // Resolve through the same task map used by task notifications so the permission belongs to
        // the Subagent card clients can actually answer, rather than to an otherwise unknown id.
        const producer = extra.agentID ? (this.subagents.callIdOf(extra.agentID) ?? extra.agentID) : "";
        return await this.authorise(extra.toolUseID, toolName, input, producer, extra.signal);
      },
    };

    this.stream = (backendOptions.query ?? query)({ prompt: this.inbox, options: queryOptions });
    this.pump = this.consume();
    this.modelsReady = this.loadModels();
    void this.loadAgentModels();
    // A meter that only fills once a turn ends reads as "no window" when it is really just early.
    // Occupancy is already meaningful here: system prompt, tools and memory files are loaded
    // before anything is sent.
    void this.reportContextUsage();
  }

  /**
   * Ask the CLI what models this account can actually reach.
   *
   * The init message only names the model the session booted with, which made the picker a list of
   * one. `supportedModels()` is a control request rather than part of the message stream, so it
   * answers before the first prompt — the session advertises the real list from the start.
   */
  private async loadModels(): Promise<void> {
    let models: SdkModelInfo[];
    try {
      models = await this.stream.supportedModels();
    } catch (error) {
      this.emit({ type: "notice", level: "warn", text: `Could not list models: ${message(error)}` });
      throw new Error(`Claude model capabilities are unavailable: ${message(error)}`, { cause: error });
    }
    if (this.disposed) return;

    this.aliasOf = new Map(
      models.filter((model) => model.resolvedModel).map((model) => [model.resolvedModel ?? "", model.value]),
    );
    this.capabilities = { ...this.capabilities, models: models.map(describeModel) };
    this.emit({ type: "capabilities_changed", capabilities: this.capabilities });
    // Which model is in force decides which effort levels a client may offer, so say it now
    // rather than waiting for the init message that only arrives with the first turn.
    this.noteBootedModel(this.bootedModel ?? this.modelId ?? defaultModel(models));
    await this.reapplyEffort();
  }

  /** Without the list a Subagent's starting model falls back to the parent's, which the result corrects. */
  private async loadAgentModels(): Promise<void> {
    try {
      const agents = await this.stream.supportedAgents();
      this.agentModels = new Map(agents.flatMap((agent) => agent.model && agent.model !== "inherit" ? [[agent.name, agent.model]] : []));
    } catch {
      return;
    }
  }

  private noteSubagentEffort(taskId: string, level: string | undefined): void {
    const callId = this.subagents.callIdOf(taskId);
    const effort = EFFORT_ORDER.find((known) => known === level);
    if (callId === undefined || effort === undefined) return;
    const refined = this.subagents.refine(callId, { effort });
    if (refined) this.emit({ type: "subagent", subagentId: callId, ...refined, ...attribution(this.subagents.parentOf(callId)), state: "running" });
  }

  /**
   * The init message names the model in its resolved form (`claude-sonnet-...`), but the picker
   * lists aliases (`sonnet`). Report the alias so the id a client holds matches an entry it can
   * offer; before the list has arrived there is nothing to match against, and the raw id stands
   * until loadModels comes back and corrects it.
   */
  private noteBootedModel(booted: string | undefined): void {
    if (!booted) return;
    this.bootedModel = booted;
    // An id `capabilities.models` cannot describe costs the label *and* the Effort levels, so it must
    // never displace one the list can describe. With nothing announced yet there is nothing to
    // protect and the raw id still beats silence.
    this.announceModel(modelInForce(booted, this.aliasOf, this.capabilities.models) ?? this.announced ?? booted);
  }

  /**
   * The effort the SDK says it is actually running at.
   *
   * This is the *only* place Claude reports it — `initializationResult()` does not carry it, and
   * `supportedModels()` describes which levels exist rather than which is in force. So a session
   * nobody has set an effort on stays unreported until its first turn brings this message, which is
   * why `EffortPicker` has a placeholder to fall back to rather than a value.
   *
   * `null` means the model has no effort control, which is a state rather than a failure: haiku
   * reports it, clients hide the control for such a model, and a level left on file in
   * `wantedEffort` is restored by `reapplyEffort` on the way back to a model that has one.
   *
   * Announced only on a difference, so a turn that changed nothing says nothing — and taken as the
   * truth when it disagrees with what we asked for, because the SDK clamps and this is it telling
   * us what it settled on.
   */
  private noteBootedEffort(booted: SdkEffortLevel | null | undefined): void {
    if (booted === undefined || booted === null) return;
    if (booted === this.effort) return;
    this.effort = booted;
    this.emit({ type: "effort_changed", effort: booted });
  }

  private announceModel(modelId: string): void {
    if (modelId === this.announced) return;
    this.announced = modelId;
    this.modelId = modelId;
    this.emit({ type: "model_changed", model: this.modelInfo(modelId) });
  }

  resumeToken(): string | undefined {
    return this.sdkSessionId || undefined;
  }

  async rewindFiles(messageId: string): Promise<void> {
    const preview = await this.stream.rewindFiles(messageId, { dryRun: true });
    if (!preview.canRewind) throw new Error(preview.error ?? "No file checkpoint exists for this message");
    const result = await this.stream.rewindFiles(messageId);
    if (!result.canRewind) throw new Error(result.error ?? "Files could not be rewound");
  }

  async prompt(text: string, attachments?: PromptAttachment[], messageId?: string): Promise<void> {
    if (this.disposed) throw new Error("Backend Session disposed");
    this.turnId = randomUUID();
    this.emit({ type: "turn_started", turnId: this.turnId });
    this.inbox.push({
      type: "user",
      message: { role: "user", content: userContent(text, attachments) },
      parent_tool_use_id: null,
      session_id: this.sdkSessionId,
      ...(messageId ? { uuid: messageId } : {}),
    } as SDKUserMessage);
  }

  /**
   * The SDK exposes no `compact()`. Slash commands are dispatched by the CLI out of the prompt
   * channel itself — verified in `spikes/slash-dispatch.ts`, where `/compact` came back with
   * `turns=0 input_tokens=0` and no credential ever checked — so this is the same shape as
   * `applyEffort` above: the SDK has no method, and the wire format lives in one place.
   *
   * **A compaction is a turn.** It was not, on the reasoning that a local command is not billed and
   * that a turn here would leave the Steering Queue believing the session was busy. Both halves were
   * wrong, and one session's transcript showed it: summarising is a model call, so it billed $3.85,
   * and it held the session for three minutes — during which the queue's belief that nothing was
   * running was the false one. Everything downstream follows from saying so: a second compaction is
   * refused by the guard the host already has, a message typed meanwhile is queued in order rather
   * than pushed into this inbox ahead of the compaction, and three minutes of work becomes
   * abortable.
   *
   * `compacting` is what keeps the CLI's reply out of the transcript as an assistant message, which
   * is how it arrives — "Not enough messages to compact." would otherwise be attributed to the
   * model. Cleared on the `result` that closes the command, in every outcome.
   */
  async compact(instructions?: string): Promise<void> {
    if (this.disposed) throw new Error("Backend Session disposed");
    this.compacting = true;
    this.turnId = randomUUID();
    this.emit({ type: "turn_started", turnId: this.turnId });
    // Said before the CLI has been asked, because the whole point is that summarising takes a model
    // call: someone who sees nothing for ten seconds asks again.
    this.emit({ type: "compacting", active: true });
    this.inbox.push({
      type: "user",
      message: { role: "user", content: instructions ? `/compact ${instructions}` : "/compact" },
      parent_tool_use_id: null,
      session_id: this.sdkSessionId,
    } as SDKUserMessage);
  }

  /**
   * `reloadSkills()` returns only the Skills the model may invoke, so a Skill marked
   * `disable-model-invocation` is absent from it. The non-`builtin` rows of `supportedCommands()`
   * add those back without offering the CLI's own controls such as `/heapdump`.
   *
   * `reloadSkills()` goes first because it rescans the disk: a human who has just written a Skill
   * opens the menu expecting to find it.
   */
  async planLimits(): Promise<PlanLimitWindows[]> {
    const { rate_limits } = await this.stream.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
    const limits = anthropicPlanLimits(rate_limits);
    return limits ? [limits] : [];
  }

  async skills(): Promise<Skill[]> {
    if (this.options.workflowBuilder) return [];
    const { skills } = await this.stream.reloadSkills();
    const offered = new Set(skills.map((skill) => skill.name));
    const humanOnly = (await this.stream.supportedCommands())
      .filter((command) => !command.builtin && !offered.has(command.name));
    return [...skills, ...humanOnly].map((skill) => ({
      name: skill.name,
      description: skill.description,
      ...(skill.argumentHint ? { argumentHint: skill.argumentHint } : {}),
    }));
  }

  /**
   * Hold the permission callback for an `AskUserQuestion` call until a human answers it.
   *
   * The returned promise is the turn: the SDK does not continue until it settles, so nothing here
   * may throw and no path may drop it. `spikes/ask-user-question.ts` established that the assistant
   * message carrying the `tool_use` block arrives *before* this does, so the `tool` Entry for
   * `askId` is already in the Presentation Transcript by the time the snapshot below joins it.
   *
   * A call posing no readable Question is denied rather than parked, because a picker with nothing
   * in it is a turn blocked on a box a human cannot answer.
   */
  private async ask(
    askId: string,
    input: Record<string, unknown>,
  ): Promise<
    { behavior: "allow"; updatedInput: Record<string, unknown> } | { behavior: "deny"; message: string }
  > {
    const questions = questionsOf(input);
    if (questions.length === 0) {
      return { behavior: "deny", message: `${ASK_TOOL} was called with no question. Continue without it.` };
    }

    return await new Promise((resolve) => {
      this.enquiries.hold(askId, questions, input, resolve);
      this.emit({ type: "enquiry", askId, questions, state: "asked" });
    });
  }

  async answerEnquiry(askId: string, answers: string[][]): Promise<boolean> {
    const questions = this.enquiries.describe(askId);
    if (!questions || !this.enquiries.answer(askId, answers)) return false;
    this.emit({ type: "enquiry", askId, questions, state: "answered", answers });
    return true;
  }

  /**
   * Settle every open Enquiry as unanswered, and say so in the transcript.
   *
   * Called from every path that ends a turn or a Backend Session. Denying rather than dropping is
   * what leaves the CLI's own conversation record complete — a real `tool_result` against the right
   * id — so a later Revive resumes onto a turn with no dangling `tool_use`.
   */
  private abandonEnquiries(why: string): void {
    for (const { askId, questions } of this.enquiries.abandonAll(why)) {
      this.emit({ type: "enquiry", askId, questions, state: "aborted" });
    }
  }

  /**
   * Hold the permission callback for a tool nobody has authorised until a human decides.
   *
   * The returned promise holds the tool call: its producer cannot continue until it settles, so
   * nothing here may throw and no path may drop it. Deliberately has no timeout, the rule ADR 0016
   * set for an Enquiry — a timer that gave up on a prompt someone was still reading would be worse
   * than one that waits, and Abort is the escape.
   *
   * A tool already refused in this producer's work is answered here rather than asked again, with the
   * adapter's own neutral message. That is not a shortcut: a model that wanted a tool wants it
   * several times, and re-asking the moment someone says no pins the composer on the same question
   * while the model rephrases around it.
   */
  private async authorise(
    callId: string,
    tool: string,
    input: Record<string, unknown>,
    producer: string,
    signal: AbortSignal,
  ): Promise<
    { behavior: "allow"; updatedInput: Record<string, unknown> } | { behavior: "deny"; message: string }
  > {
    if (this.permissions.isRefused(tool, producer)) {
      return { behavior: "deny", message: `${tool} is not enabled for this session. Continue without it.` };
    }

    return await new Promise((resolve) => {
      // The SDK cancels individual requests independently of the parent turn (for example when a
      // background Subagent stops). Remove the listener on *every* settlement path, and remove the
      // pending callback before emitting its terminal event so a stale Always cannot grant a tool.
      const onAbort = () => this.abandonPermission(callId, "the permission request was cancelled");
      this.permissions.hold(callId, tool, input, (result) => {
        signal.removeEventListener("abort", onAbort);
        resolve(result);
      }, producer);
      if (producer !== "") this.permissionProducers.set(callId, producer);
      signal.addEventListener("abort", onAbort, { once: true });
      this.emit({ type: "permission", callId, tool, ...attribution(producer), state: "asked" });
      if (signal.aborted) onAbort();
    });
  }

  async answerPermission(callId: string, decision: PermissionDecision): Promise<boolean> {
    const tool = this.permissions.describe(callId);
    if (tool === undefined || !this.permissions.decide(callId, decision)) return false;
    const producer = this.permissionProducers.get(callId) ?? "";
    this.permissionProducers.delete(callId);
    // Before the snapshot, so nothing can observe a decided Always against a session still asking.
    // The Standing Authorisation itself is the host's to persist; this is only this session honouring
    // it, which it must do itself because the list it was created with is a snapshot.
    if (decision === "always") {
      this.allowed.add(tool);
      this.workflowGrants.add(tool);
    }
    this.emit({ type: "permission", callId, tool, ...attribution(producer), state: "decided", decision });
    return true;
  }

  /**
   * Settle every open Permission Prompt as unauthorised, and say so in the transcript.
   *
   * Parent turn cleanup preserves detached producers; termination and Backend Session shutdown do
   * not. Denying rather than dropping leaves the CLI's own conversation record complete.
   */
  private abandonPermissions(why: string, matches: (producer: string) => boolean = () => true): void {
    for (const { callId, tool } of this.permissions.abandonAll(why, matches)) {
      const producer = this.permissionProducers.get(callId) ?? "";
      this.permissionProducers.delete(callId);
      this.emit({ type: "permission", callId, tool, ...attribution(producer), state: "aborted" });
    }
  }

  /** Cancel one SDK request, idempotently with human answers and lifecycle cleanup. */
  private abandonPermission(callId: string, why: string): void {
    const tool = this.permissions.abandon(callId, why);
    if (tool === undefined) return;
    const producer = this.permissionProducers.get(callId) ?? "";
    this.permissionProducers.delete(callId);
    this.emit({ type: "permission", callId, tool, ...attribution(producer), state: "aborted" });
  }

  async abort(): Promise<void> {
    // Keep the existing all-prompts semantics: this interrupts the shared CLI, not a single producer.
    // Before the interrupt, not after: the CLI is blocked on this callback, and an interrupt that
    // waits on the outstanding permission request would be waiting on something only this releases.
    this.abandonEnquiries("the turn was aborted");
    this.abandonPermissions("the turn was aborted");
    try {
      await this.stream.interrupt();
    } catch (error) {
      this.emit({ type: "notice", level: "warn", text: `Interrupt failed: ${message(error)}` });
    }
  }

  async setPermissionMode(mode: AgentPermissionMode): Promise<void> {
    // Native Auto can authorise before canUseTool. Builders always retain the callback gate.
    await this.stream.setPermissionMode(!this.options.workflowBuilder && mode === "auto" ? "auto" : "default");
    this.permissionMode = mode;
  }

  async setModel(modelId: string): Promise<void> {
    await this.stream.setModel(modelId);
    this.announceModel(modelId);
    await this.reapplyEffort();
  }

  async setEffort(effort: EffortLevel): Promise<void> {
    this.wantedEffort = effort;
    await this.applyEffort(effort);
  }

  /**
   * The SDK has no setEffort(): `effortLevel` is a settings key, and applyFlagSettings is how a
   * live session is told about one. It is the same key the CLI's own effort control writes.
   */
  private async applyEffort(wanted: EffortLevel): Promise<void> {
    const level = clampEffort(wanted, this.modelInfo(this.modelId).effortLevels);
    // A model with no effort control (haiku) leaves the request on file, unapplied: clients hide
    // the control for such a model, and switching back to one that has it restores the choice.
    const effortLevel = sdkEffort(level);
    if (!effortLevel) {
      this.effort = undefined;
      return;
    }
    try {
      await this.stream.applyFlagSettings({ effortLevel });
    } catch (error) {
      this.emit({ type: "notice", level: "warn", text: `Could not set effort: ${message(error)}` });
      return;
    }
    this.effort = effortLevel;
    this.emit({ type: "effort_changed", effort: effortLevel });
  }

  /** After a model change, only re-apply when the new model forces a different level. */
  private async reapplyEffort(): Promise<void> {
    if (!this.wantedEffort) return;
    if (clampEffort(this.wantedEffort, this.modelInfo(this.modelId).effortLevels) === this.effort) return;
    await this.applyEffort(this.wantedEffort);
  }

  private modelInfo(modelId: string | undefined): ModelInfo {
    const known = this.capabilities.models.find((model) => model.id === modelId);
    return known ?? { id: modelId ?? "default", provider: "anthropic" };
  }

  async refreshMcp(): Promise<void> {
    if (this.options.workflowBuilder) return;
    await refreshClaudeMcp(this.stream, this.options.mcp, { ...this.parentWorkflow, ...this.parentSessions });
  }

  startWorkflowSubagent(options: WorkflowSubagentOptions): WorkflowSubagentHandle {
    if (this.disposed) throw new Error("Backend Session disposed");
    if (this.options.workflowBuilder) throw new Error("Workflow builder cannot create Subagents");
    if (this.options.tools === "none") throw new Error("This Backend Session runs no tools");
    const handle = new ClaudeWorkflowSubagent({ cwd: this.options.scope,
      mcpServers: claudeMcpServers(this.options.mcp),
      ...(this.disallowedTools.length ? { disallowedTools: this.disallowedTools } : {}),
      ...(this.backendOptions.pathToClaudeCodeExecutable ? { pathToClaudeCodeExecutable: this.backendOptions.pathToClaudeCodeExecutable } : {}),
    }, options, this.workflowGrants, {
      ...(this.backendOptions.query ? { query: this.backendOptions.query } : {}),
      spawn: (options) => spawnWorkflowProcess({ ...options,
        ...(isSingleExecutable() ? seaSpawnTarget(options) : {}),
        // Worker launches inherit this view already; direct embeddings must pass it to owned
        // Workflow children too, without replacing their toolless/compaction environment.
        env: { ...options.env, CLAUDE_CONFIG_DIR: this.claudeState.env.CLAUDE_CONFIG_DIR,
          CLAUDE_SECURESTORAGE_CONFIG_DIR: this.claudeState.env.CLAUDE_SECURESTORAGE_CONFIG_DIR },
      }),
    }, this.workflowAutoCompaction);
    this.workflowSubagents.add(handle);
    void handle.done.finally(() => this.workflowSubagents.delete(handle)).catch(() => {});
    return handle;
  }

  dispose(): Promise<void> {
    return this.disposal ??= this.stop();
  }

  private async stop(): Promise<void> {
    this.disposed = true;
    const workflowsStopped = Promise.all([...this.workflowSubagents].map((handle) => handle.cancel()));
    // Before the stream closes, while there is still something to deny into. A callback dropped by
    // the teardown leaves an unterminated tool call in the CLI's record, and the Agent Session this
    // belongs to is going Dormant — so that record is exactly what the next Revive resumes onto.
    this.abandonEnquiries("the session stopped");
    this.abandonPermissions("the session stopped");
    this.permissions.clearRefusals();
    // Detached Subagents die with the CLI process, so nothing will ever notify them closed. The
    // Session Host records that from the transcript, the way it does a torn turn.
    this.subagents.abandon();
    this.briefs.clear();
    this.todoCalls.clear();
    // Background Calls are children of that process too, and go the same way for the same reason.
    this.calls.abandon();
    this.inbox.close();
    try {
      await this.stream.close();
    } catch {
      // Closing a stream that already ended is not an error worth surfacing.
    }
    try {
      await this.pump.catch(() => undefined);
      await workflowsStopped;
    } finally { this.claudeState.cleanup(); }
  }

  private async consume(): Promise<void> {
    try {
      for await (const sdkMessage of this.stream) {
        this.translate(sdkMessage);
      }
    } catch (error) {
      if (!this.disposed) {
        // A stream that has failed will never deliver the `result` that would clear this, and a
        // session left suppressing would silently drop every assistant message after it.
        this.compacting = false;
        this.emit({ type: "compacting", active: false });
        // Same argument as the line above, for the other thing a dead stream will never deliver:
        // nothing is coming back to answer an open Enquiry, and a picker left on screen over a
        // session that has stopped is a question the human can answer into nothing.
        this.abandonEnquiries("the session failed");
        this.abandonPermissions("the session failed");
        this.permissions.clearRefusals();
        this.emit({ type: "notice", level: "error", text: message(error) });
        this.endTurn("error");
      }
    }
  }

  private translate(sdkMessage: SDKMessage): void {
    switch (sdkMessage.type) {
      case "system":
        if (sdkMessage.subtype === "informational") {
          this.emit({ type: "notice", level: sdkMessage.level === "warning" ? "warn" : "info", text: sdkMessage.content });
          return;
        }
        if (sdkMessage.subtype === "session_writes_lost") {
          const lost = sdkMessage.lost.map(part => part === "transcript" ? "its conversation record" : "its global configuration");
          this.emit({ type: "notice", level: "warn", text: `Claude Code could not save ${lost.join(" and ")} (${sdkMessage.error_code}).` });
          return;
        }
        if (sdkMessage.subtype === "init") {
          this.sdkSessionId = sdkMessage.session_id;
          this.noteBootedModel(sdkMessage.model);
          this.noteBootedEffort(sdkMessage.effort);
          return;
        }
        if (sdkMessage.subtype === "compact_boundary") {
          this.emit(describeCompaction(sdkMessage.compact_metadata));
          return;
        }
        /*
         * The only message carrying both ids, and so two things at once: the chance to learn which
         * Subagent a later notification is about, and — for a call that is not a Subagent's — the
         * signal that the CLI is running it in the background (ADR 0021).
         *
         * This is the whole of the Background Call detector, and it reads no tool-specific field.
         * The launch receipt cannot serve: `spikes/background-call-messages.ts` captured a
         * backgrounded `Bash` answering `{ backgroundTaskId }` and a `Monitor` answering
         * `{ taskId }`, neither with the `status` `isAsyncLaunch` looks for, so reading the receipt
         * would mean knowing every tool's own spelling.
         */
        if (sdkMessage.subtype === "task_started") {
          const callId = sdkMessage.tool_use_id;
          if (!callId) return;
          // One or the other, never both, on the same predicate `settleTask` routes on — so a task
          // id lives in exactly one map and a `task_updated` carrying nothing else cannot be
          // routed to the wrong lifecycle.
          if (this.subagents.describe(callId) !== undefined) this.subagents.noteTask(sdkMessage.task_id, callId);
          else this.openBackgroundCall(sdkMessage.task_id, callId);
          return;
        }
        // What actually closes a detached Subagent. `tool_use_id` where the SDK supplies it, the
        // task map where it does not.
        if (sdkMessage.subtype === "task_notification") {
          this.settleTask(sdkMessage.task_id, sdkMessage.tool_use_id, outcomeOf(sdkMessage.status));
          return;
        }
        // A task that died without notifying still has to stop its card spinning.
        if (sdkMessage.subtype === "task_updated") {
          const status = sdkMessage.patch.status;
          // No `tool_use_id` on this one, so the task map is the only way back to the Subagent.
          if (status) this.settleTask(sdkMessage.task_id, undefined, outcomeOf(status));
        }
        return;

      case "stream_event":
        // A local command's reply is not the model talking, so none of it may reach the transcript
        // as a partial assistant message either. See `compact`.
        if (this.compacting) return;
        this.ensureTurn(producerOf(sdkMessage));
        this.translateStreamEvent(sdkMessage.event, producerOf(sdkMessage));
        return;

      case "assistant": {
        // What the CLI says about a command it ran itself, said as Flow rather than as the
        // model. On a compaction that landed there is a `compacted` marker beside this; on one that
        // did not — "Not enough messages to compact." — this is the only account of it.
        if (this.compacting) {
          const said = textOf(sdkMessage.message.content);
          if (said) this.emit({ type: "notice", level: "info", text: said });
          return;
        }
        // The streamed copy and this one are the same Entry, and StreamedMessage is what guarantees
        // it. Tool calls stay here: they have nothing to do with the partial-message state.
        const producer = producerOf(sdkMessage);
        this.ensureTurn(producer);
        const finished = this.streamed.finish(producer, sdkMessage.message.id, sdkMessage.message.content);
        for (const event of finished) this.emit(event);
        for (const block of sdkMessage.message.content) {
          if (block.type !== "tool_use") continue;
          this.emit({
            type: "tool_started",
            callId: block.id,
            name: block.name,
            input: block.input,
            ...claudeToolFields(block.name, block.input),
            ...attribution(producer),
          });
          // Every call, not the ones we recognise: this block is the only place a name is knowable,
          // and whether the CLI backgrounds the call is read off a later `task_started` rather than
          // guessed from that name. Recording only the names we expect to background would be the
          // tool-name allowlist ADR 0021 refuses.
          this.calls.called(block.id, { tool: block.name, ...attribution(producer) });
          // A Subagent's checklist is its own, and stays an ordinary tool row.
          if (producer === "" && TODO_TOOLS.has(block.name)) this.todoCalls.set(block.id, { name: block.name, input: block.input });
          if (block.name !== SUBAGENT_TOOL) continue;
          const brief = briefOf(block.input, this.subagents.describe(producer) ?? {
            ...(this.modelId === undefined ? {} : { model: this.modelId }),
            ...(this.effort === undefined ? {} : { effort: this.effort }),
          }, this.agentModels);
          this.subagents.spawn(block.id, brief, producer);
          this.emit({ type: "subagent", subagentId: block.id, ...brief, ...attribution(producer), state: "running" });
          const prompt = promptOf(block.input);
          if (prompt === undefined) continue;
          this.briefs.set(block.id, prompt);
          this.emit({ type: "subagent_instruction", id: `${block.id}:brief`, text: prompt, producer: { subagentId: block.id } });
        }
        return;
      }

      case "user": {
        const content = sdkMessage.message.content;
        this.instructSubagent(sdkMessage);
        if (typeof content === "string") return;
        for (const block of content) {
          if (block.type === "tool_result") {
            const isError = block.is_error === true;
            this.emit({
              type: "tool_ended",
              callId: block.tool_use_id,
              result: block.content ?? "",
              isError,
              ...attribution(producerOf(sdkMessage)),
            });
            this.settleTodo(block.tool_use_id, sdkMessage.tool_use_result, isError);
            // A launch receipt, not an answer: the Subagent is only now starting work, so it gets
            // no terminal snapshot and its card stays running. What it does give up is its hold on
            // the turn, which is what keeps the Steering Queue live while it runs (ADR 0016).
            const resolved = resolvedModelOf(sdkMessage.tool_use_result, this.aliasOf);
            const refined = resolved === undefined ? undefined : this.subagents.refine(block.tool_use_id, { model: resolved });
            if (isAsyncLaunch(sdkMessage.tool_use_result)) {
              if (refined) {
                this.emit({ type: "subagent", subagentId: block.tool_use_id, ...refined, ...attribution(this.subagents.parentOf(block.tool_use_id)), state: "running" });
              }
              const released = this.subagents.background(block.tool_use_id);
              if (released) this.endTurn(released);
              continue;
            }
            // Before closeSubagent, which forgets the brief this snapshot needs.
            const brief = this.subagents.describe(block.tool_use_id);
            if (brief) {
              this.emit({
                type: "subagent",
                subagentId: block.tool_use_id,
                ...brief,
                ...attribution(this.subagents.parentOf(block.tool_use_id)),
                state: isError ? "error" : "complete",
              });
            }
            this.closeSubagent(block.tool_use_id);
          }
        }
        return;
      }

      case "result": {
        // Cleared here and only here: a local command always ends in a result, whatever it made of
        // the request, so this is the one point that cannot leave the session suppressing forever.
        const wasCompacting = this.compacting;
        this.compacting = false;
        // Whatever it made of the request. A compaction that found nothing to do still has to stop
        // saying it is working, or the meter pulses until the session is disposed.
        if (wasCompacting) this.emit({ type: "compacting", active: false });
        // Read before the meter is asked for, so the two land on the client as one event.
        this.spend = addSpend(this.priorSpend, describeSpend(sdkMessage));
        // Worth asking even for a compaction, and especially then — occupancy has just fallen, and
        // that number is the whole reason anyone asked for one.
        void this.reportContextUsage();
        this.finishTurn(sdkMessage.subtype === "success" ? "complete" : "error");
        return;
      }

      default:
        return;
    }
  }

  private translateStreamEvent(event: StreamEvent, producer: string): void {
    const streamed = this.streamed.for(producer);
    if (event.type === "message_start") {
      streamed.start(event.message.id);
      return;
    }
    if (event.type !== "content_block_delta") return;

    const delta = event.delta;
    if (delta.type === "text_delta") this.emit(streamed.text(event.index, delta.text));
    else if (delta.type === "thinking_delta") this.emit(streamed.thinking(event.index, delta.thinking));
  }

  /**
   * Ask the CLI how much of the Conversation Context is spent.
   *
   * Never awaited by its callers: `translate` runs inside the message pump, so awaiting a control
   * request there would stop us reading the stream until the CLI answered and one hung request
   * would stall the Agent Session. The meter is chrome, so it may land just after `turn_ended`.
   *
   * Silent on rejection rather than emitting a `notice`. Only FLOW_CLAUDE_PATH and the SEA
   * build's PATH lookup can reach a CLI the SDK did not ship, and `getContextUsage` is a required
   * member of `Query` — so an older CLI rejects at runtime with no type warning, and a notice would
   * repeat every turn to say the meter has nothing to show.
   */
  private async reportContextUsage(): Promise<void> {
    let usage: SDKControlGetContextUsageResponse;
    try {
      usage = await this.stream.getContextUsage();
    } catch {
      return;
    }
    if (this.disposed) return;
    this.emit({
      type: "context_usage",
      ...describeContextUsage(usage),
      ...(this.spend === undefined ? {} : { spend: this.spend }),
    });
  }

  /**
   * End the turn a `result` reports, unless a Subagent is still open — see Subagents for why a
   * result cannot be attributed to one.
   *
   * Only this path defers. The pump's error path calls `endTurn` directly, because a stream that has
   * failed will never deliver the `tool_result` that would release a held end.
   */
  private finishTurn(reason: TurnEndReason): void {
    if (this.subagents.hold(reason)) return;
    this.endTurn(reason);
  }

  /** Report the Todo List after a todo call of the Agent Session's own model settles, if it changed. */
  private settleTodo(callId: string, result: unknown, isError: boolean): void {
    const call = this.todoCalls.get(callId);
    if (call === undefined) return;
    this.todoCalls.delete(callId);
    const entries = this.todoList.settle(call.name, call.input, result, isError);
    if (entries) this.emit({ type: "plan", entries, callId });
  }

  private closeSubagent(callId: string): void {
    this.briefs.delete(callId);
    this.abandonPermissions("the Subagent stopped", (producer) => producer === callId);
    this.permissions.clearRefusals((producer) => producer === callId);
    const released = this.subagents.returned(callId);
    if (released) this.endTurn(released);
  }

  /**
   * A tool call the CLI is running past the turn that made it gets a card of its own (ADR 0021).
   *
   * Emits and nothing else: it takes no hold, releases none, and cannot end a turn. A Background
   * Call is not occupancy, and the turn this call belongs to ends on its own `result` exactly as it
   * did before any of this existed.
   */
  private openBackgroundCall(taskId: string, callId: string): void {
    const brief = this.calls.launch(callId);
    // A call this never saw announced, or one already open because the CLI repeated itself. Either
    // way there is nothing new to say, and a card named after a guess is worse than no card.
    if (brief === undefined) return;
    this.calls.noteTask(taskId, callId);
    this.emit({ type: "background_call", callId, ...brief, state: "running" });
  }

  private closeBackgroundCall(callId: string, outcome: TurnEndReason): void {
    const brief = this.calls.settled(callId);
    if (brief === undefined) return;
    this.emit({ type: "background_call", callId, ...brief, state: outcome });
  }

  /**
   * Close whatever a settled task belongs to: a Subagent's card, or a Background Call's.
   *
   * Routed on `Subagents.describe`, the same predicate `task_started` uses, so the two cannot
   * disagree about which lifecycle a call has. Deliberately *not* on what `Subagents.background`
   * returns, which answers undefined both for a call that is not a Subagent's and for one that held
   * no turn end — the second being the common case, so routing on it would drop nearly every card.
   *
   * The `??` chain over the two task maps is safe for the same reason: each only ever accepted its
   * own callIds, so a task id is in one of them or neither, never both.
   *
   * Both closers are idempotent, which is load-bearing rather than defensive — a task settles
   * through `task_updated` *and* `task_notification`, both in the same tick with the same outcome
   * (`spikes/background-call-messages.ts`), and this runs for each.
   *
   * Silent for a task in neither: the `Agent` a `--resume` inherited, or a call whose `task_started`
   * we never saw. That is the silence this had before Background Calls existed, not a new hole.
   */
  private settleTask(taskId: string, toolUseId: string | undefined, outcome: TurnEndReason | undefined): void {
    if (outcome === undefined) return;
    const callId = toolUseId ?? this.subagents.callIdOf(taskId) ?? this.calls.callIdOf(taskId);
    if (callId === undefined) return;
    const brief = this.subagents.describe(callId);
    if (brief !== undefined) {
      this.emit({ type: "subagent", subagentId: callId, ...brief, ...attribution(this.subagents.parentOf(callId)), state: outcome });
      this.closeSubagent(callId);
      return;
    }
    this.closeBackgroundCall(callId, outcome);
  }

  /**
   * Open a turn for work the CLI started on its own.
   *
   * A backgrounded Subagent settling wakes the model without anyone prompting it: the CLI injects
   * the notification and the model speaks again, turns after the one that spawned it. Those words
   * are a turn — they cost money and occupy the session — and without one minted here they would
   * reduce into whatever turn happened to be last, or into none at all.
   *
   * Only for the Agent Session's own model. A detached Subagent goes on streaming its own rows after
   * the turn that launched it has ended, and minting a turn for those would occupy the session for
   * as long as it runs — which is the blocking this decision exists to avoid. ADR 0015 keeps
   * `producer` off `turn_started` for the same reason: a Subagent is not a turn and does not open one.
   */
  private ensureTurn(producer: string): void {
    if (producer !== "") return;
    if (this.turnId) return;
    this.turnId = randomUUID();
    this.emit({ type: "turn_started", turnId: this.turnId });
  }

  /** Report text the spawning model sent into a Subagent. The Agent Session's own user text is the host's to record. */
  private instructSubagent(sdkMessage: SDKUserMessage): void {
    const subagentId = producerOf(sdkMessage);
    if (subagentId === "") return;
    const content = sdkMessage.message.content;
    const text = typeof content === "string"
      ? content
      : content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n");
    if (text === "") return;
    if (this.briefs.get(subagentId) === text) {
      this.briefs.delete(subagentId);
      return;
    }
    this.emit({ type: "subagent_instruction", id: sdkMessage.uuid ?? randomUUID(), text, producer: { subagentId } });
  }

  private endTurn(reason: TurnEndReason): void {
    const turnId = this.turnId;
    /*
     * Defensive for the parent and foreground work: an ended turn cannot answer their callbacks.
     * Detached Subagents hold no parent turn and keep their prompts until their own termination,
     * SDK request cancellation, or Backend Session shutdown (ADR 0016).
     */
    this.abandonEnquiries("the turn ended");
    const ended = (producer: string) => !this.subagents.isDetached(producer);
    this.abandonPermissions("the turn ended", ended);
    this.permissions.clearRefusals(ended);
    // Cleared whatever the outcome, so a held end cannot reach the turn after this one.
    this.subagents.clear();
    // Drops the calls this turn announced. Open Background Calls survive — one outlives the turn
    // that made it, which is the whole of ADR 0021 — and so do calls detached work announced.
    this.calls.clear((brief) => brief.producer !== undefined && !ended(brief.producer.subagentId));
    this.enquiries.clear();
    if (!turnId) return;
    this.turnId = undefined;
    this.emit({ type: "turn_ended", turnId, reason });
  }
}

export class ClaudeBackend implements AgentBackend {
  readonly name = "claude";

  private readonly options: ClaudeBackendOptions;

  constructor(options: ClaudeBackendOptions = {}) {
    const resolved = options.pathToClaudeCodeExecutable ?? resolveClaudeExecutable();
    this.options = { ...options, ...(resolved ? { pathToClaudeCodeExecutable: resolved } : {}) };
  }

  async create(options: BackendCreateOptions): Promise<BackendSession> {
    // Do not await the init message: streaming input yields none until the first prompt. The
    // supportedModels control request does answer before that prompt, however. Returning while it
    // is still in flight lets the first send race the empty provisional capabilities.
    const claudeState = prepareClaudeState(options.stateDir, process.env, options.scope, options.resume);
    let session: ClaudeSession;
    try {
      const resumeAt = options.resume && options.resumeBefore ? resumePoint(claudeState.env, options.scope, options.resume, options.resumeBefore) : undefined;
      // A Rewind to the first message keeps nothing, so it starts a new conversation.
      const { resume: _discarded, ...fresh } = options;
      session = resumeAt === null ? new ClaudeSession(fresh, this.options, claudeState)
        : new ClaudeSession(options, this.options, claudeState, resumeAt);
    }
    catch (error) { claudeState.cleanup(); throw error; }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        session.modelsReady,
        new Promise<void>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Model capability discovery timed out")), 45_000);
        }),
      ]);
      if (session.capabilities.models.length === 0) {
        throw new Error("Claude model capabilities are unavailable; check the CLI and try again");
      }
      if (options.permissionMode === "auto") {
        try { await session.setPermissionMode("auto"); }
        catch (error) { throw new AutoPermissionUnavailable(`SDK rejected Auto: ${String(error)}`); }
      }
      return session;
    } catch (error) {
      await session.dispose();
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

/** The chain entry just before user message `before`, or null when `before` starts the conversation. */
function resumePoint(env: NodeJS.ProcessEnv, scope: string, resume: string, before: string): string | null {
  const record = join(env.CLAUDE_CONFIG_DIR ?? "", "projects", projectKey(scope), `${resume}.jsonl`);
  const lines = existsSync(record) ? readFileSync(record, "utf8").split("\n") : [];
  for (const line of lines) {
    if (!line.includes(before)) continue;
    const entry = JSON.parse(line) as { uuid?: string; parentUuid?: string | null };
    if (entry.uuid === before) return entry.parentUuid ?? null;
  }
  throw new Error("This message cannot be rewound: Claude has no record of it");
}

/** Claude reports one Provider, and per-model effort: haiku carries no supportedEffortLevels. */
/**
 * Which model id to announce for the one the SDK just named.
 *
 * The picker lists aliases (`opus[1m]`) because that is what `supportedModels()` reports as `value`,
 * while the init message at the start of every turn names the model in its *resolved* form
 * (`claude-opus-5`). Announcing the resolved form is not a cosmetic problem: `effortChoices` and the
 * picker's label both find the model by id in `capabilities.models`, so an id that is not on the list
 * has no `effortLevels` and no `label` — the Effort control disappears entirely and the model pill
 * falls back to printing the raw id. That happened one turn into every Agent Session.
 *
 * `undefined` means "nothing here worth announcing": the caller keeps what it already had rather than
 * trading a described model for an undescribed one.
 */
export function modelInForce(
  named: string,
  aliasOf: ReadonlyMap<string, string>,
  models: readonly ModelInfo[],
): string | undefined {
  const alias = aliasOf.get(named) ?? named;
  // Before the list arrives there is nothing to match against, and the raw id stands until
  // loadModels comes back and corrects it.
  if (models.length === 0) return alias;
  return models.some((model) => model.id === alias) ? alias : undefined;
}

export function describeModel(model: SdkModelInfo): ModelInfo {
  return {
    id: model.value,
    provider: "anthropic",
    label: model.displayName,
    ...(model.supportedEffortLevels?.length ? { effortLevels: [...model.supportedEffortLevels] } : {}),
    // Stated rather than read: `supportedModels()` reports effort and fast mode but nothing about
    // input modality, because every model this SDK serves can be shown an image. Hardcoded the way
    // `providers` and `compaction` are, and for the same reason — it is a fact about this backend
    // rather than an answer the SDK is willing to give.
    acceptsImages: true,
  };
}

/**
 * What the CLI's own context accounting means in Agent Event terms.
 *
 * `totalTokens` is occupancy, not one turn's spend: system prompt, tools, MCP tools, memory files
 * and the whole message history, cached parts included. The turn `usage` this used to read omitted
 * the cache reads that are most of a Claude Code session.
 *
 * `maxTokens` is the model's nominal window — measured at 200000 exactly on a 200K model, and it is
 * the denominator the CLI divides by for its own `percentage`. Not `autoCompactThreshold`, which is
 * the lower compaction trigger and would overstate how full the window is.
 */
/** One model's slice of a session's spend, as the SDK reports it on a `result`. */
type SdkModelUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
  costUSD: number;
  canonicalModel?: string;
};

/**
 * Everything billed for this Agent Session so far, per model.
 *
 * `modelUsage` is keyed by model and is cumulative for the session, so it is read rather than
 * accumulated — and because a Subagent runs under its own model entry, its spend is already in
 * here. That is the whole reason this exists: `getContextUsage` reports occupancy, and a
 * Subagent's conversation never occupies the parent's Conversation Context.
 *
 * Cache reads are counted in `tokens` and reported again in `cached`. They are billed, and on a long
 * session they are most of the count — so a total that omitted them would match no invoice, and a
 * total that hid them would overstate what the session actually cost to produce.
 *
 * Keyed by `canonicalModel` where the backend gives one, so the reading says `claude-haiku-4-5`
 * rather than `claude-haiku-4-5-20251001` — and so two versioned keys of one model add up.
 */
/**
 * Two readings of Spend added together, per model.
 *
 * Addition rather than replacement because each Backend Session reports only its own run: a Revive's
 * numbers are a continuation of the Agent Session's bill, not a correction to it.
 */
export function addSpend(before: Spend | undefined, after: Spend | undefined): Spend | undefined {
  if (!before) return after;
  if (!after) return before;
  const byModel = new Map<string, ModelSpend>();
  for (const model of [...before.models, ...after.models]) {
    const running = byModel.get(model.id) ?? { id: model.id, tokens: 0, cached: 0, costUSD: 0 };
    running.tokens += model.tokens;
    running.cached += model.cached;
    running.costUSD += model.costUSD;
    byModel.set(model.id, running);
  }
  const models = [...byModel.values()].sort((a, b) => b.costUSD - a.costUSD);
  return {
    tokens: before.tokens + after.tokens,
    cached: before.cached + after.cached,
    costUSD: before.costUSD + after.costUSD,
    models,
  };
}

export function describeSpend(result: { modelUsage?: Record<string, SdkModelUsage> }): Spend | undefined {
  const usage = result.modelUsage;
  if (!usage) return undefined;

  const byModel = new Map<string, ModelSpend>();
  for (const [key, model] of Object.entries(usage)) {
    const id = model.canonicalModel ?? key;
    const running = byModel.get(id) ?? { id, tokens: 0, cached: 0, costUSD: 0 };
    running.tokens +=
      model.inputTokens + model.outputTokens + model.cacheReadInputTokens + model.cacheCreationInputTokens;
    running.cached += model.cacheReadInputTokens;
    running.costUSD += model.costUSD;
    byModel.set(id, running);
  }

  // Costliest first: the reading is about where the money went, and a Subagent on a cheap model
  // should not push the model that did the work down the list.
  const models = [...byModel.values()].sort((a, b) => b.costUSD - a.costUSD);
  return {
    tokens: models.reduce((total, model) => total + model.tokens, 0),
    cached: models.reduce((total, model) => total + model.cached, 0),
    costUSD: models.reduce((total, model) => total + model.costUSD, 0),
    models,
  };
}

export function describeContextUsage(
  usage: Pick<SDKControlGetContextUsageResponse, "totalTokens" | "maxTokens">,
): { used: number; window: number } {
  return { used: usage.totalTokens, window: usage.maxTokens };
}

/**
 * The SDK's compaction boundary as the event a transcript records.
 *
 * The SDK compacts the Conversation Context on its own once the window fills, and until this
 * existed it did so silently — occupancy fell by two thirds between one turn and the next with
 * nothing to explain it. `trigger` is the SDK's own word for whether anyone asked, and it is kept
 * verbatim because both halves of it mean here exactly what they mean there.
 *
 * `post_tokens` is optional upstream, so `after` is omitted rather than defaulted: a compaction
 * reported as ending at zero tokens would read as having thrown the conversation away.
 */
/** The text of an assistant message, for the one case that is not the model speaking. See `compact`. */
function textOf(content: Extract<SDKMessage, { type: "assistant" }>["message"]["content"]): string {
  return content
    .filter((block) => block.type === "text")
    .map((block) => ("text" in block ? block.text : ""))
    .join("")
    .trim();
}

type CompactBoundary = Extract<SDKMessage, { type: "system"; subtype: "compact_boundary" }>["compact_metadata"];

export function describeCompaction(
  // `post_tokens` is widened to accept an explicit undefined as well as an absent key, which
  // `exactOptionalPropertyTypes` otherwise keeps apart. A caller reading it off a message it did not
  // build should not have to care which of the two it has.
  metadata: Pick<CompactBoundary, "trigger" | "pre_tokens"> & { post_tokens?: number | undefined },
): Extract<BackendEvent, { type: "compacted" }> {
  return {
    type: "compacted",
    trigger: metadata.trigger,
    before: metadata.pre_tokens,
    ...(metadata.post_tokens === undefined ? {} : { after: metadata.post_tokens }),
  };
}

/**
 * One user turn's content: a plain string when there is nothing but text, and a block array when
 * there is more.
 *
 * The string is kept for the common turn rather than always sending a one-element array, because a
 * `content` this backend has sent as a string since it was written is not worth re-shaping for a
 * feature most turns do not use.
 *
 * Images lead. The docs prefer image-then-text and it costs nothing to honour here, where the text
 * is a question *about* what precedes it.
 */
export function userContent(
  text: string,
  attachments?: PromptAttachment[],
): SDKUserMessage["message"]["content"] {
  if (!attachments?.length) return text;
  return [
    ...attachments.map((attachment) => ({
      type: "image" as const,
      source: { type: "base64" as const, media_type: attachment.mediaType, data: attachment.data },
    })),
    { type: "text" as const, text },
  ];
}

/** Absent an override, the entry Claude itself calls the default is the model in force. */
function defaultModel(models: SdkModelInfo[]): string | undefined {
  return (models.find((model) => model.value === "default") ?? models[0])?.value;
}

/** Claude has no `off` or `minimal`; those wait for the clamp rather than being mistranslated. */
function sdkEffort(effort: EffortLevel | undefined): SdkEffortLevel | undefined {
  return effort === undefined || effort === "off" || effort === "minimal"
    ? undefined
    : (effort satisfies SdkEffortLevel);
}



function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

