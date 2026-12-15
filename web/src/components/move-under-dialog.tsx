import { useState } from "react";

import type { SessionSummary } from "../../../src/protocol/commands.ts";
import { parentRefusal } from "../../../src/daemon/session-tree.ts";
import { sessionLabel } from "@client/session-label.ts";
import { working } from "@client/status.ts";
import { useCommand } from "@/agent-sessions.tsx";
import { railTrees, sessionTree } from "@/presentation/session-tree.ts";
import { StatusDot } from "@/components/status-indicator.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
  ComboboxValue,
} from "@/components/ui/combobox.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.tsx";

type Target = { session: SessionSummary; depth: number; refusal: string | undefined };

export function MoveUnderDialog({ session, sessions, onClose }: { session: SessionSummary; sessions: SessionSummary[]; onClose: () => void }) {
  const run = useCommand();
  const [target, setTarget] = useState<Target | null>(null);
  const tree = sessionTree(sessions);
  const targets = railTrees(sessions, new Set(), new Set(), new Set(sessions.map(({ id }) => id))).flatMap(({ rows }) =>
    rows.flatMap((row) =>
      "session" in row && row.session.id !== session.id
        ? [{ session: row.session, depth: row.depth, refusal: parentRefusal(tree, session.id, row.session.id) }]
        : [],
    ),
  );

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Move “{sessionLabel(session)}” under an Agent Session</DialogTitle>
          <DialogDescription>A tree can have at most three levels.</DialogDescription>
        </DialogHeader>
        <Combobox
          items={targets}
          value={target}
          isItemEqualToValue={(left: Target, right: Target) => left.session.id === right.session.id}
          itemToStringLabel={(candidate: Target) => sessionLabel(candidate.session)}
          itemToStringValue={(candidate: Target) => candidate.session.id}
          onValueChange={(value) => setTarget(value as Target | null)}
        >
          <ComboboxTrigger aria-label="Parent Agent Session" render={<Button variant="outline" className="w-full justify-between" />}>
            <ComboboxValue>
              {(picked: Target | null) => picked === null
                ? <span className="text-muted-foreground">Choose a Parent Agent Session</span>
                : <span className="truncate">{sessionLabel(picked.session)}</span>}
            </ComboboxValue>
          </ComboboxTrigger>
          <ComboboxContent>
            <ComboboxInput showTrigger={false} placeholder="Filter Agent Sessions" />
            <ComboboxList>
              {(candidate: Target) => (
                <ComboboxItem
                  key={candidate.session.id}
                  value={candidate}
                  disabled={candidate.refusal !== undefined}
                  style={{ paddingLeft: `${0.5 + candidate.depth}rem` }}
                >
                  <StatusDot status={candidate.session.status} working={working(candidate.session)} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{sessionLabel(candidate.session)}</span>
                    {candidate.refusal === undefined ? null : (
                      <span className="block truncate text-xs text-muted-foreground">{candidate.refusal}</span>
                    )}
                  </span>
                </ComboboxItem>
              )}
            </ComboboxList>
            <ComboboxEmpty>No Agent Session matches.</ComboboxEmpty>
          </ComboboxContent>
        </Combobox>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            disabled={target === null}
            onClick={() => {
              onClose();
              void run({ type: "set_parent", sessionId: session.id, parentId: target!.session.id });
            }}
          >
            Move
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
