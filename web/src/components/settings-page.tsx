import { lazy, Suspense } from "react";
const WorkflowsSettings = lazy(() => import('./settings-workflows.tsx'));
const McpSettings = lazy(() => import('./settings-mcp.tsx'));
const SecretsSettings = lazy(() => import('./settings-secrets.tsx'));
import type { SettingsSection } from "@/presentation/route.ts";
import { useSetup } from "@/components/setup.tsx";
import { cn } from "@/lib/utils.ts";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { InfoButton } from "@/components/settings-parts.tsx";
import { GeneralSettings } from "@/components/settings-general.tsx";
import { ProjectsSettings } from "@/components/settings-projects.tsx";
import { PermissionsSettings } from "@/components/settings-permissions.tsx";
import { ProvidersSettings } from "@/components/settings-providers.tsx";
import { AppearanceSettings } from "@/components/settings-appearance.tsx";
import { KeyboardSettings } from "@/components/settings-keyboard.tsx";

/**
 * The Settings, one section at a time.
 *
 * Machine-wide, and the page says so once at the top rather than on each field: they live in the
 * Session Host's state root and govern every Agent Session on the machine, which is the thing most
 * likely to be misread in a window that is otherwise showing one Scope.
 *
 * Which section is on screen comes from the route, not from state here — reloading stays where you
 * were and a section can be linked to (web/src/presentation/route.ts).
 */
export function SettingsPage({ section, title }: { section: SettingsSection; title: string }) {
  const { step, go: goToSetup } = useSetup();
  return (
    <div className="transcript-scroller min-h-0 min-w-0 flex-1 overflow-y-auto">
      <div className={cn("mx-auto flex flex-col gap-6 px-4 py-8 sm:px-6", section === "workflows" ? "w-full" : "max-w-2xl", step !== undefined && "pb-44")}>
        <header className="flex items-center gap-2">
          <h1 className="text-lg font-semibold">{title}</h1>
          <Badge variant="secondary">Machine-wide</Badge>
          <InfoButton label="Machine-wide">
            These apply to every Agent Session on this machine, not to one Scope.
          </InfoButton>
          {section === "general" ? (
            <Button className="ml-auto" size="sm" variant="outline" onClick={() => goToSetup(0)}>
              Run setup again
            </Button>
          ) : null}
        </header>

        <Suspense fallback={<p>Loading settings…</p>}>
          {section === 'workflows' && <WorkflowsSettings />}
          {section === 'secrets' && <SecretsSettings />}
          {section === 'mcp' && <McpSettings />}
        </Suspense>
        {section === "general" ? <GeneralSettings /> : null}
        {section === "projects" ? <ProjectsSettings /> : null}
        {section === "permissions" ? <PermissionsSettings /> : null}
        {section === "providers" ? <ProvidersSettings /> : null}
        {section === "appearance" ? <AppearanceSettings /> : null}
        {section === "keyboard" ? <KeyboardSettings /> : null}
      </div>
    </div>
  );
}
