import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat } from "node:fs/promises";
import { resolve } from "node:path";
import { head, isRepository, run, GIT_READ_TIMEOUT_MS } from "./git.ts";
import { gh, type Gh } from "./github.ts";
import { identify, localRepository, pushRepository, resolvePullRequests } from "./repository.ts";
import type { GitFile, GitState, PullRequestSummary } from "../protocol/git.ts";
import type { SessionLifecycle } from "../protocol/commands.ts";
import type { PullRequestRef } from "../protocol/pull-request.ts";

type LocalGitState = Omit<GitState, "pr">;
type PolledSession = { scope: string; lifecycle: SessionLifecycle; watched: boolean };

const READ_INTERVAL_MS = 3_000;
const WATCHED_POLL_MS = 30_000;
const UNWATCHED_POLL_MS = 5 * 60_000;
const POLL_JITTER_MS = 5_000;
const READ_CONCURRENCY = 6;
const BATCH_SIZE = 10;
const STAT_BATCH = 1_000;
const pathOffsets: Record<string, number> = { "1": 8, u: 10, "?": 1 };

type StatusRead = { local: LocalGitState; fingerprint: string; files: GitFile[] };

function changedPath(record: string): string | undefined {
  const offset = pathOffsets[record[0] ?? ""];
  return offset === undefined || record[1] !== " " ? undefined : record.split(" ").slice(offset).join(" ");
}

async function statOf(scope: string, record: string): Promise<Stats | undefined> {
  const path = changedPath(record);
  return path === undefined ? undefined : lstat(resolve(scope, path)).catch(() => undefined);
}

export async function readStatus(scope: string): Promise<StatusRead> {
  const status = await run(scope, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--no-renames"], GIT_READ_TIMEOUT_MS);
  if (!status.ok) throw new Error(status.failure.message.includes("ENOENT") ? "Git is missing. Install git on the Session Host." : status.failure.message);
  const records = status.value.split("\0").filter(Boolean);
  const revision = createHash("sha256");
  const fingerprint = createHash("sha256");
  const state: Omit<LocalGitState, "revision"> = { changed: 0, ahead: 0, behind: 0, upstream: false };
  const files: GitFile[] = [];
  let stats: (Stats | undefined)[] = [];
  for (const [index, record] of records.entries()) {
    if (index % STAT_BATCH === 0) stats = await Promise.all(records.slice(index, index + STAT_BATCH).map(item => statOf(scope, item)));
    revision.update(`${record}\0`);
    if (!/^# branch\.(head|upstream|ab) /.test(record)) fingerprint.update(`${record}\0`);
    const counts = /^# branch\.ab \+(\d+) -(\d+)$/.exec(record);
    if (counts) Object.assign(state, { upstream: true, ahead: Number(counts[1]), behind: Number(counts[2]) });
    const branch = /^# branch\.head (.+)$/.exec(record)?.[1];
    if (branch && branch !== "(detached)") state.branch = branch;
    const oid = /^# branch\.oid ([0-9a-f]+)$/.exec(record)?.[1];
    if (oid) state.head = oid;
    const path = changedPath(record);
    if (path === undefined) continue;
    state.changed += 1;
    files.push({ status: record[0] === "?" ? "??" : record.slice(2, 4).replaceAll(".", " "), path });
    const stat = stats[index % STAT_BATCH];
    revision.update(`\0${stat?.mtimeMs}\0${stat?.size}`);
    fingerprint.update(`\0${stat?.mtimeMs}\0${stat?.size}`);
  }
  return { local: { revision: revision.digest("hex").slice(0, 16), ...state }, fingerprint: fingerprint.digest("hex"), files };
}

export async function readLocal(scope: string): Promise<LocalGitState | undefined> {
  const read = await readStatus(scope).catch(() => undefined);
  if (!read) return undefined;
  const repository = await localRepository(scope, read.local.branch).catch(() => undefined);
  const defaultBranch = repository?.defaultBranches[0];
  return { ...read.local, ...(repository?.github ? { github: true as const } : {}), ...(defaultBranch ? { defaultBranch } : {}) };
}

type Entry = { local: LocalGitState | undefined; pr: PullRequestSummary | undefined; prRef: PullRequestRef | undefined; prBase: string | undefined; prBranch: string | undefined; lastRead: number; generation: number; trailing: ReturnType<typeof setTimeout> | undefined };
type Group = { key: string; scopes: string[]; repo: string; branch: string; watched: boolean; forced: boolean };
type Target = { readAt: number; localBranch: string | undefined; branch: string | undefined; repo: string | undefined };

function due(elapsed: number, watched: boolean): boolean {
  return elapsed >= (watched ? WATCHED_POLL_MS : UNWATCHED_POLL_MS) - POLL_JITTER_MS;
}

export class GitStates {
  private readonly entries = new Map<string, Entry>();
  private readonly polledAt = new Map<string, number>();
  private readonly results = new Map<string, PullRequestSummary | undefined>();
  private readonly bases = new Map<string, string | undefined>();
  private readonly refs = new Map<string, PullRequestRef | undefined>();
  private readonly targets = new Map<string, Target>();
  private readonly asks = new Map<string, symbol>();
  private reading: Promise<void> | undefined;

  private readonly github: Gh;
  private readonly read: (scope: string) => Promise<LocalGitState | undefined>;

  constructor(github: Gh = gh, read = readLocal) {
    this.github = github;
    this.read = read;
  }

  private entry(scope: string): Entry {
    let entry = this.entries.get(scope);
    if (!entry) this.entries.set(scope, entry = { local: undefined, pr: undefined, prRef: undefined, prBase: undefined, prBranch: undefined, lastRead: -Infinity, generation: 0, trailing: undefined });
    return entry;
  }

  async refresh(scope: string): Promise<void> {
    const entry = this.entry(scope);
    entry.lastRead = Date.now();
    const generation = (entry.generation += 1);
    const local = await this.read(scope);
    if (generation !== entry.generation) return;
    entry.local = local;
    if (local?.branch !== entry.prBranch) entry.pr = undefined;
  }

  touch(scope: string): void {
    const entry = this.entry(scope);
    if (entry.trailing) return;
    const wait = entry.lastRead + READ_INTERVAL_MS - Date.now();
    if (wait <= 0) {
      void this.refresh(scope);
      return;
    }
    entry.trailing = setTimeout(() => {
      entry.trailing = undefined;
      void this.refresh(scope);
    }, wait);
    entry.trailing.unref();
  }

  summary(scope: string): GitState | undefined {
    const entry = this.entries.get(scope);
    if (!entry?.local) return undefined;
    return { ...entry.local, ...(entry.pr ? { pr: entry.pr } : {}) };
  }

  hasPullRequest(scope: string, branch: string): boolean {
    const entry = this.entries.get(scope);
    return Boolean(entry?.pr && entry.prBranch === branch);
  }

  pullRequestRef(scope: string): PullRequestRef | undefined {
    return this.entries.get(scope)?.prRef;
  }

  pullRequestBase(scope: string, branch: string): string | undefined {
    const entry = this.entries.get(scope);
    return entry?.pr && entry.prBranch === branch ? entry.prBase : undefined;
  }

  async poll(sessions: PolledSession[], forced?: string): Promise<void> {
    const now = Date.now();
    const scopes = new Map<string, boolean>();
    for (const session of sessions) {
      if (session.lifecycle === "live" || session.lifecycle === "dormant") scopes.set(session.scope, scopes.get(session.scope) || session.watched);
    }
    if (forced === undefined) await (this.reading ??= this.readTargets(scopes, now).finally(() => { this.reading = undefined; }));
    else if (scopes.has(forced)) await this.target(forced, scopes.get(forced)!, now);
    else return;
    const groups = new Map<string, Group>();
    for (const [scope, watched] of scopes) {
      const target = this.targets.get(scope);
      if (!target) continue;
      const { branch, repo } = target;
      if (!branch || !repo) {
        this.entry(scope).pr = undefined;
        continue;
      }
      const key = `${repo}\0${branch}`;
      const group = groups.get(key) ?? { key, scopes: [], repo, branch, watched: false, forced: false };
      group.scopes.push(scope);
      group.watched ||= watched;
      group.forced ||= scope === forced;
      groups.set(key, group);
    }
    if (forced === undefined) this.release(new Set(sessions.map(session => session.scope)), groups);
    const asked = new Map<string, Group[]>();
    for (const [key, group] of groups) {
      this.share(group);
      const wanted = forced === undefined ? !this.asks.has(key) && due(now - (this.polledAt.get(key) ?? -Infinity), group.watched) : group.forced;
      if (wanted) asked.set(group.repo, [...asked.get(group.repo) ?? [], group]);
    }
    const batches = [...asked.values()].flatMap(all => Array.from({ length: Math.ceil(all.length / BATCH_SIZE) }, (_, index) => all.slice(index * BATCH_SIZE, (index + 1) * BATCH_SIZE)));
    await Promise.all(batches.map(batch => this.ask(batch, now)));
  }

  private async readTargets(scopes: Map<string, boolean>, now: number): Promise<void> {
    const queue = scopes.entries();
    await Promise.all(Array.from({ length: READ_CONCURRENCY }, async () => {
      for (const [scope, watched] of queue) {
        const cached = this.targets.get(scope);
        if (!cached || watched || due(now - cached.readAt, false) || this.entries.get(scope)?.local?.branch !== cached.localBranch) await this.target(scope, watched, now);
      }
    }));
  }

  private async ask(batch: Group[], now: number): Promise<void> {
    const ask = Symbol();
    for (const { key } of batch) {
      this.asks.set(key, ask);
      this.polledAt.set(key, now);
    }
    const scopes = batch.flatMap(group => group.scopes);
    const scope = scopes.find(isRepository) ?? scopes[0]!;
    const answers = await identify(scope, batch[0]!.repo, this.github)
      .then(identity => resolvePullRequests(scope, identity, batch.map(group => group.branch), this.github))
      .catch(() => []);
    for (const [index, group] of batch.entries()) {
      const { key } = group;
      if (this.asks.get(key) !== ask) continue;
      this.asks.delete(key);
      const found = answers[index];
      if (!found) continue;
      this.bases.set(key, found.pr?.state === "OPEN" ? found.pr.baseBranch : undefined);
      this.refs.set(key, found.pr && { repo: found.pr.repo, number: found.pr.number, id: found.pr.id });
      this.results.set(key, found.pr && { number: found.pr.number, url: found.pr.url, state: found.pr.state, isDraft: found.pr.isDraft, checks: found.pr.checks, checksCompleted: found.pr.checksCompleted, reviewDecision: found.pr.reviewDecision, unresolvedThreads: found.pr.unresolvedThreads, updatedAt: found.pr.updatedAt });
      this.share(group);
    }
  }

  private share({ key, scopes, branch }: Group): void {
    if (!this.results.has(key)) return;
    for (const scope of scopes) {
      const entry = this.entries.get(scope);
      if (entry && entry.local?.branch === this.targets.get(scope)?.localBranch) Object.assign(entry, { pr: this.results.get(key), prRef: this.refs.get(key), prBase: this.bases.get(key), prBranch: branch });
    }
  }

  private release(kept: Set<string>, groups: Map<string, Group>): void {
    for (const [scope, entry] of this.entries) {
      if (kept.has(scope)) continue;
      clearTimeout(entry.trailing);
      this.entries.delete(scope);
    }
    for (const scope of this.targets.keys()) if (!kept.has(scope)) this.targets.delete(scope);
    for (const polled of [this.polledAt, this.results, this.bases, this.refs]) for (const key of polled.keys()) if (!groups.has(key)) polled.delete(key);
  }

  private async target(scope: string, watched: boolean, now: number): Promise<void> {
    const target: Target = { readAt: now, localBranch: undefined, branch: undefined, repo: undefined };
    if (isRepository(scope)) {
      if (watched || !this.entries.get(scope)?.local) await this.refresh(scope);
      target.localBranch = this.entries.get(scope)?.local?.branch;
      const branch = await head(scope);
      target.branch = branch.ok && !branch.value.detached ? branch.value.name : undefined;
      target.repo = target.branch === undefined ? undefined : await pushRepository(scope, target.branch).then(found => found.repo, () => undefined);
    }
    if (target.repo !== this.targets.get(scope)?.repo) this.entry(scope).pr = undefined;
    this.targets.set(scope, target);
  }
}
