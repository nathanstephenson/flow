import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  applyPatch,
  formatDuration,
  loadConfig,
  type Config,
  type Settings,
  type SettingsPatch,
  type SummaryModel,
} from "./config.ts";
import { DEFAULT_WORKFLOW_RUNTIME, type BackendRuntimeSettings, type DictationSettings, type FilesystemIsolationMode, type FilesystemIsolationStatus, type SandboxSharing } from '../protocol/settings.ts';
import {
  detectFilesystemIsolationSupport,
  type FilesystemIsolationSupport,
  type FilesystemIsolationSupportDetector,
} from '../isolation/support.ts';
import { detectSandboxSupport, type SandboxSupport, type SandboxSupportDetector } from '../isolation/sandbox.ts';
import type { UpdateChannel } from '../protocol/update.ts';
import { expandHome } from "./projects.ts";
import { defaultStateRoot } from "./store.ts";

/**
 * The one owner of `<stateRoot>/config.json`.
 *
 * Everything that needs a setting reads *through* this rather than being handed a copy at startup.
 * That is the whole point: the reaper asks for the retention window at each sweep and the HTTP
 * surface asks for the Settings on each request, so an edit takes effect without restarting the
 * daemon — and there is no second copy to go stale. Shaped after TranscriptStore, its neighbour:
 * a root in the constructor, synchronous fs, no cleverness.
 *
 * Reading is lenient and writing is strict, and the asymmetry is deliberate — see `applyPatch` in
 * ./config.ts for why.
 */
export class ConfigStore {
  private readonly path: string;
  private readonly root: string;
  private config: Config;
  private isolationSupport: FilesystemIsolationSupport | undefined;
  private isolationInitialization: Promise<void> | undefined;
  private readonly isolationDetector: FilesystemIsolationSupportDetector;
  private readonly sandboxDetector: SandboxSupportDetector;
  private sandbox: SandboxSupport | undefined;
  /** Why part of the file on disk was ignored, for the daemon to print on the way up. */
  readonly warning: string | undefined;

  constructor(root: string = defaultStateRoot(), detector: FilesystemIsolationSupportDetector = detectFilesystemIsolationSupport,
    sandboxDetector: SandboxSupportDetector = detectSandboxSupport) {
    this.isolationDetector = detector;
    this.sandboxDetector = sandboxDetector;
    this.root = root;
    this.path = join(root, "config.json");
    const loaded = loadConfig(root);
    this.config = loaded.config;
    this.warning = loaded.warning;
  }

  /**
   * Probe once, including concurrent callers, and latch the automatic startup decision.
   * A later failed restricted launch must never turn this policy off.
   */
  async initializeFilesystemIsolation(): Promise<void> {
    this.isolationInitialization ??= Promise.resolve().then(() => Promise.all([
      this.isolationDetector({ stateRoot: this.root }).then(
        (support) => { this.isolationSupport = { ...support }; },
        (error: unknown) => { this.isolationSupport = { supported: false, reason: error instanceof Error ? error.message : String(error) }; }),
      this.sandboxDetector({ stateRoot: this.root }).then(
        (support) => { this.sandbox = support; },
        (error: unknown) => { this.sandbox = { supported: false, reason: error instanceof Error ? error.message : String(error) }; }),
    ])).then(() => {});
    await this.isolationInitialization;
  }

  /** Pending automatic selection is fail-closed; an explicit restricted mode stays selected even if unsupported. */
  readonly filesystemIsolationMode = (): FilesystemIsolationMode =>
    this.config.filesystemIsolation ?? (this.isolationSupport?.supported ?? true ? "bubblewrap" : "none");

  readonly filesystemIsolationStatus = (): FilesystemIsolationStatus => ({
    mode: this.filesystemIsolationMode(),
    automatic: this.config.filesystemIsolation === undefined,
    checking: this.isolationSupport === undefined || this.sandbox === undefined,
    supported: this.isolationSupport?.supported ?? false,
    ...(this.isolationSupport?.reason === undefined ? {} : { reason: this.isolationSupport.reason }),
    sandbox: this.sandbox?.supported ? { supported: true, path: this.sandbox.path } : { supported: false, reason: this.sandbox?.reason ?? "Checking the sandbox provider." },
  });

  readonly sandboxSupport = (): SandboxSupport | undefined => this.sandbox;

  /** Read when a sandbox-mode Backend Session starts. */
  readonly sandboxSharing = (): SandboxSharing => this.config.sandboxSharing ?? "session";

  readonly updateSourceBranch = (): boolean => this.config.worktrees?.updateSource === true;

  readonly updateChannel = (): UpdateChannel => this.config.updateChannel ?? "stable";

  readonly dictation = (): DictationSettings => this.config.dictation ?? {};

  readonly backendRuntimes = (): BackendRuntimeSettings => this.config.backendRuntimes ?? {};

  /** The current Config, in the file's own units. Cheap: held in memory, not re-read. */
  current(): Config {
    return this.config;
  }

  /** The current Settings, in the wire's units — a duration a person can read and edit. */
  view(): Settings {
    return settingsOf(this.config);
  }

  /**
   * How long a Settled Agent Session survives, asked fresh. This is what the SessionHost is given.
   *
   * A bound method rather than the store itself, so `SessionHost` needs to know nothing about
   * config.json — it owns Agent Sessions, and a file full of typefaces is not its business.
   */
  readonly retention = (): number | "never" => this.config.retention.settled;

  readonly idleTimeout = (): number | "never" | undefined => this.config.idleTimeout;

  /**
   * The Project Root as an absolute path, asked fresh, or undefined when none is configured.
   *
   * The expanded counterpart to `view().projects.root`, which reports the string as typed. Both are
   * needed and they are not interchangeable: the Settings page has to read back the `~` its reader
   * wrote, and the walk has to be given a path the filesystem understands. Retention makes exactly
   * the same split for the same reason — milliseconds for the reaper, `"1d"` for the person.
   */
  readonly projectRoot = (): string | undefined => {
    const root = this.config.projects?.root;
    return root === undefined ? undefined : expandHome(root);
  };

  /**
   * The Project Root exactly as it was written, unexpanded, for resolving `include` entries against.
   *
   * Separate from `projectRoot()` because the resolver in ./projects.ts expands as it goes and
   * handing it an already-expanded root would be harmless but would put the same rule in two
   * places.
   */
  readonly rawProjectRoot = (): string | undefined => this.config.projects?.root;

  /** The opted-in Projects, as configured. Empty when none — see `Projects.include`. */
  readonly projectInclude = (): readonly string[] => this.config.projects?.include ?? [];

  /**
   * The Standing Authorisations, asked fresh. Empty when none has been granted.
   *
   * Read at Backend Session create time rather than watched, which is why this is a getter and not a
   * subscription: ADR 0009 rejected the observer shape, and a grant made in one Agent Session
   * reaching every other live one would be exactly that. A session that has not asked does not care,
   * and one that asks again after a grant elsewhere prompts once more and then picks the list up on
   * its next Revive.
   */
  readonly standingAuthorisations = (): readonly string[] => this.config.permissions?.allow ?? [];

  readonly mcpConnections = () => structuredClone(this.config.mcp ?? []);

  /**
   * The Default Model for one Backend Adapter, asked fresh, or undefined when none is configured.
   *
   * Read once when an Agent Session is created and never again — see `SessionHost.create`. A bound
   * method rather than the store itself, for the reason `retention` is one.
   */
  readonly defaultModel = (backend: string): string | undefined => this.config.providers?.defaults?.[backend];

  readonly autoCompaction = (backend: string) => structuredClone(this.config.providers?.autoCompaction?.[backend]);

  readonly compactionModel = (backend: string): string | undefined => this.config.providers?.compactionModels?.[backend];

  readonly defaultBackend = (): string | undefined => this.config.providers?.defaultBackend;

  /** The Summary Model, asked fresh. Undefined means no Agent Session is named by a model. */
  readonly summaryModel = (backend?: string): SummaryModel | undefined => {
    const providers = this.config.providers;
    if (backend === undefined) return providers?.summary;
    const summary = providers?.summaries?.[backend];
    if (summary) return { backend, ...summary };
    return providers?.summary?.backend === backend ? providers.summary : undefined;
  };

  readonly tourModel = (backend: string) => this.config.providers?.tours?.[backend];

  readonly defaultPermissionMode = (backend: string) => this.config.providers?.permissionModes?.[backend];

  readonly defaultEffort = (backend: string) => this.config.providers?.efforts?.[backend];

  /**
   * Grant a Standing Authorisation for one tool — what an Always decision leaves behind.
   *
   * Additive, and the one write on this store that is: `update` replaces the list wholesale, which is
   * right for a client sending the list it wants but wrong for a single click, where two sessions
   * granting different tools at once would each erase the other's. Idempotent, so a second click on
   * a tool already granted writes nothing.
   *
   * A bound method rather than the store itself, for the reason `retention` is one: `SessionHost`
   * owns Agent Sessions, and it must not become the owner of config.json to do this.
   */
  readonly allowTool = (name: string): void => {
    const granted = this.standingAuthorisations();
    if (granted.includes(name)) return;
    this.update({ permissions: { allow: [...granted, name] } });
  };

  /**
   * Merge a patch in, write it out, and report the result. Throws ConfigError on anything unusable,
   * having changed nothing.
   *
   * Read-modify-write against the file rather than against `this.config`, so a key no version of
   * this daemon has heard of survives being edited around. Someone who hand-wrote a field we do not
   * parse yet should not lose it because they later changed a font in a browser.
   */
  update(patch: SettingsPatch): Settings {
    const next = applyPatch(this.config, patch);

    const document: Record<string, unknown> = { ...this.readRaw(), ...settingsOf(next) };
    // A section that is now *absent* has to be deleted, not merely left unwritten. The merge above
    // preserves whatever the file already holds — which is what keeps a hand-written key this
    // daemon has never heard of alive, and would otherwise keep a Project Root that the patch just
    // cleared. Both optional sections can be cleared, so both are deleted when absent — and for
    // `permissions` that is not tidiness: a section left behind would keep a Standing Authorisation
    // the human had just revoked.
    // Keep automatic selection absent, including after reset or a leniently ignored disk value.
    // Persisting the resolved default here would pin the next host to today's probe result.
    if (next.filesystemIsolation === undefined) delete document["filesystemIsolation"];
    if (next.idleTimeout === undefined) delete document["idleTimeout"];
    if (next.projects === undefined) delete document["projects"];
    if (next.permissions === undefined) delete document["permissions"];
    if (next.providers === undefined) delete document["providers"];

    mkdirSync(this.root, { recursive: true });
    // Written beside the target and renamed over it: a crash mid-write leaves the old config intact
    // rather than a truncated one, and `loadConfig` treats a truncated file as "use the defaults" —
    // which would silently reset every setting on the next start.
    const scratch = `${this.path}.${process.pid}.tmp`;
    writeFileSync(scratch, `${JSON.stringify(document, null, 2)}\n`);
    renameSync(scratch, this.path);

    this.config = next;
    return this.view();
  }

  /** The file as it stands, verbatim. An unreadable or non-object file contributes nothing. */
  private readRaw(): Record<string, unknown> {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.path, "utf8"));
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
      return parsed as Record<string, unknown>;
    } catch {
      return {};
    }
  }
}

/**
 * A Config as Settings: durations back in the form they were written in.
 *
 * One function for both the wire and the file, because they *are* the same shape — the file is the
 * thing a person edits and the wire carries what they typed. Two functions here would be two chances
 * for `/api/config` to report a value the file does not hold.
 */
function settingsOf(config: Config): Settings {
  const { retention: { settled }, idleTimeout } = config;
  return {
    retention: { settled: settled === "never" ? "never" : formatDuration(settled) },
    fonts: config.fonts,
    mcp: config.mcp ?? [],
    workflowRuntime: { ...DEFAULT_WORKFLOW_RUNTIME, ...config.workflowRuntime },
    ...(config.filesystemIsolation === undefined ? {} : { filesystemIsolation: config.filesystemIsolation }),
    ...(config.sandboxSharing === undefined ? {} : { sandboxSharing: config.sandboxSharing }),
    ...(idleTimeout === undefined ? {} : { idleTimeout: idleTimeout === "never" ? idleTimeout : formatDuration(idleTimeout) }),
    ...(config.updateChannel === undefined ? {} : { updateChannel: config.updateChannel }),
    ...(config.setup === undefined ? {} : { setup: config.setup }),
    ...(config.worktrees === undefined ? {} : { worktrees: config.worktrees }),
    ...(config.dictation === undefined ? {} : { dictation: config.dictation }),
    ...(config.backendRuntimes === undefined ? {} : { backendRuntimes: config.backendRuntimes }),
    // Omitted rather than defaulted when there is no Project Root, which is what
    // `Settings["projects"]` being optional means — see src/protocol/settings.ts.
    ...(config.projects === undefined ? {} : { projects: config.projects }),
    ...(config.permissions === undefined ? {} : { permissions: config.permissions }),
    ...(config.providers === undefined ? {} : { providers: config.providers }),
  };
}
