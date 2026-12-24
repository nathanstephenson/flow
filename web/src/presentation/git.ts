import type { ChangesView, GitDiff, GitState, PullRequestSummary } from "../../../src/protocol/git.ts";

export type GitStep = "commit" | "push" | "pull_request";
export const stepLabels: Record<Exclude<GitStep, "commit">, string> = { push: "Push", pull_request: "Create pull request" };

export function gitSteps(git: GitState | undefined): GitStep[] {
  if (!git) return [];
  const steps: GitStep[] = git.changed > 0 ? ["commit"] : [];
  if (!git.github || !git.branch || !git.head || git.branch === git.defaultBranch) return steps;
  if (!git.upstream || git.ahead > 0) steps.push("push");
  else if (git.pr?.state !== "OPEN") steps.push("pull_request");
  return steps;
}

export function pullStep(git: GitState | undefined): "pull" | { diverged: string } | undefined {
  if (!git?.branch || git.behind === 0) return undefined;
  if (git.ahead > 0) return { diverged: gitSteps(git).includes("push") ? "This branch and its upstream have diverged." : "This branch and its upstream have diverged. Rebase or merge in the Shell." };
  return git.changed === 0 ? "pull" : undefined;
}

export function branchLine(git: GitState): string {
  return git.branch ?? `detached at ${git.head?.slice(0, 7)}`;
}

export function gitStateLine(git: GitState): string {
  return git.upstream ? `${git.ahead} ahead, ${git.behind} behind` : "No upstream branch";
}

export type PullRequestTone = "muted" | "positive" | "negative" | "pending" | "merged";
export type PullRequestIcon = "draft" | "open" | "merged" | "closed" | Exclude<PullRequestSummary["checks"], "none">;
export type PullRequestIndicator = { icon: PullRequestIcon; label: string; tone: PullRequestTone };

const states: Record<PullRequestSummary["state"], PullRequestIndicator> = { OPEN: { icon: "open", label: "Open", tone: "positive" }, MERGED: { icon: "merged", label: "Merged", tone: "merged" }, CLOSED: { icon: "closed", label: "Closed", tone: "negative" } };
const checkTones: Record<Exclude<PullRequestSummary["checks"], "none">, PullRequestTone> = { passing: "positive", failing: "negative", pending: "pending" };

export function pullRequestIndicators(pr: Pick<PullRequestSummary, "number" | "state" | "isDraft" | "checks">): { state: PullRequestIndicator; checks?: PullRequestIndicator; text: string } {
  const state = pr.state === "OPEN" && pr.isDraft ? { icon: "draft" as const, label: "Draft", tone: "muted" as const } : states[pr.state];
  const checks = pr.checks === "none" ? undefined : { icon: pr.checks, label: `Checks ${pr.checks}`, tone: checkTones[pr.checks] };
  return { state, ...(checks ? { checks } : {}), text: `Pull Request #${pr.number}. ${state.label}. ${checks?.label ?? "No checks"}.` };
}

export function diffNotice(diff: GitDiff, path: string): string {
  if (path.endsWith("/")) return "Directory. No text diff.";
  if ("binary" in diff) return "Binary file. No text diff.";
  if ("tooLarge" in diff) return "This diff is too large to show.";
  return "No text changes.";
}

export function noChanges(view: ChangesView): string {
  return view === "branch" ? "No changes on this branch." : "No uncommitted changes.";
}

export const SHOWN_FILES = 500;

export function moreFiles(hidden: number, committed?: number): string {
  const text = `${hidden.toLocaleString()} more ${hidden === 1 ? "file" : "files"}`;
  if (committed === undefined) return text;
  if (committed === 0) return `${text}, not included in the commit`;
  return `${text}, ${committed === hidden ? "" : `${committed.toLocaleString()} `}included in the commit`;
}

export function failureText(failure: unknown): string {
  return (failure instanceof Error ? failure.message : String(failure)).replace(/^\d{3}(?: [^:]*)?: /, "");
}

export type FileStatusTone = "added" | "changed" | "deleted" | "other";
const fileStatuses: Record<string, FileStatusTone> = { A: "added", M: "changed", R: "changed", D: "deleted" };

export function fileStatus(status: string): { glyph: string; tone: FileStatusTone } {
  if (status === "??") return { glyph: "A", tone: "added" };
  const code = status.trim();
  const tone = fileStatuses[code[0] ?? ""];
  return tone ? { glyph: code[0]!, tone } : { glyph: code, tone: "other" };
}

export function splitPath(path: string): { folder: string; name: string } {
  const slash = path.lastIndexOf("/", path.length - 2);
  return { folder: path.slice(0, slash + 1), name: path.slice(slash + 1) };
}
