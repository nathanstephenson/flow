import type { LucideIcon } from "lucide-react";

export function PaneEmpty({ icon: Icon, children }: { icon: LucideIcon; children: string }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-4 text-sm text-muted-foreground">
      <Icon aria-hidden className="size-5" />
      <p>{children}</p>
    </div>
  );
}
