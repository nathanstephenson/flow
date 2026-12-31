import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { it } from "node:test";
import { transformSync } from "esbuild";
import { checkDraftBlock, threadDraftBlock } from "../web/src/presentation/pull-request.ts";

function managedStack(branches: { name: string; pr?: { number: number; state?: string; title?: string; url?: string; isDraft?: boolean } | undefined; isMerged?: boolean }[]) {
  const members = branches.map((branch, index) => ({ ...branch, isCurrent: index === branches.length - 1, isMerged: branch.isMerged ?? false, isQueued: false, needsRebase: false, ...(branch.pr ? { pr: { ...branch.pr, state: branch.pr.state ?? "OPEN" } } : {}) }));
  return { view: { trunk: "main", currentBranch: branches.at(-1)?.name ?? "main", branches: members } };
}

type Element = { type: string; key?: string; props: Record<string, any> };
let gitState: unknown;
let repositoryState: boolean | undefined = true;
let agentSessions: unknown[] = [];
function component(file: string, command: (input: any) => Promise<any>, globals: Record<string, unknown> = {}, memories = new Map<string, object>()) {
  const states: any[] = [];
  let index = 0;
  const effects: (() => void)[] = [];
  const exports: Record<string, (props: any) => Element> = {};
  const module = { exports };
  const require = createRequire(import.meta.url);
  const code = transformSync(readFileSync(new URL(`../web/src/components/${file}.tsx`, import.meta.url), "utf8"), { loader: "tsx", format: "cjs", jsx: "automatic" }).code;
  runInNewContext(code, { ...globals, module, exports, require: (name: string) => {
    if (name === "react") return {
      memo: (render: (props: any) => Element) => function Memo(props: any) { return render(props); },
      useState: (initial: any) => { const slot = index++; if (!(slot in states)) states[slot] = initial; return [states[slot], (value: any) => { states[slot] = typeof value === "function" ? value(states[slot]) : value; }]; },
      useEffect: (effect: () => void, deps?: unknown[]) => { effects.push(Object.assign(effect, { deps })); },
      useRef: (initial: any) => { const slot = index++; if (!(slot in states)) states[slot] = { current: initial }; return states[slot]; },
    };
    if (name === "react/jsx-runtime") return require(name);
    if (name === "react-dom") return { createPortal: (node: unknown) => node };
    if (name === "@/host.tsx") return { useHost: () => ({ connection: { command }, config: { projectList: [{ path: "/repo" }] } }) };
    if (name === "@/agent-sessions.tsx") return { useAgentSessions: () => ({ sessions: agentSessions, nudge() {} }) };
    if (name === "@/lib/utils.ts") return require("../web/src/lib/utils.ts");
    if (name === "@/git-pane-memory.ts") return { gitPaneMemory: (sessionId: string) => memories.get(sessionId) ?? memories.set(sessionId, {}).get(sessionId) };
    if (name === "@/git-state.ts") return { useGitState: () => ({ git: gitState, repository: repositoryState }) };
    if (name === "@/presentation/git.ts") return require("../web/src/presentation/git.ts");
    if (name === "@/presentation/projects.ts") return require("../web/src/presentation/projects.ts");
    if (name === "@/presentation/pull-request.ts") return require("../web/src/presentation/pull-request.ts");
    if (name === "../../../src/protocol/stack.ts") return require("../src/protocol/stack.ts");
    if (name === "../../../src/client/relative-time.ts") return require("../src/client/relative-time.ts");
    return new Proxy({}, { get: (_target, key) => key });
  } });
  return { render: (name: string, props: any) => { index = 0; return module.exports[name]!(props); }, effects: effects as ((() => void) & { deps?: unknown[] })[], memories };
}
function find(element: any, type: string, matches: (element: Element) => boolean = () => true): Element {
  if (element?.type === type && matches(element)) return element;
  for (const child of [element?.props?.children].flat(Infinity)) {
    if (!child || typeof child !== "object") continue;
    try { return find(child, type, matches); } catch {}
  }
  throw new Error(`Missing ${type}`);
}

// Match the visible label, including layout spans inside a native Button.
function textContent(value: any): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(textContent).join("");
  return value && typeof value === "object" ? textContent(value.props?.children) : "";
}
function findButton(element: Element, label: string): Element {
  return find(element, "Button", node => textContent(node.props.children) === label || node.props["aria-label"] === label);
}
function hintText(element: any, matches: (text: string) => boolean): string {
  if (element?.type?.name === "Hint" && matches(element.props.text)) return element.props.text;
  for (const child of [element?.props?.children].flat(Infinity)) {
    if (!child || typeof child !== "object") continue;
    try { return hintText(child, matches); } catch {}
  }
  throw new Error("Missing Hint");
}
function stackRows(tree: Element): Element[] {
  const walk = (node: any): any => !node || typeof node !== "object" ? undefined
    : node.type === "StackBranches" || node.type?.name === "StackBranches" ? node : [node.props?.children].flat(Infinity).map(walk).find(Boolean);
  const rows = component("pull-request-stack", async () => undefined).render("StackBranches", walk(tree).props);
  return findAll(rows, "li");
}

function stackConfirm(tree: Element) {
  const dialog = component("stack-confirm", async () => undefined);
  const { props } = find(tree, "StackConfirm");
  return { open: Boolean(props.review), render: () => dialog.render("StackConfirm", props) };
}

it("shows Changes, Pull request, Stack in this order, each when it is available, and keeps Changes selected until a click", async () => {
  const pane = component("git-pane", async () => ({ files: [] }));
  const render = () => pane.render("GitPane", { sessionId: "session" });
  const tabs = () => find(render(), "Tabs");
  const labels = () => findAll(render(), "TabsTrigger").map(node => textContent(node.props.children));
  const panel = (label: string) => find(render(), "TabsContent", node => node.props.value === label);
  assert.throws(() => find(render(), "TabsList"));
  for (const label of ["Changes", "Pull request", "Stack"]) assert.equal(panel(label).props.keepMounted, true);
  find(render(), "StackPane").props.onAvailable(true);
  assert.equal(find(render(), "TabsList").props["aria-label"], "Git views");
  assert.deepEqual(labels(), ["Changes", "Stack"]);
  find(render(), "PullRequestPane").props.onAvailable(true);
  assert.deepEqual(labels(), ["Changes", "Pull request", "Stack"]);
  assert.equal(tabs().props.value, "Changes");
  find(render(), "PullRequestPane").props.onAvailable(false);
  assert.deepEqual(labels(), ["Changes", "Stack"]);
  gitState = { revision: "a", branch: "feature", head: "h", changed: 0, ahead: 0, behind: 0, upstream: true, pr: { number: 3, url: "https://github.com/test/repo/pull/3", state: "OPEN", isDraft: false, checks: "none", checksCompleted: 0, reviewDecision: null, unresolvedThreads: 0, updatedAt: "2025-01-01" } };
  assert.deepEqual(labels(), ["Changes", "Pull request", "Stack"]);
  gitState = undefined;
});

it("returns to Changes and forgets the selection when the selected tab disappears", () => {
  const pane = component("git-pane", async () => ({ files: [] }));
  const render = () => pane.render("GitPane", { sessionId: "session" });
  const tabs = () => find(render(), "Tabs");
  for (const [label, name] of [["Pull request", "PullRequestPane"], ["Stack", "StackPane"]] as const) {
    find(render(), name).props.onAvailable(true);
    tabs().props.onValueChange(label);
    assert.equal(tabs().props.value, label);
    find(render(), name).props.onAvailable(false);
    assert.equal(tabs().props.value, "Changes");
    find(render(), name).props.onAvailable(true);
    assert.equal(tabs().props.value, "Changes");
    find(render(), name).props.onAvailable(false);
  }
});

it("offers no sync step and says so when the push remote is not a GitHub repository", () => {
  gitState = { revision: "a", branch: "feature", head: "h", changed: 1, ahead: 1, behind: 0, upstream: true };
  const tree = component("git-pane", async () => undefined).render("GitPane", { sessionId: "session" });
  assert.deepEqual(findAll(find(tree, "header"), "Button").map(node => node.props["aria-label"] ?? textContent(node.props.children)), ["Refresh"]);
  hintText(tree, text => text === "No GitHub remote. Commit only.");
  gitState = { ...gitState as object, github: true };
  const github = component("git-pane", async () => undefined).render("GitPane", { sessionId: "session" });
  assert.throws(() => hintText(github, text => text.includes("No GitHub remote")));
  gitState = undefined;
});

it("shows one plain line for a Scope that is not a Git repository, nothing before its summary arrives, and sends no Git command", () => {
  repositoryState = false;
  const calls: unknown[] = [];
  const pane = component("git-pane", async input => { calls.push(input); });
  const tree = pane.render("GitPane", { sessionId: "session" });
  assert.equal(textContent(tree), "This Scope is not a Git repository.");
  assert.equal(findAll(tree, "p", node => node.props.role === "alert").length, 0);
  for (const type of ["Tabs", "GitChanges", "StackPane", "PullRequestPane", "Button"]) assert.equal(findAll(tree, type).length, 0, type);
  for (const effect of pane.effects) effect();
  assert.deepEqual(calls, []);
  repositoryState = undefined;
  assert.equal(pane.render("GitPane", { sessionId: "session" }), null);
  repositoryState = true;
});

it("sends exactly the Changes, Stack and Pull request reads when it opens on a repository Scope", async () => {
  const calls: string[] = [];
  const command = async (input: any) => { calls.push(input.type); return input.type === "stack_status" ? { available: false, conflicts: [], rebasing: false } : input.type === "pull_request" ? null : { files: [], commits: [] }; };
  const pane = component("git-pane", command);
  const tree = pane.render("GitPane", { sessionId: "session" });
  for (const effect of pane.effects) effect();
  const document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
  for (const [file, name] of [["git-changes", "GitChanges"], ["stack-pane", "StackPane"], ["pull-request-pane", "PullRequestPane"]] as const) {
    const child = component(file, command, { document });
    child.render(name, find(tree, name).props);
    for (const effect of child.effects) effect();
  }
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.deepEqual(calls, ["git_changes", "stack_status", "pull_request"]);
});

it("gives the pull request the Stack status that the Stack tab is reading", async () => {
  const view = { trunk: "main", currentBranch: "one", branches: [] };
  const pending: (() => void)[] = [];
  const command = (input: any) => new Promise<any>(resolve => { if (input.type === "stack_status") pending.push(() => resolve({ available: true, conflicts: [], rebasing: false, view })); });
  const pane = component("git-pane", command);
  const tree = pane.render("GitPane", { sessionId: "session" });
  const stack = component("stack-pane", command, {}, pane.memories);
  stack.render("StackPane", find(tree, "StackPane").props);
  for (const effect of stack.effects) effect();
  const { read } = find(tree, "PullRequestPane").props.stack;
  const shared = read();
  assert.equal(pending.length, 1);
  pending[0]!();
  assert.deepEqual(await shared, view);
  void read();
  assert.equal(pending.length, 2);
});

it("refreshes PR data without remounting comment drafts from Changes", async () => {
  const pane = component("git-pane", async () => ({ repository: true, files: [] }));
  const render = () => pane.render("GitPane", { sessionId: "session" });
  render();
  await Promise.resolve();
  const before = find(render(), "PullRequestPane");
  findButton(render(), "Refresh").props.onClick();
  const after = find(render(), "PullRequestPane");
  assert.equal(after.key, before.key);
  assert.equal(after.props.revision, before.props.revision + 1);
});

it("gives the Pull request tab the Add to Draft callback", () => {
  const pane = component("git-pane", async () => undefined);
  const onAddToDraft = () => {};
  assert.equal(find(pane.render("GitPane", { sessionId: "session", onAddToDraft }), "PullRequestPane").props.onAddToDraft, onAddToDraft);
});

it("refreshes local Git State and forces one pull request poll from the header Refresh", async () => {
  const calls: any[] = [];
  const pane = component("git-pane", async input => { calls.push(input); });
  const render = () => pane.render("GitPane", { sessionId: "session" });
  findButton(render(), "Refresh").props.onClick();
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{ type: "refresh_git", sessionId: "session", pullRequest: true }]);
});

it("gives the Stack tab the Git State and no Git revision", () => {
  gitState = { revision: "a", branch: "feature", head: "h", changed: 0, ahead: 0, behind: 1, upstream: true };
  const pane = component("git-pane", async () => undefined);
  const tree = pane.render("GitPane", { sessionId: "session" });
  assert.equal(find(tree, "StackPane").props.git, gitState);
  assert.equal("revision" in find(tree, "StackPane").props, false);
  assert.equal(find(tree, "PullRequestPane").props.onChange, undefined);
  gitState = undefined;
});

for (const [pr, tab] of [[{ number: 4, state: "OPEN" }, "Pull request"], [{ number: 4, state: "MERGED" }, "Stack"], [undefined, "Stack"]] as const) it(`shows the ${tab} tab after a Stack switch to a branch with ${pr ? `a ${pr.state} pull request` : "no pull request"}`, () => {
  const pane = component("git-pane", async () => undefined);
  const render = () => pane.render("GitPane", { sessionId: "session" });
  find(render(), "StackPane").props.onAvailable(true);
  find(render(), "PullRequestPane").props.onAvailable(true);
  find(render(), "Tabs").props.onValueChange("Stack");
  find(render(), "StackPane").props.onSwitched({ name: "base", pr });
  const from = pane.effects.length;
  render();
  for (const effect of pane.effects.slice(from)) effect();
  assert.equal(find(render(), "Tabs").props.value, tab);
});

it("gives the Pull request tab the Stack read only, so it shows no Stack card", () => {
  const pane = component("git-pane", async () => undefined);
  assert.deepEqual(Object.keys(find(pane.render("GitPane", { sessionId: "session" }), "PullRequestPane").props.stack), ["read"]);
});

it("reloads the Stack tab from the header Refresh", () => {
  const pane = component("git-pane", async () => undefined);
  const render = () => pane.render("GitPane", { sessionId: "session" });
  const before = find(render(), "StackPane").props.refresh;
  findButton(render(), "Refresh").props.onClick();
  assert.equal(find(render(), "StackPane").props.refresh, before + 1);
});

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
async function stackPane(command: (input: any) => Promise<any>, props: Record<string, unknown> = {}) {
  let available: boolean | undefined;
  const pane = component("stack-pane", command);
  const all = { sessionId: "session", onChange() {}, onAvailable: (value: boolean) => { available = value; }, ...props };
  const render = () => pane.render("StackPane", all);
  render();
  pane.effects[0]!();
  await flush();
  render();
  pane.effects.at(-1)!();
  return { render, available: () => available, pane };
}
const createStatus = (create: Record<string, unknown> = {}) => ({ available: true, conflicts: [], rebasing: false,
  create: { current: "feature", trunk: "main", branches: ["feature", "main", "develop", "second", "third"], unstacked: ["feature", "main", "develop", "second"], ...create } });

for (const [name, status] of [
  ["a registered stack", { available: true, conflicts: [], rebasing: false, ...managedStack([{ name: "base" }]) }],
  ["a branch that is not in a stack", createStatus()],
  ["the trunk", { available: true, conflicts: [], rebasing: false, notice: "main is a trunk. Switch to another branch to create a stack." }],
] as const) it(`shows the Stack tab for ${name}`, async () => {
  const { render, available } = await stackPane(async () => status);
  assert.equal(available(), true);
  if ("notice" in status) assert.match(textContent(find(render(), "p", node => textContent(node).includes("trunk"))), /main is a trunk/);
});

it("hides the Stack tab when gh stack is missing", async () => {
  const { render, available } = await stackPane(async () => ({ available: false, conflicts: [], rebasing: false }));
  assert.equal(available(), false);
  assert.equal(render(), null);
});

it("opens Create stack with the default trunk and the current branch, then sends the ordered branches", async () => {
  const calls: any[] = [];
  const { render } = await stackPane(async input => { calls.push(input); return input.type === "stack_status" ? createStatus() : "Stack created"; });
  const trunk = () => find(render(), "Select", node => node.props.name === "trunk");
  const add = () => find(render(), "Select", node => node.props.name === "branch");
  const rows = () => findAll(find(render(), "ol", node => node.props["aria-label"] === "Branches to register"), "li").map(textContent);
  const click = (label: string) => find(render(), "Button", node => node.props["aria-label"] === label).props.onClick();
  assert.equal(trunk().props.value, "main");
  assert.deepEqual(rows(), ["feature"]);
  assert.deepEqual(findAll(add(), "SelectItem").map(node => node.props.value), ["develop", "second"]);
  add().props.onValueChange("second");
  add().props.onValueChange("develop");
  assert.deepEqual(rows(), ["develop", "second", "feature"]);
  assert.deepEqual(findAll(add(), "SelectItem"), []);
  click("Move develop down");
  assert.deepEqual(rows(), ["second", "develop", "feature"]);
  click("Move feature up");
  assert.deepEqual(rows(), ["second", "feature", "develop"]);
  click("Remove second");
  assert.deepEqual(rows(), ["feature", "develop"]);
  trunk().props.onValueChange("develop");
  assert.deepEqual(rows(), ["feature"]);
  trunk().props.onValueChange("main");
  add().props.onValueChange("second");
  assert.deepEqual(calls.filter(call => call.type === "change_stack"), []);
  findButton(render(), "Create stack").props.onClick();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.find(call => call.type === "change_stack"))), { type: "change_stack", sessionId: "session", input: { action: "init", branches: ["feature", "second"], trunk: "main" } });
});

it("keeps Create stack unavailable until a trunk and a branch are chosen", async () => {
  const { render } = await stackPane(async () => createStatus({ trunk: undefined }));
  find(render(), "SelectValue", node => node.props.children === "Choose the trunk");
  assert.equal(findButton(render(), "Create stack").props.disabled, true);
  find(render(), "Select", node => node.props.name === "trunk").props.onValueChange("main");
  assert.equal(findButton(render(), "Create stack").props.disabled, false);
  find(render(), "Button", node => node.props["aria-label"] === "Remove feature").props.onClick();
  assert.equal(findButton(render(), "Create stack").props.disabled, true);
});

it("lists the registered branches from top to bottom with the trunk last and their sync hints", async () => {
  const url = (number: number) => `https://github.com/test/repo/pull/${number}`;
  const { render } = await stackPane(async () => ({ available: true, conflicts: [], rebasing: false, view: { trunk: "main", currentBranch: "middle", branches: [
    { name: "bottom", isCurrent: false, isMerged: true, isQueued: false, needsRebase: false, pr: { number: 1, state: "MERGED", url: url(1), title: "Bottom change" } },
    { name: "middle", isCurrent: true, isMerged: false, isQueued: true, needsRebase: false, pr: { number: 2, state: "OPEN", url: url(2), title: "Middle change" } },
    { name: "top", isCurrent: false, isMerged: false, isQueued: false, needsRebase: true },
  ] } }));
  const items = stackRows(render());
  assert.equal(items.length, 4);
  assert.match(textContent(items[0]), /^topNeeds rebase$/);
  assert.match(textContent(items[1]), /Open\..*#2Middle changeQueued$/);
  assert.match(textContent(items[2]), /Merged\..*#1Bottom change$/);
  assert.match(textContent(items[3]), /^main.*Trunk/);
  assert.equal(find(items[1]!, "Button").props["aria-current"], "true");
  assert.equal(find(items[1]!, "Button").props.disabled, true);
  assert.equal(find(items[0]!, "Button").props.disabled, false);
  for (const label of ["Rebase", "Submit stack", "Sync stack"]) findButton(render(), label);
  assert.throws(() => findButton(render(), "Create stack"));
});

it("reviews Submit and confirms it with the review token", async () => {
  const calls: any[] = [];
  const { view } = managedStack([{ name: "feature", pr: { number: 3 } }]);
  const { render } = await stackPane(async input => {
    calls.push(input);
    if (input.type === "prepare_stack") return { token: "reviewed", action: "submit", view };
    return input.type === "stack_status" ? { available: true, conflicts: [], rebasing: false, view } : "Submitted";
  });
  findButton(render(), "Submit stack").props.onClick();
  await flush();
  const confirm = stackConfirm(render()).render();
  assert.match(textContent(confirm), /feature · #3 OPEN/);
  assert.throws(() => confirmAction(confirm, "Merge and settle"));
  assert.deepEqual(calls.filter(call => call.type === "change_stack"), []);
  confirmAction(confirm, "Submit").props.onClick();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.find(call => call.type === "change_stack").input)), { action: "submit", token: "reviewed" });
});

it("reviews Merge stack and confirms it with the review token and the chosen method", async () => {
  const calls: any[] = [];
  const { view } = managedStack([{ name: "feature", pr: { number: 3 } }]);
  const { render } = await stackPane(async input => {
    calls.push(input);
    if (input.type === "prepare_stack") return { token: "reviewed", action: "merge", view, mergeMethods: ["SQUASH", "REBASE"] };
    return input.type === "stack_status" ? { available: true, conflicts: [], rebasing: false, view } : "Merged";
  });
  findButton(render(), "Merge stack").props.onClick();
  await flush();
  assert.equal(calls.find(call => call.type === "prepare_stack").action, "merge");
  const confirm = stackConfirm(render());
  assert.match(textContent(confirm.render()), /Merge stack into main\?/);
  find(confirm.render(), "Select").props.onValueChange("REBASE");
  confirmAction(confirm.render(), "Rebase and merge").props.onClick();
  await flush();
  assert.equal(stackConfirm(render()).open, false);
  assert.equal(calls.some(call => call.type === "settle"), false);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.find(call => call.type === "change_stack").input)), { action: "merge", token: "reviewed", method: "REBASE" });
});

for (const surface of ["Stack tab", "Stack card"]) it(`${surface}: Merge and settle asks the Session Host to settle and shows its answer`, async () => {
  const calls: any[] = [];
  const { view } = managedStack([{ name: "feature", pr: { number: 3 } }]);
  const answer = async (input: any) => {
    calls.push(input);
    if (input.type === "prepare_stack") return { token: "reviewed", action: "merge", view, mergeMethods: ["SQUASH"] };
    return input.type === "stack_status" ? { available: true, conflicts: [], rebasing: false, view } : "The stack is in the merge queue.";
  };
  const { render } = surface === "Stack tab" ? await stackPane(answer) : stackCard({ view, sessionId: "session" }, answer);
  findButton(render(), "Merge stack").props.onClick();
  await flush();
  confirmAction(stackConfirm(render()).render(), "Merge and settle").props.onClick();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.filter(call => call.type === "change_stack" || call.type === "settle"))), [
    { type: "change_stack", sessionId: "session", input: { action: "merge", token: "reviewed", method: "SQUASH", settle: true } },
  ]);
  assert.match(textContent(render()), /The stack is in the merge queue\./);
});

it("disables Merge stack and says why when a pull request is a draft", async () => {
  const { view } = managedStack([{ name: "feature", pr: { number: 3, isDraft: true } }]);
  const { render } = await stackPane(async () => ({ available: true, conflicts: [], rebasing: false, view }));
  assert.equal(findButton(render(), "Merge stack").props.disabled, true);
  find(render(), "p", node => textContent(node) === "#3 is a draft. Mark it ready for review first.");
});

it("shows how far a stack branch is ahead of and behind its upstream", async () => {
  const { view } = managedStack([{ name: "feature", pr: { number: 3 } }]);
  Object.assign(view.branches[0]!, { ahead: 2, behind: 1 });
  const { render } = await stackPane(async () => ({ available: true, conflicts: [], rebasing: false, view }));
  assert.match(textContent(stackRows(render())[0]), /#3feature2 ahead · 1 behind$/);
});

it("keeps the list and an open review when the same stack is read again", async () => {
  const { view } = managedStack([{ name: "feature", pr: { number: 3 } }]);
  let reads = 0;
  let resolveRead: (value: unknown) => void = () => {};
  const { render, pane } = await stackPane(async input => {
    if (input.type === "prepare_stack") return { token: "reviewed", action: "submit", view };
    if (++reads === 1) return { available: true, conflicts: [], rebasing: false, view };
    return new Promise(resolve => { resolveRead = resolve; });
  });
  findButton(render(), "Submit stack").props.onClick();
  await flush();
  pane.effects.at(-2)!();
  assert.match(textContent(stackRows(render())[0]), /feature/);
  resolveRead({ available: true, conflicts: [], rebasing: false, view: structuredClone(view) });
  await flush();
  assert.equal(stackConfirm(render()).open, true);
  pane.effects.at(-2)!();
  resolveRead({ available: true, conflicts: [], rebasing: false, ...managedStack([{ name: "feature", pr: { number: 4 } }]) });
  await flush();
  assert.equal(stackConfirm(render()).open, false);
});

it("sends init without the current branch when it was removed", async () => {
  const calls: any[] = [];
  const { render } = await stackPane(async input => { calls.push(input); return input.type === "stack_status" ? createStatus() : ""; });
  find(render(), "Button", node => node.props["aria-label"] === "Remove feature").props.onClick();
  find(render(), "Select", node => node.props.name === "branch").props.onValueChange("second");
  findButton(render(), "Create stack").props.onClick();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.find(call => call.type === "change_stack").input)), { action: "init", branches: ["second"], trunk: "main" });
});

it("reads the stack again when the branch, head or pull request changes, and ignores a late response", async () => {
  const pending: ((value: unknown) => void)[] = [];
  const pane = component("stack-pane", () => new Promise(resolve => pending.push(resolve)));
  const state = { revision: "a", branch: "feature", head: "h1", changed: 0, ahead: 0, behind: 0, upstream: true };
  const render = (git: object) => pane.render("StackPane", { sessionId: "session", git, onChange() {} });
  const load = () => pane.effects.at(-2)!;
  render(state);
  const first = load().deps;
  render({ ...state, revision: "b", changed: 3 });
  assert.deepEqual(load().deps, first);
  for (const change of [{ branch: "other" }, { head: "h2" }, { pr: { number: 9, state: "OPEN" } }]) {
    render({ ...state, ...change });
    assert.notDeepEqual(load().deps, first);
  }
  render({ ...state, pr: { number: 9, state: "OPEN", checks: "pending", checksCompleted: 1 } });
  const checks = load().deps;
  render({ ...state, pr: { number: 9, state: "OPEN", checks: "passing", checksCompleted: 4 } });
  assert.deepEqual(load().deps, checks);
  render(state);
  load()();
  render({ ...state, head: "h2" });
  load()();
  pending[1]!({ available: true, conflicts: [], rebasing: false, ...managedStack([{ name: "newer" }]) });
  await flush();
  pending[0]!({ available: true, conflicts: [], rebasing: false, ...managedStack([{ name: "older" }]) });
  await flush();
  const tree = JSON.stringify(render({ ...state, head: "h2" }));
  assert.match(tree, /newer/);
  assert.doesNotMatch(tree, /older/);
});

it("Pull uses the Git State branch and shows only for a clean branch that is behind", async () => {
  const calls: any[] = [];
  gitState = { revision: "a", branch: "feature", head: "h", changed: 0, ahead: 0, behind: 2, upstream: true };
  const pane = component("git-pane", async input => { calls.push(input); });
  const render = () => pane.render("GitPane", { sessionId: "session" });
  findButton(render(), "Pull").props.onClick();
  assert.equal(calls.at(-1).type, "pull_branch");
  assert.equal(calls.at(-1).branch, "feature");
  for (let i = 0; i < 10; i++) await Promise.resolve();
  gitState = { ...gitState as object, changed: 1 };
  assert.throws(() => findButton(render(), "Pull"));
  gitState = { ...gitState as object, changed: 0, behind: 0 };
  assert.throws(() => findButton(render(), "Pull"));
  gitState = undefined;
});

it("offers Push and not Pull when the branch has diverged", () => {
  gitState = { revision: "a", branch: "feature", head: "h", defaultBranch: "main", changed: 0, ahead: 1, behind: 2, upstream: true, github: true };
  const pane = component("git-pane", async () => undefined);
  const header = find(pane.render("GitPane", { sessionId: "session" }), "header");
  assert.throws(() => findButton(header, "Pull"));
  findButton(header, "Push");
  assert.equal(hintText(header, text => text.includes("diverged")), "1 ahead, 2 behind. This branch and its upstream have diverged.");
  gitState = undefined;
});

it("tells the user to rebase or merge in the Shell when a diverged branch has no Push step", () => {
  gitState = { revision: "a", branch: "main", head: "h", defaultBranch: "main", changed: 0, ahead: 1, behind: 2, upstream: true, github: true };
  const pane = component("git-pane", async () => undefined);
  const header = find(pane.render("GitPane", { sessionId: "session" }), "header");
  assert.throws(() => findButton(header, "Push"));
  assert.throws(() => findButton(header, "Pull"));
  assert.equal(hintText(header, text => text.includes("diverged")), "1 ahead, 2 behind. This branch and its upstream have diverged. Rebase or merge in the Shell.");
  gitState = undefined;
});

function findAll(element: any, type: string, matches: (element: Element) => boolean = () => true): Element[] {
  const found = element?.type === type && matches(element) ? [element] : [];
  for (const child of [element?.props?.children].flat(Infinity)) if (child && typeof child === "object") found.push(...findAll(child, type, matches));
  return found;
}
const actionsUrl = (run: number, job: number) => `https://github.com/test/repo/actions/runs/${run}/job/${job}`;
function prDetails(extra: Record<string, unknown> = {}) {
  return {
    repo: "test/repo", id: "PR_one", number: 1, url: "https://github.com/test/repo/pull/1", title: "Change", body: "Body", state: "OPEN", isDraft: false, reviewDecision: null, updatedAt: "u0", closedAt: null,
    author: "user", headRefName: "feature", headRefOid: "a".repeat(40), baseRefName: "main", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", viewerCanComment: true, mergeMethods: ["SQUASH", "REBASE"],
    checks: [
      { name: "lint", status: "SUCCESS", url: actionsUrl(9, 1), runId: 9, jobId: 1 },
      { name: "test a", status: "FAILURE", url: actionsUrl(7, 2), runId: 7, jobId: 2 },
      { name: "test b", status: "FAILURE", url: actionsUrl(7, 3), runId: 7, jobId: 3 },
      { name: "deploy", status: "FAILURE", url: actionsUrl(8, 4), runId: 8, jobId: 4 },
      { name: "external", status: "ERROR", url: "https://ci.example.com/1" },
    ],
    checksState: "failing", checksCompleted: 5,
    comments: [{ id: "C1", author: "a", body: "first", url: "https://github.com/c1", createdAt: "2025-01-02" }],
    reviews: [{ id: "R1", author: "b", body: "", url: "https://github.com/r1", createdAt: "2025-01-01", state: "APPROVED" }],
    threads: [
      { id: "T_resolved", path: "a.ts", line: 1, isOutdated: false, isResolved: true, viewerCanReply: true, viewerCanResolve: true, viewerCanUnresolve: true, diffHunk: "@@ -1 +1 @@", side: "RIGHT", pending: false, comments: [] },
      { id: "T_open", path: "b.ts", line: 2, isOutdated: false, isResolved: false, viewerCanReply: true, viewerCanResolve: true, viewerCanUnresolve: true, diffHunk: "@@ -2 +2 @@", side: "RIGHT", pending: false, comments: [] },
    ],
    ...extra,
  };
}
const prRef = { repo: "test/repo", number: 1, id: "PR_one" };
function prPane(details: Record<string, unknown> = prDetails(), read?: () => Promise<unknown>, write?: (input: any) => Promise<unknown>) {
  const calls: any[] = [];
  const listeners: Record<string, (() => void)[]> = {};
  const document = { visibilityState: "visible", addEventListener: (type: string, listener: () => void) => { (listeners[type] ??= []).push(listener); }, removeEventListener: (type: string, listener: () => void) => { listeners[type] = (listeners[type] ?? []).filter(value => value !== listener); } };
  const pane = component("pull-request-pane", async input => {
    calls.push(input);
    if (input.type === "pull_request") return read ? read() : details;
    if (write) return write(input);
    if (input.type === "suggest_git_text") return { title: "Suggested", body: "Suggested body" };
  }, { document });
  const added: string[] = [];
  const draft = { result: "added" };
  const props: Record<string, unknown> = { target: { sessionId: "session" }, revision: 0, disabled: false, onAvailable() {}, onChange() {}, onAddToDraft(block: string) { added.push(block); return draft.result; } };
  const render = () => pane.render("PullRequestPane", props);
  const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  const load = async (revision = 0) => { props.revision = revision; render(); pane.effects.at(-1)!(); await flush(); };
  return { calls, props, render, flush, load, document, listeners, added, draft, effects: pane.effects, writes: () => calls.filter(call => call.type !== "pull_request") };
}
const tab = (tree: Element, value: string) => find(tree, "TabsContent", node => node.props.value === value);
const menuItem = (tree: Element, label: string) => find(tree, "DropdownMenuItem", node => textContent(node.props.children) === label);
const trigger = (tree: Element, label: string) => { try { return findButton(tree, label); } catch { return menuItem(tree, label); } };
const startReply = (tree: Element, id: string) => findButton(find(tree, "AccordionItem", node => node.props.value === id), "Reply…").props.onClick();
const threadFilter = (tree: Element, value: string) => find(tree, "Tabs", node => find(node, "TabsList").props["aria-label"] === "Thread filter").props.onValueChange(value);
const reviewForm = (tree: Element, label: string) => find(tree, "form", node => node.props["aria-label"] === label);

it("shows the pull request in tabs with counts, failing checks first and resolved threads collapsed", async () => {
  const { render, load } = prPane();
  await load();
  assert.deepEqual(findAll(find(render(), "TabsList", node => node.props["aria-label"] === "Pull request views"), "TabsTrigger").map(node => node.props.value), ["threads", "files", "tour", "checks", "activity"]);
  assert.equal(find(render(), "Tabs").props.value, "threads");
  assert.equal(textContent(find(render(), "TabsTrigger", node => node.props.value === "checks")), "Checks4");
  const checks = tab(render(), "checks");
  assert.deepEqual(findAll(find(checks, "ul"), "a").map(textContent), ["test a", "test b", "deploy", "external", "lint"]);
  assert.equal(find(checks, "a", node => textContent(node) === "external").props.href, "https://ci.example.com/1");
  assert.match(textContent(find(render(), "section", node => node.props["aria-label"] === "Merge summary")), /1 passed · 4 failed · 0 pending/);
  const description = find(render(), "section", node => node.props["aria-label"] === "Description");
  assert.match(textContent(description), /^user opened this pull request/);
  assert.deepEqual([...find(description, "Accordion").props.defaultValue], ["description"]);
  assert.doesNotMatch(textContent(tab(render(), "activity")), /opened this pull request/);
  assert.deepEqual(findAll(find(render(), "Accordion", node => node.props["aria-label"] === "Review threads"), "AccordionItem").map(node => node.props.value), ["T_open"]);
  threadFilter(render(), "all");
  const threads = find(render(), "Accordion", node => node.props["aria-label"] === "Review threads");
  assert.deepEqual([...threads.props.value], ["T_open"]);
  assert.deepEqual(findAll(threads, "AccordionItem").map(node => node.props.value), ["T_open", "T_resolved"]);
  threads.props.onValueChange(["T_open", "T_resolved"]);
  assert.deepEqual([...find(render(), "Accordion", node => node.props["aria-label"] === "Review threads").props.value], ["T_open", "T_resolved"]);
});

it("opens the tab of a summary row and scrolls the tab bar to the top", async () => {
  const { render, load, effects } = prPane();
  await load();
  const scrolled: unknown[] = [];
  const summary = find(render(), "section", node => node.props["aria-label"] === "Merge summary");
  find(summary, "button", node => textContent(node) === "1 passed · 4 failed · 0 pending").props.onClick();
  find(render(), "div", node => node.props.className === "scroll-mt-2").props.ref.current = { scrollIntoView: (options: unknown) => scrolled.push(options) };
  render();
  effects.findLast(effect => typeof effect.deps?.[0] === "number" && effect.deps.length === 1)!();
  assert.equal(find(render(), "Tabs").props.value, "checks");
  assert.deepEqual(JSON.parse(JSON.stringify(scrolled)), [{ block: "start", behavior: "smooth" }]);
});

it("re-runs each failed GitHub Actions run once", async () => {
  const { render, load, flush, writes } = prPane();
  await load();
  findButton(render(), "Re-run failed").props.onClick();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(writes())), [7, 8].map(runId => ({ type: "rerun_pull_request_checks", sessionId: "session", input: { pr: prRef, runId } })));
});

const checkRow = (tree: Element, name: string) => findAll(find(tab(tree, "checks"), "ul"), "li").find(node => textContent(find(node, "a")) === name)!;
const rowStatus = (row: Element) => textContent(find(row, "span", node => node.props.role === "status"));

it("adds a review thread to the Draft and sends nothing", async () => {
  const thread = { ...prDetails().threads[1], isOutdated: true, comments: [{ id: "C2", author: "alice", body: "Rename this.", url: "https://github.com/c2", createdAt: "2025-01-03" }] };
  const { render, load, flush, added, writes } = prPane(prDetails({ threads: [thread] }));
  await load();
  const item = () => find(render(), "AccordionItem", node => node.props.value === "T_open");
  findButton(item(), "Add to Draft").props.onClick();
  await flush();
  assert.deepEqual(added, [threadDraftBlock(thread as never)]);
  assert.deepEqual(writes(), []);
  assert.equal(rowStatus(item()), "Added to Draft.");
  findButton(item(), "Add to Draft").props.onClick();
  assert.equal(added.length, 2);
});

it("reads the log of a failed Actions check once, then adds it to the Draft", async () => {
  let answer!: (value: unknown) => void;
  const { render, load, flush, added, writes } = prPane(undefined, undefined, input => input.type === "pull_request_check_log" ? new Promise(resolve => { answer = resolve; }) : Promise.resolve());
  await load();
  const check = prDetails().checks[1]!;
  findButton(checkRow(render(), "test a"), "Add to Draft").props.onClick();
  findButton(checkRow(render(), "test a"), "Add to Draft").props.onClick();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(writes())), [{ type: "pull_request_check_log", sessionId: "session", pr: prRef, jobId: 2 }]);
  assert.equal(findButton(checkRow(render(), "test a"), "Add to Draft").props.disabled, true);
  assert.deepEqual(added, []);
  answer({ text: "error: failed", truncated: true });
  await flush();
  assert.deepEqual(added, [checkDraftBlock(check, { text: "error: failed", truncated: true })]);
  assert.equal(rowStatus(checkRow(render(), "test a")), "Added to Draft.");
  assert.throws(() => findButton(checkRow(render(), "lint"), "Add to Draft"));
});

it("adds a check that is not a GitHub Actions job with its name and URL only", async () => {
  const { render, load, flush, added, writes } = prPane();
  await load();
  findButton(checkRow(render(), "external"), "Add to Draft").props.onClick();
  await flush();
  assert.deepEqual(writes(), []);
  assert.deepEqual(added, ["Failed check: external\nURL: https://ci.example.com/1"]);
  assert.equal(rowStatus(checkRow(render(), "external")), "Added to Draft without a log. This check is not a GitHub Actions job.");
});

it("adds nothing and shows the daemon's message when it refuses the log read", async () => {
  const { render, load, flush, added } = prPane(undefined, undefined, input => input.type === "pull_request_check_log" ? Promise.reject(new Error("409 Conflict: The branch's pull request has changed. Reload it before continuing.")) : Promise.resolve());
  await load();
  findButton(checkRow(render(), "deploy"), "Add to Draft").props.onClick();
  await flush();
  assert.deepEqual(added, []);
  assert.equal(rowStatus(checkRow(render(), "deploy")), "The branch's pull request has changed. Reload it before continuing.");
  assert.equal(findButton(checkRow(render(), "deploy"), "Add to Draft").props.disabled, false);
});

it("keeps each Add to Draft status element mounted before the first message", async () => {
  const { render, load } = prPane();
  await load();
  assert.equal(rowStatus(checkRow(render(), "deploy")), "");
  assert.equal(rowStatus(find(render(), "AccordionItem", node => node.props.value === "T_open")), "");
});

for (const [result, message] of [["question", "Answer the question first. Then add to the Draft."], ["locked", "This Agent Session cannot take a message. Nothing was added."]] as const) it(`says why nothing was added when the composer answers ${result}`, async () => {
  const { render, load, flush, draft } = prPane();
  await load();
  draft.result = result;
  const item = () => find(render(), "AccordionItem", node => node.props.value === "T_open");
  findButton(item(), "Add to Draft").props.onClick();
  await flush();
  assert.equal(rowStatus(item()), message);
  findButton(checkRow(render(), "external"), "Add to Draft").props.onClick();
  await flush();
  assert.equal(rowStatus(checkRow(render(), "external")), message);
});

it("adds a check with its name and URL only when the log cannot be read", async () => {
  const { render, load, flush, added } = prPane(undefined, undefined, input => input.type === "pull_request_check_log" ? Promise.resolve(null) : Promise.resolve());
  await load();
  findButton(checkRow(render(), "deploy"), "Add to Draft").props.onClick();
  await flush();
  assert.deepEqual(added, [checkDraftBlock(prDetails().checks[3]!)]);
  assert.equal(rowStatus(checkRow(render(), "deploy")), "Added to Draft without a log. The job log could not be read or is too large.");
  assert.throws(() => find(render(), "p", node => node.props.role === "alert"));
});

it("keeps typed reply and comment text across a reload", async () => {
  const { render, load, flush, calls } = prPane();
  await load();
  startReply(render(), "T_open");
  const reply = () => find(find(render(), "form", node => node.props["aria-label"] === "Reply to thread in b.ts line 2"), "Textarea");
  findButton(render(), "Comment").props.onClick();
  const comment = () => find(reviewForm(render(), "Comment"), "Textarea");
  reply().props.onChange({ target: { value: "typed reply" } });
  comment().props.onChange({ target: { value: "typed comment" } });
  await load(1);
  assert.equal(calls.filter(call => call.type === "pull_request").length, 2);
  assert.equal(reply().props.value, "typed reply");
  assert.equal(comment().props.value, "typed comment");
  find(render(), "form", node => node.props["aria-label"] === "Reply to thread in b.ts line 2").props.onSubmit({ preventDefault() {} });
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.find(call => call.type === "comment_pull_request"))), { type: "comment_pull_request", sessionId: "session", input: { pr: prRef, body: "typed reply", threadId: "T_open" } });
  assert.equal(findButton(find(render(), "AccordionItem", node => node.props.value === "T_open"), "Reply…").props.disabled, false);
  assert.equal(comment().props.value, "typed comment");
  assert.equal(calls.filter(call => call.type === "pull_request").length, 3);
});

it("edits the title and body, and fills them from Suggest only on click", async () => {
  const { render, load, flush, writes } = prPane();
  await load();
  menuItem(render(), "Edit title and body").props.onClick();
  const form = () => find(render(), "form", node => node.props["aria-label"] === "Edit pull request");
  const title = () => find(form(), "Input");
  const body = () => find(form(), "Textarea");
  assert.equal(title().props.value, "Change");
  assert.equal(body().props.value, "Body");
  await flush();
  assert.deepEqual(writes(), []);
  findButton(render(), "Suggest").props.onClick();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(writes())), [{ type: "suggest_git_text", sessionId: "session", kind: "pull_request" }]);
  assert.equal(title().props.value, "Suggested");
  assert.equal(body().props.value, "Suggested body");
  title().props.onChange({ target: { value: "Final" } });
  await load(1);
  assert.equal(title().props.value, "Final");
  find(render(), "form", node => node.props["aria-label"] === "Edit pull request").props.onSubmit({ preventDefault() {} });
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(writes().at(-1))), { type: "edit_pull_request", sessionId: "session", input: { pr: prRef, title: "Final", body: "Suggested body" } });
  assert.throws(() => find(render(), "form", node => node.props["aria-label"] === "Edit pull request"));
});

for (const draft of [true, false]) it(`${draft ? "marks a draft ready for review" : "converts an open pull request to a draft"}`, async () => {
  const { render, load, writes } = prPane(prDetails({ isDraft: draft }));
  await load();
  menuItem(render(), draft ? "Ready for review" : "Convert to draft").props.onClick();
  assert.deepEqual(JSON.parse(JSON.stringify(writes())), [{ type: "set_pull_request_draft", sessionId: "session", input: { pr: prRef, draft: !draft } }]);
});

const confirmAction = (tree: Element, label: string) => find(tree, "AlertDialogAction", node => textContent(node.props.children) === label);
const confirmOpen = (tree: Element) => find(tree, "AlertDialog").props.open;

for (const action of ["merge", "rebase"]) it(`PR ${action} asks in a dialog and sends the PR identity shown when it opened`, async () => {
  let details = prDetails();
  const { render, load, flush, writes } = prPane(undefined, async () => details);
  await load();
  assert.equal(confirmOpen(render()), false);
  trigger(render(), action === "merge" ? "Squash and merge" : "Rebase locally").props.onClick();
  assert.deepEqual(writes(), []);
  assert.equal(confirmOpen(render()), true);
  if (action === "rebase") assert.throws(() => confirmAction(render(), "Merge and settle"));
  details = prDetails({ headRefOid: "b".repeat(40) });
  await load(1);
  confirmAction(render(), action === "merge" ? "Squash and merge" : "Rebase").props.onClick();
  await flush();
  assert.equal(confirmOpen(render()), false);
  assert.deepEqual(JSON.parse(JSON.stringify(writes())), [{ type: "change_pull_request", sessionId: "session", action, input: { pr: prRef, headOid: "a".repeat(40), baseBranch: "main", ...(action === "merge" ? { method: "SQUASH" } : {}) } }]);
});

it("Merge and settle settles the Agent Session only after the merge succeeds", async () => {
  for (const fails of [false, true]) {
    const { render, load, flush, writes } = prPane(undefined, undefined, async input => { if (fails && input.type === "change_pull_request") throw new Error("no"); });
    await load();
    trigger(render(), "Squash and merge").props.onClick();
    confirmAction(render(), "Merge and settle").props.onClick();
    await flush();
    assert.deepEqual(writes().map(call => call.type), fails ? ["change_pull_request"] : ["change_pull_request", "settle"]);
    if (!fails) assert.equal(writes()[1].sessionId, "session");
  }
});

it("reads a project pull request by number, hides Rebase and Suggest, and sends the project with each write", async () => {
  const { render, load, flush, calls, props, writes } = prPane();
  Object.assign(props, { target: { project: "/repo" }, number: 1 });
  await load();
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), { type: "pull_request", project: "/repo", number: 1 });
  assert.throws(() => menuItem(render(), "Rebase locally"));
  assert.throws(() => confirmAction(render(), "Merge and settle"));
  menuItem(render(), "Edit title and body").props.onClick();
  assert.throws(() => findButton(render(), "Suggest"));
  menuItem(render(), "Convert to draft").props.onClick();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(writes())), [{ type: "set_pull_request_draft", project: "/repo", input: { pr: prRef, draft: true } }]);
});

it("posts a comment, and submits a review with a body unless it approves", async () => {
  const { render, load, flush, writes } = prPane();
  await load();
  assert.throws(() => reviewForm(render(), "Approve"));
  findButton(render(), "Approve").props.onClick();
  assert.equal(findButton(reviewForm(render(), "Approve"), "Approve").props.disabled, false);
  findButton(render(), "Request changes").props.onClick();
  assert.throws(() => reviewForm(render(), "Approve"));
  assert.equal(findButton(reviewForm(render(), "Request changes"), "Request changes").props.disabled, true);
  find(reviewForm(render(), "Request changes"), "Textarea").props.onChange({ target: { value: "Fix this." } });
  reviewForm(render(), "Request changes").props.onSubmit({ preventDefault() {} });
  await flush();
  assert.throws(() => reviewForm(render(), "Request changes"));
  findButton(render(), "Comment").props.onClick();
  assert.equal(findButton(reviewForm(render(), "Comment"), "Post comment").props.disabled, true);
  find(reviewForm(render(), "Comment"), "Textarea").props.onChange({ target: { value: "Looks fine." } });
  reviewForm(render(), "Comment").props.onSubmit({ preventDefault() {} });
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(writes())), [
    { type: "submit_pull_request_review", sessionId: "session", input: { pr: prRef, event: "REQUEST_CHANGES", body: "Fix this." } },
    { type: "comment_pull_request", sessionId: "session", input: { pr: prRef, body: "Looks fine." } },
  ]);
});

it("submits the pending review from any review button without a message, or discards it", async () => {
  const pending = { ...prDetails().threads[1], id: "T_pending", pending: true };
  const { render, load, flush, writes } = prPane(prDetails({ threads: [pending], pendingReviewId: "PRR_1" }));
  await load();
  assert.match(textContent(find(render(), "section", node => node.props["aria-label"] === "Review")), /1 pending comment/);
  assert.throws(() => find(render(), "form", node => node.props["aria-label"] === "Reply to thread in b.ts line 2"));
  findButton(render(), "Comment").props.onClick();
  reviewForm(render(), "Comment").props.onSubmit({ preventDefault() {} });
  await flush();
  findButton(render(), "Discard").props.onClick();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(writes())), [
    { type: "submit_pull_request_review", sessionId: "session", input: { pr: prRef, event: "COMMENT", body: "" } },
    { type: "discard_pull_request_review", sessionId: "session", pr: prRef },
  ]);
});

it("adds a line comment to the pending review and shows open threads under their line", async () => {
  const { render, load, flush, writes, added } = prPane();
  await load();
  const decorate = () => find(render(), "LineDecorationsProvider").props.value;
  const line = { kind: "added", old: undefined, new: 2, text: "+const b = 2;" };
  const place = { side: "RIGHT", line: 2 };
  const parts = () => decorate()("b.ts", line, place);
  assert.match(textContent(parts().below), /Resolve thread/);
  find(parts().actions, "Button", node => node.props["aria-label"] === "Comment on b.ts new line 2").props.onClick();
  const form = () => find(parts().below, "form", node => node.props["aria-label"] === "Comment on b.ts new line 2");
  find(form(), "Textarea").props.onChange({ target: { value: "Why?" } });
  form().props.onSubmit({ preventDefault() {} });
  await flush();
  find(parts().actions, "Button", node => node.props["aria-label"] === "Add b.ts new line 2 to Draft").props.onClick();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(writes())), [{ type: "comment_pull_request_line", sessionId: "session", input: { pr: prRef, path: "b.ts", line: 2, side: "RIGHT", body: "Why?" } }]);
  assert.deepEqual(added, ["b.ts new line 2:\n\n```diff\n+const b = 2;\n```"]);
  assert.equal(decorate()("c.ts", line, place).below, undefined);
});

it("reads the files of the pull request only when the Files tab shows, and each diff from the same commits", async () => {
  const range = { base: "a".repeat(40), head: "b".repeat(40) };
  const { render, load, flush, writes, effects } = prPane(prDetails({ threads: [] }), undefined, async () => ({ files: [{ status: "M", path: "a.ts" }], range }));
  await load();
  assert.equal(find(render(), "Tabs").props.value, "files");
  effects.findLast(effect => effect.deps?.[0] === "files")!();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(writes())), [{ type: "pull_request_changes", sessionId: "session", pr: prRef }]);
  await find(render(), "ChangedFiles").props.readDiff("a.ts");
  assert.deepEqual(JSON.parse(JSON.stringify(writes().at(-1))), { type: "pull_request_diff", sessionId: "session", pr: prRef, path: "a.ts", range });
});

it("hides Add to Draft without a handler and shows a refusal from the handler", async () => {
  const { render, load, flush, props } = prPane(prDetails({ mergeable: "CONFLICTING" }));
  await load();
  const item = () => find(render(), "AccordionItem", node => node.props.value === "T_open");
  props.onAddToDraft = undefined;
  assert.throws(() => findButton(render(), "Add to Draft"));
  props.onAddToDraft = async () => { throw new Error("409 Conflict: This pull request is not open."); };
  findButton(item(), "Add to Draft").props.onClick();
  await flush();
  assert.equal(rowStatus(item()), "This pull request is not open.");
  findButton(find(render(), "section", node => node.props["aria-label"] === "Merge summary"), "Add to Draft");
});

it("PR merge is unavailable without a permitted method or for a draft", async () => {
  for (const extra of [{ mergeMethods: [] }, { mergeMethods: ["MERGE"], isDraft: true }]) {
    const { render, load } = prPane(prDetails(extra));
    await load();
    assert.equal(find(render(), "Button", node => ["Merge", "Merge commit"].includes(textContent(node.props.children))).props.disabled, true);
  }
});

it("has no Refresh of its own; the Git pane header owns Refresh", async () => {
  const { render, load } = prPane();
  await load();
  assert.throws(() => findButton(render(), "Refresh"));
});

it("sends one pull_request read after a comment, an edit and a manual Refresh", async () => {
  let details = prDetails();
  const { render, load, flush, calls, props, effects } = prPane(undefined, async () => details);
  const reads = () => calls.filter(call => call.type === "pull_request").length;
  const summarize = async (summary: Record<string, unknown> = {}) => {
    props.summary = { number: 1, url: details.url, state: details.state, isDraft: details.isDraft, checks: "failing", checksCompleted: 5, reviewDecision: null, unresolvedThreads: 1, updatedAt: details.updatedAt, ...summary };
    render();
    effects.findLast(effect => /^(\{|null$)/.test(String(effect.deps?.[0])))!();
    await flush();
  };
  await summarize();
  await load();
  assert.equal(reads(), 1);
  details = { ...details, updatedAt: "u1" };
  findButton(render(), "Comment").props.onClick();
  find(reviewForm(render(), "Comment"), "Textarea").props.onChange({ target: { value: "typed comment" } });
  reviewForm(render(), "Comment").props.onSubmit({ preventDefault() {} });
  await flush();
  await summarize();
  assert.equal(reads(), 2);
  details = { ...details, updatedAt: "u2", title: "Final" };
  menuItem(render(), "Edit title and body").props.onClick();
  find(render(), "form", node => node.props["aria-label"] === "Edit pull request").props.onSubmit({ preventDefault() {} });
  await flush();
  await summarize();
  assert.equal(reads(), 3);
  details = { ...details, updatedAt: "u3" };
  await load(1);
  await summarize();
  assert.equal(reads(), 4);
  await summarize({ checks: "passing" });
  assert.equal(reads(), 5);
  await summarize({ unresolvedThreads: 0 });
  assert.equal(reads(), 6);
  await summarize({ reviewDecision: "APPROVED" });
  assert.equal(reads(), 7);
});

it("reads again when the document becomes visible", async () => {
  const { calls, load, listeners, flush } = prPane();
  await load();
  for (const listener of listeners.visibilitychange ?? []) listener();
  await flush();
  assert.equal(calls.filter(call => call.type === "pull_request").length, 2);
});

it("shows the Pull request tab with the failure text when a read fails", async () => {
  let fail = true;
  const available: boolean[] = [];
  const { props, load, render } = prPane(undefined, async () => { if (fail) throw new Error("409 Conflict: GitHub request failed: offline"); return prDetails(); });
  props.onAvailable = (value: boolean) => { available.push(value); };
  await load();
  assert.deepEqual(available, [true]);
  assert.equal(textContent(find(render(), "p", node => node.props.role === "alert")), "Pull request could not be read. GitHub request failed: offline");
  fail = false;
  await load(1);
  assert.deepEqual(available, [true, true]);
});

it("prefixes only a failed read with the last-read notice", async () => {
  let fail = false;
  const { render, load, flush } = prPane(undefined, async () => { if (fail) throw new Error("409 Conflict: offline"); return prDetails(); }, async () => { throw new Error("409 Conflict: denied"); });
  await load();
  menuItem(render(), "Convert to draft").props.onClick();
  await flush();
  assert.equal(textContent(find(render(), "p", node => node.props.role === "alert")), "denied");
  fail = true;
  await load(1);
  assert.match(textContent(find(render(), "p", node => node.props.role === "alert")), /^Showing the last pull request read\. Pull request could not be read\. offline$/);
});

it("keeps typed comment text and shows the error when the comment fails", async () => {
  const { render, load, flush } = prPane(undefined, undefined, async () => { throw new Error("locked"); });
  await load();
  findButton(render(), "Comment").props.onClick();
  const form = () => reviewForm(render(), "Comment");
  find(form(), "Textarea").props.onChange({ target: { value: "typed comment" } });
  form().props.onSubmit({ preventDefault() {} });
  await flush();
  assert.equal(find(form(), "Textarea").props.value, "typed comment");
  assert.match(textContent(find(render(), "p", node => node.props.role === "alert")), /locked/);
});

it("disables every action while a write is in flight", async () => {
  let release!: () => void;
  const { render, load, flush } = prPane(undefined, undefined, () => new Promise<void>(resolve => { release = resolve; }));
  await load();
  startReply(render(), "T_open");
  find(find(render(), "form", node => node.props["aria-label"] === "Reply to thread in b.ts line 2"), "Textarea").props.onChange({ target: { value: "reply" } });
  menuItem(render(), "Convert to draft").props.onClick();
  const buttons = findAll(render(), "Button");
  assert.ok(buttons.length >= 9);
  for (const button of buttons) assert.equal(Boolean(button.props.disabled), !["Add to Draft", "View in Files"].includes(textContent(button.props.children)), textContent(button.props.children));
  for (const field of findAll(render(), "Textarea")) assert.equal(field.props.disabled, true);
  release();
  await flush();
  assert.equal(findButton(render(), "Comment").props.disabled, false);
});

it("shows an alert and keeps the typed title and body when Suggest fails", async () => {
  const { render, load, flush } = prPane(undefined, undefined, async () => { throw new Error("409 Conflict: no model"); });
  await load();
  menuItem(render(), "Edit title and body").props.onClick();
  const form = () => find(render(), "form", node => node.props["aria-label"] === "Edit pull request");
  find(form(), "Input").props.onChange({ target: { value: "Typed title" } });
  find(form(), "Textarea").props.onChange({ target: { value: "Typed body" } });
  findButton(render(), "Suggest").props.onClick();
  await flush();
  assert.match(textContent(find(render(), "p", node => node.props.role === "alert")), /^No suggestion\. no model$/);
  assert.equal(find(form(), "Input").props.value, "Typed title");
  assert.equal(find(form(), "Textarea").props.value, "Typed body");
});

it("closes the Edit form on Cancel and opens it again with the current title and body", async () => {
  let details = prDetails();
  const { render, load } = prPane(undefined, async () => details);
  await load();
  menuItem(render(), "Edit title and body").props.onClick();
  const form = () => find(render(), "form", node => node.props["aria-label"] === "Edit pull request");
  find(form(), "Input").props.onChange({ target: { value: "Discarded" } });
  findButton(form(), "Cancel").props.onClick();
  assert.throws(() => form());
  details = prDetails({ title: "Renamed", body: "New body" });
  await load(1);
  menuItem(render(), "Edit title and body").props.onClick();
  assert.equal(find(form(), "Input").props.value, "Renamed");
  assert.equal(find(form(), "Textarea").props.value, "New body");
});

for (const next of [null, "other"]) it(`closes the Merge, Rebase and Edit forms when the pull request becomes ${next ?? "absent"}`, async () => {
  for (const [button, label] of [["Squash and merge", ""], ["Rebase locally", ""], ["Edit title and body", "Edit pull request"]]) {
    let details: unknown = prDetails();
    const { render, load } = prPane(undefined, async () => details);
    await load();
    const shown = () => label ? Boolean(find(render(), "form", node => node.props["aria-label"] === label)) : confirmOpen(render());
    const hidden = () => label ? assert.throws(shown, label) : assert.equal(confirmOpen(render()), false, button);
    trigger(render(), button!).props.onClick();
    assert.equal(shown(), true);
    details = next === null ? null : prDetails({ id: "PR_two", number: 2 });
    await load(1);
    hidden();
    if (next) {
      details = prDetails();
      await load(2);
      hidden();
    }
  }
});

it("keeps a typed reply on its thread when a reload reorders the threads", async () => {
  let details = prDetails();
  const { render, load } = prPane(undefined, async () => details);
  await load();
  threadFilter(render(), "all");
  startReply(render(), "T_open");
  const reply = (place: string) => find(find(render(), "form", node => node.props["aria-label"] === `Reply to thread in ${place}`), "Textarea");
  reply("b.ts line 2").props.onChange({ target: { value: "on b" } });
  const threads = (details as any).threads as any[];
  details = prDetails({ threads: [{ ...threads[0], isResolved: false }, { ...threads[1], isResolved: true }] });
  await load(1);
  assert.deepEqual(findAll(find(render(), "Accordion", node => node.props["aria-label"] === "Review threads"), "AccordionItem").map(node => node.props.value), ["T_resolved", "T_open"]);
  assert.equal(reply("b.ts line 2").props.value, "on b");
  startReply(render(), "T_resolved");
  assert.equal(reply("a.ts line 1").props.value, "");
});

it("keeps the newest pull request read when an older response arrives last", async () => {
  const pending: ((value: unknown) => void)[] = [];
  const { render, load, flush } = prPane(undefined, () => new Promise(resolve => pending.push(resolve)));
  await load(0);
  await load(1);
  pending[1]!(prDetails({ title: "Newest" }));
  await flush();
  pending[0]!(prDetails({ title: "Oldest" }));
  await flush();
  const overview = textContent(find(render(), "header"));
  assert.match(overview, /Newest/);
  assert.doesNotMatch(overview, /Oldest/);
});

it("Stack changes immediately replace the PR pane and keep the tab order", () => {
  const pane = component("git-pane", async () => undefined);
  const render = () => pane.render("GitPane", { sessionId: "session" });
  find(render(), "PullRequestPane").props.onAvailable(true);
  find(render(), "StackPane").props.onAvailable(true);
  const before = render();
  find(before, "StackPane").props.onChange();
  const after = render();
  assert.notEqual(find(before, "PullRequestPane").key, find(after, "PullRequestPane").key);
  assert.deepEqual(findAll(after, "TabsTrigger").map(node => node.props.value), ["Changes", "Pull request", "Stack"]);
});

function pushPane(replaced: string[]) {
  const calls: any[] = [];
  gitState = { revision: "a", branch: "feature", head: "b".repeat(40), changed: 0, ahead: 1, behind: 1, upstream: true, github: true };
  const pane = component("git-pane", async input => {
    calls.push(input);
    if (input.type === "push_state") return { branch: "feature", head: "b".repeat(40), remote: "c".repeat(40), replaced };
  });
  const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  return { calls, flush, render: () => pane.render("GitPane", { sessionId: "session" }) };
}

it("pushes at once when the push replaces no remote commits", async () => {
  const { calls, flush, render } = pushPane([]);
  findButton(render(), "Push").props.onClick();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), { type: "push", sessionId: "session", head: "b".repeat(40) });
  assert.match(textContent(find(render(), "p", node => node.props.role === "status").props.children), /Pushed feature/);
  gitState = undefined;
});

it("shows the commits a push replaces and pushes with replace only after confirmation", async () => {
  const { calls, flush, render } = pushPane(["ccccccc remote work"]);
  findButton(render(), "Push").props.onClick();
  await flush();
  assert.equal(calls.filter(call => call.type === "push").length, 0);
  const confirm = find(render(), "section", node => node.props["aria-label"] === "Confirm push");
  assert.match(textContent(confirm), /ccccccc remote work/);
  findButton(confirm, "Replace and push").props.onClick();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), { type: "push", sessionId: "session", head: "b".repeat(40), replace: "c".repeat(40) });
  assert.throws(() => find(render(), "section", node => node.props["aria-label"] === "Confirm push"));
  gitState = undefined;
});

it("shows one sync step in the header and leaves Commit to the commit form", () => {
  gitState = { revision: "a", branch: "feature", head: "h", changed: 2, ahead: 1, behind: 0, upstream: true, github: true };
  const pane = component("git-pane", async () => undefined);
  const render = () => pane.render("GitPane", { sessionId: "session" });
  assert.deepEqual(findAll(find(render(), "header"), "Button").map(node => node.props["aria-label"] ?? textContent(node.props.children)), ["Push", "Refresh"]);
  gitState = { ...gitState as object, changed: 0, ahead: 0 };
  findButton(render(), "Create pull request").props.onClick();
  assert.equal(find(render(), "GitPullRequestForm").props.head, "h");
  gitState = undefined;
});

function commitForm(props: Record<string, unknown>, suggestion: Record<string, string> = {}) {
  const calls: any[] = [];
  const pane = component("git-commit-form", async input => { calls.push(input); return input.type === "commit" ? "d".repeat(40) : { [input.kind === "branch" ? "branch" : "message"]: suggestion[input.kind === "branch" ? "branch" : "message"] }; });
  const all: Record<string, any> = { sessionId: "session", paths: ["a.ts"], fingerprint: "f", branch: "feature", defaultBranch: "main", canRename: false, message: "", branchName: "", onCommitted() {}, ...props };
  const set = (key: string) => (value: any) => { all[key] = typeof value === "function" ? value(all[key]) : value; };
  all.onMessage = set("message");
  all.onBranchName = set("branchName");
  const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  return { calls, flush, render: () => pane.render("GitCommitForm", all) };
}
const submit = (tree: Element) => find(tree, "Button", node => node.props.type === "submit");

it("sends the selected files as paths", async () => {
  const { pane, flush } = changesPane();
  const props = changesProps("a");
  pane.render("GitChanges", props);
  pane.effects.at(-1)!();
  await flush();
  const checkbox = (path: string) => commitCheckbox(pane.render("GitChanges", props), path);
  assert.equal(checkbox("a.ts").props.checked, true);
  assert.equal(checkbox("b.ts").props.checked, true);
  checkbox("b.ts").props.onCheckedChange(false);
  assert.equal(checkbox("b.ts").props.checked, false);
  assert.deepEqual(find(pane.render("GitChanges", props), "GitCommitForm").props.paths, ["a.ts"]);
  const form = commitForm({ paths: ["a.ts"] });
  find(form.render(), "Textarea").props.onChange({ target: { value: "Add a" } });
  find(form.render(), "form").props.onSubmit({ preventDefault() {} });
  await form.flush();
  assert.deepEqual(JSON.parse(JSON.stringify(form.calls)), [{ type: "commit", sessionId: "session", fingerprint: "f", paths: ["a.ts"], message: "Add a" }]);
});

for (const branch of ["main", undefined]) it(`requires a new branch name ${branch ? "on the default branch" : "on a detached HEAD"}`, async () => {
  const { calls, flush, render } = commitForm({ branch });
  const input = () => find(render(), "Input");
  assert.equal(input().props.required, true);
  find(render(), "Textarea").props.onChange({ target: { value: "Add a" } });
  assert.equal(submit(render()).props.disabled, true);
  input().props.onChange({ target: { value: " feat/a " } });
  assert.equal(submit(render()).props.disabled, false);
  find(render(), "form").props.onSubmit({ preventDefault() {} });
  await flush();
  assert.equal(calls[0].branch, "feat/a");
});

it("offers an optional rename only when the branch can be renamed", () => {
  assert.throws(() => find(commitForm({}).render(), "Input"));
  assert.equal(find(commitForm({ canRename: true }).render(), "Input").props.required, false);
});

it("fills only empty fields from a suggestion, and only on click", async () => {
  const { calls, flush, render } = commitForm({ branch: "main" }, { message: "Model message", branch: "feat/model" });
  const suggest = (label: string) => find(render(), "Button", node => node.props["aria-label"] === label);
  assert.equal(calls.length, 0);
  find(render(), "Textarea").props.onChange({ target: { value: "Typed message" } });
  suggest("Suggest commit message").props.onClick();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{ type: "suggest_git_text", sessionId: "session", kind: "commit", paths: ["a.ts"] }]);
  assert.equal(find(render(), "Textarea").props.value, "Typed message");
  assert.equal(find(render(), "Input").props.value, "");
  suggest("Suggest branch name").props.onClick();
  await flush();
  assert.equal(calls[1].kind, "branch");
  assert.equal(find(render(), "Input").props.value, "feat/model");
});

for (const fails of [false, true]) it(`opens and cancels new branch entry, then handles add ${fails ? "failure" : "success"}`, async () => {
  const calls: any[] = [];
  const pane = component("stack-pane", async input => {
    calls.push(input);
    if (input.type === "change_stack") {
      if (fails) throw new Error("Branch already exists");
      return "Branch added";
    }
    return { available: true, conflicts: [], rebasing: false, ...managedStack([{ name: "feature" }]) };
  });
  const props = { sessionId: "session", onChange() {} };
  const render = () => pane.render("StackPane", props);
  render();
  pane.effects[0]!();
  await Promise.resolve();
  assert.throws(() => find(render(), "Input"));
  const open = () => find(render(), "Button", node => node.props["aria-label"] === "New branch");
  assert.equal(open().props.size, "icon-sm");
  assert.equal(find(open(), "Plus").props["aria-hidden"], "true");
  open().props.onClick();
  assert.equal(find(render(), "Input").props.autoFocus, true);
  assert.equal(find(render(), "Button", node => node.props.children === "Add branch").props.disabled, true);
  find(render(), "Input").props.onChange({ target: { value: "discard-me" } });
  find(render(), "Button", node => node.props.children === "Cancel").props.onClick();
  assert.throws(() => find(render(), "Input"));
  assert.equal(calls.filter(call => call.type === "change_stack").length, 0);
  open().props.onClick();
  assert.equal(find(render(), "Input").props.value, "");
  find(render(), "Input").props.onChange({ target: { value: "  feat/new-branch  " } });
  find(render(), "form").props.onSubmit({ preventDefault() {} });
  assert.equal(find(render(), "Button", node => node.props.children === "Cancel").props.disabled, true);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  const input = calls.find(call => call.type === "change_stack").input;
  assert.equal(input.action, "add");
  assert.equal(JSON.stringify(input.branches), JSON.stringify(["feat/new-branch"]));
  if (fails) {
    assert.equal(find(render(), "Input").props.value, "  feat/new-branch  ");
    assert.match(JSON.stringify(render()), /Branch already exists/);
  } else {
    assert.throws(() => find(render(), "Input"));
    assert.match(JSON.stringify(render()), /Branch added/);
    open().props.onClick();
    assert.equal(find(render(), "Input").props.value, "");
  }
});

for (const fails of [false, true]) it(`Stack checkout invalidates Git state after ${fails ? "failure" : "success"}`, async () => {
  let changes = 0;
  const status = { available: true, conflicts: [], rebasing: false, ...managedStack([{ name: "123" }]) };
  const pane = component("stack-pane", async (input) => {
    if (input.type === "change_stack" && fails) throw new Error("checkout failed");
    return input.type === "stack_status" ? status : "switched";
  });
  pane.render("StackPane", { sessionId: "session", onChange: () => { changes++; } });
  pane.effects[0]!();
  await Promise.resolve();
  const tree = pane.render("StackPane", { sessionId: "session", onChange: () => { changes++; } });
  find(stackRows(tree)[0]!, "Button").props.onClick();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(changes, 1);
});

it("copies linked titles top to bottom", async () => {
  const prs = [
    { number: 1, title: 'Base <fix> & "test"', url: "https://github.com/test/repo/pull/1", state: "MERGED" },
    { number: 2, title: "Top change", url: "https://github.com/test/repo/pull/2", state: "OPEN" },
  ];
  let copied: any[] = [];
  const pane = component("stack-pane", async () => ({ available: true, conflicts: [], rebasing: false,
    ...managedStack([{ name: "base", pr: prs[0] }, { name: "unpublished" }, { name: "top", pr: prs[1] }]),
  }), { Blob, ClipboardItem: class { data: any; constructor(data: any) { this.data = data; } }, navigator: { clipboard: { write: async (items: any[]) => { copied = items; } } } });
  const props = { sessionId: "session", onChange() { assert.fail("Copy must not change Git state"); } };
  pane.render("StackPane", props);
  pane.effects[0]!();
  await Promise.resolve();
  const button = find(pane.render("StackPane", props), "Button", node => node.props["aria-label"] === "Copy stack");
  assert.equal(button.props.size, "icon-sm");
  assert.equal(button.props.title, "Copy stack");
  assert.equal(find(button, "Copy").props["aria-hidden"], "true");
  assert.equal(button.props.disabled, false);
  button.props.onClick();
  await Promise.resolve();
  assert.equal(copied.length, 1);
  assert.equal(await copied[0].data["text/html"].text(), '<div><a href="https://github.com/test/repo/pull/2">Top change</a></div><div><a href="https://github.com/test/repo/pull/1">Base &lt;fix&gt; &amp; &quot;test&quot;</a></div>');
  assert.equal(await copied[0].data["text/plain"].text(), 'Top change\nBase <fix> & "test"');
  assert.match(JSON.stringify(pane.render("StackPane", props)), /Stack copied/);
});

it("reports clipboard failures for the stack", async () => {
  const pane = component("stack-pane", async () => ({ available: true, conflicts: [], rebasing: false,
    ...managedStack([{ name: "base", pr: { number: 1, title: "Base", url: "https://github.com/test/repo/pull/1" } }]),
  }), { Blob, ClipboardItem: class {}, navigator: { clipboard: { write: async () => { throw new Error("Permission denied"); } } } });
  const props = { sessionId: "session", onChange() {} };
  pane.render("StackPane", props);
  pane.effects[0]!();
  await Promise.resolve();
  find(pane.render("StackPane", props), "Button", node => node.props["aria-label"] === "Copy stack").props.onClick();
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.match(find(pane.render("StackPane", props), "p", node => node.props.role === "alert").props.children, /Could not copy .*Permission denied/);
});

for (const pr of [undefined, { number: 1, state: "OPEN" }]) it(`does not copy without ${pr ? "a PR link" : "PRs"}`, async () => {
  const pane = component("stack-pane", async () => ({ available: true, conflicts: [], rebasing: false,
    ...managedStack([{ name: "base", pr }]),
  }));
  const props = { sessionId: "session", onChange() {} };
  pane.render("StackPane", props);
  pane.effects[0]!();
  await Promise.resolve();
  const button = () => find(pane.render("StackPane", props), "Button", node => node.props["aria-label"] === "Copy stack");
  if (pr) assert.equal(button().props.disabled, true);
  else assert.throws(button, /Missing Button/);
});

it("keeps merged members from the tracked stack visible", async () => {
  const pane = component("stack-pane", async () => ({ available: true, conflicts: [], rebasing: false,
    ...managedStack([{ name: "merged-member", isMerged: true, pr: { number: 23, state: "CLOSED" } }]) }));
  const props = { sessionId: "session", onChange() {} };
  pane.render("StackPane", props);
  pane.effects[0]!();
  await Promise.resolve();
  const tree = pane.render("StackPane", props);
  assert.match(textContent(stackRows(tree)[0]), /#23merged-member/);
  assert.throws(() => find(tree, "Button", node => node.props.children === "Create stack"));
});

it("keeps a rejected Stack status command visible, with no Refresh of its own", async () => {
  let available = false;
  const pane = component("stack-pane", async () => { throw new Error("409 Conflict: command rejected"); });
  const props = { sessionId: "session", onChange() {}, onAvailable: (value: boolean) => { available = value; } };
  pane.render("StackPane", props);
  pane.effects[0]!();
  await Promise.resolve();
  const tree = pane.render("StackPane", props);
  pane.effects.at(-1)!();
  assert.equal(available, true);
  assert.equal(find(tree, "p", node => node.props.role === "alert").props.children, "command rejected");
  assert.throws(() => findButton(tree, "Refresh stack"));
});

it("copies links without titles and says that the titles could not be read", async () => {
  let copied: any[] = [];
  const pane = component("stack-pane", async () => ({ available: true, conflicts: [], rebasing: false, notice: "Pull request titles could not be read. Copy uses the links.",
    ...managedStack([{ name: "base", pr: { number: 1, url: "https://github.com/test/repo/pull/1" } }]) }),
  { Blob, ClipboardItem: class { data: any; constructor(data: any) { this.data = data; } }, navigator: { clipboard: { write: async (items: any[]) => { copied = items; } } } });
  const props = { sessionId: "session", onChange() {} };
  pane.render("StackPane", props);
  pane.effects[0]!();
  await flush();
  assert.match(JSON.stringify(pane.render("StackPane", props)), /titles could not be read/);
  const button = find(pane.render("StackPane", props), "Button", node => node.props["aria-label"] === "Copy stack");
  assert.equal(button.props.disabled, false);
  button.props.onClick();
  await flush();
  assert.equal(await copied[0].data["text/html"].text(), '<div><a href="https://github.com/test/repo/pull/1">https://github.com/test/repo/pull/1</a></div>');
  assert.equal(await copied[0].data["text/plain"].text(), "https://github.com/test/repo/pull/1");
});

it("shows Git State and gives the PR pane the summary when the pull request summary changes", async () => {
  gitState = { revision: "a", branch: "feature", head: "h", changed: 1, ahead: 2, behind: 0, upstream: true, github: true };
  const pane = component("git-pane", async () => undefined);
  const render = () => pane.render("GitPane", { sessionId: "session" });
  render();
  const pr = find(render(), "PullRequestPane").props.revision;
  assert.equal(textContent(find(render(), "strong")), "feature");
  hintText(render(), text => text === "2 ahead, 0 behind.");
  gitState = { ...gitState as object, revision: "b" };
  render();
  assert.equal(find(render(), "PullRequestPane").props.revision, pr);
  gitState = { ...gitState as object, pr: { number: 9, url: "https://github.com/test/repo/pull/9", state: "OPEN", isDraft: false, checks: "failing", reviewDecision: null, unresolvedThreads: 0 } };
  render();
  assert.equal(find(render(), "PullRequestPane").props.revision, pr);
  assert.equal(find(render(), "PullRequestPane").props.summary, (gitState as { pr: unknown }).pr);
  const link = find(render(), "a", node => textContent(node).includes("#9"));
  assert.equal(find(link, "PullRequestIndicators").props.pr, (gitState as { pr: unknown }).pr);
  assert.equal(link.props.href, "https://github.com/test/repo/pull/9");
  gitState = undefined;
});

// Renders GitChanges with its ChangedFiles, and runs the ChangedFiles effect as a commit would.
function changesComponent(command: (input: any) => Promise<any>) {
  const pane = component("git-changes", command);
  const files = component("changed-files", command);
  return {
    effects: pane.effects,
    render: (name: string, props: any): Element => {
      const tree = pane.render(name, props);
      const list = findAll(tree, "ChangedFiles")[0];
      if (!list) return tree;
      const shown = files.render("ChangedFiles", list.props);
      files.effects.at(-1)!();
      return { type: "root", props: { children: [tree, shown] } };
    },
  };
}

function changesPane() {
  const calls: any[] = [];
  let listed = [{ status: " M", path: "a.ts" }, { status: "??", path: "b.ts" }];
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  const pane = changesComponent(async input => {
    calls.push(input);
    if (input.type === "git_changes") return { files: [...listed], commits: input.view === "branch" ? ["abc Add a"] : [], ...(input.view === "uncommitted" ? { fingerprint: "f", branch: "feature", defaultBranch: "main", canRename: false } : {}) };
    return { text: `--- a/${input.path}\n+++ b/${input.path}\n@@ -1 +1 @@\n-old\n+${calls.length}\n` };
  });
  const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
  return { calls, pane, flush, plain, list: (files: typeof listed) => { listed = files; }, diffs: () => calls.filter(call => call.type === "git_diff") };
}
function changesProps(revision: string) {
  const props: Record<string, unknown> = { sessionId: "session", revision, view: "uncommitted", footer: {}, onCommitted() {} };
  props.onViewChange = (view: string) => { props.view = view; };
  return props;
}

it("reads a file diff once when its Changes row opens", async () => {
  const { calls, pane, flush, plain, diffs } = changesPane();
  const props = changesProps("a");
  const render = () => pane.render("GitChanges", props);
  render();
  pane.effects.at(-1)!();
  await flush();
  assert.deepEqual(plain(calls), [{ type: "git_changes", sessionId: "session", view: "uncommitted" }]);
  assert.equal(find(render(), "Accordion").props.multiple, true);
  find(render(), "Accordion").props.onValueChange(["a.ts"]);
  await flush();
  assert.deepEqual(plain(diffs()), [{ type: "git_diff", sessionId: "session", view: "uncommitted", path: "a.ts" }]);
  find(render(), "Accordion").props.onValueChange(["a.ts", "b.ts"]);
  await flush();
  assert.deepEqual(diffs().map(call => call.path), ["a.ts", "b.ts"]);
  assert.match(find(find(render(), "AccordionItem", node => node.props.value === "a.ts"), "AccordionContent").props.children.props.diff.text, /\+2\n$/);
  find(render(), "Accordion").props.onValueChange(["b.ts"]);
  await flush();
  assert.equal(diffs().length, 2);
});

it("reads the Changes list and open diffs again when the revision changes", async () => {
  const { calls, pane, flush, plain, diffs } = changesPane();
  const props = changesProps("a");
  pane.render("GitChanges", props);
  pane.effects.at(-1)!();
  await flush();
  find(pane.render("GitChanges", props), "Accordion").props.onValueChange(["b.ts"]);
  await flush();
  props.revision = "b";
  pane.render("GitChanges", props);
  pane.effects.at(-1)!();
  await flush();
  pane.render("GitChanges", props);
  await flush();
  assert.equal(calls.filter(call => call.type === "git_changes").length, 2);
  assert.deepEqual(diffs().map(call => call.path), ["b.ts", "b.ts"]);
});

it("switches the Changes view between uncommitted and branch", async () => {
  const { calls, pane, flush, plain } = changesPane();
  const props = changesProps("a");
  const render = () => pane.render("GitChanges", props);
  render();
  pane.effects.at(-1)!();
  await flush();
  find(render(), "Accordion").props.onValueChange(["a.ts"]);
  await flush();
  find(render(), "Tabs").props.onValueChange("branch");
  assert.throws(() => find(render(), "ChangedFiles"));
  pane.effects.at(-1)!();
  await flush();
  assert.deepEqual(calls.filter(call => call.type === "git_changes").map(call => call.view), ["uncommitted", "branch"]);
  find(render(), "Accordion").props.onValueChange(["b.ts"]);
  await flush();
  assert.deepEqual(plain(calls.at(-1)), { type: "git_diff", sessionId: "session", view: "branch", path: "b.ts" });
  assert.equal(textContent(find(render(), "ul", node => node.props["aria-label"] === "Branch commits")), "abc Add a");
});

it("keeps the newest diff when an older response arrives last", async () => {
  const pending: ((value: unknown) => void)[] = [];
  const pane = changesComponent(input => input.type === "git_changes"
    ? Promise.resolve({ files: [{ status: " M", path: "a.ts" }], commits: [] })
    : new Promise(resolve => pending.push(resolve)));
  const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
  const props = changesProps("a");
  const diffOf = () => find(find(pane.render("GitChanges", props), "AccordionItem", node => node.props.value === "a.ts"), "AccordionContent").props.children.props.diff;
  pane.render("GitChanges", props);
  pane.effects.at(-1)!();
  await flush();
  find(pane.render("GitChanges", props), "Accordion").props.onValueChange(["a.ts"]);
  props.revision = "b";
  pane.render("GitChanges", props);
  pane.effects.at(-1)!();
  await flush();
  pane.render("GitChanges", props);
  assert.equal(pending.length, 2);
  pending[1]!({ text: "new" });
  await flush();
  pending[0]!({ text: "old" });
  await flush();
  assert.equal(diffOf().text, "new");
});

it("closes a row when its file leaves the list and reads no diff for it", async () => {
  const { pane, flush, plain, list, diffs } = changesPane();
  const props = changesProps("a");
  pane.render("GitChanges", props);
  pane.effects.at(-1)!();
  await flush();
  find(pane.render("GitChanges", props), "Accordion").props.onValueChange(["a.ts", "b.ts"]);
  await flush();
  list([{ status: " M", path: "a.ts" }]);
  for (const revision of ["b", "c"]) {
    props.revision = revision;
    pane.render("GitChanges", props);
    pane.effects.at(-1)!();
    await flush();
  }
  assert.deepEqual(plain(find(pane.render("GitChanges", props), "Accordion").props.value), ["a.ts"]);
  assert.deepEqual(diffs().map(call => call.path), ["a.ts", "b.ts", "a.ts", "a.ts"]);
});

it("keeps an unchecked file unchecked across a revision change and the Branch view, and selects new files", async () => {
  const { pane, flush, list } = changesPane();
  const props = changesProps("a");
  const render = () => pane.render("GitChanges", props);
  const reread = async () => { render(); pane.effects.at(-1)!(); await flush(); };
  await reread();
  const box = (path: string) => commitCheckbox(render(), path);
  box("b.ts").props.onCheckedChange(false);
  props.revision = "b";
  await reread();
  assert.equal(box("b.ts").props.checked, false);
  list([{ status: "A ", path: "a.ts" }]);
  find(render(), "Tabs").props.onValueChange("branch");
  await reread();
  list([{ status: " M", path: "a.ts" }, { status: "??", path: "b.ts" }, { status: "??", path: "c.ts" }]);
  find(render(), "Tabs").props.onValueChange("uncommitted");
  await reread();
  assert.equal(box("b.ts").props.checked, false);
  assert.equal(box("c.ts").props.checked, true);
  assert.deepEqual(find(render(), "GitCommitForm").props.paths, ["a.ts", "c.ts"]);
});

it("selects and deselects every file, including those not shown", async () => {
  const { pane, flush, list } = changesPane();
  const files = Array.from({ length: 600 }, (_, index) => ({ status: "??", path: `file-${index}` }));
  list(files);
  const props = changesProps("a");
  const render = () => pane.render("GitChanges", props);
  const reread = async () => { render(); pane.effects.at(-1)!(); await flush(); };
  const all = () => find(render(), "Checkbox").props;
  const box = (path: string) => commitCheckbox(render(), path).props;
  const paths = () => [...find(render(), "GitCommitForm").props.paths];
  const more = () => textContent(findAll(render(), "p").at(-1));
  await reread();
  assert.deepEqual([all().checked, all().indeterminate], [true, false]);

  all().onCheckedChange(false);
  assert.deepEqual([all().checked, all().indeterminate], [false, false]);
  assert.deepEqual(paths(), []);
  assert.equal(more(), "100 more files, not included in the commit");

  box("file-3").onCheckedChange(true);
  assert.deepEqual([all().checked, all().indeterminate], [false, true]);
  assert.deepEqual(paths(), ["file-3"]);

  list([{ status: "??", path: "added" }, ...files]);
  props.revision = "b";
  await reread();
  assert.equal(box("added").checked, false);
  assert.deepEqual(paths(), ["file-3"]);

  all().onCheckedChange(true);
  assert.deepEqual([all().checked, all().indeterminate], [true, false]);
  assert.equal(paths().length, 601);
  assert.equal(more(), "101 more files, included in the commit");

  list([]);
  props.revision = "c";
  await reread();
  assert.equal(findAll(render(), "Checkbox").length, 0);
});

it("has no select all in the Branch view", async () => {
  const { pane, flush } = changesPane();
  const props = { ...changesProps("a"), view: "branch" };
  pane.render("GitChanges", props);
  pane.effects.at(-1)!();
  await flush();
  assert.equal(findAll(pane.render("GitChanges", props), "Checkbox").length, 0);
});

it("keeps the commit text across a view switch and shows no stale list after a view change", async () => {
  const { pane, flush } = changesPane();
  const props = changesProps("a");
  const render = () => pane.render("GitChanges", props);
  render(); pane.effects.at(-1)!(); await flush();
  find(render(), "GitCommitForm").props.onMessage("Keep this");
  find(render(), "GitCommitForm").props.onBranchName("feat/keep");
  props.view = "branch";
  assert.equal(findNamed(render(), "Memo"), undefined);
  assert.throws(() => find(render(), "GitCommitForm"));
  render(); pane.effects.at(-1)!(); await flush();
  props.view = "uncommitted";
  render(); pane.effects.at(-1)!(); await flush();
  assert.equal(find(render(), "GitCommitForm").props.message, "Keep this");
  assert.equal(find(render(), "GitCommitForm").props.branchName, "feat/keep");
});

it("cancels a push replacement without pushing", async () => {
  const { calls, flush, render } = pushPane(["ccccccc remote work"]);
  findButton(render(), "Push").props.onClick();
  await flush();
  findButton(find(render(), "section", node => node.props["aria-label"] === "Confirm push"), "Cancel").props.onClick();
  assert.throws(() => find(render(), "section", node => node.props["aria-label"] === "Confirm push"));
  assert.equal(calls.filter(call => call.type === "push").length, 0);
  gitState = undefined;
});

it("shows an alert when the push state cannot be read", async () => {
  gitState = { revision: "a", branch: "feature", head: "h", changed: 0, ahead: 1, behind: 0, upstream: true, github: true };
  const pane = component("git-pane", async input => { if (input.type === "push_state") throw new Error("409 Conflict: No remote is configured."); });
  const render = () => pane.render("GitPane", { sessionId: "session" });
  findButton(render(), "Push").props.onClick();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(textContent(find(render(), "p", node => node.props.role === "alert")), "No remote is configured.");
  gitState = undefined;
});

it("offers no Push on the default branch", () => {
  gitState = { revision: "a", branch: "main", defaultBranch: "main", head: "h", changed: 0, ahead: 1, behind: 0, upstream: true, github: true };
  const pane = component("git-pane", async () => undefined);
  assert.throws(() => findButton(pane.render("GitPane", { sessionId: "session" }), "Push"));
  gitState = undefined;
});

it("sends the HEAD shown when the pull request form opened and links the created pull request", () => {
  gitState = { revision: "a", branch: "feature", head: "h1", changed: 0, ahead: 0, behind: 0, upstream: true, github: true };
  const pane = component("git-pane", async () => undefined);
  const render = () => pane.render("GitPane", { sessionId: "session" });
  findButton(render(), "Create pull request").props.onClick();
  gitState = { ...gitState as object, head: "h2" };
  assert.equal(find(render(), "GitPullRequestForm").props.head, "h1");
  find(render(), "GitPullRequestForm").props.onCreated("https://github.com/test/repo/pull/6");
  const link = find(find(render(), "p", node => node.props.role === "status"), "a");
  assert.equal(link.props.href, "https://github.com/test/repo/pull/6");
  assert.match(find(render(), "p", node => node.props.role === "status").props.className, /break-all/);
  gitState = undefined;
});

it("fills the pull request title from the first branch commit and sends the form", async () => {
  const calls: any[] = [];
  let fail = false;
  const pane = component("git-pull-request-form", async input => {
    calls.push(input);
    if (input.type === "git_changes") return { files: [], commits: ["bbb Second change", "aaa First change"] };
    if (fail) throw new Error("409 Conflict: GitHub refused");
    return "https://github.com/test/repo/pull/6";
  });
  const created: string[] = [];
  const props = { sessionId: "session", head: "h1", onCreated: (url: string) => created.push(url), onCancel() {} };
  const render = () => pane.render("GitPullRequestForm", props);
  const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  render(); pane.effects.at(-1)!(); await flush();
  assert.equal(find(render(), "Input").props.value, "First change");
  find(render(), "Textarea").props.onChange({ target: { value: "Body" } });
  find(render(), "Switch").props.onCheckedChange(false);
  fail = true;
  find(render(), "form").props.onSubmit({ preventDefault() {} });
  await flush();
  assert.equal(textContent(find(render(), "p", node => node.props.role === "alert")), "GitHub refused");
  fail = false;
  find(render(), "form").props.onSubmit({ preventDefault() {} });
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), { type: "create_pull_request", sessionId: "session", head: "h1", title: "First change", body: "Body", draft: false });
  assert.deepEqual(created, ["https://github.com/test/repo/pull/6"]);
});

it("shows only the host's message when the Changes list or a commit is refused", async () => {
  const refusal = () => Promise.reject(new Error("409 Conflict: This Scope has uncommitted changes."));
  const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  const changes = component("git-changes", refusal);
  const props = changesProps("a");
  changes.render("GitChanges", props);
  changes.effects.at(-1)!();
  await flush();
  assert.equal(textContent(find(changes.render("GitChanges", props), "p", node => node.props.role === "status")), "This Scope has uncommitted changes.");
  const form = component("git-commit-form", refusal);
  const all: Record<string, unknown> = { sessionId: "session", paths: ["a.ts"], fingerprint: "f", branch: "feature", defaultBranch: "main", canRename: false, message: "Add a", branchName: "", onMessage() {}, onBranchName() {}, onCommitted() {} };
  find(form.render("GitCommitForm", all), "form").props.onSubmit({ preventDefault() {} });
  await flush();
  assert.equal(textContent(find(form.render("GitCommitForm", all), "p", node => node.props.role === "alert")), "This Scope has uncommitted changes.");
});

it("disables switching, Rebase, Submit stack and Sync stack while the Scope has uncommitted changes, and says why", async () => {
  const status = { available: true, conflicts: [], rebasing: false, ...managedStack([{ name: "base" }, { name: "top" }]) };
  for (const changed of [0, 2]) {
    const { render } = await stackPane(async () => status, { git: { revision: "a", branch: "top", head: "h", changed, ahead: 0, behind: 0, upstream: true } });
    for (const label of ["Rebase", "Submit stack", "Sync stack"]) assert.equal(findButton(render(), label).props.disabled, changed > 0, label);
    assert.equal(find(stackRows(render())[1]!, "Button").props.disabled, changed > 0);
    assert.equal(findAll(render(), "p", node => /^Commit or discard the uncommitted changes/.test(textContent(node))).length, changed > 0 ? 1 : 0);
  }
});

it("says only which branch a row switched to, and reports the branch", async () => {
  const status = { available: true, conflicts: [], rebasing: false, ...managedStack([{ name: "base", pr: { number: 7 } }, { name: "top" }]) };
  const switched: unknown[] = [];
  const { render } = await stackPane(async input => input.type === "change_stack" ? "Switched to branch 'base'\nYour branch is up to date with 'origin/base'." : status, { onSwitched: (branch: unknown) => switched.push(branch) });
  find(stackRows(render())[1]!, "Button").props.onClick();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(textContent(find(render(), "pre", node => node.props.role === "status")), "Switched to base.");
  assert.deepEqual(switched, [status.view.branches[0]]);
});

it("says why Merge is not available, near the actions", async () => {
  const reason = (node: Element) => /^(Merge is not available for a draft|You cannot merge this Pull Request)/.test(textContent(node));
  for (const [extra, text] of [[{ mergeMethods: [], isDraft: false }, "You cannot merge this Pull Request in this repository."], [{ mergeMethods: ["MERGE"], isDraft: true }, "Merge is not available for a draft. Mark the pull request ready for review first."]] as const) {
    const { render, load } = prPane(prDetails(extra));
    await load();
    assert.equal(textContent(find(render(), "p", reason)), text);
  }
  const { render, load } = prPane(prDetails({ mergeMethods: ["MERGE"], isDraft: false }));
  await load();
  assert.equal(findAll(render(), "p", reason).length, 0);
});

it("selects all remaining files again after a commit", async () => {
  const { pane, flush, list } = changesPane();
  const props = changesProps("a");
  pane.render("GitChanges", props);
  pane.effects.at(-1)!();
  await flush();
  const checkbox = (path: string) => commitCheckbox(pane.render("GitChanges", props), path);
  checkbox("b.ts").props.onCheckedChange(false);
  find(pane.render("GitChanges", props), "GitCommitForm").props.onCommitted("d".repeat(40));
  list([{ status: "??", path: "b.ts" }]);
  props.revision = "b";
  pane.render("GitChanges", props);
  pane.effects.at(-1)!();
  await flush();
  assert.equal(checkbox("b.ts").props.checked, true);
  assert.deepEqual(find(pane.render("GitChanges", props), "GitCommitForm").props.paths, ["b.ts"]);
});

it("keeps the remaining files deselected after a commit that followed deselect all", async () => {
  const { pane, flush, list } = changesPane();
  const props = changesProps("a");
  const render = () => pane.render("GitChanges", props);
  const reread = async () => { render(); pane.effects.at(-1)!(); await flush(); };
  await reread();
  find(render(), "Checkbox").props.onCheckedChange(false);
  commitCheckbox(render(), "a.ts").props.onCheckedChange(true);
  find(render(), "GitCommitForm").props.onCommitted("d".repeat(40));
  list([{ status: " M", path: "a.ts" }, { status: "??", path: "b.ts" }]);
  props.revision = "b";
  await reread();
  assert.equal(find(render(), "Checkbox").props.checked, false);
  assert.deepEqual([...find(render(), "GitCommitForm").props.paths], []);
});

it("disables Create stack and New branch while the Scope has uncommitted changes", async () => {
  const git = (changed: number) => ({ git: { revision: "a", branch: "feature", head: "h", changed, ahead: 0, behind: 0, upstream: true } });
  for (const changed of [0, 2]) {
    const create = await stackPane(async () => createStatus(), git(changed));
    assert.equal(findButton(create.render(), "Create stack").props.disabled, changed > 0);
    const stacked = await stackPane(async () => ({ available: true, conflicts: [], rebasing: false, ...managedStack([{ name: "base" }, { name: "top" }]) }), git(changed));
    assert.equal(find(stacked.render(), "Button", node => node.props["aria-label"] === "New branch").props.disabled, changed > 0);
  }
});

it("says Draft for a draft pull request in the Stack list", async () => {
  const { render } = await stackPane(async () => ({ available: true, conflicts: [], rebasing: false, ...managedStack([{ name: "base", pr: { number: 7 } }, { name: "top" }]) }));
  const draft = await stackPane(async () => {
    const value = { available: true, conflicts: [], rebasing: false, ...managedStack([{ name: "base", pr: { number: 7 } }, { name: "top" }]) };
    Object.assign(value.view.branches[0]!.pr!, { isDraft: true });
    return value;
  });
  assert.match(textContent(stackRows(draft.render())[1]), /#7\. Draft\./);
  assert.match(textContent(stackRows(render())[1]), /#7\. Open\./);
});

const cardView = (checks = "passing") => ({
  trunk: "main", currentBranch: "b",
  branches: [
    { name: "a", isCurrent: false, isMerged: false, isQueued: false, needsRebase: false, pr: { number: 1, title: "A", state: "OPEN", checks: "passing" } },
    { name: "b", isCurrent: true, isMerged: false, isQueued: false, needsRebase: false, pr: { number: 2, title: "B", state: "OPEN", checks } },
  ],
});
function stackCard(props: Record<string, unknown>, answer: (input: any) => unknown = () => undefined) {
  const calls: any[] = [];
  const pane = component("pull-request-stack", async input => { calls.push(input); return answer(input); });
  const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  return { calls, flush, render: () => pane.render("PullRequestStack", props) };
}
const cardRow = (tree: Element, title: string) => find(stackRows(tree).find(row => textContent(row).endsWith(title))!, "Button");

it("Stack card switches branch with an Agent Session and opens the pull request without one", async () => {
  let changed = 0;
  const withSession = stackCard({ view: cardView(), sessionId: "session", onChange: () => { changed++; } });
  assert.equal(cardRow(withSession.render(), "B").props.disabled, true);
  cardRow(withSession.render(), "A").props.onClick();
  await withSession.flush();
  assert.deepEqual(JSON.parse(JSON.stringify(withSession.calls)), [{ type: "change_stack", sessionId: "session", input: { action: "checkout", branches: ["a"] } }]);
  assert.equal(changed, 1);
  const opened: number[] = [];
  const without = stackCard({ view: cardView(), onOpen: (number: number) => opened.push(number) });
  cardRow(without.render(), "A").props.onClick();
  assert.deepEqual(opened, [1]);
  assert.throws(() => findButton(without.render(), "Merge stack"));
});

it("Stack card offers Merge stack only when every branch can merge, and merges after confirmation", async () => {
  assert.throws(() => findButton(stackCard({ view: cardView("failing"), sessionId: "session" }).render(), "Merge stack"));
  const { calls, flush, render } = stackCard({ view: cardView(), sessionId: "session" }, input => input.type === "prepare_stack" ? { token: "t", action: "merge", view: cardView(), mergeMethods: ["SQUASH", "MERGE"] } : undefined);
  findButton(render(), "Merge stack").props.onClick();
  await flush();
  confirmAction(stackConfirm(render()).render(), "Squash and merge").props.onClick();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    { type: "prepare_stack", sessionId: "session", action: "merge" },
    { type: "change_stack", sessionId: "session", input: { action: "merge", token: "t", method: "SQUASH" } },
  ]);
});

it("Pull Requests page uses a live Agent Session of the pull request for Add to Draft and the Stack, and hides the Project picker", () => {
  const opened: string[] = [];
  const page = component("pull-requests-page", async () => undefined);
  const show = () => page.render("PullRequestsPage", { project: "/repo", pullRequest: 1, drafts: {}, onNavigate() {}, onSession: (id: string) => opened.push(id) });
  assert.throws(() => find(show(), "ProjectPicker"));
  const walk = (node: any): any[] => node && typeof node === "object" ? [...(node.type?.name === "PullRequestDetail" ? [node] : []), ...[node.props?.children].flat(Infinity).flatMap(walk)] : [];
  const render = () => { const element = walk(show())[0]; return element.type(element.props); };
  find(render(), "PullRequestPane").props.onRead(prDetails());
  assert.equal(find(render(), "PullRequestPane").props.onAddToDraft, undefined);
  assert.equal(find(render(), "PullRequestPane").props.stack.sessionId, undefined);
  findButton(find(render(), "PullRequestPane").props.headerAction, "Start Agent Session");
  agentSessions = [{ id: "older", restingAt: "2025-01-01", git: { pr: { number: 1, url: "https://github.com/test/repo/pull/1" } } }, { id: "live", restingAt: "2025-01-02", git: { changed: 2, pr: { number: 1, url: "https://github.com/test/repo/pull/1" } } }];
  assert.equal(typeof find(render(), "PullRequestPane").props.onAddToDraft, "function");
  assert.deepEqual(JSON.parse(JSON.stringify(find(render(), "PullRequestPane").props.stack)), { sessionId: "live", changed: true });
  findButton(find(render(), "PullRequestPane").props.headerAction, "Open Agent Session").props.onClick();
  assert.deepEqual(opened, ["live"]);
  agentSessions = [];
});

it("opens a thread's line in the Files tab", async () => {
  const { render, load } = prPane();
  await load();
  findButton(find(render(), "AccordionItem", node => node.props.value === "T_open"), "View in Files").props.onClick();
  assert.equal(find(render(), "Tabs").props.value, "files");
});

it("shows one status line, with no readiness rows, for a pull request that is no longer open", async () => {
  for (const [state, text] of [["MERGED", /^Mergedinto main/], ["CLOSED", /^Closed/]] as const) {
    const { render, load } = prPane(prDetails({ state, mergeable: "CONFLICTING", closedAt: "2025-01-03T00:00:00Z" }));
    await load();
    const summary = find(render(), "section", node => node.props["aria-label"] === "Merge summary");
    assert.match(textContent(summary), text);
    assert.match(textContent(summary), /2025-01-03$/);
    assert.doesNotMatch(textContent(summary), /conflict|passed|review/i);
  }
});

it("counts the current pull request of the Stack from the trunk", () => {
  const branches = ["bottom", "middle", "top"].map((name, index) => ({ name, isMerged: false, isQueued: false, needsRebase: false, pr: { number: index + 1, state: "OPEN" } }));
  for (const [current, text] of [["bottom", "1 of 3"], ["top", "3 of 3"]] as const) {
    const card = component("pull-request-stack", async () => undefined);
    const tree = card.render("PullRequestStack", { view: { trunk: "main", currentBranch: current, branches: branches.map(branch => ({ ...branch, isCurrent: branch.name === current })) } });
    const heading = find(tree, "AccordionTrigger").props.children.props.children[0];
    assert.match(textContent(heading.type(heading.props)), new RegExp(text));
  }
});

function findNamed(element: any, name: string, matches: (element: Element) => boolean = () => true): any {
  if (element?.type?.name === name && matches(element)) return element;
  for (const child of [element?.props?.children].flat(Infinity)) {
    const found = child && typeof child === "object" ? findNamed(child, name, matches) : undefined;
    if (found) return found;
  }
}
function commitCheckbox(tree: Element, path: string): Element {
  const { type, props } = findNamed(tree, "Memo", node => node.props.path === path);
  return type(props);
}
function listPage(command: (input: any) => unknown) {
  const opened: unknown[] = [];
  const calls: any[] = [];
  const page = component("pull-requests-page", async input => { calls.push(JSON.parse(JSON.stringify(input))); return command(input); }, { setTimeout: (run: () => void) => { run(); }, clearTimeout() {} });
  const render = (): Element => {
    const list = findNamed(page.render("PullRequestsPage", { project: "/repo", drafts: {}, onNavigate: (_: string, number: number) => opened.push(number), onSession: (id: string) => opened.push(id) }), "PullRequestList");
    return list.type(list.props);
  };
  const load = async () => { render(); page.effects.at(-1)!(); for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const rows = (label: string): Element => { const found = findNamed(render(), "PullRequestRows", node => node.props.label === label); return found.type(found.props); };
  const type = (value: string) => find(render(), "Input").props.onChange({ target: { value } });
  return { calls, opened, render, load, rows, type };
}
const listItem = (number: number, extra: object = {}) => ({ repo: "test/repo", number, id: `PR_${number}`, title: `T${number}`, author: "me", mine: true, state: "OPEN", isDraft: false, updatedAt: "2025-01-01T00:00:00Z", checks: "none", reviewDecision: null, reviewRequested: false, reviewers: [], additions: 12, deletions: 4, ...extra });

it("lists open pull requests with the Base Branch, diff size and the author when it is not the viewer", async () => {
  const page = listPage(() => [listItem(1), listItem(2, { author: "octocat", mine: false, baseBranch: "feature" })]);
  await page.load();
  assert.deepEqual(page.calls, [{ type: "project_pull_requests", project: "/repo", state: "open" }]);
  const [mine, other] = findAll(page.rows("Pull requests"), "li");
  assert.equal(textContent(mine), "#1T1+12 −42025-01-01");
  assert.equal(textContent(other), "#2T2featureoctocat+12 −42025-01-01");
  find(other, "button").props.onClick();
  assert.deepEqual(page.opened, [2]);
});

it("groups open pull requests by who acts next, only when there is Review activity", async () => {
  const page = listPage(input => input.state === "closed" || input.query ? [listItem(9, { state: "MERGED", reviewRequested: true })] : [
    listItem(1), listItem(2, { reviewers: ["octocat", "hubot"] }), listItem(3, { reviewDecision: "APPROVED", reviewers: ["octocat"] }), listItem(4, { reviewDecision: "CHANGES_REQUESTED" }),
    listItem(5, { author: "octocat", mine: false, reviewRequested: true, reviewers: ["me"] }), listItem(6, { author: "octocat", mine: false, reviewDecision: "CHANGES_REQUESTED" }),
  ]);
  await page.load();
  const groups = findAll(page.rows("Pull requests"), "AccordionItem");
  assert.deepEqual(groups.map(group => [textContent(find(group, "AccordionTrigger")), findAll(group, "li").map(row => row.key)]), [
    ["Needs my review1", ["PR_5"]], ["Changes requested1", ["PR_4"]], ["Approved1", ["PR_3"]], ["Waiting for review1", ["PR_2"]], ["Other2", ["PR_1", "PR_6"]],
  ]);
  assert.match(textContent(groups[3]), /waiting on octocat \+1/);
  assert.doesNotMatch(textContent(groups[2]), /waiting on/);
  find(page.render(), "Tabs").props.onValueChange("closed");
  await page.load();
  assert.equal(page.rows("Pull requests").type, "ul");
});

it("opens the Agent Session of a pull request that was active last", async () => {
  const session = (id: string, restingAt: string) => ({ id, restingAt, git: { pr: { number: 1, url: "https://github.com/test/repo/pull/1" } } });
  agentSessions = [session("older", "2025-01-01"), session("newer", "2025-01-03"), session("middle", "2025-01-02")];
  const page = listPage(() => [listItem(1), listItem(2)]);
  await page.load();
  const [linked, plain] = findAll(page.rows("Pull requests"), "li");
  find(linked, "TooltipTrigger").props.render.props.onClick();
  assert.deepEqual(page.opened, ["newer"]);
  assert.throws(() => find(plain, "TooltipTrigger"));
  agentSessions = [];
});

it("shows recently closed pull requests when none is open", async () => {
  const page = listPage(input => input.state === "open" ? [] : Array.from({ length: 12 }, (_, index) => listItem(index + 1, { state: "MERGED" })));
  await page.load();
  assert.deepEqual(page.calls.map(call => call.state), ["open", "closed"]);
  assert.match(textContent(page.render()), /No open pull requests\. Recently closed:/);
  assert.equal(findAll(page.rows("Recently closed pull requests"), "li").length, 10);
});

it("shows no checks for a pull request that is no longer open", async () => {
  const page = listPage(() => [listItem(1, { checks: "failing" }), listItem(2, { state: "MERGED", checks: "failing" })]);
  await page.load();
  const [open, merged] = findAll(page.rows("Pull requests"), "li");
  assert.equal(find(open, "PullRequestIndicators").props.pr.checks, "failing");
  assert.equal(find(merged, "PullRequestIcon").props.indicator.label, "Merged");
  assert.throws(() => find(merged, "PullRequestIndicators"));
});

it("searches every state, and a state tab clears the search", async () => {
  const page = listPage(() => []);
  page.type("rail");
  await page.load();
  assert.deepEqual(page.calls, [{ type: "project_pull_requests", project: "/repo", query: "rail" }]);
  assert.match(textContent(page.render()), /No pull requests match\./);
  assert.equal(find(page.render(), "Tabs").props.value, null);
  find(page.render(), "Tabs").props.onValueChange("closed");
  assert.equal(find(page.render(), "Input").props.value, "");
  await page.load();
  assert.deepEqual(page.calls.at(-1), { type: "project_pull_requests", project: "/repo", state: "closed" });
  assert.match(textContent(page.render()), /No closed pull requests\./);
});

it("offers Open only for a number or a URL, and opens it on submit", () => {
  const page = listPage(() => []);
  assert.throws(() => find(page.render(), "Button"));
  page.type("https://github.com/test/repo/pull/283");
  assert.match(textContent(find(page.render(), "Button")), /^Open #283/);
  find(page.render(), "form").props.onSubmit({ preventDefault() {} });
  assert.deepEqual(page.opened, [283]);
});
