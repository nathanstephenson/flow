import { useEffect, useState } from "react";

import { WHISPER_MODELS, type DictationEngine, type DictationStatus, type WhisperModel } from "../../../src/protocol/settings.ts";
import { useHost } from "@/host.tsx";
import { dictationAvailable } from "@/dictation.ts";
import { SaveRow, SettingsFact, SettingsGroup, useSaveSettings } from "@/components/settings-parts.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.tsx";

const ENGINES: Record<DictationEngine, string> = {
  off: "Off",
  browser: "Browser speech recognition",
  whisper: "whisper.cpp on this Session Host",
};

const MODELS: Record<WhisperModel, string> = {
  tiny: "tiny.en — 75 MB",
  base: "base.en — 142 MB",
  small: "small.en — 466 MB",
  medium: "medium.en — 1.5 GB",
};

export function DictationSettings() {
  const { config, refresh } = useHost();
  const { save, saving } = useSaveSettings();
  const saved = {
    engine: config.dictation?.engine ?? "off",
    model: config.dictation?.model ?? "base",
    whisperServer: config.dictation?.whisperServer ?? "",
  };
  const [engine, setEngine] = useState<DictationEngine>(saved.engine);
  const [model, setModel] = useState<WhisperModel>(saved.model);
  const [whisperServer, setWhisperServer] = useState(saved.whisperServer);
  const reset = () => {
    setEngine(saved.engine);
    setModel(saved.model);
    setWhisperServer(saved.whisperServer);
  };
  useEffect(reset, [saved.engine, saved.model, saved.whisperServer]);

  const busy = config.dictationStatus?.state === "downloading" || config.dictationStatus?.state === "starting";
  useEffect(() => {
    if (!busy) return;
    const poll = setInterval(() => void refresh(), 2000);
    return () => clearInterval(poll);
  }, [busy, refresh]);

  if (config.retention === undefined) return null;

  const dirty = engine !== saved.engine || model !== saved.model || whisperServer.trim() !== saved.whisperServer;

  return (
    <SettingsGroup
      title="Dictation"
      description="Speak into the Composer. The browser engine uses the browser's own speech recognition; Chrome sends the audio to Google. The whisper engine sends the audio to this Session Host, which needs ffmpeg and whisper-server. English only."
    >
      <Select value={engine} disabled={saving} onValueChange={(next) => setEngine(next as DictationEngine)}>
        <SelectTrigger className="w-full sm:max-w-sm" aria-label="Dictation engine">
          <SelectValue>{ENGINES[engine]}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {(Object.keys(ENGINES) as DictationEngine[]).map((key) => (
            <SelectItem key={key} value={key}>{ENGINES[key]}</SelectItem>
          ))}
        </SelectContent>
      </Select>

      {engine === "whisper" ? (
        <>
          <Select value={model} disabled={saving} onValueChange={(next) => setModel(next as WhisperModel)}>
            <SelectTrigger className="w-full sm:max-w-sm" aria-label="Whisper model">
              <SelectValue>{MODELS[model]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {WHISPER_MODELS.map((key) => (
                <SelectItem key={key} value={key}>{MODELS[key]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <label className="flex flex-col gap-1">
            <span className="text-sm font-medium">whisper-server path</span>
            <Input
              className="font-mono"
              value={whisperServer}
              onChange={(event) => setWhisperServer(event.target.value)}
              placeholder="Found on PATH"
              spellCheck={false}
            />
          </label>
        </>
      ) : null}

      <div className="flex flex-col">
        {engine === "browser" ? (
          <SettingsFact label="This browser">{dictationAvailable("browser") ? "supported" : "not supported"}</SettingsFact>
        ) : null}
        {saved.engine === "whisper" && config.dictationStatus ? (
          <SettingsFact label="whisper-server">{statusLabel(config.dictationStatus)}</SettingsFact>
        ) : null}
      </div>

      <SaveRow
        dirty={dirty}
        saving={saving}
        onSave={() => void save({ dictation: { engine, model, whisperServer: whisperServer.trim() } }, "Dictation saved.")}
        onReset={reset}
      />
    </SettingsGroup>
  );
}

function statusLabel(status: DictationStatus): string {
  if (status.state === "failed") return `failed: ${status.reason}`;
  if (status.state === "downloading") return "downloading the model…";
  if (status.state === "starting") return "starting…";
  return status.state;
}
