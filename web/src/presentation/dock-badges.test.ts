import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { dockBadge } from "./dock-badges.ts";

describe("Dock tab badges", () => {
  it("counts changed files on a Git tab, and shows nothing when there are none", () => {
    assert.deepEqual(dockBadge("git", { changedFiles: 3 }), { count: 3, label: "3 changed files" });
    assert.deepEqual(dockBadge("git", { changedFiles: 1 }), { count: 1, label: "1 changed file" });
    assert.equal(dockBadge("git", { changedFiles: 0 }), undefined);
    assert.equal(dockBadge("git", {}), undefined);
  });

  it("marks an Agents tab while Subagents run", () => {
    assert.deepEqual(dockBadge("subagents", { activeSubagents: 2 }), { tone: "active", label: "2 running" });
    assert.equal(dockBadge("subagents", { activeSubagents: 0 }), undefined);
  });

  it("marks a Workflows tab, and recovery wins over running", () => {
    assert.deepEqual(dockBadge("workflows", { executions: [{ status: "running" }, { status: "completed" }] }), { tone: "active", label: "running" });
    assert.deepEqual(
      dockBadge("workflows", { executions: [{ status: "running" }, { status: "recovery-required" }] }),
      { tone: "error", label: "recovery required" },
    );
    assert.equal(dockBadge("workflows", { executions: [{ status: "completed" }, { status: "cancelled" }] }), undefined);
    assert.equal(dockBadge("workflows", {}), undefined);
  });

  it("reads only the state of its own kind", () => {
    const state = { changedFiles: 2, activeSubagents: 1, executions: [{ status: "running" as const }] };
    assert.equal(dockBadge("shell", state), undefined);
    assert.equal(dockBadge("artifacts", state), undefined);
    assert.equal(dockBadge(undefined, state), undefined);
  });
});
