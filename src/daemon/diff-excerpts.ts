import { run, GIT_READ_TIMEOUT_MS } from "./git.ts";
import { diff } from "./changes.ts";
import { readStatus } from "./git-state.ts";
import { excerptHunks, numberedDiff } from "../client/diff.ts";
import type { ChangesView, GitDiff, TourExcerpt } from "../protocol/git.ts";

export type ExcerptRead = (path: string, view: ChangesView | undefined) => Promise<{ view: ChangesView; diff: GitDiff }>;

export const hasDiffReference = (markdown: string): boolean => /^```flow-diff\s/m.test(markdown);

export async function diffExcerpts(markdown: string, head: string, read: ExcerptRead): Promise<Record<string, TourExcerpt>> {
  const diffs = new Map<string, ReturnType<ExcerptRead>>();
  const cached: ExcerptRead = (path, view) => {
    const key = `${view}:${path}`;
    if (!diffs.has(key)) diffs.set(key, read(path, view));
    return diffs.get(key)!;
  };
  const excerpts: Record<string, TourExcerpt> = {};
  for (const match of markdown.matchAll(/^```(flow-diff\s.*)$/gm)) {
    const info = match[1]!.trim();
    excerpts[info] ??= await excerpt(info, head, cached);
  }
  return excerpts;
}

export async function messageExcerpts(markdown: string, scope: string, pullRequestBase?: (branch: string) => string | undefined): Promise<Record<string, TourExcerpt>> {
  const sha = await run(scope, ["rev-parse", "HEAD"], GIT_READ_TIMEOUT_MS);
  let uncommitted: Promise<string[]> | undefined;
  return diffExcerpts(markdown, sha.ok ? sha.value.trim() : "", async (path, view) => {
    uncommitted ??= readStatus(scope).then(status => status.files.map(file => file.path));
    const chosen = view ?? ((await uncommitted).includes(path) ? "uncommitted" : "branch");
    return { view: chosen, diff: await diff(scope, chosen, path, pullRequestBase) };
  });
}

async function excerpt(info: string, head: string, read: ExcerptRead): Promise<TourExcerpt> {
  const path = /\bpath=(\S+)/.exec(info)?.[1];
  if (!path) return { problem: "This reference names no path." };
  const lines = /\blines=(\d+)(?:-(\d+))?/.exec(info);
  const range = lines ? { from: Number(lines[1]), to: Number(lines[2] ?? lines[1]) } : undefined;
  const asked = /\bview=(uncommitted|branch)\b/.exec(info)?.[1] as ChangesView | undefined;
  let shown: { view: ChangesView; diff: GitDiff };
  try {
    shown = await read(path, asked);
  } catch (error) {
    return { problem: `Cannot show ${path}: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!("text" in shown.diff)) return { problem: `${path} has no text diff.` };
  const { deleted, hunks } = numberedDiff(shown.diff.text);
  const chosen = excerptHunks(hunks, deleted, range);
  if (chosen.length === 0) return { problem: `No change to ${path}${range ? ` at lines ${range.from}-${range.to}` : ""}.` };
  const first = chosen[0]!;
  return { path, view: shown.view, line: range?.from ?? (deleted ? first.oldStart : first.newStart), deleted, head, hunks: chosen };
}
