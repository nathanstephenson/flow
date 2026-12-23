import { spawn, type ChildProcess } from "node:child_process";
import { encodeFrame, frameDecoder } from "./frames.ts";
import { existsSync } from "node:fs";
import { isSea } from "node:sea";
import { fileURLToPath } from "node:url";

/** A wrapper can replace command/args to enter a sandbox without changing the framed stdio contract. */
export type WorkerLaunchOptions = {
  command?: string;
  args?: string[];
  entry?: string;
  execArgv?: string[];
  env?: NodeJS.ProcessEnv;
  /** Trusted host-selected working directory; never a worker/model supplied value. */
  cwd?: string;
  /** Host-owned mount descriptors consumed by the isolation launcher before worker exec. */
  stdioFds?: number[];
  shutdownTimeoutMs?: number;
  startupTimeoutMs?: number;
  diagnosticsWindowMs?: number;
};

const sdkShadowWarning = /^\(node:\d+\) \[CLAUDE_SDK_CAN_USE_TOOL_SHADOWED\].*\n(?:\(Use `node --trace-warnings .*\n)?/gm;

export function workerEntry(launcher: string): string {
  if (launcher.endsWith(".ts")) return fileURLToPath(new URL("./entry.ts", launcher));
  const bundle = fileURLToPath(new URL("../../../build/backend-worker.mjs", launcher));
  return existsSync(bundle) ? bundle : fileURLToPath(new URL("./entry.js", launcher));
}

export function workerCommand(options: WorkerLaunchOptions = {}): { command: string; args: string[] } {
  const source = import.meta.url.endsWith(".ts");
  const entry = options.entry ?? workerEntry(import.meta.url);
  const args = options.args ?? (isSea() && !options.entry
    ? ["--flow-backend-worker"]
    : [...(options.execArgv ?? (source ? ["--experimental-strip-types"] : [])), entry]);
  return { command: options.command ?? process.execPath, args };
}

export function launchWorker(options: WorkerLaunchOptions = {}) {
  const { command, args } = workerCommand(options);
  const child = spawn(command, args, {
    env: { ...process.env, ...options.env, FLOW_BACKEND_WORKER: "1" },
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    detached: process.platform !== "win32",
    stdio: ["pipe", "pipe", "pipe", ...(options.stdioFds ?? [])],
  });
  child.stdin?.on("error", () => {});
  // Drain diagnostics so a chatty SDK cannot block on stderr. Keep only a bounded, recent failure tail.
  const windowMs = options.diagnosticsWindowMs ?? 10_000;
  let diagnostics: { at: number; text: string }[] = [];
  const recent = () => diagnostics.filter(({ at }) => at >= performance.now() - windowMs);
  child.stderr?.on("data", (chunk: Buffer) => {
    diagnostics = [...recent(), { at: performance.now(), text: chunk.toString() }];
    while (diagnostics.length > 1 && diagnostics.reduce((length, { text }) => length + text.length, 0) > 8192) diagnostics.shift();
  });
  const exited = new Promise<void>((resolve) => {
    child.once("close", () => resolve());
  });
  let stopping: Promise<void> | undefined;
  return {
    child,
    exited,
    send: (message: unknown, callback: (error?: Error | null) => void) => {
      if (!child.stdin?.writable) throw new Error("Backend worker disconnected");
      child.stdin.write(encodeFrame(message), callback);
    },
    onMessage: (listener: (message: unknown) => void, onError: (error: Error) => void) => {
      const decode = frameDecoder(listener);
      child.stdout?.on("data", (chunk: Buffer) => {
        try { decode(chunk); } catch (error) { onError(error as Error); }
      });
    },
    diagnostics: () => recent().map(({ text }) => text).join("").replace(sdkShadowWarning, "").slice(-8192).trim(),
    /** Await the process, then kill its entire process group if cooperative disposal stalled. */
    stop: (graceful: () => Promise<unknown>) => stopping ??= (async () => {
      let timer: NodeJS.Timeout | undefined;
      try {
        const cooperative = Promise.resolve().then(graceful).catch(() => {}).then(() => exited);
        const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, options.shutdownTimeoutMs ?? 5000); });
        await Promise.race([cooperative, exited, timeout]);
        // Also clean up detached descendants after an unexpected exit of their leader.
        await killWorkerTree(child);
        await exited;
      } finally { clearTimeout(timer); }
    })(),
  };
}

export async function killWorkerTree(child: ChildProcess): Promise<void> {
  if (!child.pid) return;
  if (process.platform === "win32") {
    await new Promise<void>((resolve) => {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      killer.once("error", () => resolve());
      killer.once("close", () => resolve());
    });
  } else {
    try { process.kill(-child.pid, "SIGKILL"); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const exited = child.exitCode !== null || child.signalCode !== null;
      if (code !== "ESRCH" && !(code === "EPERM" && exited)) throw error;
    }
  }
}
