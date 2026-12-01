import { head, run, GIT_READ_TIMEOUT_MS } from "./git.ts";
import { gh, type Gh } from "./github.ts";
import { changes, changesText, rangeText } from "./changes.ts";
import { resolveRepository } from "./repository.ts";
import { excerptHunks, numberedDiff } from "../client/diff.ts";
import type { GitDiff, TourExcerpt } from "../protocol/git.ts";

export const TOUR_INSTRUCTIONS = [
  "Give an in-depth tour of this branch's committed changes, with the diff shown for each change you discuss.",
  "Step through the functional implementation in the order it runs, not file by file.",
  "Include all important diffs. Put a short summary of the supporting changes at the bottom.",
  "Do not copy diff text. To show a diff, write an empty fence that names the file and a range of line numbers in the new file (old file for a deleted file):",
  "```flow-diff path=src/example.ts lines=40-72",
  "```",
  "Flow replaces each fence with the complete hunks that overlap the range. Without lines=, Flow shows all hunks of the file.",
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

export async function tourExcerpts(markdown: string, head: string, read: (path: string) => Promise<GitDiff>): Promise<Record<string, TourExcerpt>> {
  const diffs = new Map<string, Promise<GitDiff>>();
  const cached = (path: string) => {
    if (!diffs.has(path)) diffs.set(path, read(path));
    return diffs.get(path)!;
  };
  const excerpts: Record<string, TourExcerpt> = {};
  for (const match of markdown.matchAll(/^```(flow-diff\s.*)$/gm)) {
    const info = match[1]!.trim();
    excerpts[info] ??= await excerpt(info, head, cached);
  }
  return excerpts;
}

async function excerpt(info: string, head: string, read: (path: string) => Promise<GitDiff>): Promise<TourExcerpt> {
  const path = /\bpath=(\S+)/.exec(info)?.[1];
  if (!path) return { problem: "This reference names no path." };
  const lines = /\blines=(\d+)(?:-(\d+))?/.exec(info);
  const range = lines ? { from: Number(lines[1]), to: Number(lines[2] ?? lines[1]) } : undefined;
  let shown: GitDiff;
  try {
    shown = await read(path);
  } catch (error) {
    return { problem: `Cannot show ${path}: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!("text" in shown)) return { problem: `${path} has no text diff.` };
  const { deleted, hunks } = numberedDiff(shown.text);
  const chosen = excerptHunks(hunks, deleted, range);
  if (chosen.length === 0) return { problem: `No change to ${path}${range ? ` at lines ${range.from}-${range.to}` : ""}.` };
  const first = chosen[0]!;
  return { path, line: range?.from ?? (deleted ? first.oldStart : first.newStart), deleted, head, hunks: chosen };
}
