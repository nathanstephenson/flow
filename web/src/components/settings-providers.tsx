import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

import type {
  BackendModels,
  EffortLevel,
} from "../../../src/protocol/events.ts";
import {
  resolveDefaultBackend,
  type Settings,
  type SettingsPatch,
  type AutoCompaction,
  type BackendRuntimeName,
  type BackendRuntimeStatus,
} from "../../../src/protocol/settings.ts";
import { authenticatedFetch } from "@/authentication.ts";
import { useHost } from "@/host.tsx";
import { useModelCatalogue } from "@/models.ts";
import { runtimeUpdate } from "@/presentation/backend-runtime.ts";
import {
  CommitInput,
  InfoButton,
  ResetButton,
  SettingsRow,
  SettingsRows,
  useSaveSettings,
} from "@/components/settings-parts.tsx";
import { toast } from "@/components/ui/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.tsx";
import { Switch } from "@/components/ui/switch.tsx";
import { PermissionModeSelect } from "@/components/permission-mode-select.tsx";
import { ConfiguredEffortSelect } from "@/components/effort-select.tsx";

const UNSET = "__unset__";

type ProvidersPatch = NonNullable<SettingsPatch["providers"]>;

export function ProvidersSettings() {
  const { config } = useHost();
  const { catalogue, loading, problem, refresh } = useModelCatalogue();
  return (
    <>
      <DefaultBackendSettings
        backends={config.backends}
        current={config.providers?.defaultBackend ?? ""}
      />
      <div className="flex flex-col gap-3">
        {(config.backends ?? []).map((backend) => (
          <BackendSettings
            key={backend}
            backend={backend}
            providers={config.providers}
            isDefault={
              backend ===
              resolveDefaultBackend(
                config.backends,
                config.providers?.defaultBackend,
              )
            }
            listing={catalogue?.find((entry) => entry.backend === backend)}
            loading={loading}
            discoveryProblem={problem}
            onInstallationChanged={refresh}
          />
        ))}
      </div>
      <div className="flex items-center gap-1 text-xs text-muted-foreground">
        <Button
          size="sm"
          variant="ghost"
          disabled={loading}
          onClick={() => void refresh()}
        >
          {loading ? "Checking models…" : "Check again"}
        </Button>
        <InfoButton label="Check again">
          Refresh after you connect a Provider. Pi lists only models that have authentication.
        </InfoButton>
        {problem ? <span role="alert">{problem}</span> : null}
      </div>
    </>
  );
}

export function backendLabel(backend: string): string {
  return backend === "pi" ? "Pi" : backend === "claude" ? "Claude" : backend;
}

function DefaultBackendSettings({
  backends,
  current,
}: {
  backends: string[];
  current: string;
}) {
  const { save } = useSaveSettings();
  const automatic = resolveDefaultBackend(backends);
  return (
    <SettingsRows>
      <SettingsRow
        id="default-backend"
        label="Default Backend"
        hint="For new Agent Sessions."
        info="Web and terminal use it. A Backend you choose for an Agent Session takes precedence."
      >
        <Select
          value={current || UNSET}
          onValueChange={(next) => {
            if (typeof next !== "string") return;
            void save(
              { providers: { defaultBackend: next === UNSET ? "" : next } },
              "Default Backend saved.",
            );
          }}
        >
          <SelectTrigger className="w-56" aria-label="Default Backend">
            <SelectValue>
              {current
                ? backendLabel(current)
                : `Automatic${automatic ? ` — ${backendLabel(automatic)}` : ""}`}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={UNSET}>
              Automatic{automatic ? ` — ${backendLabel(automatic)}` : ""}
            </SelectItem>
            {current && !backends.includes(current) ? (
              <SelectItem value={current} disabled>
                {current} (unavailable)
              </SelectItem>
            ) : null}
            {backends.map((backend) => (
              <SelectItem key={backend} value={backend}>
                {backendLabel(backend)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingsRow>
    </SettingsRows>
  );
}

function BackendSettings({
  backend,
  providers,
  listing,
  loading,
  isDefault,
  discoveryProblem,
  onInstallationChanged,
}: {
  backend: string;
  providers: Settings["providers"];
  listing: BackendModels | undefined;
  loading: boolean;
  isDefault: boolean;
  discoveryProblem: string | undefined;
  onInstallationChanged: () => Promise<void>;
}) {
  const { save } = useSaveSettings();
  const name = backendLabel(backend);
  const update = (patch: ProvidersPatch, announced: string): Promise<boolean> =>
    save({ providers: patch }, `${name} ${announced}`);
  const { config } = useHost();
  const runtime = backend === "claude" || backend === "pi" ? backend : undefined;
  const runtimeStatus = runtime && config.backendRuntimeStatus?.[runtime];
  const legacy = providers?.summary;
  const summary =
    providers?.summaries?.[backend] ??
    (legacy?.backend === backend ? legacy : undefined);
  const model = providers?.defaults?.[backend] ?? "";
  const effort = providers?.efforts?.[backend] ?? "";
  const permissionMode = providers?.permissionModes?.[backend] ?? "";
  const summaryModel = summary?.modelId ?? "";
  const automatic = summary?.automatic ?? true;
  const savedTour = providers?.tours?.[backend];
  const [pendingTourModel, setPendingTourModel] = useState<string>();
  const tourModel = pendingTourModel ?? savedTour?.modelId ?? "";
  const tourEffort = pendingTourModel === undefined ? savedTour?.effort ?? "" : "";
  const levelsOf = (id: string): EffortLevel[] =>
    listing?.models.find((entry) => entry.id === id)?.effortLevels ?? [];
  const selected = listing?.models.find((entry) => entry.id === model);
  const levels = selected?.effortLevels ?? [];
  const effortProblem = loading
    ? "Checking model Effort support…"
    : discoveryProblem ?? listing?.problem
      ?? (!model ? "Choose a model to confirm its Effort levels." : !selected ? "This model is unavailable; Effort support cannot be confirmed." : undefined);
  const noEffortControl = !!selected && levels.length === 0;
  const invalidEffort = !!effort && (!selected || !levels.includes(effort));
  const tourLevels = levelsOf(tourModel);
  const invalidTour = !!tourModel && tourLevels.length > 0 && (!tourEffort || !tourLevels.includes(tourEffort));

  const saveTour = (modelId: string, level: EffortLevel): void => {
    void update({ tours: { [backend]: { modelId, effort: level } } }, "Tour Model saved.").then((saved) => {
      if (saved) setPendingTourModel(undefined);
    });
  };
  const chooseTourModel = (next: string): void => {
    if (!next) {
      setPendingTourModel(undefined);
      void update({ tours: { [backend]: null } }, "Tour Model cleared.");
      return;
    }
    const nextLevels = levelsOf(next);
    const kept = savedTour?.effort;
    if (nextLevels.length === 0) saveTour(next, "off");
    else if (kept && nextLevels.includes(kept)) saveTour(next, kept);
    else setPendingTourModel(next);
  };

  const effortHint: ReactNode = invalidEffort ? (
    <span className="text-destructive" role="status">
      {noEffortControl
        ? `Saved Effort “${effort}” is invalid because this model has no Effort control. Use the backend default.`
        : `Saved Effort “${effort}” is not confirmed for this model. Choose a supported level or use the backend default.`}
    </span>
  ) : effortProblem && effortProblem !== (discoveryProblem ?? listing?.problem) ? (
    <span role="status">{effortProblem}</span>
  ) : noEffortControl ? (
    "This model has no Effort control."
  ) : undefined;

  return (
    <details
      id={isDefault ? "default-model" : undefined}
      name="provider-backends"
      className="group scroll-mt-8 rounded-lg border bg-card"
    >
      <summary className="flex cursor-pointer list-none items-center gap-3 rounded-lg p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold">{name}</h2>
            {isDefault ? (
              <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                Default
              </span>
            ) : null}
          </div>
          <p className="mt-1 truncate text-xs text-muted-foreground">
            {selected?.label ?? (model || "Backend model default")}
            {effort ? ` · ${effort} effort` : ""}
            {summaryModel ? " · Summary enabled" : " · No summary model"}
          </p>
        </div>
        <ChevronDown
          className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
          aria-hidden
        />
      </summary>
      <div className="flex flex-col border-t">
        {listing?.problem ? (
          <p className="border-b px-3 py-2 text-xs text-muted-foreground">{listing.problem}</p>
        ) : null}
        <ModelField
          label="Default Model"
          backend={backend}
          listing={listing}
          loading={loading}
          value={model}
          placeholder="Use backend default"
          info="Model, Effort and Permission Mode defaults apply to new Agent Sessions only."
          onChange={(next) => void update({ defaults: { [backend]: next } }, "Default Model saved.")}
        />
        <SettingsRow
          label="Default Effort"
          hint={effortHint}
          info="For the main model only. An Effort you choose for an Agent Session takes precedence."
        >
          {noEffortControl ? (
            invalidEffort ? (
              <>
                <span className="text-sm" aria-invalid="true">{effort} (saved — unsupported)</span>
                <ResetButton
                  label="Use backend default"
                  onClick={() => void update({ efforts: { [backend]: "" } }, "Default Effort saved.")}
                />
              </>
            ) : null
          ) : (
            <div className="w-56">
              <ConfiguredEffortSelect
                value={effort}
                levels={levels}
                ariaLabel={`${backend} Default Effort`}
                allowUnset
                disabled={!!effortProblem}
                onChange={(next) => void update({ efforts: { [backend]: next } }, "Default Effort saved.")}
              />
            </div>
          )}
        </SettingsRow>
        {backend === "pi" || backend === "claude" ? (
          <SettingsRow label="Default Permission Mode">
            {permissionMode ? (
              <ResetButton
                label="Use backend default"
                onClick={() => void update({ permissionModes: { [backend]: "" } }, "Default Permission Mode saved.")}
              />
            ) : null}
            <PermissionModeSelect
              backend={backend}
              value={permissionMode || (backend === "claude" ? "auto" : "always")}
              label={`Default Permission Mode for ${name}`}
              onChange={(next) => void update({ permissionModes: { [backend]: next } }, "Default Permission Mode saved.")}
            />
          </SettingsRow>
        ) : null}
        <ModelField
          label="Summary Model"
          backend={backend}
          listing={listing}
          loading={loading}
          value={summaryModel}
          placeholder="None — keep the first line"
          info="Names the Agent Sessions of this Backend. It does not use the Default Effort."
          onChange={(next) =>
            void update(
              { summaries: { [backend]: next ? { modelId: next, automatic } : null } },
              "Summary Model saved.",
            )
          }
        />
        {summaryModel ? (
          <SettingsRow label="Name new Agent Sessions automatically">
            <Switch
              aria-label={`Name new ${name} Agent Sessions automatically`}
              checked={automatic}
              onCheckedChange={(next) =>
                void update(
                  { summaries: { [backend]: { modelId: summaryModel, automatic: next } } },
                  "Summary Model saved.",
                )
              }
            />
          </SettingsRow>
        ) : null}
        <ModelField
          label="Tour Model"
          backend={backend}
          listing={listing}
          loading={loading}
          value={tourModel}
          placeholder="Use the Agent Session's model"
          info="Writes the tour in the Git pane."
          onChange={chooseTourModel}
        />
        {tourModel ? (
          <SettingsRow
            label="Tour Effort"
            hint={invalidTour ? "Choose a supported Tour Effort." : undefined}
          >
            <div className="w-56">
              <ConfiguredEffortSelect
                value={tourEffort}
                levels={tourLevels}
                ariaLabel={`${backend} Tour Effort`}
                disabled={tourLevels.length === 0}
                onChange={(next) => {
                  if (next) saveTour(tourModel, next);
                }}
              />
            </div>
          </SettingsRow>
        ) : null}
        {runtime && runtimeStatus ? (
          <BackendInstallation backend={runtime} status={runtimeStatus}
            current={config.backendRuntimes?.[runtime]?.path ?? ""} onChanged={onInstallationChanged} />
        ) : null}
        {listing?.autoCompaction ? (
          <AutoCompactionSettings backend={backend} listing={listing} current={providers?.autoCompaction?.[backend]} currentModel={providers?.compactionModels?.[backend] ?? ""} />
        ) : null}
      </div>
    </details>
  );
}

const SOURCES: Record<BackendRuntimeStatus["source"], string> = {
  env: "FLOW_CLAUDE_PATH",
  setting: "Set in Settings",
  path: "From PATH",
  bundled: "Bundled with Flow",
};

function BackendInstallation({ backend, status, current, onChanged }: {
  backend: BackendRuntimeName;
  status: BackendRuntimeStatus;
  current: string;
  onChanged: () => Promise<void>;
}) {
  const { refresh } = useHost();
  const { save } = useSaveSettings();
  const [pathKey, setPathKey] = useState(0);
  const { job } = status;
  const busy = job.state === "installing" || job.state === "updating";
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy) void onChanged();
    wasBusy.current = busy;
    if (!busy) return;
    const timer = window.setInterval(() => void refresh(), 2000);
    return () => window.clearInterval(timer);
  }, [busy]);
  const name = backend === "claude" ? "Claude Code" : "Pi";
  const update = runtimeUpdate(status);
  async function start(action: "install" | "update") {
    const response = await authenticatedFetch(`/api/backend-runtimes/${backend}/${action}`, { method: "POST" });
    if (!response.ok) toast.error(((await response.json()) as { error?: string }).error ?? `Could not ${action} ${name}.`);
    await refresh();
  }
  const problem = job.state === "failed" ? job.reason : status.warning;
  return (
    <>
      <SettingsRow
        label={name}
        hint={busy ? (job.state === "installing" ? "Installing…" : "Updating…")
          : status.source === "bundled" ? "Using the copy bundled with Flow. New models can be missing." : undefined}
      >
        <span className="truncate font-mono text-xs text-muted-foreground">
          {[SOURCES[status.source], status.version, status.path].filter(Boolean).join(" · ")}
        </span>
        {status.source === "bundled" ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void start("install")}>Install</Button>
        ) : update ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void start("update")}>Update to {update}</Button>
        ) : null}
      </SettingsRow>
      {problem ? <p className="px-3 py-2 text-xs text-destructive" role="alert">{problem}</p> : null}
      <SettingsRow label={`${name} path`}>
        <CommitInput
          key={pathKey}
          className="w-full font-mono sm:w-64"
          aria-label={`${name} path`}
          value={current}
          onCommit={async (next) => {
            if (await save({ backendRuntimes: { [backend]: { path: next } } }, `${name} path saved.`)) await onChanged();
            else setPathKey((key) => key + 1);
          }}
          placeholder="Find on PATH"
          spellCheck={false}
          autoComplete="off"
        />
      </SettingsRow>
    </>
  );
}

function AutoCompactionSettings({ backend, listing, current, currentModel }: {
  backend: string;
  listing: BackendModels;
  current: AutoCompaction | undefined;
  currentModel: string;
}) {
  const { save } = useSaveSettings();
  const [invalidPercent, setInvalidPercent] = useState(false);
  const mode = current?.mode ?? "default";
  const percent = current?.mode === "enabled" ? current.targetPercent : 80;
  const saveMode = (value: AutoCompaction | null): void => {
    void save({ providers: { autoCompaction: { [backend]: value } } }, "Compaction settings saved.");
  };
  return (
    <div className="flex flex-col border-t">
      <h3 className="flex items-center gap-1 px-3 pt-3 pb-1 text-sm font-semibold">
        Compaction
        <InfoButton label="Compaction">
          Applies to new and Revived Backend Sessions. Running Backend Sessions do not change. Manual compaction stays available when auto-compaction is disabled.
        </InfoButton>
      </h3>
      {backend === "pi" ? (
        <ModelField label="Compaction Model" backend={backend} listing={listing} loading={false}
          value={currentModel} placeholder="Use current model"
          info="Summarizes manual and automatic compactions. The model for normal turns does not change."
          onChange={(next) => void save({ providers: { compactionModels: { [backend]: next } } }, "Compaction settings saved.")} />
      ) : null}
      <SettingsRow label="Auto-compaction">
        <Select value={mode} onValueChange={(value) => {
          if (value === "default") saveMode(null);
          else if (value === "disabled") saveMode({ mode: value });
          else if (value === "enabled") saveMode({ mode: value, targetPercent: percent });
        }}>
          <SelectTrigger className="w-56" size="sm" aria-label={`${backend} Auto-compaction mode`}>
            <SelectValue>{mode === "default" ? "Use backend default" : mode === "disabled" ? "Disabled" : "Enabled with target"}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="default">Use backend default</SelectItem>
            <SelectItem value="disabled">Disabled</SelectItem>
            <SelectItem value="enabled">Enabled with target</SelectItem>
          </SelectContent>
        </Select>
      </SettingsRow>
      {mode === "enabled" ? (
        <SettingsRow
          label="Target percentage"
          hint={invalidPercent ? <span className="text-destructive">Enter an integer from 1 to 99.</span> : undefined}
          info={<>
            <span>The percentage is a target, not a guarantee.</span>
            <span>{listing.autoCompaction === "startup"
              ? "Claude can compact earlier. Backend limits still apply. A model change in a running Backend Session does not change its startup threshold."
              : "Pi uses the context window of each model to set reserved tokens. This also changes the summary token budget. If the context window is unknown, Pi keeps its SDK defaults. A model change uses the Settings from when the Backend Session opened."}</span>
          </>}
        >
          <CommitInput
            className="w-24"
            aria-label={`${backend} Auto-compaction target percentage`}
            type="number"
            min={1}
            max={99}
            step={1}
            value={String(percent)}
            onCommit={(next) => {
              const targetPercent = Number(next);
              const valid = next !== "" && Number.isInteger(targetPercent) && targetPercent >= 1 && targetPercent <= 99;
              setInvalidPercent(!valid);
              if (valid) saveMode({ mode: "enabled", targetPercent });
            }}
          />
        </SettingsRow>
      ) : null}
    </div>
  );
}

function ModelField({
  label,
  backend,
  listing,
  loading,
  value,
  placeholder,
  info,
  onChange,
}: {
  label: string;
  backend: string;
  listing: BackendModels | undefined;
  loading: boolean;
  value: string;
  placeholder: string;
  info?: ReactNode;
  onChange: (value: string) => void;
}) {
  const [search, setSearch] = useState("");
  const models = listing?.models ?? [];
  const filtered = models.filter((model) =>
    `${model.provider ?? ""} ${model.label ?? ""} ${model.id}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  const selectedModel = models.find((model) => model.id === value);
  const savedMissing = value !== "" && selectedModel === undefined;
  const displayValue = selectedModel
    ? `${selectedModel.provider ? `${selectedModel.provider} / ` : ""}${selectedModel.label ?? selectedModel.id}`
    : value
      ? `${value} (unavailable)`
      : placeholder;
  const hint = loading
    ? "Checking models…"
    : backend === "pi" && models.length === 0 && !listing?.problem
      ? "No authenticated models. Connect a Provider in pi, then check again."
      : undefined;
  return (
    <SettingsRow label={label} hint={hint} info={info}>
      {backend !== "pi" && !loading && models.length === 0 ? (
        <CommitInput
          className="w-56"
          aria-label={`${backend} ${label}`}
          value={value}
          placeholder={placeholder}
          onCommit={onChange}
          spellCheck={false}
          autoComplete="off"
        />
      ) : (
        <div className="flex w-56 flex-col gap-1">
          {models.length > 10 ? (
            <Input
              aria-label={`Search ${backend} ${label}`}
              placeholder="Filter models…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          ) : null}
          <Select
            value={value || UNSET}
            onValueChange={(next) => {
              if (typeof next === "string")
                onChange(next === UNSET ? "" : next);
            }}
          >
            <SelectTrigger
              className="w-full"
              size="sm"
              aria-label={`${backend} ${label}`}
            >
              <SelectValue>{displayValue}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={UNSET}>{placeholder}</SelectItem>
              {savedMissing ? (
                <SelectItem value={value} disabled>
                  {value} (unavailable)
                </SelectItem>
              ) : null}
              {filtered.map((model) => (
                <SelectItem key={model.id} value={model.id}>
                  {model.provider ? `${model.provider} / ` : ""}
                  {model.label ?? model.id}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
    </SettingsRow>
  );
}
