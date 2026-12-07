import { head, run, GIT_READ_TIMEOUT_MS } from "./git.ts";
import { gh, type Gh } from "./github.ts";
import { changes, changesText, rangeText } from "./changes.ts";
import { resolveRepository } from "./repository.ts";

export const TOUR_INSTRUCTIONS = [
  "Give an in-depth tour of this branch's committed changes, with the diff shown for each change you discuss.",
  "Step through the functional implementation in the order it runs, not file by file.",
  "Include all important diffs. Put a short summary of the supporting changes at the bottom.",
  "Do not copy diff text. To show a diff, write an empty fence that names the file and a range of line numbers in the new file (old file for a deleted file):",
  "```flow-diff path=src/example.ts lines=40-72",
  "```",
  "Flow replaces each fence with the changes in the range and 3 lines of context. Give lines= for each change you discuss. Without lines=, Flow shows all changes in the file.",
  "The input has the branch, its base, the commits and the diff. Read files in the Scope only when the diff is not enough.",
  "Read only: do not edit, write, run commands or ask questions.",
  'Write the tour as markdown and return it as {"tour":"<markdown>"}.',
].join("\n");

export const TOUR_READ_TOOLS = ["Read", "Glob", "Grep", "read", "grep", "find", "ls"];

export async function tourInput(scope: string, github: Gh = gh): Promise<{ branch: string; head: string; repo: string; base: string; input: string }> {
  const branch = await head(scope);
  if (!branch.ok) throw new Error(branch.failure.message);
  if (branch.value.detached) throw new Error("HEAD is detached. Switch to a branch before you start a tour.");
  const sha = await run(scope, ["rev-parse", "HEAD"], GIT_READ_TIMEOUT_MS);
  if (!sha.ok) throw new Error(sha.failure.message);
  const repository = await resolveRepository(scope, branch.value.name, github);
  const listed = await changes(scope, "branch", undefined, github);
  if (listed.commits.length === 0) throw new Error("This branch has no committed changes to tour.");
  const base = await run(scope, ["rev-parse", `${listed.base}^{commit}`], GIT_READ_TIMEOUT_MS);
  if (!base.ok) throw new Error(base.failure.message);
  return {
    branch: branch.value.name,
    head: sha.value.trim(),
    repo: repository.head.repo,
    base: base.value.trim(),
    input: `Branch: ${branch.value.name}\nBase: ${listed.base}\n${await changesText(scope, "branch", undefined, undefined, github)}`,
  };
}

export async function pullRequestTourInput(scope: string, range: { base: string; head: string }, pr: { headRefName: string; baseRefName: string }): Promise<string> {
  const text = await rangeText(scope, range.base, range.head);
  if (!text) throw new Error("This pull request has no committed changes to tour.");
  return `Branch: ${pr.headRefName}\nBase: ${pr.baseRefName}\n${text}`;
}

export function tourText(raw: string): string {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && typeof (parsed as { tour?: unknown }).tour === "string") return (parsed as { tour: string }).tour;
  } catch {}
  return raw;
}
