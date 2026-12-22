import { createContext, useContext, useEffect, useState } from "react";
import { X } from "lucide-react";

import { useHost } from "@/host.tsx";
import type { SettingsSection } from "@/presentation/route.ts";
import { useSaveSettings } from "@/components/settings-parts.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/utils.ts";

const STEPS: { section: SettingsSection; target: string; title: string; description: string }[] = [
  { section: "projects", target: "project-root", title: "Project Root", description: "Set the folder where your repositories are." },
  { section: "projects", target: "projects", title: "Projects", description: "Add the repositories you work in." },
  { section: "permissions", target: "isolation", title: "Isolation Mode", description: "Choose what an agent can change on this machine." },
  { section: "providers", target: "default-backend", title: "Backend", description: "Choose the Backend for new Agent Sessions. A Backend that is not logged in shows the fix below." },
  { section: "providers", target: "default-model", title: "Default Model", description: "Choose the model for new Agent Sessions on the default Backend." },
  { section: "general", target: "notifications", title: "Notifications", description: "Get a notification when an Agent Session needs your answer." },
];

type Setup = { step: number | undefined; go: (step: number) => void; stop: () => void; leave: () => void };

export const SetupContext = createContext<Setup>({ step: undefined, go: () => {}, stop: () => {}, leave: () => {} });

export const useSetup = () => useContext(SetupContext);

export function useSetupState(openSettings: (section: SettingsSection) => void, leaveSettings: () => void): Setup {
  const { config } = useHost();
  const [step, setStep] = useState<number>();
  const [offered, setOffered] = useState(false);
  const go = (next: number) => {
    setStep(next);
    openSettings(STEPS[next]!.section);
  };

  useEffect(() => {
    if (offered || config.retention === undefined || config.setup?.completed === true) return;
    setOffered(true);
    go(0);
  }, [offered, config.retention, config.setup?.completed]);

  const stop = () => setStep(undefined);
  return { step, go, stop, leave: () => { stop(); leaveSettings(); } };
}

export function SetupCard({ section, className }: { section: SettingsSection | undefined; className: string }) {
  const { step, go, stop, leave } = useSetup();
  const { save, saving } = useSaveSettings();
  const current = step === undefined ? undefined : STEPS[step]!;

  useEffect(() => {
    if (current === undefined || current.section !== section) return;
    const target = document.getElementById(current.target);
    if (target instanceof HTMLDetailsElement) target.open = true;
    target?.scrollIntoView({ behavior: "smooth" });
  }, [current, section]);

  if (step === undefined || current === undefined) return null;
  const last = step === STEPS.length - 1;

  const complete = async (announced: string) => {
    if (await save({ setup: { completed: true } }, announced)) leave();
  };

  return (
    <aside
      aria-label="Setup"
      className={cn("z-50 flex w-80 max-w-[calc(100%-2rem)] flex-col gap-3 rounded-2xl bg-popover p-3 text-sm text-popover-foreground shadow-lg ring-1 ring-foreground/5 dark:ring-foreground/10", className)}
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-xs text-muted-foreground">Setup · {step + 1} of {STEPS.length}</p>
          <p className="font-semibold">{current.title}</p>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="Close setup" onClick={stop}>
          <X aria-hidden />
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{current.description}</p>
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="sm" className="mr-auto" disabled={saving} onClick={() => void complete("Setup skipped.")}>
          Skip setup
        </Button>
        {section === current.section ? null : (
          <Button variant="outline" size="sm" onClick={() => go(step)}>Show</Button>
        )}
        <Button variant="outline" size="sm" disabled={step === 0} onClick={() => go(step - 1)}>
          Back
        </Button>
        {last ? (
          <Button size="sm" disabled={saving} onClick={() => void complete("Setup complete.")}>Finish</Button>
        ) : (
          <Button size="sm" onClick={() => go(step + 1)}>Next</Button>
        )}
      </div>
    </aside>
  );
}
