import type { LiveWorkflowBuilder } from "../../../src/protocol/workflow-builder.ts";
import type { WorkflowDefinition } from "../../../src/protocol/workflows.ts";

export type EditorWorkflow = { definition: WorkflowDefinition; saved: boolean; builder?: LiveWorkflowBuilder };

export function editorWorkflows(saved: readonly WorkflowDefinition[], builders: readonly LiveWorkflowBuilder[]): EditorWorkflow[] {
  const live = new Map(builders.map((builder) => [builder.original.id, builder]));
  return [
    ...saved.map((definition) => {
      const builder = live.get(definition.id);
      return builder ? { definition: builder.original, saved: true, builder } : { definition, saved: true };
    }),
    ...[...live.values()]
      .filter((builder) => !saved.some((definition) => definition.id === builder.original.id))
      .map((builder) => ({ definition: builder.original, saved: false, builder })),
  ];
}

export function editorWorkflowLabel({ definition, saved, builder }: EditorWorkflow): string {
  return `${definition.name || "Unnamed workflow"}${saved ? "" : " (not saved)"}${builder ? " · builder agent" : ""}`;
}
