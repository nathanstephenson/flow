import { lstat, readFile, readlink } from "node:fs/promises";
import { resolve } from "node:path";
import { head, run, GIT_READ_TIMEOUT_MS } from "./git.ts";
import { gh, type Gh } from "./github.ts";
import { git, localRepository, resolveRepository } from "./repository.ts";
import { readStatus } from "./git-state.ts";
import { localStack, localStacks, stackParent } from "./stack-metadata.ts";
import type { ChangesView, GitChanges, GitDiff, GitFile } from "../protocol/git.ts";

const SIDE_LIMIT = 250_000;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

async function files(scope: string): Promise<GitFile[]> {
  return (await readStatus(scope)).files;
}

async function baseRef(scope: string, remote: string, branch: string, preferLocal: boolean): Promise<string | undefined> {
  const refs = [`refs/heads/${branch}`, `refs/remotes/${remote}/${branch}`];
  for (const ref of preferLocal ? refs : refs.reverse()) {
    if ((await run(scope, ["rev-parse", "--verify", "--quiet", ref], GIT_READ_TIMEOUT_MS)).ok) return ref;
  }
  return undefined;
}

async function rangeFiles(scope: string, base: string, to: string): Promise<GitFile[]> {
  const raw = (await git(scope, ["diff", "--name-status", "-z", "--no-renames", `${base}...${to}`, "--"])).split("\0").filter(Boolean);
  const files: GitFile[] = [];
  for (let index = 0; index < raw.length; index += 2) files.push({ status: raw[index]!, path: raw[index + 1]! });
  return files;
}

async function rangeCommits(scope: string, base: string, to: string): Promise<string[]> {
  return (await git(scope, ["log", "--format=%h %s", `${base}..${to}`, "--"])).trim().split("\n").filter(Boolean);
}

export async function rangeChanges(scope: string, base: string, to: string): Promise<GitChanges> {
  return { files: await rangeFiles(scope, base, to), commits: await rangeCommits(scope, base, to) };
}

type PullRequestBase = (branch: string) => string | undefined;

async function branchBase(scope: string, pullRequestBase: PullRequestBase | undefined, github: Gh): Promise<string> {
  const current = await head(scope);
  return baseOf(scope, current.ok && !current.value.detached ? current.value.name : undefined, pullRequestBase, github);
}

async function baseOf(scope: string, branch: string | undefined, pullRequestBase: PullRequestBase | undefined, github: Gh): Promise<string> {
  const repository = await resolveRepository(scope, branch, github);
  const stack = branch === undefined ? undefined : await localStack(scope, branch);
  const parent = stack && stackParent(stack, branch!);
  const name = (branch === undefined ? undefined : pullRequestBase?.(branch)) ?? parent ?? repository.base.defaultBranch;
  const ref = await baseRef(scope, repository.remote, name, name === parent);
  if (!ref) throw new Error(`The base branch ${name} is not known locally. Fetch ${name} from ${repository.remote} to show the branch changes.`);
  return ref;
}

export async function changes(scope: string, view: ChangesView, pullRequestBase?: PullRequestBase, github: Gh = gh): Promise<GitChanges> {
  if (view !== "branch") return { files: await files(scope), commits: [] };
  const base = await branchBase(scope, pullRequestBase, github);
  const range = await rangeChanges(scope, base, "HEAD");
  return { ...range, files: await withLineCounts(scope, range.files, `${base}...HEAD`), base: base.replace(/^refs\/(heads|remotes)\//, "") };
}

export async function withLineCounts(scope: string, listed: GitFile[], from: string | undefined): Promise<GitFile[]> {
  const numstat = await run(scope, ["diff", "--numstat", "-z", "--no-renames", from ?? EMPTY_TREE, "--"], GIT_READ_TIMEOUT_MS);
  const counts = new Map<string, Pick<GitFile, "added" | "removed">>();
  for (const record of numstat.ok ? numstat.value.split("\0") : []) {
    const counted = /^(\d+)\t(\d+)\t(.*)$/s.exec(record);
    if (counted) counts.set(counted[3]!, { added: Number(counted[1]), removed: Number(counted[2]) });
  }
  return Promise.all(listed.map(async file => {
    const count = file.status === "??" ? await untrackedLines(scope, file.path) : counts.get(file.path);
    return count ? { ...file, ...count } : file;
  }));
}

async function untrackedLines(scope: string, path: string): Promise<Pick<GitFile, "added" | "removed"> | undefined> {
  const full = resolve(scope, path);
  const stat = await lstat(full).catch(() => undefined);
  if (!stat?.isFile() || stat.size > SIDE_LIMIT) return undefined;
  const content = await readFile(full).catch(() => undefined);
  if (!content || content.includes(0)) return undefined;
  const text = content.toString("utf8");
  return { added: (text.match(/\n/g)?.length ?? 0) + (text === "" || text.endsWith("\n") ? 0 : 1), removed: 0 };
}

function added(path: string, content: string): string {
  const lines = content.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const hunk = lines.length === 0 ? "" : `@@ -0,0 +1,${lines.length} @@\n${lines.map(line => `+${line}`).join("")}${content.endsWith("\n") ? "" : "\n\\ No newline at end of file\n"}`;
  return `--- /dev/null\n+++ b/${path}\n${hunk}`;
}

async function untracked(scope: string, path: string): Promise<GitDiff> {
  const full = resolve(scope, path);
  const stat = await lstat(full);
  if (stat.isSymbolicLink()) return { text: added(path, await readlink(full)) };
  if (!stat.isFile()) return { binary: true };
  if (stat.size > SIDE_LIMIT) return { tooLarge: true };
  const content = await readFile(full);
  if (content.includes(0)) return { binary: true };
  return { text: added(path, content.toString("utf8")) };
}

async function blobSize(scope: string, object: string): Promise<number> {
  const size = await run(scope, ["cat-file", "-s", object], GIT_READ_TIMEOUT_MS);
  return size.ok ? Number(size.value) : 0;
}

export async function diff(scope: string, view: ChangesView, path: string, pullRequestBase?: PullRequestBase, github: Gh = gh): Promise<GitDiff> {
  return fileDiff(scope, path, view === "branch" ? await branchBase(scope, pullRequestBase, github) : undefined, "HEAD");
}

export async function branchDiff(scope: string, branch: string, path: string, pullRequestBase?: PullRequestBase, github: Gh = gh): Promise<{ diff: GitDiff; head: string }> {
  const tip = await run(scope, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`], GIT_READ_TIMEOUT_MS);
  if (!tip.ok) throw new Error(`The branch ${branch} is not known locally.`);
  const head = tip.value.trim();
  return { diff: await fileDiff(scope, path, await baseOf(scope, branch, pullRequestBase, github), head), head };
}

export async function fileDiff(scope: string, path: string, base: string | undefined, to: string): Promise<GitDiff> {
  const listed = base ? await rangeFiles(scope, base, to) : await files(scope);
  const file = listed.find(item => item.path === path);
  if (!file) throw new Error("This file is not in the list of changes. Read the list again.");
  if (file.status === "??") return untracked(scope, path);
  const from = base ? (await git(scope, ["merge-base", base, to])).trim() : (await run(scope, ["rev-parse", "--verify", "--quiet", "HEAD"], GIT_READ_TIMEOUT_MS)).ok ? "HEAD" : EMPTY_TREE;
  const oldSize = await blobSize(scope, `${from}:${path}`);
  const newSize = base ? await blobSize(scope, `${to}:${path}`) : (await lstat(resolve(scope, path)).catch(() => undefined))?.size ?? 0;
  if (oldSize > SIDE_LIMIT || newSize > SIDE_LIMIT) return { tooLarge: true };
  const range = base ? [from, to] : [from];
  const numstat = await git(scope, ["--literal-pathspecs", "diff", "--numstat", ...range, "--", path]);
  if (numstat.startsWith("-\t-\t")) return { binary: true };
  return { text: await git(scope, ["--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-relative", "--src-prefix=a/", "--dst-prefix=b/", ...range, "--", path]) };
}

export async function canNameBranch(scope: string, branch: string, remote: string, pullRequest: boolean): Promise<boolean> {
  if (pullRequest) return false;
  if ((await localStacks(scope)).some(stack => stack.trunk.branch === branch || stack.branches.some(item => item.branch === branch))) return false;
  return !(await run(scope, ["show-ref", "--verify", "--quiet", `refs/remotes/${remote}/${branch}`], GIT_READ_TIMEOUT_MS)).ok;
}

export async function commitContext(scope: string, branch: string | undefined, pullRequest: (branch: string) => boolean): Promise<Pick<GitChanges, "branch" | "defaultBranch" | "canRename">> {
  const repository = await localRepository(scope, branch).catch(() => undefined);
  const defaultBranch = repository?.defaultBranches[0];
  const canRename = Boolean(branch && repository?.github && defaultBranch && !repository.defaultBranches.includes(branch) && await canNameBranch(scope, branch, repository.remote, pullRequest(branch)));
  return { ...(branch ? { branch } : {}), ...(defaultBranch ? { defaultBranch } : {}), canRename };
}

export async function changesText(scope: string, view: ChangesView, paths: string[] | undefined, pullRequestBase?: PullRequestBase, github: Gh = gh): Promise<string> {
  return textOf(await changes(scope, view, pullRequestBase, github), paths, path => diff(scope, view, path, pullRequestBase, github));
}

export async function rangeText(scope: string, base: string, to: string): Promise<string> {
  return textOf(await rangeChanges(scope, base, to), undefined, path => fileDiff(scope, path, base, to));
}

async function textOf(listed: GitChanges, paths: string[] | undefined, read: (path: string) => Promise<GitDiff>): Promise<string> {
  let text = listed.commits.length > 0 ? `Commits:\n${listed.commits.join("\n")}\n` : "";
  for (const file of listed.files) {
    if (paths && !paths.includes(file.path)) continue;
    if (text.length > 24_000) {
      text += `${file.status} ${file.path}: diff left out, read the file\n`;
      continue;
    }
    const shown = await read(file.path);
    text += "text" in shown ? shown.text : `${file.status} ${file.path}: no text diff\n`;
  }
  return text;
}
