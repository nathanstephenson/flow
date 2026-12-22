import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { dockBadge, pickerSummary } from "./dock-badges.ts";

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
    assert.deepEqual(
      dockBadge("workflows", { executions: [{ status: "recovery-required" }, { status: "running", awaitingInput: true }] }),
      { tone: "awaiting", label: "input needed" },
      "input needed wins: it is the one state the human can act on now",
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

describe("content picker summaries", () => {
  it("gives one word per kind", () => {
    const state = { changedFiles: 3, activeSubagents: 2, executions: [{ status: "running" as const }], artifacts: 4 };
    assert.deepEqual(pickerSummary("git", state), { text: "3 changed" });
    assert.deepEqual(pickerSummary("subagents", state), { text: "2 running", tone: "active" });
    assert.deepEqual(pickerSummary("workflows", state), { text: "running", tone: "active" });
    assert.deepEqual(pickerSummary("workflows", { executions: [{ status: "recovery-required" }] }), { text: "recovery", tone: "error" });
    assert.deepEqual(pickerSummary("workflows", { executions: [{ status: "running", awaitingInput: true }] }), { text: "input needed", tone: "awaiting" });
    assert.deepEqual(pickerSummary("artifacts", state), { text: "4" });
    assert.deepEqual(pickerSummary("shell", {}), { text: "New" });
  });

  it("says Open for a quiet Git or Workflows tab that already exists, and nothing for quiet kinds", () => {
    assert.deepEqual(pickerSummary("git", {}, true), { text: "Open" });
    assert.deepEqual(pickerSummary("workflows", { executions: [] }, true), { text: "Open" });
    assert.equal(pickerSummary("git", { changedFiles: 0 }), undefined);
    assert.equal(pickerSummary("subagents", {}), undefined);
    assert.equal(pickerSummary("artifacts", { artifacts: 0 }), undefined);
  });
});
