import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, sep } from "node:path";
import { canonicalRoot } from "../cli/install-guard.ts";
import { defaultStateRoot } from "../daemon/store.ts";
import { createSandbox, sandboxMounts, sandboxUnavailable, type Sandbox, type SandboxMount, type SandboxProvider } from "./sandbox.ts";

/** The fixed folder of one state root for Workflow builder Scopes, the Summary Model Scope and temporary sandbox state, so that one mount covers them. */
export function workflowBuilderFolder(stateRoot = defaultStateRoot()): string {
  const root = canonicalRoot(stateRoot);
  const suffix = root === canonicalRoot(join(homedir(), ".flow")) ? "" : `-${createHash("sha256").update(root).digest("hex").slice(0, 16)}`;
  const path = join(tmpdir(), `flow-workflow-builders${suffix}`);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return realpathSync(path);
}

/** The empty, neutral Scope of every throwaway Summary Model session. It is in the builder folder, so a shared VM mounts it. */
export function summaryFolder(stateRoot?: string): string {
  const path = join(workflowBuilderFolder(stateRoot), "summary");
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return path;
}

type BackendMounts = (scope: string) => { writable: string[]; readable: string[] };

/** One VM for all sandbox sessions of a Session Host. sbx cannot add mounts after create, so it mounts fixed roots. */
export class SharedSandbox {
  private vm: { sandbox: Sandbox; mounts: SandboxMount[] } | undefined;
  private readonly holds = new Set<{ evict: (() => void) | undefined; released: Promise<void> }>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly stateRoot: string;
  private readonly projectRoot: () => string | undefined;
  private readonly backendMounts: BackendMounts;
  constructor(stateRoot: string, projectRoot: () => string | undefined, backendMounts: BackendMounts = () => ({ writable: [], readable: [] })) {
    this.stateRoot = stateRoot; this.projectRoot = projectRoot; this.backendMounts = backendMounts;
  }

  /** Project Root, Worktrees folder and builder folder hold shared Scopes; the sessions folder holds session state. */
  roots(): string[] {
    const projectRoot = this.projectRoot();
    if (!projectRoot) throw new Error(`${sandboxUnavailable().message}: a shared sandbox needs a Project Root`);
    const worktrees = join(this.stateRoot, "worktrees"), sessions = join(this.stateRoot, "sessions"), executions = join(this.stateRoot, "workflow-schedules", "executions");
    for (const path of [worktrees, sessions, executions]) mkdirSync(path, { recursive: true });
    return [realpathSync(projectRoot), realpathSync(worktrees), workflowBuilderFolder(this.stateRoot), realpathSync(sessions), realpathSync(executions)];
  }

  /** Single-flight: creates the VM when none fits the mounts and every session that holds it can be evicted. */
  acquire(provider: SandboxProvider, workspace: string, mounts: SandboxMount[], signal?: AbortSignal, evict?: () => void) {
    const next = this.queue.then(() => this.take(provider, workspace, mounts, signal, evict));
    this.queue = next.catch(() => {});
    return next;
  }

  private async take(provider: SandboxProvider, workspace: string, mounts: SandboxMount[], signal?: AbortSignal, evict?: () => void) {
    let startup = { remove: 0, create: 0 };
    const missing = mounts.filter((mount) => !this.vm?.mounts.some((vm) =>
      (mount.path === vm.path || mount.path.startsWith(vm.path + sep)) && (mount.readOnly || !vm.readOnly)));
    if (this.vm && missing.length) {
      const holds = [...this.holds];
      if (holds.some((hold) => !hold.evict)) throw new Error(`${sandboxUnavailable().message}: the shared sandbox is in use and does not mount ${missing.map((mount) => mount.path).join(", ")}`);
      for (const hold of holds) hold.evict!();
      await Promise.all(holds.map((hold) => hold.released));
      await this.vm.sandbox.close();
      this.vm = undefined;
    }
    if (!this.vm) {
      const folder = join(this.stateRoot, "sandbox");
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const name = `flow-shared-${createHash("sha256").update(this.stateRoot).digest("hex").slice(0, 16)}`;
      const union = this.withBackendMounts(workspace, mounts);
      const sandbox = await createSandbox(provider, { name, workspace, mounts: union, env: {} }, join(folder, "shared.json"), signal);
      this.vm = { sandbox, mounts: union };
      startup = sandbox.startup;
    }
    const unhold = this.vm.sandbox.hold();
    let release!: () => void;
    const entry = { evict, released: new Promise<void>((resolve) => { release = resolve; }) };
    this.holds.add(entry);
    return { sandbox: this.vm.sandbox, startup, release: () => { if (this.holds.delete(entry)) { unhold(); release(); } } };
  }

  private withBackendMounts(workspace: string, mounts: SandboxMount[]): SandboxMount[] {
    const { writable, readable } = this.backendMounts(workspace);
    const paths = (readOnly: boolean) => mounts.filter((mount) => mount.readOnly === readOnly).map((mount) => mount.path);
    return sandboxMounts([...paths(false), ...writable.filter(existsSync)], [...paths(true), ...readable.filter(existsSync)])
      .map((mount) => mounts.find((own) => own.path === mount.path && own.readOnly === mount.readOnly) ?? mount);
  }

  owns(sandbox: Sandbox): boolean {
    return this.vm?.sandbox === sandbox;
  }

  /** Removes the VM when the Session Host stops, after every hold is released. */
  async close(): Promise<void> {
    await this.queue;
    await this.vm?.sandbox.close();
  }
}
