import assert from "node:assert/strict";
import { it } from "node:test";
import type { query, Query } from "@anthropic-ai/claude-agent-sdk";
import { ClaudeBackend } from "../../src/backend/claude/index.ts";
import { AsyncQueue } from "../../src/backend/claude/async-queue.ts";

it("offers Skills only a human may invoke alongside model-invocable Skills, without built-in commands", async (t) => {
  const messages = new AsyncQueue<never>();
  const backend = new ClaudeBackend({ query: (() => ({
    [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](),
    supportedModels: async () => [{ value: "sonnet" }],
    close: () => messages.close(),
    reloadSkills: async () => ({ skills: [
      { name: "tdd", description: "Test first (user)", argumentHint: "" },
      { name: "code-review", description: "Review", argumentHint: "[level]" },
    ] }),
    supportedCommands: async () => [
      { name: "tdd", description: "Test first (user)", argumentHint: "" },
      { name: "code-review", description: "Review", argumentHint: "[level]", builtin: true },
      { name: "compact", description: "Summarise", argumentHint: "", builtin: true },
      { name: "thermo-review", description: "Harsh review (user)", argumentHint: "<path>" },
    ],
  }) as unknown as Query) as typeof query });
  const session = await backend.create({ scope: "/tmp", emit: () => {} });
  t.after(() => session.dispose());

  assert.deepEqual(await session.skills!(), [
    { name: "tdd", description: "Test first (user)" },
    { name: "code-review", description: "Review", argumentHint: "[level]" },
    { name: "thermo-review", description: "Harsh review (user)", argumentHint: "<path>" },
  ]);
});
