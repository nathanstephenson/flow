import { useState } from "react";

import { useAgentSessions } from "@/agent-sessions.tsx";
import { useHost } from "@/host.tsx";
import { reapableAt } from "@/presentation/reapable.ts";
import { DEFAULT_IDLE_TIMEOUT } from "../../../src/protocol/settings.ts";
import {
  CommitInput,
  SettingsFact,
  SettingsGroup,
  SettingsRow,
  SettingsRows,
  useSaveSettings,
} from "@/components/settings-parts.tsx";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion.tsx";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog.tsx";
import { UpdateSettings } from "@/components/settings-update.tsx";
import { NotificationSettings } from "@/components/settings-notifications.tsx";
import { DictationSettings } from "@/components/settings-dictation.tsx";

/**
 * General: updates, notifications, dictation, the retention window, and what this Session Host is.
 *
 * Retention is the one destructive Setting. Shortening it does not delete anything on save — the
 * next sweep does, within the hour — but saving is the moment the reader decides, so this is where
 * the count belongs. It is computed from the Agent Sessions already on screen rather than asked for:
 * a summary carries `status` and `settledAt`, which is everything the reaper uses (ADR 0006).
 */
export function GeneralSettings() {
  const { config } = useHost();
  const { sessions } = useAgentSessions();
  const { save } = useSaveSettings();

  const current = config.retention?.settled;
  const [pending, setPending] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [inputKey, setInputKey] = useState(0);
  const [idleKey, setIdleKey] = useState(0);

  if (current === undefined) {
    return (
      <>
        <UpdateSettings />
        <NotificationSettings />
        <SettingsGroup title="Retention">
          <p className="text-sm text-muted-foreground">This Session Host serves no Settings.</p>
        </SettingsGroup>
      </>
    );
  }

  // What the next sweep would take under the *proposed* window, which is the number the reader is
  // actually deciding about. Anything already doomed under the current one is not news.
  const newlyDoomed = (next: string): number => {
    const now = Date.now();
    return reapableAt(sessions, next, now).length - reapableAt(sessions, current, now).length;
  };
  const doomed = newlyDoomed(pending);

  const revert = (): void => setInputKey((key) => key + 1);
  const commit = async (next: string): Promise<void> => {
    setConfirming(false);
    if (!(await save({ retention: { settled: next } }, "Retention saved — it applies at the next sweep."))) revert();
  };

  return (
    <>
      <UpdateSettings />
      <NotificationSettings />
      <DictationSettings />
      <SettingsGroup title="Idle Timeout">
        <SettingsRows>
          <SettingsRow
            label="Make idle Agent Sessions Dormant after"
            info={
              <>
                <p>
                  A duration — <code className="font-mono">90m</code>, <code className="font-mono">4h</code> — or{" "}
                  <code className="font-mono">never</code>. Clear it to restore the default.
                </p>
                <p>Dormant stops the agent&apos;s processes to free memory. Your next message Revives it.</p>
                <p>Work in progress, scheduled wake-ups, unanswered prompts and open Shells keep an Agent Session Live.</p>
                <p>
                  With one VM per session, going Dormant deletes the VM and everything outside the Scope. The default
                  leaves those Agent Sessions Live. A duration you set includes them.
                </p>
              </>
            }
          >
            <CommitInput
              key={idleKey}
              className="w-32 font-mono"
              aria-label="Make idle Agent Sessions Dormant after"
              value={config.idleTimeout ?? ""}
              onCommit={(next) =>
                void save({ idleTimeout: next || null }, "Idle Timeout saved.").then((saved) => {
                  if (!saved) setIdleKey((key) => key + 1);
                })
              }
              placeholder={DEFAULT_IDLE_TIMEOUT}
              spellCheck={false}
            />
          </SettingsRow>
        </SettingsRows>
      </SettingsGroup>
      <SettingsGroup title="Retention">
        <SettingsRows>
          <SettingsRow
            label="Delete Settled Agent Sessions after"
            info={
              <>
                <p>
                  A duration — <code className="font-mono">90m</code>, <code className="font-mono">36h</code>,{" "}
                  <code className="font-mono">1d</code> — or <code className="font-mono">never</code> to keep them all.
                </p>
                <p>Only Settled Agent Sessions are deleted. Ended ones stay on disk.</p>
                <p>The Session Host sweeps once an hour, so a change applies within the hour.</p>
              </>
            }
          >
            <CommitInput
              key={inputKey}
              className="w-32 font-mono"
              aria-label="Delete Settled Agent Sessions after"
              value={current}
              onCommit={(next) => {
                if (newlyDoomed(next) === 0) return void commit(next);
                setPending(next);
                setConfirming(true);
              }}
              placeholder="1d"
              spellCheck={false}
            />
          </SettingsRow>
        </SettingsRows>
      </SettingsGroup>

      <Accordion>
        <AccordionItem value="about">
          <AccordionTrigger>About</AccordionTrigger>
          <AccordionContent className="flex flex-col">
            <SettingsFact label="Default Scope">{config.scope}</SettingsFact>
            <SettingsFact label="Backends">{config.backends.join(", ") || "none"}</SettingsFact>
            <SettingsFact label="Shells">{config.shell ? "available" : "unavailable"}</SettingsFact>
            <SettingsFact label="Settings file">&lt;state root&gt;/config.json</SettingsFact>
          </AccordionContent>
        </AccordionItem>
      </Accordion>

      {/*
       * The app's second confirm, and it follows the first one's rules (agent-session-pane-header):
       * it states what is lost, it counts it, and its action button says the thing it does. Shown
       * only when the new window reaches Agent Sessions the old one did not — re-saving a window
       * that already dooms something is not a new decision.
       */}
      <AlertDialog
        open={confirming}
        onOpenChange={(open) => {
          if (open) return;
          setConfirming(false);
          revert();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              This reaps {doomed} Agent Session{doomed === 1 ? "" : "s"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {doomed === 1 ? "One Settled Agent Session is" : `${doomed} Settled Agent Sessions are`}{" "}
              older than {pending}, so the next sweep will delete{" "}
              {doomed === 1 ? "its Presentation Transcript" : "their Presentation Transcripts"} from
              disk. That happens within the hour, not now, and it cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep the old window</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void commit(pending)}>
              Save anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
