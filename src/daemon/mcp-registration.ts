import type { McpSession } from "../backend/mcp.ts";
import type { McpStatus } from "../protocol/mcp.ts";

const TURN_WAIT_MS = 2_000;
export const RETRY_REFUSED = "Retry requires an Idle Agent Session without background work";

type RegistrationHost = {
  /** Whether nothing that uses the registered tools is running. */
  quiet(): boolean;
  refresh(): Promise<void>;
  waiting(servers: string[]): void;
  failed(): void;
};

/** When MCP tools reach one Backend Session, and how long its turns wait for them (ADR 0024). */
export class McpRegistration {
  /** Whether a turn has reached the backend, unlike `turnInFlight`, which includes one that waits here. */
  turnRunning = false;
  private settling: Promise<void> | undefined;
  private registering: Promise<void> | undefined;
  private unregistered = false;
  private wait: { elapsed: boolean; noticed: boolean; done: Promise<void>; timer: NodeJS.Timeout } | undefined;
  private announced = false;
  private readonly mcp: McpSession;
  private readonly host: RegistrationHost;

  constructor(mcp: McpSession, host: RegistrationHost) {
    this.mcp = mcp;
    this.host = host;
    mcp.onSettled = (status) => this.connectionSettled(status);
  }

  open(opening: Promise<void>): void {
    const work = opening.then(() => this.register(), () => this.fail());
    if (this.mcp.connections.length) this.track(work);
  }

  async retry(id: string): Promise<void> {
    const previous = this.settling;
    const work = (async () => {
      await previous;
      await this.registered();
      if (!this.host.quiet()) throw new Error(RETRY_REFUSED);
      await this.mcp.retry(id);
      if (!this.mcp.status().some((status) => status.id === id && status.state === "connected")) this.unregistered = true;
      await this.register(false);
    })();
    this.track(work.catch(() => {}));
    await work;
  }

  /** What a turn still waits for, or undefined when it can start now. */
  ready(): Promise<void> | undefined {
    if (this.turnRunning) return undefined;
    if (this.settling && !this.wait?.elapsed) {
      this.announce();
      return Promise.race([this.settling, this.startWait().done]);
    }
    return this.registering || (this.unregistered && this.host.quiet()) ? this.register() : undefined;
  }

  /** Workflow Steps wait for every connection, however long each takes. */
  settled(): Promise<void> | undefined {
    if (!this.settling && !this.registering) return undefined;
    return Promise.resolve(this.settling).then(() => this.registered());
  }

  /** The servers this turn starts without, the first time one does. */
  missing(): string[] {
    if (!this.wait?.elapsed || this.wait.noticed) return [];
    this.wait.noticed = true;
    return this.connecting();
  }

  turnStarted(): void {
    this.turnRunning = true;
    this.announced = false;
  }

  turnEnded(): void {
    this.turnRunning = false;
    if (this.announced) this.host.waiting([]);
    this.announced = false;
    void this.register();
  }

  private startWait() {
    if (this.wait) return this.wait;
    let resolve!: () => void;
    const done = new Promise<void>((finish) => { resolve = finish; });
    const wait = { elapsed: false, noticed: false, done,
      timer: setTimeout(() => { wait.elapsed = true; resolve(); }, TURN_WAIT_MS) };
    return this.wait = wait;
  }

  private announce(): void {
    const servers = this.connecting();
    if (!servers.length) return;
    this.announced = true;
    this.host.waiting(servers);
  }

  private connecting(): string[] {
    const ids = this.mcp.status().filter(({ state }) => state === "connecting").map(({ id }) => id);
    return this.mcp.connections.filter(({ id }) => ids.includes(id)).map(({ name }) => name);
  }

  private connectionSettled(status: McpStatus): void {
    if (status.state === "connected") this.unregistered = true;
    if (this.announced && !this.turnRunning) this.announce();
    if (this.wait?.elapsed) void this.register();
  }

  private track(work: Promise<void>): void {
    const settling = work.then(() => {
      if (this.settling !== settling) return;
      this.settling = undefined;
      clearTimeout(this.wait?.timer);
      this.wait = undefined;
    });
    this.settling = settling;
  }

  private async registered(): Promise<void> {
    while (this.registering) await this.registering.catch(() => {});
  }

  private async register(report = true): Promise<void> {
    while (this.registering) await this.registering.catch(() => {});
    if (!this.unregistered || !this.host.quiet()) return;
    this.unregistered = false;
    this.registering = this.host.refresh().finally(() => { this.registering = undefined; });
    try { await this.registering; }
    catch (error) {
      if (!report) { this.mcp.registrationFailed(); throw error; }
      this.fail();
    }
  }

  private fail(): void {
    this.mcp.registrationFailed();
    this.host.failed();
  }
}
