import { memo, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import type { ChangesView, DiffExcerpt, GitChanges as Changes, GitDiff, GitFile, TourView } from "../../../src/protocol/git.ts";
import { useHost } from "@/host.tsx";
import { Checkbox } from "@/components/ui/checkbox.tsx";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs.tsx";
import { ChangedFiles } from "@/components/changed-files.tsx";
import { GitCommitForm } from "@/components/git-commit-form.tsx";
import { TourPane } from "@/components/tour-pane.tsx";
import { failureText, noChanges } from "@/presentation/git.ts";

type BranchView = "diff" | "tour";
type Selection = { all: boolean; except: Set<string> };

const everyFile: Selection = { all: true, except: new Set() };
const noFile: Selection = { all: false, except: new Set() };

const BRANCH_VIEW_KEY = "flow.git-branch-view";

type Props = {
  sessionId: string;
  revision: string;
  view: ChangesView;
  branch?: boolean;
  changed?: number | undefined;
  footer?: HTMLElement | null;
  onViewChange: (view: ChangesView) => void;
  onCommitted: (commit: string) => void;
  diffTarget?: DiffExcerpt | undefined;
};

export function GitChanges({ sessionId, revision, view, branch = true, changed, footer, onViewChange, onCommitted, diffTarget }: Props) {
  const { connection } = useHost();
  const [read, setRead] = useState<{ view: ChangesView; changes: Changes }>();
  const changes = read?.view === view ? read.changes : undefined;
  const [selection, setSelection] = useState(everyFile);
  const [message, setMessage] = useState("");
  const [branchName, setBranchName] = useState("");
  const [error, setError] = useState("");
  const [branchView, setBranchView] = useState<BranchView>("diff");
  const [target, setTarget] = useState<DiffExcerpt>();
  const [branchFiles, setBranchFiles] = useState<number>();
  const selected = (file: GitFile) => selection.all !== selection.except.has(file.path);
  const paths = view === "uncommitted" && changes ? changes.files.filter(selected).map(file => file.path) : [];

  function showBranchView(value: BranchView, excerpt?: DiffExcerpt) {
    setTarget(excerpt);
    setBranchView(value);
    writeBranchView(value);
  }

  useEffect(() => {
    if (diffTarget) showBranchView("diff", diffTarget);
  }, [diffTarget]);

  useEffect(() => {
    if (readBranchView() !== "tour") return;
    let cancelled = false;
    void connection.command<TourView>({ type: "tour", sessionId }).then(
      (tour) => { if (!cancelled && tour.state !== "idle") setBranchView("tour"); },
      () => {},
    );
    return () => { cancelled = true; };
  }, [connection, sessionId]);

  useEffect(() => {
    let cancelled = false;
    void connection.command<Changes>({ type: "git_changes", sessionId, view }).then(
      (value) => {
        if (cancelled) return;
        setRead({ view, changes: value });
        if (view === "branch") setBranchFiles(value.files.length);
        setError("");
        if (view === "uncommitted") {
          const listed = new Set(value.files.map(file => file.path));
          setSelection(current => ({ ...current, except: new Set([...current.except].filter(path => listed.has(path))) }));
        }
      },
      (failure: unknown) => { if (!cancelled) setError(failureText(failure)); },
    );
    return () => { cancelled = true; };
  }, [connection, sessionId, view, revision]);

  return (
    <section aria-label="Changes" className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {branch ? <Tabs
          value={view}
          onValueChange={(value: ChangesView) => {
            onViewChange(value);
            setError("");
          }}
        >
          <TabsList aria-label="Change views">
            <TabsTrigger value="uncommitted" className="h-6 gap-1.5 px-2 text-xs">Uncommitted{changed ? <Count value={changed} /> : null}</TabsTrigger>
            <TabsTrigger value="branch" className="h-6 gap-1.5 px-2 text-xs">Branch{branchFiles ? <Count value={branchFiles} /> : null}</TabsTrigger>
          </TabsList>
        </Tabs> : null}
        {view === "branch" ? (
          <Tabs value={branchView} onValueChange={(value: BranchView) => showBranchView(value)}>
            <TabsList aria-label="Branch views">
              <TabsTrigger value="diff" className="h-6 px-2 text-xs">Diff</TabsTrigger>
              <TabsTrigger value="tour" className="h-6 px-2 text-xs">Tour</TabsTrigger>
            </TabsList>
          </Tabs>
        ) : null}
      </div>
      {view === "branch" && branchView === "tour" ? <TourPane key={sessionId} target={{ sessionId }} onOpenDiff={(excerpt) => showBranchView("diff", excerpt)} /> : error ? <p role="status" className="text-muted-foreground">{error}</p> : !changes ? <p>Reading changes…</p> : <>
        {changes.base ? <p className="text-xs text-muted-foreground">Changes since {changes.base}.</p> : null}
        {changes.commits.length > 0 ? <ul aria-label="Branch commits" className="space-y-0.5 font-mono text-xs">{changes.commits.map(commit => <li key={commit} className="truncate">{commit}</li>)}</ul> : null}
        {changes.files.length === 0 ? <p>{noChanges(view)}</p> : <div>
          {view === "uncommitted" ? (
            <label className="flex items-center gap-2 border-b py-1.5 text-xs text-muted-foreground">
              <Checkbox
                checked={paths.length === changes.files.length}
                indeterminate={paths.length > 0 && paths.length < changes.files.length}
                onCheckedChange={(next: boolean) => setSelection(next ? everyFile : noFile)}
              />
              Select all
            </label>
          ) : null}
          <ChangedFiles
            files={changes.files}
            target={target?.view === view ? target : undefined}
            readDiff={(path) => connection.command<GitDiff>({ type: "git_diff", sessionId, view, path })}
            leading={view === "uncommitted" ? (file) => (
              <CommitCheckbox path={file.path} checked={selected(file)} setSelection={setSelection} />
            ) : undefined}
            committed={view === "uncommitted" ? selected : undefined}
          />
        </div>}
        {view === "uncommitted" && changes.fingerprint && changes.files.length > 0 && footer ? createPortal(
          <GitCommitForm
            sessionId={sessionId}
            paths={paths}
            fingerprint={changes.fingerprint}
            branch={changes.branch}
            defaultBranch={changes.defaultBranch}
            canRename={changes.canRename === true}
            message={message}
            branchName={branchName}
            onMessage={setMessage}
            onBranchName={setBranchName}
            onCommitted={(commit) => { setSelection(({ all }) => all ? everyFile : noFile); onCommitted(commit); }}
          />,
          footer,
        ) : null}
      </>}
    </section>
  );
}

const CommitCheckbox = memo(function CommitCheckbox({ path, checked, setSelection }: { path: string; checked: boolean; setSelection: Dispatch<SetStateAction<Selection>> }) {
  return (
    <Checkbox
      aria-label={`Commit ${path}`}
      checked={checked}
      onCheckedChange={(next: boolean) => setSelection(({ all, except }) => {
        const updated = new Set(except);
        if (next === all) updated.delete(path); else updated.add(path);
        return { all, except: updated };
      })}
    />
  );
});

function Count({ value }: { value: number }) {
  return <span className="text-muted-foreground tabular-nums">{value}</span>;
}

function readBranchView(): BranchView {
  try {
    return window.localStorage.getItem(BRANCH_VIEW_KEY) === "tour" ? "tour" : "diff";
  } catch {
    return "diff";
  }
}

function writeBranchView(view: BranchView): void {
  try {
    window.localStorage.setItem(BRANCH_VIEW_KEY, view);
  } catch {
    // The view still applies for this page's lifetime.
  }
}
