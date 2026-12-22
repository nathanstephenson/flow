import type { ExecutionStatus } from "../../../src/protocol/workflows.ts";
import type { DockTabContent } from "./docks.ts";

export type DockTone = "active" | "awaiting" | "error";

export type DockBadge = { label: string } & ({ count: number } | { tone: DockTone });

export type DockBadgeState = {
  changedFiles?: number | undefined;
  activeSubagents?: number | undefined;
  executions?: readonly { status: ExecutionStatus; awaitingInput?: boolean }[] | undefined;
};

export function dockBadge(kind: DockTabContent["kind"] | undefined, state: DockBadgeState): DockBadge | undefined {
  if (kind === "git" && state.changedFiles) {
    return { count: state.changedFiles, label: `${state.changedFiles} changed ${state.changedFiles === 1 ? "file" : "files"}` };
  }
  if (kind === "subagents" && state.activeSubagents) return { tone: "active", label: `${state.activeSubagents} running` };
  if (kind === "workflows") {
    if (state.executions?.some(({ awaitingInput }) => awaitingInput)) return { tone: "awaiting", label: "input needed" };
    if (state.executions?.some(({ status }) => status === "recovery-required")) return { tone: "error", label: "recovery required" };
    if (state.executions?.some(({ status }) => status === "running")) return { tone: "active", label: "running" };
  }
  return undefined;
}

export type PickerSummary = { text: string; tone?: DockTone };

/** The one word beside each kind in the content picker. `open` is a Git or Workflows tab already in a Dock. */
export function pickerSummary(
  kind: DockTabContent["kind"],
  state: DockBadgeState & { artifacts?: number | undefined },
  open = false,
): PickerSummary | undefined {
  if (kind === "shell") return { text: "New" };
  if (kind === "artifacts") return state.artifacts ? { text: String(state.artifacts) } : undefined;
  const badge = dockBadge(kind, state);
  if (badge === undefined) return open ? { text: "Open" } : undefined;
  if ("count" in badge) return { text: `${badge.count} changed` };
  return { text: badge.tone === "error" ? "recovery" : badge.label, tone: badge.tone };
}
