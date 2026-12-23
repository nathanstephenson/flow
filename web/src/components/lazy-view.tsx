import { lazy, type ComponentType } from "react";

import { Button } from "@/components/ui/button.tsx";

export function lazyView<Props extends object>(load: () => Promise<ComponentType<Props>>) {
  return lazy<ComponentType<Props>>(() =>
    load().then((view) => ({ default: view }), () => ({ default: ViewUnavailable })),
  );
}

export function ViewLoading() {
  return (
    <div className="flex h-full items-center justify-center">
      <p className="text-sm text-muted-foreground">Loading…</p>
    </div>
  );
}

function ViewUnavailable() {
  return (
    <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center text-sm text-muted-foreground">
      <p>This view could not be loaded. Flow may have been updated since this page was opened.</p>
      <p>Reloading discards unsent messages.</p>
      <Button variant="outline" size="sm" onClick={() => window.location.reload()}>Reload</Button>
    </div>
  );
}
