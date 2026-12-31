import assert from "node:assert/strict";
import test from "node:test";
import type { HookInput, Options, Query, query } from "@anthropic-ai/claude-agent-sdk";
import { ClaudeBackend } from "../../src/backend/claude/index.ts";
import { AsyncQueue } from "../../src/backend/claude/async-queue.ts";

test("reports the wake-ups Claude Code has scheduled when it stops", async (t) => {
  let launch!: Options;
  const messages = new AsyncQueue<never>();
  const backend = new ClaudeBackend({ query: ((args: Parameters<typeof query>[0]) => {
    launch = args.options!;
    return { [Symbol.asyncIterator]: () => messages[Symbol.asyncIterator](), supportedModels: async () => [{ value: "opus", resolvedModel: "claude-opus-5" }], supportedAgents: async () => [],
      getContextUsage: async () => ({ totalTokens: 0, maxTokens: 100 }), close: () => messages.close() } as unknown as Query;
  }) as typeof query });
  const session = await backend.create({ scope: "/tmp", emit: () => {} });
  t.after(() => session.dispose());
  const stop = async (session_crons?: object[]) => {
    for (const { hooks } of launch.hooks!.Stop!) for (const hook of hooks) {
      assert.deepEqual(await hook({ hook_event_name: "Stop", stop_hook_active: false, session_crons } as unknown as HookInput, undefined, { signal: t.signal }), {});
    }
  };
  assert.equal(session.wakeupPending, false);
  await stop([{ id: "c1" }]);
  assert.equal(session.wakeupPending, true);
  await stop([]);
  assert.equal(session.wakeupPending, false);
  await stop();
  assert.equal(session.wakeupPending, false);
});
