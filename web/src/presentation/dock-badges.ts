import type { ExecutionStatus } from "../../../src/protocol/workflows.ts";
import type { DockTabContent } from "./docks.ts";

export type DockBadge = { label: string } & ({ count: number } | { tone: "active" | "error" });

export type DockBadgeState = {
  changedFiles?: number | undefined;
  activeSubagents?: number | undefined;
  executions?: readonly { status: ExecutionStatus }[] | undefined;
};

export function dockBadge(kind: DockTabContent["kind"] | undefined, state: DockBadgeState): DockBadge | undefined {
  if (kind === "git" && state.changedFiles) {
    return { count: state.changedFiles, label: `${state.changedFiles} changed ${state.changedFiles === 1 ? "file" : "files"}` };
  }
  if (kind === "subagents" && state.activeSubagents) return { tone: "active", label: `${state.activeSubagents} running` };
  if (kind === "workflows") {
    if (state.executions?.some(({ status }) => status === "recovery-required")) return { tone: "error", label: "recovery required" };
    if (state.executions?.some(({ status }) => status === "running")) return { tone: "active", label: "running" };
  }
  return undefined;
}
