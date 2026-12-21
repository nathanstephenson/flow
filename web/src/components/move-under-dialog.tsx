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
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.tsx";

export type Target = { session: SessionSummary; depth: number; refusal: string | undefined };

export function parentTargets(sessions: SessionSummary[], childId: string | undefined): Target[] {
  const tree = sessionTree(sessions);
  return railTrees(sessions, new Set(), new Set(), new Set(sessions.map(({ id }) => id))).flatMap(({ rows }) =>
    rows.flatMap((row) =>
      "session" in row && row.session.id !== childId
        ? [{ session: row.session, depth: row.depth, refusal: parentRefusal(tree, childId, row.session.id) }]
        : [],
    ),
  );
}

export function TargetItem({ target }: { target: Target }) {
  return (
    <ComboboxItem value={target} disabled={target.refusal !== undefined} style={{ paddingLeft: `${0.5 + target.depth}rem` }}>
      <StatusDot status={target.session.status} working={working(target.session)} />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{sessionLabel(target.session)}</span>
        {target.refusal === undefined ? null : (
          <span className="block truncate text-xs text-muted-foreground">{target.refusal}</span>
        )}
      </span>
    </ComboboxItem>
  );
}

export function MoveUnderDialog({ session, sessions, onClose }: { session: SessionSummary; sessions: SessionSummary[]; onClose: () => void }) {
  const run = useCommand();
  const [target, setTarget] = useState<Target | null>(null);
  const targets = parentTargets(sessions, session.id);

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
              {(candidate: Target) => <TargetItem key={candidate.session.id} target={candidate} />}
            </ComboboxList>
            <ComboboxEmpty>No Agent Session matches.</ComboboxEmpty>
          </ComboboxContent>
        </Combobox>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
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
