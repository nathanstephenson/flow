import type { SessionSummary } from "../../../src/protocol/commands.ts";
import { projectName } from "@client/project-name.ts";
import { sessionLabel } from "@client/session-label.ts";
import { working } from "@client/status.ts";
import { StatusDot } from "@/components/status-indicator.tsx";
import { Combobox, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox.tsx";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog.tsx";
import { findSessionOrder, matchesSession } from "@/presentation/find-session.ts";

export function FindSessionDialog({
  open,
  onOpenChange,
  sessions,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessions: readonly SessionSummary[];
  onPick: (sessionId: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="top-[20%] translate-y-0 gap-0 p-2 sm:max-w-lg">
        <DialogTitle className="sr-only">Find Agent Session</DialogTitle>
        <Combobox
          inline
          open={open}
          onOpenChange={onOpenChange}
          autoHighlight
          items={findSessionOrder(sessions)}
          filter={(summary: SessionSummary, query) => matchesSession(summary, query)}
          itemToStringLabel={(summary: SessionSummary) => sessionLabel(summary)}
          onValueChange={(summary: SessionSummary | null) => {
            if (!summary) return;
            onPick(summary.id);
            onOpenChange(false);
          }}
        >
          <ComboboxInput showTrigger={false} placeholder="Find Agent Session" />
          <ComboboxList className="mt-2 max-h-96">
            {(summary: SessionSummary) => (
              <ComboboxItem key={summary.id} value={summary} className="pr-2">
                <StatusDot status={summary.status} working={working(summary)} />
                <span className="min-w-0 flex-1 truncate">{sessionLabel(summary)}</span>
                <span className="max-w-1/2 shrink-0 truncate text-xs text-muted-foreground">
                  {[projectName(summary.scope, summary.worktree, summary.readOnly), summary.branch?.name].filter(Boolean).join(" · ")}
                </span>
              </ComboboxItem>
            )}
          </ComboboxList>
          <ComboboxEmpty className="flex empty:hidden">No Agent Session matches.</ComboboxEmpty>
        </Combobox>
      </DialogContent>
    </Dialog>
  );
}
