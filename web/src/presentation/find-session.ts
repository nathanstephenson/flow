import type { SessionSummary } from "../../../src/protocol/commands.ts";
import { projectName } from "../../../src/client/project-name.ts";
import { sessionLabel } from "../../../src/client/session-label.ts";
import { railGroupRank } from "../../../src/client/status.ts";

export function matchesSession(summary: SessionSummary, query: string): boolean {
  const text = [sessionLabel(summary), projectName(summary.scope, summary.worktree, summary.readOnly), summary.branch?.name ?? ""]
    .join(" ")
    .toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

export function findSessionOrder(sessions: readonly SessionSummary[]): SessionSummary[] {
  return [...sessions].sort((a, b) => railGroupRank(a) - railGroupRank(b) || b.restingAt.localeCompare(a.restingAt));
}
