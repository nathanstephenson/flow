import { ChevronLeft, Crosshair, Expand, FileText, MessageSquare, Printer, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { ArtifactAnchor, ArtifactSummary, ArtifactThread } from "../../../src/protocol/artifacts.ts";
import {
  deleteComment,
  fetchArtifactDocument,
  replyToThread,
  setResolved,
  startThread,
  useArtifactList,
  useArtifactThreads,
  type ArtifactDocument,
} from "@/artifacts.ts";
import {
  anchorLabel,
  anchorsToShow,
  bridgeMessage,
  pinGroups,
  printAppendix,
  visibleThreads,
  type AnchorRect,
  type PinGroup,
  type PrintComments,
  type ThreadFilter,
} from "@/presentation/artifacts.ts";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.tsx";
import { Textarea } from "@/components/ui/textarea.tsx";
import { toast } from "@/components/ui/toaster.tsx";
import { cn } from "@/lib/utils.ts";

/**
 * One Artifact, read and commented on (ADR 0051).
 *
 * The document is shown in `<iframe sandbox="allow-scripts allow-modals" srcdoc>`: no
 * `allow-same-origin`, so the frame has an opaque origin, no cookie and no reach into this page; no
 * `allow-popups` or `allow-top-navigation`. It speaks to this component only through the bridge's
 * `postMessage`, and a message counts only when it came from the frame's own window with this
 * render's nonce.
 *
 * Shared by the Artifacts Dock pane and the full screen route. An anchored thread shows as a pin on
 * its target; the toolbar's Comments popover holds the threads that have no place in the frame.
 */
export function ArtifactViewer({
  sessionId,
  artifactId,
  revision,
  onRevision,
  onBack,
  onFull,
  onClose,
}: {
  sessionId: string;
  artifactId: string;
  /** Undefined for the latest revision. */
  revision: number | undefined;
  onRevision: (revision: number | undefined) => void;
  onBack?: () => void;
  onFull?: () => void;
  onClose?: () => void;
}) {
  const { artifacts, refresh } = useArtifactList(sessionId);
  const summary = artifacts?.find((item) => item.artifactId === artifactId);
  const latest = summary?.revisions.at(-1);
  const shownRevision = revision ?? latest;
  const { threads, replace } = useArtifactThreads(sessionId, artifactId);

  // A revision named by a link that the list does not know yet: the transcript is ahead of it.
  const asked = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (revision === undefined || !summary || summary.revisions.includes(revision) || asked.current === revision) return;
    asked.current = revision;
    refresh();
  }, [revision, summary, refresh]);

  const [document, setDocument] = useState<ArtifactDocument>();
  const [failure, setFailure] = useState<string>();
  useEffect(() => {
    if (shownRevision === undefined) return;
    let cancelled = false;
    setDocument(undefined);
    setFailure(undefined);
    fetchArtifactDocument(sessionId, artifactId, shownRevision).then(
      (loaded) => { if (!cancelled) setDocument(loaded); },
      (error: unknown) => { if (!cancelled) setFailure(error instanceof Error ? error.message : String(error)); },
    );
    return () => { cancelled = true; };
  }, [sessionId, artifactId, shownRevision]);

  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [outdated, setOutdated] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState<ArtifactAnchor>();
  const [elementMode, setElementMode] = useState(false);
  const [filter, setFilter] = useState<ThreadFilter>("open");
  const [rects, setRects] = useState<AnchorRect[]>([]);
  const [openPin, setOpenPin] = useState<string>();
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [hoverPin, setHoverPin] = useState<string>();
  const pendingAnchor = useRef<HTMLDivElement>(null);

  const post = useCallback((message: Record<string, unknown>) => {
    if (!document) return;
    frame.current?.contentWindow?.postMessage({ flow: "artifact", nonce: document.nonce, ...message }, "*");
  }, [document]);

  // A frame that loads more than once navigated itself away from what Flow gave it (ADR 0051's
  // accepted risk). It is put back, a few times at most, and then left blank with a note.
  const loads = useRef(0);
  const [reset, setReset] = useState(0);
  const [navigatedAway, setNavigatedAway] = useState(false);
  useEffect(() => {
    loads.current = 0;
    setReady(false);
    setOutdated(new Set());
    setPending(undefined);
    setRects([]);
  }, [document, reset]);
  const onLoad = useCallback(() => {
    loads.current += 1;
    if (loads.current <= 1) return;
    if (reset >= 3) { setNavigatedAway(true); return; }
    setReset((value) => value + 1);
  }, [reset]);

  useEffect(() => {
    if (!document) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source === null || event.source !== frame.current?.contentWindow) return;
      const message = bridgeMessage(event.data, document.nonce);
      if (!message) return;
      if (message.type === "ready") setReady(true);
      else if (message.type === "press") {
        setOpenPin(undefined);
        setPending(undefined);
        setCommentsOpen(false);
      }
      else if (message.type === "located") setOutdated(new Set(message.missing));
      else if (message.type === "select" || message.type === "element") setPending(message.anchor);
      else if (message.type === "rects") setRects(message.rects);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [document]);

  const anchors = useMemo(() => anchorsToShow(threads ?? []), [threads]);
  useEffect(() => {
    if (ready) post({ type: "anchors", anchors });
  }, [ready, anchors, post]);
  useEffect(() => {
    if (ready) post({ type: "mode", element: elementMode });
  }, [ready, elementMode, post]);
  useEffect(() => {
    if (ready && pending === undefined) post({ type: "unpick" });
  }, [ready, pending, post]);

  const pins = pinGroups(threads ?? [], rects, filter);
  const outlined = pins.find((pin) => pin.key === (hoverPin ?? openPin))?.threads.map((thread) => thread.id).join(" ") ?? "";
  useEffect(() => {
    if (ready) post({ type: "hover", ids: outlined === "" ? [] : outlined.split(" ") });
  }, [ready, outlined, post]);
  const pendingRect = rects.find((rect) => rect.id === "");

  const print = (which: PrintComments) => {
    if (!ready) return;
    post({ type: "print", appendix: printAppendix(threads ?? [], which, outdated) });
  };

  const run = async <T,>(work: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await work();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
      return undefined;
    }
  };

  const merge = (thread: ArtifactThread) => {
    replace((threads ?? []).some((each) => each.id === thread.id)
      ? (threads ?? []).map((each) => (each.id === thread.id ? thread : each))
      : [...(threads ?? []), thread]);
  };

  const comment = async (body: string, anchor: ArtifactAnchor | undefined) => {
    if (shownRevision === undefined) return false;
    const thread = await run(() => startThread(sessionId, artifactId, { body, revision: shownRevision, ...(anchor ? { anchor } : {}) }));
    if (!thread) return false;
    merge(thread);
    setPending(undefined);
    return true;
  };

  const threadView = (thread: ArtifactThread) => (
    <ThreadView
      key={thread.id}
      thread={thread}
      outdated={outdated.has(thread.id)}
      onOpenRevision={thread.revision === shownRevision ? undefined : () => {
        setCommentsOpen(false);
        onRevision(thread.revision === latest ? undefined : thread.revision);
      }}
      onReply={async (body) => {
        if (shownRevision === undefined) return false;
        const updated = await run(() => replyToThread(sessionId, artifactId, thread.id, { body, revision: shownRevision }));
        if (updated) merge(updated);
        return updated !== undefined;
      }}
      onResolve={async (resolved) => {
        const updated = await run(() => setResolved(sessionId, artifactId, thread.id, resolved));
        if (updated) merge(updated);
      }}
      onDelete={async (commentId) => {
        const done = await run(async () => { await deleteComment(sessionId, artifactId, thread.id, commentId); return true; });
        if (!done) return;
        const comments = thread.comments.filter((comment) => comment.id !== commentId);
        replace(comments.length === 0
          ? (threads ?? []).filter((each) => each.id !== thread.id)
          : (threads ?? []).map((each) => (each.id === thread.id ? { ...thread, comments } : each)));
      }}
    />
  );

  const pinned = new Set(pins.flatMap((pin) => pin.threads.map((thread) => thread.id)));
  const unpinned = visibleThreads(threads ?? [], filter).filter((thread) => !pinned.has(thread.id));
  const open = (threads ?? []).filter((thread) => !thread.resolved).length;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-h-10 flex-wrap items-center gap-1 border-b px-2 py-1">
        {onBack ? (
          <Button variant="ghost" size="icon-sm" onClick={onBack} aria-label="All Artifacts" title="All Artifacts">
            <ChevronLeft aria-hidden />
          </Button>
        ) : null}
        <FileText aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium" title={summary?.title}>{summary?.title ?? "Artifact"}</span>
        {summary && summary.revisions.length > 1 ? (
          <Select
            value={String(shownRevision ?? "")}
            onValueChange={(next) => {
              if (typeof next !== "string") return;
              const chosen = Number(next);
              onRevision(chosen === latest ? undefined : chosen);
            }}
          >
            <SelectTrigger size="sm" className="w-auto" aria-label="Revision">
              <SelectValue>{shownRevision === undefined ? "" : `Revision ${shownRevision}${shownRevision === latest ? " (latest)" : ""}`}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {[...summary.revisions].reverse().map((each) => (
                <SelectItem key={each} value={String(each)}>Revision {each}{each === latest ? " (latest)" : ""}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : shownRevision !== undefined ? (
          <span className="shrink-0 text-xs text-muted-foreground">Revision {shownRevision}</span>
        ) : null}
        <Popover open={commentsOpen} onOpenChange={setCommentsOpen}>
          <PopoverTrigger
            render={(
              <Button variant="ghost" size="sm" aria-label={`Comments, ${open} open`} title="Comments">
                <MessageSquare aria-hidden />
                {open}
              </Button>
            )}
          />
          <PopoverContent align="end" className="w-96">
            <div className="mb-2 flex items-center gap-2">
              <span className="font-medium">Comments</span>
              <span className="text-xs text-muted-foreground">{open} open</span>
              <Button
                variant="ghost"
                size="xs"
                className="ml-auto"
                onClick={() => setFilter((value) => (value === "open" ? "all" : "open"))}
              >
                {filter === "open" ? "Show resolved" : "Hide resolved"}
              </Button>
            </div>
            <NewComment anchor={undefined} disabled={shownRevision === undefined} onSubmit={(body) => comment(body, undefined)} />
            {threads?.length === 0 ? (
              <p className="mt-3 text-muted-foreground">Select text in the Artifact, or Alt-click an element, to comment on it.</p>
            ) : unpinned.length > 0 ? (
              <ul className="mt-3 flex flex-col gap-3 divide-y border-t pt-3">{unpinned.map(threadView)}</ul>
            ) : null}
          </PopoverContent>
        </Popover>
        <Button
          variant={elementMode ? "secondary" : "ghost"}
          size="icon-sm"
          aria-pressed={elementMode}
          onClick={() => setElementMode((value) => !value)}
          aria-label="Comment on an element"
          title="Comment on an element — or Alt-click one"
        >
          <Crosshair aria-hidden />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={!ready}
            render={<Button variant="ghost" size="icon-sm" aria-label="Export PDF" title="Export PDF"><Printer aria-hidden /></Button>}
          />
          <DropdownMenuContent className="min-w-52">
            <DropdownMenuItem onClick={() => print("none")}>Export PDF</DropdownMenuItem>
            <DropdownMenuItem onClick={() => print("open")}>Export PDF with open comments</DropdownMenuItem>
            <DropdownMenuItem onClick={() => print("all")}>Export PDF with all comments</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {onFull ? (
          <Button variant="ghost" size="icon-sm" onClick={onFull} aria-label="Full view" title="Full view">
            <Expand aria-hidden />
          </Button>
        ) : null}
        {onClose ? (
          <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close" title="Close">
            <X aria-hidden />
          </Button>
        ) : null}
      </div>

      <div className="relative min-h-0 min-w-0 flex-1 bg-white">
        {failure ? (
          <p className="p-4 text-sm text-destructive">{failure}</p>
        ) : navigatedAway ? (
          <p className="p-4 text-sm text-muted-foreground">This Artifact kept navigating away from itself, so it was stopped.</p>
        ) : document ? (
          <>
            <iframe
              key={`${document.nonce}-${reset}`}
              ref={frame}
              title={summary?.title ?? "Artifact"}
              sandbox="allow-scripts allow-modals"
              referrerPolicy="no-referrer"
              srcDoc={document.html}
              onLoad={onLoad}
              className="absolute inset-0 size-full border-0"
            />
            <div className="pointer-events-none absolute inset-0 overflow-hidden">
              {pins.map((pin) => (
                <Pin
                  key={pin.key}
                  pin={pin}
                  open={pin.key === openPin}
                  onOpenChange={(next) => setOpenPin(next ? pin.key : undefined)}
                  onHover={(hovered) => setHoverPin(hovered ? pin.key : undefined)}
                >
                  {pin.threads.map(threadView)}
                </Pin>
              ))}
              {pendingRect ? <div ref={pendingAnchor} className="absolute" style={box(pendingRect)} /> : null}
            </div>
            <Popover open={pending !== undefined && pendingRect !== undefined} onOpenChange={(next) => { if (!next) setPending(undefined); }}>
              <PopoverContent anchor={pendingAnchor} align="start">
                <NewComment anchor={pending} disabled={shownRevision === undefined} onSubmit={(body) => comment(body, pending)} />
              </PopoverContent>
            </Popover>
          </>
        ) : (
          <p className="p-4 text-sm text-muted-foreground">Loading…</p>
        )}
      </div>
    </div>
  );
}

function box(rect: AnchorRect) {
  return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
}

function Pin({
  pin,
  open,
  onOpenChange,
  onHover,
  children,
}: {
  pin: PinGroup;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onHover: (hovered: boolean) => void;
  children: ReactNode;
}) {
  const { rect } = pin;
  const top = rect.top + rect.height > 0 ? Math.max(rect.top, 12) : rect.top;
  const resolved = pin.threads.every((thread) => thread.resolved);
  const pressed = useRef(false);
  return (
    <Popover
      open={open}
      onOpenChange={(next, { reason }) => {
        if (next) pressed.current = reason === "trigger-press";
        else if (reason === "trigger-press" && !pressed.current) { pressed.current = true; return; }
        else if (reason === "trigger-hover" && pressed.current) return;
        else pressed.current = false;
        onOpenChange(next);
      }}
    >
      <PopoverTrigger
        openOnHover
        delay={150}
        closeDelay={200}
        onMouseEnter={() => onHover(true)}
        onMouseLeave={() => onHover(false)}
        aria-label={pin.threads.length === 1 ? "Comment" : `${pin.threads.length} comments`}
        className={cn(
          "pointer-events-auto absolute flex h-6 min-w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center gap-0.5 rounded-full border bg-background px-1 text-xs text-foreground shadow-sm hover:bg-muted",
          resolved ? "opacity-60" : null,
        )}
        style={{ top, left: `clamp(12px, ${rect.left + rect.width}px, calc(100% - 28px))` }}
      >
        <MessageSquare aria-hidden className="size-3.5" />
        {pin.threads.length > 1 ? pin.threads.length : null}
      </PopoverTrigger>
      <PopoverContent align="end">
        <ul className="flex flex-col gap-3 divide-y">{children}</ul>
      </PopoverContent>
    </Popover>
  );
}

function NewComment({
  anchor,
  disabled,
  onSubmit,
}: {
  anchor: ArtifactAnchor | undefined;
  disabled: boolean;
  onSubmit: (body: string) => Promise<boolean>;
}) {
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (body.trim() === "" || busy) return;
    setBusy(true);
    if (await onSubmit(body)) setBody("");
    setBusy(false);
  };
  return (
    <div className="flex flex-col gap-2">
      <span className="truncate text-xs text-muted-foreground">{anchor ? `On ${anchorLabel(anchor, 60)}` : "General comment"}</span>
      <Textarea
        value={body}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void submit(); }
        }}
        placeholder={anchor ? "Comment on this…" : "Leave a comment…"}
        aria-label="New comment"
        autoFocus={anchor !== undefined}
        className="min-h-16 text-sm"
        disabled={disabled}
      />
      <div className="flex justify-end">
        <Button size="sm" onClick={() => void submit()} disabled={disabled || busy || body.trim() === ""}>Comment</Button>
      </div>
    </div>
  );
}

function ThreadView({
  thread,
  outdated,
  onOpenRevision,
  onReply,
  onResolve,
  onDelete,
}: {
  thread: ArtifactThread;
  outdated: boolean;
  onOpenRevision: (() => void) | undefined;
  onReply: (body: string) => Promise<boolean>;
  onResolve: (resolved: boolean) => Promise<void>;
  onDelete: (commentId: string) => Promise<void>;
}) {
  const [reply, setReply] = useState("");
  const [replying, setReplying] = useState(false);
  return (
    <li className={cn("pt-3 text-sm first:pt-0", thread.resolved ? "opacity-70" : null)}>
      <div className="mb-1.5 flex items-start gap-2">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{anchorLabel(thread.anchor)}</span>
        {outdated ? <Badge variant="outline" title="Not found in this revision">Outdated</Badge> : null}
        {outdated && onOpenRevision ? <Button variant="link" size="xs" className="h-auto p-0" onClick={onOpenRevision}>Open revision {thread.revision}</Button> : null}
        {thread.resolved ? <Badge variant="secondary">Resolved</Badge> : null}
      </div>
      <ul className="flex flex-col gap-1.5">
        {thread.comments.map((comment) => (
          <li key={comment.id} className="group/comment flex items-start gap-1.5">
            <div className="min-w-0 flex-1">
              <span className="text-xs font-medium text-muted-foreground">
                {comment.author === "agent" ? "Agent" : "You"}
                <span className="font-normal"> · revision {comment.revision}</span>
              </span>
              <p className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{comment.body}</p>
            </div>
            {comment.author === "human" ? (
              <Button
                variant="ghost"
                size="icon-xs"
                className="opacity-0 group-hover/comment:opacity-100 focus-visible:opacity-100"
                onClick={() => void onDelete(comment.id)}
                aria-label="Delete this comment"
                title="Delete this comment"
              >
                <Trash2 aria-hidden />
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {replying ? (
        <div className="mt-2 flex flex-col gap-1.5">
          <Textarea
            value={reply}
            autoFocus
            onChange={(event) => setReply(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void onReply(reply).then((sent) => { if (sent) { setReply(""); setReplying(false); } });
              }
            }}
            aria-label="Reply"
            placeholder="Reply…"
            className="min-h-12 text-sm"
          />
          <div className="flex justify-end gap-1">
            <Button variant="ghost" size="xs" onClick={() => setReplying(false)}>Cancel</Button>
            <Button
              size="xs"
              disabled={reply.trim() === ""}
              onClick={() => void onReply(reply).then((sent) => { if (sent) { setReply(""); setReplying(false); } })}
            >
              Reply
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-2 flex justify-end gap-1">
          <Button variant="ghost" size="xs" onClick={() => setReplying(true)}>Reply</Button>
          <Button variant="ghost" size="xs" onClick={() => void onResolve(!thread.resolved)}>{thread.resolved ? "Reopen" : "Resolve"}</Button>
        </div>
      )}
    </li>
  );
}

/** One row of the Artifacts list. */
export function ArtifactListRow({ artifact, onOpen }: { artifact: ArtifactSummary; onOpen: () => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-muted/50"
      >
        <FileText aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-sm">{artifact.title}</span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {artifact.revisions.length === 1 ? "1 revision" : `${artifact.revisions.length} revisions`}
          {artifact.openThreads > 0 ? ` · ${artifact.openThreads} open` : ""}
        </span>
      </button>
    </li>
  );
}
