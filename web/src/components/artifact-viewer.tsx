import { ChevronLeft, Crosshair, Expand, FileText, MessageSquare, Printer, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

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
  printAppendix,
  visibleThreads,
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
 * Shared by the Artifacts Dock pane (`layout="stacked"`, comments under the document) and the full
 * screen route (`layout="side"`, comments beside it).
 */
export function ArtifactViewer({
  sessionId,
  artifactId,
  revision,
  layout,
  onRevision,
  onBack,
  onFull,
  onClose,
}: {
  sessionId: string;
  artifactId: string;
  /** Undefined for the latest revision. */
  revision: number | undefined;
  layout: "stacked" | "side";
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
  const [active, setActive] = useState<string>();
  const [filter, setFilter] = useState<ThreadFilter>("open");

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
      else if (message.type === "located") setOutdated(new Set(message.missing));
      else if (message.type === "select" || message.type === "element") setPending(message.anchor);
      else if (message.type === "activate") setActive(message.id);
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

  const shown = visibleThreads(threads ?? [], filter);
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

      <div className={cn("flex min-h-0 flex-1", layout === "side" ? "flex-row" : "flex-col")}>
        <div className={cn("relative min-h-0 min-w-0 bg-white", layout === "side" ? "flex-1" : "h-[55%] shrink-0 border-b")}>
          {failure ? (
            <p className="p-4 text-sm text-destructive">{failure}</p>
          ) : navigatedAway ? (
            <p className="p-4 text-sm text-muted-foreground">This Artifact kept navigating away from itself, so it was stopped.</p>
          ) : document ? (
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
          ) : (
            <p className="p-4 text-sm text-muted-foreground">Loading…</p>
          )}
        </div>

        <aside
          aria-label="Comments"
          className={cn("flex min-h-0 min-w-0 flex-col bg-background", layout === "side" ? "w-96 shrink-0 border-l" : "flex-1")}
        >
          <div className="flex items-center gap-2 border-b px-3 py-1.5">
            <MessageSquare aria-hidden className="size-4 text-muted-foreground" />
            <span className="text-sm font-medium">Comments</span>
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
          <div className="min-h-0 flex-1 overflow-auto p-3">
            <NewComment
              pending={pending}
              onClear={() => setPending(undefined)}
              disabled={shownRevision === undefined}
              onSubmit={async (body) => {
                if (shownRevision === undefined) return false;
                const thread = await run(() => startThread(sessionId, artifactId, { body, revision: shownRevision, ...(pending ? { anchor: pending } : {}) }));
                if (!thread) return false;
                merge(thread);
                setPending(undefined);
                return true;
              }}
            />
            {threads === undefined ? null : shown.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">
                {threads.length === 0
                  ? "No comments yet. Select text in the Artifact, or Alt-click an element, to comment on it."
                  : "No open comments."}
              </p>
            ) : (
              <ul className="mt-3 flex flex-col gap-3">
                {shown.map((thread) => (
                  <ThreadView
                    key={thread.id}
                    thread={thread}
                    active={thread.id === active}
                    outdated={outdated.has(thread.id)}
                    onLocate={() => { setActive(thread.id); post({ type: "scroll", id: thread.id }); }}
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
                ))}
              </ul>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

function NewComment({
  pending,
  onClear,
  disabled,
  onSubmit,
}: {
  pending: ArtifactAnchor | undefined;
  onClear: () => void;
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
      <div className="flex min-h-6 items-center gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 truncate">{pending ? `On ${anchorLabel(pending, 60)}` : "General comment"}</span>
        {pending ? (
          <Button variant="ghost" size="icon-xs" onClick={onClear} aria-label="Comment generally instead" title="Comment generally instead">
            <X aria-hidden />
          </Button>
        ) : null}
      </div>
      <Textarea
        value={body}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void submit(); }
        }}
        placeholder={pending ? "Comment on this…" : "Leave a comment…"}
        aria-label="New comment"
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
  active,
  outdated,
  onLocate,
  onReply,
  onResolve,
  onDelete,
}: {
  thread: ArtifactThread;
  active: boolean;
  outdated: boolean;
  onLocate: () => void;
  onReply: (body: string) => Promise<boolean>;
  onResolve: (resolved: boolean) => Promise<void>;
  onDelete: (commentId: string) => Promise<void>;
}) {
  const [reply, setReply] = useState("");
  const [replying, setReplying] = useState(false);
  const item = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (active) item.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [active]);
  return (
    <li
      ref={item}
      className={cn(
        "rounded-lg border p-2.5 text-sm",
        active ? "border-ring" : "border-border",
        thread.resolved ? "opacity-70" : null,
      )}
    >
      <div className="mb-1.5 flex items-start gap-2">
        {thread.anchor ? (
          <button
            type="button"
            onClick={onLocate}
            className="min-w-0 flex-1 truncate text-left text-xs text-muted-foreground hover:text-foreground"
            title="Show in the Artifact"
          >
            {anchorLabel(thread.anchor)}
          </button>
        ) : (
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">General comment</span>
        )}
        {outdated ? <Badge variant="outline" title="Not found in this revision">Outdated</Badge> : null}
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
