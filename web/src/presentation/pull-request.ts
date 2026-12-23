import type { DiffHunk, DiffLine, PullRequestSummary, TourView } from "../../../src/protocol/git.ts";
import { numberedDiff } from "../../../src/client/diff.ts";
import type { SessionSummary } from "../../../src/protocol/commands.ts";
import type { DiffSide, MergeMethod, PullRequestCheck, PullRequestCheckLog, PullRequestDetails, PullRequestListItem, PullRequestRef, PullRequestThread } from "../../../src/protocol/pull-request.ts";
import { stackMergeBlock, type StackView } from "../../../src/protocol/stack.ts";

export const methodLabels: Record<MergeMethod, string> = { MERGE: "Merge commit", SQUASH: "Squash and merge", REBASE: "Rebase and merge" };

export function safePullRequestUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch { return undefined; }
}

export function readableStatus(value: string): string {
  const text = value.toLowerCase().replaceAll("_", " ");
  return text ? text[0]!.toUpperCase() + text.slice(1) : "Unknown";
}

type Outcome = "failed" | "pending" | "passed" | "unknown";
const outcomes: Record<string, Outcome> = Object.fromEntries([
  ...["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE"].map(status => [status, "failed"]),
  ...["PENDING", "QUEUED", "IN_PROGRESS", "WAITING", "REQUESTED", "EXPECTED"].map(status => [status, "pending"]),
  ...["SUCCESS", "NEUTRAL", "SKIPPED"].map(status => [status, "passed"]),
]);
const outcome = (check: PullRequestCheck): Outcome => outcomes[check.status.toUpperCase()] ?? "unknown";
export const failedCheck = (check: PullRequestCheck): boolean => outcome(check) === "failed";
const order: Outcome[] = ["failed", "pending", "passed", "unknown"];

export function checksSummary(checks: PullRequestCheck[]): string {
  if (!checks.length) return "No checks reported.";
  const count = (value: Outcome) => checks.filter(check => outcome(check) === value).length;
  return [`${count("passed")} passed`, `${count("failed")} failed`, `${count("pending")} pending`, ...(count("unknown") ? [`${count("unknown")} unknown`] : [])].join(" · ");
}

export function matchesSummary(pr: Pick<PullRequestDetails, "number" | "updatedAt" | "state" | "isDraft" | "reviewDecision" | "threads" | "checksState" | "checksCompleted">, summary: PullRequestSummary | undefined): boolean {
  return pr.number === summary?.number && pr.updatedAt === summary.updatedAt && pr.state === summary.state && pr.isDraft === summary.isDraft
    && pr.reviewDecision === summary.reviewDecision && pr.threads.filter(thread => !thread.isResolved).length === summary.unresolvedThreads
    && pr.checksState === summary.checks && pr.checksCompleted === summary.checksCompleted;
}

export function orderedChecks(checks: PullRequestCheck[]): PullRequestCheck[] {
  return [...checks].sort((a, b) => order.indexOf(outcome(a)) - order.indexOf(outcome(b)));
}

export function failedRuns(checks: PullRequestCheck[]): { runId: number; names: string[] }[] {
  const runs = new Map<number, string[]>();
  for (const check of checks) {
    if (check.runId === undefined || !failedCheck(check)) continue;
    runs.set(check.runId, [...runs.get(check.runId) ?? [], check.name]);
  }
  return [...runs].map(([runId, names]) => ({ runId, names }));
}

function fenced(text: string, info: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map(run => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${info}\n${text}\n${fence}`;
}

function quoted(text: string): string {
  return text.split("\n").map(line => line ? `> ${line}` : ">").join("\n");
}

export function threadDraftBlock(thread: PullRequestThread): string {
  const lead = `Review thread on ${thread.path}${thread.line === null ? "" : ` line ${thread.line}`}:${thread.isOutdated ? "\nThis thread is outdated." : ""}`;
  return [lead, ...(thread.diffHunk ? [fenced(thread.diffHunk, "diff")] : []), ...thread.comments.map(comment => `Comment by ${comment.author}:\n${quoted(comment.body)}`)].join("\n\n");
}

export function checkDraftBlock(check: PullRequestCheck, log?: PullRequestCheckLog): string {
  const lead = `Failed check: ${check.name}${check.url ? `\nURL: ${check.url}` : ""}`;
  return log ? `${lead}\n\n${log.truncated ? "Part of the job log" : "Job log"}:\n${fenced(log.text, "text")}` : lead;
}

export function mergeUnavailable(pr: Pick<PullRequestDetails, "isDraft" | "mergeMethods">): string | undefined {
  if (pr.isDraft) return "Merge is not available for a draft. Mark the pull request ready for review first.";
  if (pr.mergeMethods.length === 0) return "You cannot merge this Pull Request in this repository.";
  return undefined;
}

export function pullRequestNumber(text: string): number | undefined {
  const match = /^\s*#?(\d+)\s*$/.exec(text) ?? /^\s*https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/(\d+)(?:[/?#].*)?\s*$/.exec(text);
  const number = Number(match?.[1]);
  return number > 0 ? number : undefined;
}

export type ReviewGroup = "Needs my review" | "Changes requested" | "Approved" | "Waiting for review" | "Other";
const reviewGroupOrder: ReviewGroup[] = ["Needs my review", "Changes requested", "Approved", "Waiting for review", "Other"];

function reviewGroup(item: PullRequestListItem): ReviewGroup {
  if (item.reviewRequested) return "Needs my review";
  if (!item.mine) return "Other";
  if (item.reviewDecision) return item.reviewDecision === "APPROVED" ? "Approved" : "Changes requested";
  return item.reviewers.length ? "Waiting for review" : "Other";
}

/** Pull Requests by who acts next, without empty groups. Undefined when none of them has Review activity. */
export function reviewGroups(items: PullRequestListItem[]): { name: ReviewGroup; items: PullRequestListItem[] }[] | undefined {
  const groups = reviewGroupOrder.map(name => ({ name, items: items.filter(item => reviewGroup(item) === name) })).filter(group => group.items.length);
  return groups.some(group => group.name !== "Other") ? groups : undefined;
}

/** The Agent Session of a Pull Request that was active last. */
export function pullRequestSession(sessions: readonly SessionSummary[], pr: Pick<PullRequestRef, "repo" | "number">): SessionSummary | undefined {
  const url = `https://github.com/${pr.repo}/pull/`.toLowerCase();
  return sessions
    .filter(({ git }) => git?.pr?.number === pr.number && git.pr.url.toLowerCase().startsWith(url))
    .reduce<SessionSummary | undefined>((newest, session) => newest && newest.restingAt >= session.restingAt ? newest : session, undefined);
}

export type LinePlace = { side: DiffSide; line: number };

/** Where a review comment on a diff line goes: the old side for a removed line, else the new side. */
export function linePlace(line: DiffLine): LinePlace | undefined {
  if (line.kind === "removed") return line.old === undefined ? undefined : { side: "LEFT", line: line.old };
  return line.new === undefined ? undefined : { side: "RIGHT", line: line.new };
}

export const lineKey = (path: string, place: LinePlace): string => `${path}\0${place.side}\0${place.line}`;

/** Open threads by the line they are on. Resolved threads stay in the Threads tab. */
export function threadsByLine(threads: PullRequestThread[]): Map<string, PullRequestThread[]> {
  const found = new Map<string, PullRequestThread[]>();
  for (const thread of threads) {
    if (thread.isResolved || thread.line === null) continue;
    const key = lineKey(thread.path, { side: thread.side, line: thread.line });
    found.set(key, [...found.get(key) ?? [], thread]);
  }
  return found;
}

export function lineDraftBlock(path: string, place: LinePlace, text: string): string {
  return `${path} ${place.side === "LEFT" ? "old" : "new"} line ${place.line}:\n\n${fenced(text, "diff")}`;
}

type Span = { from: number; to: number; source: string };
export type DraftReference = Span & (
  | { kind: "line"; path: string; side: "old" | "new"; line: number; diff: string }
  | { kind: "thread"; path: string; line?: number; outdated: boolean; diff?: string; comments: { author: string; body: string }[] }
  | { kind: "check"; name: string; url?: string; log?: PullRequestCheckLog }
  | { kind: "conflict"; number: number; head: string; base: string }
);

const FENCE = (info: string, group: number) => `(\`{3,})${info}\\n([\\s\\S]*?)\\n\\${group}`;
const LINE_BLOCK = new RegExp(`^(.+) (old|new) line (\\d+):\\n\\n${FENCE("diff", 4)}$`, "gm");
const THREAD_BLOCK = new RegExp(`^Review thread on (.+?)(?: line (\\d+))?:(\\nThis thread is outdated\\.)?(?:\\n\\n${FENCE("diff", 4)})?((?:\\n\\nComment by .+:\\n>.*(?:\\n>.*)*)*)$`, "gm");
const CHECK_BLOCK = new RegExp(`^Failed check: (.+)(?:\\nURL: (.+))?(?:\\n\\n(Job log|Part of the job log):\\n${FENCE("text", 4)})?$`, "gm");
const CONFLICT_BLOCK = /^Pull request #(\d+) \((.+)\) has merge conflicts with (.+)\. Bring in \3 and resolve them\.$/gm;

function unquoted(text: string): string {
  return text.split("\n").map(line => line.slice(2)).join("\n");
}

function comments(text: string): { author: string; body: string }[] {
  return [...text.matchAll(/\n\nComment by (.+):\n(>.*(?:\n>.*)*)/g)].map(([, author, body]) => ({ author: author!, body: unquoted(body!) }));
}

/** Reads back the blocks `lineDraftBlock`, `threadDraftBlock`, `checkDraftBlock` and `conflictDraftBlock` write. */
export function draftReferences(text: string): DraftReference[] {
  const span = (match: RegExpMatchArray): Span => ({ from: match.index!, to: match.index! + match[0].length, source: match[0] });
  return [
    ...[...text.matchAll(LINE_BLOCK)].map(match => ({ ...span(match), kind: "line" as const, path: match[1]!, side: match[2] as "old" | "new", line: Number(match[3]), diff: match[5]! })),
    ...[...text.matchAll(THREAD_BLOCK)].filter(match => match[5] !== undefined || match[6]).map(match => ({
      ...span(match), kind: "thread" as const, path: match[1]!, outdated: match[3] !== undefined, comments: comments(match[6]!),
      ...(match[2] ? { line: Number(match[2]) } : {}), ...(match[5] === undefined ? {} : { diff: match[5] }),
    })),
    ...[...text.matchAll(CHECK_BLOCK)].filter(match => match[2] || match[3]).map(match => ({
      ...span(match), kind: "check" as const, name: match[1]!,
      ...(match[2] ? { url: match[2] } : {}), ...(match[3] ? { log: { text: match[5]!, truncated: match[3] !== "Job log" } } : {}),
    })),
    ...[...text.matchAll(CONFLICT_BLOCK)].map(match => ({ ...span(match), kind: "conflict" as const, number: Number(match[1]), head: match[2]!, base: match[3]! })),
  ].sort((a, b) => a.from - b.from);
}

export function conflictDraftBlock(pr: Pick<PullRequestDetails, "number" | "headRefName" | "baseRefName">): string {
  return `Pull request #${pr.number} (${pr.headRefName}) has merge conflicts with ${pr.baseRefName}. Bring in ${pr.baseRefName} and resolve them.`;
}

/** The last lines of a thread's diff hunk. GitHub ends the hunk at the commented line. */
export function threadContext(diffHunk: string, count = 4): DiffHunk[] {
  const hunk = numberedDiff(diffHunk).hunks.at(-1);
  return hunk ? [{ ...hunk, lines: hunk.lines.filter(line => line.old !== undefined || line.new !== undefined).slice(-count) }] : [];
}

export const tourStale = (view: TourView | undefined, head: string): boolean => view?.state === "done" && view.head !== head;

/** Every branch of the Stack can merge: each open one has an open, ready pull request whose checks do not fail or wait. */
export const stackNotSettled = "The stack is not fully merged yet, so the Agent Session was not settled. Settle it when the merge finishes.";

export function stackMerged(view: StackView | undefined): boolean {
  return Boolean(view?.branches.every(branch => branch.isMerged));
}

export function stackMergeable(view: StackView): boolean {
  return !stackMergeBlock(view) && view.branches.every(branch => branch.isMerged || !branch.pr?.checks || branch.pr.checks === "passing" || branch.pr.checks === "none");
}
