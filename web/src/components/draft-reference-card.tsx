import { ChevronDown, ChevronUp, CircleX, ExternalLink, FileText, GitMerge, MessageSquare, X } from "lucide-react";
import { useMemo, useState } from "react";
import { parseMarkdown } from "@client/markdown.ts";
import { Markdown } from "@/components/markdown.tsx";
import { Button } from "@/components/ui/button.tsx";
import { diffLineClass } from "@/components/diff-text.tsx";
import { cn } from "@/lib/utils.ts";
import { draftReferences, safePullRequestUrl, type DraftReference } from "@/presentation/pull-request.ts";

const ICONS = { line: FileText, thread: MessageSquare, check: CircleX, conflict: GitMerge };

function badge(reference: DraftReference): string {
  switch (reference.kind) {
    case "line": return `${reference.side} line ${reference.line}`;
    case "thread": return ["thread", ...(reference.line === undefined ? [] : [`line ${reference.line}`]), ...(reference.outdated ? ["outdated"] : [])].join(" · ");
    case "check": return reference.log?.truncated ? "failed check · part of log" : "failed check";
    case "conflict": return "merge conflict";
  }
}

function bodyLines(reference: DraftReference): string[] {
  const text = reference.kind === "check" ? reference.log?.text : reference.kind === "conflict" ? undefined : reference.diff;
  return text === undefined ? [] : text.split("\n");
}

function lineClass(reference: DraftReference, text: string): string | undefined {
  if (reference.kind === "check") return undefined;
  if (text.startsWith("@@")) return "text-muted-foreground";
  return diffLineClass(text.startsWith("+") ? "added" : text.startsWith("-") ? "removed" : "context");
}

function Title({ reference }: { reference: DraftReference }) {
  if (reference.kind === "check") return <span className="min-w-0 truncate font-medium">{reference.name}</span>;
  if (reference.kind === "conflict") return <span className="min-w-0 truncate font-medium">#{reference.number} {reference.head} → {reference.base}</span>;
  const slash = reference.path.lastIndexOf("/");
  return (
    <>
      <span className="min-w-0 shrink truncate font-medium">{reference.path.slice(slash + 1)}</span>
      <span className="min-w-0 flex-1 basis-0 truncate text-muted-foreground [direction:rtl] text-left">{`\u200E${reference.path.slice(0, Math.max(0, slash))}`}</span>
    </>
  );
}

export function DraftReferenceCard({ reference, compact = false, onEdit, onRemove }: {
  reference: DraftReference;
  compact?: boolean;
  onEdit?: () => void;
  onRemove?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const Icon = ICONS[reference.kind];
  const url = reference.kind === "check" && reference.url ? safePullRequestUrl(reference.url) : undefined;
  const lines = bodyLines(reference);
  const max = compact ? 2 : 4;
  const hidden = open ? 0 : Math.max(0, lines.length - max);
  const fromEnd = reference.kind === "check";
  const shown = hidden === 0 ? lines : fromEnd ? lines.slice(-max) : lines.slice(0, max);
  const fold = lines.length > max ? (
    <button type="button" className="flex w-full items-center justify-center gap-1 border-t py-0.5 text-[11px] text-muted-foreground hover:bg-muted" onClick={() => setOpen(!open)}>
      {open ? <><ChevronUp className="size-3" />Show less</> : <>{fromEnd ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}{hidden} {fromEnd ? "earlier" : "more"} line{hidden === 1 ? "" : "s"}</>}
    </button>
  ) : null;

  return (
    <div className="overflow-hidden rounded-md border bg-background text-xs text-foreground" title={reference.kind === "line" || reference.kind === "thread" ? reference.path : undefined}>
      <div className="flex items-center gap-1.5 px-2 py-1">
        <Icon className={cn("size-3.5 shrink-0", reference.kind === "check" ? "text-destructive" : "text-muted-foreground")} aria-hidden />
        <Title reference={reference} />
        <span className="ml-auto shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{badge(reference)}</span>
        {url ? <a href={url} target="_blank" rel="noreferrer" title="Open check" aria-label="Open check" className="text-muted-foreground hover:text-foreground"><ExternalLink className="size-3.5" /></a> : null}
        {onEdit ? <Button size="icon-xs" variant="ghost" title="Edit as text" aria-label="Edit as text" onClick={onEdit}><span className="font-mono text-[10px]">MD</span></Button> : null}
        {onRemove ? <Button size="icon-xs" variant="ghost" title="Remove reference" aria-label="Remove reference" onClick={onRemove}><X /></Button> : null}
      </div>
      {reference.kind === "conflict" ? <p className="m-0 border-t px-2 py-1 text-muted-foreground">Bring in {reference.base} and resolve the conflicts.</p> : null}
      {fromEnd ? fold : null}
      {shown.length ? (
        <pre className="m-0 overflow-x-auto border-t py-1 font-mono text-xs">
          {shown.map((text, index) => <div key={index} className={cn("px-2", lineClass(reference, text))}>{text || " "}</div>)}
        </pre>
      ) : null}
      {fromEnd ? null : fold}
      {reference.kind === "thread" && reference.comments.length ? (
        <div className="space-y-1 border-t px-2 py-1">
          {reference.comments.map((comment, index) => (
            <p key={index} className={cn("m-0 whitespace-pre-wrap [overflow-wrap:anywhere]", compact && "line-clamp-2")}>
              <span className="font-medium">{comment.author}</span> <span className="text-muted-foreground">{comment.body}</span>
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function TextWithReferences({ text, query = "", compact = true }: { text: string; query?: string; compact?: boolean }) {
  const parts = useMemo(() => {
    const found: (DraftReference | string)[] = [];
    let at = 0;
    for (const reference of draftReferences(text)) {
      found.push(text.slice(at, reference.from), reference);
      at = reference.to;
    }
    found.push(text.slice(at));
    return found.filter(part => typeof part !== "string" || part.trim() !== "");
  }, [text]);
  return parts.map((part, index) => typeof part === "string"
    ? <Markdown key={index} blocks={parseMarkdown(part.trim())} query={query} />
    : <DraftReferenceCard key={index} reference={part} compact={compact} />);
}
