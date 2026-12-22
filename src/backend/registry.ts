import { WorkerBackend } from "./worker/index.ts";
import { FakeBackend } from "./fake/index.ts";
import type { SessionHost } from "../daemon/host.ts";

export function registerBackends(host: SessionHost): void {
  const stateRoot = host.filesystemStateRoot();
  const policy = { ...(stateRoot ? { stateRoot } : {}), isolationMode: () => host.filesystemIsolationMode(), sandbox: () => host.sandboxSupport(),
    sharedSandbox: () => host.sharedSandbox() };
  host.registerBackend(new WorkerBackend({ backend: "claude", ...policy, backendRuntime: () => host.backendRuntime("claude") }));
  host.registerBackend(new WorkerBackend({ backend: "pi", ...policy, backendRuntime: () => host.backendRuntime("pi") }));
  host.registerBackend(new FakeBackend());
}
