import { MessageSquare, Plus, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { flushSync } from "react-dom";

import { projectName } from "@client/project-name.ts";
import { sessionLabel } from "@client/session-label.ts";
import { toolPrecis } from "@client/tool-summary.ts";
import { toolHead } from "@/presentation/tool-display.ts";
import { useAgentSession, useChrome, useTranscriptKeys } from "@/agent-session-view.tsx";
import { useAgentSessions, useCommand } from "@/agent-sessions.tsx";
import { useSessionActions } from "@/composer-actions.ts";
import { useHost } from "@/host.tsx";
import { runningWork, type RunningWork } from "@/presentation/running-work.ts";
import type { Docks } from "@/docks.ts";
import { useIsMobile } from "@/lib/use-mobile.ts";
import {
  historyWithMobileView,
  MOBILE_TRANSCRIPT,
  mobileViewFromHistory,
  sameMobileView,
  validMobileView,
  type MobileDetail,
  type MobileView,
} from "@/presentation/mobile-navigation.ts";
import { tabLabel, type DockSide } from "@/presentation/docks.ts";
import { sessionProject } from "@/presentation/session-project.ts";
import { sessionPath } from "@/presentation/session-tree.ts";
import type { DraftStash } from "@/drafts.ts";
import type { AgentSessionView, Chrome } from "@/store/contract.ts";
import { AgentSessionPaneHeader } from "@/components/agent-session-pane-header.tsx";
import { appendToComposer, Composer, type ComposerHandle } from "@/components/composer.tsx";
import { Dock, DOCK_KIND_ICON } from "@/components/dock.tsx";
import { TranscriptSearchField } from "@/components/transcript-search-field.tsx";
import { SubagentOpenProvider } from "@/components/subagent-open.tsx";
import { ArtifactOpenProvider, type OpenArtifact } from "@/components/artifact-open.tsx";
import { PullRequestOpenProvider } from "@/components/pull-request-open.tsx";
import { samePullRequest } from "@/presentation/github-link.ts";
import { MessageActionsProvider, type MessageActions } from "@/components/message-actions.tsx";
import type { Draft, PendingAttachment } from "@/presentation/drafts.ts";
import type { RewindRestore } from "../../../src/protocol/events.ts";
import type { DiffExcerpt } from "../../../src/protocol/git.ts";
import { TranscriptView } from "@/components/transcript-view.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useSidebar } from "@/components/ui/sidebar.tsx";
import { toast } from "@/components/ui/toaster.tsx";
import { cn } from "@/lib/utils.ts";

/**
 * The focused Agent Session, on screen.
 *
 * **The prop is `{ sessionId }`.** The pane acquires its own view and reads its own snapshots;
 * passing a `ViewState` down from a parent would put the whole subtree behind one re-render per
 * streamed frame and defeat the three-way split entirely.
 *
 * The grid is `auto auto 1fr` with `min-height: 0` on both the pane and the transcript — the classic
 * grid overflow trap, and the reason the transcript can scroll at all. The Composer is not a row: it
 * floats against the section and pads the transcript clear of itself by reporting its own height as
 * `--composer-inset`.
 *
 * The Docks divide what is left, under a header that spans the lot. They belong to this Agent
 * Session rather than to the app, which is what lets their toggles live in this header rather than in
 * an app-level bar the app does not have — and what puts them inside the pane and not beside it.
 */
export type AgentSessionPaneProps = {
  sessionId: string;
  /** Absent where the host cannot open a Shell: no content kind exists, so no Dock is offered. */
  docks: Docks;
  /** Whether this host can open a Shell at all; the Docks exist either way. */
  shells: boolean;
  /**
   * Whether the transcript search field is on screen. Owned by the app shell because ⌘F is resolved
   * there with every other key, and the pane remounts per Agent Session.
   */
  searchOpen: boolean;
  onCloseSearch: () => void;
  /**
   * Where the Composer's unsent message lives between mounts. Owned by the app shell for the reason
   * the Docks are: this pane remounts whenever the focus moves, and a Draft must not.
   */
  drafts: DraftStash;
  /** Open the New Agent Session view with this Project chosen. */
  onOpenProject: (path: string) => void;
  /** Focus another Agent Session, e.g. a new Fork. */
  onOpenSession: (sessionId: string) => void;
  /** Show one of this Agent Session's Artifacts full screen. */
  onOpenArtifact: (artifactId: string, revision?: number) => void;
};

export function AgentSessionPane({
  sessionId,
  docks,
  shells,
  searchOpen,
  onCloseSearch,
  drafts,
  onOpenProject,
  onOpenSession,
  onOpenArtifact,
}: AgentSessionPaneProps) {
  const view = useAgentSession(sessionId);

  // One frame at most: the acquire happens in a layout effect, so this does not reach the screen.
  if (!view) return <div className="min-h-0" />;
  return (
    <AttachedPane
      key={sessionId}
      onOpenSession={onOpenSession}
      onOpenArtifact={onOpenArtifact}
      view={view}
      sessionId={sessionId}
      searchOpen={searchOpen}
      onCloseSearch={onCloseSearch}
      docks={docks}
      shells={shells}
      drafts={drafts}
      onOpenProject={onOpenProject}
    />
  );
}

/**
 * The précis of the call awaiting authorisation, or undefined when nothing is.
 *
 * `toolPrecis` is the same function both front-ends print a tool row with, so what a human is asked
 * to allow reads the same as the row above it — which is the point of not inventing a second
 * description. Undefined where there was nothing worth saying, so the panel shows the name alone
 * rather than a padded blank.
 */
function authorisingSummary(view: AgentSessionView, chrome: Chrome): string | undefined {
  const callId = chrome.authorising?.callId;
  if (callId === undefined) return undefined;
  const call = view.getEntry(`tool:${callId}`);
  return call?.kind === "tool" ? toolHead(call) ?? toolPrecis(call) : undefined;
}

function AttachedPane({
  view,
  sessionId,
  docks,
  shells,
  searchOpen,
  onCloseSearch,
  drafts,
  onOpenProject,
  onOpenSession,
  onOpenArtifact,
}: { view: AgentSessionView } & AgentSessionPaneProps) {
  const chrome = useChrome(view);
  const running = useRunningWork(view);
  const { sessions } = useAgentSessions();
  const run = useCommand();
  // The verbs this composer's controls stand for. Built here rather than inside the Composer, which
  // no longer knows there is a session behind it — see web/src/composer-actions.ts.
  const actions = useSessionActions(sessionId);
  const [prefill, setPrefill] = useState<{ nonce: number; draft: Draft }>();
  const summary = sessions.find((candidate) => candidate.id === sessionId);
  const pullRequestUrl = summary?.readOnly ? undefined : summary?.git?.pr?.url;
  const { dispatch } = docks;
  const openPullRequest = useCallback((href: string) => {
    if (pullRequestUrl === undefined || !samePullRequest(href, pullRequestUrl)) return false;
    dispatch({ type: "open-git", pullRequest: true });
    return true;
  }, [dispatch, pullRequestUrl]);
  const [diffTarget, setDiffTarget] = useState<DiffExcerpt>();
  const clearDiffTarget = useCallback(() => setDiffTarget(undefined), []);
  const openDiff = useMemo(() => summary?.readOnly ? undefined : (excerpt: DiffExcerpt) => {
    setDiffTarget({ ...excerpt });
    dispatch({ type: "open-git" });
  }, [dispatch, summary?.readOnly]);
  const messageActions = useMemo((): MessageActions => {
    const capabilities = chrome.capabilities;
    const branch = chrome.branch && !chrome.branch.detached ? chrome.branch.name : undefined;
    if (!capabilities || chrome.status === "ended") return { openSession: onOpenSession, openDiff, branch };
    const busy = chrome.status === "running" || chrome.status === "awaiting" || chrome.queueDepth > 0 ||
      chrome.activeSubagents > 0 || chrome.activeBackgroundCalls > 0;
    return {
      openSession: onOpenSession,
      openDiff,
      branch,
      ...(capabilities.rewind ? { rewind: {
        files: capabilities.rewindFiles === true,
        blocked: busy ? "Wait for the turn, queued messages and background work to finish, or abort them, to rewind" : undefined,
        run: (userMessageId: string, restore: RewindRestore) => void (async () => {
          const message = await run<{ text: string; attachments: string[] }>({ type: "rewind", sessionId, userMessageId, restore });
          if (!message || restore === "files") return;
          const draft = { text: message.text, attachments: await rewoundAttachments(sessionId, message.attachments) };
          setPrefill((previous) => ({ nonce: (previous?.nonce ?? 0) + 1, draft }));
        })(),
      } } : {}),
      ...(capabilities.fork ? { fork: {
        worktree: chrome.branch !== undefined && !chrome.branch.detached,
        run: (userMessageId: string, worktree: boolean) => void (async () => {
          const created = await run<string>({ type: "fork", sessionId, userMessageId,
            ...(worktree && chrome.branch ? { worktree: { from: chrome.branch.name } } : {}) });
          if (created) onOpenSession(created);
        })(),
      } } : {}),
    };
  }, [chrome.activeBackgroundCalls, chrome.activeSubagents, chrome.branch, chrome.capabilities, chrome.queueDepth, chrome.status, onOpenSession, openDiff, run, sessionId]);
  const [query, setQuery] = useState("");
  const mobile = useIsMobile();
  const { openMobile } = useSidebar();
  const [mobileView, setMobileView] = useState<MobileView>(() =>
    validMobileView(mobileViewFromHistory(window.history.state, sessionId), docks.layout),
  );
  const mobileViewRef = useRef(mobileView);
  mobileViewRef.current = mobileView;
  const rememberedDetails = useRef<Record<string, MobileDetail | undefined>>({});
  const handledReveal = useRef(0);

  const writeMobileView = useCallback((next: MobileView, replace = false) => {
    if (sameMobileView(mobileViewRef.current, next) && !replace) return;
    mobileViewRef.current = next;
    setMobileView(next);
    if (!mobile) return;
    const state = historyWithMobileView(window.history.state, sessionId, next);
    window.history[replace ? "replaceState" : "pushState"](state, "", window.location.href);
  }, [mobile, sessionId]);

  useEffect(() => {
    const onPopState = (event: PopStateEvent): void => {
      setMobileView(validMobileView(mobileViewFromHistory(event.state, sessionId), docks.layout));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [docks.layout, sessionId]);

  const shownMobileView = validMobileView(mobileView, docks.layout);
  useEffect(() => {
    if (!sameMobileView(shownMobileView, mobileView)) setMobileView(shownMobileView);
  }, [mobileView, shownMobileView]);

  useEffect(() => {
    if (shownMobileView.kind !== "dock") return;
    const key = `${shownMobileView.side}:${shownMobileView.tabId}`;
    rememberedDetails.current[key] = shownMobileView.detail;
    const dock = docks.layout[shownMobileView.side];
    if (dock.activeId !== shownMobileView.tabId) {
      docks.dispatch({ type: "activate", side: shownMobileView.side, tabId: shownMobileView.tabId });
    }
    const tab = dock.tabs.find((candidate) => candidate.id === shownMobileView.tabId);
    if (tab?.content?.kind !== "subagents") return;
    const selected = shownMobileView.detail?.kind === "subagent" ? shownMobileView.detail.id : undefined;
    // A base history entry means "show the list", not "erase the persisted selection". In
    // particular, it is the entry restored on remount and when crossing the mobile breakpoint.
    if (selected !== undefined && tab.content.subagentId !== selected) {
      docks.dispatch({
        type: "select-subagent",
        side: shownMobileView.side,
        tabId: shownMobileView.tabId,
        subagentId: selected,
      });
    }
  }, [docks, shownMobileView]);

  // Existing transcript actions open Dock content. On mobile they must also reveal it; a direct
  // Subagent link gets a list entry beneath its detail so browser Back visits both levels.
  useEffect(() => {
    const reveal = docks.reveal;
    if (!reveal || reveal.sessionId !== sessionId || reveal.nonce === handledReveal.current) return;
    handledReveal.current = reveal.nonce;
    docks.acknowledgeReveal(reveal.nonce);
    if (!mobile) return;
    for (const side of ["right", "bottom"] as const) {
      const tab = docks.layout[side].tabs.find((candidate) => candidate.content?.kind === reveal.kind);
      if (!tab) continue;
      const base: MobileView = { kind: "dock", side, tabId: tab.id };
      if (tab.content?.kind === "subagents" && tab.content.subagentId) {
        writeMobileView(base);
        writeMobileView({ ...base, detail: { kind: "subagent", id: tab.content.subagentId } });
      } else {
        writeMobileView(base);
      }
      break;
    }
  }, [docks.layout, docks.reveal, mobile, sessionId, writeMobileView]);

  const composer = useRef<ComposerHandle | null>(null);
  const addToDraft = useCallback((block: string) => {
    const result = appendToComposer(composer.current, drafts, sessionId, block);
    if (result === "added" && mobile && mobileViewRef.current.kind !== "transcript") toast.info("Added to Draft", "Open the transcript to see the Draft.");
    return result;
  }, [drafts, mobile, sessionId]);

  const selectMobileTab = useCallback((side: DockSide, tabId: string) => {
    docks.dispatch({ type: "activate", side, tabId });
    const key = `${side}:${tabId}`;
    const tab = docks.layout[side].tabs.find((candidate) => candidate.id === tabId);
    const persisted = tab?.content?.kind === "subagents" && tab.content.subagentId
      ? { kind: "subagent" as const, id: tab.content.subagentId }
      : undefined;
    const detail = rememberedDetails.current[key] ?? persisted;
    const base: MobileView = { kind: "dock", side, tabId };
    // Never put a detail immediately after another tab: Back from it must return to this tab's list.
    if (detail) {
      writeMobileView(base);
      writeMobileView({ ...base, detail });
    } else {
      writeMobileView(base);
    }
  }, [docks, writeMobileView]);

  const navigateDetail = useCallback((detail: MobileDetail) => {
    if (shownMobileView.kind !== "dock") return;
    rememberedDetails.current[`${shownMobileView.side}:${shownMobileView.tabId}`] = detail;
    writeMobileView({ ...shownMobileView, detail });
  }, [shownMobileView, writeMobileView]);

  const backFromDetail = useCallback(() => {
    if (shownMobileView.kind !== "dock") return;
    rememberedDetails.current[`${shownMobileView.side}:${shownMobileView.tabId}`] = undefined;
    if (shownMobileView.detail) window.history.back();
    else writeMobileView({ kind: "dock", side: shownMobileView.side, tabId: shownMobileView.tabId }, true);
  }, [shownMobileView, writeMobileView]);

  const title = summary ? sessionLabel(summary) : sessionId;
  const { config } = useHost();
  const project = summary ? sessionProject(summary, config.projectList ?? []) : undefined;
  const acknowledged = useRef(0);
  const observe = useCallback((throughSeq: number) => {
    const attention = summary?.attention;
    // Needs input can reuse an outcome's cursor or supersede an unseen one. Seeing a current
    // prompt is not proof that the underlying result was read; acknowledge Unread only.
    if (!attention || attention.group !== "unread" || attention.version <= acknowledged.current || throughSeq < attention.observedSeq) return;
    // Reserve before the request leaves. A poll may keep the old summary for one interval, but it
    // must not turn one observation into a command storm.
    acknowledged.current = attention.version;
    void run<true>({ type: "acknowledge", sessionId, throughVersion: attention.version }).then((accepted) => {
      // A failed command nudges a list poll. Release only this reservation so the unchanged boundary
      // can be attempted when that poll re-renders; never roll back over a newer in-flight version.
      if (accepted !== true && acknowledged.current === attention.version) {
        acknowledged.current = Math.max(0, attention.version - 1);
      }
    });
  }, [run, sessionId, summary?.attention]);

  const conversation = (
    <section
      // The one pane, found by attribute: it is how a global shortcut moves focus into the Composer
      // or the transcript search without a ref threaded down from the app shell.
      data-pane=""
      // `relative` and one row fewer than there are children: the Composer floats over the transcript
      // rather than sitting under it, positioned against this section. It stays *inside* `[data-pane]`
      // because that is how app-shell.tsx finds the textarea to focus. The search field's row is in
      // the template only while the field is — otherwise the transcript would inherit an `auto` row
      // and stop being the thing that scrolls.
      className={cn(
        "relative grid min-h-0 min-w-0 bg-background",
        searchOpen ? "grid-rows-[auto_minmax(0,1fr)]" : "grid-rows-[minmax(0,1fr)]",
      )}
      // Nothing here dims a Settled Agent Session. They are de-emphasised in the rail and at full
      // contrast once focused in the pane, because reading one is exactly what focusing it means
      // (ADR 0006).
      aria-label={`Agent Session ${title}`}
    >
      {searchOpen ? (
        <TranscriptSearchField
          query={query}
          onQueryChange={setQuery}
          onClose={() => {
            setQuery("");
            onCloseSearch();
          }}
        />
      ) : null}

      {/*
        * The transcript only mentions that a Subagent ran; the Docks are where its work lives, and
        * this pane is the thing that knows both. Same destination as the Composer's strip — an
        * existing Agents tab in either Dock, else a new one on the right — but carrying which
        * Subagent was asked for, so a click lands on that one rather than the list.
        */}
      <SubagentOpenProvider
        value={(subagentKey) => docks.dispatch({ type: "open-subagents", subagentId: subagentKey })}
      >
        <PullRequestOpenProvider value={openPullRequest}>
        <MessageActionsProvider value={messageActions}>
        <TranscriptView
          view={view}
          query={query}
          // Search results and a mobile Sheet can leave this mounted at the bottom while hiding the
          // qualifying output. Neither is an observation: wait until the unfiltered transcript is
          // the surface the reader can actually see.
          visible={query === "" && (!mobile || (shownMobileView.kind === "transcript" && !openMobile))}
          observedBoundary={summary?.attention?.observedSeq}
          onObserved={observe}
        />
        </MessageActionsProvider>
        </PullRequestOpenProvider>
      </SubagentOpenProvider>

      <Composer
        handle={composer}
        key={prefill?.nonce ?? 0}
        seed={prefill?.draft}
        id={sessionId}
        chrome={chrome}
        actions={actions}
        drafts={drafts}
        /*
         * A stopped Agent Session with no models is an imported one that nothing has served yet
         * (ADR 0047) — creation refuses to return one any other way. A Dormant one is Revived by its
         * first message, which is what learns the real Capabilities, so refusing that message would
         * leave it stuck. An Ended one already says why it is locked, and this would talk over it.
         */
        unavailable={!chrome.capabilities
          ? "Loading model capabilities before agent work can start…"
          : chrome.capabilities.models.length === 0 && chrome.status !== "dormant" && chrome.status !== "ended"
            ? "No confirmed model capabilities are available. Revive or restart the Backend Session to retry."
            : undefined}
        /*
         * What an open Permission Prompt is actually asking about, read here rather than in the
         * Composer.
         *
         * The Composer is handed `chrome` and nothing else, deliberately (store/contract.ts) — and
         * the prompt itself carries only the tool's name, because the call's arguments are already in
         * the transcript under the same id and the protocol will not carry them twice. This pane is
         * the one object that holds both, which is the argument it already makes for the Subagents.
         *
         * Read during render rather than in an effect: `authorising` changes identity when a prompt
         * opens, which publishes the chrome and re-renders this, and the tool row is in the
         * transcript before the prompt is raised.
         */
        authorisingSummary={authorisingSummary(view, chrome)}
        controls={summary?.readOnly ? { branches: false } : undefined}
        work={running}
        // An agent opens in whichever Dock already shows the Subagents, so a reader who keeps them
        // in the bottom Dock is not handed a second copy on the right. Opened rather than toggled,
        // or a click would close the thing it asked to see. A Background Call has no pane of its
        // own, so it goes to the tool row that launched it.
        onOpenWork={(work) =>
          work.kind === "agent" || work.subagent
            ? docks.dispatch({ type: "open-subagents", subagentId: work.kind === "agent" ? work.key : work.subagent! })
            : revealEntry(work.key)
        }
      />
    </section>
  );

  const bottom = docks.layout.bottom;
  const right = docks.layout.right;
  // Where an Artifact card sends a reader: the Artifacts pane in a Dock, or full screen.
  const openArtifact = useMemo<OpenArtifact>(() => ({
    inDock: (artifactId, revision) => dispatch({ type: "open-artifacts", artifactId, ...(revision === undefined ? {} : { revision }) }),
    full: onOpenArtifact,
  }), [dispatch, onOpenArtifact]);
  const bottomOpen = !bottom.minimised;
  const rightOpen = !right.minimised;
  const selectedDock = shownMobileView.kind === "dock" ? shownMobileView : undefined;

  return (
    <ArtifactOpenProvider value={openArtifact}>
    <div
      className={cn("grid min-h-0 min-w-0", mobile ? "grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_minmax(0,1fr)]" : "grid-rows-[auto_minmax(0,1fr)]")}
      // How far the header's blurred lower half reaches over the transcript and the right Dock.
      style={{ "--header-overlap": mobile ? "0px" : "1.375rem" } as CSSProperties}
    >
      <AgentSessionPaneHeader
        sessionId={sessionId}
        project={summary ? projectName(summary.scope, summary.worktree, summary.readOnly) : undefined}
        onOpenProject={project ? () => onOpenProject(project.path) : undefined}
        title={title}
        path={sessionPath(sessions, sessionId)}
        onOpenSession={onOpenSession}
        chrome={chrome}
        docks={mobile ? undefined : docks}
        {...(summary?.readOnly ? {} : { onOpenPullRequest: () => docks.dispatch({ type: "open-git", pullRequest: true }) })}
      />

      {mobile ? (
        <MobileViewSelector
          layout={docks.layout}
          selected={shownMobileView}
          shells={shells}
          git={!summary?.readOnly}
          onTranscript={() => writeMobileView(MOBILE_TRANSCRIPT)}
          onSelect={selectMobileTab}
          onNew={() => {
            const tabId = crypto.randomUUID();
            docks.dispatch({ type: "add-tab", side: "right", tabId });
            writeMobileView({ kind: "dock", side: "right", tabId });
          }}
          onClose={(side, tabId) => {
            if (shownMobileView.kind === "dock" && shownMobileView.side === side && shownMobileView.tabId === tabId) {
              writeMobileView(MOBILE_TRANSCRIPT, true);
            }
            delete rememberedDetails.current[`${side}:${tabId}`];
            docks.dispatch({ type: "close-tab", side, tabId });
          }}
        />
      ) : null}

      <div
        data-dock-frame=""
        className="grid min-h-0 min-w-0 overflow-hidden"
        style={{
          "--dock-bottom": `${bottom.size}px`,
          "--dock-right": `${right.size}px`,
          gridTemplateColumns: mobile || !rightOpen ? "minmax(0,1fr)" : "minmax(0,1fr) var(--dock-right)",
          gridTemplateRows: mobile
            ? "minmax(0,1fr)"
            : bottomOpen
              ? "minmax(0,1fr) var(--dock-bottom)"
              : "minmax(0,1fr) 0px",
        } as CSSProperties}
      >
        <div className={cn("col-start-1 row-start-1 grid min-h-0 min-w-0 grid-rows-[minmax(0,1fr)] overflow-hidden", mobile && shownMobileView.kind !== "transcript" && "hidden")}>
          {conversation}
        </div>

        <Dock
          side="bottom"
          layout={docks.layout}
          sessionId={sessionId}
          shells={shells}
          git={!summary?.readOnly}
          dispatch={docks.dispatch}
          mobile={mobile}
          onAddToDraft={addToDraft}
          diffTarget={diffTarget}
          onDiffShown={clearDiffTarget}
          visible={mobile ? selectedDock?.side === "bottom" : bottomOpen}
          mobileNavigation={mobile && selectedDock?.side === "bottom" ? {
            tabId: selectedDock.tabId,
            detail: selectedDock.detail,
            onDetail: navigateDetail,
            onBackDetail: backFromDetail,
          } : undefined}
        />
        <Dock
          side="right"
          layout={docks.layout}
          sessionId={sessionId}
          shells={shells}
          git={!summary?.readOnly}
          dispatch={docks.dispatch}
          mobile={mobile}
          onAddToDraft={addToDraft}
          diffTarget={diffTarget}
          onDiffShown={clearDiffTarget}
          visible={mobile ? selectedDock?.side === "right" : rightOpen}
          mobileNavigation={mobile && selectedDock?.side === "right" ? {
            tabId: selectedDock.tabId,
            detail: selectedDock.detail,
            onDetail: navigateDetail,
            onBackDetail: backFromDetail,
          } : undefined}
        />
      </div>
    </div>
    </ArtifactOpenProvider>
  );
}

function MobileViewSelector({
  layout,
  selected,
  shells,
  git,
  onTranscript,
  onSelect,
  onNew,
  onClose,
}: {
  layout: Docks["layout"];
  selected: MobileView;
  shells: boolean;
  git: boolean;
  onTranscript: () => void;
  onSelect: (side: DockSide, tabId: string) => void;
  onNew: () => void;
  onClose: (side: DockSide, tabId: string) => void;
}) {
  return (
    <div className="flex min-w-0 items-stretch border-b bg-card" aria-label="Agent Session views">
      <div role="tablist" aria-label="Agent Session content" className="flex min-w-0 flex-1 items-stretch overflow-x-auto">
        <button
          type="button"
          role="tab"
          aria-selected={selected.kind === "transcript"}
          onClick={onTranscript}
          className={cn(
            "relative flex min-h-10 min-w-20 flex-1 items-center justify-center gap-1.5 px-2.5 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            selected.kind === "transcript" ? "bg-muted text-foreground" : "text-muted-foreground",
          )}
        >
          <MessageSquare className="size-4" aria-hidden />
          Transcript
        </button>
        {(["bottom", "right"] as const).flatMap((side) =>
          layout[side].tabs.map((tab) => {
            const active = selected.kind === "dock" && selected.side === side && selected.tabId === tab.id;
            const label = tabLabel(layout[side], tab.id);
            const Icon = tab.content ? DOCK_KIND_ICON[tab.content.kind] : undefined;
            return (
              <div
                key={`${side}:${tab.id}`}
                className={cn(
                  "relative flex min-h-10 min-w-20 flex-1 items-stretch gap-0.5 px-2.5 text-xs",
                  active ? "bg-muted text-foreground" : "text-muted-foreground",
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className="flex min-w-0 flex-1 items-center gap-1.5 py-2 text-left font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  onClick={() => onSelect(side, tab.id)}
                  title={`${label} · ${side} Dock`}
                >
                  {Icon ? <Icon className="size-4 shrink-0" aria-hidden /> : null}
                  <span className="truncate">{label}</span>
                </button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="self-center rounded-none"
                  onClick={() => onClose(side, tab.id)}
                  title={tab.content?.kind === "shell" ? "Close this tab — ends its Shell" : "Close this tab"}
                  aria-label={`Close ${label}${tab.content?.kind === "shell" ? " — ends its Shell" : ""}`}
                >
                  <X aria-hidden />
                </Button>
              </div>
            );
          }),
        )}
      </div>
      <Button
        variant="ghost"
        size="icon-lg"
        className="h-auto min-h-10 shrink-0 rounded-none"
        onClick={onNew}
        aria-label="New tab in the right Dock"
        title={shells ? "New tab" : git ? "New Git, Workflows, or Agents tab" : "New Workflows or Agents tab"}
      >
        <Plus aria-hidden />
      </Button>
    </div>
  );
}

/**
 * The work running beside the turn, for the Composer's cards. Re-read on every transcript change,
 * but compared as a string, so the Composer re-renders only when the list itself changes.
 */
function useRunningWork(view: AgentSessionView): RunningWork[] {
  const keys = useTranscriptKeys(view);
  const subscribe = useCallback((listener: () => void) => view.subscribeTranscript(listener), [view]);
  const snapshot = useCallback(() => JSON.stringify(runningWork(keys, (key) => view.getEntry(key))), [view, keys]);
  const json = useSyncExternalStore(subscribe, snapshot);
  return useMemo(() => JSON.parse(json) as RunningWork[], [json]);
}

/**
 * Scroll the transcript to an Entry's row and flash it. The closed sections that hold the row are
 * opened from the outside in, because opening one is what mounts the next; a row outside the loaded
 * tail cannot be reached, and nothing happens.
 */
export function revealEntry(key: string): void {
  const id = CSS.escape(key);
  const closed = () => document.querySelector<HTMLDetailsElement>(`[data-pane] details[data-entry-keys~="${id}"]:not([open])`);
  let opened = false;
  for (let section = closed(); section; section = closed()) {
    opened = true;
    section.open = true;
    // The browser's own toggle event arrives in a later task, and the row is needed now.
    flushSync(() => section?.dispatchEvent(new Event("toggle")));
  }
  const row = document.querySelector<HTMLElement>(`[data-pane] [data-entry-key="${id}"]`);
  if (!row) return;
  // At the bottom, the transcript follows any growth, which would cancel a smooth scroll before it starts.
  row.scrollIntoView({ block: "center", behavior: opened ? "auto" : "smooth" });
  row.classList.remove("entry-flash");
  void row.offsetWidth;
  row.classList.add("entry-flash");
}

/** A rewound message's Attachments, fetched back from the Session Host so the Composer can send them again. */
async function rewoundAttachments(sessionId: string, ids: string[]): Promise<PendingAttachment[]> {
  const loaded = await Promise.all(ids.map(async (id) => {
    const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(id)}`);
    if (!response.ok) return undefined;
    const blob = await response.blob();
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    return { key: id, mediaType: blob.type as PendingAttachment["mediaType"], data, url: URL.createObjectURL(blob) };
  }));
  return loaded.filter((attachment) => attachment !== undefined);
}
