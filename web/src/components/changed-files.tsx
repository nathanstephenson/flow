import { useEffect, useRef, useState, type ReactNode } from "react";
import type { DiffExcerpt, GitDiff, GitFile } from "../../../src/protocol/git.ts";
import { hunksUnchanged, numberedDiff } from "@client/diff.ts";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion.tsx";
import { NumberedDiff } from "@/components/numbered-diff.tsx";
import { diffNotice, failureText, fileStatus, moreFiles, SHOWN_FILES, splitPath, type FileStatusTone } from "@/presentation/git.ts";

type Diffs = Record<string, GitDiff | { error: string }>;

const toneClasses: Record<FileStatusTone, string> = { added: "text-diff-added", changed: "text-status-active", deleted: "text-destructive", other: "text-muted-foreground" };

type Props = {
  files: GitFile[];
  readDiff: (path: string) => Promise<GitDiff>;
  leading?: (file: GitFile) => ReactNode;
  committed?: (file: GitFile) => boolean;
  target?: DiffExcerpt | undefined;
};

export function ChangedFiles({ files, readDiff, leading, committed, target }: Props) {
  const [open, setOpen] = useState<string[]>([]);
  const [diffs, setDiffs] = useState<Diffs>({});
  const requests = useRef<Record<string, number>>({});
  const seen = useRef(files);
  const list = useRef<HTMLDivElement>(null);
  const scrolled = useRef<DiffExcerpt>(undefined);
  const targetListed = Boolean(target && files.some(file => file.path === target.path));
  const beyond = files.slice(SHOWN_FILES);
  const targetBeyond = target && beyond.find(file => file.path === target.path);
  const shown = [...files.slice(0, SHOWN_FILES), ...(targetBeyond ? [targetBeyond] : [])];
  const hidden = beyond.filter(file => file !== targetBeyond);
  const targetDiff = target && diffs[target.path];
  const outdated = target && (!targetListed || (targetDiff && "text" in targetDiff && !hunksUnchanged(target.hunks, numberedDiff(targetDiff.text).hunks)));

  useEffect(() => {
    if (!target || !targetListed) return;
    if (!open.includes(target.path)) read(target.path);
    setOpen(current => current.includes(target.path) ? current : [...current, target.path]);
  }, [target, targetListed]);

  useEffect(() => {
    if (!target || !targetDiff || scrolled.current === target) return;
    scrolled.current = target;
    const item = [...list.current?.querySelectorAll<HTMLElement>("[data-path]") ?? []].find(element => element.dataset["path"] === target.path);
    (item?.querySelector(`[data-line="${target.line}"]`) ?? item)?.scrollIntoView({ block: "center" });
  }, [target, targetDiff]);

  function read(path: string) {
    const request = (requests.current[path] ?? 0) + 1;
    requests.current[path] = request;
    const store = (value: Diffs[string]) => { if (requests.current[path] === request) setDiffs(current => ({ ...current, [path]: value })); };
    void readDiff(path).then(store, (failure: unknown) => store({ error: failureText(failure) }));
  }

  useEffect(() => {
    if (seen.current === files) return;
    seen.current = files;
    const listed = (path: string) => files.some(file => file.path === path);
    setOpen(current => current.filter(listed));
    for (const path of open.filter(listed)) read(path);
  }, [files]);

  return (
    <div ref={list}>
    {outdated ? <p role="status" className="pb-2 text-xs text-muted-foreground">This file changed after the excerpt was made (at <span className="font-mono">{target.head.slice(0, 8)}</span>). This change is outdated or missing.</p> : null}
    <Accordion
      multiple
      value={open}
      onValueChange={(value: string[]) => {
        for (const path of value) if (!open.includes(path)) read(path);
        setOpen(value);
      }}
    >
      {shown.map(file => (
        <AccordionItem key={file.path} value={file.path} data-path={file.path} className="border-b last:border-b-0">
          <div className="flex min-w-0 items-center gap-2">
            {leading?.(file)}
            <div className="min-w-0 flex-1">
              <AccordionTrigger className="min-w-0 gap-2 rounded-none py-1.5 text-left font-mono text-xs font-normal">
                <FileRow file={file} />
              </AccordionTrigger>
            </div>
          </div>
          <AccordionContent className="pb-2">
            <FileDiff path={file.path} diff={diffs[file.path]} />
          </AccordionContent>
        </AccordionItem>
      ))}
    </Accordion>
    {hidden.length > 0 ? <p className="pt-2 text-xs text-muted-foreground">{moreFiles(hidden.length, committed && hidden.filter(committed).length)}</p> : null}
    </div>
  );
}

function FileRow({ file }: { file: GitFile }) {
  const status = fileStatus(file.status);
  const { folder, name } = splitPath(file.path);
  return <>
    <span title={file.status} className={`w-4 shrink-0 font-semibold ${toneClasses[status.tone]}`}>{status.glyph}</span>
    <span className="flex min-w-0 flex-1" title={file.path}><span className="min-w-0 truncate text-muted-foreground">{folder}</span><span className="max-w-full shrink-0 truncate">{name}</span></span>
    {file.added === undefined ? null : <span className="shrink-0 tabular-nums"><span className="text-diff-added">+{file.added}</span> <span className="text-destructive">−{file.removed}</span></span>}
  </>;
}

function FileDiff({ path, diff }: { path: string; diff: GitDiff | { error: string } | undefined }) {
  if (!diff) return <p className="text-xs text-muted-foreground">Reading diff…</p>;
  if ("error" in diff) return <p role="status" className="text-xs text-muted-foreground">{diff.error}</p>;
  const numbered = "text" in diff ? numberedDiff(diff.text) : undefined;
  if (!numbered?.hunks.length) return <p className="text-xs text-muted-foreground">{diffNotice(diff, path)}</p>;
  return (
    <pre className="@container m-0 max-h-[32rem] overflow-auto rounded-md border bg-muted p-2 font-mono text-xs whitespace-pre text-foreground">
      <NumberedDiff hunks={numbered.hunks} deleted={numbered.deleted} path={path} />
    </pre>
  );
}
