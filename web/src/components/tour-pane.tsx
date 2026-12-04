import { useEffect, useRef, useState } from "react";
import type { DiffExcerpt, TourView } from "../../../src/protocol/git.ts";
import type { PullRequestRef } from "../../../src/protocol/pull-request.ts";
import { useHost } from "@/host.tsx";
import { Button } from "@/components/ui/button.tsx";
import { PullRequestMarkdown } from "@/components/pull-request-markdown.tsx";
import { TourExcerptsProvider } from "@/components/tour-excerpts.tsx";
import { tourStale } from "@/presentation/pull-request.ts";

export type TourTarget = { sessionId: string; pr?: PullRequestRef } | { project: string; pr: PullRequestRef };

type Props = {
  target: TourTarget;
  onOpenDiff?: (excerpt: DiffExcerpt) => void;
  /** A Pull Request Tour: written when the tab opens and there is none, and stale once the head moves on. */
  head?: string;
  onView?: (view: TourView) => void;
};

export function TourPane({ target, onOpenDiff, head, onView }: Props) {
  const { connection } = useHost();
  const [view, setView] = useState<TourView>();
  const [error, setError] = useState("");
  const generation = useRef(0);

  async function send(type: "tour" | "start_tour" | "cancel_tour") {
    const current = ++generation.current;
    setError("");
    try {
      let value = await connection.command<TourView>({ type, ...target });
      if (current !== generation.current) return;
      if (type === "tour" && value.state === "idle" && head !== undefined) value = await connection.command<TourView>({ type: "start_tour", ...target });
      if (current !== generation.current) return;
      setView(value);
      onView?.(value);
    } catch (failure) { if (current === generation.current) setError(String(failure)); }
  }

  useEffect(() => { void send("tour"); }, [connection, JSON.stringify(target)]);
  useEffect(() => {
    if (view?.state !== "running") return;
    const timer = window.setTimeout(() => void send("tour"), 2_000);
    return () => window.clearTimeout(timer);
  }, [view]);

  const running = view?.state === "running";
  const finished = view?.state === "done" || view?.state === "failed";
  const stale = head !== undefined && tourStale(view, head);
  return <section aria-label="Tour" className="min-w-0 space-y-4">
    <div className="flex items-center justify-between gap-2">
      {head === undefined ? <h2 className="font-semibold">Tour</h2> : <span />}
      <div className="flex gap-2">
        {running ? <Button size="sm" variant="outline" onClick={() => void send("cancel_tour")}>Cancel</Button> : null}
        {head === undefined || finished || view?.state === "idle" ? <Button size="sm" variant={stale || head === undefined ? "default" : "outline"} disabled={!view || running} onClick={() => void send("start_tour")}>{finished ? "Run tour again" : "Tour"}</Button> : null}
      </div>
    </div>
    {error ? <p role="alert">{error}</p> : null}
    {view?.state === "failed" ? <p role="alert">{view.problem}</p> : null}
    {finished && view.branch && view.head ? <p className="text-xs text-muted-foreground">{stale ? "Out of date. " : ""}Made for <span className="font-mono">{view.branch}</span> at <span className="font-mono">{view.head.slice(0, 8)}</span>{stale ? <>. The head is now <span className="font-mono">{head.slice(0, 8)}</span>.</> : null}</p> : null}
    {view === undefined ? <p>Reading tour…</p>
      : view.state === "idle" ? <p className="text-muted-foreground">A tour describes the committed changes on this branch.</p>
      : running ? <p role="status">Writing the tour…</p>
      : view.state === "done" ? <div className={stale ? "opacity-60" : undefined}><TourExcerptsProvider value={{ excerpts: view.excerpts, openDiff: onOpenDiff }}><PullRequestMarkdown body={view.text} repo={view.repo} headRefName={view.head} /></TourExcerptsProvider></div>
      : null}
  </section>;
}
