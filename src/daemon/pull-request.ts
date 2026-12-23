import { api, connection, gh, page, type Connection, type Gh } from "./github.ts";
import { githubRepository, localRepository, mergeMethods, mergeSettingsFields, checks, completed, pullRequestByNumber, resolvePullRequest, resolveRepository, writers, type Counts, type MergeSettings, type ResolvedPullRequest } from "./repository.ts";
import { cleanStack } from "./stack.ts";
import { pushTarget, remoteHead } from "./push.ts";
import { localStack, stackParent } from "./stack-metadata.ts";
import type { CommitRange, PullRequestInput } from "../protocol/git.ts";
import { head, isRepository, run, GIT_READ_TIMEOUT_MS, GIT_WRITE_TIMEOUT_MS } from "./git.ts";
import type { MergeMethod, PullRequestActionInput, PullRequestCheck, PullRequestCheckLog, PullRequestComment, PullRequestCommentInput, PullRequestDetails, PullRequestDraftInput, PullRequestEditInput, PullRequestLineCommentInput, PullRequestListItem, PullRequestListState, PullRequestRef, PullRequestRerunInput, PullRequestReviewInput, PullRequestThread, PullRequestThreadInput, DiffSide } from "../protocol/pull-request.ts";

const commentFields = "id author{login} body url createdAt";
const threadFields = "id path line diffSide isOutdated isResolved viewerCanReply viewerCanResolve viewerCanUnresolve";
const threadCommentFields = `${commentFields} diffHunk state`;
const checkFields = "... on CheckRun{databaseId name status conclusion detailsUrl checkSuite{workflowRun{workflow{name}}}} ... on StatusContext{context state targetUrl}";
const detailsQuery = `query($id:ID!){node(id:$id){... on PullRequest{id number url title body state isDraft reviewDecision updatedAt closedAt author{login} headRefName headRefOid headRepository{id nameWithOwner} baseRefName mergeable mergeStateStatus locked repository{${mergeSettingsFields}} comments(first:100){nodes{${commentFields}} ${page}} reviews(first:100){nodes{${commentFields} state} ${page}} reviewThreads(first:100){nodes{${threadFields} comments(first:100){nodes{${threadCommentFields}} ${page}}} ${page}} commits(last:1){nodes{commit{statusCheckRollup{id state contexts(first:100){checkRunCountsByState{state count} statusContextCountsByState{state count} nodes{${checkFields}} ${page}}}}}}}}}`;

type Comment = Omit<PullRequestComment, "author"> & { author: { login: string } | null };
type ThreadNode = Omit<PullRequestThread, "comments" | "diffHunk" | "side" | "pending"> & { diffSide: DiffSide; comments: Connection<ThreadComment> };
type ThreadComment = Comment & { diffHunk: string; state: string };
type CheckNode = { databaseId?: number; name?: string; context?: string; status?: string; conclusion?: string | null; state?: string; detailsUrl?: string | null; targetUrl?: string | null; checkSuite?: { workflowRun: { workflow: { name: string } } | null } };
type DetailsNode = Omit<PullRequestDetails, "repo" | "author" | "headRepository" | "viewerCanComment" | "mergeMethods" | "checks" | "checksState" | "checksCompleted" | "comments" | "reviews" | "threads" | "pendingReviewId"> & {
  author: { login: string } | null;
  headRepository: { id: string; nameWithOwner: string } | null;
  locked: boolean;
  repository: MergeSettings;
  comments: Connection<Comment>;
  reviews: Connection<Comment & { state: string }>;
  reviewThreads: Connection<ThreadNode>;
  commits: { nodes: { commit: { statusCheckRollup: { id: string; state: string; contexts: Connection<CheckNode> & Counts } | null } }[] };
};

const comment = (value: Comment): PullRequestComment => ({ ...value, author: value.author?.login ?? "[deleted]" });

function check(node: CheckNode): PullRequestCheck {
  const url = node.detailsUrl || node.targetUrl || "";
  const ids = /^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/(\d+)\/job\/(\d+)/.exec(url);
  return { name: node.name || node.context || "Check", status: node.conclusion || node.state || node.status || "UNKNOWN", url, ...(ids ? { runId: Number(ids[1]), jobId: Number(ids[2]) } : {}) };
}

function latestChecks(nodes: CheckNode[]): CheckNode[] {
  const latest = new Map<string, CheckNode>();
  nodes.forEach((node, index) => {
    const key = node.databaseId === undefined ? `status:${index}` : `${node.checkSuite?.workflowRun?.workflow.name ?? ""}/${node.name}`;
    const kept = latest.get(key);
    if (!kept || kept.databaseId! < node.databaseId!) latest.set(key, node);
  });
  return [...latest.values()];
}

async function details(scope: string, ref: Pick<PullRequestRef, "repo" | "id">, github: Gh): Promise<{ pr: PullRequestDetails; headRepositoryId: string | undefined } | undefined> {
  const { id } = ref;
  const { node } = await api<{ node: DetailsNode | null }>(scope, github, detailsQuery, { id });
  if (!node) return undefined;
  const { author, headRepository, locked, repository, comments, reviews, reviewThreads, commits, ...fields } = node;
  const threads: PullRequestThread[] = [];
  for (const { comments: entries, diffSide, ...thread } of await connection(scope, github, reviewThreads, id, "PullRequest", "reviewThreads", `${threadFields} comments(first:100){nodes{${threadCommentFields}} ${page}}`)) {
    const all = await connection(scope, github, entries, thread.id, "PullRequestReviewThread", "comments", threadCommentFields);
    threads.push({ ...thread, diffHunk: all[0]?.diffHunk ?? "", side: diffSide, pending: all[0]?.state === "PENDING", comments: all.map(({ diffHunk: _, state: __, ...value }) => comment(value)) });
  }
  const allReviews = (await connection(scope, github, reviews, id, "PullRequest", "reviews", `${commentFields} state`)).map(value => ({ ...comment(value), state: value.state }));
  const rollup = commits.nodes[0]?.commit.statusCheckRollup;
  return { headRepositoryId: headRepository?.id, pr: {
    ...fields, repo: ref.repo, author: author?.login ?? "[deleted]", mergeMethods: mergeMethods(repository),
    ...(headRepository ? { headRepository: headRepository.nameWithOwner } : {}),
    viewerCanComment: !repository.isArchived && (!locked || writers.includes(repository.viewerPermission ?? "")),
    comments: (await connection(scope, github, comments, id, "PullRequest", "comments", commentFields)).map(comment),
    reviews: allReviews.filter(review => review.state !== "PENDING"),
    threads,
    pendingReviewId: allReviews.find(review => review.state === "PENDING")?.id ?? null,
    checks: rollup ? latestChecks(await connection(scope, github, rollup.contexts, rollup.id, "StatusCheckRollup", "contexts", checkFields)).map(check) : [],
    checksState: checks(rollup),
    checksCompleted: completed(rollup?.contexts),
  } };
}

export async function pullRequest(scope: string, known: PullRequestRef | undefined, github: Gh = gh): Promise<PullRequestDetails | null> {
  if (!isRepository(scope)) return null;
  const branch = await head(scope);
  if (!branch.ok) throw new Error(branch.failure.message);
  if (branch.value.detached || !(await localRepository(scope, branch.value.name))?.github) return null;
  const repository = await resolveRepository(scope, branch.value.name, github);
  if (known?.repo === repository.base.repo) {
    const read = await details(scope, known, github);
    if (read && read.pr.headRefName === branch.value.name && read.headRepositoryId === repository.head.id) return read.pr;
  }
  const resolved = await resolvePullRequest(scope, repository, branch.value.name, github);
  return resolved ? (await details(scope, resolved, github))?.pr ?? null : null;
}

export async function projectPullRequest(scope: string, number: number, github: Gh = gh): Promise<PullRequestDetails | null> {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("Invalid pull request number.");
  const repository = await resolveRepository(scope, undefined, github);
  const found = await pullRequestByNumber(scope, repository.base.repo, number, github);
  return found ? (await details(scope, found, github))?.pr ?? null : null;
}

type ListNode = Pick<PullRequestListItem, "id" | "number" | "title" | "state" | "isDraft" | "updatedAt" | "additions" | "deletions"> & {
  author: { login: string } | null;
  baseRefName: string;
  reviewDecision: string | null;
  reviewRequests: { nodes: { requestedReviewer: { login?: string } | null }[] };
  latestOpinionatedReviews: { nodes: { state: string; author: { login: string } | null }[] };
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] };
  repository?: { nameWithOwner: string };
};
const listFields = "id number title state isDraft updatedAt author{login} baseRefName additions deletions reviewDecision reviewRequests(first:100){nodes{requestedReviewer{... on Actor{login}}}} latestOpinionatedReviews(first:20){nodes{state author{login}}} commits(last:1){nodes{commit{statusCheckRollup{state}}}}";

/** GitHub reports no decision when the repository does not require Reviews, so the latest verdicts decide then. */
function reviewDecision({ reviewDecision, latestOpinionatedReviews }: ListNode, reviewers: string[]): PullRequestListItem["reviewDecision"] {
  const states = latestOpinionatedReviews.nodes.filter(review => !review.author || !reviewers.includes(review.author.login)).map(review => review.state);
  if (states.includes("CHANGES_REQUESTED")) return "CHANGES_REQUESTED";
  return reviewDecision === "APPROVED" || (!reviewDecision && states.includes("APPROVED")) ? "APPROVED" : null;
}

/** Open or closed Pull Requests of the base repository, or with `query`, all of them whose title matches. */
export async function listPullRequests(scope: string, github: Gh = gh, { query, state = "open" }: { query?: string; state?: PullRequestListState } = {}): Promise<PullRequestListItem[]> {
  const { repo, defaultBranch } = (await resolveRepository(scope, undefined, github)).base;
  const [owner, name] = repo.split("/");
  const item = (viewer: string) => (node: ListNode): PullRequestListItem => {
    const { author, baseRefName, reviewRequests, latestOpinionatedReviews: _reviews, commits, repository: _repository, ...fields } = node;
    const reviewers = reviewRequests.nodes.map(request => request.requestedReviewer?.login ?? "a team");
    return {
      ...fields, repo, author: author?.login ?? "[deleted]", mine: author?.login === viewer,
      checks: checks(commits.nodes[0]?.commit.statusCheckRollup),
      reviewDecision: reviewDecision(node, reviewers), reviewRequested: reviewers.includes(viewer), reviewers,
      ...(baseRefName === defaultBranch ? {} : { baseBranch: baseRefName }),
    };
  };
  if (query) {
    const data = await api<{ viewer: { login: string }; search: { nodes: (ListNode | Record<string, never>)[] } }>(scope, github,
      `query($q:String!){viewer{login} search(type:ISSUE,first:50,query:$q){nodes{... on PullRequest{${listFields} repository{nameWithOwner}}}}}`,
      { q: `repo:${repo} is:pr in:title sort:updated-desc ${query}` });
    return data.search.nodes.filter((node): node is ListNode => node.repository?.nameWithOwner.toLowerCase() === repo.toLowerCase()).map(item(data.viewer.login));
  }
  const data = await api<{ viewer: { login: string }; repository: { pullRequests: { nodes: ListNode[] } } }>(scope, github,
    `query($owner:String!,$name:String!){viewer{login} repository(owner:$owner,name:$name){pullRequests(states:${state === "open" ? "OPEN,first:100" : "[CLOSED,MERGED],first:50"},orderBy:{field:UPDATED_AT,direction:DESC}){nodes{${listFields}}}}}`,
    { owner: owner!, name: name! });
  return data.repository.pullRequests.nodes.map(item(data.viewer.login));
}

async function git(scope: string, args: string[]): Promise<string> {
  const result = await run(scope, args, GIT_WRITE_TIMEOUT_MS);
  if (!result.ok) throw new Error(result.failure.message);
  return result.value.trim();
}

export async function pullBranch(scope: string, branch: string): Promise<void> {
  await cleanStack(scope);
  const selected = await head(scope);
  if (!selected.ok || selected.value.detached || selected.value.name !== branch) throw new Error("The branch has changed. Refresh Git status before pulling.");
  await git(scope, ["pull", "--ff-only", "--no-rebase", "--no-autostash", "--no-squash"]);
}

export async function createPullRequest(scope: string, input: PullRequestInput, github: Gh = gh): Promise<string> {
  if (typeof input.title !== "string" || !input.title.trim() || typeof input.body !== "string") throw new Error("Enter a pull request title.");
  const { branch, head, repository } = await pushTarget(scope, github);
  if (head !== input.head) throw new Error("HEAD moved after the branch was read. Read it again.");
  if (await remoteHead(scope, repository.remote, branch) !== head) throw new Error(`Push the branch first. ${repository.remote} does not have the current HEAD of ${branch}.`);
  const existing = await resolvePullRequest(scope, repository, branch, github);
  if (existing?.state === "OPEN") throw new Error(`Pull request #${existing.number} is already open for ${branch}.`);
  const stack = await localStack(scope, branch);
  const base = stack ? stackParent(stack, branch) : repository.base.defaultBranch;
  const owner = repository.head.repo.split("/")[0];
  return (await github(scope, ["pr", "create", "--repo", repository.base.repo, "--head", `${owner}:${branch}`, "--base", base, "--title", input.title, "--body", input.body, ...(input.draft ? ["--draft"] : [])])).trim();
}

function validId(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9_+/=-]+$/.test(value) && value.length <= 256; }
function validate(ref: PullRequestRef | undefined): void {
  if (!ref || typeof ref.repo !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(ref.repo) || !Number.isSafeInteger(ref.number) || ref.number < 1 || !validId(ref.id)) throw new Error("Invalid pull request reference.");
}

export type Find = (scope: string, ref: PullRequestRef, github: Gh) => Promise<ResolvedPullRequest>;

export const projectTarget: Find = async (scope, ref, github) => {
  validate(ref);
  const repository = await resolveRepository(scope, undefined, github);
  const pr = ref.repo === repository.base.repo ? await pullRequestByNumber(scope, ref.repo, ref.number, github) : undefined;
  if (!pr || pr.id !== ref.id) throw new Error("The pull request has changed. Reload it before continuing.");
  return pr;
};

export async function remoteUrl(scope: string, repo: string): Promise<{ remote?: string; url: string }> {
  for (const remote of (await git(scope, ["remote"])).split("\n").filter(Boolean)) {
    const url = await git(scope, ["remote", "get-url", remote]);
    if (githubRepository(url)?.toLowerCase() === repo.toLowerCase()) return { remote, url };
  }
  return { url: `https://github.com/${repo}.git` };
}

export async function fetchBranch(scope: string, remote: string, branch: string): Promise<string> {
  await git(scope, ["check-ref-format", `refs/heads/${branch}`]);
  await git(scope, ["fetch", "--no-tags", remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`]);
  return await git(scope, ["rev-parse", `refs/remotes/${remote}/${branch}`]);
}

export async function dropUnchangedBranch(scope: string, branch: string, oid: string): Promise<void> {
  const current = await run(scope, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], GIT_READ_TIMEOUT_MS);
  if (current.ok && current.value.trim() === oid) await run(scope, ["branch", "-D", "--", branch], GIT_WRITE_TIMEOUT_MS);
}

const hasCommit = async (scope: string, oid: string) => (await run(scope, ["cat-file", "-e", `${oid}^{commit}`], GIT_READ_TIMEOUT_MS)).ok;

export async function pullRequestRange(scope: string, ref: PullRequestRef, github: Gh = gh): Promise<{ base: string; head: string; pr: ResolvedPullRequest }> {
  validate(ref);
  const pr = await projectTarget(scope, ref, github);
  if (!await hasCommit(scope, pr.headRefOid) || !await hasCommit(scope, pr.baseRefOid)) {
    await git(scope, ["check-ref-format", `refs/heads/${pr.baseBranch}`]);
    await git(scope, ["fetch", "--no-tags", "--no-write-fetch-head", (await remoteUrl(scope, pr.repo)).url, `refs/pull/${pr.number}/head`, `refs/heads/${pr.baseBranch}`]);
    if (!await hasCommit(scope, pr.headRefOid) || !await hasCommit(scope, pr.baseRefOid)) throw new Error("The pull request has changed. Reload it before continuing.");
  }
  return { base: pr.baseRefOid, head: pr.headRefOid, pr };
}

export async function pullRequestDiffRange(scope: string, ref: PullRequestRef, known: CommitRange | undefined, github: Gh = gh): Promise<CommitRange> {
  if (known === undefined) return pullRequestRange(scope, ref, github);
  validate(ref);
  if (![known?.base, known?.head].every(oid => typeof oid === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid))) throw new Error("Invalid commit range.");
  return await hasCommit(scope, known.base) && await hasCommit(scope, known.head) ? known : pullRequestRange(scope, ref, github);
}

async function target(scope: string, ref: PullRequestRef, github: Gh): Promise<ResolvedPullRequest & { branch: string }> {
  const selected = await head(scope);
  const branch = selected.ok && !selected.value.detached ? selected.value.name : undefined;
  const pr = branch === undefined ? undefined : await resolvePullRequest(scope, await resolveRepository(scope, branch, github), branch, github);
  if (!pr || pr.id !== ref.id || pr.number !== ref.number || pr.repo !== ref.repo) throw new Error("The branch's pull request has changed. Reload it before continuing.");
  return { ...pr, branch: branch! };
}

export async function changePullRequest(scope: string, action: "rebase" | "merge", input: PullRequestActionInput, github: Gh = gh, find: Find = target): Promise<void> {
  validate(input?.pr);
  if (action !== "rebase" && action !== "merge") throw new Error("Invalid pull request action.");
  if (!/^[0-9a-f]{40,64}$/.test(input.headOid) || typeof input.baseBranch !== "string") throw new Error("Invalid pull request action.");
  if (action === "merge" && !["MERGE", "SQUASH", "REBASE"].includes(input.method ?? "")) throw new Error("Invalid merge method.");
  if (action === "rebase" && find !== target) throw new Error("Rebase this pull request from an Agent Session on its branch.");
  if (action === "rebase") await cleanStack(scope);
  const pr: ResolvedPullRequest & { branch?: string } = await (action === "merge" ? find : target)(scope, input.pr, github);
  if (pr.state !== "OPEN" || pr.headRefOid !== input.headOid || pr.baseBranch !== input.baseBranch) throw new Error("The pull request has changed. Reload it before continuing.");
  if (action === "merge") {
    if (pr.isDraft) throw new Error("Mark the pull request ready for review before you merge it.");
    await github(scope, ["api", `repos/${pr.repo}/pulls/${pr.number}/merge-async`, "--method", "PUT", "-f", `sha=${input.headOid}`, "-f", `merge_method=${input.method!.toLowerCase()}`, "-f", "merge_action=direct_merge"]);
    return;
  }
  await git(scope, ["check-ref-format", `refs/heads/${pr.baseBranch}`]);
  const before = await git(scope, ["rev-parse", "HEAD"]);
  const baseUrl = (await remoteUrl(scope, pr.repo)).url;
  await git(scope, ["fetch", "--no-tags", baseUrl, `refs/heads/${pr.baseBranch}`]);
  const base = await git(scope, ["rev-parse", "FETCH_HEAD"]);
  const latest = await target(scope, input.pr, github);
  if (latest.state !== "OPEN" || latest.headRefOid !== input.headOid || latest.baseBranch !== input.baseBranch) throw new Error("The pull request has changed. Reload it before rebasing.");
  const branch = await head(scope);
  if (!branch.ok || branch.value.detached || branch.value.name !== pr.branch || await git(scope, ["rev-parse", "HEAD"]) !== before) throw new Error("The branch has changed. Reload it before rebasing.");
  await cleanStack(scope);
  const rebased = await run(scope, ["-c", "rebase.autoStash=false", "-c", "rebase.updateRefs=false", "rebase", base], GIT_WRITE_TIMEOUT_MS);
  if (!rebased.ok) {
    const aborted = await run(scope, ["rebase", "--abort"], GIT_WRITE_TIMEOUT_MS);
    throw new Error(`${rebased.failure.message}\n${aborted.ok ? "Rebase aborted. Local changes were not pushed." : `Rebase did not complete. Check Git status in the Shell; if a rebase remains, run git rebase --abort. ${aborted.failure.message}`}`);
  }
}

async function requireThread(scope: string, pr: ResolvedPullRequest, thread: string, github: Gh): Promise<void> {
  const data = await api<{ node: { pullRequest?: { id: string } } | null }>(scope, github, "query($thread:ID!){node(id:$thread){... on PullRequestReviewThread{pullRequest{id}}}}", { thread });
  if (data.node?.pullRequest?.id !== pr.id) throw new Error("This review thread is not on this pull request. Reload it before continuing.");
}

export async function commentPullRequest(scope: string, input: PullRequestCommentInput, github: Gh = gh, find: Find = target): Promise<void> {
  validate(input?.pr);
  if (typeof input.body !== "string" || !input.body.trim() || (input.threadId !== undefined && !validId(input.threadId))) throw new Error("Invalid comment input.");
  const pr = await find(scope, input.pr, github);
  if (input.threadId !== undefined) {
    await requireThread(scope, pr, input.threadId, github);
    await api(scope, github, "mutation($id:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){comment{id}}}", { id: input.threadId, body: input.body });
  } else await api(scope, github, "mutation($id:ID!,$body:String!){addComment(input:{subjectId:$id,body:$body}){commentEdge{node{id}}}}", { id: pr.id, body: input.body });
}

export async function resolvePullRequestThread(scope: string, input: PullRequestThreadInput, github: Gh = gh, find: Find = target): Promise<void> {
  validate(input?.pr);
  if (!validId(input.threadId) || typeof input.resolved !== "boolean") throw new Error("Invalid thread input.");
  await requireThread(scope, await find(scope, input.pr, github), input.threadId, github);
  const operation = input.resolved ? "resolveReviewThread" : "unresolveReviewThread";
  await api(scope, github, `mutation($id:ID!){${operation}(input:{threadId:$id}){thread{id}}}`, { id: input.threadId });
}

export async function editPullRequest(scope: string, input: PullRequestEditInput, github: Gh = gh, find: Find = target): Promise<void> {
  validate(input?.pr);
  if (typeof input.title !== "string" || !input.title.trim() || typeof input.body !== "string") throw new Error("Enter a pull request title.");
  const pr = await find(scope, input.pr, github);
  await api(scope, github, "mutation($id:ID!,$title:String!,$body:String!){updatePullRequest(input:{pullRequestId:$id,title:$title,body:$body}){pullRequest{id}}}", { id: pr.id, title: input.title, body: input.body });
}

export async function setPullRequestDraft(scope: string, input: PullRequestDraftInput, github: Gh = gh, find: Find = target): Promise<void> {
  validate(input?.pr);
  if (typeof input.draft !== "boolean") throw new Error("Invalid draft input.");
  const pr = await find(scope, input.pr, github);
  const operation = input.draft ? "convertPullRequestToDraft" : "markPullRequestReadyForReview";
  await api(scope, github, `mutation($id:ID!){${operation}(input:{pullRequestId:$id}){pullRequest{id}}}`, { id: pr.id });
}

export async function rerunPullRequestChecks(scope: string, input: PullRequestRerunInput, github: Gh = gh, find: Find = target): Promise<void> {
  validate(input?.pr);
  if (!Number.isSafeInteger(input.runId) || input.runId < 1) throw new Error("Invalid run ID.");
  const pr = await find(scope, input.pr, github);
  const run = JSON.parse(await github(scope, ["api", `repos/${pr.repo}/actions/runs/${input.runId}`])) as { head_sha?: string };
  if (run.head_sha !== pr.headRefOid) throw new Error("This run is not for the current head of the pull request. Reload it before you re-run checks.");
  await github(scope, ["run", "rerun", String(input.runId), "--failed", "--repo", pr.repo]);
}

const checkLogLines = 80;

export async function checkLog(scope: string, ref: PullRequestRef, jobId: number, github: Gh = gh, find: Find = target): Promise<PullRequestCheckLog | null> {
  validate(ref);
  if (!Number.isSafeInteger(jobId) || jobId < 1) throw new Error("Invalid job ID.");
  const pr = await find(scope, ref, github);
  const job = JSON.parse(await github(scope, ["api", `repos/${pr.repo}/actions/jobs/${jobId}`])) as { head_sha?: string };
  if (job.head_sha !== pr.headRefOid) throw new Error("This job is not for the current head of the pull request. Reload it before you add its log.");
  let log: string;
  try { log = await github(scope, ["api", `repos/${pr.repo}/actions/jobs/${jobId}/logs`, "--allow-escape-sequences"]); }
  catch { return null; }
  const lines = log.replace(/\s+$/, "").split(/\r\n?|\n/).map(line => line
    .replaceAll("\ufeff", "")
    .replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, "")
    .replace(/\u001b(?:\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\[[0-?]*[ -/]*[@-~]|[ -/]*[0-~])/g, "")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, ""));
  const end = lines.findLastIndex(line => line.startsWith("##[error]")) + 1 || lines.length;
  const start = Math.max(0, end - checkLogLines);
  return { text: lines.slice(start, end).join("\n"), truncated: start > 0 || end < lines.length };
}

const reviewEvents = ["APPROVE", "REQUEST_CHANGES", "COMMENT"];

/** The viewer's Pending Review: GitHub shows a PENDING review only to its author, and allows one per pull request. */
async function pendingReview(scope: string, pr: ResolvedPullRequest, github: Gh): Promise<string | undefined> {
  const data = await api<{ node: { reviews: { nodes: { id: string }[] } } | null }>(scope, github, "query($id:ID!){node(id:$id){... on PullRequest{reviews(first:1,states:PENDING){nodes{id}}}}}", { id: pr.id });
  return data.node?.reviews.nodes[0]?.id;
}

export async function submitReview(scope: string, input: PullRequestReviewInput, github: Gh = gh, find: Find = target): Promise<void> {
  validate(input?.pr);
  if (!reviewEvents.includes(input.event) || typeof input.body !== "string") throw new Error("Invalid review input.");
  const pr = await find(scope, input.pr, github);
  const pending = await pendingReview(scope, pr, github);
  if (!pending && input.event !== "APPROVE" && !input.body.trim()) throw new Error("Enter a comment for this review.");
  if (pending) await api(scope, github, "mutation($review:ID!,$event:PullRequestReviewEvent!,$body:String){submitPullRequestReview(input:{pullRequestReviewId:$review,event:$event,body:$body}){pullRequestReview{id}}}", { review: pending, event: input.event, body: input.body });
  else await api(scope, github, "mutation($id:ID!,$event:PullRequestReviewEvent!,$body:String){addPullRequestReview(input:{pullRequestId:$id,event:$event,body:$body}){pullRequestReview{id}}}", { id: pr.id, event: input.event, body: input.body });
}

export async function commentPullRequestLine(scope: string, input: PullRequestLineCommentInput, github: Gh = gh, find: Find = target): Promise<void> {
  validate(input?.pr);
  if (typeof input.path !== "string" || !input.path || !Number.isSafeInteger(input.line) || input.line < 1 || (input.side !== "LEFT" && input.side !== "RIGHT") || typeof input.body !== "string" || !input.body.trim()) throw new Error("Invalid line comment input.");
  const pr = await find(scope, input.pr, github);
  const review = await pendingReview(scope, pr, github) ?? (await api<{ addPullRequestReview: { pullRequestReview: { id: string } } }>(scope, github,
    "mutation($id:ID!,$head:GitObjectID!){addPullRequestReview(input:{pullRequestId:$id,commitOID:$head}){pullRequestReview{id}}}", { id: pr.id, head: pr.headRefOid })).addPullRequestReview.pullRequestReview.id;
  await api(scope, github, "mutation($review:ID!,$path:String!,$line:Int!,$side:DiffSide!,$body:String!){addPullRequestReviewThread(input:{pullRequestReviewId:$review,path:$path,line:$line,side:$side,body:$body,subjectType:LINE}){thread{id}}}",
    { review, path: input.path, line: input.line, side: input.side, body: input.body });
}

export async function discardPendingReview(scope: string, ref: PullRequestRef, github: Gh = gh, find: Find = target): Promise<void> {
  validate(ref);
  const pending = await pendingReview(scope, await find(scope, ref, github), github);
  if (!pending) throw new Error("There is no pending review. Reload the pull request.");
  await api(scope, github, "mutation($review:ID!){deletePullRequestReview(input:{pullRequestReviewId:$review}){pullRequestReview{id}}}", { review: pending });
}
