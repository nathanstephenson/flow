import type { WorkflowExecutionList } from "../../src/protocol/workflow-executions.ts";
import { useAgentSessions } from "@/agent-sessions.tsx";
import { useAgentSessionChrome } from "@/agent-session-view.tsx";
import { useWorkflowResource } from "@/components/workflow-api.ts";
import { dockBadge, type DockBadge, type DockBadgeState } from "@/presentation/dock-badges.ts";
import type { Dock, DockTabContent } from "@/presentation/docks.ts";

export function useDockBadges(sessionId: string, dock: Dock): (content: DockTabContent | undefined) => DockBadge | undefined {
  const state = useDockBadgeState(sessionId, dock.tabs.some((tab) => tab.content?.kind === "workflows"));
  return (content) => dockBadge(content?.kind, state);
}

export function useDockBadgeState(sessionId: string, watchWorkflows: boolean): DockBadgeState {
  const { sessions } = useAgentSessions();
  const changedFiles = sessions.find((session) => session.id === sessionId)?.git?.changed;
  const activeSubagents = useAgentSessionChrome(sessionId)?.activeSubagents;
  const executions = useWorkflowResource<WorkflowExecutionList>(
    watchWorkflows ? `/api/sessions/${encodeURIComponent(sessionId)}/workflows` : undefined,
  ).data?.executions;
  return { changedFiles, activeSubagents, executions };
}
