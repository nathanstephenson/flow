import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, repository } from "./git-fixture.ts";
import { FakeBackend, type FakeWorkflowSubagent } from "../src/backend/fake/index.ts";
import { SessionHost } from "../src/daemon/host.ts";
import { TranscriptStore } from "../src/daemon/store.ts";
import { tourInput, tourText } from "../src/daemon/tour.ts";
import { messageExcerpts } from "../src/daemon/diff-excerpts.ts";
import type { Gh } from "../src/daemon/github.ts";
import type { TourView } from "../src/protocol/git.ts";

const github: Gh = async (_scope, args) => {
  if (args[0] === "auth") return "";
  if (args[0] === "repo") return JSON.stringify({ id: "R_repo", defaultBranchRef: { name: "main" }, isFork: false });
  return "[]";
};

const spend = { tokens: 10, cached: 0, costUSD: 0.01, models: [] };

let root: string;
let repo: string;
let environment: NodeJS.ProcessEnv;
let host: SessionHost;
let backend: FakeBackend;

beforeEach(() => {
  environment = { ...process.env };
  root = mkdtempSync(join(tmpdir(), "flow-tour-"));
  repo = repository(root, "repo");
  git(repo, "remote", "add", "origin", "git@github.com:test/repo.git");
  git(repo, "switch", "--quiet", "-c", "feature/tour");
  writeFileSync(join(repo, "search.txt"), "search\n");
  git(repo, "add", ".");
  git(repo, "commit", "--quiet", "-m", "Add search");
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\ncase "$1 $2" in\n'auth status') exit 0;;\n'repo view') echo '{"id":"R_repo","defaultBranchRef":{"name":"main"},"isFork":false}';;\n*) echo '[]';;\nesac\n`);
  chmodSync(join(bin, "gh"), 0o755);
  process.env.PATH = `${bin}:${environment.PATH}`;
  host = new SessionHost();
  backend = new FakeBackend();
  host.registerBackend(backend);
});

afterEach(async () => {
  await host.shutdown();
  process.env = environment;
  rmSync(root, { recursive: true, force: true });
});

async function until<T>(read: () => T | undefined): Promise<T> {
  const deadline = Date.now() + 3_000;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const subagent = (index = 0): Promise<FakeWorkflowSubagent> => until(() => backend.sessions.flatMap((session) => session.workflowSubagents)[index]);
const settled = (id: string): Promise<TourView> => until(() => { const view = host.tour(id); return view.state === "running" ? undefined : view; });

describe("Tour", () => {
  it("gives the branch, base, commits and diff as input", async () => {
    const made = await tourInput(repo, github);
    assert.equal(made.branch, "feature/tour");
    assert.equal(made.repo, "test/repo");
    assert.equal(made.head, git(repo, "rev-parse", "HEAD").trim());
    assert.match(made.input, /^Branch: feature\/tour\nBase: main\n/);
    assert.match(made.input, /Add search/);
    assert.match(made.input, /\+search/);
  });

  it("lists the files whose diffs do not fit in the input", async () => {
    writeFileSync(join(repo, "big.txt"), "x".repeat(30_000) + "\n");
    writeFileSync(join(repo, "z.txt"), "z\n");
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "Add big");
    const { input } = await tourInput(repo, github);
    assert.match(input, /\nA search.txt: diff left out, read the file\nA z.txt: diff left out, read the file\n$/);
  });

  it("changes diff references into numbered hunks read at the tour head", async () => {
    const id = await host.create({ scope: repo });
    host.startTour(id);
    const text = "```flow-diff path=search.txt lines=1-1\n```\n```flow-diff path=search.txt lines=5-9\n```\n```flow-diff path=missing.txt\n```\n```flow-diff lines=1\n```\n";
    (await subagent()).complete({ tour: text });
    const view = await settled(id);
    assert.equal(view.state, "done");
    const head = git(repo, "rev-parse", "HEAD").trim();
    assert.deepEqual(view.state === "done" ? view.excerpts : undefined, {
      "flow-diff path=search.txt lines=1-1": { path: "search.txt", view: "branch", line: 1, deleted: false, head, hunks: [{
        oldStart: 0, oldCount: 0, newStart: 1, newCount: 1,
        lines: [{ kind: "context", text: "@@ -0,0 +1 @@" }, { kind: "added", text: "+search", new: 1 }],
      }] },
      "flow-diff path=search.txt lines=5-9": { problem: "No change to search.txt at lines 5-9." },
      "flow-diff path=missing.txt": { problem: "Cannot show missing.txt: This file is not in the list of changes. Read the list again." },
      "flow-diff lines=1": { problem: "This reference names no path." },
    });
  });

  it("reads the tour from JSON and falls back to raw text", () => {
    assert.equal(tourText(JSON.stringify({ tour: "# Tour" })), "# Tour");
    assert.equal(tourText("# Raw"), "# Raw");
  });

  it("runs on the Agent Session's model, answers prompts, records Spend and keeps the result", async () => {
    const id = await host.create({ scope: repo, effort: "high" });
    assert.deepEqual(host.tour(id), { state: "idle" });
    assert.equal(host.startTour(id).state, "running");
    const tour = await subagent();
    assert.equal(tour.options.modelId, "fake-1");
    assert.equal(tour.options.effort, "high");
    assert.equal(tour.options.permissionMode, "ask");
    assert.match(String(tour.options.input), /\+search/);
    const read = tour.requestPermission("Read");
    const bash = tour.requestPermission("Bash");
    const ask = tour.ask([{ question: "Which?", header: "Pick", options: [], multiSelect: false }]);
    tour.emit({ type: "spend", spend });
    await until(() => tour.decisions.length === 2 && tour.answers.length === 1 ? true : undefined);
    assert.deepEqual(tour.decisions, [{ callId: read, decision: "allow" }, { callId: bash, decision: "deny" }]);
    assert.deepEqual(tour.answers, [{ askId: ask, answers: [["No human is available. Continue without an answer."]] }]);
    assert.ok(host.logFor(id).since(0).some(({ event }) => event.type === "workflow_spend" && event.executionId.startsWith("tour:")));
    tour.complete({ tour: "# Tour" });
    assert.deepEqual(await settled(id), { state: "done", text: "# Tour", excerpts: {}, branch: "feature/tour", head: git(repo, "rev-parse", "HEAD").trim(), repo: "test/repo" });
  });

  it("uses the Tour Model when one is chosen", async () => {
    await host.shutdown();
    host = new SessionHost({ tourModel: (name) => name === "fake" ? { modelId: "fake-2", effort: "low" } : undefined });
    host.registerBackend(backend);
    const id = await host.create({ scope: repo });
    host.startTour(id);
    const tour = await subagent();
    assert.equal(tour.options.modelId, "fake-2");
    assert.equal(tour.options.effort, "low");
  });

  it("fails without a remote", async () => {
    git(repo, "remote", "remove", "origin");
    const id = await host.create({ scope: repo });
    host.startTour(id);
    const view = await settled(id);
    assert.equal(view.state, "failed");
    assert.match(view.state === "failed" ? view.problem : "", /No remote/);
  });

  it("runs while a turn is in flight", async () => {
    const id = await host.create({ scope: repo });
    await host.send(id, "work", "now");
    host.startTour(id);
    (await subagent()).completeText("# Raw");
    assert.equal((await settled(id)).state, "done");
  });

  it("revives a Dormant Agent Session", async () => {
    const id = await host.create({ scope: repo });
    await host.shutdown();
    assert.equal(host.list().find((session) => session.id === id)?.status, "dormant");
    host.startTour(id);
    (await subagent()).complete({ tour: "# Tour" });
    assert.equal((await settled(id)).state, "done");
    assert.equal(host.list().find((session) => session.id === id)?.status, "idle");
  });

  it("cancels, runs again and ignores a late result", async () => {
    const id = await host.create({ scope: repo });
    host.startTour(id);
    const first = await subagent();
    host.startTour(id);
    const second = await subagent(1);
    first.complete({ tour: "late" });
    second.complete({ tour: "new" });
    const view = await settled(id);
    assert.equal(view.state === "done" ? view.text : view.state, "new");
    host.startTour(id);
    await subagent(2);
    assert.deepEqual(host.cancelTour(id), { state: "idle" });
    assert.deepEqual(host.tour(id), { state: "idle" });
  });

  for (const operation of ["dispose", "settle"] as const) {
    it(`returns to idle on ${operation}`, async () => {
      const id = await host.create({ scope: repo });
      host.startTour(id);
      await subagent();
      await host[operation](id);
      assert.deepEqual(host.tour(id), { state: "idle" });
    });
  }
});

describe("Diff Excerpts in messages", () => {
  it("reads uncommitted changes when the file has them, else the branch, unless view= says which", async () => {
    writeFileSync(join(repo, "README.md"), "# test\nmore\n");
    const found = await messageExcerpts("```flow-diff path=README.md\n```\n```flow-diff path=search.txt\n```\n```flow-diff path=README.md view=branch\n```\n", repo);
    const shown = (info: string) => { const excerpt = found[info]; return excerpt && "hunks" in excerpt ? `${excerpt.view} ${excerpt.branch} ${excerpt.line} ${excerpt.head}` : excerpt; };
    const head = git(repo, "rev-parse", "HEAD").trim();
    assert.equal(shown("flow-diff path=README.md"), `uncommitted undefined 1 ${head}`);
    assert.equal(shown("flow-diff path=search.txt"), `branch feature/tour 1 ${head}`);
    assert.deepEqual(shown("flow-diff path=README.md view=branch"), { problem: "Cannot show README.md: This file is not in the list of changes. Read the list again." });
  });

  it("reads the changes of a branch that is not checked out when branch= names it", async () => {
    git(repo, "switch", "--quiet", "-c", "feature/next");
    writeFileSync(join(repo, "next.txt"), "next\n");
    git(repo, "add", ".");
    git(repo, "commit", "--quiet", "-m", "Add next");
    const tip = git(repo, "rev-parse", "HEAD").trim();
    git(repo, "switch", "--quiet", "feature/tour");
    const found = await messageExcerpts("```flow-diff path=next.txt branch=feature/next\n```\n```flow-diff path=next.txt branch=missing\n```\n", repo);
    const excerpt = found["flow-diff path=next.txt branch=feature/next"];
    assert.equal(excerpt && "hunks" in excerpt ? `${excerpt.view} ${excerpt.branch} ${excerpt.line} ${excerpt.head}` : excerpt, `branch feature/next 1 ${tip}`);
    assert.deepEqual(found["flow-diff path=next.txt branch=missing"], { problem: "Cannot show next.txt: The branch missing is not known locally." });
  });

  it("appends the excerpts of a final message, from the session or a Subagent, and nothing for other messages", async () => {
    const id = await host.create({ scope: repo });
    const session = backend.sessions[0]!;
    session.say("```flow-diff path=search.txt\n```", false);
    session.say("No reference.");
    session.say("```flow-diff path=search.txt\n```");
    const helper = session.beginSubagent("helper");
    helper.say("```flow-diff path=search.txt lines=1\n```");
    const appended = () => host.logFor(id).since(0).flatMap(({ event }) => event.type === "diff_excerpts" ? [event] : []);
    await until(() => appended().length === 2 || undefined);
    assert.deepEqual(Object.fromEntries(appended().map(event => [event.messageId, Object.keys(event.excerpts)])), {
      "msg-0": ["flow-diff path=search.txt"],
      [`${helper.subagentId}-msg-0`]: ["flow-diff path=search.txt lines=1"],
    });
  });
});

describe("Pull Request Tour", () => {
  const ref = { repo: "test/repo", number: 1, id: "PR_1" };
  let prHost: SessionHost;
  let prBackend: FakeBackend;
  let spent: string[][];

  beforeEach(async () => {
    const head = git(repo, "rev-parse", "HEAD").trim();
    const base = git(repo, "rev-parse", "main").trim();
    writeFileSync(join(root, "pr.json"), JSON.stringify({ data: { repository: { pullRequest: {
      id: "PR_1", number: 1, url: "https://github.com/test/repo/pull/1", title: "Search", baseRefName: "main", headRefOid: head, baseRefOid: base, headRefName: "feature/tour",
      state: "OPEN", isDraft: false, reviewDecision: null, updatedAt: "2026-01-01", closedAt: null, headRepository: { id: "R_repo" }, commits: { nodes: [] }, reviewThreads: { nodes: [] },
    } } } }));
    writeFileSync(join(root, "bin", "gh"), `#!/bin/sh\ncase "$1 $2" in\n'auth status') exit 0;;\n'repo view') echo '{"id":"R_repo","defaultBranchRef":{"name":"main"},"isFork":false}';;\n'api graphql') cat '${join(root, "pr.json")}';;\n*) echo '[]';;\nesac\n`);
    git(repo, "switch", "--quiet", "main");
    prHost = new SessionHost({ store: new TranscriptStore(join(root, "state")) });
    prBackend = new FakeBackend();
    prHost.registerBackend(prBackend);
    spent = [];
    prHost.recordSpend = (source, key, scope) => { spent.push([source, key, String(scope)]); };
  });

  afterEach(async () => { await prHost.shutdown(); });

  const prSubagent = (): Promise<FakeWorkflowSubagent> => until(() => prBackend.sessions.flatMap((session) => session.workflowSubagents)[0]);
  const checkouts = () => git(repo, "worktree", "list", "--porcelain").split("\n").filter((line) => line.startsWith("worktree ")).length;

  it("writes a Tour from a read-only checkout of the head, records its Spend and removes the checkout", async () => {
    assert.deepEqual(prHost.pullRequestTour(repo, ref), { state: "idle" });
    assert.equal(prHost.startPullRequestTour(repo, ref).state, "running");
    const tour = await prSubagent();
    const session = prBackend.sessions[0]!;
    assert.ok(session.scope.startsWith(join(root, "state", "worktrees", ".tours")));
    assert.ok(existsSync(join(session.scope, "search.txt")));
    assert.match(String(tour.options.input), /Branch: feature\/tour\nBase: main\n[\s\S]*\+search/);
    assert.equal(tour.options.modelId, "fake-1");
    tour.emit({ type: "spend", spend });
    await until(() => spent.length === 1 ? true : undefined);
    assert.equal(spent[0]![0], "tour");
    assert.equal(spent[0]![2], repo);
    tour.complete({ tour: "# Tour" });
    const view = await until(() => { const value = prHost.pullRequestTour(repo, ref); return value.state === "running" ? undefined : value; });
    assert.deepEqual(view, { state: "done", text: "# Tour", excerpts: {}, branch: "feature/tour", head: git(repo, "rev-parse", "feature/tour").trim(), repo: "test/repo" });
    await until(() => !existsSync(session.scope) && session.disposed ? true : undefined);
    assert.equal(checkouts(), 1);
  });

  it("changes diff references into hunks from the Pull Request range", async () => {
    prHost.startPullRequestTour(repo, ref);
    (await prSubagent()).complete({ tour: "```flow-diff path=search.txt\n```" });
    const view = await until(() => { const value = prHost.pullRequestTour(repo, ref); return value.state === "running" ? undefined : value; });
    const excerpt = view.state === "done" ? view.excerpts["flow-diff path=search.txt"] : undefined;
    assert.ok(excerpt && "hunks" in excerpt);
    assert.equal(excerpt.head, git(repo, "rev-parse", "feature/tour").trim());
    assert.deepEqual(excerpt.hunks[0]!.lines[1], { kind: "added", text: "+search", new: 1 });
  });

  it("removes the checkout when the Tour is cancelled", async () => {
    prHost.startPullRequestTour(repo, ref);
    await prSubagent();
    const scope = prBackend.sessions[0]!.scope;
    assert.deepEqual(prHost.cancelPullRequestTour(repo, ref), { state: "idle" });
    await until(() => !existsSync(scope) ? true : undefined);
    assert.equal(checkouts(), 1);
    assert.deepEqual(prHost.pullRequestTour(repo, ref), { state: "idle" });
  });

  it("gives an Agent Session in the Project the same Tour as the Project", async () => {
    const sessionId = await prHost.create({ scope: repo });
    assert.equal((await prHost.execute({ type: "start_tour", sessionId, pr: ref }) as TourView).state, "running");
    assert.equal(prHost.pullRequestTour(repo, ref).state, "running");
    (await prSubagent()).complete({ tour: "# Tour" });
    const view = await until(() => { const value = prHost.pullRequestTour(repo, ref); return value.state === "running" ? undefined : value; });
    assert.deepEqual(await prHost.execute({ type: "tour", sessionId, pr: ref }), view);
  });

  it("reads the Pull Request range for an Agent Session", async () => {
    const sessionId = await prHost.create({ scope: repo });
    const changes = await prHost.execute({ type: "pull_request_changes", sessionId, pr: ref }) as { files: { path: string }[]; range: { base: string; head: string } };
    assert.deepEqual(changes.files.map(file => file.path), ["search.txt"]);
    const diff = await prHost.execute({ type: "pull_request_diff", sessionId, pr: ref, path: "search.txt" }) as { text: string };
    assert.match(diff.text, /\+search/);
    assert.deepEqual(changes.range, { base: git(repo, "rev-parse", "main").trim(), head: git(repo, "rev-parse", "feature/tour").trim() });
    writeFileSync(join(root, "bin", "gh"), "#!/bin/sh\nexit 1\n");
    assert.deepEqual(await prHost.execute({ type: "pull_request_diff", sessionId, pr: ref, path: "search.txt", range: changes.range }), diff);
  });

  it("refuses a Project that is not a repository", () => {
    assert.throws(() => prHost.startPullRequestTour(root, ref), /not a git repository/);
  });
});
