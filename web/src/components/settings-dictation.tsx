import { useEffect, useState } from "react";

import { WHISPER_MODEL_FILES, WHISPER_MODELS, type DictationEngine, type DictationStatus, type WhisperModel } from "../../../src/protocol/settings.ts";
import { useHost } from "@/host.tsx";
import { dictationAvailable } from "@/dictation.ts";
import {
  CommitInput,
  SettingsFact,
  SettingsGroup,
  SettingsRow,
  SettingsRows,
  useSaveSettings,
} from "@/components/settings-parts.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.tsx";

const ENGINES: Record<DictationEngine, string> = {
  off: "Off",
  browser: "Browser speech recognition",
  whisper: "whisper.cpp on this Session Host",
};

const modelLabel = (model: WhisperModel) => `${model}.en — ${WHISPER_MODEL_FILES[model].size}`;

export function DictationSettings() {
  const { config, refresh } = useHost();
  const { save, saving } = useSaveSettings();
  const engine = config.dictation?.engine ?? "off";
  const model = config.dictation?.model ?? "base";
  const whisperServer = config.dictation?.whisperServer ?? "";
  const [pathKey, setPathKey] = useState(0);

  const busy = config.dictationStatus?.state === "downloading" || config.dictationStatus?.state === "starting";
  useEffect(() => {
    if (!busy) return;
    const poll = setInterval(() => void refresh(), 2000);
    return () => clearInterval(poll);
  }, [busy, refresh]);

  if (config.retention === undefined) return null;

  return (
    <SettingsGroup title="Dictation">
      <SettingsRows>
        <SettingsRow
          label="Engine"
          info={
            <>
              <p>Speak into the Composer. English only.</p>
              <p>The browser engine uses the browser's own speech recognition. Chrome sends the audio to Google.</p>
              <p>The whisper engine sends the audio to this Session Host, which needs whisper-server.</p>
            </>
          }
        >
          <Select
            value={engine}
            disabled={saving}
            onValueChange={(next) => void save({ dictation: { engine: next as DictationEngine } }, "Dictation saved.")}
          >
            <SelectTrigger className="w-full sm:w-64" aria-label="Dictation engine">
              <SelectValue>{ENGINES[engine]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(ENGINES) as DictationEngine[]).map((key) => (
                <SelectItem key={key} value={key}>{ENGINES[key]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingsRow>

        {engine === "whisper" ? (
          <>
            <SettingsRow label="Model">
              <Select
                value={model}
                disabled={saving}
                onValueChange={(next) => void save({ dictation: { model: next as WhisperModel } }, "Dictation saved.")}
              >
                <SelectTrigger className="w-full sm:w-64" aria-label="Whisper model">
                  <SelectValue>{modelLabel(model)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {WHISPER_MODELS.map((key) => (
                    <SelectItem key={key} value={key}>{modelLabel(key)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingsRow>
            <SettingsRow label="whisper-server path">
              <CommitInput
                key={pathKey}
                className="w-full font-mono sm:w-64"
                aria-label="whisper-server path"
                value={whisperServer}
                onCommit={async (next) => {
                  if (!(await save({ dictation: { whisperServer: next } }, "Dictation saved."))) setPathKey((key) => key + 1);
                }}
                placeholder="Found on PATH"
                spellCheck={false}
              />
            </SettingsRow>
          </>
        ) : null}
      </SettingsRows>

      <div className="flex flex-col">
        {engine === "browser" ? (
          <SettingsFact label="This browser">{dictationAvailable("browser") ? "supported" : "not supported"}</SettingsFact>
        ) : null}
        {engine === "whisper" && config.dictationStatus ? (
          <SettingsFact label="whisper-server">{statusLabel(config.dictationStatus)}</SettingsFact>
        ) : null}
      </div>
    </SettingsGroup>
  );
}

function statusLabel(status: DictationStatus): string {
  if (status.state === "failed") return `failed: ${status.reason}`;
  if (status.state === "downloading") return "downloading the model…";
  if (status.state === "starting") return "starting…";
  return status.state;
}
