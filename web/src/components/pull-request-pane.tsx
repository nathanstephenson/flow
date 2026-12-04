import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertCircle, Bookmark, Check, ChevronDown, Clock, GitMerge, Info, Layers, LoaderCircle, MessageSquare, MessageSquarePlus, MoreHorizontal, TextQuote, X } from "lucide-react";
import type { Command } from "../../../src/protocol/commands.ts";
import type { DiffExcerpt, DiffLine, GitChanges, GitDiff, GitText, PullRequestSummary, TourView } from "../../../src/protocol/git.ts";
import type { MergeMethod, PullRequestActionInput, PullRequestCheck, PullRequestCheckLog, PullRequestRef, PullRequestComment, PullRequestCommentInput, PullRequestDetails, PullRequestEditInput, PullRequestReview, PullRequestTarget, PullRequestThread, ReviewEvent } from "../../../src/protocol/pull-request.ts";
import type { StackView } from "../../../src/protocol/stack.ts";
import { useHost } from "@/host.tsx";
import type { AppendResult } from "@/components/composer.tsx";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion.tsx";
import { Button } from "@/components/ui/button.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.tsx";
import { Textarea } from "@/components/ui/textarea.tsx";
import { ChangedFiles } from "@/components/changed-files.tsx";
import { LineDecorationsProvider, type LineDecorations } from "@/components/numbered-diff.tsx";
import { PullRequestIcon } from "@/components/pull-request-indicators.tsx";
import { PullRequestMarkdown } from "@/components/pull-request-markdown.tsx";
import { PullRequestStack } from "@/components/pull-request-stack.tsx";
import { TourPane } from "@/components/tour-pane.tsx";
import { failureText, pullRequestIndicators } from "@/presentation/git.ts";
import { checkDraftBlock, checksSummary, conflictDraftBlock, failedCheck, failedRuns, lineDraftBlock, lineKey, matchesSummary, mergeUnavailable, methodLabels, orderedChecks, readableStatus, safePullRequestUrl, threadDraftBlock, threadsByLine, tourStale, type LinePlace } from "@/presentation/pull-request.ts";

/** Where the Stack card of a pull request comes from, and who can switch its branches. */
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
  revision?: number;
  summary?: PullRequestSummary;
  disabled?: boolean;
  onAvailable?: (available: boolean) => void;
  onRead?: (pr: PullRequestDetails | null) => void;
  /** Present only while an Agent Session can take the block. */
  onAddToDraft?: ((block: string) => AppendResult | Promise<AppendResult>) | undefined;
  stack?: StackSource | undefined;
  diffTarget?: DiffExcerpt | undefined;
};
type Confirm = { action: "merge" | "rebase"; input: PullRequestActionInput };
type Tab = "threads" | "files" | "tour" | "checks" | "activity";
type Changes = { head: string; files: GitChanges["files"] } | { head: string; error: string };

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
      {onOpen ? <button type="button" className="min-w-0 flex-1 truncate text-left underline-offset-2 hover:underline" onClick={onOpen}>{text}</button> : <span className="min-w-0 flex-1 truncate">{text}</span>}
      {action}
    </div>
  );
}

export function PullRequestPane({ target, number, revision = 0, summary, disabled = false, onAvailable, onRead, onAddToDraft, stack, diffTarget }: Props) {
  const { connection } = useHost();
  const [pr, setPr] = useState<PullRequestDetails | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; read: boolean }>();
  const [notice, setNotice] = useState("");
  const [summaryOpen, setSummaryOpen] = useState(["summary"]);
  const [tab, setTab] = useState<Tab>();
  const [jump, setJump] = useState(0);
  const [openThreads, setOpenThreads] = useState<Record<string, boolean>>({});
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
      value => setChanges({ head, files: value.files }),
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

  function commentForm(key: string, label: string, input: Omit<PullRequestCommentInput, "body">) {
    const text = drafts[key] ?? "";
    return (
      <form aria-label={label} className="space-y-2" onSubmit={(event) => {
        event.preventDefault();
        if (!locked && text.trim()) void write({ type: "comment_pull_request", ...target, input: { ...input, body: text } }, "Comment posted.", () => setDrafts(current => ({ ...current, [key]: "" })));
      }}>
        <label className="block space-y-1"><span className="text-xs font-medium">{label}</span><Textarea value={text} onChange={(event) => setDrafts(current => ({ ...current, [key]: event.target.value }))} disabled={locked} /></label>
        <Button type="submit" size="sm" disabled={locked || !text.trim()}>Reply</Button>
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
    const threadActions = (thread: PullRequestThread, place: string) => (<>
      <div className="flex flex-wrap items-center gap-2">
        {draftButton(`thread:${thread.id}`, () => threadDraftBlock(thread))}
        {(thread.isResolved ? thread.viewerCanUnresolve : thread.viewerCanResolve) ? (
          <Button size="xs" variant="ghost" disabled={locked} onClick={() => void write({ type: "resolve_pull_request_thread", ...target, input: { pr: ref, threadId: thread.id, resolved: !thread.isResolved } }, thread.isResolved ? "Thread reopened." : "Thread resolved.")}>
            {thread.isResolved ? "Reopen thread" : "Resolve thread"}
          </Button>
        ) : null}
        {addedStatus(`thread:${thread.id}`)}
      </div>
      {thread.viewerCanReply && !thread.pending ? commentForm(`thread:${thread.id}`, `Reply to thread in ${place}`, { pr: ref, threadId: thread.id }) : null}
    </>);

    const threads = [...pr.threads].sort((a, b) => Number(a.isResolved) - Number(b.isResolved));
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
          <span className="block space-y-2 border-y bg-background p-2">
            {(atLine.get(key) ?? []).map(thread => (
              <span key={thread.id} className="block space-y-2">
                {thread.pending ? <span className="block text-xs text-muted-foreground">Pending</span> : null}
                {thread.comments.map(comment => <span key={comment.id} className="block space-y-1"><span className="block text-xs"><strong>{comment.author}</strong></span>{markdown(comment.body)}</span>)}
                {threadActions(thread, where)}
              </span>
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

    const summaryBox = (
      <section aria-label="Merge summary" className="rounded-lg border bg-card text-xs">
        <Accordion value={summaryOpen} onValueChange={setSummaryOpen}>
          <AccordionItem value="summary">
            <AccordionTrigger className="gap-2 px-3 py-2">
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <span className="font-medium">{!open ? state.label : blockers ? `${blockers} blocking` : "Ready to merge"}</span>
                {summaryOpen.length || !open ? null : (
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
              {row(failed ? <X className="text-destructive" /> : <Check className="text-diff-added" />, checksSummary(pr.checks), () => go("checks"),
                failedRuns(pr.checks).length ? <Button size="xs" variant="ghost" disabled={locked} onClick={() => void (async () => { for (const run of failedRuns(pr.checks)) await write({ type: "rerun_pull_request_checks", ...target, input: { pr: ref, runId: run.runId } }, "Re-run started."); })()}>Re-run failed</Button> : null)}
              {row(changesRequested ? <AlertCircle className="text-status-active" /> : pr.reviewDecision === "APPROVED" ? <Check className="text-diff-added" /> : <Info className="text-muted-foreground" />, pr.reviewDecision ? readableStatus(pr.reviewDecision) : "No review decision", () => go("activity"))}
              {row(unresolved ? <MessageSquare className="text-status-active" /> : <Check className="text-diff-added" />, unresolved ? `${unresolved} unresolved ${unresolved === 1 ? "thread" : "threads"}` : "No unresolved threads", () => go("threads"))}
              {row(conflicting ? <GitMerge className="text-destructive" /> : pr.mergeable === "MERGEABLE" ? <Check className="text-diff-added" /> : <Info className="text-muted-foreground" />,
                conflicting ? `Merge conflicts with ${pr.baseRefName}` : pr.mergeable === "MERGEABLE" ? "No merge conflicts" : "Merge conflicts unknown", undefined,
                conflicting ? <>{draftButton("conflicts", () => conflictDraftBlock(pr))}{addedStatus("conflicts")}</> : null)}
              {below && !below.isMerged ? row(<Layers className="text-status-active" />, `${below.pr ? `#${below.pr.number}` : below.name} below in the stack is not merged`) : null}
              <div className="my-1 border-t" />
              {tourRow()}
              {mergeReason && open ? <p className="pt-1 text-muted-foreground">{mergeReason}</p> : null}
            </AccordionContent>
          </AccordionItem>
        </Accordion>
        {open ? (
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
        ) : null}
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
            </div>
            <p className="truncate pl-6 font-mono text-xs text-muted-foreground">{pr.headRefName} → {pr.baseRefName} · {pr.author}</p>
          </header>
          <aside className="min-w-0 space-y-3 @3xl:col-start-2 @3xl:row-span-2 @3xl:row-start-1">
            {stackView && stack ? <PullRequestStack view={stackView} sessionId={stack.sessionId} changed={stack.changed ?? false} disabled={locked} onChange={stack.onChange} onOpen={stack.onOpen} /> : null}
            {summaryBox}
          </aside>
          <div className="min-w-0 space-y-3 @3xl:col-start-1">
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
                <TabsContent value="threads" className="pt-3">
                  {threads.length ? (
                    <Accordion
                      aria-label="Review threads"
                      multiple
                      value={threads.filter(thread => openThreads[thread.id] ?? !thread.isResolved).map(thread => thread.id)}
                      onValueChange={(value: string[]) => setOpenThreads(Object.fromEntries(threads.map(thread => [thread.id, value.includes(thread.id)])))}
                    >
                      {threads.map(thread => {
                        const place = `${thread.path}${thread.line === null ? "" : ` line ${thread.line}`}`;
                        return (
                          <AccordionItem key={thread.id} value={thread.id} className="border-b last:border-b-0">
                            <AccordionTrigger className="min-w-0 gap-3 py-1.5 text-left font-mono text-xs font-normal">
                              <span className="min-w-0 break-all">{place}</span>
                              <span className="shrink-0 font-sans text-muted-foreground">{thread.pending ? "Pending" : thread.isResolved ? "Resolved" : "Unresolved"}{thread.isOutdated ? " · Outdated" : ""}</span>
                            </AccordionTrigger>
                            <AccordionContent className="space-y-3">
                              {thread.diffHunk ? <pre className="max-h-64 overflow-auto rounded-md bg-muted p-2 text-xs" aria-label="Diff context"><code>{thread.diffHunk}</code></pre> : null}
                              {thread.comments.map(entry)}
                              {threadActions(thread, place)}
                            </AccordionContent>
                          </AccordionItem>
                        );
                      })}
                    </Accordion>
                  ) : <p className="text-muted-foreground">No review threads.</p>}
                </TabsContent>
                <TabsContent value="files" className="space-y-2 pt-3">
                  {!files ? <p>Reading changes…</p>
                    : "error" in files ? <p role="status" className="text-muted-foreground">{files.error}</p>
                    : !files.files.length ? <p>No changed files.</p>
                    : <ChangedFiles files={files.files} target={excerpt} readDiff={(path) => connection.command<GitDiff>({ type: "pull_request_diff", ...target, pr: ref, path })} />}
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
                <article className="min-w-0 space-y-2 rounded-md border p-3">
                  <div className="text-xs text-muted-foreground"><strong>{pr.author}</strong> opened this pull request</div>
                  {pr.body ? markdown(pr.body) : <p className="text-muted-foreground">No description.</p>}
                </article>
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
      {pr && confirm ? (
        <form aria-label={confirm.action === "merge" ? "Confirm merge" : "Confirm rebase"} className="space-y-3 rounded-md border p-3" onSubmit={(event) => {
          event.preventDefault();
          if (locked) return;
          setConfirm(undefined);
          void write({ type: "change_pull_request", ...target, action: confirm.action, input: confirm.input }, confirm.action === "merge" ? "Pull request merged." : "Branch rebased locally. Nothing was pushed.");
        }}>
          <p>{confirm.action === "merge" ? `${methodLabels[confirm.input.method!]}: merge #${pr.number} into ${confirm.input.baseBranch} on GitHub?` : `Rebase only ${pr.headRefName} locally onto the latest ${confirm.input.baseBranch}. No push or stack rebase. Requires a clean Scope. Conflicts abort the rebase.`}</p>
          {confirm.action === "merge" && confirm.input.method ? (
            <div className="flex flex-wrap items-center gap-2">
              <span>Merge method</span>
              <Select value={confirm.input.method} disabled={locked} onValueChange={(method: MergeMethod | null) => { if (method) setConfirm({ ...confirm, input: { ...confirm.input, method } }); }}>
                <SelectTrigger size="sm" aria-label="Merge method"><SelectValue>{methodLabels[confirm.input.method]}</SelectValue></SelectTrigger>
                <SelectContent>{pr.mergeMethods.map(method => <SelectItem key={method} value={method}>{methodLabels[method]}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={locked} onClick={() => setConfirm(undefined)}>Cancel</Button>
            <Button type="submit" size="sm" disabled={locked}>{confirm.action === "merge" ? "Confirm merge" : "Confirm rebase"}</Button>
          </div>
        </form>
      ) : null}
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
