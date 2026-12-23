import type { CheckStatus } from "./git.ts";
export type MergeMethod = "MERGE" | "SQUASH" | "REBASE";
export type PullRequestActionInput = { pr: PullRequestRef; headOid: string; baseBranch: string; method?: MergeMethod };
export type PullRequestRef = { repo: string; number: number; id: string };
export type PullRequestComment = {
  id: string;
  author: string;
  body: string;
  url: string;
  createdAt: string;
};
export type PullRequestReview = PullRequestComment & { state: string };
export type PullRequestThread = {
  id: string;
  path: string;
  line: number | null;
  isOutdated: boolean;
  isResolved: boolean;
  viewerCanReply: boolean;
  viewerCanResolve: boolean;
  viewerCanUnresolve: boolean;
  diffHunk: string;
  side: DiffSide;
  /** In the viewer's Pending Review: only the viewer sees it until the review is submitted. */
  pending: boolean;
  comments: PullRequestComment[];
};
export type DiffSide = "LEFT" | "RIGHT";
export type PullRequestCheck = { name: string; status: string; url: string; runId?: number; jobId?: number };
export type PullRequestDetails = PullRequestRef & {
  url: string;
  title: string;
  body: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  isDraft: boolean;
  reviewDecision: string | null;
  updatedAt: string;
  closedAt: string | null;
  author: string;
  headRefName: string;
  headRepository?: string;
  headRefOid: string;
  baseRefName: string;
  mergeable: string;
  mergeStateStatus: string;
  viewerCanComment: boolean;
  mergeMethods: MergeMethod[];
  checks: PullRequestCheck[];
  checksState: CheckStatus;
  checksCompleted: number;
  comments: PullRequestComment[];
  reviews: PullRequestReview[];
  threads: PullRequestThread[];
  pendingReviewId: string | null;
};
export type PullRequestCommentInput = { pr: PullRequestRef; body: string; threadId?: string };
/** A comment on one diff line, added to the viewer's Pending Review. */
export type PullRequestLineCommentInput = { pr: PullRequestRef; path: string; line: number; side: DiffSide; body: string };
export type PullRequestThreadInput = { pr: PullRequestRef; threadId: string; resolved: boolean };
export type PullRequestEditInput = { pr: PullRequestRef; title: string; body: string };
export type PullRequestDraftInput = { pr: PullRequestRef; draft: boolean };
export type PullRequestRerunInput = { pr: PullRequestRef; runId: number };
export type PullRequestCheckLog = { text: string; truncated: boolean };
/** Where a Pull Request is read: the branch of an Agent Session's Scope, or a number in a Project. */
export type PullRequestTarget = { sessionId: string; project?: never } | { project: string; sessionId?: never };
export type PullRequestListState = "open" | "closed";
export type PullRequestListItem = PullRequestRef & {
  title: string;
  author: string;
  mine: boolean;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  updatedAt: string;
  checks: CheckStatus;
  /** Without the verdict of a reviewer who is asked again: that reviewer acts next, not the author. */
  reviewDecision: "APPROVED" | "CHANGES_REQUESTED" | null;
  reviewRequested: boolean;
  /** Who is asked for a Review and has not answered. */
  reviewers: string[];
  /** Absent when it is the default branch. */
  baseBranch?: string;
  additions: number;
  deletions: number;
};
export type ReviewEvent = "APPROVE" | "REQUEST_CHANGES" | "COMMENT";
export type PullRequestReviewInput = { pr: PullRequestRef; event: ReviewEvent; body: string };
