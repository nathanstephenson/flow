import { Download, Folder, GitMerge, Info, Server, Users } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject, useLayoutEffect } from "react";

import type { IncomingAttachment } from "../../../src/protocol/attachments.ts";
import type { Capabilities, EffortLevel } from "../../../src/protocol/events.ts";
import type { Project } from "../../../src/protocol/projects.ts";
import { resolveDefaultBackend } from "../../../src/protocol/settings.ts";
import type { WorkflowExecutionView, WorkflowRuntimeStatus } from "../../../src/protocol/workflow-executions.ts";
import type { Json, WorkflowDefinition } from "../../../src/protocol/workflows.ts";
import { backendModelChoices } from "@client/model-choices.ts";
import { sessionLabel } from "@client/session-label.ts";
import { useAgentSessions, useCommand } from "@/agent-sessions.tsx";
import { useBranches } from "@/branches.ts";
import type { ComposerActions } from "@/composer-actions.ts";
import { NEW_AGENT_SESSION_DRAFT, type DraftStash } from "@/drafts.ts";
import { useHost } from "@/host.tsx";
import { useBackendModels } from "@/models.ts";
import { useScopeSkills } from "@/skills.ts";
import { preselectedModel } from "@/presentation/default-model.ts";
import {
  createCommandFor,
  eligibleWorkflows,
  validatedWorkflowInput,
  validatedWorkflowInputSchema,
} from "@/presentation/new-agent-session.ts";
import { groupProjects, type ProjectGroup } from "@/presentation/projects.ts";
import { workflowIssue } from "@/presentation/workflows.ts";
import { retainWorkflowLaunch } from "@/workflow-launch.ts";
import { Composer } from "@/components/composer.tsx";
import { ImportConversations, importSourceLabel, useImportableConversations } from "@/components/import-conversations.tsx";
import { ExpandableImage } from "@/components/expandable-image.tsx";
import { initialValue, ValueEditor } from "@/components/workflow-editors.tsx";
import { workflowApi, useWorkflowResource } from "@/components/workflow-api.ts";
import { BranchPicker, TurnStrip } from "@/components/turn-strip.tsx";
import { parentTargets, TargetItem, type Target } from "@/components/move-under-dialog.tsx";
import type { Chrome } from "@/store/contract.ts";
import { Button } from "@/components/ui/button.tsx";
import { Switch } from "@/components/ui/switch.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
  ComboboxTrigger,
  ComboboxValue,
} from "@/components/ui/combobox.tsx";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.tsx";
import { QUIET_TRIGGER } from "@/lib/quiet-trigger.ts";
import { cn } from "@/lib/utils.ts";

/**
 * Create an Agent Session for ordinary chat or launch a full Workflow Execution into one. The Chat
 * tab can also import one from a Claude Code conversation instead (ADR 0047).
 *
 * Scope and runtime choices live above/below the tab panels, so switching tabs cannot produce two
 * disagreeing launch forms. The Chat Draft is still owned by `Composer`; the workflow draft stays in
 * this mounted page and deliberately disappears on ordinary navigation.
 */
export function NewAgentSessionPage({
  initialBackend,
  drafts,
  onCreated,
}: {
  initialBackend?: string;
  drafts: DraftStash;
  onCreated: (sessionId: string, openWorkflows?: boolean) => void;
}) {
  const { config, refresh } = useHost();
  const run = useCommand();
  const [tab, setTab] = useState<"chat" | "workflow">("chat");
  const [mcpChoices, setMcpChoices] = useState<Record<string, boolean>>({});
  const mcpConnectionIds = (config.mcp ?? [])
    .filter((connection) => mcpChoices[connection.id] ?? connection.enabledByDefault)
    .map((connection) => connection.id);
  const projects = config.projectList ?? [];
  const uncurated = (config.projectCandidates ?? []).length;

  const [projectPath, setProjectPath] = useState<string | undefined>(() => drafts.scope());
  const [parentId, setParentId] = useState<string | undefined>(() => drafts.parent());
  const targets = parentTargets(useAgentSessions().sessions, undefined);
  const parent = targets.find((target) => target.session.id === parentId);
  const project = projects.find((candidate) => candidate.path === projectPath);
  const projectRoot = config.projects?.root ? config.scope : undefined;
  const readOnly = projectRoot !== undefined && projectPath === READ_ONLY_ROOT.path;
  const scope = readOnly ? projectRoot : project?.path;
  const isolation = config.filesystemIsolationStatus?.mode ?? config.filesystemIsolation ?? "none";
  const enforced = isolation === "bubblewrap" || (isolation === "sandbox" && config.sandboxSharing !== "shared");
  const [chosenBackend, setBackend] = useState<string | undefined>(initialBackend);
  const backend = chosenBackend ?? resolveDefaultBackend(config.backends, config.providers?.defaultBackend) ?? "";
  const [chosenModel, setChosenModel] = useState<string | undefined>();
  const [effort, setEffort] = useState<EffortLevel | undefined>();
  const [chosenPermissionMode, setPermissionMode] = useState<import("../../../src/protocol/events.ts").AgentPermissionMode | undefined>();
  const alwaysWorktree = config.worktrees?.always === true;
  const [chosenWorktree, setInWorktree] = useState(false);
  const [cutFrom, setCutFrom] = useState<string | undefined>();
  const [failure, setFailure] = useState<string | undefined>();
  const projectField = useRef<HTMLLabelElement | null>(null);
  const [creating, setCreating] = useState<Creating | undefined>();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const branches = useBranches(readOnly ? undefined : scope);
  useEffect(() => {
    if (config.git !== false) branches.load();
  }, [scope, config.git]);
  const listSkills = useScopeSkills(scope, backend);
  const repository = branches.list?.repository === true;
  const head = branches.list?.head;
  const checkedOut = head?.detached ? undefined : head?.name;
  const base = cutFrom ?? checkedOut ?? "";
  const inWorktree = alwaysWorktree || chosenWorktree;

  const { catalogue: models, refresh: refreshModels } = useBackendModels(config.backends);
  const backendModels = models.find((entry) => entry.backend === backend);
  const modelsLoading = !backendModels && config.backends.includes(backend);
  const modelChoices = useMemo(() => backendModelChoices(models), [models]);
  const model =
    backendModels?.models.find((candidate) => candidate.id === chosenModel) ??
    preselectedModel(models, config.providers?.defaults, backend);
  const discoveryProblem = modelsLoading
    ? "Checking model capabilities before starting agent work…"
    : backendModels?.problem
      ?? (!backendModels ? `Model capabilities for ${backend || "this backend"} are unavailable.`
        : !model ? `No confirmed model is available for ${backend}.` : undefined);
  const savedDefaultEffort = config.providers?.efforts?.[backend];
  const defaultLevels = model?.effortLevels ?? [];
  const invalidSavedDefault = effort === undefined && savedDefaultEffort !== undefined && !!model
    && (defaultLevels.length > 0 ? !defaultLevels.includes(savedDefaultEffort) : savedDefaultEffort !== "off");
  const defaultEffortProblem = invalidSavedDefault
    ? defaultLevels.length > 0
      ? `Saved Default Effort “${savedDefaultEffort}” is unsupported for ${model?.label ?? model?.id}. Select a supported Effort here or correct Provider Settings.`
      : `Saved Default Effort “${savedDefaultEffort}” is invalid because ${model?.label ?? model?.id} has no Effort control. Clear it in Provider Settings.`
    : undefined;
  const capabilityProblem = discoveryProblem ?? defaultEffortProblem;
  const problem = backend === ""
    ? { label: "No backend", detail: "This Session Host advertises no backend." }
    : capabilityProblem === undefined ? undefined
      : { label: modelsLoading ? "Checking models…" : discoveryProblem ? "Models unavailable" : "Saved Effort unsupported", detail: capabilityProblem };
  const command = createCommandFor({
    scope: scope ?? "",
    backend,
    modelId: model?.id,
    effort,
    ...(chosenPermissionMode ? { permissionMode: chosenPermissionMode } : {}),
    inWorktree,
    readOnly,
    repository,
    base,
  });
  const shownBranch = inWorktree ? (base === "" ? undefined : { name: base }) : head;

  const chrome = useMemo<Chrome>(
    () => ({
      status: "idle",
      backend,
      scope,
      capabilities: backendModels && !discoveryProblem
        ? ({
            providers: [],
            models: backendModels.models,
            compaction: false,
            fork: false,
            subagents: false,
            enquiries: false,
            permissions: false,
          } satisfies Capabilities)
        : undefined,
      model,
      effort,
      permissionMode: backend === "claude" || backend === "pi" ? chosenPermissionMode ?? config.providers?.permissionModes?.[backend] ?? (backend === "claude" ? "auto" : "always") : undefined,
      branch: shownBranch,
      worktree: undefined,
      contextUsage: undefined,
      endedReason: undefined,
      queueDepth: 0,
      activeSubagents: 0,
      activeBackgroundCalls: 0,
      asking: undefined,
      authorising: undefined,
      todoList: undefined,
      compacting: false,
      waitingForMcp: undefined,
      spoken: false,
      link: "live",
    }),
    [backend, backendModels, chosenPermissionMode, config.providers?.permissionModes, discoveryProblem, effort, model, scope, shownBranch],
  );

  const create = useCallback(async (): Promise<string | undefined> => {
    if (!command || capabilityProblem || !model) return;
    setFailure(undefined);
    const created = await run<string>({ ...command, mcpConnectionIds, ...(parent ? { parentId: parent.session.id } : {}) });
    if (!created) setFailure("The Session Host refused this. Check the Project and branch to cut from.");
    return created;
  }, [capabilityProblem, command, mcpConnectionIds, model, parent, run]);

  const send = useCallback(
    async (text: string, attachments: IncomingAttachment[]): Promise<unknown | undefined> => {
      setCreating({ text, attachments, ...originOf("[data-composer-input]") });
      const created = await create();
      if (!created) {
        setCreating(undefined);
        return;
      }
      const queued =
        text === "" && attachments.length === 0
          ? true
          : await run<{ queued?: boolean }>({
              type: "send",
              sessionId: created,
              text,
              ...(attachments.length ? { attachments } : {}),
              when: "after_turn",
            });
      if (queued === undefined) {
        setCreating(undefined);
        setFailure("The Agent Session was created, but the message was not sent. Your Draft is still here.");
        return;
      }
      drafts.write(NEW_AGENT_SESSION_DRAFT, { text: "", attachments: [] });
      if (mounted.current) onCreated(created);
      return queued;
    },
    [create, drafts, onCreated, run],
  );

  const actions = useMemo<ComposerActions>(
    () => ({
      send,
      setModel: (modelId, chosen) => {
        if (chosen !== undefined && chosen !== backend) {
          setBackend(chosen);
          setPermissionMode(undefined);
          setEffort(undefined);
          setChosenModel(modelId);
          return;
        }
        setChosenModel(modelId);
        const levels = backendModels?.models.find((candidate) => candidate.id === modelId)?.effortLevels ?? [];
        setEffort((current) => current && levels.includes(current) ? current : undefined);
      },
      setEffort,
      setPermissionMode,
      switchBranch: async (branch: string) => {
        if (inWorktree) {
          setCutFrom(branch);
          return true;
        }
        if (!scope) return false;
        const moved = await run({ type: "switch_scope_branch", scope, branch });
        if (moved !== undefined) branches.load();
        return moved !== undefined;
      },
      listSkills,
    }),
    [backend, backendModels, branches, inWorktree, listSkills, run, scope, send],
  );

  const definitions = useWorkflowResource<{ workflows: WorkflowDefinition[] }>("/api/workflows", 10_000);
  const availableWorkflows = useMemo(
    () => eligibleWorkflows(definitions.data?.workflows ?? [], backend, projectPath),
    [backend, definitions.data, projectPath],
  );
  const [workflowId, setWorkflowId] = useState("");
  const [workflowInput, setWorkflowInput] = useState<Json>({});
  const workflow = availableWorkflows.find((definition) => definition.id === workflowId);
  const workflowValidation = useMemo(() => {
    if (!workflow) return {};
    try {
      return { schema: validatedWorkflowInputSchema(workflow) };
    } catch (error) {
      return { issue: workflowIssue(error) };
    }
  }, [workflow]);

  useEffect(() => {
    if (workflowId && !availableWorkflows.some((definition) => definition.id === workflowId)) {
      setWorkflowId("");
      setWorkflowInput({});
    }
  }, [availableWorkflows, workflowId]);

  let validatedInput: Json | undefined;
  let inputIssue = "";
  if (workflowValidation.issue) {
    inputIssue = workflowValidation.issue;
  } else if (workflowValidation.schema) {
    try {
      validatedInput = validatedWorkflowInput(workflowValidation.schema, workflowInput);
    } catch (error) {
      inputIssue = workflowIssue(error);
    }
  }
  const needsCodeRuntime = workflow?.steps.some((step) => step.kind === "shell" || step.kind === "typescript") === true;
  const runtime = useWorkflowResource<WorkflowRuntimeStatus>(tab === "workflow" && needsCodeRuntime ? "/api/workflow-runtime" : undefined, 5_000);
  const runtimeIssue = needsCodeRuntime
    ? runtime.error || (runtime.data === undefined ? "Checking workflow runtime…" : runtime.data.available ? "" : runtime.data.error ?? "Workflow runtime is unavailable")
    : "";
  const [launching, setLaunching] = useState(false);
  const launchInFlight = useRef(false);

  const launchWorkflow = useCallback(async () => {
    if (launchInFlight.current || !workflow || validatedInput === undefined || inputIssue || runtimeIssue) return;
    launchInFlight.current = true;
    setLaunching(true);
    setFailure(undefined);
    setCreating({ text: workflow.name, attachments: [], ...originOf('[aria-label="Workflow"]') });
    const input = validatedInput;
    const launchId = crypto.randomUUID();
    try {
      const created = await create();
      if (!created) return;
      try {
        await workflowApi<WorkflowExecutionView>(
          `/api/sessions/${encodeURIComponent(created)}/workflows`,
          "POST",
          { workflowId: workflow.id, input, launchId, nameSession: true },
        );
      } catch (error) {
        retainWorkflowLaunch(created, {
          launchId,
          workflowId: workflow.id,
          input,
          error: workflowIssue(error),
        });
      }
      // Success opens monitoring; partial failure opens the same surface with a preserved retry.
      if (mounted.current) onCreated(created, true);
    } finally {
      launchInFlight.current = false;
      setLaunching(false);
      setCreating(undefined);
    }
  }, [create, inputIssue, onCreated, runtimeIssue, validatedInput, workflow]);

  useEffect(() => {
    if (scope === undefined) projectField.current?.querySelector("button")?.focus();
    else document.querySelector<HTMLElement>("[data-new-session] [data-composer-input]")?.focus();
  }, []);
  useEffect(() => {
    if (projectPath !== undefined) drafts.setScope(projectPath);
  }, [drafts, projectPath]);

  const imports = useImportableConversations(backend, backend === "" ? undefined : scope);
  const [importing, setImporting] = useState(false);
  const mcpChanged = (config.mcp ?? []).some((connection) => (mcpChoices[connection.id] ?? connection.enabledByDefault) !== connection.enabledByDefault);
  const importable = imports.conversations === null || !!imports.conversations?.length;
  const extras = targets.length === 0 && (config.mcp ?? []).length === 0 && !importable ? undefined : (
    <>
      {targets.length === 0 ? null : (
        <div className="flex items-center justify-between gap-3 pl-3.5 pr-1 text-sm">
          <span className="flex items-center gap-1.5"><Users aria-hidden className="size-4" />Parent</span>
          <ParentPicker targets={targets} parent={parent} onPick={setParentId} />
        </div>
      )}
      {(config.mcp ?? []).map((connection) => (
        <label key={connection.id} className="flex items-center justify-between gap-3 py-1 pl-3.5 pr-2.5 text-sm">
          <span className="flex min-w-0 items-center gap-1.5"><Server aria-hidden className="size-4 shrink-0" /><span className="truncate">{connection.name}</span></span>
          <Switch
            checked={mcpChoices[connection.id] ?? connection.enabledByDefault}
            onCheckedChange={(checked) => setMcpChoices((choices) => ({ ...choices, [connection.id]: checked }))}
          />
        </label>
      ))}
      {!importable ? null : (
        <Button type="button" variant="ghost" size="sm" className="justify-start" onClick={() => setImporting(true)}>
          <Download aria-hidden />
          Import from {importSourceLabel(backend)}…
        </Button>
      )}
    </>
  );
  const groups = groupProjects(projectRoot === undefined ? projects : [READ_ONLY_ROOT, ...projects]);
  const where = (fieldRef?: RefObject<HTMLLabelElement | null>) => (
    <>
      <ProjectPicker
        fieldRef={fieldRef}
        groups={groups}
        projects={projects}
        project={readOnly ? READ_ONLY_ROOT : project}
        onPick={(picked) => {
          setProjectPath(picked.path);
          setCutFrom(undefined);
          setInWorktree(false);
        }}
      />
      {chrome.branch ? <BranchPicker chrome={chrome} actions={actions} disabled={false} /> : null}
      {repository && config.git !== false && !alwaysWorktree ? (
        <Tooltip>
          <TooltipTrigger
            render={<Button variant="ghost" size="sm" className={cn(QUIET_TRIGGER, "px-1.5", inWorktree && "bg-accent text-foreground hover:bg-accent")} aria-pressed={inWorktree} />}
            onClick={() => setInWorktree(!inWorktree)}
          >
            <GitMerge aria-hidden className="size-3.5" />
            Worktree
          </TooltipTrigger>
          <TooltipContent className="max-w-sm">
            {inWorktree
              ? `Own checkout, cut from ${base || "the current branch"}. Removed when this Agent Session is reaped, if nothing is uncommitted.`
              : `Off: shares ${project?.name ?? "the Project"}'s checkout, so a branch change moves it for everyone there.`}
          </TooltipContent>
        </Tooltip>
      ) : null}
    </>
  );

  return (
    <div
      data-new-session=""
      className={cn("transcript-scroller relative flex min-h-0 flex-col overflow-y-auto", creating !== undefined && "overflow-hidden")}
    >
      {creating !== undefined ? <CreatingAgentSession {...creating} /> : null}
      <div
        inert={creating !== undefined}
        className={cn(
          "m-auto flex w-full max-w-2xl flex-col gap-5 px-4 py-12 sm:px-6",
          creating !== undefined && "animate-out fade-out-0 fill-mode-forwards",
        )}
      >
        <h1 className="text-center text-lg font-medium">New Agent Session</h1>
        <Tabs
          value={tab}
          onValueChange={(value) => {
            if (value === "chat" || value === "workflow") setTab(value);
          }}
          className="contents"
        >
          <TabsList aria-label="New Agent Session mode" className="mx-auto">
            {(["chat", "workflow"] as const).map((mode) => (
              <TabsTrigger key={mode} value={mode} className="px-3">
                {mode === "chat" ? "Chat" : "Workflow"}
              </TabsTrigger>
            ))}
          </TabsList>

          {projects.length === 0 && projectRoot === undefined ? (
            <>
              <TabsContent value="chat">
                <NoProjects uncurated={uncurated} />
              </TabsContent>
              <TabsContent value="workflow">
                <NoProjects uncurated={uncurated} />
              </TabsContent>
            </>
          ) : (
            <>
              {readOnly && !enforced ? (
                <p className="text-center text-xs text-muted-foreground" role="note">
                  Isolation cannot enforce read-only here. Flow removes write tools, but this is not a boundary.
                </p>
              ) : null}
              {problem ? (
                <div className="flex items-center justify-center gap-1 text-xs text-muted-foreground" role="status">
                  <Tooltip>
                    <TooltipTrigger className="flex items-center gap-1.5 rounded-md px-1 py-0.5 hover:text-foreground">
                      <Info aria-hidden className="size-3.5" />
                      {problem.label}
                    </TooltipTrigger>
                    <TooltipContent className="max-w-sm [overflow-wrap:anywhere]">{problem.detail}</TooltipContent>
                  </Tooltip>
                  {!modelsLoading && discoveryProblem ? (
                    <Button size="sm" variant="ghost" onClick={() => void refreshModels(backend)}>Check again</Button>
                  ) : null}
                </div>
              ) : null}
              <div className="grid">
                <TabsContent value="chat" keepMounted hidden={false} className="col-start-1 row-start-1 grid content-start gap-3 data-hidden:invisible">
                  <Composer
                    id={NEW_AGENT_SESSION_DRAFT}
                    chrome={chrome}
                    actions={actions}
                    floating={false}
                    unavailable={problem?.label ?? (scope === undefined ? "Choose a Project to start" : undefined)}
                    placeholder="Describe a task"
                    controls={{ branches: false, modelChoices }}
                    footer={where(projectField)}
                    extras={extras}
                    extrasChanged={parent !== undefined || mcpChanged}
                    drafts={drafts}
                    authorisingSummary={undefined}
                  />
                  {imports.conversations === undefined ? null : (
                    <ImportConversations
                      backend={backend}
                      scope={scope}
                      projectName={project?.name}
                      conversations={imports.conversations}
                      onRetry={imports.retry}
                      open={importing}
                      onOpenChange={setImporting}
                      onImported={(id) => onCreated(id)}
                    />
                  )}
                </TabsContent>
                <TabsContent value="workflow" keepMounted hidden={false} className="col-start-1 row-start-1 grid content-start gap-3 data-hidden:invisible">
                  {definitions.error ? (
                    <p role="alert" className="text-sm text-destructive">Could not load workflows: {definitions.error}</p>
                  ) : definitions.data === undefined ? (
                    <p className="text-sm text-muted-foreground">Loading compatible workflows…</p>
                  ) : availableWorkflows.length === 0 ? (
                    <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
                      No global or {project?.name} workflows use Backend Adapter {backend}.
                    </p>
                  ) : (
                    <>
                      <label className="grid gap-1.5">
                        <span className="text-sm font-medium">Workflow</span>
                        <Select
                          value={workflowId}
                          onValueChange={(value) => {
                            if (value === null) return;
                            const selected = availableWorkflows.find((definition) => definition.id === value);
                            setWorkflowId(value);
                            setWorkflowInput(selected ? initialValue(selected.inputSchema) : {});
                          }}
                        >
                          <SelectTrigger className="w-full" aria-label="Workflow">
                            <SelectValue>{workflow?.name ?? "Select a workflow"}</SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="">Select a workflow</SelectItem>
                            {availableWorkflows.map((definition) => (
                              <SelectItem key={definition.id} value={definition.id}>
                                {definition.name}{definition.projectId === undefined ? " · Global" : ""}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </label>
                      {workflow ? (
                        <div className="grid gap-4">
                          <fieldset className="grid gap-3 rounded-lg border p-3">
                            <legend className="px-1 text-sm font-medium">Inputs</legend>
                            <ValueEditor schema={workflow.inputSchema} value={workflowInput} onChange={setWorkflowInput} />
                          </fieldset>
                          {(inputIssue || runtimeIssue) && (
                            <p role="alert" className="text-xs text-destructive">{inputIssue || runtimeIssue}</p>
                          )}
                          <Button
                            className="justify-self-start"
                            disabled={launching || !command || validatedInput === undefined || !!inputIssue || !!runtimeIssue || !!capabilityProblem}
                            onClick={() => void launchWorkflow()}
                          >
                            {launching ? "Starting workflow…" : "Create Agent Session and start"}
                          </Button>
                        </div>
                      ) : null}
                    </>
                  )}
                  <div className="overflow-hidden rounded-xl border bg-background">
                    <TurnStrip chrome={chrome} actions={actions} permissions={false} branches={false} modelChoices={modelChoices} />
                    <div className="flex flex-wrap items-center gap-1 border-t border-border/40 bg-muted/40 px-2 py-1">{where()}</div>
                  </div>
                </TabsContent>
              </div>

              {failure ? <p className="text-xs text-destructive">{failure}</p> : null}
            </>
          )}
        </Tabs>
      </div>
    </div>
  );
}

const READ_ONLY_ROOT: Project = { path: "read-only-project-root", name: "<chat>" };

export function ProjectPicker({
  fieldRef,
  groups,
  projects,
  project,
  onPick,
}: {
  fieldRef?: RefObject<HTMLLabelElement | null>;
  groups: ProjectGroup[];
  projects: Project[];
  project: Project | undefined;
  onPick: (project: Project) => void;
}) {
  return (
    <label ref={fieldRef} className="flex">
      <Combobox
        items={groups}
        value={project ?? null}
        isItemEqualToValue={(left: Project, right: Project) => left.path === right.path}
        itemToStringLabel={projectLabel}
        itemToStringValue={(candidate: Project) => candidate.path}
        onValueChange={(value) => {
          const picked = value as Project | null;
          if (picked) onPick(picked);
        }}
      >
        <ComboboxTrigger aria-label="Project" render={<Button variant="ghost" size="sm" className={cn(QUIET_TRIGGER, "w-auto")} />}>
          <Folder aria-hidden className="size-3.5" />
          <ComboboxValue>
            {(picked: Project | null) => picked === null
              ? <span className="text-muted-foreground">Choose a Project</span>
              : <span className="font-mono text-xs">{projectLabel(picked)}</span>}
          </ComboboxValue>
        </ComboboxTrigger>
        <ComboboxContent>
          <ComboboxInput showTrigger={false} placeholder={`Filter ${projects.length} ${projects.length === 1 ? "Project" : "Projects"}`} />
          <ComboboxList>
            {(group: ProjectGroup) => (
              <ComboboxGroup key={group.group ?? ""} items={group.items}>
                {group.group === undefined ? null : <ComboboxLabel>{group.group}</ComboboxLabel>}
                <ComboboxCollection>
                  {(candidate: Project) => (
                    <ComboboxItem key={candidate.path} value={candidate}>
                      <span className="font-mono text-xs">{candidate.name}</span>
                    </ComboboxItem>
                  )}
                </ComboboxCollection>
              </ComboboxGroup>
            )}
          </ComboboxList>
          <ComboboxEmpty>No Project matches.</ComboboxEmpty>
        </ComboboxContent>
      </Combobox>
    </label>
  );
}

type ParentChoice = Target | "none";

const choiceId = (choice: ParentChoice) => (choice === "none" ? "" : choice.session.id);

function ParentPicker({
  targets,
  parent,
  onPick,
}: {
  targets: Target[];
  parent: Target | undefined;
  onPick: (parentId: string | undefined) => void;
}) {
  return (
    <Combobox
      items={["none", ...targets]}
      value={parent ?? "none"}
      isItemEqualToValue={(left: ParentChoice, right: ParentChoice) => choiceId(left) === choiceId(right)}
      itemToStringLabel={(choice: ParentChoice) => (choice === "none" ? "None" : sessionLabel(choice.session))}
      itemToStringValue={choiceId}
      onValueChange={(value) => {
        const picked = value as ParentChoice | null;
        if (picked) onPick(picked === "none" ? undefined : picked.session.id);
      }}
    >
      <ComboboxTrigger aria-label="Parent Agent Session" render={<Button variant="ghost" size="sm" className={cn(QUIET_TRIGGER, "w-auto")} />}>
        <ComboboxValue>
          {(picked: ParentChoice | null) => picked === null || picked === "none"
            ? "No parent"
            : <span className="max-w-48 truncate">Parent: {sessionLabel(picked.session)}</span>}
        </ComboboxValue>
      </ComboboxTrigger>
      <ComboboxContent className="w-96">
        <ComboboxInput showTrigger={false} placeholder="Filter Agent Sessions" />
        <ComboboxList>
          {(choice: ParentChoice) => choice === "none"
            ? <ComboboxItem key="none" value="none">None</ComboboxItem>
            : <TargetItem key={choice.session.id} target={choice} />}
        </ComboboxList>
        <ComboboxEmpty>No Agent Session matches.</ComboboxEmpty>
      </ComboboxContent>
    </Combobox>
  );
}

const SMOKE_PUFFS: [x: number, y: number, turn: number, duration: number, delay: number][] = [
  [70, -12, 10, 5.3, -0.4],
  [38, 58, 75, 6.1, -2.2],
  [-30, 64, 140, 4.7, -3.9],
  [-72, 8, 200, 5.9, -1.3],
  [-44, -56, 260, 6.7, -4.8],
  [22, -70, 320, 5.1, -2.9],
  [60, 40, 40, 7.3, -5.6],
  [-62, -30, 170, 6.4, -0.9],
];

export type Creating = { text: string; attachments: IncomingAttachment[]; from: DOMRect | undefined; scrolled: number };

function originOf(selector: string): Pick<Creating, "from" | "scrolled"> {
  return {
    from: document.querySelector(`[data-new-session] ${selector}`)?.getBoundingClientRect(),
    scrolled: document.querySelector("[data-new-session]")?.scrollTop ?? 0,
  };
}

export function CreatingAgentSession({ text, attachments, from, scrolled }: Creating) {
  const message = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const to = (card.current ?? message.current)?.getBoundingClientRect();
    if (!from || !to || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    message.current?.animate(
      [{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, { transform: "none" }],
      { duration: 400, easing: "cubic-bezier(0.2, 0, 0, 1)" },
    );
  }, []);
  return (
    <div role="status" className="absolute inset-x-0 h-full" style={{ top: scrolled }}>
      <div className="absolute top-1/2 left-1/2 flex -translate-1/2 animate-in flex-col items-center duration-500 fade-in-0">
        <div className="creating-smoke size-48" aria-hidden>
          {SMOKE_PUFFS.map(([x, y, turn, duration, delay], index) => (
            <span
              key={index}
              style={{ "--x": `${x}px`, "--y": `${y}px`, "--turn": `${turn}deg`, "--duration": `${duration}s`, "--delay": `${delay}s` } as CSSProperties}
            />
          ))}
        </div>
        <span className="-mt-4 text-sm text-muted-foreground">Creating Agent Session…</span>
      </div>
      <div className="absolute inset-x-0 bottom-0 flex h-1/2 items-center justify-center">
        <div ref={message} className="flex w-full max-w-2xl flex-col gap-2 px-4 sm:px-6">
          {attachments.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {attachments.map((attachment, index) => (
                <ExpandableImage
                  key={index}
                  src={`data:${attachment.mediaType};base64,${attachment.data}`}
                  alt=""
                  className="size-14 rounded-md border border-border object-cover"
                />
              ))}
            </div>
          ) : null}
          {text === "" ? null : (
            <p ref={card} className="line-clamp-6 rounded-xl border bg-muted/40 px-4 py-3 text-sm whitespace-pre-wrap">{text}</p>
          )}
        </div>
      </div>
    </div>
  );
}

function NoProjects({ uncurated }: { uncurated: number }) {
  return (
    <p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
      No Projects yet. {uncurated > 0 ? (
        <>{uncurated} {uncurated === 1 ? "repository was" : "repositories were"} found beneath the Project Root — opt in under Settings → Projects to start an Agent Session in one.</>
      ) : (
        <>Add one under Settings → Projects to start an Agent Session in it.</>
      )}
    </p>
  );
}

function projectLabel(project: Project): string {
  return project.group === undefined ? project.name : `${project.group}/${project.name}`;
}
