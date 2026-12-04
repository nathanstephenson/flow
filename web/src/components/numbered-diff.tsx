import { createContext, Fragment, useContext, type ReactNode } from "react";
import type { DiffHunk, DiffLine } from "../../../src/protocol/git.ts";
import { diffLineClass } from "@/components/diff-text.tsx";
import { linePlace, type LinePlace } from "@/presentation/pull-request.ts";
import { cn } from "@/lib/utils.ts";

/** What a diff line carries in a Pull Request view: buttons shown on hover or focus, and blocks below it. */
export type LineDecorations = (path: string, line: DiffLine, place: LinePlace) => { actions?: ReactNode; below?: ReactNode };

const LineDecorationsContext = createContext<LineDecorations | undefined>(undefined);
export const LineDecorationsProvider = LineDecorationsContext.Provider;

/** Lives inside a pre. Line numbers are not selectable, so copied text is the diff only. */
export function NumberedDiff({ hunks, deleted, path, marked }: { hunks: DiffHunk[]; deleted: boolean; path?: string; marked?: number }) {
  const decorate = useContext(LineDecorationsContext);
  return (
    <span className="inline-block min-w-full align-top">
      {hunks.flatMap(hunk => hunk.lines).map((line, index) => {
        const place = path !== undefined && decorate ? linePlace(line) : undefined;
        const decorations = place && decorate!(path!, line, place);
        return (
          <Fragment key={index}>
            <span data-line={deleted ? line.old : line.new} className={cn("group/line relative inline-block min-w-full", diffLineClass(line.kind), index === marked && "shadow-[inset_2px_0_0_currentColor]")}>
              {decorations?.actions ? <span className="absolute top-0 left-0.5 z-10 flex gap-0.5 opacity-0 group-hover/line:opacity-100 focus-within:opacity-100">{decorations.actions}</span> : null}
              <span className="inline-block w-10 select-none pr-2 text-right tabular-nums text-muted-foreground">{line.old}</span>
              <span className="inline-block w-10 select-none pr-2 text-right tabular-nums text-muted-foreground">{line.new}</span>
              {line.text}
            </span>
            {"\n"}
            {decorations?.below ? <span className="sticky left-0 block w-[100cqw] font-sans text-sm whitespace-normal text-foreground">{decorations.below}</span> : null}
          </Fragment>
        );
      })}
    </span>
  );
}
