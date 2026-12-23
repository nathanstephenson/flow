import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertCircle, ArrowRight, Bookmark, Check, ChevronDown, Clock, GitMerge, Info, Layers, LoaderCircle, MessageSquare, MessageSquarePlus, MoreHorizontal, TextQuote, X } from "lucide-react";
import { relativeTime } from "../../../src/client/relative-time.ts";
import type { Command } from "../../../src/protocol/commands.ts";
import type { DiffExcerpt, DiffLine, GitChanges, GitDiff, GitText, PullRequestSummary, TourView } from "../../../src/protocol/git.ts";
import type { MergeMethod, PullRequestActionInput, PullRequestCheck, PullRequestCheckLog, PullRequestRef, PullRequestComment, PullRequestDetails, PullRequestEditInput, PullRequestReview, PullRequestTarget, PullRequestThread, ReviewEvent } from "../../../src/protocol/pull-request.ts";
import type { StackView } from "../../../src/protocol/stack.ts";
import { useHost } from "@/host.tsx";
import type { AppendResult } from "@/components/composer.tsx";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog.tsx";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion.tsx";
import { Button } from "@/components/ui/button.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.tsx";
import { Textarea } from "@/components/ui/textarea.tsx";
import { Clamp } from "@/components/clamp.tsx";
import { ChangedFiles } from "@/components/changed-files.tsx";
import { LineDecorationsProvider, NumberedDiff, type LineDecorations } from "@/components/numbered-diff.tsx";
import { PullRequestIcon } from "@/components/pull-request-indicators.tsx";
import { PullRequestMarkdown } from "@/components/pull-request-markdown.tsx";
import { PullRequestStack } from "@/components/pull-request-stack.tsx";
import { TourPane } from "@/components/tour-pane.tsx";
import { failureText, pullRequestIndicators } from "@/presentation/git.ts";
import { checkDraftBlock, checksSummary, conflictDraftBlock, failedCheck, failedRuns, lineDraftBlock, lineKey, matchesSummary, mergeUnavailable, methodLabels, orderedChecks, readableStatus, safePullRequestUrl, threadContext, threadDraftBlock, threadsByLine, tourStale, type LinePlace } from "@/presentation/pull-request.ts";

/** Where the Stack of a pull request comes from. With `onOpen`, the pane also shows the Stack card, and `sessionId` decides who can switch its branches. */
export type StackSource = {
  read: (pr: PullRequestRef) => Promise<StackView | undefined>;
  sessionId?: string | undefined;
  changed?: boolean;
  onChange?: () => void;
  onOpen?: (number: number) => void;
};

type Props = {
  target: PullRequestTarget;
  number?: number;
  initial?: PullRequestDetails | undefined;
  revision?: number;
  summary?: PullRequestSummary;
  disabled?: boolean;
  onAvailable?: (available: boolean) => void;
  onRead?: (pr: PullRequestDetails | null) => void;
  /** Present only while an Agent Session can take the block. */
  onAddToDraft?: ((block: string) => AppendResult | Promise<AppendResult>) | undefined;
  stack?: StackSource | undefined;
  diffTarget?: DiffExcerpt | undefined;
  headerAction?: ReactNode;
};
type Confirm = { action: "merge" | "rebase"; input: PullRequestActionInput };
type Tab = "threads" | "files" | "tour" | "checks" | "activity";
type Filter = "open" | "resolved" | "all";
type Changes = { head: string; files: GitChanges["files"]; range: GitChanges["range"] } | { head: string; error: string };

const notAdded: Record<Exclude<AppendResult, "added">, string> = {
  question: "Answer the question first. Then add to the Draft.",
  locked: "This Agent Session cannot take a message. Nothing was added.",
};

const reviewLabels: Record<ReviewEvent, string> = { COMMENT: "Comment", APPROVE: "Approve", REQUEST_CHANGES: "Request changes" };
const reviewIcons: Record<ReviewEvent, ReactNode> = {
  COMMENT: <MessageSquare aria-hidden className="text-muted-foreground" />,
  APPROVE: <Check aria-hidden className="text-diff-added" />,
  REQUEST_CHANGES: <AlertCircle aria-hidden className="text-status-active" />,
};

function link(url: string, children: ReactNode) {
  const href = safePullRequestUrl(url);
  return href ? <a className="break-words underline underline-offset-2" href={href} target="_blank" rel="noreferrer">{children}</a> : <span>{children}</span>;
}

function row(icon: ReactNode, text: ReactNode, onOpen?: () => void, action?: ReactNode) {
  return (
    <div className="flex min-w-0 items-center gap-2 py-1">
      <span className="flex size-3.5 shrink-0 items-center justify-center [&_svg]:size-3.5">{icon}</span>
      {onOpen ? <button type="button" className="min-w-0 flex-1 text-left underline-offset-2 hover:underline" onClick={onOpen}>{text}</button> : <span className="min-w-0 flex-1">{text}</span>}
      {action}
    </div>
  );
}

export function PullRequestPane({ target, number, initial, revision = 0, summary, disabled = false, onAvailable, onRead, onAddToDraft, stack, diffTarget, headerAction }: Props) {
  const { connection } = useHost();
  const [pr, setPr] = useState<PullRequestDetails | null | undefined>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; read: boolean }>();
  const [notice, setNotice] = useState("");
  const [summaryOpen, setSummaryOpen] = useState(["summary"]);
  const [tab, setTab] = useState<Tab>();
  const [jump, setJump] = useState(0);
  const [openThreads, setOpenThreads] = useState<Record<string, boolean>>({});
  const [filter, setFilter] = useState<Filter>("open");
  const [replying, setReplying] = useState<Record<string, boolean>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [lineForm, setLineForm] = useState<{ key: string; path: string; place: LinePlace }>();
  const [confirm, setConfirm] = useState<Confirm>();
  const [method, setMethod] = useState<MergeMethod>();
  const [edit, setEdit] = useState<PullRequestEditInput>();
  const [added, setAdded] = useState<{ key: string; text: string }>();
  const [review, setReview] = useState<{ event?: ReviewEvent; body: string }>({ body: "" });
  const [changes, setChanges] = useState<Changes>();
  const [tour, setTour] = useState<TourView>();
  const [stackView, setStackView] = useState<StackView>();
  const readingLogs = useRef(new Set<string>());
  const latest = useRef(0);
  const tabBar = useRef<HTMLDivElement>(null);
  const summaryKey = JSON.stringify(summary ?? null);
  const seenSummary = useRef(summaryKey);
  const seenTarget = useRef<DiffExcerpt>(undefined);
  const [excerpt, setExcerpt] = useState<DiffExcerpt>();
  const locked = busy || disabled;
  const settleId = target.sessionId ?? stack?.sessionId;
  const ref = pr ? { repo: pr.repo, number: pr.number, id: pr.id } : undefined;

  function read() {
    const request = ++latest.current;
    void connection.command<PullRequestDetails | null>(target.project === undefined ? { type: "pull_request", sessionId: target.sessionId } : { type: "pull_request", project: target.project, number: number! }).then(
      (value) => {
        if (request !== latest.current) return;
        const shown = (input: { pr: PullRequestRef } | undefined) => Boolean(input && value && input.pr.id === value.id && input.pr.number === value.number && input.pr.repo === value.repo);
        setPr(value);
        setError(current => current?.read ? undefined : current);
        setConfirm(current => shown(current?.input) ? current : undefined);
        setEdit(current => shown(current) ? current : undefined);
        onAvailable?.(Boolean(value));
        onRead?.(value);
      },
      (failure: unknown) => {
        if (request !== latest.current) return;
        onAvailable?.(true);
        setError({ text: `Pull request could not be read. ${failureText(failure)}`, read: true });
      },
    );
  }

  useEffect(() => {
    if (seenSummary.current === summaryKey) return;
    seenSummary.current = summaryKey;
    if (!pr || !matchesSummary(pr, summary)) read();
  }, [summaryKey]);

  useEffect(() => {
    if (!ref || !stack) return;
    let current = true;
    void stack.read(ref).then(view => { if (current) setStackView(view); }, () => { if (current) setStackView(undefined); });
    return () => { current = false; };
  }, [pr?.id, pr?.headRefOid, revision]);

  useEffect(() => {
    if (!ref) return;
    let current = true;
    void connection.command<TourView>({ type: "tour", ...target, pr: ref }).then(view => { if (current) setTour(view); }, () => undefined);
    return () => { current = false; };
  }, [pr?.id]);

  const unresolved = pr ? pr.threads.filter(thread => !thread.isResolved).length : 0;
  const shown: Tab = tab ?? (unresolved ? "threads" : "files");

  useEffect(() => {
    if (shown !== "files" || !ref || !pr || changes?.head === pr.headRefOid) return;
    const head = pr.headRefOid;
    void connection.command<GitChanges>({ type: "pull_request_changes", ...target, pr: ref }).then(
      value => setChanges({ head, files: value.files, range: value.range }),
      (failure: unknown) => setChanges({ head, error: failureText(failure) }),
    );
  }, [shown, pr?.headRefOid]);

  useEffect(() => {
    if (!diffTarget || seenTarget.current === diffTarget) return;
    seenTarget.current = diffTarget;
    openExcerpt(diffTarget);
  }, [diffTarget]);

  useEffect(() => {
    if (jump) tabBar.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [jump]);

  useEffect(() => {
    read();
    const visible = () => { if (document.visibilityState === "visible") read(); };
    document.addEventListener("visibilitychange", visible);
    return () => document.removeEventListener("visibilitychange", visible);
  }, [connection, target.sessionId, target.project, number, revision]);

  function go(next: Tab) {
    setTab(next);
    setJump(count => count + 1);
  }

  function openExcerpt(next: DiffExcerpt) {
    setExcerpt(next);
    go("files");
  }

  async function write(command: Command, success: string, done?: () => void) {
    setBusy(true);
    setError(undefined);
    setNotice("");
    try {
      await connection.command(command);
      done?.();
      setNotice(success);
      read();
    } catch (failure) { setError({ text: failureText(failure), read: false }); }
    finally { setBusy(false); }
  }

  function act(settle?: string) {
    if (!confirm || locked) return;
    setConfirm(undefined);
    void write({ type: "change_pull_request", ...target, action: confirm.action, input: confirm.input }, confirm.action === "merge" ? "Pull request merged." : "Branch rebased locally. Nothing was pushed.", settle ? () => void connection.command({ type: "settle", sessionId: settle }) : undefined);
  }

  async function suggest() {
    setBusy(true);
    setError(undefined);
    try {
      const text = await connection.command<GitText>({ type: "suggest_git_text", sessionId: target.sessionId!, kind: "pull_request" });
      setEdit(current => current && { ...current, ...(text.title ? { title: text.title } : {}), ...(text.body ? { body: text.body } : {}) });
    } catch (failure) { setError({ text: `No suggestion. ${failureText(failure)}`, read: false }); }
    finally { setBusy(false); }
  }

  async function addToDraft(key: string, block: string, text = "Added to Draft.") {
    try {
      const result = await onAddToDraft!(block);
      setAdded({ key, text: result === "added" ? text : notAdded[result] });
    } catch (failure) { setAdded({ key, text: failureText(failure) }); }
  }

  async function addCheck(key: string, check: PullRequestCheck, pr: PullRequestRef) {
    if (check.jobId === undefined) return addToDraft(key, checkDraftBlock(check), "Added to Draft without a log. This check is not a GitHub Actions job.");
    if (readingLogs.current.has(key)) return;
    readingLogs.current.add(key);
    setAdded({ key, text: "Reading the job log…" });
    let log: PullRequestCheckLog | null;
    try { log = await connection.command<PullRequestCheckLog | null>({ type: "pull_request_check_log", ...target, pr, jobId: check.jobId }); }
    catch (failure) { return setAdded({ key, text: failureText(failure) }); }
    finally { readingLogs.current.delete(key); }
    if (log) await addToDraft(key, checkDraftBlock(check, log));
    else await addToDraft(key, checkDraftBlock(check), "Added to Draft without a log. The job log could not be read or is too large.");
  }

  const addedStatus = (key: string, className = "") => <span role="status" className={`text-xs text-muted-foreground ${className}`}>{added?.key === key ? added.text : ""}</span>;
  const draftButton = (key: string, block: () => string) => onAddToDraft ? <Button size="xs" variant="outline" onClick={() => void addToDraft(key, block())}>Add to Draft</Button> : null;

  function replyBox(thread: PullRequestThread, place: string, pr: PullRequestRef) {
    const key = `thread:${thread.id}`;
    const text = drafts[key] ?? "";
    const close = () => { setDrafts(current => ({ ...current, [key]: "" })); setReplying(current => ({ ...current, [thread.id]: false })); };
    if (!replying[thread.id] && !text) return <Button size="sm" variant="outline" className="w-full justify-start border-dashed font-normal text-muted-foreground" disabled={locked} onClick={() => setReplying(current => ({ ...current, [thread.id]: true }))}>Reply…</Button>;
    return (
      <form aria-label={`Reply to thread in ${place}`} className="space-y-2" onSubmit={(event) => {
        event.preventDefault();
        if (!locked && text.trim()) void write({ type: "comment_pull_request", ...target, input: { pr, threadId: thread.id, body: text } }, "Comment posted.", close);
      }}>
        <Textarea aria-label={`Reply to thread in ${place}`} placeholder={`Reply to ${[...new Set(thread.comments.map(comment => comment.author))].join(" and ")}`} value={text} onChange={(event) => setDrafts(current => ({ ...current, [key]: event.target.value }))} disabled={locked} />
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="outline" disabled={locked} onClick={close}>Cancel</Button>
          <Button type="submit" size="sm" disabled={locked || !text.trim()}>Reply</Button>
        </div>
      </form>
    );
  }

  const body = () => {
    if (pr === undefined) return <p>{error ? "Pull request unavailable." : "Reading pull request…"}</p>;
    if (pr === null) return <p>{target.project === undefined ? "No pull request found for this branch." : "No pull request found."}</p>;
    const ref = { repo: pr.repo, number: pr.number, id: pr.id };
    const open = pr.state === "OPEN";
    const markdown = (text: string) => <PullRequestMarkdown body={text} repo={pr.headRepository ?? pr.repo} headRefName={pr.headRefName} />;
    const entry = (item: PullRequestComment | PullRequestReview) => (
      <article key={item.id} className="min-w-0 space-y-2 rounded-md border p-3">
        <div className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
          <strong>{item.author}</strong>
          {"state" in item ? <span>{readableStatus(item.state)}</span> : null}
          {link(item.url, <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>)}
        </div>
        {item.body ? markdown(item.body) : null}
      </article>
    );
    const conversation = (thread: PullRequestThread) => (
      <ol className="space-y-3">
        {thread.comments.map(comment => (
          <li key={comment.id} className="flex gap-2.5">
            <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-semibold text-muted-foreground">{comment.author.slice(0, 1).toUpperCase()}</span>
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex items-baseline gap-2 text-xs"><strong>{comment.author}</strong><span className="text-muted-foreground">{link(comment.url, <time dateTime={comment.createdAt} title={new Date(comment.createdAt).toLocaleString()}>{relativeTime(comment.createdAt)}</time>)}</span></div>
              {markdown(comment.body)}
            </div>
          </li>
        ))}
      </ol>
    );
    const threadCard = (thread: PullRequestThread, place: string, inline: boolean) => (<>
      {!inline ? threadContext(thread.diffHunk).map((hunk, index) => <pre key={index} aria-label="Diff context" className="mx-3 my-0 overflow-x-auto rounded-md bg-muted py-1.5 font-mono text-[11px] leading-5"><NumberedDiff hunks={[hunk]} deleted={false} marked={hunk.lines.length - 1} /></pre>) : null}
      <div className="space-y-3 p-3">
        {inline && thread.pending ? <p className="text-xs text-muted-foreground">Pending · only you see this</p> : null}
        {conversation(thread)}
        {thread.viewerCanReply && !thread.pending ? replyBox(thread, place, ref) : null}
      </div>
      <div className="flex flex-wrap items-center gap-1 border-t px-2 py-1.5 text-xs">
        {thread.pending ? <span className="px-2 text-muted-foreground">Sent when you submit the review.</span> : null}
        {!thread.pending && (thread.isResolved ? thread.viewerCanUnresolve : thread.viewerCanResolve) ? (
          <Button size="xs" variant="ghost" disabled={locked} onClick={() => void write({ type: "resolve_pull_request_thread", ...target, input: { pr: ref, threadId: thread.id, resolved: !thread.isResolved } }, thread.isResolved ? "Thread reopened." : "Thread resolved.")}>
            <Check aria-hidden className="text-muted-foreground" />{thread.isResolved ? "Reopen thread" : "Resolve thread"}
          </Button>
        ) : null}
        {onAddToDraft ? <Button size="xs" variant="ghost" onClick={() => void addToDraft(`thread:${thread.id}`, threadDraftBlock(thread))}><TextQuote aria-hidden className="text-muted-foreground" />Add to Draft</Button> : null}
        {addedStatus(`thread:${thread.id}`)}
        {!inline && thread.line !== null && !thread.isOutdated ? <Button size="xs" variant="ghost" className="ml-auto text-muted-foreground" onClick={() => openExcerpt({ path: thread.path, view: "branch", line: thread.line!, deleted: false, head: pr.headRefOid, hunks: [] })}>View in Files<ArrowRight aria-hidden /></Button> : null}
      </div>
    </>);

    const threads = [...pr.threads].sort((a, b) => Number(a.isResolved) - Number(b.isResolved));
    const resolvedCount = threads.filter(thread => thread.isResolved).length;
    const listed = threads.filter(thread => filter === "all" || (filter === "resolved") === thread.isResolved);
    const expanded = listed.filter(thread => openThreads[thread.id] ?? !(thread.isResolved || thread.isOutdated)).map(thread => thread.id);
    const discussion = [...pr.comments, ...pr.reviews].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const atLine = threadsByLine(pr.threads);
    const pending = pr.threads.filter(thread => thread.pending).length;
    const { state } = pullRequestIndicators({ ...pr, checks: "none" });
    const failed = pr.checks.filter(failedCheck).length;
    const conflicting = pr.mergeable === "CONFLICTING";
    const changesRequested = pr.reviewDecision === "CHANGES_REQUESTED";
    const blockers = (failed ? 1 : 0) + (changesRequested ? 1 : 0) + (unresolved ? 1 : 0) + (conflicting ? 1 : 0);
    const stale = tourStale(tour, pr.headRefOid);
    const position = stackView?.branches.findIndex(branch => branch.name === pr.headRefName) ?? -1;
    const below = position > 0 ? stackView!.branches[position - 1] : undefined;
    const mergeReason = mergeUnavailable(pr);
    const chosen = method && pr.mergeMethods.includes(method) ? method : pr.mergeMethods[0];
    const actionInput = { pr: ref, headOid: pr.headRefOid, baseBranch: pr.baseRefName };

    const decorate: LineDecorations = (path, line: DiffLine, place) => {
      const key = lineKey(path, place);
      const text = drafts[`line:${key}`] ?? "";
      const where = `${path} ${place.side === "LEFT" ? "old" : "new"} line ${place.line}`;
      return {
        actions: <>
          {pr.viewerCanComment && open ? <Button size="icon-xs" variant="secondary" aria-label={`Comment on ${where}`} title="Comment on this line" onClick={() => setLineForm({ key, path, place })}><MessageSquarePlus aria-hidden /></Button> : null}
          {onAddToDraft ? <Button size="icon-xs" variant="outline" aria-label={`Add ${where} to Draft`} title="Add line to Draft" onClick={() => void addToDraft(`line:${key}`, lineDraftBlock(path, place, line.text))}><TextQuote aria-hidden /></Button> : null}
        </>,
        below: (atLine.has(key) || lineForm?.key === key || added?.key === `line:${key}`) ? (
          <span className="block space-y-2 p-2">
            {(atLine.get(key) ?? []).map(thread => (
              <span key={thread.id} className={`block overflow-hidden rounded-lg border bg-background ${thread.pending ? "border-dashed" : ""}`}>{threadCard(thread, where, true)}</span>
            ))}
            {lineForm?.key === key ? (
              <form aria-label={`Comment on ${where}`} className="block space-y-2" onSubmit={(event) => {
                event.preventDefault();
                if (!locked && text.trim()) void write({ type: "comment_pull_request_line", ...target, input: { pr: ref, path, line: place.line, side: place.side, body: text } }, "Added to your pending review.", () => { setLineForm(undefined); setDrafts(current => ({ ...current, [`line:${key}`]: "" })); });
              }}>
                <Textarea aria-label={`Comment on ${where}`} value={text} onChange={(event) => setDrafts(current => ({ ...current, [`line:${key}`]: event.target.value }))} disabled={locked} />
                <span className="flex justify-end gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={() => setLineForm(undefined)}>Cancel</Button>
                  <Button type="submit" size="sm" disabled={locked || !text.trim()}>Add to review</Button>
                </span>
              </form>
            ) : null}
            {addedStatus(`line:${key}`, "block")}
          </span>
        ) : undefined,
      };
    };

    const tourRow = () => {
      const show = () => go("tour");
      if (!tour || tour.state === "idle") return row(<Info className="text-muted-foreground" />, "No tour yet", show);
      if (tour.state === "running") return row(<LoaderCircle className="animate-spin text-muted-foreground" />, "Writing tour…", show);
      if (tour.state === "failed") return row(<X className="text-destructive" />, "Tour failed", show);
      return stale
        ? row(<Clock className="text-status-active" />, "Tour is out of date", show)
        : row(<Bookmark className="text-diff-added" />, <>Tour current at <span className="font-mono">{tour.head.slice(0, 7)}</span></>, show);
    };

    const summaryBox = !open ? (
      <section aria-label="Merge summary" className="flex items-center gap-2 rounded-lg border bg-card px-3 py-2 text-xs">
        <PullRequestIcon indicator={state} className="size-3.5" />
        <span className="font-medium">{state.label}</span>
        {pr.state === "MERGED" ? <span className="min-w-0 truncate text-muted-foreground" title={pr.baseRefName}>into {pr.baseRefName}</span> : null}
        {pr.closedAt ? <time className="ml-auto shrink-0 text-muted-foreground tabular-nums" dateTime={pr.closedAt} title={new Date(pr.closedAt).toLocaleString()}>{relativeTime(pr.closedAt)}</time> : null}
      </section>
    ) : (
      <section aria-label="Merge summary" className="rounded-lg border bg-card text-xs">
        <Accordion value={summaryOpen} onValueChange={setSummaryOpen}>
          <AccordionItem value="summary">
            <AccordionTrigger className="gap-2 px-3 py-2">
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <span className="font-medium">{blockers ? `${blockers} blocking` : "Ready to merge"}</span>
                {summaryOpen.length ? null : (
                  <span className="flex items-center gap-2 font-normal">
                    {failed ? <span className="flex items-center gap-0.5 text-destructive"><X aria-hidden className="size-3.5" />{failed}</span> : null}
                    {changesRequested ? <AlertCircle aria-label="Changes requested" className="size-3.5 text-status-active" /> : null}
                    {unresolved ? <span className="flex items-center gap-0.5 text-status-active"><MessageSquare aria-hidden className="size-3.5" />{unresolved}</span> : null}
                    {conflicting ? <GitMerge aria-label="Merge conflicts" className="size-3.5 text-destructive" /> : null}
                    {stale ? <Clock aria-label="Tour is out of date" className="size-3.5 text-status-active" /> : null}
                  </span>
                )}
              </span>
            </AccordionTrigger>
            <AccordionContent className="border-t px-3 pt-1 pb-2">
              {row(pr.checksState === "failing" ? <X className="text-destructive" /> : <Check className="text-diff-added" />, checksSummary(pr.checks), () => go("checks"),
                failedRuns(pr.checks).length ? <Button size="xs" variant="ghost" disabled={locked} onClick={() => void (async () => { for (const run of failedRuns(pr.checks)) await write({ type: "rerun_pull_request_checks", ...target, input: { pr: ref, runId: run.runId } }, "Re-run started."); })()}>Re-run failed</Button> : null)}
              {row(changesRequested ? <AlertCircle className="text-status-active" /> : pr.reviewDecision === "APPROVED" ? <Check className="text-diff-added" /> : <Info className="text-muted-foreground" />, pr.reviewDecision ? readableStatus(pr.reviewDecision) : "No review decision", () => go("activity"))}
              {row(unresolved ? <MessageSquare className="text-status-active" /> : <Check className="text-diff-added" />, unresolved ? `${unresolved} unresolved ${unresolved === 1 ? "thread" : "threads"}` : "No unresolved threads", () => go("threads"))}
              {row(conflicting ? <GitMerge className="text-destructive" /> : pr.mergeable === "MERGEABLE" ? <Check className="text-diff-added" /> : <Info className="text-muted-foreground" />,
                conflicting ? `Merge conflicts with ${pr.baseRefName}` : pr.mergeable === "MERGEABLE" ? "No merge conflicts" : "Merge conflicts unknown", undefined,
                conflicting ? <>{draftButton("conflicts", () => conflictDraftBlock(pr))}{addedStatus("conflicts")}</> : null)}
              {below && !below.isMerged ? row(<Layers className="text-status-active" />, `${below.pr ? `#${below.pr.number}` : below.name} below in the stack is not merged`) : null}
              <div className="my-1 border-t" />
              {tourRow()}
              {mergeReason ? <p className="pt-1 text-muted-foreground">{mergeReason}</p> : null}
            </AccordionContent>
          </AccordionItem>
        </Accordion>
        <div className="flex items-center gap-2 border-t px-3 py-2">
          <div className="flex">
            <Button size="sm" className="rounded-r-none" disabled={locked || !!confirm || !!mergeReason || !chosen} onClick={() => setConfirm({ action: "merge", input: { ...actionInput, method: chosen! } })}>{chosen ? methodLabels[chosen] : "Merge"}</Button>
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button size="sm" className="rounded-l-none border-l border-primary-foreground/20 px-1.5" disabled={locked || !!mergeReason || pr.mergeMethods.length < 2} aria-label="Merge method"><ChevronDown aria-hidden /></Button>} />
              <DropdownMenuContent className="min-w-44">
                {pr.mergeMethods.map(value => <DropdownMenuItem key={value} onClick={() => setMethod(value)}>{methodLabels[value]}</DropdownMenuItem>)}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <span className="flex-1" />
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label="More pull request actions" disabled={locked}><MoreHorizontal aria-hidden /></Button>} />
            <DropdownMenuContent className="min-w-48">
              <DropdownMenuItem disabled={!!edit} onClick={() => setEdit({ pr: ref, title: pr.title, body: pr.body })}>Edit title and body</DropdownMenuItem>
              {target.project === undefined ? <DropdownMenuItem disabled={!!confirm} onClick={() => setConfirm({ action: "rebase", input: actionInput })}>Rebase locally</DropdownMenuItem> : null}
              <DropdownMenuItem onClick={() => void write({ type: "set_pull_request_draft", ...target, input: { pr: ref, draft: !pr.isDraft } }, pr.isDraft ? "Marked ready for review." : "Converted to draft.")}>{pr.isDraft ? "Ready for review" : "Convert to draft"}</DropdownMenuItem>
              <DropdownMenuItem onClick={() => { const href = safePullRequestUrl(pr.url); if (href) window.open(href, "_blank", "noreferrer"); }}>Open on GitHub</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </section>
    );

    const reviewBar = pr.viewerCanComment ? (
      <section aria-label="Review" className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          {(open ? ["COMMENT", "APPROVE", "REQUEST_CHANGES"] as const : ["COMMENT"] as const).map(event => (
            <Button key={event} size="sm" variant={review.event === event ? "secondary" : "outline"} aria-pressed={review.event === event} disabled={locked} onClick={() => setReview(current => ({ ...current, event: current.event === event ? undefined : event }))}>
              {reviewIcons[event]}{reviewLabels[event]}
            </Button>
          ))}
          {pending ? <span className="flex items-center gap-2 text-xs text-muted-foreground">{pending} pending {pending === 1 ? "comment" : "comments"}<Button size="xs" variant="ghost" disabled={locked} onClick={() => void write({ type: "discard_pull_request_review", ...target, pr: ref }, "Pending review discarded.")}>Discard</Button></span> : null}
        </div>
        {review.event ? (() => {
          const event = review.event;
          const submitsReview = event !== "COMMENT" || pending > 0;
          const needsText = !pending && event !== "APPROVE";
          return (
            <form aria-label={reviewLabels[event]} className="space-y-2 rounded-lg border p-3" onSubmit={(formEvent) => {
              formEvent.preventDefault();
              if (locked || (needsText && !review.body.trim())) return;
              const done = () => setReview({ body: "" });
              if (submitsReview) void write({ type: "submit_pull_request_review", ...target, input: { pr: ref, event, body: review.body } }, "Review submitted.", done);
              else void write({ type: "comment_pull_request", ...target, input: { pr: ref, body: review.body } }, "Comment posted.", done);
            }}>
              <Textarea aria-label={reviewLabels[event]} placeholder={needsText ? undefined : "Optional message"} value={review.body} onChange={(changed) => setReview({ ...review, body: changed.target.value })} disabled={locked} />
              <div className="flex justify-end gap-2">
                <Button type="button" size="sm" variant="outline" disabled={locked} onClick={() => setReview({ ...review, event: undefined })}>Cancel</Button>
                <Button type="submit" size="sm" disabled={locked || (needsText && !review.body.trim())}>{event === "COMMENT" ? submitsReview ? "Submit review" : "Post comment" : reviewLabels[event]}</Button>
              </div>
            </form>
          );
        })() : null}
      </section>
    ) : <p className="text-xs text-muted-foreground">You cannot comment on this pull request.</p>;

    const files = changes && changes.head === pr.headRefOid ? changes : undefined;
    const tabs: [Tab, string, number | undefined][] = [["threads", "Threads", unresolved], ["files", "Files", files && "files" in files ? files.files.length : undefined], ["tour", "Tour", undefined], ["checks", "Checks", failed], ["activity", "Activity", undefined]];
    return (
      <div className="@container min-w-0">
        <div className="grid min-w-0 gap-3 @3xl:grid-cols-[minmax(0,1fr)_20rem] @3xl:items-start @3xl:gap-x-6">
          <header className="min-w-0 space-y-1">
            <div className="flex items-start gap-2">
              <PullRequestIcon indicator={state} className="mt-0.5 size-4" />
              <h3 className="min-w-0 flex-1 text-sm font-semibold leading-snug">{link(pr.url, pr.title)} <span className="font-normal text-muted-foreground">#{pr.number}</span></h3>
              {headerAction}
            </div>
            <p className="truncate pl-6 font-mono text-xs text-muted-foreground">{pr.headRefName} → {pr.baseRefName} · {pr.author}</p>
          </header>
          <aside className="min-w-0 space-y-3 @3xl:col-start-2 @3xl:row-span-2 @3xl:row-start-1">
            {stackView && stack?.onOpen ? <PullRequestStack view={stackView} sessionId={stack.sessionId} changed={stack.changed ?? false} disabled={locked} onChange={stack.onChange} onOpen={stack.onOpen} /> : null}
            {summaryBox}
          </aside>
          <div className="min-w-0 space-y-3 @3xl:col-start-1">
            <section aria-label="Description" className="min-w-0 rounded-lg border">
              <Accordion defaultValue={["description"]}>
                <AccordionItem value="description">
                  <AccordionTrigger className="px-3 py-2 text-xs font-normal text-muted-foreground"><span><strong className="text-foreground">{pr.author}</strong> opened this pull request</span></AccordionTrigger>
                  <AccordionContent className="min-w-0 border-t px-3 pt-2">{pr.body ? <Clamp collapsed="max-h-40" more="Show more">{markdown(pr.body)}</Clamp> : <p className="text-muted-foreground">No description.</p>}</AccordionContent>
                </AccordionItem>
              </Accordion>
            </section>
            {reviewBar}
            <Tabs value={shown} onValueChange={(value: Tab) => go(value)}>
              <div ref={tabBar} className="scroll-mt-2">
                <TabsList aria-label="Pull request views" className="flex w-full min-w-0">
                  {tabs.map(([value, label, count]) => (
                    <TabsTrigger key={value} value={value} className="min-w-0 flex-1 shrink gap-1 px-1.5">
                      {label}{count ? <span className="rounded-full bg-muted px-1.5 text-[10px] tabular-nums">{count}</span> : null}{value === "tour" && stale ? <Clock aria-label="Out of date" className="size-3 text-status-active" /> : null}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </div>
              <LineDecorationsProvider value={decorate}>
                <TabsContent value="threads" className="space-y-4 pt-3">
              {threads.length ? (<>
                <Tabs value={filter} onValueChange={(value: Filter) => setFilter(value)}>
                  <TabsList aria-label="Thread filter">
                    {([["open", "Open", threads.length - resolvedCount], ["resolved", "Resolved", resolvedCount], ["all", "All", undefined]] as const).map(([value, label, count]) => (
                      <TabsTrigger key={value} value={value} className="gap-1 px-2 text-xs">{label}{count === undefined ? null : <span className="text-muted-foreground tabular-nums">{count}</span>}</TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
                {listed.length ? (
                  <Accordion
                    aria-label="Review threads"
                    multiple
                    className="space-y-4"
                    value={expanded}
                    onValueChange={(value: string[]) => setOpenThreads(current => ({ ...current, ...Object.fromEntries(listed.map(thread => [thread.id, value.includes(thread.id)])) }))}
                  >
                    {[...new Set(listed.map(thread => thread.path))].map(path => [path, listed.filter(thread => thread.path === path)] as const).map(([path, group]) => (
                      <section key={path} aria-label={path} className="space-y-2">
                        <div className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
                          <span className="min-w-0 truncate">{path.slice(0, path.lastIndexOf("/") + 1)}<span className="text-foreground">{path.slice(path.lastIndexOf("/") + 1)}</span></span>
                          <span className="ml-auto shrink-0 font-sans">{group.length} {group.length === 1 ? "thread" : "threads"}</span>
                        </div>
                        {group.map(thread => {
                          const place = `${thread.path}${thread.line === null ? "" : ` line ${thread.line}`}`;
                          const first = thread.comments[0];
                          return (
                            <AccordionItem key={thread.id} value={thread.id} className={`overflow-hidden rounded-lg border bg-background ${thread.pending ? "border-dashed" : ""}`}>
                              <AccordionTrigger className="min-w-0 gap-2 px-3 py-2 text-left text-xs font-normal">
                                <span className="flex min-w-0 flex-1 items-center gap-2">
                                  <span className={`shrink-0 font-mono ${thread.isOutdated ? "text-muted-foreground line-through" : ""}`}>{thread.line === null ? "File" : `Line ${thread.line}`}</span>
                                  <span className="shrink-0 text-muted-foreground">{thread.pending ? "Pending · only you see this" : thread.isResolved ? "Resolved" : "Unresolved"}{thread.isOutdated ? " · Outdated" : ""}</span>
                                  {!expanded.includes(thread.id) && first ? <span className="min-w-0 truncate text-muted-foreground"><strong className="font-medium text-foreground">{first.author}</strong> {first.body}</span> : null}
                                </span>
                                <span className="flex shrink-0 items-center gap-1 text-muted-foreground"><MessageSquare aria-hidden className="size-3.5" />{thread.comments.length}</span>
                              </AccordionTrigger>
                              <AccordionContent className="pb-0">{threadCard(thread, place, false)}</AccordionContent>
                            </AccordionItem>
                          );
                        })}
                      </section>
                    ))}
                  </Accordion>
                ) : <p className="text-muted-foreground">No {filter === "resolved" ? "resolved" : "open"} threads.</p>}
              </>) : <p className="text-muted-foreground">No review threads.</p>}
            </TabsContent>
            <TabsContent value="files" className="space-y-2 pt-3">
                  {!files ? <p>Reading changes…</p>
                    : "error" in files ? <p role="status" className="text-muted-foreground">{files.error}</p>
                    : !files.files.length ? <p>No changed files.</p>
                    : <ChangedFiles files={files.files} target={excerpt} readDiff={(path) => connection.command<GitDiff>({ type: "pull_request_diff", ...target, pr: ref, path, ...(files.range ? { range: files.range } : {}) })} />}
                </TabsContent>
                <TabsContent value="tour" className="pt-3">
                  {shown === "tour" ? <TourPane target={{ ...target, pr: ref }} head={pr.headRefOid} onView={setTour} onOpenDiff={openExcerpt} /> : null}
                </TabsContent>
              </LineDecorationsProvider>
              <TabsContent value="checks" className="space-y-2 pt-3">
                <ul aria-label="Checks" className="space-y-1">
                  {orderedChecks(pr.checks).map((check, index) => {
                    const key = `check:${check.name}:${check.url}`;
                    return (
                      <li key={index} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                        {link(check.url, check.name)}
                        <span className="ml-auto flex items-center gap-2">
                          {failedCheck(check) && onAddToDraft ? <Button size="xs" variant="outline" disabled={readingLogs.current.has(key)} onClick={() => void addCheck(key, check, ref)}>Add to Draft</Button> : null}
                          <span>{readableStatus(check.status)}</span>
                        </span>
                        {addedStatus(key, "basis-full")}
                      </li>
                    );
                  })}
                </ul>
                {pr.checks.length ? null : <p className="text-muted-foreground">No checks reported.</p>}
              </TabsContent>
              <TabsContent value="activity" className="space-y-3 pt-3">
                {discussion.map(entry)}
                {link(pr.url, "Continue on GitHub")}
              </TabsContent>
            </Tabs>
          </div>
        </div>
      </div>
    );
  };

  return (
    <section aria-label="Pull request" className="min-w-0 space-y-3">
      {error ? <p role="alert">{error.read && pr ? "Showing the last pull request read. " : ""}{error.text}</p> : null}
      {notice ? <p role="status">{notice}</p> : null}
      <AlertDialog open={Boolean(pr && confirm)} onOpenChange={open => { if (!open) setConfirm(undefined); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.action === "rebase" ? `Rebase ${pr?.headRefName}?` : `Merge #${pr?.number} into ${confirm?.input.baseBranch}?`}</AlertDialogTitle>
            <AlertDialogDescription>{confirm?.action === "rebase" ? `Rebase only this branch locally onto the latest ${confirm.input.baseBranch}. No push or stack rebase. Requires a clean Scope. Conflicts abort the rebase.` : `${methodLabels[confirm?.input.method!]} on GitHub.${settleId ? " Merge and settle also settles the Agent Session." : ""}`}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-col">
            {confirm?.action === "merge" && settleId ? <AlertDialogAction disabled={locked} onClick={() => act(settleId)}>Merge and settle</AlertDialogAction> : null}
            <AlertDialogCancel className="order-last" disabled={locked}>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={locked} onClick={() => act()}>{confirm?.action === "rebase" ? "Rebase" : methodLabels[confirm?.input.method!]}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {pr && edit ? (
        <form aria-label="Edit pull request" className="space-y-3 rounded-md border p-3" onSubmit={(event) => {
          event.preventDefault();
          if (!locked && edit.title.trim()) void write({ type: "edit_pull_request", ...target, input: edit }, "Pull request updated.", () => setEdit(undefined));
        }}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-medium">Edit pull request</h3>
            {target.project === undefined ? <Button type="button" size="xs" variant="ghost" disabled={locked} onClick={() => void suggest()}>Suggest</Button> : null}
          </div>
          <label className="block space-y-1">Title<Input required value={edit.title} onChange={(event) => setEdit({ ...edit, title: event.target.value })} disabled={locked} /></label>
          <label className="block space-y-1">Body<Textarea value={edit.body} onChange={(event) => setEdit({ ...edit, body: event.target.value })} disabled={locked} /></label>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={locked} onClick={() => setEdit(undefined)}>Cancel</Button>
            <Button type="submit" size="sm" disabled={locked || !edit.title.trim()}>Save</Button>
          </div>
        </form>
      ) : null}
      {body()}
    </section>
  );
}
