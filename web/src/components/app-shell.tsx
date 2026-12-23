import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import { descendants } from "../../../src/daemon/session-tree.ts";
import { sessionLabel } from "@client/session-label.ts";
import { canSettle, occupied, railGroup } from "@client/status.ts";
import { useAgentSessionChrome } from "@/agent-session-view.tsx";
import { useAgentSessions, useCommand } from "@/agent-sessions.tsx";
import { useDocks } from "@/docks.ts";
import { useDraftStash } from "@/drafts.ts";
import { useHost } from "@/host.tsx";
import { useRailWidth } from "@/rail-width.ts";
import { useRailSections } from "@/rail-sections.ts";
import { usePinnedSessions } from "@/pinned-sessions.ts";
import { useClosedParents, useOpenSettled } from "@/rail-tree-open.ts";
import { useMobileViewport } from "@/lib/use-mobile-viewport.ts";
import { railWidthValue } from "@/presentation/rail-width.ts";
import { nextHeldAttention, visibleSessions, withHeldAttention, type HeldAttention } from "@/presentation/rail-sections.ts";
import { moveSessionCursor, retainSessionCursor } from "@/presentation/session-cursor.ts";
import { sessionProject } from "@/presentation/session-project.ts";
import { sessionTree } from "@/presentation/session-tree.ts";
import { useRoute } from "@/route.ts";
import { useAttentionNotifications } from "@/notifications.ts";
import { AgentSessionPane } from "@/components/agent-session-pane.tsx";
import { FindSessionDialog } from "@/components/find-session-dialog.tsx";
import { AgentSessionNav } from "@/components/agent-session-nav.tsx";
import { KeyboardLayer, type KeyboardHandlers } from "@/components/keyboard-layer.tsx";
import { lazyView, ViewLoading } from "@/components/lazy-view.tsx";
import { RailResizeHandle } from "@/components/rail-resize-handle.tsx";
import { SettingsDialog } from "@/components/settings-dialog.tsx";
import { SetupCard, SetupContext, useSetupState } from "@/components/setup.tsx";
import { Sidebar, SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar.tsx";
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
import { toast } from "@/components/ui/toaster.tsx";
import { ArtifactFullView } from "@/components/artifact-full-view.tsx";

const loadNewAgentSessionPage = () => import("./new-agent-session-page.tsx").then((module) => module.NewAgentSessionPage);
const NewAgentSessionPage = lazyView(loadNewAgentSessionPage);
const WorkflowSchedulesPage = lazyView(() => import("./workflow-schedules-page.tsx").then((module) => module.WorkflowSchedulesPage));
const SpendPage = lazyView(() => import("./spend-page.tsx").then((module) => module.SpendPage));
const PullRequestsPage = lazyView(() => import("./pull-requests-page.tsx").then((module) => module.PullRequestsPage));

/**
 * The frame: one rail, and whatever is beside it.
 *
 * It shows an Agent Session's pane or the New Agent Session view, and the route decides which
 * (web/src/route.ts). The New Agent Session view is the Agent Session route naming none, which is the
 * same thing the empty state used to be. The Settings open as a Dialog over both, so the rail and the
 * pane stay live behind them.
 *
 * `SidebarProvider` lives here rather than inside the rail, which is what makes that possible: the
 * width comes from `--sidebar-width` on the provider, so the rail can be dragged wider and hidden
 * altogether without either the rail or the pane knowing.
 *
 * The provider is *controlled* — this owns whether the rail is open — for one reason: ⌘B has to be
 * resolved by web/src/presentation/bindings.ts like every other key. Upstream binds it with its own
 * `window` listener inside the component, which would have been a second keyboard listener this app
 * could neither document nor suppress, so that listener is removed (see the FLOW note in
 * components/ui/sidebar.tsx).
 *
 * Whether the rail is open is deliberately *not* remembered across reloads, though its width is:
 * reloading into an app with no visible navigation is a bad first frame, and hiding the rail is a
 * momentary "give me the width" rather than a preference.
 *
 * It owns the route, and the state that is about the *app* rather than about any one Agent Session:
 * where the keyboard cursor is in the rail, the Docks, and the Drafts. Plus the auto-open rule
 * below.
 */
export function AppShell() {
  useMobileViewport();
  useAttentionNotifications();
  const { config } = useHost();
  const { sessions, loaded, moveUnder } = useAgentSessions();
  const {
    route,
    sessionId: focusedId,
    focus,
    openNewAgentSession, openSchedules, openSpend, openPullRequests,
    openSettings,
    openArtifact,
    leaveSettings,
  } = useRoute();
  const run = useCommand();
  useEffect(() => {
    void loadNewAgentSessionPage().catch(() => {});
  }, []);
  const setup = useSetupState(openSettings, leaveSettings);

  // Identity, not an index: attention events may reorder the rail while the keyboard is in it.
  const [cursorId, setCursorId] = useState<string | undefined>(undefined);
  const [railOpen, setRailOpen] = useState(true);
  /**
   * Whether the pane's transcript search field is on screen.
   *
   * Up here rather than in the pane because ⌘F is resolved by the one keyboard table like every
   * other key, and the pane it addresses cannot be reached from a handler by a data attribute while
   * it is not rendered. It closes when the focus moves, because the field mounted for one Agent
   * Session would otherwise reappear over another one's transcript and take the focus with it.
   */
  const [searchOpen, setSearchOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const rail = useRailWidth();
  const railSections = useRailSections();
  const { pinned, setPinned } = usePinnedSessions();
  const closedParents = useClosedParents();
  const openSettled = useOpenSettled();
  const [heldAttention, setHeldAttention] = useState<HeldAttention>();
  useEffect(() => {
    setHeldAttention((current) => nextHeldAttention(current, sessions, focusedId));
  }, [sessions, focusedId]);
  const railSessions = useMemo(() => withHeldAttention(sessions, heldAttention), [sessions, heldAttention]);
  const visible = useMemo(
    () => visibleSessions(railSessions, railSections.open, pinned, closedParents.closed, openSettled.open),
    [railSessions, railSections.open, pinned, closedParents.closed, openSettled.open],
  );

  /*
   * The focused Agent Session's Docks.
   *
   * Held here rather than in the pane because the pane remounts when the focus moves, and Docks that
   * minimised themselves every time you glanced at another Agent Session would be a bug — the same
   * reason the old Shell split's open-set lived up here. The Agent Session ids are passed in so the
   * remembered layouts of Reaped Agent Sessions can be forgotten.
   */
  const sessionIds = useMemo(() => sessions.map((session) => session.id), [sessions]);
  const docks = useDocks(focusedId, loaded ? sessionIds : undefined);
  const workflowDockPending = useRef<string | undefined>(undefined);
  const onCreated = useCallback((sessionId: string, openWorkflows = false) => {
    if (openWorkflows) workflowDockPending.current = sessionId;
    focus(sessionId);
  }, [focus]);
  useEffect(() => {
    if (workflowDockPending.current !== focusedId) return;
    workflowDockPending.current = undefined;
    docks.dispatch({ type: "open-workflows" });
  }, [docks, focusedId]);

  /*
   * The unsent messages, for the same reason the Docks are here: the pane remounts when the focus
   * moves, and a message someone was halfway through typing must not be destroyed by a glance at
   * another Agent Session. The ids are passed in so the Drafts of Reaped Agent Sessions are
   * forgotten — and unlike the Docks this is held in memory only, never in `localStorage`
   * (web/src/drafts.ts says why).
   */
  const drafts = useDraftStash(sessionIds);

  /**
   * The focused Agent Session's live chrome, which the rail and the shortcuts both read.
   *
   * The live status wins wherever there is one. A polled `SessionSummary.status` can be two seconds
   * stale, which is exactly long enough for the rail to contradict the pane after a Settle.
   */
  const chrome = useAgentSessionChrome(focusedId);

  /**
   * Open the freshest Agent Session on arrival — but only when the URL did not already name one, and
   * not when the candidate is Filed away.
   *
   * The Session Host groups the list by attention and activity (`railGroup`), so `sessions[0]` is the one most
   * worth landing on — whatever is awaiting a decision, else whatever is working, else the freshest
   * Idle one. Opening a Filed away Agent Session unasked would put a finished transcript in front
   * of someone who came to start work.
   *
   * Not while the Settings are open: focusing an Agent Session would close them, so a cold load into
   * the Settings must not be answered by silently closing them.
   *
   * **State rather than a ref, now that something renders differently while it is undecided.** The
   * empty state used to be a sentence and could be shown while this made up its mind; it is a form
   * now, and a form that appears for two frames before a transcript replaces it is worse than a
   * blank. So this has a third exit — it is decided once the list has answered, even when the answer
   * is that there was nothing worth opening.
   */
  const [landed, setLanded] = useState(false);
  useEffect(() => {
    if (landed) return;
    if (route.schedules || route.spend || route.pullRequests) {
      setLanded(true);
      return;
    }
    if (route.settings !== undefined) return;
    if (focusedId !== undefined) {
      setLanded(true);
      return;
    }
    /*
     * Nothing is decided until the list has answered. Before this, `sessions` is empty because
     * nobody has asked — see `SessionsValue.loaded` — and treating that as "there are none" would
     * show the New Agent Session form for a frame or two and then replace it with a transcript,
     * which is a worse first paint than a brief blank.
     */
    if (!loaded) return;
    setLanded(true);
    const candidate = sessions[0];
    // Nothing worth opening when there are none or every Agent Session is Filed away.
    if (!candidate || railGroup(candidate) === "filed-away") return;
    focus(candidate.id);
  }, [landed, loaded, sessions, focusedId, focus, route.settings, route.schedules, route.pullRequests]);

  // Keep the cursor on the same Agent Session across reordering. Only choose a replacement when
  // that identity was Reaped or hidden in a collapsed section, never merely because it moved to
  // another open group.
  const previousVisible = useRef(visible);
  useEffect(() => {
    const previous = previousVisible.current;
    previousVisible.current = visible;
    setCursorId((current) => retainSessionCursor(previous, visible, current));
  }, [visible]);

  const moveCursor = useCallback((step: number) => {
    setCursorId((current) => moveSessionCursor(visible, current, step));
  }, [visible]);

  useEffect(() => {
    setSearchOpen(false);
  }, [focusedId]);

  const openFocusedArtifact = useCallback(
    (artifactId: string, revision?: number) => { if (focusedId !== undefined) openArtifact(focusedId, artifactId, revision); },
    [focusedId, openArtifact],
  );

  const openNew = useCallback(() => {
    drafts.setParent(undefined);
    openNewAgentSession();
  }, [drafts, openNewAgentSession]);

  const [newPageKey, setNewPageKey] = useState(0);
  const openProject = useCallback(
    (path: string, parentId?: string) => {
      drafts.setScope(path);
      drafts.setParent(parentId);
      setNewPageKey((key) => key + 1);
      openNewAgentSession();
    },
    [drafts, openNewAgentSession],
  );

  const settleNow = useCallback(
    (sessionId: string) => {
      setPinned(sessionId, false);
      setCursorId((current) =>
        current === sessionId
          ? retainSessionCursor(visible, visible.filter((session) => session.id !== sessionId), current)
          : current,
      );
      void run({ type: "settle", sessionId }).then(() => {
        // States the reversal; does not offer to perform it. Undoing a Settle is a Revive, and a
        // Revive starts a Backend Session and spends money (ADR 0006, ADR 0003).
        toast.info("Settled — the next message Revives it.");
      });
    },
    [run, setPinned, visible],
  );

  const [settling, setSettling] = useState({ sessionId: "", label: "", children: 0 });
  const [confirmSettle, setConfirmSettle] = useState(false);
  const settle = useCallback(
    (sessionId: string) => {
      const children = descendants(sessionTree(sessions), sessionId)
        .filter((id) => sessions.some((session) => session.id === id && canSettle(session.status))).length;
      const session = sessions.find(({ id }) => id === sessionId);
      if (children === 0 || !session) return settleNow(sessionId);
      setSettling({ sessionId, label: sessionLabel(session), children });
      setConfirmSettle(true);
    },
    [sessions, settleNow],
  );

  /**
   * Focus lookups by data attribute rather than by threaded refs.
   *
   * Two shortcuts need to move focus into the pane, and the alternative is passing a ref through
   * AgentSessionPane purely so a keystroke can land — a prop it has no other use for.
   */
  const focusInPane = useCallback((selector: string) => {
    document.querySelector<HTMLElement>(`[data-pane] ${selector}`)?.focus();
  }, []);

  const handlers = useMemo<KeyboardHandlers>(
    () => ({
      "new-agent-session": openNew,
      "sidebar-next": () => moveCursor(1),
      "sidebar-previous": () => moveCursor(-1),
      "sidebar-first": () => setCursorId(visible[0]?.id),
      "sidebar-last": () => setCursorId(visible.at(-1)?.id),
      "focus-pane": () => {
        if (cursorId) focus(cursorId);
        // The Composer's input, whatever element it is made of. It was a `textarea` until it became
        // a CodeMirror editor, which renders a contenteditable div — a selector naming the tag would
        // have stopped working with nothing to say so.
        focusInPane("[data-composer-input]");
      },
      // Omitted rather than no-op'd when there is no pane to search: an unhandled binding is not
      // preventDefault'd, so ⌘F goes back to being find-in-page instead of being swallowed by a
      // field that has nowhere to appear. The field takes the focus itself on mount, so this only
      // has to put it back when ⌘F is pressed against one that is already open.
      ...(focusedId === undefined
        ? {}
        : {
            search: () => {
              setSearchOpen(true);
              focusInPane("[data-transcript-search]");
            },
          }),
      // Silently ignored where the host has no pty, for the same reason the buttons are absent
      // there: a shortcut that reports a capability you do not have teaches nothing.
      "toggle-bottom-dock": () => {
        if (focusedId !== undefined) docks.dispatch({ type: "toggle", side: "bottom" });
      },
      "toggle-right-dock": () => {
        if (focusedId !== undefined) docks.dispatch({ type: "toggle", side: "right" });
      },
      "toggle-rail": () => setRailOpen((open) => !open),
      "find-session": () => setFindOpen(true),
      // `?` now lands somewhere, which is what it was resolving to nothing for.
      "keyboard-settings": () => openSettings("keyboard"),
      "blur-or-abort": () => {
        if (focusedId !== undefined && route.artifact) {
          openArtifact(focusedId);
          return;
        }
        // Escape with nothing typing means abort — and aborting discards the Steering Queue, so it
        // says what it dropped rather than leaving the reader to notice.
        // Awaiting counts: a turn stuck on a prompt is exactly when Escape has to still abort.
        if (focusedId === undefined || chrome === undefined || !occupied(chrome.status)) return;
        const dropped = chrome.queueDepth;
        void run({ type: "abort", sessionId: focusedId }).then(() => {
          toast.info(
            dropped > 0 ? `aborted · ${dropped} queued message${dropped === 1 ? "" : "s"} discarded` : "aborted",
          );
        });
      },
    }),
    [
      chrome,
      config.shell,
      cursorId,
      docks,
      focus,
      focusInPane,
      focusedId,
      openNew,
      openSettings,
      moveCursor,
      openArtifact,
      route.artifact,
      run,
      visible,
    ],
  );

  return (
    <KeyboardLayer handlers={handlers} settingsOpen={route.settings !== undefined}>
      {/* min-h-0 beats upstream's min-h-svh through twMerge: this app is exactly the viewport tall
          and its scrollers are internal, so a minimum height would push them off the bottom.
          `style` is spread after upstream's own custom properties, so this is the supported way to
          override the width it otherwise hardcodes to 16rem. */}
      <SidebarProvider
        className="h-full min-h-0"
        open={railOpen}
        onOpenChange={setRailOpen}
        style={{ "--sidebar-width": railWidthValue(rail.width) } as CSSProperties}
      >
        <Sidebar
          collapsible="offcanvas"
          role="complementary"
          aria-label="Agent Sessions"
          className="border-r border-sidebar-border"
        >
          {/* Offcanvas rather than icon: these rows are two lines tall and their Settle action hides
              itself in icon mode, so a 3rem rail of bare status dots would be a worse thing to
              collapse to than the extra width the pane gains from hiding it outright. */}
          <RailResizeHandle width={rail.width} onResize={rail.set} onNudge={rail.nudge} />

          <AgentSessionNav
            sessions={railSessions}
            focusedId={focusedId}
            focusedStatus={chrome?.status}
            cursorId={cursorId}
            openSections={railSections.open}
            onSectionOpenChange={railSections.setOpen}
            pinned={pinned}
            onPinnedChange={setPinned}
            closedParents={closedParents.closed}
            onParentOpenChange={closedParents.setOpen}
            unfoldedParents={openSettled.open}
            onSettledOpenChange={openSettled.setOpen}
            onMoveUnder={moveUnder}
            onRemoveFromParent={(sessionId) => void run({ type: "set_parent", sessionId, parentId: null })}
            onNewChild={(sessionId) => {
              const parent = sessions.find(({ id }) => id === sessionId);
              if (parent) openProject(sessionProject(parent, config.projectList ?? [])?.path ?? parent.scope, sessionId);
            }}
            onFocus={focus}
            onSettle={settle}
            onNew={openNew}
            onFind={() => setFindOpen(true)}
            onOpenSettings={openSettings}
            onSchedules={() => openSchedules()}
            onSpend={openSpend}
            onPullRequests={() => openPullRequests()}
          />
        </Sidebar>
        <FindSessionDialog open={findOpen} onOpenChange={setFindOpen} sessions={sessions} onPick={focus} />

        {/* A single-row grid rather than upstream's flex column: the pane inside is itself a grid
            sized to its row, and a flex parent would need `flex-1` threading down into it. One row
            of `minmax(0,1fr)` is what the frame's outer grid used to give it, unchanged. */}
        <SidebarInset className="mobile-safe-frame isolate grid min-h-0 min-w-0 grid-rows-[minmax(0,1fr)] overflow-hidden">
          {/*
           * The only way back to the rail on a narrow window. Upstream hides the whole rail below
           * `lg` and offers it as a Sheet instead, which takes the resize handle with it — so
           * without this, collapsing on a small screen would be one-way. Hidden from `lg` up, where
           * the handle itself is the affordance.
           */}
          <SidebarTrigger className="mobile-rail-trigger absolute z-30 lg:hidden" />
          <Suspense fallback={<ViewLoading />}>
          {route.spend ? <SpendPage /> : route.pullRequests ? <PullRequestsPage project={route.project} pullRequest={route.pullRequest} drafts={drafts} onNavigate={openPullRequests} onSession={focus} /> : route.schedules ? <WorkflowSchedulesPage scheduleId={route.scheduleId} occurrenceId={route.occurrenceId} onNavigate={openSchedules} onSession={focus} onOpenWorkflows={() => openSettings("workflows")} /> : focusedId === undefined ? (
            /*
             * The New Agent Session view *is* the empty state — nothing focused and "you are
             * starting one" were always the same moment. Held back until the auto-open rule above has
             * had its say, so a reader with work waiting is not shown a form on the way to it.
             */
            landed ? (
              <NewAgentSessionPage key={newPageKey} drafts={drafts} onCreated={onCreated} initialBackend={route.backend} />
            ) : (
              <div className="min-h-0" />
            )
          ) : (
            <AgentSessionPane
              sessionId={focusedId}
              searchOpen={searchOpen}
              onCloseSearch={() => setSearchOpen(false)}
              docks={docks}
              drafts={drafts}
              shells={config.shell === true}
              onOpenProject={openProject}
              onOpenSession={onCreated}
              onOpenArtifact={openFocusedArtifact}
            />
          )}
          </Suspense>
          {focusedId !== undefined && route.artifact ? (
            <ArtifactFullView
              sessionId={focusedId}
              artifactId={route.artifact.artifactId}
              revision={route.artifact.revision}
              onRevision={(revision) => openArtifact(focusedId, route.artifact!.artifactId, revision)}
              onClose={() => openArtifact(focusedId)}
            />
          ) : null}
        </SidebarInset>
      </SidebarProvider>
      <SetupContext value={setup}>
        <SettingsDialog section={route.settings} onSelect={openSettings} onClose={leaveSettings} />
        {route.settings === undefined ? <SetupCard section={undefined} className="fixed right-4 bottom-4" /> : null}
      </SetupContext>
      <AlertDialog open={confirmSettle} onOpenChange={setConfirmSettle}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Settle “{settling.label}”?</AlertDialogTitle>
            <AlertDialogDescription>
              This also settles {settling.children} {settling.children === 1 ? "Child Agent Session" : "Child Agent Sessions"}. Working ones stop.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmSettle(false);
                settleNow(settling.sessionId);
              }}
            >
              Settle all
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </KeyboardLayer>
  );
}
