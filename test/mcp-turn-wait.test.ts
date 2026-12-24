import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { SessionHost } from "../src/daemon/host.ts";
import { FakeBackend } from "../src/backend/fake/index.ts";
import { reduceAll } from "../src/client/reduce.ts";
import type { BackendSession } from "../src/backend/types.ts";
import type { McpConnection } from "../src/protocol/mcp.ts";

const pause = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean, ms = 5_000) {
  const deadline = Date.now() + ms;
  while (!check()) { if (Date.now() > deadline) assert.fail("Timed out"); await pause(); }
}

/** An MCP server with one tool that answers once `gate` resolves, and refuses if it rejects. */
async function server(t: TestContext, id: string, gate: () => Promise<void> = async () => {}): Promise<McpConnection> {
  const http = createServer(async (request, response) => {
    if (request.method !== "POST") { response.writeHead(405).end(); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    try { await gate(); } catch { response.writeHead(500).end(); return; }
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (body.id === undefined) { response.writeHead(202).end(); return; }
    const result = body.method === "initialize"
      ? { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: id, version: "1" } }
      : { tools: [{ name: "tool", inputSchema: { type: "object" } }] };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  t.after(() => { http.closeAllConnections(); http.close(); });
  const { port } = http.address() as { port: number };
  return { id, name: id[0]!.toUpperCase() + id.slice(1), enabledByDefault: true, transport: "http", url: `http://127.0.0.1:${port}/mcp`, headers: {}, oauth: false };
}

async function fixture(t: TestContext, connections: McpConnection[], rejects = false) {
  const host = new SessionHost({ mcpConnections: () => connections });
  const backend = new FakeBackend();
  const registered: string[][] = [];
  const order: string[] = [];
  let session!: BackendSession;
  host.registerBackend({ name: "fake", create: async (options) => {
    session = await backend.create(options);
    const prompt = session.prompt.bind(session);
    session.prompt = async (...args) => {
      order.push("prompt");
      if (rejects) throw new Error("refused");
      await prompt(...args);
    };
    session.refreshMcp = async () => { order.push("register"); registered.push(options.mcp!.tools().map((tool) => tool.connectionId).sort()); };
    return session;
  } });
  t.after(() => host.shutdown());
  const id = await host.create({ scope: process.cwd() });
  const events = () => host.logFor(id).since(0).map(({ event }) => event);
  const notices = () => events().flatMap((event) => event.type === "notice" ? [event.text] : []);
  const view = () => reduceAll(host.logFor(id).since(0));
  return { host, id, registered, order, notices, events, view, fake: () => backend.sessions[0]!, session: () => session };
}

const never = () => new Promise<void>(() => {});
const broken = async () => { throw new Error("broken"); };
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

test("a hanging server holds the first turn for two seconds and a healthy one is registered before it", { timeout: 15_000 }, async (t) => {
  const f = await fixture(t, [await server(t, "healthy"), await server(t, "hanging", never)]);
  const started = Date.now();
  await f.host.send(f.id, "first", "now");
  assert.equal(f.view().status, "running");
  await until(() => f.view().waitingForMcp?.join() === "Hanging");
  assert.deepEqual(f.registered, []);
  await until(() => f.fake().prompts.length === 1);
  const waited = Date.now() - started;
  assert.ok(waited >= 1_900 && waited < 4_000, `${waited} ms`);
  assert.deepEqual(f.registered, [["healthy"]]);
  assert.equal(f.view().waitingForMcp, undefined);
  assert.deepEqual(f.notices(), ["Started without MCP tools from Hanging: still connecting. Flow adds them after this turn if the connection succeeds."]);

  await f.host.send(f.id, "second", "after_turn");
  const queued = Date.now();
  f.fake().completeTurn();
  await until(() => f.fake().prompts.length === 2);
  assert.ok(Date.now() - queued < 1_000);
  assert.equal(f.notices().length, 1);
  assert.equal(f.registered.length, 1);
});

test("a server that connects during a turn is registered when the turn ends, before the queued message", { timeout: 15_000 }, async (t) => {
  const late = deferred();
  const f = await fixture(t, [await server(t, "late", () => late.promise)]);
  await f.host.send(f.id, "first", "now");
  await until(() => f.fake().prompts.length === 1);
  late.resolve();
  await until(() => f.host.mcpStatus(f.id)[0]?.state === "connected");
  await f.host.send(f.id, "queued", "after_turn");
  await pause(50);
  assert.deepEqual(f.registered, []);
  f.fake().completeTurn();
  await until(() => f.fake().prompts.length === 2);
  assert.deepEqual(f.registered, [["late"]]);
  assert.deepEqual(f.order, ["prompt", "register", "prompt"]);
});

test("a server that connects while the Agent Session is Idle is registered at once, though another still hangs", { timeout: 15_000 }, async (t) => {
  const late = deferred();
  const f = await fixture(t, [await server(t, "late", () => late.promise), await server(t, "hanging", never)]);
  await f.host.send(f.id, "first", "now");
  await until(() => f.fake().prompts.length === 1);
  f.fake().completeTurn();
  late.resolve();
  await until(() => f.registered.length === 1);
  assert.deepEqual(f.registered, [["late"]]);
});

test("a server that fails does not hold the turn and is reported only by its status", { timeout: 15_000 }, async (t) => {
  const f = await fixture(t, [await server(t, "broken", broken)]);
  const started = Date.now();
  await f.host.send(f.id, "first", "now");
  await until(() => f.fake().prompts.length === 1);
  assert.ok(Date.now() - started < 1_900);
  assert.equal(f.host.mcpStatus(f.id)[0]?.state, "failed");
  assert.deepEqual(f.notices(), []);
});

test("Stop during the wait ends the turn, and the queued message still runs", { timeout: 15_000 }, async (t) => {
  const f = await fixture(t, [await server(t, "hanging", never)]);
  await f.host.send(f.id, "stopped", "now");
  await until(() => f.view().waitingForMcp !== undefined);
  await f.host.abort(f.id);
  assert.equal(f.view().waitingForMcp, undefined);
  assert.equal(f.view().status, "idle");
  assert.deepEqual(f.notices(), []);
  await f.host.send(f.id, "next", "now");
  await until(() => f.fake().prompts.length === 1);
  assert.deepEqual(f.fake().prompts, ["next"]);
  assert.equal(f.notices().length, 1);
});

test("Stop during the wait cancels every message that waits, and the next message still runs", { timeout: 15_000 }, async (t) => {
  const f = await fixture(t, [await server(t, "hanging", never)]);
  await f.host.send(f.id, "first", "now");
  await f.host.send(f.id, "second", "now");
  await f.host.send(f.id, "queued", "after_turn");
  await until(() => f.view().waitingForMcp !== undefined);
  await f.host.abort(f.id);
  assert.equal(f.view().waitingForMcp, undefined);
  assert.equal(f.view().status, "idle");
  assert.equal(f.host.statusOf(f.id), "idle");
  assert.deepEqual(f.view().queue, []);
  assert.deepEqual(f.events().flatMap((event) => event.type === "user_message" ? [event.text] : []), ["first", "second"]);
  assert.deepEqual(f.events().flatMap((event) => event.type === "turn_ended" ? [event.reason] : []), ["aborted"]);
  await f.host.send(f.id, "next", "now");
  await until(() => f.fake().prompts.length > 0);
  await pause(50);
  assert.deepEqual(f.fake().prompts, ["next"]);
  assert.equal(f.host.statusOf(f.id), "running");
});

test("a prompt the backend rejects does not leave the Agent Session waiting", { timeout: 15_000 }, async (t) => {
  const f = await fixture(t, [await server(t, "hanging", never)], true);
  await f.host.send(f.id, "first", "now");
  await until(() => f.notices().includes("refused"));
  assert.equal(f.view().waitingForMcp, undefined);
  assert.equal(f.view().status, "idle");
  assert.equal(f.host.statusOf(f.id), "idle");
});

test("Retry during a turn's wait does not hold the turn, and its tools arrive after it", { timeout: 15_000 }, async (t) => {
  let gate: () => Promise<void> = broken;
  const late = deferred();
  const f = await fixture(t, [await server(t, "flaky", () => gate())]);
  await until(() => f.host.mcpStatus(f.id)[0]?.state === "failed");
  gate = () => late.promise;
  const retry = f.host.retryMcp(f.id, "flaky");
  await f.host.send(f.id, "first", "now");
  await until(() => f.fake().prompts.length === 1);
  assert.deepEqual(f.registered, []);
  late.resolve();
  await retry;
  assert.deepEqual(f.registered, []);
  f.fake().completeTurn();
  await until(() => f.registered.length === 1);
  assert.deepEqual(f.registered, [["flaky"]]);
});

test("Workflow Steps still wait for a slow server while the parent turn runs without it", { timeout: 15_000 }, async (t) => {
  const late = deferred();
  const f = await fixture(t, [await server(t, "late", () => late.promise)]);
  await f.host.send(f.id, "first", "now");
  await until(() => f.fake().prompts.length === 1);
  const handle = f.session().startWorkflowSubagent!({ id: "step", name: "Step", instructions: "", input: null,
    modelId: "fake-1", effort: "low", permissionMode: "ask", emit: () => {} });
  void handle.done.catch(() => {});
  const direct = await f.host.openWorkflowMcp(f.id, "late");
  t.after(() => direct.dispose());
  let directReady = false;
  const opening = direct.open().then(() => { directReady = true; });
  await pause(100);
  assert.equal(f.fake().workflowSubagents.length, 0);
  assert.equal(directReady, false);
  late.resolve();
  await until(() => f.fake().workflowSubagents.length === 1);
  assert.equal(f.host.mcpStatus(f.id)[0]?.state, "connected");
  assert.deepEqual(f.registered, []);
  await opening;
  assert.deepEqual(direct.tools().map((tool) => tool.connectionId), ["late"]);
  await handle.cancel();
});
