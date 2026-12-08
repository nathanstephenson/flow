import assert from "node:assert/strict";
import test from "node:test";
import type { WorkflowOccurrence } from "../../src/protocol/workflow-schedules.ts";
import { clearWorkflowRepair, pendingWorkflowRepair, requestWorkflowRepair, workflowRepair } from "./workflow-repair.ts";

const occurrence = (status: WorkflowOccurrence["status"], outcome?: string): WorkflowOccurrence => ({
  version: 1, id: "occurrence", scheduleId: "schedule", activation: 1, revision: 1, scheduledAt: 0, createdAt: 0, status, outcome,
  settings: { name: "Pick", workflowId: "pick", input: {}, projectId: "/project", mcpConnectionIds: [], timing: { kind: "interval", value: 5, unit: "minutes" }, concurrency: 1 },
});

test("only a failed launch offers a repair, and the repair carries the stored outcome", () => {
  for (const status of ["completed", "running", "recovery-required", "cancelled", "interrupted"] as const) assert.equal(workflowRepair(occurrence(status, "text")), undefined);
  assert.deepEqual(workflowRepair(occurrence("launch-failed", "Scheduled launch failed: MCP tool or schema changed: lookup differs at serverIdentity.")), {
    workflowId: "pick",
    text: "Scheduled launch failed: MCP tool or schema changed: lookup differs at serverIdentity.\n\nFind the cause and fix the draft.",
  });
});

test("a requested repair stays pending until it is cleared", () => {
  const repair = { workflowId: "pick", text: "failed" };
  assert.equal(pendingWorkflowRepair(), undefined);
  requestWorkflowRepair(repair);
  assert.deepEqual(pendingWorkflowRepair(), repair);
  assert.deepEqual(pendingWorkflowRepair(), repair);
  clearWorkflowRepair();
  assert.equal(pendingWorkflowRepair(), undefined);
});
