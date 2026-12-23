/**
 * Git, as it crosses the wire.
 *
 * In the protocol rather than beside `src/daemon/git.ts` because both ends need the same shape: the
 * Session Host reports a Branch on every SessionSummary and answers `/api/branches` with a
 * BranchList, and both front-ends render them. `src/daemon/git.ts` owns how git is *asked*; this
 * file owns only what the answers look like.
 *
 * Nothing here describes an operation. A switch is a Command and a worktree is a field on `create`,
 * because both are things done to one Agent Session and the command door already carries those.
 */

export type Branch = {
  /** The branch name, or the abbreviated commit when HEAD is detached. What a client shows. */
  name: string;
  /**
   * Set when `name` is a commit rather than a branch.
   *
   * A detached HEAD is a real state someone can leave a checkout in, and reporting it as a branch
   * called `HEAD` would be a lie a client would then offer to switch away from — so the state is
   * named rather than flattened into the common case.
   */
  detached?: true;
};

export type BranchList = {
  /** Echoed back, so a client can discard an answer to a Scope its reader has moved on from. */
  scope: string;
  /**
   * Whether the Scope is a git repository.
   *
   * Required rather than `repository?: true`, because three states have to stay distinguishable —
   * not a repository, a repository with no commits, and a repository on a branch — and an absent
   * optional would collapse the first two into "no branches". A Project need not be a repository at
   * all (ADR 0011), so this is an ordinary answer rather than an error.
   */
  repository: boolean;
  /** Local branches, most recently committed first. Empty in a repository with no commits yet. */
  branches: string[];
  /**
   * Where the Scope sits now, so a client can mark it. Absent only when the Scope is not a
   * repository — a repository with no commits still reports the unborn branch it is on, because a
   * new checkout is empty rather than broken.
   */
  head?: Branch;
  /** Set when the list was cut short, the same courtesy `DirectoryMatches` extends. */
  truncated?: true;
};

export type GitFile = { path: string; status: string; added?: number; removed?: number };
export type ChangesView = "uncommitted" | "branch";
export type CommitRange = { base: string; head: string };
export type GitChanges = { files: GitFile[]; commits: string[]; base?: string; fingerprint?: string; branch?: string; defaultBranch?: string; canRename?: boolean; range?: CommitRange };
export type GitDiff = { text: string } | { binary: true } | { tooLarge: true };
export type DiffLine = { kind: "added" | "removed" | "context"; text: string; old?: number; new?: number };
export type DiffHunk = { oldStart: number; oldCount: number; newStart: number; newCount: number; lines: DiffLine[] };
export type DiffExcerpt = { path: string; view: ChangesView; branch?: string; line: number; deleted: boolean; head: string; hunks: DiffHunk[] };
export type TourExcerpt = DiffExcerpt | { problem: string };

export type CheckStatus = "passing" | "failing" | "pending" | "none";

export type PullRequestSummary = {
  number: number;
  url: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  checks: CheckStatus;
  checksCompleted: number;
  reviewDecision: string | null;
  unresolvedThreads: number;
  updatedAt: string;
};

export type GitState = {
  revision: string;
  branch?: string;
  head?: string;
  defaultBranch?: string;
  changed: number;
  ahead: number;
  behind: number;
  upstream: boolean;
  github?: true;
  pr?: PullRequestSummary;
};

export type CommitInput = { fingerprint: string; paths: string[]; message: string; branch?: string };
export type PushState = { branch: string; head: string; remote?: string; replaced: string[] };
export type PushInput = { head: string; replace?: string };
export type PullRequestInput = { head: string; title: string; body: string; draft: boolean };
export type GitTextKind = "commit" | "pull_request" | "branch";
export type GitText = { message?: string; title?: string; body?: string; branch?: string };
export type TourView =
  | { state: "idle" }
  | { state: "running"; branch?: string; head?: string }
  | { state: "done"; text: string; branch: string; head: string; repo: string; excerpts: Record<string, TourExcerpt> }
  | { state: "failed"; problem: string; branch?: string; head?: string };
