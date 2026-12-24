import { useRef, useState } from "react";
import type { MergeMethod } from "../../../src/protocol/pull-request.ts";
import type { StackReview } from "../../../src/protocol/stack.ts";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.tsx";
import { methodLabels } from "@/presentation/pull-request.ts";

type Props = {
  review: StackReview | undefined;
  disabled: boolean;
  onCancel: () => void;
  onConfirm: (choice: { method?: MergeMethod; settle?: true }) => void;
};

export function StackConfirm({ review, disabled, onCancel, onConfirm }: Props) {
  const [chosen, setChosen] = useState<MergeMethod>();
  const last = useRef(review);
  if (review) last.current = review;
  const shown = last.current;
  if (!shown) return null;

  const merge = shown.action === "merge";
  const methods = shown.mergeMethods ?? [];
  const method = chosen && methods.includes(chosen) ? chosen : methods[0];
  const unavailable = disabled || !review || (merge && !method);
  const confirm = (settle?: true) => onConfirm({ ...(merge && method ? { method } : {}), ...(settle ? { settle } : {}) });
  return (
    <AlertDialog open={Boolean(review)} onOpenChange={open => { if (!open) onCancel(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{{ submit: "Submit stack?", sync: "Sync stack?", merge: `Merge stack into ${shown.view.trunk}?` }[shown.action]}</AlertDialogTitle>
          <AlertDialogDescription>{{
            submit: "Push stack branches and create or update PRs and their bases. New PRs are drafts with automatic titles. Existing draft states stay unchanged.",
            sync: "Fetch, rebase, and push stack branches. This changes local and remote branches. Conflicts restore all branches; resolve them with Rebase before a separately confirmed retry.",
            merge: "Merge all PRs of this stack on GitHub in one operation. If one PR cannot merge, none merge. Local commits that are not pushed are not merged. Merge and settle also settles the Agent Session after the whole stack is merged.",
          }[shown.action]}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="min-w-0 space-y-3 text-xs">
          <ul aria-label="Stack branches" className="max-h-48 space-y-1 overflow-y-auto wrap-anywhere">
            {shown.view.branches.map(branch => <li key={branch.name}>{branch.name} · {branch.pr ? `#${branch.pr.number} ${branch.pr.state}` : "new draft PR on Submit"}{branch.isMerged || branch.isQueued ? " (merged or queued; gh stack may skip)" : ""}</li>)}
          </ul>
          {merge && method ? <div className="flex flex-wrap items-center gap-2">
            <span>Merge method</span>
            <Select value={method} disabled={disabled} onValueChange={(next: MergeMethod | null) => { if (next) setChosen(next); }}>
              <SelectTrigger size="sm" aria-label="Merge method"><SelectValue>{methodLabels[method]}</SelectValue></SelectTrigger>
              <SelectContent>{methods.map(option => <SelectItem key={option} value={option}>{methodLabels[option]}</SelectItem>)}</SelectContent>
            </Select>
          </div> : null}
        </div>
        <AlertDialogFooter className="flex-col">
          {merge ? <AlertDialogAction disabled={unavailable} onClick={() => confirm(true)}>Merge and settle</AlertDialogAction> : null}
          <AlertDialogCancel className="order-last">Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={unavailable} onClick={() => confirm()}>{merge ? method ? methodLabels[method] : "Merge" : shown.action === "submit" ? "Submit" : "Sync"}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
