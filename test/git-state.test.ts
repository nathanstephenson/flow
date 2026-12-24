import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, repository, unbornRepository } from "./git-fixture.ts";
import { GitStates, readLocal, readStatus } from "../src/daemon/git-state.ts";
import type { Gh } from "../src/daemon/github.ts";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "flow-git-state-")); });
afterEach(() => { mock.timers.reset(); rmSync(root, { recursive: true, force: true }); });

function scope(name: string, repo = "repo"): string {
  const path = repository(root, name);
  git(path, "remote", "add", "origin", `git@github.com:test/${repo}.git`);
  return path;
}

const pull = { id: "PR_1", number: 4, url: "https://github.com/test/repo/pull/4", title: "Change", baseRefName: "parent", state: "OPEN", isDraft: false, reviewDecision: null, updatedAt: "2025-01-01", closedAt: null, headRepository: { id: "R_repo" }, commits: { nodes: [{ commit: { statusCheckRollup: { state: "PENDING" } } }] }, reviewThreads: { nodes: [{ isResolved: false }] } };
const summary = { number: 4, url: pull.url, state: "OPEN", isDraft: false, checks: "pending", checksCompleted: 0, reviewDecision: null, unresolvedThreads: 1, updatedAt: "2025-01-01" };

const branches = (args: string[]) => args.flatMap(arg => /^b\d+=(.*)$/.exec(arg)?.[1] ?? []);
const respond = (args: string[], pulls: (branch: string) => unknown[]) => JSON.stringify({ data: Object.fromEntries(branches(args).map((branch, index) => [`b${index}`, { pullRequests: { nodes: pulls(branch) } }])) });

function github() {
  const queries: string[][] = [];
  const views: string[][] = [];
  const state = { pulls: [pull] as unknown[], fail: false };
  const run: Gh = async (_scope, args) => {
    if (args[0] === "auth") return "";
    if (args[0] === "repo") views.push(args);
    if (args[0] === "repo") return JSON.stringify({ id: "R_repo", defaultBranchRef: { name: "main" }, isFork: false });
    queries.push(args);
    if (state.fail) throw new Error("GitHub request failed: offline");
    return respond(args, () => state.pulls);
  };
  return { queries, views, state, run };
}

describe("readLocal", () => {
  it("counts changed files and reports no upstream", async () => {
    const path = scope("repo");
    writeFileSync(join(path, "README.md"), "changed\n");
    writeFileSync(join(path, "staged.txt"), "staged");
    git(path, "add", "staged.txt");
    writeFileSync(join(path, "a file.txt"), "untracked");
    git(path, "mv", "README.md", "moved.md");
    const state = await readLocal(path);
    assert.deepEqual({ ...state, revision: undefined }, { revision: undefined, changed: 4, ahead: 0, behind: 0, upstream: false, github: true, branch: "main", head: git(path, "rev-parse", "HEAD").trim() });
    assert.equal(await readLocal(root), undefined);
  });

  it("reports a detached HEAD and a repository with no commits", async () => {
    const path = scope("detached");
    git(path, "switch", "--quiet", "--detach");
    assert.deepEqual({ ...await readLocal(path), revision: undefined }, { revision: undefined, changed: 0, ahead: 0, behind: 0, upstream: false, github: true, head: git(path, "rev-parse", "HEAD").trim() });
    const empty = unbornRepository(root, "empty");
    assert.deepEqual({ ...await readLocal(empty), revision: undefined }, { revision: undefined, changed: 0, ahead: 0, behind: 0, upstream: false, branch: "main" });
  });

  it("reads the default branch from the local remote HEAD", async () => {
    const path = scope("default");
    git(path, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(path, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    assert.equal((await readLocal(path))?.defaultBranch, "main");
  });

  it("says whether the push remote is a github.com repository", async () => {
    const path = scope("remotes");
    assert.equal((await readLocal(path))?.github, true);
    git(path, "remote", "set-url", "origin", "https://gitlab.com/test/repo.git");
    assert.equal((await readLocal(path))?.github, undefined);
    git(path, "remote", "remove", "origin");
    assert.equal((await readLocal(path))?.github, undefined);
  });

  it("lists changed files with a fingerprint that ignores the branch name but not the files", async () => {
    const path = scope("fingerprint");
    writeFileSync(join(path, "new.txt"), "new");
    const first = await readStatus(path);
    assert.deepEqual(first.files, [{ status: "??", path: "new.txt" }]);
    git(path, "switch", "--quiet", "-c", "other");
    assert.equal((await readStatus(path)).fingerprint, first.fingerprint);
    writeFileSync(join(path, "new.txt"), "newer");
    assert.notEqual((await readStatus(path)).fingerprint, first.fingerprint);
  });

  it("counts changed files when git prints more than 1 MB", async () => {
    const path = scope("large");
    const folder = join(path, ...Array<string>(3).fill("x".repeat(200)));
    mkdirSync(folder, { recursive: true });
    for (let index = 0; index < 1_400; index += 1) writeFileSync(join(folder, `${"x".repeat(200)}${index}`), "");
    assert.equal((await readLocal(path))?.changed, 1_400);
  });

  it("reports ahead and behind against the upstream", async () => {
    const remote = repository(root, "remote");
    const path = join(root, "clone");
    git(root, "clone", "--quiet", remote, path);
    git(path, "commit", "--quiet", "--allow-empty", "-m", "local one");
    git(path, "commit", "--quiet", "--allow-empty", "-m", "local two");
    git(remote, "commit", "--quiet", "--allow-empty", "-m", "remote");
    git(path, "fetch", "--quiet");
    assert.deepEqual({ ...await readLocal(path), revision: undefined }, { revision: undefined, changed: 0, ahead: 2, behind: 1, upstream: true, branch: "main", defaultBranch: "main", head: git(path, "rev-parse", "HEAD").trim() });
  });

  it("changes revision when a changed file changes again", async () => {
    const path = scope("repo");
    writeFileSync(join(path, "README.md"), "one\n");
    const first = (await readLocal(path))!.revision;
    assert.equal((await readLocal(path))!.revision, first);
    writeFileSync(join(path, "README.md"), "one two\n");
    assert.notEqual((await readLocal(path))!.revision, first);
    renameSync(join(path, "README.md"), join(path, "other.md"));
    assert.notEqual((await readLocal(path))!.revision, first);
  });
});

describe("GitStates", () => {
  it("reads at most once each 3 s with one trailing read", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10_000 });
    const reads: string[] = [];
    const states = new GitStates(github().run, async (path) => { reads.push(path); return { revision: String(reads.length), changed: 0, ahead: 0, behind: 0, upstream: false }; });
    states.touch("scope");
    states.touch("scope");
    states.touch("scope");
    assert.equal(reads.length, 1);
    mock.timers.tick(2_999);
    assert.equal(reads.length, 1);
    mock.timers.tick(1);
    assert.equal(reads.length, 2);
    mock.timers.tick(10_000);
    assert.equal(reads.length, 2);
    states.touch("scope");
    assert.equal(reads.length, 3);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(states.summary("scope")?.revision, "3");
  });

  it("polls one query per repository and branch and shares the result", async () => {
    const fake = github();
    const states = new GitStates(fake.run);
    const first = scope("first");
    const second = scope("second");
    await states.poll([{ scope: first, lifecycle: "live", watched: false }, { scope: second, lifecycle: "dormant", watched: false }, { scope: second, lifecycle: "live", watched: true }]);
    assert.equal(fake.queries.length, 1);
    assert.deepEqual(states.summary(first)?.pr, summary);
    assert.deepEqual(states.summary(second)?.pr, summary);
  });

  it("polls a watched group at each 30 s tick and an unwatched group at each tenth tick, with timer jitter", async () => {
    mock.timers.enable({ apis: ["Date"], now: 0 });
    const watched = github();
    const unwatched = github();
    const watchedStates = new GitStates(watched.run);
    const unwatchedStates = new GitStates(unwatched.run);
    const path = scope("repo");
    const poll = async () => {
      await watchedStates.poll([{ scope: path, lifecycle: "live", watched: true }]);
      await unwatchedStates.poll([{ scope: path, lifecycle: "live", watched: false }]);
    };
    await poll();
    mock.timers.tick(20_000);
    await poll();
    assert.deepEqual([watched.queries.length, unwatched.queries.length], [1, 1]);
    mock.timers.tick(9_999);
    await poll();
    assert.deepEqual([watched.queries.length, unwatched.queries.length], [2, 1]);
    for (let tick = 0; tick < 9; tick++) {
      mock.timers.tick(29_990);
      await poll();
    }
    assert.deepEqual([watched.queries.length, unwatched.queries.length], [11, 2]);
    for (const late of [30_010, 31_000]) {
      mock.timers.tick(late);
      await poll();
    }
    assert.deepEqual([watched.queries.length, unwatched.queries.length], [13, 2]);
  });

  it("does not poll Settled or Ended sessions and keeps their last value", async () => {
    const fake = github();
    const states = new GitStates(fake.run);
    const path = scope("repo");
    await states.refresh(path);
    await states.poll([{ scope: path, lifecycle: "live", watched: true }]);
    fake.state.pulls = [];
    await states.poll([{ scope: path, lifecycle: "settled", watched: true }, { scope: path, lifecycle: "ended", watched: true }]);
    assert.equal(fake.queries.length, 1);
    assert.deepEqual(states.summary(path)?.pr, summary);
  });

  it("keeps the reference of the polled pull request for the pane read", async () => {
    const fake = github();
    const states = new GitStates(fake.run);
    const path = scope("repo");
    assert.equal(states.pullRequestRef(path), undefined);
    await states.poll([{ scope: path, lifecycle: "live", watched: true }]);
    assert.deepEqual(states.pullRequestRef(path), { repo: "test/repo", number: 4, id: "PR_1" });
    fake.state.pulls = [];
    await states.poll([{ scope: path, lifecycle: "live", watched: true }], path);
    assert.equal(states.pullRequestRef(path), undefined);
  });

  it("keeps the base branch of an open pull request only", async () => {
    const fake = github();
    const states = new GitStates(fake.run);
    const path = scope("repo");
    assert.equal(states.pullRequestBase(path, "main"), undefined);
    await states.poll([{ scope: path, lifecycle: "live", watched: true }]);
    assert.equal(states.pullRequestBase(path, "main"), "parent");
    assert.equal(states.pullRequestBase(path, "other"), undefined);
    fake.state.pulls = [{ ...pull, state: "MERGED" }];
    await states.poll([{ scope: path, lifecycle: "live", watched: true }], path);
    assert.equal(states.pullRequestBase(path, "main"), undefined);
  });

  it("keeps the last value when a poll fails and clears it when the pull request is gone", async () => {
    mock.timers.enable({ apis: ["Date"], now: 0 });
    const fake = github();
    const states = new GitStates(fake.run);
    const path = scope("repo");
    await states.refresh(path);
    await states.poll([{ scope: path, lifecycle: "live", watched: true }]);
    fake.state.fail = true;
    mock.timers.tick(30_000);
    await states.poll([{ scope: path, lifecycle: "live", watched: true }]);
    assert.deepEqual(states.summary(path)?.pr, summary);
    fake.state.fail = false;
    fake.state.pulls = [];
    mock.timers.tick(30_000);
    await states.poll([{ scope: path, lifecycle: "live", watched: true }]);
    assert.equal(states.summary(path)?.pr, undefined);
    assert.equal(fake.queries.length, 3);
  });

  it("never shows the pull request of another branch", async () => {
    const fake = github();
    const states = new GitStates(fake.run);
    const path = scope("repo");
    const poll = () => states.poll([{ scope: path, lifecycle: "live", watched: true }], path);
    await poll();
    assert.equal(states.summary(path)?.pr?.number, 4);
    git(path, "switch", "--quiet", "-c", "other");
    await states.refresh(path);
    assert.equal(states.summary(path)?.pr, undefined);
    git(path, "switch", "--quiet", "main");
    await poll();
    git(path, "checkout", "--quiet", "--detach");
    await poll();
    assert.equal(states.summary(path)?.pr, undefined);
    git(path, "switch", "--quiet", "main");
    await poll();
    git(path, "remote", "set-url", "origin", "https://gitlab.com/test/repo.git");
    await poll();
    assert.equal(states.summary(path)?.pr, undefined);
  });

  it("gives a Scope that joins a polled group the last result at the next poll", async () => {
    const fake = github();
    const states = new GitStates(fake.run);
    const first = scope("first");
    const second = scope("second");
    await states.poll([{ scope: first, lifecycle: "live", watched: false }]);
    await states.poll([{ scope: first, lifecycle: "live", watched: false }, { scope: second, lifecycle: "live", watched: false }]);
    assert.equal(fake.queries.length, 1);
    assert.deepEqual(states.summary(second)?.pr, summary);
  });

  it("releases a Scope at the next poll without an Agent Session on it", async () => {
    const fake = github();
    const states = new GitStates(fake.run);
    const path = scope("repo");
    await states.poll([{ scope: path, lifecycle: "live", watched: false }]);
    assert.notEqual(states.summary(path), undefined);
    await states.poll([]);
    assert.equal(states.summary(path), undefined);
  });

  it("releases a Scope that a poll in flight at its removal put back", async () => {
    const states = new GitStates(github().run);
    const path = scope("repo");
    const inFlight = states.poll([{ scope: path, lifecycle: "live", watched: false }]);
    await states.poll([]);
    await inFlight;
    await states.poll([]);
    assert.equal(states.summary(path), undefined);
  });

  it("releases the old Scope of a relocated Agent Session", async () => {
    const states = new GitStates(github().run);
    const from = scope("from");
    const to = scope("to");
    await states.poll([{ scope: from, lifecycle: "live", watched: false }]);
    await states.poll([{ scope: to, lifecycle: "live", watched: false }]);
    assert.equal(states.summary(from), undefined);
    assert.deepEqual(states.summary(to)?.pr, summary);
  });

  it("keeps a Scope while one Agent Session, Settled or not, is on it", async () => {
    const fake = github();
    const states = new GitStates(fake.run);
    const path = scope("repo");
    const other = scope("other");
    await states.poll([{ scope: path, lifecycle: "live", watched: false }, { scope: path, lifecycle: "live", watched: true }]);
    await states.poll([{ scope: path, lifecycle: "live", watched: false }]);
    assert.deepEqual(states.summary(path)?.pr, summary);
    await states.poll([{ scope: path, lifecycle: "settled", watched: false }, { scope: other, lifecycle: "ended", watched: false }]);
    assert.deepEqual(states.summary(path)?.pr, summary);
    await states.refresh(other);
    await states.poll([{ scope: path, lifecycle: "settled", watched: false }, { scope: other, lifecycle: "ended", watched: false }]);
    assert.notEqual(states.summary(other), undefined);
    assert.equal(fake.queries.length, 1);
  });

  it("releases the poll target of a Scope with no Agent Session", async () => {
    const states = new GitStates(github().run);
    const path = scope("repo");
    const targets = (states as unknown as { targets: Map<string, unknown> }).targets;
    await states.poll([{ scope: path, lifecycle: "live", watched: false }]);
    assert.equal(targets.size, 1);
    await states.poll([]);
    assert.equal(targets.size, 0);
  });

  it("keeps the group and Pull Request of an unwatched Scope between its 5-minute reads", async () => {
    mock.timers.enable({ apis: ["Date"], now: 0 });
    const fake = github();
    const states = new GitStates(fake.run);
    const path = scope("repo");
    const poll = () => states.poll([{ scope: path, lifecycle: "live", watched: false }]);
    await poll();
    for (let tick = 1; tick < 9; tick++) {
      mock.timers.tick(30_000);
      await poll();
      assert.deepEqual(states.summary(path)?.pr, summary);
    }
    assert.equal(fake.queries.length, 1);
    mock.timers.tick(60_000);
    await poll();
    assert.equal(fake.queries.length, 2);
  });

  it("releases the poll time and result of a group that has no Scope", async () => {
    const fake = github();
    const states = new GitStates(fake.run);
    const path = scope("repo");
    await states.poll([{ scope: path, lifecycle: "live", watched: false }]);
    await states.poll([]);
    await states.poll([{ scope: path, lifecycle: "live", watched: false }]);
    assert.equal(fake.queries.length, 2);
  });

  it("releases the base branch of a group that has no Scope", async () => {
    const states = new GitStates(github().run);
    const path = scope("repo");
    const bases = (states as unknown as { bases: Map<string, string | undefined> }).bases;
    await states.poll([{ scope: path, lifecycle: "live", watched: false }]);
    assert.equal(bases.size, 1);
    await states.poll([]);
    assert.equal(bases.size, 0);
  });

  it("releases the pull request reference of a group that has no Scope", async () => {
    const states = new GitStates(github().run);
    const path = scope("repo");
    const refs = (states as unknown as { refs: Map<string, unknown> }).refs;
    await states.poll([{ scope: path, lifecycle: "live", watched: false }]);
    assert.equal(refs.size, 1);
    await states.poll([]);
    assert.equal(refs.size, 0);
  });

  it("queries a forced Scope at once, ignoring the interval", async () => {
    const fake = github();
    const states = new GitStates(fake.run);
    const path = scope("repo");
    await states.poll([{ scope: path, lifecycle: "live", watched: false }]);
    fake.state.pulls = [{ ...pull, number: 5 }];
    await states.poll([{ scope: path, lifecycle: "live", watched: false }]);
    assert.equal(states.summary(path)?.pr?.number, 4);
    await states.poll([{ scope: path, lifecycle: "live", watched: false }], path);
    assert.equal(states.summary(path)?.pr?.number, 5);
    assert.equal(fake.queries.length, 2);
  });

  it("reads git once per Scope and not at all outside a repository", async () => {
    const path = scope("repo");
    const bin = join(root, "bin");
    const log = join(root, "git.log");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), `#!/bin/sh\necho "$@" >> '${log}'\nexec /usr/bin/git "$@"\n`);
    chmodSync(join(bin, "git"), 0o755);
    const states = new GitStates(github().run);
    const environment = process.env.PATH;
    process.env.PATH = `${bin}:${environment}`;
    try {
      await states.poll([{ scope: root, lifecycle: "live", watched: true }, { scope: root, lifecycle: "dormant", watched: false }]);
      assert.equal(existsSync(log), false);
      await states.poll([{ scope: path, lifecycle: "live", watched: true }]);
      rmSync(log);
      await states.poll([{ scope: path, lifecycle: "live", watched: true }], path);
      const single = readFileSync(log, "utf8").split("\n").length;
      rmSync(log);
      await states.poll([{ scope: path, lifecycle: "live", watched: true }, { scope: path, lifecycle: "dormant", watched: false }], path);
      assert.equal(readFileSync(log, "utf8").split("\n").length, single);
    } finally { process.env.PATH = environment; }
  });

  it("reads git for an unwatched Scope only when its 5 min interval is due, a poll is forced or a local read saw a new branch", async () => {
    mock.timers.enable({ apis: ["Date"], now: 0 });
    const path = scope("repo");
    const bin = join(root, "bin");
    const log = join(root, "git.log");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), `#!/bin/sh\necho "$@" >> '${log}'\nexec /usr/bin/git "$@"\n`);
    chmodSync(join(bin, "git"), 0o755);
    const fake = github();
    const states = new GitStates(fake.run);
    const sessions = [{ scope: path, lifecycle: "live" as const, watched: false }];
    const reads = () => { const count = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).length : 0; rmSync(log, { force: true }); return count; };
    const environment = process.env.PATH;
    process.env.PATH = `${bin}:${environment}`;
    try {
      await states.poll(sessions);
      assert.ok(reads() > 0);
      for (let tick = 0; tick < 9; tick++) {
        mock.timers.tick(29_990);
        await states.poll(sessions);
        assert.equal(reads(), 0);
      }
      assert.deepEqual(states.summary(path)?.pr, summary);
      mock.timers.tick(29_990);
      await states.poll(sessions);
      assert.ok(reads() > 0);
      assert.equal(fake.queries.length, 2);
      await states.poll(sessions, path);
      assert.ok(reads() > 0);
      assert.equal(fake.queries.length, 3);
      git(path, "switch", "--quiet", "-c", "other");
      await states.refresh(path);
      reads();
      await states.poll(sessions);
      assert.ok(reads() > 0);
      assert.equal(fake.queries.length, 4);
    } finally { process.env.PATH = environment; }
  });

  it("reads local state again at each tick for a watched Scope only", async () => {
    mock.timers.enable({ apis: ["Date"], now: 0 });
    const path = scope("repo");
    const reads = { watched: 0, unwatched: 0 };
    const watched = new GitStates(github().run, async (scope) => { reads.watched++; return readLocal(scope); });
    const unwatched = new GitStates(github().run, async (scope) => { reads.unwatched++; return readLocal(scope); });
    for (let tick = 0; tick < 3; tick++) {
      await watched.poll([{ scope: path, lifecycle: "live", watched: true }]);
      await unwatched.poll([{ scope: path, lifecycle: "live", watched: false }]);
      mock.timers.tick(30_000);
    }
    assert.deepEqual(reads, { watched: 3, unwatched: 1 });
  });

  it("keeps a failed local read of an unwatched Scope for the 5 min interval", async () => {
    mock.timers.enable({ apis: ["Date"], now: 0 });
    const path = scope("repo");
    const bin = join(root, "bin");
    const log = join(root, "git.log");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), `#!/bin/sh\necho "$@" >> '${log}'\nexec /usr/bin/git "$@"\n`);
    chmodSync(join(bin, "git"), 0o755);
    let reads = 0;
    const states = new GitStates(github().run, async () => { reads++; return undefined; });
    const sessions = [{ scope: path, lifecycle: "live" as const, watched: false }];
    const environment = process.env.PATH;
    process.env.PATH = `${bin}:${environment}`;
    try {
      await states.poll(sessions);
      rmSync(log, { force: true });
      for (let tick = 0; tick < 9; tick++) {
        mock.timers.tick(29_990);
        await states.poll(sessions);
      }
      assert.equal(existsSync(log), false);
      assert.equal(reads, 1);
    } finally { process.env.PATH = environment; }
  });

  function scopes(repo: string, count: number) {
    return Array.from({ length: count }, (_, index) => {
      const path = scope(`${repo}-${index}`, repo);
      git(path, "switch", "--quiet", "-c", `branch-${index}`);
      return { scope: path, lifecycle: "live" as const, watched: false };
    });
  }

  function gated() {
    const fake = github();
    const held = new Set<string>();
    const waiting: (() => void)[] = [];
    const run: Gh = async (path, args) => {
      if (held.has(args[0] === "repo" ? args[2]!.split("/")[1]! : args.find(arg => arg.startsWith("name="))?.slice(5) ?? "")) await new Promise<void>(resolve => waiting.push(resolve));
      return fake.run(path, args);
    };
    return { ...fake, held, waiting, run };
  }

  const until = async (done: () => boolean) => { while (!done()) await new Promise(resolve => setTimeout(resolve, 5)); };

  it("asks for 12 branches of one repository in 2 queries after one identity lookup", async () => {
    const calls: string[][] = [];
    const states = new GitStates(async (_scope, args) => {
      calls.push(args);
      if (args[0] === "auth") return "";
      if (args[0] === "repo") return JSON.stringify({ id: "R_repo", defaultBranchRef: { name: "main" }, isFork: false });
      return respond(args, branch => [{ ...pull, number: Number(branch.split("-")[1]) }]);
    });
    const sessions = scopes("batched", 12);
    await states.poll(sessions);
    assert.deepEqual(calls.map(args => args[0]), ["auth", "repo", "api", "api"]);
    assert.deepEqual(calls.slice(2).map(args => branches(args).length), [10, 2]);
    assert.deepEqual(sessions.map(session => states.summary(session.scope)?.pr?.number), sessions.map((_, index) => index));
  });

  it("keeps the last value of the one branch that GitHub did not answer", async () => {
    mock.timers.enable({ apis: ["Date"], now: 0 });
    const fake = github();
    let failed: string | undefined;
    const states = new GitStates(async (path, args) => {
      const output = await fake.run(path, args);
      const alias = `b${branches(args).indexOf(failed ?? "")}`;
      if (args[0] !== "api" || alias === "b-1") return output;
      const { data } = JSON.parse(output) as { data: Record<string, unknown> };
      throw Object.assign(new Error("GitHub request failed"), { stdout: JSON.stringify({ data: { ...data, [alias]: null }, errors: [{ message: "failed", path: [alias] }] }) });
    });
    const sessions = scopes("partial", 3);
    await states.poll(sessions);
    failed = "branch-1";
    fake.state.pulls = [{ ...pull, number: 9 }];
    mock.timers.tick(5 * 60_000);
    await states.poll(sessions);
    assert.equal(fake.queries.length, 2);
    assert.deepEqual(sessions.map(session => states.summary(session.scope)?.pr?.number), [9, 4, 9]);
  });

  it("polls other repositories while the calls for one hang, without repeating those calls", async () => {
    mock.timers.enable({ apis: ["Date"], now: 0 });
    const fake = gated();
    const states = new GitStates(fake.run);
    const hanging = scopes("hanging", 7);
    const healthy = scopes("healthy", 1);
    const sessions = [...hanging, ...healthy].map(session => ({ ...session, watched: true }));
    fake.held.add("hanging");
    const first = states.poll(sessions);
    await until(() => states.summary(healthy[0]!.scope)?.pr !== undefined);
    fake.state.pulls = [{ ...pull, number: 5 }];
    mock.timers.tick(30_000);
    await states.poll(sessions);
    assert.equal(states.summary(healthy[0]!.scope)?.pr?.number, 5);
    assert.equal(fake.waiting.length, 1);
    assert.equal(states.summary(hanging[0]!.scope)?.pr, undefined);
    fake.held.clear();
    fake.waiting[0]!();
    await first;
    assert.equal(states.summary(hanging[6]!.scope)?.pr?.number, 5);
    assert.equal(fake.queries.length, 3);
  });

  it("reads at most 6 Scopes at a time", async () => {
    let reading = 0;
    let most = 0;
    const states = new GitStates(github().run, async (path) => {
      most = Math.max(most, reading += 1);
      const local = await readLocal(path);
      reading -= 1;
      return local;
    });
    await states.poll(scopes("limited", 8));
    assert.equal(most, 6);
  });

  it("refreshes only the forced Scope, and the other Scopes on its branch", async () => {
    mock.timers.enable({ apis: ["Date"], now: 0 });
    const fake = github();
    const reads: string[] = [];
    const states = new GitStates(fake.run, async (path) => { reads.push(path); return readLocal(path); });
    const [written, other] = scopes("written", 2);
    const sharing = { ...written!, scope: scope("sharing", "written") };
    git(sharing.scope, "switch", "--quiet", "-c", "branch-0");
    const sessions = [{ ...written!, watched: true }, { ...other!, watched: true }, sharing];
    await states.poll(sessions);
    fake.state.pulls = [{ ...pull, number: 5 }];
    reads.length = 0;
    fake.queries.length = 0;
    mock.timers.tick(5 * 60_000);
    await states.poll(sessions, written!.scope);
    assert.deepEqual(reads, [written!.scope]);
    assert.deepEqual(fake.queries.map(branches), [["branch-0"]]);
    assert.deepEqual(sessions.map(session => states.summary(session.scope)?.pr?.number), [5, 4, 5]);
    await states.poll(sessions, "/elsewhere");
    assert.equal(fake.queries.length, 1);
    await states.poll(sessions);
    assert.deepEqual(fake.queries.slice(1).map(branches), [["branch-1"]]);
  });

  it("does not replace the result after a write with an older answer", async () => {
    const fake = github();
    const states = new GitStates(async (path, args) => {
      const output = await fake.run(path, args);
      if (args[0] === "api" && fake.queries.length === 1) await new Promise<void>(resolve => { answer = resolve; });
      return output;
    });
    let answer: (() => void) | undefined;
    const sessions = scopes("ordered", 1);
    const tick = states.poll(sessions);
    await until(() => answer !== undefined);
    fake.state.pulls = [{ ...pull, number: 5 }];
    await states.poll(sessions, sessions[0]!.scope);
    answer!();
    await tick;
    assert.equal(states.summary(sessions[0]!.scope)?.pr?.number, 5);
    assert.equal(fake.queries.length, 2);
  });
});
