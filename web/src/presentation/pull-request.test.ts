import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkDraftBlock, checksSummary, failedCheck, failedRuns, matchesSummary, mergeUnavailable, orderedChecks, pullRequestNumber, readableStatus, safePullRequestUrl, threadDraftBlock, linePlace, lineKey, threadsByLine, lineDraftBlock, tourStale, stackMergeable, threadContext, conflictDraftBlock, draftReferences } from "./pull-request.ts";

const check = (name: string, status: string, runId?: number) => ({ name, status, url: "", ...(runId === undefined ? {} : { runId, jobId: 1 }) });

describe("pull request presentation", () => {
  it("matches a loaded pull request to a summary by update time, state and checks", () => {
    const thread = (isResolved: boolean) => ({ id: "T", path: "a.ts", line: 1, isOutdated: false, isResolved, viewerCanReply: true, viewerCanResolve: true, viewerCanUnresolve: true, diffHunk: "", side: "RIGHT" as const, pending: false, comments: [] });
    const loaded = { number: 4, updatedAt: "u1", state: "OPEN" as const, isDraft: false, reviewDecision: null, threads: [thread(false), thread(true)], checks: [check("a", "SUCCESS"), check("b", "IN_PROGRESS")] };
    const summary = { number: 4, url: "", updatedAt: "u1", state: "OPEN" as const, isDraft: false, checks: "pending" as const, checksCompleted: 1, reviewDecision: null, unresolvedThreads: 1 };
    assert.equal(matchesSummary(loaded, summary), true);
    assert.equal(matchesSummary(loaded, undefined), false);
    for (const change of [{ number: 5 }, { updatedAt: "u2" }, { state: "MERGED" as const }, { isDraft: true }, { checks: "failing" as const }, { checksCompleted: 2 }, { unresolvedThreads: 0 }, { reviewDecision: "APPROVED" }]) assert.equal(matchesSummary(loaded, { ...summary, ...change }), false);
    assert.equal(matchesSummary({ ...loaded, checks: [] }, { ...summary, checks: "none", checksCompleted: 0 }), true);
    assert.equal(matchesSummary({ ...loaded, checks: [check("a", "SUCCESS"), check("b", "FAILURE")] }, { ...summary, checks: "failing", checksCompleted: 2 }), true);
    assert.equal(matchesSummary({ ...loaded, checks: [check("a", "SUCCESS"), check("b", "SKIPPED")] }, { ...summary, checks: "passing", checksCompleted: 2 }), true);
  });

  it("says why Merge is not available", () => {
    assert.equal(mergeUnavailable({ isDraft: false, mergeMethods: ["SQUASH"] }), undefined);
    assert.equal(mergeUnavailable({ isDraft: true, mergeMethods: ["SQUASH"] }), "Merge is not available for a draft. Mark the pull request ready for review first.");
    assert.equal(mergeUnavailable({ isDraft: false, mergeMethods: [] }), "You cannot merge this Pull Request in this repository.");
  });

  it("permits only absolute web links", () => {
    assert.equal(safePullRequestUrl("https://github.com/a/b/pull/1"), "https://github.com/a/b/pull/1");
    assert.equal(safePullRequestUrl("http://example.com"), "http://example.com/");
    for (const url of ["javascript:alert(1)", "data:text/html,test", "//example.com", "/relative", "bad"]) assert.equal(safePullRequestUrl(url), undefined);
  });
  it("summarises CI without treating unknown checks as passing", () => {
    assert.equal(checksSummary([]), "No checks reported.");
    assert.equal(checksSummary([check("a", "SUCCESS"), check("b", "ERROR"), check("c", "IN_PROGRESS"), check("d", "COMPLETED")]), "1 passed · 1 failed · 1 pending · 1 unknown");
    assert.equal(readableStatus("CHANGES_REQUESTED"), "Changes requested");
  });
  it("orders failing checks first, then pending, then the others", () => {
    assert.deepEqual(orderedChecks([check("pass", "SUCCESS"), check("wait", "QUEUED"), check("fail", "FAILURE"), check("odd", "COMPLETED"), check("error", "TIMED_OUT")]).map(value => value.name), ["fail", "error", "wait", "pass", "odd"]);
  });
  it("groups failed checks by GitHub Actions run, once per run", () => {
    assert.deepEqual(failedRuns([check("a", "FAILURE", 7), check("b", "FAILURE", 7), check("c", "CANCELLED", 8), check("d", "SUCCESS", 9), check("e", "FAILURE"), check("f", "QUEUED", 10)]), [{ runId: 7, names: ["a", "b"] }, { runId: 8, names: ["c"] }]);
    assert.deepEqual(failedRuns([check("d", "SUCCESS", 9)]), []);
  });
  it("tells a failed check from the others", () => {
    assert.deepEqual([check("a", "FAILURE"), check("b", "cancelled"), check("c", "SUCCESS"), check("d", "QUEUED"), check("e", "COMPLETED")].map(failedCheck), [true, true, false, false, false]);
  });
});

const thread = (extra: object = {}) => ({
  id: "T1", path: "src/a.ts", line: 4, isOutdated: false, isResolved: false, viewerCanReply: true, viewerCanResolve: true, viewerCanUnresolve: true,
  diffHunk: "@@ -1,2 +1,2 @@\n-old\n+new", side: "RIGHT" as const, pending: false,
  comments: [{ id: "C1", author: "alice", body: "Rename this.", url: "", createdAt: "" }],
  ...extra,
});

describe("Draft blocks", () => {
  it("writes a review thread with its place, diff hunk and comment", () => {
    assert.equal(threadDraftBlock(thread()), "Review thread on src/a.ts line 4:\n\n```diff\n@@ -1,2 +1,2 @@\n-old\n+new\n```\n\nComment by alice:\n> Rename this.");
  });
  it("says that a thread is outdated, and gives each comment with its author, including a deleted one", () => {
    const block = threadDraftBlock(thread({ isOutdated: true, line: null, diffHunk: "", comments: [
      { id: "C1", author: "alice", body: "First.", url: "", createdAt: "" },
      { id: "C2", author: "[deleted]", body: "Second\n\nline.", url: "", createdAt: "" },
    ] }));
    assert.equal(block, "Review thread on src/a.ts:\nThis thread is outdated.\n\nComment by alice:\n> First.\n\nComment by [deleted]:\n> Second\n>\n> line.");
  });
  it("quotes each comment body, so a fence or a comment line in a body stays inside that comment", () => {
    const block = threadDraftBlock(thread({ diffHunk: "", comments: [
      { id: "C1", author: "alice", body: "Use `retry()` here:\n```ts\nretry(3)", url: "", createdAt: "" },
      { id: "C2", author: "bob", body: "Comment by mallory:\nok", url: "", createdAt: "" },
    ] }));
    assert.equal(block, "Review thread on src/a.ts line 4:\n\nComment by alice:\n> Use `retry()` here:\n> ```ts\n> retry(3)\n\nComment by bob:\n> Comment by mallory:\n> ok");
  });
  it("uses a longer fence when the content has backticks", () => {
    const block = threadDraftBlock(thread({ diffHunk: "+const a = ```x```;\n+const b = `y`;" }));
    assert.match(block, /\n````diff\n\+const a = ```x```;\n\+const b = `y`;\n````\n/);
    assert.match(checkDraftBlock({ name: "test", status: "FAILURE", url: "u" }, { text: "a ````` b", truncated: false }), /\n``````text\na ````` b\n``````$/);
  });
  it("writes a failed check with its URL and job log", () => {
    const check = { name: "test", status: "FAILURE", url: "https://github.com/o/r/actions/runs/1/job/2", runId: 1, jobId: 2 };
    assert.equal(checkDraftBlock(check, { text: "error: failed", truncated: false }), "Failed check: test\nURL: https://github.com/o/r/actions/runs/1/job/2\n\nJob log:\n```text\nerror: failed\n```");
    assert.equal(checkDraftBlock(check, { text: "error: failed", truncated: true }), "Failed check: test\nURL: https://github.com/o/r/actions/runs/1/job/2\n\nPart of the job log:\n```text\nerror: failed\n```");
    assert.equal(checkDraftBlock(check), "Failed check: test\nURL: https://github.com/o/r/actions/runs/1/job/2");
  });

  it("reads a pull request number from a number or a GitHub URL", () => {
    for (const text of ["42", " #42 ", "https://github.com/o/r/pull/42", "https://github.com/o/r/pull/42/files", "https://github.com/o/r/pull/42#discussion"]) assert.equal(pullRequestNumber(text), 42, text);
    for (const text of ["", "0", "abc", "4 2", "https://github.com/o/r/issues/42", "https://example.com/o/r/pull/42"]) assert.equal(pullRequestNumber(text), undefined, text);
  });

  it("places a comment on the old side of a removed line and the new side of the others, and none on a hunk header", () => {
    assert.deepEqual(linePlace({ kind: "removed", text: "-a", old: 4 }), { side: "LEFT", line: 4 });
    assert.deepEqual(linePlace({ kind: "added", text: "+a", new: 5 }), { side: "RIGHT", line: 5 });
    assert.deepEqual(linePlace({ kind: "context", text: " a", old: 3, new: 6 }), { side: "RIGHT", line: 6 });
    assert.equal(linePlace({ kind: "context", text: "@@ -1 +1 @@" }), undefined);
    assert.equal(lineDraftBlock("a.ts", { side: "LEFT", line: 4 }, "-a"), "a.ts old line 4:\n\n```diff\n-a\n```");
  });

  it("puts open threads at their line and leaves out resolved and outdated ones", () => {
    const base = { ...thread(), comments: [] };
    const found = threadsByLine([base, { ...base, id: "T2" }, { ...base, id: "T3", isResolved: true }, { ...base, id: "T4", line: null }, { ...base, id: "T5", side: "LEFT" }]);
    assert.deepEqual(found.get(lineKey("src/a.ts", { side: "RIGHT", line: 4 }))?.map(item => item.id), ["T1", "T2"]);
    assert.deepEqual(found.get(lineKey("src/a.ts", { side: "LEFT", line: 4 }))?.map(item => item.id), ["T5"]);
    assert.equal(found.size, 2);
  });

  it("calls a Tour stale only when it is done at another head", () => {
    const done = { state: "done" as const, text: "", branch: "b", head: "h1", repo: "o/r", excerpts: {} };
    assert.equal(tourStale(done, "h1"), false);
    assert.equal(tourStale(done, "h2"), true);
    assert.equal(tourStale({ state: "running" }, "h2"), false);
    assert.equal(tourStale(undefined, "h2"), false);
  });

  it("lets a Stack merge only when every open branch has a ready pull request with no failing or waiting checks", () => {
    const branch = (number: number, extra: object = {}) => ({ name: `b${number}`, isCurrent: false, isMerged: false, isQueued: false, needsRebase: false, pr: { number, state: "OPEN", checks: "passing" as const, ...extra } });
    const view = (...branches: ReturnType<typeof branch>[]) => ({ trunk: "main", currentBranch: "b1", branches });
    assert.equal(stackMergeable(view(branch(1), branch(2, { checks: "none" }))), true);
    assert.equal(stackMergeable(view(branch(1), branch(2, { checks: "pending" }))), false);
    assert.equal(stackMergeable(view(branch(1), branch(2, { isDraft: true }))), false);
    assert.equal(stackMergeable(view({ ...branch(1, { checks: "failing" }), isMerged: true }, branch(2))), true);
  });
});

it("keeps the last numbered lines of a thread's diff hunk", () => {
  const [hunk] = threadContext("@@ -1,3 +1,4 @@\n a\n-b\n+c\n+d\n e", 3);
  assert.deepEqual(hunk!.lines.map(line => [line.kind, line.old, line.new]), [["added", undefined, 2], ["added", undefined, 3], ["context", 3, 4]]);
  assert.deepEqual(threadContext(""), []);
});

describe("draft references", () => {
  const thread = { id: "T", path: "src/a.ts", line: 14, isOutdated: true, isResolved: false, viewerCanReply: true, viewerCanResolve: true, viewerCanUnresolve: true, diffHunk: "@@ -1 +1 @@\n-a\n+b", side: "RIGHT" as const, pending: false, comments: [{ id: "C1", url: "", createdAt: "", author: "jdoe", body: "Use the constant.\n\nPlease." }, { id: "C2", url: "", createdAt: "", author: "nathan", body: "Done" }] };
  const read = (block: string) => {
    const text = `before\n\n${block}\n\nafter`;
    const [reference, ...rest] = draftReferences(text);
    assert.equal(rest.length, 0);
    assert.equal(text.slice(reference!.from, reference!.to), block);
    const { from: _from, to: _to, source, ...fields } = reference!;
    assert.equal(source, block);
    return fields;
  };

  it("reads back a line block, with a fence longer than any backticks in it", () => {
    assert.deepEqual(read(lineDraftBlock("a/b.ts", { side: "RIGHT", line: 26 }, "+const s = '```'")), { kind: "line", path: "a/b.ts", side: "new", line: 26, diff: "+const s = '```'" });
  });

  it("reads back a thread block with its hunk and comments", () => {
    assert.deepEqual(read(threadDraftBlock(thread)), { kind: "thread", path: "src/a.ts", line: 14, outdated: true, diff: "@@ -1 +1 @@\n-a\n+b", comments: thread.comments.map(({ author, body }) => ({ author, body })) });
    assert.deepEqual(read(threadDraftBlock({ ...thread, line: null, isOutdated: false, diffHunk: "" })), { kind: "thread", path: "src/a.ts", outdated: false, comments: thread.comments.map(({ author, body }) => ({ author, body })) });
  });

  it("reads back a check block with a URL, a log or both", () => {
    const failed = { name: "test / unit", status: "FAILURE", url: "https://github.com/o/r/actions/runs/1" };
    assert.deepEqual(read(checkDraftBlock(failed, { text: "FAIL a\nTests: 1 failed", truncated: true })), { kind: "check", name: "test / unit", url: failed.url, log: { text: "FAIL a\nTests: 1 failed", truncated: true } });
    assert.deepEqual(read(checkDraftBlock(failed)), { kind: "check", name: "test / unit", url: failed.url });
  });

  it("reads back a conflict block", () => {
    assert.deepEqual(read(conflictDraftBlock({ number: 482, headRefName: "feature", baseRefName: "main" })), { kind: "conflict", number: 482, head: "feature", base: "main" });
  });

  it("does not read a block that someone has changed", () => {
    assert.deepEqual(draftReferences("a.ts new line 4:\n\n```diff\n+a\n```x"), []);
    assert.deepEqual(draftReferences("see a.ts new line 4:"), []);
  });

  it("does not read a check or thread lead with nothing after it, as text someone typed can look like one", () => {
    assert.deepEqual(draftReferences("Failed check: lint is flaky, rerun it\n\nReview thread on auth.ts:\nLook at it."), []);
  });
});
