import { head as currentBranch, run, GIT_READ_TIMEOUT_MS } from "./git.ts";
import { branchDiff, diff } from "./changes.ts";
import { readStatus } from "./git-state.ts";
import { excerptHunks, numberedDiff } from "../client/diff.ts";
import type { ChangesView, GitDiff, TourExcerpt } from "../protocol/git.ts";

export type ExcerptRead = (path: string, view: ChangesView | undefined, branch?: string) => Promise<{ view: ChangesView; diff: GitDiff; head?: string; branch?: string }>;

export const hasDiffReference = (markdown: string): boolean => /^[ \t]*```flow-diff\s/m.test(markdown);

export async function diffExcerpts(markdown: string, head: string, read: ExcerptRead): Promise<Record<string, TourExcerpt>> {
  const diffs = new Map<string, ReturnType<ExcerptRead>>();
  const cached: ExcerptRead = (path, view, branch) => {
    const key = `${view}:${branch}:${path}`;
    if (!diffs.has(key)) diffs.set(key, read(path, view, branch));
    return diffs.get(key)!;
  };
  const excerpts: Record<string, TourExcerpt> = {};
  for (const match of markdown.matchAll(/^[ \t]*```(flow-diff\s.*)$/gm)) {
    const info = match[1]!.trim();
    excerpts[info] ??= await excerpt(info, head, cached);
  }
  return excerpts;
}

export async function messageExcerpts(markdown: string, scope: string, pullRequestBase?: (branch: string) => string | undefined): Promise<Record<string, TourExcerpt>> {
  const sha = await run(scope, ["rev-parse", "HEAD"], GIT_READ_TIMEOUT_MS);
  let uncommitted: Promise<string[]> | undefined;
  let checkedOut: Promise<string | undefined> | undefined;
  return diffExcerpts(markdown, sha.ok ? sha.value.trim() : "", async (path, view, branch) => {
    if (branch) return { view: "branch", branch, ...await branchDiff(scope, branch, path, pullRequestBase) };
    uncommitted ??= readStatus(scope).then(status => status.files.map(file => file.path));
    const chosen = view ?? ((await uncommitted).includes(path) ? "uncommitted" : "branch");
    const shown = { view: chosen, diff: await diff(scope, chosen, path, pullRequestBase) };
    if (chosen === "uncommitted") return shown;
    checkedOut ??= currentBranch(scope).then(found => found.ok && !found.value.detached ? found.value.name : undefined);
    const name = await checkedOut;
    return name ? { ...shown, branch: name } : shown;
  });
}

async function excerpt(info: string, head: string, read: ExcerptRead): Promise<TourExcerpt> {
  const path = /\bpath=(\S+)/.exec(info)?.[1];
  if (!path) return { problem: "This reference names no path." };
  const lines = /\blines=(\d+)(?:-(\d+))?/.exec(info);
  const range = lines ? { from: Number(lines[1]), to: Number(lines[2] ?? lines[1]) } : undefined;
  const asked = /\bview=(uncommitted|branch)\b/.exec(info)?.[1] as ChangesView | undefined;
  const branch = /\bbranch=(\S+)/.exec(info)?.[1];
  let shown: Awaited<ReturnType<ExcerptRead>>;
  try {
    shown = await read(path, asked, branch);
  } catch (error) {
    return { problem: `Cannot show ${path}: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!("text" in shown.diff)) return { problem: `${path} has no text diff.` };
  const { deleted, hunks } = numberedDiff(shown.diff.text);
  const chosen = excerptHunks(hunks, deleted, range);
  if (chosen.length === 0) return { problem: `No change to ${path}${range ? ` at lines ${range.from}-${range.to}` : ""}.` };
  const first = chosen[0]!;
  return { path, view: shown.view, ...(shown.branch ? { branch: shown.branch } : {}), line: range?.from ?? (deleted ? first.oldStart : first.newStart), deleted, head: shown.head ?? head, hunks: chosen };
}
