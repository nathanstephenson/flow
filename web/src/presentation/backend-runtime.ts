import type { BackendRuntimeName, BackendRuntimeStatus } from "../../../src/protocol/settings.ts";

const CORE = /^(\d+)\.(\d+)\.(\d+)/;

export function runtimeUpdate(status: BackendRuntimeStatus): string | undefined {
  if (!status.path || !status.version || !status.latest) return undefined;
  const latest = CORE.exec(status.latest), version = CORE.exec(status.version);
  if (!latest || !version) return undefined;
  for (let index = 1; index <= 3; index += 1) {
    const difference = Number(latest[index]) - Number(version[index]);
    if (difference) return difference > 0 ? status.latest : undefined;
  }
  return undefined;
}

export function runtimeBadge(statuses: Partial<Record<BackendRuntimeName, BackendRuntimeStatus>> | undefined): "Install" | "Update" | undefined {
  const all = Object.values(statuses ?? {});
  if (all.some((status) => status.source === "bundled")) return "Install";
  if (all.some((status) => runtimeUpdate(status))) return "Update";
  return undefined;
}
