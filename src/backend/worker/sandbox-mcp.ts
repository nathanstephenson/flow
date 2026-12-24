import { auth, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { McpConnection, McpStatus } from "../../protocol/mcp.ts";
import { McpSession, type McpTool } from "../mcp.ts";
import { waitForAbort } from "./rpc.ts";

type WorkerCall = (method: string, args: unknown[], signal?: AbortSignal) => Promise<unknown>;

/** Host stand-in for MCP clients that run in a sandbox worker (ADR 0033). The host keeps
 * definitions, OAuth and status; the worker owns the clients and their tool calls. */
export class SandboxMcpSession extends McpSession {
  private worker: WorkerCall | undefined;
  private readonly attached: Promise<void>;
  private resolveAttached!: () => void;
  private cached: McpStatus[];
  private readonly oauth: ((connection: McpConnection) => OAuthClientProvider) | undefined;
  private readonly secret: ((name: string) => string) | undefined;
  private readonly root: string;

  constructor(connections: readonly McpConnection[], scope: string,
    oauth?: (connection: McpConnection) => OAuthClientProvider, resolveSecret?: (name: string) => string) {
    super(connections, scope);
    this.oauth = oauth;
    this.root = scope;
    this.secret = resolveSecret;
    this.cached = connections.map((connection) => ({ id: connection.id, state: "connecting", tools: 0 }));
    this.attached = new Promise((resolve) => { this.resolveAttached = resolve; });
  }

  attach(worker: WorkerCall): void {
    this.worker = worker;
    this.resolveAttached();
  }

  /** Definitions for the worker: Secret-backed header values are resolved here and enter the VM. */
  definitions(): McpConnection[] {
    return this.connections.map((connection) => connection.transport !== "http" ? connection : {
      ...connection,
      headers: Object.fromEntries(Object.entries(connection.headers).map(([name, value]) =>
        [name, "secret" in value ? { value: this.secret!(value.secret) } : value])),
    });
  }

  async token(connectionId: string, refresh: boolean): Promise<string> {
    const connection = this.connections.find((entry) => entry.id === connectionId);
    if (connection?.transport !== "http" || !connection.oauth || !this.oauth) throw new Error("Unknown MCP connection");
    const provider = this.oauth(connection);
    if (refresh && await auth(provider, { serverUrl: connection.url }) !== "AUTHORIZED") throw new Error("MCP sign-in required");
    const token = (await provider.tokens())?.access_token;
    if (!token) throw new Error("MCP sign-in required");
    return token;
  }

  override async open(): Promise<void> {
    await this.attached;
    this.update(await this.worker!("mcp.open", []) as McpStatus[]);
  }

  override async retry(id: string): Promise<void> {
    await this.attached;
    this.set({ id, state: "connecting", tools: 0 });
    try { this.update(await this.worker!("mcp.retry", [id]) as McpStatus[]); }
    catch (error) { this.set({ id, state: "failed", tools: 0 }); throw error; }
  }

  update(statuses: McpStatus[]): void {
    const settled = statuses.filter(({ id, state }) => state !== "connecting" && this.cached.find((status) => status.id === id)?.state !== state);
    this.cached = statuses;
    for (const status of settled) this.onSettled?.(status);
  }

  private set(status: McpStatus): void { this.cached = this.cached.map((state) => state.id === status.id ? status : state); }

  async directView(connectionId: string, signal?: AbortSignal): Promise<McpSession> {
    signal?.throwIfAborted();
    const connection = this.connections.find((entry) => entry.id === connectionId);
    if (!connection) throw new Error("MCP connection is not selected for this Agent Session");
    await waitForAbort(this.attached, signal);
    signal?.throwIfAborted();
    return new SandboxDirectMcpSession(connection, this.root, this.worker!, signal);
  }

  override status(): McpStatus[] { return this.cached.map((state) => ({ ...state })); }
  override tools(): McpTool[] { return []; }
  override registrationFailed(): void { this.cached = this.cached.map((status) => status.state === "connecting" ? status : { ...status, state: "failed", tools: 0 }); }
  override async dispose(): Promise<void> {}
}

/** A direct MCP Workflow Step's view of one connection in the sandbox worker (ADR 0033). */
class SandboxDirectMcpSession extends McpSession {
  private readonly worker: WorkerCall;
  private readonly connectionId: string;
  private state: McpStatus;
  private listed: McpTool[] = [];
  private readonly lifetime = new AbortController();
  private readonly signal: AbortSignal;

  constructor(connection: McpConnection, scope: string, worker: WorkerCall, signal?: AbortSignal) {
    super([connection], scope);
    this.worker = worker;
    this.signal = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal;
    this.connectionId = connection.id;
    this.state = { id: connection.id, state: "connecting", tools: 0 };
  }

  override async open(): Promise<void> {
    this.signal.throwIfAborted();
    const result = await this.worker("mcp.direct", [this.connectionId], this.signal) as { status: McpStatus; tools: Omit<McpTool, "call">[] };
    this.signal.throwIfAborted();
    this.state = result.status;
    this.listed = result.tools.map((tool) => ({ ...tool,
      call: (input, signal, timeoutMs) => this.worker("mcp.callTool", [tool.name, input, timeoutMs],
        signal ? AbortSignal.any([signal, this.signal]) : this.signal) }) as McpTool);
  }

  override async retry(): Promise<void> { await this.open(); }
  override status(): McpStatus[] { return [{ ...this.state }]; }
  override tools(): McpTool[] { return this.listed; }
  override async dispose(): Promise<void> {
    this.lifetime.abort(new Error("MCP view stopped"));
    this.listed = [];
  }
}
