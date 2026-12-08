import assert from "node:assert/strict";
import test from "node:test";
import type { LiveWorkflowBuilder } from "../../../src/protocol/workflow-builder.ts";
import type { WorkflowDefinition } from "../../../src/protocol/workflows.ts";
import { editorWorkflowLabel, editorWorkflows } from "./workflow-builders.ts";

const definition = (id: string, name = id): WorkflowDefinition => ({ version: 1, id, name, backend: "fake", inputSchema: { type: "object", fields: {} }, steps: [], edges: [] });
const builder = (id: string, original: WorkflowDefinition): LiveWorkflowBuilder => ({ id, status: "idle", original });

test("a workflow with a live builder shows the builder's start state, and a workflow that is not saved stays listed", () => {
  const older = builder("older", definition("pick", "Older start"));
  const newer = builder("newer", definition("pick", "Edited, not saved"));
  const draft = builder("draft", definition("new", "New workflow"));
  const workflows = editorWorkflows([definition("plain"), definition("pick", "Saved name")], [older, newer, draft]);
  assert.deepEqual(workflows, [
    { definition: definition("plain"), saved: true },
    { definition: newer.original, saved: true, builder: newer },
    { definition: draft.original, saved: false, builder: draft },
  ]);
  assert.deepEqual(workflows.map(editorWorkflowLabel), ["plain", "Edited, not saved · builder agent", "New workflow (not saved) · builder agent"]);
  assert.equal(editorWorkflowLabel({ definition: definition("blank", ""), saved: true }), "Unnamed workflow");
});
