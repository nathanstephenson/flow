import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { turnFolds } from "../src/client/turn-folds.ts";

const fold = (keys: string[], final: string[], alone: string[] = []) =>
  turnFolds(keys, (key) => key, (key) => final.includes(key), (key) => alone.includes(key)).map((part) =>
    part.kind === "item" ? part.item : `[${part.items.join(" ")}]`,
  );

describe("a finished turn folds its work", () => {
  it("folds the work before the final message once the next turn starts", () => {
    assert.deepEqual(
      fold(["user:1", "assistant:2", "tool:3", "assistant:4", "user:5", "tool:6", "assistant:7"], ["assistant:4", "assistant:7"]),
      ["user:1", "[assistant:2 tool:3]", "assistant:4", "user:5", "tool:6", "assistant:7"],
    );
  });

  it("leaves the newest turn open", () => {
    assert.deepEqual(fold(["user:1", "tool:2", "tool:3", "assistant:4"], ["assistant:4"]), ["user:1", "tool:2", "tool:3", "assistant:4"]);
  });

  it("leaves a turn with no final message open", () => {
    assert.deepEqual(fold(["user:1", "tool:2", "tool:3", "user:4"], []), ["user:1", "tool:2", "tool:3", "user:4"]);
  });

  it("does not fold one row: the row is its own summary", () => {
    assert.deepEqual(fold(["user:1", "tool:2", "assistant:3", "user:4"], ["assistant:3"]), ["user:1", "tool:2", "assistant:3", "user:4"]);
  });

  it("splits the fold around a row that stands alone, so order stays", () => {
    assert.deepEqual(
      fold(["user:1", "tool:2", "tool:3", "tool:4", "tool:5", "tool:6", "assistant:7", "user:8"], ["assistant:7"], ["tool:4"]),
      ["user:1", "[tool:2 tool:3]", "tool:4", "[tool:5 tool:6]", "assistant:7", "user:8"],
    );
  });

  it("keeps rows after the final message in place", () => {
    assert.deepEqual(
      fold(["user:1", "tool:2", "tool:3", "assistant:4", "tool:5", "user:6"], ["assistant:4"]),
      ["user:1", "[tool:2 tool:3]", "assistant:4", "tool:5", "user:6"],
    );
  });

  it("names the turn only on a fold that holds all its work", () => {
    const parts = turnFolds(["user:1", "tool:2", "tool:3", "assistant:4", "user:5"], (key) => key, (key) => key === "assistant:4", () => false);
    assert.deepEqual(parts[1], { kind: "turn", items: ["tool:2", "tool:3"], turn: { user: "user:1", final: "assistant:4" } });
    const split = turnFolds(["user:1", "tool:2", "tool:3", "tool:4", "tool:5", "tool:6", "assistant:7", "user:8"], (key) => key, (key) => key === "assistant:7", (key) => key === "tool:4");
    assert.equal(split[1]?.kind === "turn" && split[1].turn, undefined);
  });
});
