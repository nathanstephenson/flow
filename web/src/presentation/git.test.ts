import assert from "node:assert/strict";
import { it } from "node:test";
import { branchLine, diffNotice, failureText, fileStatus, splitPath, gitStateLine, gitSteps, noChanges, pullRequestIndicators, pullStep } from "./git.ts";

const local = { revision: "r", branch: "feature", head: "0123456789abcdef", changed: 0, ahead: 2, behind: 1, upstream: true, github: true as const };
const { branch: _branch, ...detached } = local;
const { head: _head, ...unborn } = local;
const pr = { number: 12, url: "https://github.com/test/repo/pull/12", state: "OPEN" as const, isDraft: false, checks: "pending" as const, checksCompleted: 0, reviewDecision: null, unresolvedThreads: 0, updatedAt: "2025-01-01" };

it("shows the branch, ahead and behind", () => {
  assert.equal(branchLine(local), "feature");
  assert.equal(branchLine(detached), "detached at 0123456");
  assert.equal(gitStateLine(local), "2 ahead, 1 behind");
  assert.equal(gitStateLine({ ...local, upstream: false }), "No upstream branch");
});

it("lists the Git steps that apply, the next step first", () => {
  const clean = { ...local, defaultBranch: "main", ahead: 0, behind: 0 };
  assert.deepEqual(gitSteps(undefined), []);
  assert.deepEqual(gitSteps({ ...clean, changed: 2 }), ["commit", "pull_request"]);
  assert.deepEqual(gitSteps({ ...clean, changed: 2, ahead: 1 }), ["commit", "push"]);
  assert.deepEqual(gitSteps({ ...clean, upstream: false }), ["push"]);
  assert.deepEqual(gitSteps({ ...clean, ahead: 1 }), ["push"]);
  assert.deepEqual(gitSteps({ ...clean, ahead: 1, behind: 2 }), ["push"]);
  assert.deepEqual(gitSteps({ ...clean, behind: 2 }), ["pull_request"]);
  assert.deepEqual(gitSteps(clean), ["pull_request"]);
  assert.deepEqual(gitSteps({ ...clean, pr: { ...pr, state: "CLOSED" } }), ["pull_request"]);
  assert.deepEqual(gitSteps({ ...clean, pr: { ...pr, state: "MERGED" } }), ["pull_request"]);
  assert.deepEqual(gitSteps({ ...clean, pr }), []);
  assert.deepEqual(gitSteps({ ...clean, pr: { ...pr, isDraft: true } }), []);
  assert.deepEqual(gitSteps({ ...clean, branch: "main", ahead: 1, upstream: false }), []);
  assert.deepEqual(gitSteps({ ...clean, branch: "main", changed: 1 }), ["commit"]);
  assert.deepEqual(gitSteps({ ...detached, ahead: 0, behind: 0, upstream: false }), []);
  assert.deepEqual(gitSteps({ ...unborn, ahead: 0, behind: 0, upstream: false }), []);
  const { github: _github, ...noGitHub } = clean;
  assert.deepEqual(gitSteps({ ...noGitHub, changed: 2, ahead: 1 }), ["commit"]);
  assert.deepEqual(gitSteps({ ...noGitHub, upstream: false }), []);
  assert.deepEqual(gitSteps(noGitHub), []);
});

it("offers Pull only when the branch is behind, clean and not diverged", () => {
  const clean = { ...local, ahead: 0, behind: 0 };
  assert.equal(pullStep(undefined), undefined);
  assert.equal(pullStep(clean), undefined);
  assert.equal(pullStep({ ...clean, behind: 2 }), "pull");
  assert.equal(pullStep({ ...clean, behind: 2, changed: 1 }), undefined);
  assert.equal(pullStep({ ...detached, ahead: 0 }), undefined);
  const diverged = { diverged: "This branch and its upstream have diverged." };
  assert.deepEqual(pullStep({ ...clean, ahead: 1, behind: 2 }), diverged);
  assert.deepEqual(pullStep({ ...clean, ahead: 1, behind: 2, changed: 1 }), diverged);
  assert.deepEqual(pullStep({ ...clean, defaultBranch: "feature", ahead: 1, behind: 2 }), { diverged: "This branch and its upstream have diverged. Rebase or merge in the Shell." });
  const { github: _github, ...withoutGitHub } = clean;
  assert.deepEqual(pullStep({ ...withoutGitHub, ahead: 1, behind: 2 }), { diverged: "This branch and its upstream have diverged. Rebase or merge in the Shell." });
});

it("names diffs that have no text and empty views", () => {
  assert.equal(diffNotice({ binary: true }, "a.png"), "Binary file. No text diff.");
  assert.equal(diffNotice({ binary: true }, "nested/"), "Directory. No text diff.");
  assert.equal(diffNotice({ tooLarge: true }, "a.txt"), "This diff is too large to show.");
  assert.equal(diffNotice({ text: "" }, "a.txt"), "No text changes.");
  assert.equal(noChanges("uncommitted"), "No uncommitted changes.");
  assert.equal(noChanges("branch"), "No changes on this branch.");
});

it("gives the pull request state and check status an icon, a tone and words", () => {
  for (const [state, isDraft, icon, label, tone] of [["OPEN", true, "draft", "Draft", "muted"], ["OPEN", false, "open", "Open", "positive"], ["MERGED", false, "merged", "Merged", "merged"], ["CLOSED", false, "closed", "Closed", "negative"], ["CLOSED", true, "closed", "Closed", "negative"]] as const) {
    assert.deepEqual(pullRequestIndicators({ ...pr, state, isDraft }).state, { icon, label, tone });
  }
  for (const [checks, label, tone] of [["passing", "Checks passing", "positive"], ["failing", "Checks failing", "negative"], ["pending", "Checks pending", "pending"]] as const) {
    assert.deepEqual(pullRequestIndicators({ ...pr, checks }).checks, { icon: checks, label, tone });
  }
  assert.equal(pullRequestIndicators({ ...pr, checks: "none" }).checks, undefined);
  assert.equal(pullRequestIndicators({ ...pr, number: 178, isDraft: true, checks: "passing" }).text, "Pull Request #178. Draft. Checks passing.");
  assert.equal(pullRequestIndicators({ ...pr, state: "MERGED", checks: "none" }).text, "Pull Request #12. Merged. No checks.");
});

it("shows only the host's message of a failed command", () => {
  assert.equal(failureText(new Error("409 Conflict: This Scope has uncommitted changes.")), "This Scope has uncommitted changes.");
  assert.equal(failureText(new Error("500 Internal Server Error")), "500 Internal Server Error");
  assert.equal(failureText(new Error("Could not reach the Session Host.")), "Could not reach the Session Host.");
  assert.equal(failureText("409 Conflict: Refused: try again."), "Refused: try again.");
  assert.equal(failureText(new Error("409: This Scope has uncommitted changes.")), "This Scope has uncommitted changes.");
});

it("shows a file status as one coloured letter", () => {
  assert.deepEqual(fileStatus("??"), { glyph: "A", tone: "added" });
  assert.deepEqual(fileStatus("A"), { glyph: "A", tone: "added" });
  assert.deepEqual(fileStatus(" M"), { glyph: "M", tone: "changed" });
  assert.deepEqual(fileStatus("MM"), { glyph: "M", tone: "changed" });
  assert.deepEqual(fileStatus("R"), { glyph: "R", tone: "changed" });
  assert.deepEqual(fileStatus(" D"), { glyph: "D", tone: "deleted" });
  assert.deepEqual(fileStatus("UU"), { glyph: "UU", tone: "other" });
});

it("splits a path into its folder and file name", () => {
  assert.deepEqual(splitPath("src/web/a.ts"), { folder: "src/web/", name: "a.ts" });
  assert.deepEqual(splitPath("a.ts"), { folder: "", name: "a.ts" });
  assert.deepEqual(splitPath("src/dir/"), { folder: "src/", name: "dir/" });
});
