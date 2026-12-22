import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleSlash,
  Info,
  Loader2,
  MessageSquare,
  Plus,
  Square,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import type { ExecutionStatus, Json, WorkflowDefinition } from "../../../src/protocol/workflows.ts";
import type {
  WorkflowExecutionList,
  WorkflowExecutionSummary,
  WorkflowExecutionView,
} from "../../../src/protocol/workflow-executions.ts";
import { relativeTime } from "../../../src/client/relative-time.ts";
import { parseValue } from "../../../src/workflows/schema.ts";
import { validateDefinition } from "../../../src/workflows/graph.ts";
import { useAgentSessions } from "../agent-sessions.tsx";
import { cn } from "../lib/utils.ts";
import { useNow } from "../lib/use-now.ts";
import { workflowIssue } from "../presentation/workflows.ts";
import { clearRetainedWorkflowLaunch, retainedWorkflowLaunch } from "../workflow-launch.ts";
import { workflowApi, useWorkflowResource } from "./workflow-api.ts";
import { initialValue, ValueEditor } from "./workflow-editors.tsx";
import {
  WorkflowExecutionInspector,
  type WorkflowMobileNavigation,
} from "./workflow-execution-inspector.tsx";
import { PaneEmpty } from "./pane-empty.tsx";
import { Badge } from "./ui/badge.tsx";
import { Button } from "./ui/button.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx";
import "./workflows.css";

export type { WorkflowMobileNavigation } from "./workflow-execution-inspector.tsx";

export default function WorkflowsPane({
  sessionId,
  placement = "right",
  executionId,
  onSelect,
  mobileNavigation,
}: {
  sessionId: string;
  placement?: "right" | "bottom";
  /** The Workflow Execution being read, or the list when absent. */
  executionId: string | undefined;
  onSelect: (executionId: string | undefined) => void;
  mobileNavigation?: WorkflowMobileNavigation;
}) {
  const definitions = useWorkflowResource<{ workflows: WorkflowDefinition[] }>("/api/workflows");
  const base = `/api/sessions/${encodeURIComponent(sessionId)}/workflows`;
  const history = useWorkflowResource<WorkflowExecutionList>(base);
  const [retainedLaunch, setRetainedLaunch] = useState(() => retainedWorkflowLaunch(sessionId));
  const [workflowId, setWorkflowId] = useState(retainedLaunch?.workflowId ?? "");
  const [input, setInput] = useState<Json>(retainedLaunch?.input ?? {});
  const [message, setMessage] = useState(retainedLaunch?.error ?? "");
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(retainedLaunch !== undefined);
  const detail = useWorkflowResource<WorkflowExecutionView>(
    executionId ? `${base}/${executionId}` : undefined,
    1000,
  );
  const { sessions } = useAgentSessions();
  const session = sessions.find((item) => item.id === sessionId);
  const definition = definitions.data?.workflows.find((item) => item.id === workflowId);
  const execution = detail.data?.execution;
  const pendingInput = !!(detail.data?.enquiries.length || detail.data?.permissions.length);
  const executions = [...(history.data?.executions ?? [])].sort((a, b) => b.startedAt - a.startedAt);
  const now = useNow();
  const autoOpened = useRef(false);
  useEffect(() => {
    const retained = retainedWorkflowLaunch(sessionId);
    setRetainedLaunch(retained);
    setWorkflowId(retained?.workflowId ?? "");
    setInput(retained?.input ?? {});
    setMessage(retained?.error ?? "");
    setCreating(retained !== undefined);
  }, [sessionId]);
  useEffect(() => {
    if (autoOpened.current || !history.data) return;
    autoOpened.current = true;
    if (executionId || mobileNavigation) return;
    const live = executions.find((item) => item.awaitingInput) ?? executions.find((item) => item.status === "running");
    if (live) onSelect(live.id);
  }, [history.data]);
  let invalid = "";
  try {
    if (definition) {
      validateDefinition(definition);
      parseValue(definition.inputSchema, input);
    }
  } catch (error) {
    invalid = workflowIssue(error);
  }
  const mismatch = definition && session && definition.backend !== session.backend;
  const mutate = async (path: string, body?: unknown) => {
    setBusy(true);
    try {
      const result = await workflowApi<WorkflowExecutionView>(path, "POST", body);
      if (result.execution && path === base) {
        setCreating(false);
        clearRetainedWorkflowLaunch(sessionId);
        setRetainedLaunch(undefined);
        onSelect(result.execution.id);
      }
      setMessage("");
    } catch (error) {
      setMessage(workflowIssue(error));
    } finally {
      setBusy(false);
    }
  };
  const cancel = (item: Pick<WorkflowExecutionSummary, "id" | "status">) =>
    item.status === "running" || item.status === "recovery-required" ? (
      <Hint text="Cancel — stops work, does not undo changes">
        <Button
          size="icon-xs"
          variant="ghost"
          className="shrink-0 text-muted-foreground hover:text-destructive"
          aria-label="Cancel execution"
          disabled={busy}
          onClick={() => void mutate(`${base}/${item.id}/cancel`)}
        >
          <Square />
        </Button>
      </Hint>
    ) : null;
  const error = (definitions.error || history.error || detail.error || message) && (
    <p className="text-xs text-destructive" role="status">
      {message || definitions.error || history.error || detail.error}
    </p>
  );
  if (executionId) {
    const summary = executions.find((item) => item.id === executionId);
    const status = execution?.status ?? summary?.status;
    return (
      <section className="workflow-panel grid grid-cols-[minmax(0,1fr)] content-start gap-3 overflow-auto p-3 text-sm">
        <div className="flex min-w-0 items-center gap-1">
          <Button size="sm" variant="ghost" className="-ml-2 shrink-0 text-muted-foreground" onClick={() => onSelect(undefined)}>
            <ChevronLeft aria-hidden data-icon="inline-start" />
            Executions
          </Button>
          <ChevronRight aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate font-medium">{execution?.definition.name ?? summary?.name}</span>
          {status && <ExecutionStatusIcon status={status} awaitingInput={pendingInput} />}
          <span className="ml-auto" />
          {status && cancel({ id: executionId, status })}
        </div>
        {error}
        {pendingInput && (
          <section
            aria-label="Workflow input actions"
            className="flex items-center gap-2 rounded-lg border border-status-awaiting/50 bg-status-awaiting/5 px-3 py-2"
          >
            <MessageSquare aria-hidden className="size-3.5 shrink-0 text-status-awaiting" />
            <p className="min-w-0 flex-1 text-xs">
              {session?.status === "dormant" || session?.status === "settled"
                ? "Input needed. Revive the parent chat to continue."
                : session?.status === "running" || session?.status === "awaiting"
                  ? "Input needed. Queued behind the parent’s current turn."
                  : "Input needed in parent chat."}
            </p>
            <Button
              size="xs"
              variant="outline"
              className="shrink-0"
              onClick={() => document.querySelector<HTMLElement>("[data-pane] [data-composer-input]")?.focus()}
            >
              Go to parent chat
            </Button>
          </section>
        )}
        {status === "recovery-required" && (
          <p className="text-xs text-destructive">Ask the parent in chat to diagnose and recover this execution.</p>
        )}
        {detail.data && (
          <WorkflowExecutionInspector
            key={`${sessionId}/${executionId}`}
            view={detail.data}
            detailBase={`${base}/${executionId}`}
            transcriptBase={`${base}/${executionId}`}
            placement={placement}
            mobileNavigation={mobileNavigation}
          />
        )}
      </section>
    );
  }
  return (
    <section className="workflow-panel grid grid-cols-[minmax(0,1fr)] content-start gap-3 overflow-auto p-3 text-sm">
      <div className="flex items-center gap-1">
        <h2 className="text-sm font-semibold">Executions</h2>
        <Hint text="Independent of parent chat. Steps share this Scope.">
          <Button size="icon-xs" variant="ghost" className="text-muted-foreground" aria-label="About Workflow Executions">
            <Info />
          </Button>
        </Hint>
        <Hint text="New workflow">
          <Button
            size="icon-xs"
            variant="ghost"
            className="ml-auto"
            aria-label="New workflow"
            aria-expanded={creating}
            disabled={busy || !history.data || history.data.occupied || session?.status === "ended"}
            onClick={() => setCreating((value) => !value)}
          >
            <Plus />
          </Button>
        </Hint>
      </div>
      {error}
      {retainedLaunch && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3" role="alert">
          <p className="font-medium">Workflow did not start</p>
          <p className="mt-1 text-xs text-muted-foreground">
            This Agent Session was kept. Review the preserved inputs below and retry here; retrying will not
            create another Agent Session.
          </p>
        </div>
      )}
      {creating && !history.data?.occupied && (
        <section aria-label="New workflow">
          <div className="grid gap-3 pt-2">
            <Select
              value={workflowId}
              onValueChange={(value) => {
                if (value === null) return;
                setWorkflowId(value);
                const definition = definitions.data?.workflows.find((item) => item.id === value);
                setInput(definition ? initialValue(definition.inputSchema) : {});
              }}
            >
              <SelectTrigger className="w-full" aria-label="Workflow">
                <SelectValue>{definition?.name ?? "Select workflow"}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="">Select workflow</SelectItem>
                {definitions.data?.workflows.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {definition && (
              <>
                <ValueEditor schema={definition.inputSchema} value={input} onChange={setInput} />
                {mismatch && (
                  <p role="alert">
                    This workflow requires Backend Adapter {definition.backend}.{" "}
                    <a className="underline" href={`#/new/${encodeURIComponent(definition.backend)}`}>
                      Create a matching Agent Session
                    </a>
                    .
                  </p>
                )}
                {invalid && (
                  <pre
                    className="whitespace-pre-wrap break-words font-mono text-xs text-destructive"
                    role="alert"
                  >
                    {invalid}
                  </pre>
                )}
                <Button
                  size="sm"
                  className="justify-self-start"
                  disabled={
                    busy ||
                    !history.data ||
                    history.data.occupied ||
                    session?.status === "ended" ||
                    !!invalid ||
                    !!mismatch
                  }
                  onClick={() =>
                    void mutate(base, {
                      workflowId,
                      input,
                      ...(retainedLaunch ? { launchId: retainedLaunch.launchId, nameSession: true } : {}),
                    })
                  }
                >
                  {retainedLaunch ? "Retry workflow" : "Start workflow"}
                </Button>
              </>
            )}
          </div>
        </section>
      )}
      {executions.length ? (
        <ul className="flex flex-col gap-0.5">
          {executions.map((item) => (
            <li key={item.id} className="flex items-center gap-1 rounded-md pr-1 hover:bg-accent">
              <button
                type="button"
                onClick={() => onSelect(item.id)}
                className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left max-lg:min-h-11"
              >
                <ExecutionStatusIcon status={item.status} awaitingInput={item.awaitingInput} />
                <span className="min-w-0 truncate">{item.name}</span>
                {item.testStepId && (
                  <Badge variant="outline" className="h-4 shrink-0 px-1.5 text-[10px] text-muted-foreground">
                    step test
                  </Badge>
                )}
                <span
                  className="ml-auto shrink-0 text-xs text-muted-foreground/70"
                  title={new Date(item.startedAt).toLocaleString()}
                >
                  {relativeTime(new Date(item.startedAt).toISOString(), now)}
                </span>
              </button>
              {cancel(item)}
            </li>
          ))}
        </ul>
      ) : (
        !creating && history.data && <PaneEmpty icon={Workflow}>No executions</PaneEmpty>
      )}
    </section>
  );
}

const STATUS_ICON: Record<ExecutionStatus, [LucideIcon, string, string]> = {
  running: [Loader2, "animate-spin text-status-active motion-reduce:animate-none", "Running"],
  "recovery-required": [CircleAlert, "text-destructive", "Recovery required"],
  completed: [CircleCheck, "text-diff-added", "Completed"],
  "completed-with-recovery": [CircleCheck, "text-muted-foreground", "Completed with recovery"],
  cancelled: [CircleSlash, "text-muted-foreground", "Cancelled"],
};

function ExecutionStatusIcon({ status, awaitingInput }: { status: ExecutionStatus; awaitingInput?: boolean | undefined }) {
  const [Icon, className, label] = awaitingInput
    ? [MessageSquare, "text-status-awaiting", "Input needed"] as const
    : STATUS_ICON[status];
  return <Icon role="img" aria-label={label} className={cn("size-3.5 shrink-0", className)} />;
}

function Hint({ text, children }: { text: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>{text}</TooltipContent>
    </Tooltip>
  );
}
