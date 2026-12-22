import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { SessionSummary } from "../../../src/protocol/commands.ts";
import { findSessionOrder, matchesSession } from "./find-session.ts";

function session(id: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id,
    scope: "/home/u/flow",
    backend: "fake",
    status: "idle",
    title: id,
    restingAt: "2026-01-01T00:00:00Z",
    activeSubagents: 0,
    activeBackgroundCalls: 0,
    activeWorkflows: 0,
    lastSeq: 0,
    ...overrides,
  };
}

describe("find session", () => {
  const webhooks = session("Migrate billing webhooks", { scope: "/home/u/api", branch: { name: "billing/webhooks-v2" } });

  it("matches title, Project and branch, ignoring case", () => {
    assert.equal(matchesSession(webhooks, "BILLING"), true);
    assert.equal(matchesSession(webhooks, "api"), true);
    assert.equal(matchesSession(webhooks, "webhooks-v2"), true);
    assert.equal(matchesSession(webhooks, "flow"), false);
  });

  it("needs every word to match", () => {
    assert.equal(matchesSession(webhooks, "api migrate"), true);
    assert.equal(matchesSession(webhooks, "api docs"), false);
  });

  it("orders like the rail: attention, then working, then idle, then settled; newest first inside each", () => {
    const settled = session("settled", { status: "settled" });
    const old = session("old", { restingAt: "2026-01-01T00:00:00Z" });
    const recent = session("recent", { restingAt: "2026-01-02T00:00:00Z" });
    const running = session("running", { status: "running" });
    const unread = session("unread", { attention: { group: "unread", reason: "Completed", at: "2026-01-01T00:00:00Z", version: 1, observedSeq: 0 } });
    assert.deepEqual(
      findSessionOrder([settled, old, recent, running, unread]).map(({ id }) => id),
      ["unread", "running", "recent", "old", "settled"],
    );
  });
});
