import { useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Info, RotateCcw } from "lucide-react";

import type { SettingsPatch } from "../../../src/protocol/settings.ts";
import { useHost } from "@/host.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.tsx";
import { toast } from "@/components/ui/toaster.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";

/**
 * The furniture every section of the Settings is built from.
 *
 * Its own module rather than living beside the page, because the page picks which section to render
 * and each section needs these — putting them together makes the two import each other, which works
 * in ESM only by accident of hoisting.
 */

/** A titled block with its own explanation. Every section is made of these. */
export function SettingsGroup({
  id,
  title,
  description,
  info,
  action,
  children,
}: {
  id?: string;
  title: string;
  description?: ReactNode;
  info?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} className="flex scroll-mt-8 flex-col gap-3">
      <header className="flex flex-col gap-1">
        <div className="flex items-center gap-1">
          <h2 className="text-sm font-semibold">{title}</h2>
          {info === undefined ? null : <InfoButton label={title}>{info}</InfoButton>}
          {action === undefined ? null : <div className="ml-auto">{action}</div>}
        </div>
        {description === undefined ? null : (
          <p className="text-sm text-muted-foreground">{description}</p>
        )}
      </header>
      {children}
    </section>
  );
}

/** A bordered card of `SettingsRow`s. */
export function SettingsRows({ children }: { children: ReactNode }) {
  return <div className="flex flex-col rounded-lg border">{children}</div>;
}

/** One setting: label and optional one-line hint on the left, the control on the right. */
export function SettingsRow({
  id,
  label,
  hint,
  info,
  children,
}: {
  id?: string;
  label: string;
  hint?: ReactNode;
  info?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div id={id} className="flex min-h-12 scroll-mt-8 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b px-3 py-2 last:border-b-0">
      <div className="flex min-w-0 flex-col">
        <span className="flex items-center gap-1 text-sm">
          {label}
          {info === undefined ? null : <InfoButton label={label}>{info}</InfoButton>}
        </span>
        {hint === undefined ? null : <span className="text-xs text-muted-foreground">{hint}</span>}
      </div>
      <div className="flex min-w-0 items-center gap-2">{children}</div>
    </div>
  );
}

/** The longer explanation of a setting, one click away rather than always on screen. */
export function InfoButton({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger
        render={<Button variant="ghost" size="icon-xs" aria-label={`About ${label}`} className="text-muted-foreground" />}
      >
        <Info aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="start" className="flex flex-col gap-2 text-xs text-muted-foreground">
        {children}
      </PopoverContent>
    </Popover>
  );
}

/** Puts a setting back to its default. Render it only when the value differs from the default. */
export function ResetButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label={label} onClick={onClick} />}>
        <RotateCcw aria-hidden />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** A text field that saves on Enter or blur, and reverts on Escape. */
export function CommitInput({
  value,
  onCommit,
  ...props
}: Omit<ComponentProps<typeof Input>, "value" | "onChange" | "defaultValue"> & {
  value: string;
  onCommit: (next: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const sent = useRef(value);
  useEffect(() => {
    setDraft(value);
    sent.current = value;
  }, [value]);

  const commit = (): void => {
    const next = draft.trim();
    if (next === sent.current) return;
    sent.current = next;
    onCommit(next);
  };

  return (
    <Input
      {...props}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        } else if (event.key === "Escape" && draft !== value) {
          event.preventDefault();
          event.stopPropagation();
          setDraft(value);
          sent.current = value;
        }
      }}
    />
  );
}

/** A read-only fact about this Session Host, in the same two-column shape throughout. */
export function SettingsFact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b py-1.5 last:border-b-0">
      <span className="text-sm text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate text-right font-mono text-xs">{children}</span>
    </div>
  );
}

/**
 * Saving, and what it does about being refused.
 *
 * The daemon validates and answers 400 with a message naming the field, rather than warning and
 * keeping the old value the way it does for the file on disk. That message is the useful one, so it
 * is shown verbatim — a settings page that reports success while quietly keeping the old value is
 * the one behaviour worth engineering against.
 */
export function useSaveSettings(): {
  save: (patch: SettingsPatch, announced: string) => Promise<boolean>;
  saving: boolean;
} {
  const { saveSettings } = useHost();
  const [saving, setSaving] = useState(false);

  const save = useCallback(
    async (patch: SettingsPatch, announced: string): Promise<boolean> => {
      setSaving(true);
      try {
        await saveSettings(patch);
        toast.info(announced);
        return true;
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Could not save the Settings");
        return false;
      } finally {
        setSaving(false);
      }
    },
    [saveSettings],
  );

  return { save, saving };
}
