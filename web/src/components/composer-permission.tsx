import { useRef } from "react";

import type { PermissionChoice } from "../../../src/client/permission.ts";
import type { OpenPermission } from "../../../src/client/reduce.ts";
import { cn } from "@/lib/utils.ts";
import { ToolName } from "@/components/tool-name.tsx";
import { buttonVariants } from "@/components/ui/button.tsx";

const VARIANT = { allow: "default", always: "outline", deny: "ghost" } as const;

/**
 * What wants to run, above the box that cannot send a message until it is decided.
 *
 * The same object as `ComposerEnquiry` and `ComposerMenu` — the same grid-rows transition, the same
 * remembered-rows close, the same divs-not-buttons, the same focus staying in the editor. The divs
 * wear button styles here: two or three fixed choices read faster as one row than as a list. Three
 * surfaces sliding out of one composer with three behaviours would be three features; this is one
 * gesture used a third time.
 *
 * Like an Enquiry and unlike the `/` menu, it **cannot be dismissed** — it is holding a turn open.
 * Unlike an Enquiry, Escape does something rather than nothing: it refuses, which is a real answer
 * the model carries on from.
 *
 * `summary` is the one thing here that is not on `authorising`. What is being authorised has to be on
 * screen — "Allow Bash?" is not a question anybody can answer — and the précis of the call's
 * arguments already exists, on the `tool` Entry sharing this id. The caller reads it from the
 * transcript surface and passes it down, rather than the protocol carrying the input a second time.
 */
export function ComposerPermission({
  authorising,
  summary,
  choices,
  cursor,
  listboxId,
  rowId,
  onChoose,
  onHighlight,
}: {
  /** Absent when nothing is waiting, which is how this animates closed rather than vanishing. */
  authorising: OpenPermission | undefined;
  /** The call's arguments, précised — or undefined where there was nothing worth saying. */
  summary: string | undefined;
  /** Shared permission controls, narrowed to Allow / Deny for direct Workflow tools. */
  choices: readonly PermissionChoice[];
  cursor: number;
  listboxId: string;
  rowId: (index: number) => string;
  onChoose: (index: number) => void;
  onHighlight: (index: number) => void;
}) {
  const open = authorising !== undefined;

  // The last prompt worth showing, kept so the close has something to animate away — the trick
  // `ComposerMenu` documents and `ComposerEnquiry` reuses.
  const remembered = useRef<
    { authorising: OpenPermission; summary: string | undefined; choices: readonly PermissionChoice[] } | undefined
  >(undefined);
  if (authorising) remembered.current = { authorising, summary, choices };
  const shown = open ? { authorising, summary, choices } : remembered.current;

  return (
    <div
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none",
        open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
      )}
      aria-hidden={!open}
    >
      <div className="overflow-hidden">
        <div className="border-b">
          {shown ? (
            <>
              {shown.authorising.context ? (
                <div className="border-b border-border/40 px-3 py-1.5 text-xs text-muted-foreground">
                  {shown.authorising.context}
                </div>
              ) : null}
              {/*
                * `aria-live` on this row alone, as in `ComposerEnquiry`: a new prompt arriving is
                * worth announcing, and a live region over the cursor would narrate every arrow key.
                */}
              <div
                aria-live="polite"
                className="flex items-baseline gap-2 px-3 pt-2 pb-1 text-xs text-muted-foreground"
              >
                <span className="font-medium text-foreground">Authorise <ToolName name={shown.authorising.tool} />?</span>
                <span>this session has not been allowed to run it</span>
              </div>

              {/*
                * The arguments, monospaced, up to three lines: enough to read a whole command
                * before allowing it, not so much that the message that motivated it leaves the
                * screen. The whole of it is on the tool row above, in the transcript.
                */}
              {shown.summary ? (
                <div title={shown.summary} className="line-clamp-3 px-3 pb-1 font-mono text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{shown.summary}</div>
              ) : null}

              {shown.authorising.authorizationScope ? (
                <div className="px-3 pb-1.5 text-xs text-muted-foreground">
                  Scope: {shown.authorising.authorizationScope}
                </div>
              ) : null}

              <div
                id={listboxId}
                role="listbox"
                aria-orientation="horizontal"
                aria-label={`Authorise ${shown.authorising.tool}?`}
                className="flex flex-wrap gap-1.5 px-3 pt-1 pb-1"
              >
                {shown.choices.map((choice, index) => (
                  <div
                    key={choice.decision}
                    id={rowId(index)}
                    role="option"
                    // Single-select, so the cursor and the selection are one fact — the conflation
                    // `ComposerEnquiry` cannot make under multiSelect.
                    aria-selected={index === cursor}
                    // mousedown, not click, for the reason `ComposerEnquiry` gives: click lands after
                    // the editor has lost focus.
                    onMouseDown={(event) => {
                      event.preventDefault();
                      onChoose(index);
                    }}
                    onMouseEnter={() => onHighlight(index)}
                    className={cn(
                      buttonVariants({ variant: VARIANT[choice.decision], size: "sm" }),
                      "cursor-default",
                      index === cursor && "border-ring ring-3 ring-ring/30",
                    )}
                  >
                    {choice.label}
                    <span aria-hidden className="font-mono text-xs opacity-60">{index + 1}</span>
                  </div>
                ))}
              </div>
              {/*
                * The cursor's description, whole. "Always allow on this machine" is a sentence whose
                * consequence is in its second half, and that part should give someone pause.
                */}
              <div className="px-3 pb-2 text-xs text-muted-foreground">{shown.choices[cursor]?.description}</div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
