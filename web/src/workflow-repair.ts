import type { WorkflowOccurrence } from "../../src/protocol/workflow-schedules.ts";

export type WorkflowRepair = { workflowId: string; text: string };

let pending: WorkflowRepair | undefined;

export function workflowRepair(occurrence: WorkflowOccurrence): WorkflowRepair | undefined {
  if (occurrence.status !== "launch-failed") return undefined;
  return { workflowId: occurrence.settings.workflowId, text: `${occurrence.outcome ?? "Scheduled launch failed."}\n\nFind the cause and fix the draft.` };
}

export function requestWorkflowRepair(repair: WorkflowRepair): void {
  pending = repair;
}

export function pendingWorkflowRepair(): WorkflowRepair | undefined {
  return pending;
}

export function clearWorkflowRepair(): void {
  pending = undefined;
}
