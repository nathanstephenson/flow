import { run, GIT_READ_TIMEOUT_MS, GIT_WRITE_TIMEOUT_MS } from "./git.ts";
import { api, gh, graphqlArguments, type Gh } from "./github.ts";
import type { CheckStatus, PullRequestSummary } from "../protocol/git.ts";
import type { MergeMethod, PullRequestRef } from "../protocol/pull-request.ts";

export type Repository = {
  remote: string;
  url: string;
  head: { repo: string; id: string };
  base: { repo: string; id: string; defaultBranch: string };
};
export type ResolvedPullRequest = PullRequestRef & PullRequestSummary & { title: string; baseBranch: string; headRefOid: string; baseRefOid: string; headRefName: string; headRepository: { id: string } | null };

type RepositoryView = { id?: string; defaultBranchRef?: { name: string } | null; isFork?: boolean; parent?: { name: string; owner: { login: string } } | null };
type Candidate = {
  id: string; number: number; url: string; title: string; baseRefName: string; headRefOid: string; baseRefOid: string; headRefName: string; state: PullRequestSummary["state"]; isDraft: boolean; reviewDecision: string | null;
  updatedAt: string; closedAt: string | null; headRepository: { id: string } | null;
  commits: { nodes: { commit: { statusCheckRollup: { state: string; contexts?: Counts } | null } }[] };
  reviewThreads: { nodes: { isResolved: boolean }[] };
};

export type Counts = { checkRunCountsByState: { state: string; count: number }[]; statusContextCountsByState: { state: string; count: number }[] };
const unfinished = ["IN_PROGRESS", "PENDING", "QUEUED", "WAITING", "REQUESTED", "EXPECTED"];

export function completed(counts: Counts | undefined): number {
  return [...counts?.checkRunCountsByState ?? [], ...counts?.statusContextCountsByState ?? []].filter(entry => !unfinished.includes(entry.state)).reduce((sum, entry) => sum + entry.count, 0);
}

type Identity = Pick<Repository, "head" | "base">;

const IDENTITY_MS = 10 * 60_000;
const identities = new Map<string, { identity: Identity; readAt: number }>();
const lookups = new Map<string, Promise<Identity>>();

export async function git(scope: string, args: string[], write = false): Promise<string> {
  const result = await run(scope, args, write ? GIT_WRITE_TIMEOUT_MS : GIT_READ_TIMEOUT_MS);
  if (!result.ok) {
    if (result.failure.message.includes("ENOENT")) throw new Error("Git is missing. Install git on the Session Host.");
    throw new Error(`Git ${result.failure.attempted} failed: ${result.failure.message}`);
  }
  return result.value;
}

async function config(scope: string, key: string): Promise<string | undefined> {
  const result = await run(scope, ["config", "--get", key], GIT_READ_TIMEOUT_MS);
  const value = result.ok ? result.value.trim() : "";
  return value && value !== "." ? value : undefined;
}

async function pushRemote(scope: string, branch: string | undefined): Promise<string | undefined> {
  const remotes = (await git(scope, ["remote"])).trim().split("\n").filter(Boolean);
  if (remotes.length === 0) return undefined;
  const keys = branch ? [`branch.${branch}.pushRemote`, "remote.pushDefault", `branch.${branch}.remote`] : ["remote.pushDefault"];
  for (const key of keys) {
    const configured = await config(scope, key);
    if (configured) return configured;
  }
  if (remotes.includes("origin")) return "origin";
  if (remotes.length === 1) return remotes[0]!;
  throw new Error("Cannot identify the push remote for this branch. Set branch.<name>.pushRemote or remote.pushDefault.");
}

async function view(scope: string, repo: string, github: Gh): Promise<RepositoryView & { id: string; defaultBranch: string }> {
  const info = JSON.parse(await github(scope, ["repo", "view", repo, "--json", "id,defaultBranchRef,isFork,parent"])) as RepositoryView;
  if (!info.id) throw new Error(`GitHub did not return the ID of ${repo}.`);
  if (!info.defaultBranchRef?.name) throw new Error(`GitHub has no default branch for ${repo}. Create it first.`);
  return { ...info, id: info.id, defaultBranch: info.defaultBranchRef.name };
}

export function githubRepository(url: string): string | undefined {
  return /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(url)?.[1];
}

export type LocalRepository = { remote: string; github: boolean; defaultBranches: string[] };

export async function localRepository(scope: string, branch: string | undefined): Promise<LocalRepository | undefined> {
  const remote = await pushRemote(scope, branch);
  if (!remote) return undefined;
  const url = (await git(scope, ["remote", "get-url", "--push", remote])).trim();
  const repo = githubRepository(url);
  const cached = repo && identities.get(repo)?.identity.base.defaultBranch;
  const head = await run(scope, ["symbolic-ref", "--quiet", "--short", `refs/remotes/${remote}/HEAD`], GIT_READ_TIMEOUT_MS);
  const local = head.ok ? head.value.trim().slice(remote.length + 1) : undefined;
  return { remote, github: repo !== undefined, defaultBranches: [...new Set([cached, local].filter((name): name is string => Boolean(name)))] };
}

export async function pushRepository(scope: string, branch: string | undefined): Promise<{ remote: string; url: string; repo: string }> {
  const remote = await pushRemote(scope, branch);
  if (!remote) throw new Error("No remote is configured. Add a GitHub remote.");
  const url = (await git(scope, ["remote", "get-url", "--push", remote])).trim();
  const repo = githubRepository(url);
  if (!repo) throw new Error("This remote is not a supported github.com repository URL.");
  return { remote, url, repo };
}

async function lookUp(scope: string, repo: string, github: Gh): Promise<Identity> {
  await github(scope, ["auth", "status", "--hostname", "github.com"]);
  const head = await view(scope, repo, github);
  const parent = head.isFork && head.parent ? `${head.parent.owner.login}/${head.parent.name}` : undefined;
  const base = parent ? await view(scope, parent, github) : head;
  const identity = { head: { repo, id: head.id }, base: { repo: parent ?? repo, id: base.id, defaultBranch: base.defaultBranch } };
  identities.set(repo, { identity, readAt: Date.now() });
  return identity;
}

export async function identify(scope: string, repo: string, github: Gh): Promise<Identity> {
  const known = identities.get(repo);
  if (known && Date.now() - known.readAt < IDENTITY_MS) return known.identity;
  let lookup = lookups.get(repo);
  if (!lookup) {
    lookup = lookUp(scope, repo, github).finally(() => lookups.delete(repo));
    lookups.set(repo, lookup);
  }
  return known ? lookup.catch(() => known.identity) : lookup;
}

export async function resolveRepository(scope: string, branch: string | undefined, github: Gh = gh): Promise<Repository> {
  const { remote, url, repo } = await pushRepository(scope, branch);
  return { remote, url, ...await identify(scope, repo, github) };
}

export function checks(rollup: { state: string } | null | undefined): CheckStatus {
  if (!rollup) return "none";
  if (rollup.state === "SUCCESS") return "passing";
  if (rollup.state === "FAILURE" || rollup.state === "ERROR") return "failing";
  return "pending";
}

const candidateFields = "id number url title baseRefName headRefOid baseRefOid headRefName state isDraft reviewDecision updatedAt closedAt headRepository{id} commits(last:1){nodes{commit{statusCheckRollup{state contexts(first:0){checkRunCountsByState{state count} statusContextCountsByState{state count}}}}}} reviewThreads(first:100){nodes{isResolved}}";

function resolved(repo: string, pr: Candidate): ResolvedPullRequest {
  return {
    repo, id: pr.id, number: pr.number, url: pr.url, title: pr.title, baseBranch: pr.baseRefName, headRefOid: pr.headRefOid, baseRefOid: pr.baseRefOid, headRefName: pr.headRefName, headRepository: pr.headRepository, state: pr.state, isDraft: pr.isDraft,
    checks: checks(pr.commits.nodes[0]?.commit.statusCheckRollup), checksCompleted: completed(pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts), reviewDecision: pr.reviewDecision,
    unresolvedThreads: pr.reviewThreads.nodes.filter(thread => !thread.isResolved).length, updatedAt: pr.updatedAt,
  };
}

type Candidates = { pullRequests: { nodes: Candidate[] } };

const candidates = (branch: string) => `pullRequests(headRefName:$${branch},first:100,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{${candidateFields}}}`;

function choose(repository: Identity, { pullRequests }: Candidates): ResolvedPullRequest | undefined {
  const matches = pullRequests.nodes.filter(pr => pr.headRepository?.id === repository.head.id);
  matches.sort((a, b) => Number(b.state === "OPEN") - Number(a.state === "OPEN") || (b.closedAt ?? b.updatedAt).localeCompare(a.closedAt ?? a.updatedAt));
  return matches[0] && resolved(repository.base.repo, matches[0]);
}

export async function resolvePullRequest(scope: string, repository: Repository, branch: string, github: Gh = gh): Promise<ResolvedPullRequest | undefined> {
  const [owner, name] = repository.base.repo.split("/");
  const data = await api<{ repository: Candidates }>(scope, github,
    `query($owner:String!,$name:String!,$branch:String!){repository(owner:$owner,name:$name){${candidates("branch")}}}`,
    { owner: owner!, name: name!, branch });
  return choose(repository, data.repository);
}

/** One entry for each branch, in order: `undefined` when GitHub did not answer for that branch. */
export async function resolvePullRequests(scope: string, repository: Identity, branches: string[], github: Gh): Promise<({ pr: ResolvedPullRequest | undefined } | undefined)[]> {
  const [owner, name] = repository.base.repo.split("/");
  const aliases = branches.map((_, index) => `b${index}`);
  const query = `query($owner:String!,$name:String!,${aliases.map(alias => `$${alias}:String!`).join(",")}){${aliases.map(alias => `${alias}:repository(owner:$owner,name:$name){${candidates(alias)}}`).join(" ")}}`;
  const variables = Object.fromEntries(branches.map((branch, index) => [`b${index}`, branch]));
  const output = await github(scope, graphqlArguments(query, { owner: owner!, name: name!, ...variables })).catch((error: { stdout?: string }) => {
    if (!error.stdout) throw error;
    return error.stdout;
  });
  const { data, errors = [] } = JSON.parse(output) as { data?: Record<string, Candidates | null> | null; errors?: { path?: (string | number)[] }[] };
  return aliases.map(alias => {
    const found = data?.[alias];
    return found && !errors.some(error => !error.path || error.path[0] === alias) ? { pr: choose(repository, found) } : undefined;
  });
}

export async function pullRequestByNumber(scope: string, repo: string, number: number, github: Gh = gh): Promise<ResolvedPullRequest | undefined> {
  const [owner, name] = repo.split("/");
  const data = await api<{ repository: { pullRequest: Candidate | null } }>(scope, github,
    `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){${candidateFields}}}}`,
    { owner: owner!, name: name!, number });
  return data.repository.pullRequest ? resolved(repo, data.repository.pullRequest) : undefined;
}

export const writers = ["ADMIN", "MAINTAIN", "WRITE"];
export const mergeSettingsFields = "isArchived viewerPermission mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed";

export type MergeSettings = { isArchived: boolean; viewerPermission: string | null; mergeCommitAllowed: boolean; squashMergeAllowed: boolean; rebaseMergeAllowed: boolean };

export function mergeMethods(repository: MergeSettings): MergeMethod[] {
  if (repository.isArchived || !writers.includes(repository.viewerPermission ?? "")) return [];
  return [
    ...(repository.mergeCommitAllowed ? ["MERGE" as const] : []),
    ...(repository.squashMergeAllowed ? ["SQUASH" as const] : []),
    ...(repository.rebaseMergeAllowed ? ["REBASE" as const] : []),
  ];
}
