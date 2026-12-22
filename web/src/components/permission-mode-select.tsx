import type { AgentPermissionMode } from "../../../src/protocol/events.ts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.tsx";
import { QUIET_TRIGGER } from "@/lib/quiet-trigger.ts";

const MODES: { mode: AgentPermissionMode; label: string; hint: string }[] = [
  { mode: "ask", label: "Ask", hint: "Ask before tools run" },
  { mode: "auto", label: "Auto", hint: "A classifier allows safe tools, blocks risky ones" },
  { mode: "always", label: "Always", hint: "Run every tool without asking" },
];

export function PermissionModeSelect({ backend, value, disabled, label = "Permissions", onChange }: {
  backend: string | undefined;
  value: AgentPermissionMode;
  disabled?: boolean;
  label?: string;
  onChange: (mode: AgentPermissionMode) => void;
}) {
  if (backend !== "pi" && backend !== "claude") return null;
  const modes = MODES.filter(({ mode }) => backend === "claude" || mode !== "auto");
  return <Select value={value} disabled={disabled} onValueChange={(mode) => {
    if (mode === "ask" || mode === "always" || (backend === "claude" && mode === "auto")) onChange(mode);
  }}>
    <SelectTrigger aria-label={label} size="sm" className={QUIET_TRIGGER}>
      <SelectValue>{MODES.find(({ mode }) => mode === value)?.label}</SelectValue>
    </SelectTrigger>
    <SelectContent className="w-auto min-w-(--anchor-width)">
      {modes.map(({ mode, label, hint }) => (
        <SelectItem key={mode} value={mode}>
          <span className="flex flex-col">
            {label}
            <span className="text-xs text-muted-foreground">{hint}</span>
          </span>
        </SelectItem>
      ))}
    </SelectContent>
  </Select>;
}
