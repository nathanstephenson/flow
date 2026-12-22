import { execFile, execFileSync } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, join } from "node:path";
import { isSea } from "node:sea";
import type { BackendRuntimeName, BackendRuntimeSettings, BackendRuntimeStatus } from "../protocol/settings.ts";
import { findExecutable } from "../workflows/runtime-settings.ts";
import { npmExecutable } from "../cli/update.ts";
import { piPackageRoot } from "../backend/pi/package.ts";
import { compareVersions, ReleaseChecker } from "./release-checker.ts";

/** `claudePath` or `piPackage` is set only when Flow uses the installed copy; `key` changes with its realpath and version. */
export type BackendRuntime = Pick<BackendRuntimeStatus, "path" | "source" | "version" | "warning"> & { claudePath?: string; piPackage?: string; key?: string };

const packages: Record<BackendRuntimeName, string> = { claude: "@anthropic-ai/claude-code", pi: "@earendil-works/pi-coding-agent" };

export const backendRuntimeNames = Object.keys(packages) as BackendRuntimeName[];

function bundledManifest(name: string): Record<string, unknown> | undefined {
  for (const root of createRequire(import.meta.url).resolve.paths(name) ?? []) {
    try { return JSON.parse(readFileSync(join(root, name, "package.json"), "utf8")); } catch {}
  }
  return undefined;
}

const versions = new Map<string, { stamp: string; version?: string }>();

function binaryVersion(path: string): { realpath: string; version?: string } | undefined {
  let realpath: string, stamp: string;
  try {
    realpath = realpathSync(path);
    const stat = statSync(realpath);
    stamp = `${stat.mtimeMs}:${stat.size}`;
  } catch { return undefined; }
  const cached = versions.get(realpath);
  if (cached?.stamp !== stamp) {
    let version: string | undefined;
    try { version = /\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?/.exec(execFileSync(path, ["--version"], { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "ignore"] }))?.[0]; }
    catch {}
    versions.set(realpath, { stamp, ...(version ? { version } : {}) });
  }
  const version = versions.get(realpath)?.version;
  return { realpath, ...(version ? { version } : {}) };
}

const ownBins = new Set((createRequire(import.meta.url).resolve.paths("") ?? []).map(root => join(root, ".bin")));

/** `npm start` puts Flow's own `node_modules/.bin` on PATH, and the bundled copy there is not an installed one. */
const withoutOwnBin = (path: string) => path.split(delimiter).filter(entry => !ownBins.has(entry)).join(delimiter);

const atLeast =(version: string | undefined, floor: string) => version !== undefined && compareVersions(version, floor) >= 0;

/**
 * Claude: FLOW_CLAUDE_PATH, then the setting, then PATH. Pi: the setting, then PATH. Else the bundled copy.
 * An installed copy older than the bundled one is reported but not used; FLOW_CLAUDE_PATH has no floor.
 */
export function resolveBackendRuntime(name: BackendRuntimeName, settings: BackendRuntimeSettings, env: NodeJS.ProcessEnv = process.env): BackendRuntime {
  const override = name === "claude" ? env.FLOW_CLAUDE_PATH : undefined;
  const setting = settings[name]?.path;
  const found = override || setting ? undefined : findExecutable(name, withoutOwnBin(env.PATH ?? ""));
  const runtime: BackendRuntime = override ? { path: override, source: "env" }
    : setting ? { path: setting, source: "setting" }
    : found ? { path: found, source: "path" }
    : { source: "bundled" };
  if (!runtime.path) return runtime;
  if (name === "claude") {
    const binary = binaryVersion(runtime.path);
    const version = binary?.version;
    const floor = bundledManifest("@anthropic-ai/claude-agent-sdk")?.claudeCodeVersion;
    const reported = { ...runtime, ...(version ? { version } : {}) };
    if (runtime.source === "env" || (binary && (typeof floor !== "string" || atLeast(version, floor)))) {
      return { ...reported, claudePath: runtime.path, key: `${binary?.realpath}@${version}` };
    }
    return { ...reported, warning: `Claude Code ${version ?? "of unknown version"} at ${runtime.path} is older than ${String(floor)}, which this Flow needs; Flow uses its bundled copy.` };
  }
  if (isSea()) return { ...runtime, warning: "A single-executable Flow uses the Pi installed beside it." };
  const external = piPackageRoot(runtime.path);
  if (!external) return { ...runtime, warning: `${runtime.path} is not an npm install of Pi; Flow uses its bundled Pi.` };
  const { version } = external;
  const bundled = String(bundledManifest(packages.pi)?.version);
  const reported = { ...runtime, ...(version ? { version } : {}) };
  if (version?.split(".")[0] === bundled.split(".")[0] && atLeast(version, bundled)) {
    return { ...reported, piPackage: external.root, key: `${external.root}@${version}` };
  }
  return { ...reported, warning: `Pi ${version ?? "of unknown version"} at ${external.root} is not Pi ${bundled.split(".")[0]}.x at ${bundled} or later, which this Flow needs; Flow uses its bundled Pi.` };
}

export class BackendRuntimeRefusal extends Error {}

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 10 * 60_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr.trim().slice(-2000) || error.message));
      else resolve(stdout);
    });
  });
}

type BackendRuntimeServiceOptions = {
  settings: () => BackendRuntimeSettings;
  save: (settings: BackendRuntimeSettings) => void;
  changed: (name: BackendRuntimeName) => void;
  fetch?: typeof fetch;
};

/** Installs and updates the Claude Code and Pi binaries, and reports their versions. One job at a time per backend. */
export class BackendRuntimeService {
  private readonly options: BackendRuntimeServiceOptions;
  private readonly latest = new Map<BackendRuntimeName, string>();
  private readonly jobs = new Map<BackendRuntimeName, BackendRuntimeStatus["job"]>();
  private readonly checkers: Record<BackendRuntimeName, ReleaseChecker>;

  constructor(options: BackendRuntimeServiceOptions) {
    this.options = options;
    this.checkers = { claude: this.checker("claude"), pi: this.checker("pi") };
  }

  private checker(name: BackendRuntimeName): ReleaseChecker {
    return new ReleaseChecker({ packageName: packages[name], ...(this.options.fetch ? { fetch: this.options.fetch } : {}) });
  }

  resolve(name: BackendRuntimeName): BackendRuntime {
    return resolveBackendRuntime(name, this.options.settings());
  }

  status(name: BackendRuntimeName): BackendRuntimeStatus {
    const { path, source, version, warning } = this.resolve(name);
    void this.checkers[name].check().then((result) => { if ("latestVersion" in result) this.latest.set(name, result.latestVersion); });
    const latest = this.latest.get(name);
    return { ...(path ? { path } : {}), source, ...(version ? { version } : {}), ...(latest ? { latest } : {}), ...(warning ? { warning } : {}),
      job: this.jobs.get(name) ?? { state: "idle" } };
  }

  /** The path or version may have changed. */
  reset(name: BackendRuntimeName): void {
    this.options.changed(name);
  }

  install(name: BackendRuntimeName): BackendRuntimeStatus {
    const runtime = this.resolve(name);
    if (runtime.source !== "bundled") throw new BackendRuntimeRefusal(`${name} is already installed at ${runtime.path}`);
    return this.start(name, "installing", async () => {
      const npm = npmExecutable();
      await run(npm, ["install", "--global", packages[name]]);
      const installed = join((await run(npm, ["prefix", "--global"])).trim(), "bin", name);
      const found = findExecutable(name, withoutOwnBin(process.env.PATH ?? ""));
      if (!found || realpathSync(found) !== realpathSync(installed)) this.options.save({ [name]: { path: installed } });
    });
  }

  update(name: BackendRuntimeName): BackendRuntimeStatus {
    const { path } = this.resolve(name);
    if (!path) throw new BackendRuntimeRefusal(`${name} is the bundled copy; install it first`);
    return this.start(name, "updating", () => run(path, ["update"]));
  }

  private start(name: BackendRuntimeName, state: "installing" | "updating", work: () => Promise<unknown>): BackendRuntimeStatus {
    const current = this.jobs.get(name)?.state;
    if (current === "installing" || current === "updating") throw new BackendRuntimeRefusal(`${name} is already ${current}`);
    this.jobs.set(name, { state });
    void work().then(
      () => { this.jobs.set(name, { state: "idle" }); },
      (error: unknown) => { this.jobs.set(name, { state: "failed", reason: error instanceof Error ? error.message : String(error) }); },
    ).finally(() => this.reset(name));
    return this.status(name);
  }
}
