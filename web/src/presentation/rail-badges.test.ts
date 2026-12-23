import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { PullRequestSummary } from "../../../src/protocol/git.ts";
import type { SessionSummary } from "../../../src/protocol/commands.ts";
import { failingPullRequests } from "./rail-badges.ts";

function session(id: string, status: SessionSummary["status"], pr?: Partial<PullRequestSummary>): SessionSummary {
  return {
    id,
    scope: "/tmp",
    backend: "fake",
    status,
    title: id,
    restingAt: "2026-01-01T00:00:00Z",
    activeSubagents: 0,
    activeBackgroundCalls: 0,
    activeWorkflows: 0,
    lastSeq: 0,
    ...(pr
      ? {
          git: {
            revision: "x",
            changed: 0,
            ahead: 0,
            behind: 0,
            upstream: true,
            pr: { number: 1, url: "#", state: "OPEN", isDraft: false, checks: "failing", checksCompleted: 1, reviewDecision: null, unresolvedThreads: 0, updatedAt: "2026-01-01T00:00:00Z", ...pr },
          },
        }
      : {}),
  };
}

describe("rail footer badges", () => {
  it("counts open pull requests with failing checks on Agent Sessions that are not filed away", () => {
    assert.equal(
      failingPullRequests([
        session("failing", "idle", {}),
        session("passing", "idle", { checks: "passing" }),
        session("merged", "idle", { state: "MERGED" }),
        session("settled", "settled", {}),
        session("no pr", "running"),
      ]),
      1,
    );
  });
});
