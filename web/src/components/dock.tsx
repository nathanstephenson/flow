import { Activity, lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Bot, FileText, GitBranch, Plus, SquareTerminal, Workflow, X, type LucideIcon } from "lucide-react";

import {
  dockSizeStep,
  sideWith,
  tabLabel,
  type DockLayout,
  type DockSide,
  type DockTab,
  type DockTabContent,
} from "@/presentation/docks.ts";
import { pickerSummary, type DockBadge, type DockTone } from "@/presentation/dock-badges.ts";
import { useDockBadges, useDockBadgeState } from "@/dock-badges.ts";
import { useArtifactList } from "@/artifacts.ts";
import type { MobileDetail } from "@/presentation/mobile-navigation.ts";
import type { DockAction } from "@/docks.ts";
import type { DiffExcerpt } from "../../../src/protocol/git.ts";
import { DockResizeHandle } from "@/components/dock-resize-handle.tsx";
import { GitPane } from "@/components/git-pane.tsx";
import type { AppendResult } from "@/components/composer.tsx";
import { SubagentsPane } from "@/components/subagents-pane.tsx";
import { ArtifactsPane } from "@/components/artifacts-pane.tsx";
import { useOpenArtifact } from "@/components/artifact-open.tsx";
import { lazyView } from "@/components/lazy-view.tsx";
import type { ShellStatus } from "@/components/shell-pane.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/utils.ts";

const ShellPane = lazyView(() => import("./shell-pane.tsx").then((module) => module.ShellPane));
const WorkflowsPane = lazy(() => import("./workflows-pane.tsx"));

export const DOCK_KIND_ICON: Record<DockTabContent["kind"], LucideIcon> = {
  shell: SquareTerminal,
  git: GitBranch,
  workflows: Workflow,
  subagents: Bot,
  artifacts: FileText,
};

const KIND_LABEL: Record<DockTabContent["kind"], string> = {
  shell: "Shell",
  git: "Git",
  workflows: "Workflows",
  subagents: "Agents",
  artifacts: "Artifacts",
};

type Kind = DockTabContent["kind"];

const LABELLED_TAB_PX = 104;

export type MobileDockNavigation = {
  tabId: string;
  detail: MobileDetail | undefined;
  onDetail: (detail: MobileDetail) => void;
  onBackDetail: () => void;
};

/**
 * One desktop Dock, or the body selected by the unified mobile tab row.
 *
 * Non-Shell tab bodies stay mounted while hidden. That is what preserves an unfinished commit message,
 * Workflow input, or graph selection when a reader changes mobile views. Shells are the deliberate
 * exception: hiding one disconnects its renderer while its host pty continues running, exactly as
 * minimising a desktop Dock always has.
 */
export function Dock({
  side,
  layout,
  sessionId,
  shells,
  git = true,
  dispatch,
  visible = true,
  mobile = false,
  mobileNavigation,
  onAddToDraft,
  diffTarget,
  onDiffShown,
}: {
  side: DockSide;
  layout: DockLayout;
  sessionId: string;
  shells: boolean;
  git?: boolean;
  dispatch: (action: DockAction) => void;
  visible?: boolean;
  mobile?: boolean;
  mobileNavigation?: MobileDockNavigation;
  onAddToDraft: (block: string) => AppendResult;
  diffTarget?: DiffExcerpt | undefined;
  onDiffShown?: (() => void) | undefined;
}) {
  const dock = layout[side];
  const root = useRef<HTMLElement>(null);
  const tablist = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tablist.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [dock.activeId]);
  const [statuses, setStatuses] = useState<Record<string, ShellStatus>>({});
  const noteStatus = useCallback((tabId: string, status: ShellStatus) => {
    setStatuses((current) => ({ ...current, [tabId]: status }));
  }, []);

  const activeId = mobileNavigation?.tabId ?? dock.activeId;
  const active = dock.tabs.find((tab) => tab.id === activeId);
  const label = side === "bottom" ? "bottom Dock" : "right Dock";
  const badgeFor = useDockBadges(sessionId, dock);
  const narrow = side === "right" && dock.size < dock.tabs.length * LABELLED_TAB_PX + 40;
  const kinds: Kind[] = [
    ...(shells ? ["shell" as const] : []),
    ...(git ? ["git" as const] : []),
    "workflows",
    "subagents",
    "artifacts",
  ];
  const choose = (kind: Kind, tabId: string = crypto.randomUUID()): void => dispatch({ type: OPEN_ACTION[kind], side, tabId });
  const resize = (px: number, available?: number): void =>
    dispatch({ type: "resize", side, px, ...(available === undefined ? {} : { available }) });

  return (
    <section
      ref={root}
      data-dock={side}
      aria-label={label}
      className={cn(
        "relative min-h-0 min-w-0 bg-background",
        visible ? "grid" : "hidden",
        mobile
          ? "col-start-1 row-start-1 grid-rows-[minmax(0,1fr)]"
          : side === "bottom"
            ? "col-start-1 row-start-2 grid-rows-[auto_minmax(0,1fr)] border-t"
            : "col-start-2 row-span-2 row-start-1 grid-rows-[auto_minmax(0,1fr)] border-l pt-[var(--header-overlap,0px)]",
      )}
    >
      {mobile ? null : (
        <>
          <DockResizeHandle
            side={side}
            size={dock.size}
            onResize={resize}
            onNudge={(direction, shiftKey) => {
              const frame = root.current?.closest<HTMLElement>("[data-dock-frame]");
              const available = frame === null || frame === undefined
                ? undefined
                : side === "bottom"
                  ? frame.clientHeight
                  : frame.clientWidth;
              resize(dock.size + direction * dockSizeStep(shiftKey), available);
            }}
          />

          <div className="flex h-10 min-w-0 items-center gap-1 border-b px-1">
            <div
              ref={tablist}
              role="tablist"
              aria-label={`${label} tabs`}
              aria-orientation="horizontal"
              className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]"
            >
              {dock.tabs.map((tab) => {
                const status = statuses[tab.id];
                const badge = badgeFor(tab.content);
                const label = tabLabel(dock, tab.id);
                const Icon = tab.content ? DOCK_KIND_ICON[tab.content.kind] : undefined;
                const note = status?.state === "gone" ? status.why : badge?.label;
                const selected = tab.id === dock.activeId;
                return (
                  <div
                    key={tab.id}
                    className={cn(
                      "group relative flex h-8 max-w-56 shrink-0 items-center gap-0.5 rounded-lg pr-1 text-sm",
                      narrow ? "pl-1.5" : "pl-3",
                      selected ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50",
                    )}
                  >
                    <Tooltip disabled={!narrow && note === undefined}>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            role="tab"
                            aria-selected={selected}
                            aria-label={note === undefined ? label : `${label}, ${note}`}
                            onClick={() => dispatch({ type: "activate", side, tabId: tab.id })}
                            className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch rounded-lg py-1 text-left outline-none focus-visible:z-10 focus-visible:ring-3 focus-visible:ring-ring/30 focus-visible:ring-inset"
                          />
                        }
                      >
                        {Icon ? <Icon aria-hidden className="size-4 shrink-0" /> : null}
                        {narrow && Icon ? null : <span className="truncate">{label}</span>}
                        {status === undefined || status.state === "connecting" ? null : <ShellDot status={status} />}
                        {badge ? <TabBadge badge={badge} /> : null}
                      </TooltipTrigger>
                      <TooltipContent>{narrow ? (note === undefined ? label : `${label} · ${note}`) : note}</TooltipContent>
                    </Tooltip>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      className={cn(
                        "rounded-md",
                        !selected && (narrow
                          ? "hidden group-focus-within:inline-flex group-hover:inline-flex"
                          : "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"),
                      )}
                      onClick={() => dispatch({ type: "close-tab", side, tabId: tab.id })}
                      title={tab.content?.kind === "shell" ? "Close this tab — ends its Shell" : "Close this tab"}
                      aria-label={`Close ${label}${tab.content?.kind === "shell" ? " — ends its Shell" : ""}`}
                    >
                      <X aria-hidden />
                    </Button>
                  </div>
                );
              })}
            </div>

            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="size-8 shrink-0 rounded-lg"
                    title="New tab"
                    aria-label={`New tab in the ${label}`}
                  />
                }
              >
                <Plus aria-hidden />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <ContentList sessionId={sessionId} layout={layout} kinds={kinds} onChoose={(kind) => choose(kind)} menu />
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </>
      )}

      <div className="relative min-h-0 min-w-0 overflow-hidden">
        {dock.tabs.length === 0 ? (
          visible ? <ContentList sessionId={sessionId} layout={layout} kinds={kinds} onChoose={(kind) => choose(kind)} /> : null
        ) : (
          dock.tabs.map((tab) => (
            <DockTabPanel
              key={tab.id}
              side={side}
              tab={tab}
              active={tab.id === active?.id}
              visible={visible && tab.id === active?.id}
              sessionId={sessionId}
              picker={<ContentList sessionId={sessionId} layout={layout} kinds={kinds} onChoose={(kind) => choose(kind, tab.id)} />}
              dispatch={dispatch}
              onStatus={(status) => noteStatus(tab.id, status)}
              mobileNavigation={mobileNavigation?.tabId === tab.id ? mobileNavigation : undefined}
              onAddToDraft={onAddToDraft}
              diffTarget={diffTarget}
              onDiffShown={onDiffShown}
            />
          ))
        )}
      </div>
    </section>
  );
}

function DockTabPanel({
  side,
  tab,
  active,
  visible,
  sessionId,
  picker,
  dispatch,
  onStatus,
  mobileNavigation,
  onAddToDraft,
  diffTarget,
  onDiffShown,
}: {
  side: DockSide;
  tab: DockTab;
  active: boolean;
  visible: boolean;
  sessionId: string;
  picker: ReactNode;
  dispatch: (action: DockAction) => void;
  onStatus: (status: ShellStatus) => void;
  mobileNavigation?: MobileDockNavigation;
  onAddToDraft: (block: string) => AppendResult;
  diffTarget?: DiffExcerpt | undefined;
  onDiffShown?: (() => void) | undefined;
}) {
  const content = tab.content;
  const openArtifact = useOpenArtifact();
  return (
    <Activity mode={visible ? "visible" : "hidden"}>
      <div
        role="tabpanel"
        aria-hidden={!visible}
        className="absolute inset-0 flex min-h-0 min-w-0 flex-col overflow-hidden"
      >
      {content?.kind === "workflows" ? (
        <Suspense fallback={<p className="p-4 text-sm text-muted-foreground">Loading workflows…</p>}>
          <WorkflowsPane
            key={sessionId}
            sessionId={sessionId}
            placement={side}
            executionId={
              mobileNavigation
                ? mobileNavigation.detail?.kind === "workflow-execution" ? mobileNavigation.detail.id
                  : mobileNavigation.detail?.kind === "workflow-step" ? content.executionId : undefined
                : content.executionId
            }
            onSelect={(executionId) => {
              dispatch({ type: "select-execution", side, tabId: tab.id, ...(executionId ? { executionId } : {}) });
              if (!mobileNavigation) return;
              if (executionId) mobileNavigation.onDetail({ kind: "workflow-execution", id: executionId });
              else mobileNavigation.onBackDetail();
            }}
            mobileNavigation={mobileNavigation ? {
              stepId: mobileNavigation.detail?.kind === "workflow-step" ? mobileNavigation.detail.id : "",
              onSelect: (stepId) => mobileNavigation.onDetail({ kind: "workflow-step", id: stepId }),
              onBack: mobileNavigation.onBackDetail,
            } : undefined}
          />
        </Suspense>
      ) : content?.kind === "git" ? (
        <GitPane
          key={`${sessionId}-${tab.id}`}
          sessionId={sessionId}
          pullRequest={content.pullRequest === true}
          onPullRequestShown={() => dispatch({ type: "pull-request-shown", side, tabId: tab.id })}
          diffTarget={diffTarget}
          onDiffShown={onDiffShown}
          onAddToDraft={onAddToDraft}
        />
      ) : content?.kind === "subagents" ? (
        <SubagentsPane
          key={tab.id}
          sessionId={sessionId}
          subagentId={
            mobileNavigation
              ? mobileNavigation.detail?.kind === "subagent" ? mobileNavigation.detail.id : undefined
              : content.subagentId
          }
          onSelect={(subagentId) => {
            dispatch({ type: "select-subagent", side, tabId: tab.id, ...(subagentId ? { subagentId } : {}) });
            if (!mobileNavigation) return;
            if (subagentId) mobileNavigation.onDetail({ kind: "subagent", id: subagentId });
            else mobileNavigation.onBackDetail();
          }}
        />
      ) : content?.kind === "artifacts" ? (
        <ArtifactsPane
          key={tab.id}
          sessionId={sessionId}
          artifactId={content.artifactId}
          revision={content.revision}
          onSelect={(artifactId, revision) => dispatch({
            type: "select-artifact", side, tabId: tab.id,
            ...(artifactId === undefined ? {} : { artifactId }), ...(revision === undefined ? {} : { revision }),
          })}
          onFull={(artifactId, revision) => openArtifact?.full(artifactId, revision)}
        />
      ) : content?.kind === "shell" ? (
        // Only the visible Shell owns a terminal/socket. Its pty keeps running while this is absent.
        active && visible ? (
          <Suspense fallback={<p className="p-4 text-sm text-muted-foreground">Loading Shell…</p>}>
            <ShellPane
              key={tab.id}
              sessionId={sessionId}
              shellId={content.shellId}
              onOpened={(shellId) => dispatch({ type: "remember-shell", side, tabId: tab.id, shellId })}
              onStatus={onStatus}
            />
          </Suspense>
        ) : null
      ) : visible ? picker : null}
      </div>
    </Activity>
  );
}

const OPEN_ACTION = {
  shell: "open-shell",
  git: "open-git",
  workflows: "open-workflows",
  subagents: "open-subagents",
  artifacts: "open-artifacts",
} as const satisfies Record<Kind, DockAction["type"]>;

function ContentList({
  sessionId,
  layout,
  kinds,
  onChoose,
  menu = false,
}: {
  sessionId: string;
  layout: DockLayout;
  kinds: Kind[];
  onChoose: (kind: Kind) => void;
  menu?: boolean;
}) {
  const state = useDockBadgeState(sessionId, true);
  const artifacts = useArtifactList(sessionId).artifacts?.length;
  const rows = kinds.map((kind) => {
    const Icon = DOCK_KIND_ICON[kind];
    const summary = pickerSummary(kind, { ...state, artifacts }, sideWith(layout, kind) !== undefined && (kind === "git" || kind === "workflows"));
    const body = (
      <>
        <Icon aria-hidden />
        <span className="truncate">{KIND_LABEL[kind]}</span>
        {summary ? (
          <span className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
            {summary.tone ? <ToneDot tone={summary.tone} /> : null}
            {summary.text}
          </span>
        ) : null}
      </>
    );
    return menu ? (
      <DropdownMenuItem key={kind} onClick={() => onChoose(kind)}>{body}</DropdownMenuItem>
    ) : (
      <Button key={kind} variant="ghost" className="w-full justify-start rounded-lg font-normal max-lg:min-h-10" onClick={() => onChoose(kind)}>
        {body}
      </Button>
    );
  });
  return menu ? rows : (
    <div className="grid h-full min-h-0 grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] content-start gap-0.5 overflow-auto p-2">
      {rows}
    </div>
  );
}

function ShellDot({ status }: { status: Exclude<ShellStatus, { state: "connecting" }> }) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        status.state === "live"
          ? "bg-status-active"
          : status.why === "exited"
            ? "ring-1 ring-muted-foreground/50"
            : "bg-destructive",
      )}
    />
  );
}

function TabBadge({ badge }: { badge: DockBadge }) {
  return "count" in badge ? (
    <Badge aria-hidden variant="secondary" className="h-4 px-1.5 tabular-nums">{badge.count}</Badge>
  ) : (
    <ToneDot tone={badge.tone} />
  );
}

const TONE_DOT: Record<DockTone, string> = {
  active: "animate-pulse bg-status-active",
  awaiting: "bg-status-awaiting",
  error: "bg-destructive",
};

function ToneDot({ tone }: { tone: DockTone }) {
  return <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT[tone])} />;
}
