import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { SessionSummary } from "../../../src/protocol/commands.ts";
import { childDots, railTrees, sessionPath, type RailTreeRow } from "./session-tree.ts";

function session(id: string, status: SessionSummary["status"], parentId?: string, attention?: SessionSummary["attention"]): SessionSummary {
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
    ...(parentId ? { parentId } : {}),
    ...(attention ? { attention } : {}),
  };
}

const asking = { group: "needs-input", reason: "Input needed", at: "2026-01-01T00:00:00Z", version: 1, observedSeq: 0 } as const;

function drawn(rows: RailTreeRow[]): string[] {
  return rows.map((row) => "session" in row ? `${"  ".repeat(row.depth)}${row.session.id}` : `${"  ".repeat(row.depth)}${row.open ? "v" : ">"} ${row.count} settled under ${row.settledUnder}`);
}

describe("the Agent Session rail trees", () => {
  it("draws Children depth first under their Parent, in the host's order", () => {
    const sessions = [session("p", "idle"), session("c1", "idle", "p"), session("other", "idle"), session("g", "idle", "c1"), session("c2", "idle", "p")];
    const [idle] = railTrees(sessions);
    assert.equal(idle!.section, "idle");
    assert.deepEqual(drawn(idle!.rows), ["p", "  c1", "    g", "  c2", "other"]);
  });

  it("treats a session whose Parent is not in the list as a root", () => {
    assert.deepEqual(drawn(railTrees([session("orphan", "idle", "gone")])[0]!.rows), ["orphan"]);
  });

  it("puts a tree in the section of its most urgent member", () => {
    const trees = railTrees([session("p", "idle"), session("c", "running", "p"), session("solo", "idle")]);
    assert.deepEqual(trees.map(({ section, rows }) => [section, drawn(rows)]), [
      ["working", ["p", "  c"]],
      ["idle", ["solo"]],
    ]);
  });

  it("counts a pin only for the root", () => {
    const sessions = [session("p", "idle"), session("c", "idle", "p")];
    assert.equal(railTrees(sessions, new Set(["c"]))[0]!.section, "idle");
    assert.equal(railTrees(sessions, new Set(["p"]))[0]!.section, "pinned");
  });

  it("hides the Children of a closed Parent", () => {
    const sessions = [session("p", "idle"), session("c", "idle", "p"), session("g", "idle", "c")];
    assert.deepEqual(drawn(railTrees(sessions, new Set(), new Set(["p"]))[0]!.rows), ["p"]);
    assert.deepEqual(drawn(railTrees(sessions, new Set(), new Set(["c"]))[0]!.rows), ["p", "  c"]);
  });

  it("opens the ancestors of a Child that needs input", () => {
    const sessions = [session("p", "idle"), session("c", "idle", "p"), session("g", "awaiting", "c", asking)];
    const [tree] = railTrees(sessions, new Set(), new Set(["p", "c"]));
    assert.equal(tree!.section, "needs-input");
    assert.deepEqual(drawn(tree!.rows), ["p", "  c", "    g"]);
  });

  it("groups settled Children of a Parent that is not settled under one line that opens and closes", () => {
    const sessions = [session("p", "idle"), session("s1", "settled", "p"), session("c", "idle", "p"), session("s2", "settled", "p"), session("sg", "settled", "s2")];
    assert.deepEqual(drawn(railTrees(sessions)[0]!.rows), ["p", "  c", "  > 2 settled under p"]);
    assert.deepEqual(drawn(railTrees(sessions, new Set(), new Set(), new Set(["p"]))[0]!.rows), ["p", "  c", "  v 2 settled under p", "  s1", "  s2", "    sg"]);
  });

  it("does not fold the Children of a settled Parent", () => {
    const sessions = [session("p", "settled"), session("s", "settled", "p")];
    assert.deepEqual(drawn(railTrees(sessions)[0]!.rows), ["p", "  s"]);
  });
});

describe("the path to an Agent Session", () => {
  const ids = (sessions: SessionSummary[]) => sessions.map(({ id }) => id);

  it("goes from the root to the Agent Session, with the siblings of each level below the root", () => {
    const sessions = [session("r", "idle"), session("r2", "idle"), session("p", "idle", "r"), session("q", "idle", "r"), session("c", "idle", "p")];
    const path = sessionPath(sessions, "c");
    assert.deepEqual(path.map(({ session }) => session.id), ["r", "p", "c"]);
    assert.deepEqual(path.map(({ siblings }) => ids(siblings)), [[], ["p", "q"], []]);
  });

  it("starts at an Agent Session whose Parent is not listed", () => {
    const path = sessionPath([session("c", "idle", "gone"), session("d", "idle", "gone")], "c");
    assert.deepEqual(path.map(({ session, siblings }) => [session.id, ids(siblings)]), [["c", []]]);
  });

  it("is empty for an Agent Session that is not listed", () => {
    assert.deepEqual(sessionPath([session("a", "idle")], "b"), []);
  });
});

describe("the Child dots on a Parent's row", () => {
  it("leaves out Children with no Backend Session", () => {
    const children = [session("d", "dormant"), session("s", "settled"), session("e", "ended")];
    assert.deepEqual(childDots(children), { shown: [], hidden: 0 });
  });

  it("puts Awaiting first, then Running, then Idle", () => {
    const children = [session("i", "idle"), { ...session("w", "idle"), activeSubagents: 1 }, session("r", "running"), session("a", "awaiting")];
    assert.deepEqual(childDots(children).shown.map(({ id }) => id), ["a", "w", "r", "i"]);
  });

  it("shows five and counts the rest", () => {
    const children = [...Array.from({ length: 7 }, (_, index) => session(`i${index}`, "idle")), session("a", "awaiting"), session("s", "settled")];
    const { shown, hidden } = childDots(children);
    assert.deepEqual(shown.map(({ id }) => id), ["a", "i0", "i1", "i2", "i3"]);
    assert.equal(hidden, 3);
  });
});
