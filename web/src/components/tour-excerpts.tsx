import { createContext, useContext } from "react";
import type { DiffExcerpt, TourExcerpt } from "../../../src/protocol/git.ts";
import { Button } from "@/components/ui/button.tsx";
import { NumberedDiff } from "@/components/numbered-diff.tsx";

export type TourExcerpts = { excerpts: Record<string, TourExcerpt>; openDiff?: ((excerpt: DiffExcerpt) => void) | undefined; branch?: string | undefined };

const TourExcerptsContext = createContext<TourExcerpts | undefined>(undefined);

export const TourExcerptsProvider = TourExcerptsContext.Provider;

/** A Diff Excerpt in place of its flow-diff fence. Undefined when the fence is not one the tour resolved. */
export function useTourExcerpt(lang: string | undefined): { excerpt: TourExcerpt; openDiff: TourExcerpts["openDiff"] } | undefined {
  const tour = useContext(TourExcerptsContext);
  const excerpt = lang?.startsWith("flow-diff") ? tour?.excerpts[lang] : undefined;
  const otherBranch = excerpt && "branch" in excerpt && excerpt.branch !== undefined && excerpt.branch !== tour!.branch;
  return excerpt && { excerpt, openDiff: otherBranch ? undefined : tour!.openDiff };
}

export function TourDiff({ excerpt, openDiff }: { excerpt: DiffExcerpt; openDiff: TourExcerpts["openDiff"] }) {
  return (
    <div className="overflow-hidden rounded-lg border bg-muted">
      <div className="flex items-center justify-between gap-2 border-b px-3 py-1 font-mono text-xs text-muted-foreground">
        <span className="min-w-0 break-all">{excerpt.path}</span>
        {openDiff ? <Button size="xs" variant="link" className="h-auto px-0" onClick={() => openDiff(excerpt)}>Open in diff</Button> : null}
      </div>
      <pre className="@container overflow-x-auto p-3">
        <code className="font-mono text-sm">
          <NumberedDiff hunks={excerpt.hunks} deleted={excerpt.deleted} path={excerpt.path} />
        </code>
      </pre>
    </div>
  );
}
