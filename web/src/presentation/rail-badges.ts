import type { SessionSummary } from "../../../src/protocol/commands.ts";

export function failingPullRequests(sessions: readonly SessionSummary[]): number {
  return sessions.filter(
    ({ status, git }) => status !== "settled" && status !== "ended" && git?.pr?.state === "OPEN" && git.pr.checks === "failing",
  ).length;
}
