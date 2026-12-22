import { ChevronLeft, Plus } from "lucide-react";
import { Panel } from "@xyflow/react";
import { useEffect, useRef, useState } from "react";
import { useHost } from "../host.tsx";
import { resolveDefaultBackend } from "../../../src/protocol/settings.ts";
import { effortForWorkflowModelSelection, normalizeNoControlEffort } from "../../../src/client/workflow-effort.ts";
import { cleanLoopSettings } from "../presentation/workflow-loops.ts";
import { workflowIssue, nextStepName } from "../presentation/workflows.ts";
import { editorWorkflowLabel, editorWorkflows } from "../presentation/workflow-builders.ts";
import type { LiveWorkflowBuilder } from "../../../src/protocol/workflow-builder.ts";
import type { WorkflowRuntimeStatus } from "../../../src/protocol/workflow-executions.ts";
import type {
  WorkflowDefinition,
  WorkflowStep,
  VisualSchema,
} from "../../../src/protocol/workflows.ts";
import { validateDefinition } from "../../../src/workflows/graph.ts";
import { toTypeScript } from "../../../src/workflows/schema.ts";
import { useModelCatalogue } from "../models.ts";
import { clearWorkflowRepair, pendingWorkflowRepair } from "../workflow-repair.ts";
import { WorkflowGraph } from "./workflow-graph.tsx";
import { WorkflowBuilder } from "./workflow-builder.tsx";
import { SchemaEditor } from "./workflow-editors.tsx";
import { workflowApi, useWorkflowResource } from "./workflow-api.ts";
import { ConditionEditor } from "./workflow-condition.tsx";
import { WorkflowCode } from "./workflow-code.tsx";
import { MappingEditor } from "./workflow-mapping.tsx";
import { McpStepEditor } from "./workflow-mcp.tsx";
import { WorkflowCallEditor } from "./workflow-call.tsx";
import { WorkflowInstructions } from "./workflow-instructions.tsx";
import { StepTest } from "./workflow-test.tsx";
import { CommitInput, SettingsRow, SettingsRows, useSaveSettings } from "./settings-parts.tsx";
import { ModelPicker } from "./model-picker.tsx";
import { ConfiguredEffortSelect } from "./effort-select.tsx";
import { Button } from "./ui/button.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs.tsx";
import { useIsMobile } from "../lib/use-mobile.ts";
import { Input } from "./ui/input.tsx";
import { Textarea } from "./ui/textarea.tsx";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select.tsx";
import "./workflows.css";

export default function WorkflowsSettings() {
  const list = useWorkflowResource<{ workflows: WorkflowDefinition[] }>(
    "/api/workflows",
  );
  const builders = useWorkflowResource<{ builders: LiveWorkflowBuilder[] }>("/api/workflow-builders", 1000);
  const [closedBuilders, setClosedBuilders] = useState<string[]>([]);
  const workflows = editorWorkflows(list.data?.workflows ?? [], (builders.data?.builders ?? []).filter((builder) => !closedBuilders.includes(builder.id)));
  const secrets = useWorkflowResource<{ names: string[] }>("/api/secrets");
  const runtime = useWorkflowResource<WorkflowRuntimeStatus>("/api/workflow-runtime");
  const { save } = useSaveSettings();
  const { catalogue, loading: catalogueLoading, problem: catalogueProblem, refresh: refreshCatalogue } = useModelCatalogue();
  const { config } = useHost();
  const mutation = useRef(false);
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<"step" | "builder">("step");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [builderEpoch, setBuilderEpoch] = useState(0);
  const [definition, setDefinition] = useState<WorkflowDefinition>();
  const [selected, select] = useState("");
  const [workspaceView, setWorkspaceView] = useState<"graph" | "inspector">("graph");
  const mobile = useIsMobile();
  const selectStep = (id: string) => {
    select(id);
    if (id) setPanel("step");
    if (mobile) setWorkspaceView(id ? "inspector" : "graph");
  };
  const [message, setMessage] = useState("");
  const [secretName, setSecretName] = useState("");
  const referenceSecret = secrets.data?.names.includes(secretName)
    ? secretName
    : (secrets.data?.names[0] ?? "");
  let invalid = "";
  let types = "";
  try {
    if (definition) {
      const graph = validateDefinition(definition);
      if (
        selected &&
        graph.inputSchemas.has(selected) &&
        graph.outputSchemas.has(selected)
      )
        types = `type Input = ${toTypeScript(graph.inputSchemas.get(selected)!)};\ntype Output = ${toTypeScript(graph.outputSchemas.get(selected)!)};\ntype Secrets = { ${Object.keys(
          definition.steps.find((s) => s.id === selected)?.secrets ?? {},
        )
          .map((k) => `${JSON.stringify(k)}: string`)
          .join("; ")} };`;
    }
  } catch (e) {
    invalid = workflowIssue(e);
  }
  useEffect(() => {
    if (!catalogue) return;
    setDefinition((current) => normalizeNoControlEffort(current, catalogue));
  }, [catalogue, definition?.id]);
  useEffect(() => {
    const repair = pendingWorkflowRepair();
    if (!repair || !list.data || !builders.data) return;
    const failed = workflows.find((workflow) => workflow.definition.id === repair.workflowId)?.definition;
    if (!failed) {
      clearWorkflowRepair();
      setMessage("The Workflow Definition of this schedule is not saved.");
      return;
    }
    setDefinition(normalizeNoControlEffort(failed, catalogue));
    setPanel("builder");
    setWorkspaceView("inspector");
  }, [list.data, builders.data]);
  const step = definition?.steps.find((s) => s.id === selected);
  const liveBuilder = workflows.find((workflow) => workflow.definition.id === definition?.id)?.builder;
  const listing = catalogue?.find((b) => b.backend === definition?.backend);
  const selectedModel =
    step?.kind === "agent"
      ? listing?.models.find((m) => m.id === step.model)
      : undefined;
  const confirmedLevels = selectedModel?.effortLevels ?? [];
  const effortDiscoveryProblem = catalogueLoading
    ? "Checking model Effort support…"
    : catalogueProblem ?? listing?.problem
      ?? (!listing ? "Model capability discovery is unavailable." : !selectedModel ? "Select an available model to confirm Effort support." : undefined);
  const noEffortControl = !!selectedModel && confirmedLevels.length === 0;
  const invalidStepEffort = !!selectedModel && confirmedLevels.length > 0 && !confirmedLevels.includes(step?.kind === "agent" ? step.effort : "off");
  const modelIssue = step?.kind !== "agent"
    ? ""
    : effortDiscoveryProblem
      ?? (invalidStepEffort
        ? `Effort “${step.effort}” is unsupported for ${selectedModel?.label ?? selectedModel?.id}. Choose a confirmed level before execution.`
        : "");
  const update = (s: WorkflowStep) => {
    if (definition)
      setDefinition({
        ...definition,
        steps: definition.steps.map((old) => (old.id === s.id ? s : old)),
      });
  };
  const perform = async (action: () => Promise<unknown>) => {
    if (mutation.current) return;
    mutation.current = true;
    setBusy(true);
    try {
      await action();
      setMessage("Saved");
    } catch (e) {
      setMessage(workflowIssue(e));
    } finally {
      mutation.current = false;
      setBusy(false);
    }
  };
  const add = (kind: WorkflowStep["kind"]) => {
    if (!definition) return;
    const id = crypto.randomUUID();
    const base = { id, name: nextStepName(definition, kind) };
    const outputSchema: VisualSchema = { type: "object", fields: {} };
    const next: WorkflowStep =
      kind === "agent"
        ? {
            ...base,
            kind,
            instructions: "",
            model: "",
            // `off` is an internal placeholder until the first model selection supplies a
            // confirmed default. Never present an unverified medium as valid.
            effort: "off",
            outputSchema,
          }
        : kind === "shell"
          ? { ...base, kind, command: "" }
          : kind === "typescript"
            ? { ...base, kind, code: "return {};", outputSchema }
            : kind === "branch"
              ? { ...base, kind, condition: { operator: "truthy", path: [] } }
              : kind === "workflow" ? { ...base, kind, workflowId: "unselected", contract: { inputSchema: outputSchema as WorkflowDefinition["inputSchema"], outputSchema } }
              : kind === "mcp" ? { ...base, kind, tool: { connectionId: "unselected", connectionName: "", identity: "0".repeat(64), serverIdentity: "0".repeat(64), toolName: "unselected", inputSchema: { type: "object" } }, mapping: { kind: "template", template: { kind: "object", fields: {} } } } : { ...base, kind };
    setDefinition({ ...definition, steps: [...definition.steps, next] });
    selectStep(id);
  };
  return (
    <section className="flex flex-col gap-3">
      <p className="text-sm"><a className="underline" href="#/schedules">Manage scheduled and repeating workflows</a></p>
      <SettingsRows>
        <SettingsRow
          label="Node path"
          hint={
            runtime.error ||
            (runtime.data
              ? runtime.data.available
                ? "Code runtime available"
                : (runtime.data.error ?? "Code runtime unavailable")
              : "Checking runtime")
          }
          info={
            <>
              <p>Shell and TypeScript steps run on this machine. They use the filesystem isolation set in Permissions.</p>
              <p>With isolation off, code can change files outside the Scope and read host credentials.</p>
              <p>New Workflow Executions use the current setting. Running work keeps its starting mode.</p>
            </>
          }
        >
          <CommitInput
            aria-label="Node path"
            placeholder="Auto (PATH)"
            className="w-64 font-mono text-xs"
            value={runtime.data?.nodePath ?? ""}
            onCommit={(nodePath) => void save({ workflowRuntime: { nodePath } }, "Node path saved")}
          />
        </SettingsRow>
      </SettingsRows>
      <div className="workflow-editor text-sm">
        <div className="workflow-header">
          <Select
            value={definition?.id ?? ""}
            onValueChange={(value) => {
              const next = workflows.find((workflow) => workflow.definition.id === value);
              setPanel(next?.builder ? "builder" : "step");
              setSettingsOpen(false);
              setDefinition(normalizeNoControlEffort(next?.definition, catalogue));
              select("");
              setWorkspaceView("graph");
            }}
          >
            <SelectTrigger
              aria-label="Workflow definition"
              className="min-w-40 flex-1 sm:max-w-sm"
            >
              <SelectValue>{definition?.name ?? "Select workflow"}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="">Select workflow</SelectItem>
              {workflows.map((workflow) => (
                <SelectItem key={workflow.definition.id} value={workflow.definition.id}>
                  {editorWorkflowLabel(workflow)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setPanel("step");
              setSettingsOpen(true);
              setDefinition({
                version: 1,
                id: crypto.randomUUID(),
                name: "New workflow",
                backend:
                  resolveDefaultBackend(
                    config.backends,
                    config.providers?.defaultBackend,
                  ) ?? "",
                permission: "auto-accept",
                inputSchema: { type: "object", fields: {} },
                steps: [],
                edges: [],
              });
              select("");
              setWorkspaceView("graph");
            }}
          >
            New workflow
          </Button>
          {definition && (
            <>
              {mobile && (
                <div className="flex gap-2" role="group" aria-label="Workflow view">
                  <Button size="sm" variant={workspaceView === "graph" ? "secondary" : "ghost"} aria-pressed={workspaceView === "graph"} onClick={() => setWorkspaceView("graph")}>
                    Graph
                  </Button>
                  <Button size="sm" variant={workspaceView === "inspector" ? "secondary" : "ghost"} aria-pressed={workspaceView === "inspector"} onClick={() => setWorkspaceView("inspector")}>
                    Panel
                  </Button>
                </div>
              )}
              <div className="ml-auto flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="destructive"
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    await workflowApi(
                      `/api/workflows/${definition.id}`,
                      "DELETE",
                    );
                    if (liveBuilder) {
                      await workflowApi(`/api/workflow-builders/${liveBuilder.id}`, "DELETE");
                      setClosedBuilders((closed) => [...closed, liveBuilder.id]);
                    }
                    setDefinition((current) =>
                      current?.id === definition.id ? undefined : current,
                    );
                  })
                }
              >
                Delete definition
              </Button>
              <Button
                size="sm"
                disabled={!!invalid || busy}
                onClick={() =>
                  void perform(() =>
                    workflowApi(
                      `/api/workflows/${definition.id}`,
                      "PUT",
                      definition,
                    ),
                  )
                }
              >
                Save workflow
              </Button>
              </div>
            </>
          )}
        </div>
        {(list.error || message) && (
          <p className="text-xs text-muted-foreground" role="status">
            {list.error || message}
          </p>
        )}
        {definition && (
          <>
            <details className="rounded-lg border p-3" open={settingsOpen} onToggle={(event) => setSettingsOpen(event.currentTarget.open)}>
              <summary className="cursor-pointer text-sm font-medium">Definition settings</summary>
              <div className="mt-3 grid gap-3">
            <div className="workflow-metadata">
              <label className="flex flex-col gap-1">
                <span className="text-sm font-medium">Name</span>
                <Input
                  value={definition.name}
                  onChange={(e) =>
                    setDefinition({ ...definition, name: e.target.value })
                  }
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-sm font-medium">Backend Adapter</span>
                <Select
                  value={definition.backend}
                  onValueChange={(value) => {
                    if (value !== null)
                      setDefinition(normalizeNoControlEffort({ ...definition, backend: value }, catalogue));
                  }}
                >
                  <SelectTrigger
                    className="w-full"
                    aria-label="Backend Adapter"
                  >
                    <SelectValue>
                      {definition.backend || "Select backend"}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {!config.backends.includes(definition.backend) && (
                      <SelectItem value={definition.backend}>
                        {definition.backend || "Select backend"}
                      </SelectItem>
                    )}
                    {config.backends.map((b) => (
                      <SelectItem key={b} value={b}>
                        {b}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-sm font-medium">Project</span>
                <Select
                  value={definition.projectId ?? ""}
                  onValueChange={(value) => {
                    const d = { ...definition };
                    if (value) d.projectId = value;
                    else delete d.projectId;
                    setDefinition(d);
                  }}
                >
                  <SelectTrigger className="w-full" aria-label="Project">
                    <SelectValue>
                      {definition.projectId ?? "Machine-wide"}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="">Machine-wide</SelectItem>
                    {definition.projectId &&
                      !config.projectList?.some(
                        (p) => p.path === definition.projectId,
                      ) && (
                        <SelectItem value={definition.projectId}>
                          {definition.projectId}
                        </SelectItem>
                      )}
                    {config.projectList?.map((p) => (
                      <SelectItem key={p.path} value={p.path}>
                        {p.path}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-sm font-medium">Permission</span>
                <Select
                  value={definition.permission ?? "auto-accept"}
                  onValueChange={(value) => {
                    if (value === "ask" || value === "auto-accept")
                      setDefinition({ ...definition, permission: value });
                  }}
                >
                  <SelectTrigger
                    className="w-full"
                    aria-label="Workflow permission"
                  >
                    <SelectValue>
                      {definition.permission === "ask" ? "Ask" : "Auto-accept"}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto-accept">Auto-accept</SelectItem>
                    <SelectItem value="ask">Ask</SelectItem>
                  </SelectContent>
                </Select>
              </label>
            </div>
            <details className="workflow-input-schema rounded-lg border p-3">
              <summary className="cursor-pointer text-sm font-medium">
                Workflow input schema
              </summary>
              <p className="my-3 text-xs text-muted-foreground">
                Project restrictions include Worktrees. Auto-accept does not
                answer Enquiries. Steps share parent files.
              </p>
              <SchemaEditor
                root
                schema={definition.inputSchema}
                onChange={(s) =>
                  setDefinition({
                    ...definition,
                    inputSchema: s as WorkflowDefinition["inputSchema"],
                  })
                }
              />
            </details>
              </div>
            </details>
            {invalid && (
              <p className="text-xs text-destructive" role="alert">
                {invalid}
              </p>
            )}
            <div className="workflow-workspace" data-mobile-view={mobile ? workspaceView : "desktop"}>
              <WorkflowGraph
                definition={definition}
                onChange={(next) => {
                  setDefinition(next);
                  if (selected && !next.steps.some((candidate) => candidate.id === selected)) {
                    select("");
                    setWorkspaceView("graph");
                  }
                }}
                onSelect={selectStep}
                selectedStepId={selected}
              >
                <Panel position="top-left">
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button size="icon" variant="outline" aria-label="Add step" title="Add step">
                          <Plus aria-hidden />
                        </Button>
                      }
                    />
                    <DropdownMenuContent align="start" className="min-w-40">
                      {(["agent", "mcp", "shell", "typescript", "branch", "join", "workflow"] as const).map((kind) => (
                        <DropdownMenuItem key={kind} onClick={() => add(kind)}>
                          {kind === "typescript" ? "TypeScript" : kind === "mcp" ? "MCP" : kind[0]!.toUpperCase() + kind.slice(1)}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </Panel>
              </WorkflowGraph>
              <Tabs value={panel} onValueChange={(value) => setPanel(value as "step" | "builder")} className="workflow-side">
                <TabsList aria-label="Workflow side panel" className="flex w-full min-w-0">
                  <TabsTrigger value="step" className="min-w-0 flex-1 shrink px-2">Step</TabsTrigger>
                  <TabsTrigger value="builder" className="min-w-0 flex-1 shrink gap-1.5 px-2">
                    Builder agent
                    {liveBuilder && <span role="img" aria-label="Builder conversation open" className="size-1.5 rounded-full bg-status-active" />}
                  </TabsTrigger>
                </TabsList>
                <TabsContent value="step" keepMounted className="workflow-side__panel">
              {step && (
                <aside className="workflow-inspector grid gap-3 rounded-lg border p-4">
                  {mobile ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="min-h-10 justify-self-start"
                      onClick={() => setWorkspaceView("graph")}
                    >
                      <ChevronLeft aria-hidden data-icon="inline-start" />
                      Back to workflow graph
                    </Button>
                  ) : null}
                  <h3 className="text-sm font-semibold">Selected step</h3>
                  <label className="flex flex-col gap-1">
                    <span className="text-sm font-medium">Name</span>
                    <Input
                      value={step.name}
                      onChange={(e) =>
                        update({ ...step, name: e.target.value })
                      }
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-sm font-medium">Permission</span>
                    <Select
                      value={step.permission ?? ""}
                      onValueChange={(value) => {
                        const s = { ...step };
                        if (value === "ask" || value === "auto-accept")
                          s.permission = value;
                        else delete s.permission;
                        update(s);
                      }}
                    >
                      <SelectTrigger
                        className="w-full"
                        aria-label="Step permission"
                      >
                        <SelectValue>
                          {step.permission
                            ? step.permission === "ask"
                              ? "Ask"
                              : "Auto-accept"
                            : `Inherit (${definition.permission ?? "auto-accept"})`}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="">
                          Inherit ({definition.permission ?? "auto-accept"})
                        </SelectItem>
                        <SelectItem value="ask">Ask</SelectItem>
                        <SelectItem value="auto-accept">Auto-accept</SelectItem>
                      </SelectContent>
                    </Select>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-sm font-medium">
                      Timeout override (milliseconds)
                    </span>
                    <Input
                      type="number"
                      min="1"
                      value={step.timeoutMs ?? ""}
                      onChange={(e) => {
                        const s = { ...step };
                        if (e.target.value)
                          s.timeoutMs = Number(e.target.value);
                        else delete s.timeoutMs;
                        update(s);
                      }}
                    />
                  </label>
                  {step.kind === "agent" && (
                    <>
                      {modelIssue && (
                        <div className="flex items-center gap-2">
                          <p
                            className={invalidStepEffort ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
                            role={invalidStepEffort ? "alert" : "status"}
                          >
                            {modelIssue}
                          </p>
                          {(catalogueProblem || listing?.problem) ? (
                            <Button size="sm" variant="ghost" disabled={catalogueLoading} onClick={() => void refreshCatalogue()}>
                              Check again
                            </Button>
                          ) : null}
                        </div>
                      )}
                      <div className="flex flex-col gap-1">
                        <span className="text-sm font-medium">Model</span>
                        <ModelPicker
                          models={[
                            ...(!selectedModel
                              ? [
                                  {
                                    id: step.model,
                                    label: step.model || "Select model",
                                  },
                                ]
                              : []),
                            ...(listing?.models ?? []),
                          ]}
                          model={
                            selectedModel ?? {
                              id: step.model,
                              label: step.model || "Select model",
                            }
                          }
                          onSelect={(modelId) => {
                            const nextModel = listing?.models.find((candidate) => candidate.id === modelId);
                            if (!nextModel) return;
                            const effort = effortForWorkflowModelSelection(step.model, step.effort, nextModel);
                            update({ ...step, model: modelId, effort });
                          }}
                        />
                      </div>
                      {noEffortControl ? (
                        <p className="text-xs text-muted-foreground" role="status">
                          This model has no Effort control. The workflow uses internal off.
                        </p>
                      ) : (
                        <label className="flex flex-col gap-1">
                          <span className="text-sm font-medium">Effort</span>
                          <ConfiguredEffortSelect
                            value={step.effort}
                            levels={confirmedLevels}
                            ariaLabel="Effort"
                            disabled={!!effortDiscoveryProblem}
                            onChange={(effort) => {
                              if (effort) update({ ...step, effort });
                            }}
                          />
                        </label>
                      )}
                      <WorkflowInstructions
                        value={step.instructions}
                        project={definition.projectId}
                        backend={definition.backend}
                        onChange={(instructions) =>
                          update({ ...step, instructions })
                        }
                      />
                    </>
                  )}
                  {step.kind === "mcp" && <McpStepEditor key={step.id} definition={definition} step={step} onChange={update} />}
                  {step.kind === "workflow" && <WorkflowCallEditor key={step.id} definition={definition} step={step} onChange={update} />}
                  {step.kind === "shell" && (
                    <>
                      <label className="flex flex-col gap-1">
                        <span className="text-sm font-medium">
                          Shell command
                        </span>
                        <Textarea
                          className="font-mono"
                          spellCheck={false}
                          value={step.command}
                          onChange={(e) =>
                            update({ ...step, command: e.target.value })
                          }
                        />
                      </label>
                      <p className="text-xs text-muted-foreground">
                        Input is JSON in $OUTPUT. Default timeout: 60 seconds.
                      </p>
                      <label className="flex flex-col gap-1">
                        <span className="text-sm font-medium">
                          Accepted exit codes (comma separated)
                        </span>
                        <Input
                          value={(step.acceptedExitCodes ?? [0]).join(",")}
                          onChange={(e) =>
                            update({
                              ...step,
                              acceptedExitCodes: e.target.value
                                .split(",")
                                .map(Number),
                            })
                          }
                        />
                      </label>
                    </>
                  )}
                  {step.kind === "typescript" && (
                    <>
                      <pre className="whitespace-pre-wrap break-words font-mono text-xs">
                        {types ||
                          "Correct graph errors to generate input and output types."}
                      </pre>
                      <WorkflowCode
                        key={step.id}
                        value={step.code}
                        onChange={(code) => update({ ...step, code })}
                      />
                      <p className="text-xs text-muted-foreground">
                        Available: input, secrets, fs, fetch. No imports or
                        process access. Default timeout: 60 seconds.
                      </p>
                    </>
                  )}
                  {"outputSchema" in step && (
                    <SchemaEditor
                      schema={step.outputSchema}
                      onChange={(outputSchema) =>
                        update({ ...step, outputSchema })
                      }
                    />
                  )}
                  {step.kind === "branch" && (
                    <ConditionEditor
                      definition={definition}
                      step={step}
                      onChange={update}
                    />
                  )}
                  {step.kind !== "join" && step.kind !== "mcp" && (
                    <MappingEditor
                      definition={definition}
                      step={step}
                      onChange={update}
                    />
                  )}
                  <StepTest
                    key={`test/${step.id}`}
                    definition={definition}
                    stepId={step.id}
                  />
                  <fieldset className="grid gap-3 rounded-lg border p-3">
                    <legend className="px-1 text-sm font-medium">
                      Secret references
                    </legend>
                    {Object.entries(step.secrets ?? {}).map(([alias, name]) => (
                      <div key={alias} className="grid gap-2">
                        <span className="text-sm font-medium">{alias}</span>
                        <Select
                          value={name}
                          onValueChange={(value) => {
                            if (value !== null)
                              update({
                                ...step,
                                secrets: { ...step.secrets, [alias]: value },
                              });
                          }}
                        >
                          <SelectTrigger
                            className="w-full"
                            aria-label={`${alias} secret`}
                          >
                            <SelectValue>{name}</SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={name}>{name}</SelectItem>
                            {secrets.data?.names
                              .filter((n) => n !== name)
                              .map((n) => (
                                <SelectItem key={n} value={n}>
                                  {n}
                                </SelectItem>
                              ))}
                          </SelectContent>
                        </Select>
                        <Button
                          size="sm"
                          variant="destructive"
                          className="justify-self-start"
                          onClick={() =>
                            update({
                              ...step,
                              secrets: Object.fromEntries(
                                Object.entries(step.secrets ?? {}).filter(
                                  ([k]) => k !== alias,
                                ),
                              ),
                            })
                          }
                        >
                          Remove
                        </Button>
                      </div>
                    ))}
                    <form
                      className="grid gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const f = e.currentTarget;
                        const data = new FormData(f);
                        update({
                          ...step,
                          secrets: {
                            ...step.secrets,
                            [String(data.get("alias"))]: String(
                              data.get("secret"),
                            ),
                          },
                        });
                        f.reset();
                        setSecretName("");
                      }}
                    >
                      <Input
                        name="alias"
                        aria-label="Secret alias"
                        placeholder="Secret alias"
                        required
                      />
                      <Select
                        name="secret"
                        value={referenceSecret || null}
                        onValueChange={(value) => setSecretName(value ?? "")}
                        required
                      >
                        <SelectTrigger
                          className="w-full"
                          aria-label="Named secret"
                        >
                          <SelectValue>
                            {referenceSecret || "Select secret"}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          {secrets.data?.names.map((n) => (
                            <SelectItem key={n} value={n}>
                              {n}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        type="submit"
                        size="sm"
                        variant="outline"
                        className="justify-self-start"
                      >
                        Add reference
                      </Button>
                    </form>
                  </fieldset>
                  <Button
                    size="sm"
                    variant="destructive"
                    className="justify-self-start"
                    onClick={() => {
                      setDefinition(cleanLoopSettings({
                        ...definition,
                        steps: definition.steps.filter((s) => s.id !== step.id),
                        edges: definition.edges.filter(
                          (e) => e.from !== step.id && e.to !== step.id,
                        ),
                      }));
                      select("");
                      setWorkspaceView("graph");
                    }}
                  >
                    Delete step
                  </Button>
                </aside>
              )}
              {!step && (
                <aside className="workflow-inspector rounded-lg border p-4 text-sm text-muted-foreground">
                  Select a step to edit its settings.
                </aside>
              )}
                </TabsContent>
                <TabsContent value="builder" keepMounted className="workflow-side__panel rounded-lg border">
                  {builders.data && definition.backend && (
                    <WorkflowBuilder
                      key={`${definition.id}/${definition.backend}/${definition.projectId ?? ""}/${builderEpoch}`}
                      definition={definition}
                      live={liveBuilder}
                      onApply={next => {
                        setDefinition(normalizeNoControlEffort(next, catalogue));
                        select("");
                        setMessage("Builder draft applied. Save workflow to keep it.");
                      }}
                      onClose={(builderId) => {
                        setPanel("step");
                        setBuilderEpoch((epoch) => epoch + 1);
                        if (builderId) setClosedBuilders((closed) => [...closed, builderId]);
                      }}
                    />
                  )}
                </TabsContent>
              </Tabs>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
