import { mcpConnectionsSchema, type McpConnection } from "../protocol/mcp.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  DEFAULT_CHROME_FONT,
  DEFAULT_MONOSPACE_FONT,
  defaultFonts,
  type Fonts,
} from "../protocol/fonts.ts";
import {
  DEFAULT_WORKFLOW_RUNTIME,
  type BackendRuntimeSettings,
  type DictationSettings,
  WHISPER_MODELS,
  type FilesystemIsolationMode,
  type SandboxSharing,
  type SetupSettings,
  type WorkflowRuntimeSettings,
  type WorktreeSettings,
  formatDuration,
  parseDuration,
  type Settings,
  type SettingsPatch,
} from "../protocol/settings.ts";
import type { UpdateChannel } from "../protocol/update.ts";
import type { EffortLevel } from "../protocol/events.ts";
import { EFFORT_ORDER } from "../backend/effort.ts";

/**
 * The Session Host's configuration file: `<stateRoot>/config.json`, beside daemon.json and
 * sessions/.
 *
 * Retention governs a machine-wide store of Agent Sessions spanning many Scopes, which is why this
 * lives in the state root rather than in a working directory. A config file that cannot be read is
 * a warning and not a failure: a typo should not stop the daemon that owns your Presentation
 * Transcripts from starting — and that rule holds for every section below, which is why each is
 * parsed independently and a bad one costs only its own defaults.
 */

export type Retention = {
  /** How long a Settled Agent Session survives before it is reaped. `"never"` disables reaping. */
  settled: number | "never";
};

/**
 * The typefaces live in the protocol, not here: both the host that serves them and the client that
 * draws with them need the same defaults (src/protocol/fonts.ts).
 */
export type { Fonts };
export { DEFAULT_CHROME_FONT, DEFAULT_MONOSPACE_FONT };

/**
 * The file's own shape, which is not quite the wire's: retention is milliseconds here because that
 * is what the reaper compares against, and a duration string there because that is what a person
 * typed. `view()` on the ConfigStore is where the two meet.
 */
export type Config = {
  /** Omitted means automatic; resolved runtime defaults are never written here. */
  filesystemIsolation?: FilesystemIsolationMode;
  sandboxSharing?: SandboxSharing;
  idleTimeout?: number | "never";
  updateChannel?: UpdateChannel;
  setup?: SetupSettings;
  mcp?: McpConnection[];
  workflowRuntime?: WorkflowRuntimeSettings;
  worktrees?: WorktreeSettings;
  dictation?: DictationSettings;
  backendRuntimes?: BackendRuntimeSettings;
  retention: Retention;
  fonts: Fonts;
  /**
   * The Project Root, as typed — tilde and all. Absent when none is configured, which is not a
   * defaulted value but a real state: the Session Host then offers no Projects at all.
   *
   * Expanded at the point of use rather than here, by `expandHome` in ./projects.ts, for the reason
   * retention is stored in milliseconds and reported as `"1d"`: the file holds what a person wrote
   * and has to be able to read back.
   */
  projects?: Projects;
  /**
   * The Standing Authorisations. Absent when none has been granted, which is a real state and not a
   * defaulted value: a machine that has never answered a Permission Prompt with Always has none.
   */
  permissions?: Permissions;
  /**
   * The Default Models and the Summary Model. Absent when neither has been chosen, which is a real
   * state and not a defaulted value: every installation starts without one.
   */
  providers?: Providers;
};

/**
 * Which model to use when nobody has said otherwise, keyed by Backend Adapter because a model id
 * only means anything through the adapter that serves it.
 */
export type Providers = NonNullable<Settings["providers"]>;

/** The Summary Model: the Backend Adapter to reach it through, and the model id to ask for. */
export type SummaryModel = {
  backend: string;
  modelId: string;
  /**
   * Whether an Agent Session is named without being asked.
   *
   * Defaulted rather than optional here, unlike the sections around it, because it is a value with
   * a right answer: somebody who has chosen a Summary Model wants it used. False is a deliberate
   * "only when I ask", and leaves the rename in the overflow menu working.
   */
  automatic: boolean;
};

/**
 * Tools authorised for every Agent Session on this machine, so no Permission Prompt is raised for
 * them again.
 *
 * Names as typed, and never normalised beyond a trim: a tool name is an identifier the backend
 * chose, and lower-casing `mcp__gdrive__trash_file` would silently stop matching it.
 */
export type Permissions = {
  allow?: string[];
};

export type Projects = {
  root?: string;
  /**
   * The opted-in Projects, as typed — relative to the Project Root, or absolute.
   *
   * This list *is* the Projects. A repository beneath the root is only a candidate until it appears
   * here, which is what keeps the dropdown as short as its owner wants (ADR 0011). Absent and empty
   * mean the same thing — no Projects — because "opted into nothing" and "not yet opted into
   * anything" are not usefully different states, and treating them differently would mean a client
   * had to explain the distinction.
   */
  include?: string[];
};

/**
 * The shape a client reads and writes, and the two halves of a duration's round trip. All declared
 * in the protocol, because the browser needs them too and cannot import a module that reads a file.
 */
export type { Settings, SettingsPatch };
export { formatDuration, parseDuration };

export const DEFAULT_SETTLED_RETENTION = 24 * 60 * 60 * 1000;

export function defaultConfig(): Config {
  return { retention: { settled: DEFAULT_SETTLED_RETENTION }, fonts: defaultFonts(), workflowRuntime: { ...DEFAULT_WORKFLOW_RUNTIME } };
}

export type LoadedConfig = {
  config: Config;
  /** Why part of the file was ignored, for the host to surface rather than swallow. */
  warning?: string;
};

export function loadConfig(stateRoot: string): LoadedConfig {
  let raw: string;
  try {
    raw = readFileSync(join(stateRoot, "config.json"), "utf8");
  } catch {
    // No config file is the normal case, not an error worth mentioning.
    return { config: defaultConfig() };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { config: defaultConfig(), warning: "config.json is not valid JSON; using defaults" };
  }

  const warnings: string[] = [];
  const retention = parseRetention(parsed, warnings);
  const fonts = parseFonts(parsed, warnings);
  const projects = parseProjects(parsed, warnings);
  const permissions = parsePermissions(parsed, warnings);
  const providers = parseProviders(parsed, warnings);
  const filesystemIsolation = readFilesystemIsolation(parsed, warnings);
  const sandboxSharing = readSandboxSharing(parsed, warnings);
  const idleTimeout = readIdleTimeout(parsed, warnings);
  const updateChannel = readUpdateChannel(parsed, warnings);
  const setup = readSetup(parsed, warnings);
  const worktrees = readWorktrees(parsed, warnings);
  const dictation = readDictation(parsed, warnings);
  const backendRuntimes = readBackendRuntimes(parsed, warnings);

  return {
    config: {
      retention,
      fonts,
      ...(filesystemIsolation === undefined ? {} : { filesystemIsolation }),
      ...(sandboxSharing === undefined ? {} : { sandboxSharing }),
      ...(idleTimeout === undefined ? {} : { idleTimeout }),
      ...(updateChannel === undefined ? {} : { updateChannel }),
      ...(setup === undefined ? {} : { setup }),
      mcp: readMcp(parsed, warnings),
      workflowRuntime: readWorkflowRuntime(parsed, warnings),
      ...(worktrees === undefined ? {} : { worktrees }),
      ...(dictation === undefined ? {} : { dictation }),
      ...(backendRuntimes === undefined ? {} : { backendRuntimes }),
      ...(projects === undefined ? {} : { projects }),
      ...(permissions === undefined ? {} : { permissions }),
      ...(providers === undefined ? {} : { providers }),
    },
    ...(warnings.length > 0 ? { warning: warnings.join("; ") } : {}),
  };
}

/**
 * The file's manner again, and the two halves are parsed independently so a typo in one does not
 * cost the other: an unreadable Summary Model still leaves the Default Models in force.
 *
 * An entry keyed by a Backend Adapter this build does not have is **kept, not warned about**. A
 * config.json written on a machine with pi installed must survive being read on one without it —
 * the same courtesy `ConfigStore.update` extends to a key no version of this daemon has parsed.
 */
function patchWorkflowRuntime(current: WorkflowRuntimeSettings | undefined, patch: unknown): WorkflowRuntimeSettings {
  const next = { ...DEFAULT_WORKFLOW_RUNTIME, ...current };
  if (patch === undefined) return next;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new ConfigError('workflowRuntime must be an object');
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'nodePath') {
      if (typeof value !== 'string' || value.length > 4096 || /[\x00-\x1f]/.test(value)) throw new ConfigError('workflowRuntime.nodePath must be an absolute executable path');
      if (value === '') { delete next.nodePath; continue; }
      if (!value.startsWith('/')) throw new ConfigError('workflowRuntime.nodePath must be absolute');
      next.nodePath = value;
    } else throw new ConfigError(`Unknown workflowRuntime field: ${key}`);
  }
  return next;
}

function readWorkflowRuntime(parsed: unknown, warnings: string[]): WorkflowRuntimeSettings {
  const section = (parsed as { workflowRuntime?: unknown } | null)?.workflowRuntime;
  let result = { ...DEFAULT_WORKFLOW_RUNTIME };
  if (section === undefined) return result;
  if (!section || typeof section !== 'object' || Array.isArray(section)) {
    warnings.push('Invalid workflowRuntime; using defaults');
    return result;
  }
  for (const [key, value] of Object.entries(section)) {
    if (['externalSandbox', 'dockerImage', 'dockerPath'].includes(key)) {
      warnings.push(`Retired workflowRuntime.${key} ignored: Docker Workflow execution was removed; local execution follows the machine-wide filesystem isolation setting`);
      continue;
    }
    if (key !== 'nodePath') continue;
    try { result = patchWorkflowRuntime(result, { [key]: value }); }
    catch { warnings.push('Invalid workflowRuntime.nodePath; using automatic discovery'); }
  }
  return result;
}

const isolationModes: readonly unknown[] = ["none", "bubblewrap", "sandbox"] satisfies FilesystemIsolationMode[];

function readFilesystemIsolation(parsed: unknown, warnings: string[]): FilesystemIsolationMode | undefined {
  const value = (parsed as { filesystemIsolation?: unknown } | null)?.filesystemIsolation;
  if (value === undefined) return undefined;
  if (value === true) return "bubblewrap";
  if (value === false) return "none";
  if (isolationModes.includes(value)) return value as FilesystemIsolationMode;
  warnings.push('filesystemIsolation must be "none", "bubblewrap" or "sandbox"; using automatic selection');
  return undefined;
}

function patchFilesystemIsolation(current: FilesystemIsolationMode | undefined, value: unknown): FilesystemIsolationMode | undefined {
  if (value === undefined) return current;
  if (value === null) return undefined;
  if (!isolationModes.includes(value)) throw new ConfigError('filesystemIsolation must be "none", "bubblewrap", "sandbox", or null');
  return value as FilesystemIsolationMode;
}

const sharingModes: readonly unknown[] = ["session", "shared"] satisfies SandboxSharing[];

function readSandboxSharing(parsed: unknown, warnings: string[]): SandboxSharing | undefined {
  const value = (parsed as { sandboxSharing?: unknown } | null)?.sandboxSharing;
  if (value === undefined || sharingModes.includes(value)) return value as SandboxSharing | undefined;
  warnings.push('sandboxSharing must be "session" or "shared"; using "session"');
  return undefined;
}

function patchSandboxSharing(current: SandboxSharing | undefined, value: unknown): SandboxSharing | undefined {
  if (value === undefined) return current;
  if (!sharingModes.includes(value)) throw new ConfigError('sandboxSharing must be "session" or "shared"');
  return value as SandboxSharing;
}

const worktreeKeys = ["always", "updateSource"] as const satisfies readonly (keyof WorktreeSettings)[];

function readIdleTimeout(parsed: unknown, warnings: string[]): number | "never" | undefined {
  try {
    return patchIdleTimeout(undefined, (parsed as { idleTimeout?: unknown } | null)?.idleTimeout);
  } catch (error) {
    warnings.push(`${(error as Error).message}; using defaults`);
    return undefined;
  }
}

function patchIdleTimeout(current: number | "never" | undefined, value: unknown): number | "never" | undefined {
  if (value === undefined) return current;
  if (value === null) return undefined;
  if (value === "never") return value;
  const ms = typeof value === "string" ? parseDuration(value) : undefined;
  if (!ms) throw new ConfigError('idleTimeout must be a duration longer than zero like "4h", or "never"');
  return ms;
}

function readWorktrees(parsed: unknown, warnings: string[]): WorktreeSettings | undefined {
  try {
    return patchWorktrees(undefined, (parsed as { worktrees?: unknown } | null)?.worktrees);
  } catch (error) {
    warnings.push(`${(error as Error).message}; using defaults`);
    return undefined;
  }
}

function patchWorktrees(current: WorktreeSettings | undefined, value: unknown): WorktreeSettings | undefined {
  if (value === undefined) return current;
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ConfigError("worktrees must be an object");
  refuseUnknownKeys(value, worktreeKeys, "worktrees");
  const next = { ...current };
  for (const key of worktreeKeys) {
    const flag = (value as Record<string, unknown>)[key];
    if (flag === undefined) continue;
    if (typeof flag !== "boolean") throw new ConfigError(`worktrees.${key} must be true or false`);
    next[key] = flag;
  }
  return next;
}

const dictationEngines: readonly unknown[] = ["off", "browser", "whisper"];

function readDictation(parsed: unknown, warnings: string[]): DictationSettings | undefined {
  try {
    return patchDictation(undefined, (parsed as { dictation?: unknown } | null)?.dictation);
  } catch (error) {
    warnings.push(`${(error as Error).message}; using defaults`);
    return undefined;
  }
}

function patchDictation(current: DictationSettings | undefined, value: unknown): DictationSettings | undefined {
  if (value === undefined) return current;
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ConfigError("dictation must be an object");
  refuseUnknownKeys(value, ["engine", "model", "whisperServer"], "dictation");
  const { engine, model, whisperServer } = value as Record<string, unknown>;
  const next = { ...current };
  if (engine !== undefined) {
    if (!dictationEngines.includes(engine)) throw new ConfigError('dictation.engine must be "off", "browser" or "whisper"');
    next.engine = engine as NonNullable<DictationSettings["engine"]>;
  }
  if (model !== undefined) {
    if (!(WHISPER_MODELS as readonly unknown[]).includes(model)) throw new ConfigError(`dictation.model must be one of ${WHISPER_MODELS.join(", ")}`);
    next.model = model as NonNullable<DictationSettings["model"]>;
  }
  if (whisperServer === "") delete next.whisperServer;
  else if (whisperServer !== undefined) {
    if (typeof whisperServer !== "string" || !whisperServer.startsWith("/") || /[\x00-\x1f]/.test(whisperServer)) throw new ConfigError("dictation.whisperServer must be an absolute path");
    next.whisperServer = whisperServer;
  }
  return next;
}

function readBackendRuntimes(parsed: unknown, warnings: string[]): BackendRuntimeSettings | undefined {
  try {
    return patchBackendRuntimes(undefined, (parsed as { backendRuntimes?: unknown } | null)?.backendRuntimes);
  } catch (error) {
    warnings.push(`${(error as Error).message}; using automatic discovery`);
    return undefined;
  }
}

function patchBackendRuntimes(current: BackendRuntimeSettings | undefined, value: unknown): BackendRuntimeSettings | undefined {
  if (value === undefined) return current;
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ConfigError("backendRuntimes must be an object");
  refuseUnknownKeys(value, ["claude", "pi"], "backendRuntimes");
  const next = { ...current };
  for (const [backend, runtime] of Object.entries(value) as [keyof BackendRuntimeSettings, unknown][]) {
    if (typeof runtime !== "object" || runtime === null || Array.isArray(runtime)) throw new ConfigError(`backendRuntimes.${backend} must be an object`);
    refuseUnknownKeys(runtime, ["path"], `backendRuntimes.${backend}`);
    const { path } = runtime as Record<string, unknown>;
    const entry = { ...next[backend] };
    if (path === "") delete entry.path;
    else if (path !== undefined) {
      if (typeof path !== "string" || !path.startsWith("/") || /[\x00-\x1f]/.test(path)) throw new ConfigError(`backendRuntimes.${backend}.path must be an absolute path`);
      entry.path = path;
    }
    next[backend] = entry;
  }
  return next;
}

const updateChannels: readonly unknown[] = ["stable", "beta"] satisfies UpdateChannel[];

function readUpdateChannel(parsed: unknown, warnings: string[]): UpdateChannel | undefined {
  const value = (parsed as { updateChannel?: unknown } | null)?.updateChannel;
  if (value === undefined || updateChannels.includes(value)) return value as UpdateChannel | undefined;
  warnings.push('updateChannel must be "stable" or "beta"; using "stable"');
  return undefined;
}

function patchUpdateChannel(current: UpdateChannel | undefined, value: unknown): UpdateChannel | undefined {
  if (value === undefined) return current;
  if (!updateChannels.includes(value)) throw new ConfigError('updateChannel must be "stable" or "beta"');
  return value as UpdateChannel;
}

function readSetup(parsed: unknown, warnings: string[]): SetupSettings | undefined {
  const value = (parsed as { setup?: unknown } | null)?.setup;
  if (value === undefined) return undefined;
  try { return patchSetup(undefined, value); }
  catch { warnings.push("setup.completed must be true or false; showing Setup"); return undefined; }
}

function patchSetup(current: SetupSettings | undefined, value: unknown): SetupSettings | undefined {
  if (value === undefined) return current;
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ConfigError("setup.completed must be true or false");
  refuseUnknownKeys(value, ["completed"], "setup");
  const { completed } = value as { completed?: unknown };
  if (typeof completed !== "boolean") throw new ConfigError("setup.completed must be true or false");
  return { completed };
}

function parseProviders(parsed: unknown, warnings: string[]): Providers | undefined {
  const section = (parsed as { providers?: { defaultBackend?: unknown; defaults?: unknown; summary?: unknown; efforts?: unknown; summaries?: unknown; tours?: unknown; autoCompaction?: unknown; compactionModels?: unknown; permissionModes?: unknown } })?.providers;
  if (section === undefined || section === null) return undefined;
  if (typeof section !== "object" || Array.isArray(section)) {
    warnings.push("providers must be an object; choosing no models");
    return undefined;
  }

  let providers: Providers = {};
  if (section.defaultBackend !== undefined) {
    const problem = checkModelId(section.defaultBackend, "providers.defaultBackend");
    if (problem) warnings.push(`${problem}; choosing the backend automatically`);
    else providers.defaultBackend = (section.defaultBackend as string).trim();
  }

  if (section.defaults !== undefined) {
    if (typeof section.defaults !== "object" || section.defaults === null || Array.isArray(section.defaults)) {
      warnings.push("providers.defaults must map a backend to a model id; choosing no Default Model");
    } else {
      const defaults: Record<string, string> = {};
      for (const [backend, modelId] of Object.entries(section.defaults as Record<string, unknown>)) {
        const problem = checkModelId(modelId, `providers.defaults.${backend}`);
        if (problem !== undefined) warnings.push(`${problem}; choosing no Default Model for ${backend}`);
        else defaults[backend] = (modelId as string).trim();
      }
      if (Object.keys(defaults).length > 0) providers.defaults = defaults;
    }
  }

  if (section.summary !== undefined) {
    const summary = section.summary as { backend?: unknown; modelId?: unknown; automatic?: unknown } | null;
    const problem =
      typeof summary !== "object" || summary === null || Array.isArray(summary)
        ? "providers.summary must name a backend and a model id"
        : (checkModelId(summary.backend, "providers.summary.backend") ??
          checkModelId(summary.modelId, "providers.summary.modelId"));
    if (problem !== undefined) warnings.push(`${problem}; naming no Agent Sessions`);
    else {
      const named = summary as { backend: string; modelId: string; automatic?: unknown };
      // Anything that is not `false` leaves naming on, which is the file's manner applied to a
      // value with a right default: a typo here should cost the *un*surprising behaviour.
      if (named.automatic !== undefined && typeof named.automatic !== "boolean") {
        warnings.push("providers.summary.automatic must be true or false; naming automatically");
      }
      providers.summary = {
        backend: named.backend.trim(),
        modelId: named.modelId.trim(),
        automatic: named.automatic !== false,
      };
    }
  }

  for (const field of ["efforts", "summaries", "tours", "autoCompaction", "compactionModels", "permissionModes"] as const) {
    const entries = section[field];
    if (entries === undefined) continue;
    if (typeof entries !== "object" || entries === null || Array.isArray(entries)) {
      warnings.push(`providers.${field} must be an object`);
      continue;
    }
    for (const [backend, value] of Object.entries(entries)) {
      try {
        if (field === "autoCompaction" && typeof value === "object" && value !== null && !Array.isArray(value) && !("mode" in value)) {
          // Older files mapped each backend to models. Only promote identical entries: choosing
          // one of several conflicting policies would silently impose it on other models.
          const legacy = Object.entries(value);
          if (!legacy.length) continue;
          const validated = legacy.map(([model, setting]) => {
            const entry = patchProviders(undefined, { autoCompaction: { [backend]: setting } } as SettingsPatch["providers"])?.autoCompaction?.[backend];
            if (checkModelId(model, `providers.autoCompaction.${backend}.${model}`) || model !== model.trim() || !entry) {
              throw new ConfigError(`Invalid legacy auto-compaction setting for ${backend}/${model}; using backend default`);
            }
            return entry;
          });
          if (!validated.every((setting) => JSON.stringify(setting) === JSON.stringify(validated[0]))) {
            warnings.push(`Conflicting legacy auto-compaction settings for ${backend}; using backend default`);
            continue;
          }
          providers = patchProviders(providers, { autoCompaction: { [backend]: validated[0]! } }) ?? {};
        } else providers = patchProviders(providers, { [field]: { [backend]: value } }) ?? {};
      } catch (error) {
        warnings.push(String(error));
      }
    }
  }
  return Object.keys(providers).length === 0 ? undefined : providers;
}

/**
 * Whether a value can serve as a model id or a Backend Adapter name, reported without saying what to
 * do about it. Split from its readers for the reason `checkFontFamily` and `checkProjectRoot` are:
 * the file warns and falls back, a PUT is refused outright, and the rule must not know which caller
 * it is answering.
 *
 * **Whether any backend can actually serve the id is deliberately not checked.** Only a running
 * Backend Session knows the list (`supportedModels()` is a control request on a live stream), so
 * checking here would mean I/O, and `applyPatch` stays a pure merge — the same line `checkProjectRoot`
 * draws around whether a directory exists. An id no adapter serves fails on the first turn instead,
 * which is what the picker in the Providers section exists to prevent.
 *
 * Whitespace is refused rather than trimmed away mid-string: no model id or backend name contains
 * any, so one that does is a paste that went wrong and saying so beats storing something unreachable.
 */
export function checkModelId(value: unknown, field: string): string | undefined {
  if (typeof value !== "string" || value.trim() === "") {
    return `${field} must be a model id`;
  }
  const id = value.trim();
  if (/\s/.test(id)) return `${field}: "${id}" is not a model id`;
  return undefined;
}

/**
 * The file's manner once more, and here it matters more than anywhere else: a malformed
 * `permissions.allow` must cost *nothing but itself*. Falling back to some other list would either
 * authorise a tool nobody granted or, worse, be read as having done so.
 *
 * So an unusable section grants nothing, an unusable entry is dropped, and both say why.
 */
function parsePermissions(parsed: unknown, warnings: string[]): Permissions | undefined {
  const section = (parsed as { permissions?: { allow?: unknown } })?.permissions;
  if (section === undefined || section === null) return undefined;
  if (section.allow === undefined) return undefined;

  if (!Array.isArray(section.allow)) {
    warnings.push("permissions.allow must be a list of tool names; authorising none");
    return undefined;
  }
  const usable = section.allow.filter(
    (entry): entry is string => typeof entry === "string" && entry.trim() !== "",
  );
  if (usable.length !== section.allow.length) {
    warnings.push("permissions.allow: ignoring an entry that is not a tool name");
  }
  return usable.length === 0 ? undefined : { allow: usable.map((entry) => entry.trim()) };
}

/**
 * The file's manner again: an unusable value costs only itself, and says so.
 *
 * The root and the list are parsed independently, so a typo in one does not cost the other — a bad
 * root still leaves absolute entries in `include` usable, and a malformed `include` still leaves
 * the root available for the Settings page to offer candidates from.
 */
function parseProjects(parsed: unknown, warnings: string[]): Projects | undefined {
  const section = (parsed as { projects?: { root?: unknown; include?: unknown } })?.projects;
  if (section === undefined || section === null) return undefined;

  const projects: Projects = {};

  if (section.root !== undefined) {
    const problem = checkProjectRoot(section.root);
    if (problem !== undefined) warnings.push(`${problem}; offering no Project Root`);
    else projects.root = (section.root as string).trim();
  }

  if (section.include !== undefined) {
    if (!Array.isArray(section.include)) {
      warnings.push("projects.include must be a list of paths; offering no Projects");
    } else {
      const usable = section.include.filter((entry): entry is string => typeof entry === "string");
      if (usable.length !== section.include.length) {
        warnings.push("projects.include: ignoring an entry that is not a path");
      }
      projects.include = usable;
    }
  }

  return projects.root === undefined && projects.include === undefined ? undefined : projects;
}

/**
 * Whether a value can serve as a Project Root, reported without saying what to do about it.
 *
 * Split for the same reason `checkFontFamily` is: the file warns and falls back, a PUT is refused
 * outright, and the rule itself must not know which caller it is answering.
 *
 * **Existence is deliberately not checked.** A root that is not there yields no Projects, and the
 * Settings page saying "no Projects found beneath <path>" tells its reader more than a refusal
 * would — while keeping `applyPatch` free of filesystem I/O, so a patch stays a pure merge.
 */
export function checkProjectRoot(value: unknown): string | undefined {
  if (typeof value !== "string" || value.trim() === "") {
    return "projects.root must be a path";
  }
  const path = value.trim();
  if (!path.startsWith("/") && !path.startsWith("~")) {
    // A relative root would resolve against the daemon's working directory, which is not a thing
    // its reader can see, so the same config.json would mean different directories per start.
    return `projects.root: "${path}" must be absolute, or start with ~`;
  }
  return undefined;
}

function parseRetention(parsed: unknown, warnings: string[]): Retention {
  const settled = (parsed as { retention?: { settled?: unknown } })?.retention?.settled;
  if (settled === undefined) return { settled: DEFAULT_SETTLED_RETENTION };
  if (settled === "never") return { settled: "never" };

  if (typeof settled !== "string") {
    warnings.push(`retention.settled must be a duration like "1d"; using defaults`);
    return { settled: DEFAULT_SETTLED_RETENTION };
  }
  const parsedDuration = parseDuration(settled);
  if (parsedDuration === undefined) {
    warnings.push(`retention.settled: cannot read "${settled}" as a duration; using defaults`);
    return { settled: DEFAULT_SETTLED_RETENTION };
  }
  return { settled: parsedDuration };
}

function parseFonts(parsed: unknown, warnings: string[]): Fonts {
  const configured = (parsed as { fonts?: { chrome?: unknown; monospace?: unknown } })?.fonts;
  return {
    chrome: readFontFamily(configured?.chrome, "fonts.chrome", DEFAULT_CHROME_FONT, warnings),
    monospace: readFontFamily(configured?.monospace, "fonts.monospace", DEFAULT_MONOSPACE_FONT, warnings),
  };
}

/**
 * A font-family list is only ever family names, so anything outside that alphabet is refused.
 *
 * This value is set as a CSS custom property in a browser. The CSSOM would reject a malformed one
 * rather than execute it, so the check is not the only thing standing between a config file and the
 * page — but a config file that silently does nothing is worse than one that says why, and a
 * validated alphabet is how the reader finds out they typed something impossible.
 *
 * Split from `readFontFamily` because the same rule has to answer to two callers with opposite
 * manners: a file on disk warns and falls back, and a PUT from a client is refused outright. So this
 * reports the problem and says nothing about what to do about it.
 */
export function checkFontFamily(value: unknown, field: string): string | undefined {
  if (typeof value !== "string" || value.trim() === "") {
    return `${field} must be a CSS font-family list`;
  }
  if (!/^[\w\s,'"-]+$/.test(value)) {
    return `${field}: "${value}" is not a font-family list`;
  }
  return undefined;
}

/** The file's manner: an unusable value costs only its own default, and says so. */
export function readFontFamily(
  value: unknown,
  field: string,
  fallback: string,
  warnings: string[],
): string {
  if (value === undefined) return fallback;
  const problem = checkFontFamily(value, field);
  if (problem !== undefined) {
    warnings.push(`${problem}; using the default`);
    return fallback;
  }
  return (value as string).trim();
}

/** A patch that cannot be applied. The message is shown to whoever sent it, so it names the field. */
export class ConfigError extends Error {}

/**
 * Merge a patch onto the current Config, refusing anything unusable.
 *
 * The opposite manner to `loadConfig`, deliberately. A file is parsed leniently because a typo must
 * not stop the daemon that owns your Presentation Transcripts from starting; a patch is refused
 * outright because there is a person waiting on the other end who can fix it, and silently keeping
 * the old value while reporting success is the one behaviour a settings page must never have.
 */
function parseMcp(value: unknown): McpConnection[] {
  const result = mcpConnectionsSchema.safeParse(value);
  if (!result.success) throw new ConfigError("Invalid MCP connections");
  return result.data;
}

function readMcp(value: unknown, warnings: string[]): McpConnection[] {
  try { return parseMcp((value as { mcp?: unknown })?.mcp ?? []); }
  catch { warnings.push("Invalid MCP connections; using none"); return []; }
}

export function applyPatch(current: Config, patch: unknown): Config {
  if (typeof patch !== "object" || patch === null || Array.isArray(patch)) {
    throw new ConfigError("expected an object");
  }
  const body = patch as SettingsPatch;
  refuseUnknownKeys(body, ["retention", "fonts", "projects", "permissions", "providers", "workflowRuntime", "mcp", "filesystemIsolation", "sandboxSharing", "idleTimeout", "updateChannel", "setup", "worktrees", "dictation", "backendRuntimes"], "config");
  const projects = patchProjects(current.projects, body.projects);
  const permissions = patchPermissions(current.permissions, body.permissions);
  const providers = patchProviders(current.providers, body.providers);
  const filesystemIsolation = patchFilesystemIsolation(current.filesystemIsolation, body.filesystemIsolation);
  const sandboxSharing = patchSandboxSharing(current.sandboxSharing, body.sandboxSharing);
  const idleTimeout = patchIdleTimeout(current.idleTimeout, body.idleTimeout);
  const updateChannel = patchUpdateChannel(current.updateChannel, body.updateChannel);
  const setup = patchSetup(current.setup, body.setup);
  const worktrees = patchWorktrees(current.worktrees, body.worktrees);
  const dictation = patchDictation(current.dictation, body.dictation);
  const backendRuntimes = patchBackendRuntimes(current.backendRuntimes, body.backendRuntimes);
  return {
    ...(filesystemIsolation === undefined ? {} : { filesystemIsolation }),
    ...(sandboxSharing === undefined ? {} : { sandboxSharing }),
    ...(idleTimeout === undefined ? {} : { idleTimeout }),
    ...(updateChannel === undefined ? {} : { updateChannel }),
    ...(setup === undefined ? {} : { setup }),
    mcp: body.mcp === undefined ? current.mcp ?? [] : parseMcp(body.mcp),
    workflowRuntime: patchWorkflowRuntime(current.workflowRuntime, body.workflowRuntime),
    ...(worktrees === undefined ? {} : { worktrees }),
    ...(dictation === undefined ? {} : { dictation }),
    ...(backendRuntimes === undefined ? {} : { backendRuntimes }),
    retention: { settled: patchRetention(current.retention.settled, body.retention) },
    fonts: patchFonts(current.fonts, body.fonts),
    ...(projects === undefined ? {} : { projects }),
    ...(permissions === undefined ? {} : { permissions }),
    ...(providers === undefined ? {} : { providers }),
  };
}

/**
 * The Default Models and the Summary Model.
 *
 * `defaults` **merges per backend**, which is the one place this file departs from "a list is
 * replaced wholesale". That rule exists because a merged list makes a removal indistinguishable
 * from an omission; a keyed map has somewhere to put a removal, and `""` is it — the same way
 * `projects.root: ""` is how a form clears the root.
 *
 * `summary` is one value and is set whole or cleared with `null`. A merge would let a client change
 * the Backend Adapter and leave behind a model id that adapter cannot serve, which is a state no
 * client meant to ask for.
 */
function patchProviders(
  current: Providers | undefined,
  patch: SettingsPatch["providers"],
): Providers | undefined {
  if (patch === undefined) return current;
  refuseUnknownKeys(patch, ["defaultBackend", "defaults", "summary", "efforts", "summaries", "tours", "autoCompaction", "compactionModels", "permissionModes"], "providers");

  const next: Providers = {
    ...(current?.autoCompaction === undefined ? {} : { autoCompaction: { ...current.autoCompaction } }),
    ...(current?.compactionModels === undefined ? {} : { compactionModels: { ...current.compactionModels } }),
    ...(current?.defaultBackend === undefined ? {} : { defaultBackend: current.defaultBackend }),
    ...(current?.efforts === undefined ? {} : { efforts: { ...current.efforts } }),
    ...(current?.permissionModes === undefined ? {} : { permissionModes: { ...current.permissionModes } }),
    ...(current?.summaries === undefined ? {} : { summaries: { ...current.summaries } }),
    ...(current?.tours === undefined ? {} : { tours: { ...current.tours } }),
    ...(current?.defaults === undefined ? {} : { defaults: { ...current.defaults } }),
    ...(current?.summary === undefined ? {} : { summary: current.summary }),
  };

  if (patch.defaultBackend !== undefined) {
    if (patch.defaultBackend === "") delete next.defaultBackend;
    else {
      const problem = checkModelId(patch.defaultBackend, "providers.defaultBackend");
      if (problem) throw new ConfigError(problem);
      next.defaultBackend = patch.defaultBackend.trim();
    }
  }

  if (patch.autoCompaction !== undefined) {
    const entries = patch.autoCompaction;
    if (typeof entries !== "object" || entries === null || Array.isArray(entries)) {
      throw new ConfigError("providers.autoCompaction must be an object");
    }
    const merged = { ...next.autoCompaction };
    for (const [backend, value] of Object.entries(entries)) {
      const field = `providers.autoCompaction.${backend}`;
      if (backend !== backend.trim() || checkModelId(backend, field)) throw new ConfigError(`${field} must name a backend without surrounding whitespace`);
      if (value === null) {
        delete merged[backend];
        continue;
      }
      if (typeof value !== "object" || Array.isArray(value)) throw new ConfigError(`${field} must be an auto-compaction setting`);
      refuseUnknownKeys(value, value.mode === "disabled" ? ["mode"] : ["mode", "targetPercent"], field);
      if (value.mode === "disabled") merged[backend] = { mode: "disabled" };
      else if (value.mode === "enabled" && Number.isInteger(value.targetPercent) && value.targetPercent >= 1 && value.targetPercent <= 99) {
        merged[backend] = { mode: "enabled", targetPercent: value.targetPercent };
      } else throw new ConfigError(`${field} must be disabled or enabled with an integer targetPercent from 1 to 99`);
    }
    if (Object.keys(merged).length) next.autoCompaction = merged;
    else delete next.autoCompaction;
  }

  if (patch.compactionModels !== undefined) {
    const entries: unknown = patch.compactionModels;
    if (typeof entries !== "object" || entries === null || Array.isArray(entries)) {
      throw new ConfigError("providers.compactionModels must map a backend to a model id");
    }
    const merged = { ...next.compactionModels };
    for (const [backend, modelId] of Object.entries(entries)) {
      const field = `providers.compactionModels.${backend}`;
      if (backend !== "pi") throw new ConfigError(`${field} is supported only by Pi`);
      if (modelId === "") {
        delete merged[backend];
        continue;
      }
      const problem = checkModelId(modelId, field);
      if (problem || modelId !== (modelId as string).trim()) throw new ConfigError(problem ?? `${field} must name a model without surrounding whitespace`);
      merged[backend] = modelId as string;
    }
    if (Object.keys(merged).length) next.compactionModels = merged;
    else delete next.compactionModels;
  }

  const defaults: unknown = patch.defaults;
  if (defaults !== undefined) {
    if (typeof defaults !== "object" || defaults === null || Array.isArray(defaults)) {
      throw new ConfigError("providers.defaults must map a backend to a model id");
    }
    const merged = { ...next.defaults };
    for (const [backend, modelId] of Object.entries(defaults as Record<string, unknown>)) {
      if (modelId === "") {
        delete merged[backend];
        continue;
      }
      const problem = checkModelId(modelId, `providers.defaults.${backend}`);
      if (problem !== undefined) throw new ConfigError(problem);
      merged[backend] = (modelId as string).trim();
    }
    if (Object.keys(merged).length === 0) delete next.defaults;
    else next.defaults = merged;
  }

  if (patch.summary !== undefined) {
    if (patch.summary === null) delete next.summary;
    else {
      const summary: unknown = patch.summary;
      if (typeof summary !== "object" || Array.isArray(summary)) {
        throw new ConfigError("providers.summary must name a backend and a model id");
      }
      refuseUnknownKeys(summary as object, ["backend", "modelId", "automatic"], "providers.summary");
      const named = summary as { backend?: unknown; modelId?: unknown; automatic?: unknown };
      const problem =
        checkModelId(named.backend, "providers.summary.backend") ??
        checkModelId(named.modelId, "providers.summary.modelId");
      if (problem !== undefined) throw new ConfigError(problem);
      if (named.automatic !== undefined && typeof named.automatic !== "boolean") {
        throw new ConfigError("providers.summary.automatic must be true or false");
      }
      next.summary = {
        backend: (named.backend as string).trim(),
        modelId: (named.modelId as string).trim(),
        // Omitted means naming automatically, so a client that has not been taught about the
        // switch cannot turn it off by not mentioning it.
        automatic: named.automatic !== false,
      };
    }
  }

  if (patch.tours !== undefined) {
    const entries: unknown = patch.tours;
    if (typeof entries !== "object" || entries === null || Array.isArray(entries)) throw new ConfigError("providers.tours must be an object");
    const tours = { ...next.tours };
    for (const [backend, value] of Object.entries(entries as Record<string, unknown>)) {
      const field = `providers.tours.${backend}`;
      if (value === null) {
        delete tours[backend];
        continue;
      }
      if (typeof value !== "object" || Array.isArray(value)) throw new ConfigError(`${field} must name a model and an effort`);
      refuseUnknownKeys(value, ["modelId", "effort"], field);
      const named = value as { modelId?: unknown; effort?: unknown };
      const problem = checkModelId(named.modelId, `${field}.modelId`);
      if (problem) throw new ConfigError(problem);
      if (!EFFORT_ORDER.includes(named.effort as EffortLevel)) throw new ConfigError(`${field}.effort must be a valid effort`);
      tours[backend] = { modelId: (named.modelId as string).trim(), effort: named.effort as EffortLevel };
    }
    if (Object.keys(tours).length) next.tours = tours;
    else delete next.tours;
  }

  if (patch.permissionModes !== undefined) {
    if (typeof patch.permissionModes !== "object" || patch.permissionModes === null || Array.isArray(patch.permissionModes)) throw new ConfigError("providers.permissionModes must be an object");
    const modes = { ...next.permissionModes };
    for (const [backend, mode] of Object.entries(patch.permissionModes)) {
      if (mode === "") delete modes[backend];
      else if ((backend === "claude" && ["ask", "auto", "always"].includes(mode)) || (backend === "pi" && ["ask", "always"].includes(mode))) modes[backend] = mode as "ask" | "auto" | "always";
      else throw new ConfigError(`Unsupported permission mode for ${backend}`);
    }
    next.permissionModes = modes;
  }

  for (const field of ["efforts", "summaries"] as const) {
    const entries = patch[field];
    if (entries === undefined) continue;
    if (typeof entries !== "object" || entries === null || Array.isArray(entries)) {
      throw new ConfigError(`providers.${field} must be an object`);
    }
    for (const [backend, value] of Object.entries(entries)) {
      if (field === "efforts") {
        const efforts = { ...next.efforts };
        if (value === "") delete efforts[backend];
        else {
          if (typeof value !== "string" || !["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(value)) {
            throw new ConfigError(`providers.efforts.${backend} must be a valid effort`);
          }
          efforts[backend] = value as NonNullable<Providers["efforts"]>[string];
        }
        next.efforts = efforts;
      } else {
        const summaries = { ...next.summaries };
        // A per-backend edit supersedes the old singleton, including an explicit clear.
        if (next.summary?.backend === backend) delete next.summary;
        if (value === null) delete summaries[backend];
        else {
          if (typeof value !== "object" || Array.isArray(value)) throw new ConfigError(`providers.summaries.${backend} must name a model`);
          refuseUnknownKeys(value, ["modelId", "automatic"], `providers.summaries.${backend}`);
          const named = value as { modelId?: unknown; automatic?: unknown };
          const problem = checkModelId(named.modelId, `providers.summaries.${backend}.modelId`);
          if (problem) throw new ConfigError(problem);
          if (named.automatic !== undefined && typeof named.automatic !== "boolean") throw new ConfigError(`providers.summaries.${backend}.automatic must be true or false`);
          summaries[backend] = { modelId: (named.modelId as string).trim(), automatic: named.automatic !== false };
        }
        next.summaries = summaries;
      }
    }
    if (Object.keys(next[field] ?? {}).length === 0) delete next[field];
  }
  return Object.keys(next).length === 0 ? undefined : next;
}

/**
 * The Standing Authorisations a client wants to end up with.
 *
 * **Replaced wholesale**, for the reason `projects.include` is and with more riding on it: a merged
 * list would make a revocation indistinguishable from an omission, and the thing left un-revoked here
 * is a tool the machine will run without asking. An empty list is therefore meaningful — it is how
 * the last grant is taken back — and clears the section rather than being ignored.
 */
function patchPermissions(
  current: Permissions | undefined,
  patch: SettingsPatch["permissions"],
): Permissions | undefined {
  if (patch === undefined) return current;
  refuseUnknownKeys(patch, ["allow"], "permissions");

  const allow: unknown = patch.allow;
  if (allow === undefined) return current;
  if (!Array.isArray(allow)) throw new ConfigError("permissions.allow must be a list of tool names");

  const names: string[] = [];
  for (const entry of allow as unknown[]) {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw new ConfigError("permissions.allow: every entry must be a tool name");
    }
    const trimmed = entry.trim();
    // Deduplicated rather than refused, as `projects.include` is: two clients racing to grant the
    // same tool is a mistake worth absorbing, not one worth failing a save over.
    if (!names.includes(trimmed)) names.push(trimmed);
  }
  return names.length === 0 ? undefined : { allow: names };
}

function patchProjects(
  current: Projects | undefined,
  patch: SettingsPatch["projects"],
): Projects | undefined {
  if (patch === undefined) return current;
  refuseUnknownKeys(patch, ["root", "include"], "projects");

  const next: Projects = { ...current };

  const root: unknown = patch.root;
  if (root !== undefined) {
    // An empty string is how a form says "clear this field", and is the one way back to having no
    // Project Root without hand-editing the file. It is distinct from omitting the key, which means
    // "leave it alone".
    if (root === "") delete next.root;
    else {
      const problem = checkProjectRoot(root);
      if (problem !== undefined) throw new ConfigError(problem);
      next.root = (root as string).trim();
    }
  }

  const include: unknown = patch.include;
  if (include !== undefined) {
    // Replaced wholesale rather than merged. Every other Setting is a value that can be patched in
    // isolation; this is a list, and "merge a list" has no meaning that would not surprise someone
    // — a removal would be indistinguishable from an omission.
    if (!Array.isArray(include)) throw new ConfigError("projects.include must be a list of paths");
    const entries: string[] = [];
    for (const entry of include as unknown[]) {
      if (typeof entry !== "string" || entry.trim() === "") {
        throw new ConfigError("projects.include: every entry must be a path");
      }
      const trimmed = entry.trim();
      // Deduplicated rather than refused: two clients racing to add the same Project is a mistake
      // worth absorbing, not one worth failing a save over.
      if (!entries.includes(trimmed)) entries.push(trimmed);
    }
    if (entries.length === 0) delete next.include;
    else next.include = entries;
  }

  return next.root === undefined && next.include === undefined ? undefined : next;
}

function patchRetention(
  current: number | "never",
  patch: SettingsPatch["retention"],
): number | "never" {
  if (patch === undefined) return current;
  refuseUnknownKeys(patch, ["settled"], "retention");

  const settled: unknown = patch.settled;
  if (settled === undefined) return current;
  if (settled === "never") return "never";
  if (typeof settled !== "string") {
    throw new ConfigError(`retention.settled must be a duration like "1d", or "never"`);
  }
  const ms = parseDuration(settled);
  if (ms === undefined) {
    throw new ConfigError(`retention.settled: cannot read "${settled}" as a duration`);
  }
  // Zero parses, and would reap every Settled Agent Session on the next sweep. "never" is how you
  // say "do not reap"; zero is how you say it by accident.
  if (ms <= 0) throw new ConfigError(`retention.settled must be longer than zero, or "never"`);
  return ms;
}

function patchFonts(current: Fonts, patch: SettingsPatch["fonts"]): Fonts {
  if (patch === undefined) return current;
  refuseUnknownKeys(patch, ["chrome", "monospace"], "fonts");

  for (const field of ["chrome", "monospace"] as const) {
    const value: unknown = patch[field];
    if (value === undefined) continue;
    const problem = checkFontFamily(value, `fonts.${field}`);
    if (problem !== undefined) throw new ConfigError(problem);
  }
  return {
    chrome: patch.chrome?.trim() ?? current.chrome,
    monospace: patch.monospace?.trim() ?? current.monospace,
  };
}

/**
 * A key this daemon does not know is a mistake worth reporting, not one to ignore.
 *
 * The read path does ignore them — see `ConfigStore.update`, which preserves whatever a person
 * hand-wrote into the file. That is a different question: keeping a stranger's key is courtesy,
 * whereas accepting one over the wire and doing nothing with it is a client bug that would present
 * as a setting that will not stick.
 */
function refuseUnknownKeys(value: object, known: readonly string[], field: string): void {
  const unknown = Object.keys(value).filter((key) => !known.includes(key));
  if (unknown.length > 0) {
    throw new ConfigError(`${field}: unknown ${unknown.length === 1 ? "field" : "fields"} ${unknown.join(", ")}`);
  }
}
