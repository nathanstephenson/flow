import { Cpu, FolderGit2, KeyRound, Keyboard, LogOut, Plug, Search, Settings, ShieldCheck, Type, Workflow } from "lucide-react";
import { useRef, useState, type ComponentType } from "react";

import { SETTINGS_SECTIONS, type SettingsSection } from "@/presentation/route.ts";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog.tsx";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group.tsx";
import { SettingsPage } from "@/components/settings-page.tsx";
import { SetupCard } from "@/components/setup.tsx";
import { cn } from "@/lib/utils.ts";
import { useHost } from "@/host.tsx";
import { useUpdates } from "@/updates.tsx";
import { runtimeBadge } from "@/presentation/backend-runtime.ts";

/**
 * The Settings, as a Dialog over the Agent Session view, so the rail and the pane stay live behind it.
 *
 * **Not a tablist.** Each section is a URL you can link to and reload into, which is navigation. So
 * the section buttons say `aria-current="page"`, as the rail does.
 */
const SECTIONS: Record<SettingsSection, { label: string; keywords: string; icon: ComponentType }> = {
  general: { label: "General", keywords: "update version channel notifications dictation voice whisper retention idle timeout dormant about host setup", icon: Settings },
  appearance: { label: "Appearance", keywords: "font typeface monospace", icon: Type },
  keyboard: { label: "Keyboard", keywords: "shortcut keys hotkey", icon: Keyboard },
  providers: { label: "Providers", keywords: "backend model effort claude pi compaction summary", icon: Cpu },
  projects: { label: "Projects", keywords: "repository root directory folder worktree", icon: FolderGit2 },
  mcp: { label: "MCP", keywords: "tools server connection oauth", icon: Plug },
  workflows: { label: "Workflows", keywords: "node runtime schedule definition", icon: Workflow },
  permissions: { label: "Permissions", keywords: "allow tools isolation sandbox bubblewrap filesystem", icon: ShieldCheck },
  secrets: { label: "Secrets", keywords: "secret token key password", icon: KeyRound },
};

const GROUPS: { title: string; sections: SettingsSection[] }[] = [
  { title: "Flow", sections: ["general", "appearance", "keyboard"] },
  { title: "Agents", sections: ["providers", "projects", "mcp", "workflows"] },
  { title: "Security", sections: ["permissions", "secrets"] },
];

function matches(name: SettingsSection, query: string): boolean {
  const { label, keywords } = SECTIONS[name];
  return `${label} ${keywords}`.toLowerCase().includes(query.trim().toLowerCase());
}

export function SettingsDialog({
  section,
  onSelect,
  onClose,
}: {
  section: SettingsSection | undefined;
  onSelect: (section: SettingsSection) => void;
  onClose: () => void;
}) {
  const { config } = useHost();
  const { status: updateStatus } = useUpdates();
  const providersBadge = runtimeBadge(config.backendRuntimeStatus);
  const [shown, setShown] = useState(section);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  if (section !== undefined && section !== shown) setShown(section);
  const found = SETTINGS_SECTIONS.filter((name) => matches(name, query));
  return (
    <Dialog open={section !== undefined} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        initialFocus={(openType) => (openType === "touch" ? false : search.current)}
        className="flex h-dvh w-full max-w-none flex-col gap-0 overflow-hidden rounded-none p-0 sm:h-[80vh] sm:w-[80vw] sm:max-w-none sm:flex-row sm:rounded-[min(var(--radius-4xl),calc(24px*var(--radius-scale)))]">
        <DialogTitle className="sr-only">Settings</DialogTitle>
        <nav
          aria-label="Settings sections"
          className="transcript-scroller flex shrink-0 overflow-x-auto border-b border-border pr-12 sm:w-60 sm:flex-col sm:overflow-x-hidden sm:overflow-y-auto gap-1 p-1 sm:border-r sm:border-b-0 sm:p-2"
        >
          <InputGroup className="mb-1 shrink-0 max-sm:hidden">
            <InputGroupAddon>
              <Search aria-hidden />
            </InputGroupAddon>
            <InputGroupInput
              ref={search}
              type="search"
              aria-label="Search Settings"
              placeholder="Search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && found[0] !== undefined) onSelect(found[0]);
              }}
            />
          </InputGroup>
          {GROUPS.map(({ title, sections }) => {
            const visible = sections.filter((name) => found.includes(name));
            if (visible.length === 0) return null;
            return (
              <div key={title} role="group" aria-label={title} className="flex shrink-0 gap-1 sm:flex-col">
                <span className="px-3 pt-2 pb-0.5 text-xs text-muted-foreground max-sm:hidden">{title}</span>
                {visible.map((name) => {
                  const { label, icon: Icon } = SECTIONS[name];
                  const current = name === shown;
                  return (
                    <Button
                      key={name}
                      variant="ghost"
                      aria-current={current ? "page" : undefined}
                      onClick={() => onSelect(name)}
                      className={cn(
                        "cursor-tilt justify-start gap-2 rounded-lg px-3 font-normal sm:w-full",
                        !current && "hover:bg-muted/50",
                        // A straight strip clipped by the rounded corners, as on the session rows.
                        current &&
                          "bg-muted bg-[image:linear-gradient(var(--primary),var(--primary))] bg-[length:100%_2px] bg-bottom bg-no-repeat text-foreground sm:bg-[length:2px_100%] sm:bg-left",
                      )}
                    >
                      <Icon aria-hidden />
                      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
                      {name === "general" && updateStatus?.updateAvailable ? (
                        <Badge variant="secondary" className="px-1.5">Update</Badge>
                      ) : null}
                      {name === "providers" && providersBadge ? (
                        <Badge variant="secondary" className="px-1.5">{providersBadge}</Badge>
                      ) : null}
                    </Button>
                  );
                })}
              </div>
            );
          })}
          {found.length === 0 ? <p className="px-3 py-2 text-xs text-muted-foreground">No match</p> : null}
          {config.authentication === "oidc" ? (
            <form action="/oauth/logout" method="post" className="m-0 flex shrink-0 sm:mt-auto">
              <Button type="submit" variant="ghost" className="h-auto w-full justify-start gap-2 rounded-lg px-3 py-2 font-normal">
                <LogOut aria-hidden />
                Sign out of Flow
              </Button>
            </form>
          ) : null}
        </nav>
        {shown === undefined ? null : <SettingsPage section={shown} title={SECTIONS[shown].label} />}
        <SetupCard section={shown} className="absolute right-4 bottom-4" />
      </DialogContent>
    </Dialog>
  );
}
