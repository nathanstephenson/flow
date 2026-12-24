import { it } from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { prepareFilesystemIsolation } from "../../src/isolation/filesystem.ts";
import { McpSession, type McpTool } from "../../src/backend/mcp.ts";
import type { PiSession } from "../../src/backend/pi/index.ts";
import type { WorkflowSubagentOptions } from "../../src/backend/types.ts";
import { gate, piFixture, until, userText } from "./pi-fixture.ts";

it(
  "Pi parent, Subagents, and Workflow Steps inherit MCP tools and workflow permission rules",
  { timeout: 15_000 },
  async (t) => {
    try {
      (await prepareFilesystemIsolation({ scope: process.cwd(), command: process.execPath, args: [], credentials: "none" })).cleanup();
    } catch (error) { t.skip(`Filesystem isolation unavailable: ${(error as Error).message}`); return; }
    const scope = mkdtempSync(join(tmpdir(), "flow-pi-mcp-scope-"));
    const fixture = await piFixture(t, (request) => {
      if (request.messages.at(-1)?.role !== "user")
        return { text: '{"ok":true}' };
      assert.ok(
        request.tools?.some(
          (tool) => tool.function.name === "mcp__fixture__echo",
        ),
      );
      if (userText(request) === "delegate")
        return {
          tools: [
            {
              id: "delegate",
              name: "subagent",
              arguments: {
                name: "Child",
                description: "Check MCP",
                prompt: "Use MCP",
                run_in_background: false,
              },
            },
          ],
        };
      return {
        tools: [
          {
            id: "echo-call",
            name: "mcp__fixture__echo",
            arguments: { text: "MCP reached" },
          },
        ],
      };
    });
    const mcp = new McpSession(
      [
        {
          id: "fixture",
          name: "Fixture",
          enabledByDefault: true,
          transport: "stdio",
          command: process.execPath,
          args: [
            "--experimental-strip-types",
            resolve("test/fixtures/mcp-server.ts"),
          ],
        },
      ],
      scope,
    );
    t.after(() => mcp.dispose());
    t.after(() => rmSync(scope, { recursive: true, force: true }));
    const session = await fixture.create({ mcp, scope });
    // piFixture keeps its SDK credential/config directory separate from the restricted Scope.
    await mcp.open();
    assert.equal(mcp.status()[0]?.state, "connected", JSON.stringify(mcp.status()));
    await session.refreshMcp!();
    await session.prompt("Use MCP");
    assert.ok(
      fixture.events.some(
        (event) => event.type === "tool_ended" && event.callId === "echo-call",
      ),
    );
    await session.prompt("delegate");
    assert.ok(
      fixture.events.some(
        (event) =>
          event.type === "tool_started" &&
          event.name === "mcp__fixture__echo" &&
          event.producer?.subagentId,
      ),
    );
    const activity: Parameters<WorkflowSubagentOptions["emit"]>[0][] = [];
    const handle = session.startWorkflowSubagent!({
      id: "workflow",
      name: "Workflow",
      instructions: "Check MCP",
      input: {},
      modelId: "flow-test/child",
      effort: "high",
      permissionMode: "ask",
      emit: (event) => activity.push(event),
    });
    await until(() =>
      activity.some(
        (entry) =>
          entry.event.type === "permission" && entry.event.state === "asked",
      ),
    );
    assert.equal(await handle.answerPermission("echo-call", "allow"), true);
    assert.equal(await handle.done, '{"ok":true}');
  },
);

it("a refresh requested during a turn waits for it, and background work that finished resumes after the refresh", { timeout: 15_000 }, async (t) => {
  const release = gate();
  const tools: McpTool[] = [];
  const fixture = await piFixture(t, async (request) => {
    if (userText(request) === "first") await release.promise;
    return { text: "done" };
  });
  const session = await fixture.create({ mcp: { connections: [{ id: "late" }], tools: () => tools } as unknown as McpSession });
  const first = session.prompt("first");
  await until(() => fixture.requests.length === 1);
  tools.push({ name: "mcp__late__tool", connectionId: "late", definition: { name: "tool", inputSchema: { type: "object" } },
    serverIdentity: "identity", call: async () => ({ content: [] }) });
  let refreshed = false;
  const refresh = session.refreshMcp!().then(() => { refreshed = true; });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(refreshed, false);
  (session as PiSession).completed({ brief: { name: "Background", description: "Background" }, state: "complete", result: { content: [{ type: "text", text: "finished" }], details: {} } } as unknown as Parameters<PiSession["completed"]>[0]);
  release.release();
  await first;
  await refresh;
  await until(() => fixture.events.filter((event) => event.type === "turn_ended").length === 2);
  assert.deepEqual(fixture.events.flatMap((event) => event.type === "turn_ended" ? [event.reason] : []), ["complete", "complete"]);
  assert.equal(fixture.requests.length, 2);
  assert.ok(JSON.stringify(fixture.requests[1]!.messages).includes("finished"));
  assert.ok(fixture.requests[1]!.tools?.some((tool) => tool.function.name === "mcp__late__tool"));
});
