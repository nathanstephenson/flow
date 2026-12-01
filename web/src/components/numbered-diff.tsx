import { Fragment } from "react";
import type { DiffHunk } from "../../../src/protocol/git.ts";
import { diffLineClass } from "@/components/diff-text.tsx";
import { cn } from "@/lib/utils.ts";

/** Lives inside a pre. Line numbers are not selectable, so copied text is the diff only. */
export function NumberedDiff({ hunks, deleted }: { hunks: DiffHunk[]; deleted: boolean }) {
  return (
    <span className="inline-block min-w-full align-top">
      {hunks.flatMap(hunk => hunk.lines).map((line, index) => (
        <Fragment key={index}>
          <span data-line={deleted ? line.old : line.new} className={cn("inline-block min-w-full", diffLineClass(line.kind))}>
            <span className="inline-block w-10 select-none pr-2 text-right tabular-nums text-muted-foreground">{line.old}</span>
            <span className="inline-block w-10 select-none pr-2 text-right tabular-nums text-muted-foreground">{line.new}</span>
            {line.text}
          </span>
          {"\n"}
        </Fragment>
      ))}
    </span>
  );
}
