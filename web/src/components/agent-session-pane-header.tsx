import { ChevronDown, MoreHorizontal, PanelBottom, PanelRight } from "lucide-react";
import { Fragment, useState } from "react";

import { sessionLabel } from "@client/session-label.ts";
import { canRevive, occupied, working } from "@client/status.ts";
import { useAgentSessions, useCommand } from "@/agent-sessions.tsx";
import type { Docks } from "@/docks.ts";
import { useHost } from "@/host.tsx";
import type { DockSide } from "@/presentation/docks.ts";
import type { PathStep } from "@/presentation/session-tree.ts";
import type { Chrome } from "@/store/contract.ts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog.tsx";
import { PullRequestIndicators } from "@/components/pull-request-indicators.tsx";
import { McpConnectionMenu, useMcpConnectionStatus } from "@/components/mcp-status.tsx";
import { StatusDot } from "@/components/status-indicator.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.tsx";
import { toast } from "@/components/ui/toaster.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/utils.ts";
import { safePullRequestUrl } from "@/presentation/pull-request.ts";

/**
 * What this Agent Session *is*, and what can be done to it as a whole.
 *
 * The line it draws with the Composer: anything describing the *next turn* belongs down there, which
 * is why the model, the Effort level, the Conversation Context meter and abort all left. What stays
 * is identity and lifecycle — the title, the Docks and the overflow.
 *
 * The backend is not among them: the tab already names it, and a second copy costs a row of the
 * transcript's height to repeat something already on screen. Naming it was what forced this header
 * onto two rows; one line is the whole of what identity needs.
 *
 * The branch is deliberately *not* among them, though it was here first. It reads like identity, but
 * what the control is for is the edits the next message will cause — so it belongs with the rest of
 * "what this turn will do", and it lives on the composer's Scope Strip.
 *
 * Status is not among them: the rail already draws it for every Agent Session, including this one,
 * and a second copy over the transcript says nothing the reader cannot already see. The Agent Session
 * id is not either — it identifies nothing to a human, and the overflow menu copies it on request.
 *
 * Stock shadcn sans throughout and smaller than the transcript, so it stays legible without
 * competing with the document beside it.
 *
 * Affordances are hidden rather than disabled when they cannot apply. A permanently greyed control
 * teaches nothing.
 */
export type AgentSessionPaneHeaderProps = {
  sessionId: string;
  /** The Project name, shown before the title. */
  project: string | undefined;
  /** Absent when the Scope is not a listed Project, so the name is plain text. */
  onOpenProject: (() => void) | undefined;
  title: string;
  path: PathStep[];
  onOpenSession: (sessionId: string) => void;
  chrome: Chrome;
  /** Absent where the host cannot open a Shell, which is how the controls disappear rather than break. */
  docks?: Docks;
  /** Absent for a read-only Scope, which has no Git pane, so the link opens the Pull Request itself. */
  onOpenPullRequest?: () => void;
};

const BLUR_LAYERS = [
  { blur: 1, from: 85, to: 100 },
  { blur: 2, from: 75, to: 90 },
  { blur: 4, from: 65, to: 80 },
  { blur: 8, from: 50, to: 70 },
];

const CRUMB = "cursor-pointer rounded-sm text-muted-foreground outline-none transition-[color,text-shadow] duration-150 hover:text-foreground hover:[text-shadow:0_0_8px_color-mix(in_srgb,currentColor_60%,transparent)] focus-visible:ring-3 focus-visible:ring-ring/30";

export function AgentSessionPaneHeader({
  sessionId,
  project,
  onOpenProject,
  title,
  path,
  onOpenSession,
  chrome,
  docks,
  onOpenPullRequest,
}: AgentSessionPaneHeaderProps) {
  const current = path.at(-1);
  const pr = useAgentSessions().sessions.find((session) => session.id === sessionId)?.git?.pr;
  return (
    <div className="relative z-10 mb-[calc(var(--header-overlap,0px)*-1)] text-foreground">
      {/*
        * Solid in the top half, then a progressive blur over whatever scrolls beneath. One masked blur
        * only fades its opacity; stacked layers, each stronger and stopping higher, make the blur
        * itself fall off towards the bottom edge.
        */}
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
        {BLUR_LAYERS.map(({ blur, from, to }) => (
          <div
            key={blur}
            className="absolute inset-0"
            style={{
              backdropFilter: `blur(${blur}px)`,
              maskImage: `linear-gradient(to bottom, black ${from}%, transparent ${to}%)`,
            }}
          />
        ))}
        <div className="absolute inset-0 bg-background [mask-image:linear-gradient(to_bottom,black_50%,transparent)]" />
      </div>
      <div className="flex min-h-9 items-center gap-2 px-3 py-1.5 max-lg:min-h-12 max-lg:pl-12">
        <span className="flex min-w-0 items-baseline gap-1.5 text-sm">
          {project === undefined ? null : (
            <>
              {onOpenProject ? (
                <button
                  type="button"
                  className={cn(CRUMB, "shrink-0")}
                  title={`New Agent Session in ${project}`}
                  onClick={onOpenProject}
                >
                  {project}
                </button>
              ) : (
                <span className="shrink-0 text-muted-foreground">{project}</span>
              )}
              <span aria-hidden className="text-muted-foreground">/</span>
            </>
          )}
          {path.slice(0, -1).map((step) => (
            <Fragment key={step.session.id}>
              <button
                type="button"
                className={cn(CRUMB, "min-w-12 shrink-[100] truncate")}
                onClick={() => onOpenSession(step.session.id)}
              >
                {sessionLabel(step.session)}
              </button>
              {step.siblings.length > 0 ? <SiblingMenu step={step} onOpenSession={onOpenSession} /> : null}
              <span aria-hidden className="text-muted-foreground">/</span>
            </Fragment>
          ))}
          <span className="truncate font-medium">{title}</span>
          {current && current.siblings.length > 0 ? <SiblingMenu step={current} onOpenSession={onOpenSession} /> : null}
          {pr ? (
            <span className="ml-0.5 flex shrink-0 items-center gap-1.5 text-xs">
              <a
                className="rounded-sm font-mono text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/30"
                href={safePullRequestUrl(pr.url)}
                aria-label={`Pull Request #${pr.number}`}
                target="_blank"
                rel="noreferrer"
                onClick={(event) => {
                  if (!onOpenPullRequest || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  onOpenPullRequest();
                }}
              >
                #{pr.number}
              </a>
              <PullRequestIndicators pr={pr} className="-translate-y-[0.33px]" />
            </span>
          ) : null}
        </span>

        <div className="ml-auto flex items-center gap-1.5">
          {docks ? (
            <>
              <DockToggle side="bottom" docks={docks} />
              <DockToggle side="right" docks={docks} />
            </>
          ) : null}

          <PaneOverflowMenu sessionId={sessionId} chrome={chrome} />
        </div>
      </div>
    </div>
  );
}

function SiblingMenu({ step, onOpenSession }: { step: PathStep; onOpenSession: (sessionId: string) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="icon-xs" className="-mx-1 shrink-0 self-center text-muted-foreground" aria-label="Agent Sessions under the same Parent">
            <ChevronDown aria-hidden />
          </Button>
        }
      />
      <DropdownMenuContent className="w-max max-w-96 min-w-56">
        <DropdownMenuRadioGroup value={step.session.id} onValueChange={(id: string) => onOpenSession(id)}>
          {step.siblings.map((sibling) => (
            <DropdownMenuRadioItem key={sibling.id} value={sibling.id} closeOnClick>
              <StatusDot status={sibling.status} working={working(sibling)} />
              <span className="truncate">{sessionLabel(sibling)}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Show or minimise one Dock.
 *
 * Two buttons rather than one menu: which side a Dock is on is the whole of what distinguishes them,
 * and that is a thing an icon can say. Minimising is not closing — the Shells inside keep running —
 * so the copy says so rather than borrowing the word "close" from the tab that does end one.
 */
function DockToggle({ side, docks }: { side: DockSide; docks: Docks }) {
  const open = !docks.layout[side].minimised;
  const label = side === "bottom" ? "bottom Dock" : "right Dock";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={`${open ? "Minimise" : "Open"} the ${label}`}
            aria-pressed={open}
            className={cn(open && "bg-accent text-accent-foreground")}
            onClick={() => docks.dispatch({ type: "toggle", side })}
          />
        }
      >
        {side === "bottom" ? <PanelBottom aria-hidden /> : <PanelRight aria-hidden />}
      </TooltipTrigger>
      <TooltipContent>
        {open ? `Minimise the ${label} — Shells keep running` : `Open the ${label}`}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Everything that is not a primary action.
 *
 * The Revive lives here and only here (ADR 0003): the composer already Revives, a second affordance
 * for one act is how a confirm dialog gets born, and it must never fire on mount or on focus, because
 * a Revive silently spends money and edits files.
 *
 * Compaction is offered here now that the protocol has a `Command` for it, on the rule this slot was
 * reserved under: hide what this Agent Session cannot serve. A Dormant or Settled session is offered
 * it too — the host Revives for a compaction the way it does for a message (ADR 0003), and a session
 * parked at 90% occupancy is the one most worth compacting before it is picked up again. Only Ended
 * is hidden, which is the one state with no Conversation Context to reach.
 *
 * Fork is still declared on `Capabilities` with no `Command` behind it, and so is still not offered.
 */
function PaneOverflowMenu({ sessionId, chrome }: { sessionId: string; chrome: Chrome }) {
  const run = useCommand();
  const mcp = useMcpConnectionStatus(sessionId);
  const providers = useHost().config.providers;
  const summaryModel = chrome.backend === undefined ? undefined
    : providers?.summaries?.[chrome.backend] ?? (providers?.summary?.backend === chrome.backend ? providers.summary : undefined);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const { sessions, relocate, moveUnder } = useAgentSessions();
  const summary = sessions.find((session) => session.id === sessionId);
  const scopeMissing = summary?.scopeMissing;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button variant="ghost" size="icon" className="max-lg:size-10" aria-label="More actions">
              <MoreHorizontal aria-hidden />
            </Button>
          }
        />
        {/*
         * Upstream's content is `w-(--anchor-width)` so it matches the trigger, and the trigger here
         * is a 32px icon button — which would wrap every item onto three lines. `min-w-56` beats the
         * `min-w-32` upstream floors it at without fighting the anchor width.
         */}
        <DropdownMenuContent className="min-w-56">
          {scopeMissing ? (
            <DropdownMenuItem onClick={() => relocate(sessionId)}>Relocate…</DropdownMenuItem>
          ) : canRevive(chrome.status) ? (
            <DropdownMenuItem onClick={() => void run({ type: "revive", sessionId })}>
              Revive this Agent Session
            </DropdownMenuItem>
          ) : null}
          {/*
            * Everything but `running` and `ended`, which are the two the host refuses: a turn in
            * flight is still writing to the context that would be summarised, and an Ended session
            * has none. Stated here as a hidden item rather than left to come back as a 409.
            *
            * A Dormant one says so, because it Revives — and a Revive spends money and edits files
            * (ADR 0003), which is not something a menu item should do without saying it will.
            */}
          {chrome.capabilities?.compaction && !occupied(chrome.status) && chrome.status !== "ended" ? (
            <DropdownMenuItem onClick={() => void run({ type: "compact", sessionId })}>
              {canRevive(chrome.status)
                ? "Revive and compact the Conversation Context"
                : "Compact the Conversation Context"}
            </DropdownMenuItem>
          ) : null}
          {/*
            * Hidden when there is no Summary Model to name with, or nothing yet to name — the
            * same rule as everything above it.
            *
            * Offered to a Dormant Agent Session, and with no "Revive and…" prefix, which is the
            * one thing to be careful of when reading this next to Compact. A rename reads the
            * Presentation Transcript (ADR 0001), not the Conversation Context, so it starts no
            * Backend Session and spends nothing on this session (ADR 0003). Its cost is one call
            * to the Summary Model, somewhere else.
            */}
          {summaryModel && chrome.spoken ? (
            <DropdownMenuItem
              onClick={() => {
                // Said before the wait, not after it. Naming means spawning a whole Backend
                // Session for the Summary Model, which is the better part of a minute against a
                // real backend — long enough that a menu closing onto nothing reads as a click
                // that missed. The name arriving in the header is the completion signal.
                toast.info("Naming this Agent Session…");
                void run({ type: "rename", sessionId });
              }}
            >
              Name this Agent Session again
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onClick={() => moveUnder(sessionId)}>Move under…</DropdownMenuItem>
          {summary?.parentId === undefined ? null : (
            <DropdownMenuItem onClick={() => void run({ type: "set_parent", sessionId, parentId: null })}>
              Remove from parent
            </DropdownMenuItem>
          )}
          <McpConnectionMenu {...mcp} />
          <DropdownMenuItem onClick={() => void navigator.clipboard?.writeText(sessionId)}>
            Copy Agent Session id
          </DropdownMenuItem>
          {chrome.status === "ended" ? null : (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => setConfirmEnd(true)}>
                End Agent Session…
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <AlertDialog open={confirmEnd} onOpenChange={setConfirmEnd}>
        <AlertDialogContent>
          {/*
           * The app's only confirm. The copy avoids "close", "archive", "done" and "finished" — all
           * banned as synonyms for Settled — and it does not say "Settle", because this is the other
           * thing. It also does not imply the Agent Session disappears: an Ended one is never Reaped,
           * so it stays on disk and stays readable until somebody removes it by hand.
           */}
          <AlertDialogHeader>
            <AlertDialogTitle>End Agent Session</AlertDialogTitle>
            <AlertDialogDescription>
              No Backend Session will run and this one will refuse a Revive. Its Presentation
              Transcript stays readable and stays on disk.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            {/* Cancel is upstream's Close; Action deliberately is *not*, so it closes explicitly. */}
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setConfirmEnd(false);
                void run({ type: "dispose", sessionId });
              }}
            >
              End Agent Session
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
