import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import type { Entry } from "@client/reduce.ts";
import { lineDiff, toolDiffs, textDiff, type DiffLineKind, type EditDiff } from "@client/diff.ts";
import { ExpandableImage } from "@/components/expandable-image.tsx";
import { Highlighted } from "@/components/highlighted.tsx";
import { DiffText, diffLineClass } from "@/components/diff-text.tsx";
import { cn } from "@/lib/utils.ts";
import { Button } from "@/components/ui/button.tsx";
import { toolHead } from "@/presentation/tool-display.ts";

/**
 * A file-editing tool call, shown as the change it makes: one block per file change — the call's
 * typed `diff` content where the backend reported it (a MultiEdit is several), otherwise its input,
 * which is all a transcript from before typed tool calls has.
 *
 * Each diff is a line-level diff of the two fragments: shared lines are context and each change
 * shows where it happens. The fragments carry no line numbers, so there are no `@@` headers.
 */
export function EditDiffView({ entry, query }: { entry: Extract<Entry, { kind: "tool" }>; query: string }) {
  const diffs = toolDiffs(entry);
  if (diffs.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      {diffs.map((diff, index) => <DiffBlock key={index} diff={diff} query={query} />)}
    </div>
  );
}

function DiffBlock({ diff, query }: { diff: EditDiff; query: string }) {
  return (
    <div className="overflow-hidden rounded-md border bg-muted">
      {diff.path === undefined ? null : <PathHeader path={diff.path} />}
      <div className="overflow-x-auto">
        {lineDiff(diff.removed, diff.added).map((line, index) => (
          <DiffLine key={index} line={line.text} query={query} kind={line.kind} />
        ))}
      </div>
    </div>
  );
}

/** The basename is what identifies the file; the directories are context and recede. */
function PathHeader({ path }: { path: string }) {
  const cut = path.lastIndexOf("/");
  return (
    <p className="m-0 truncate border-b px-2 py-1 font-mono text-xs">
      <span className="text-muted-foreground/70">{cut < 0 ? "" : `${path.slice(0, cut)}/`}</span>
      <span className="text-foreground">{cut < 0 ? path : path.slice(cut + 1)}</span>
    </p>
  );
}

const SIGNS: Record<DiffLineKind, string> = { removed: "-", added: "+", context: " " };

function DiffLine({
  line,
  query,
  kind,
}: {
  line: string;
  query: string;
  kind: DiffLineKind;
}) {
  // Two static class strings rather than an inline style, so Tailwind's scanner sees both and the
  // colours stay tokens. `kind` is known at render time, so nothing here is assembled dynamically.
  //
  // Added was `--chart-2` until it was looked at beside its own removed block: rhea's chart tokens
  // are five zero-chroma greys, so "added" was the same grey as the muted text around it and a diff
  // read as one red thing followed by some paragraph. Red and green are what a diff means everywhere
  // else, and this is the one screen a reader arrives at with that expectation already formed.
  return (
    <div
      className={cn(
        "grid grid-cols-[1.25rem_minmax(0,1fr)] font-mono text-xs whitespace-pre",
        diffLineClass(kind),
      )}
    >
      <span className="pl-2 select-none" aria-hidden>
        {SIGNS[kind]}
      </span>
      <span>
        <Highlighted text={line} query={query} />
      </span>
    </div>
  );
}

/**
 * What a tool was given and what it returned, in a well that recedes below the page.
 *
 * The input is skipped when the diff above already rendered it: the same payload twice is noise, and
 * the diff is the readable half. `update` is shown because a long-running tool's progress is often
 * the only thing worth watching. Typed `content` text and images — which an ACP agent may send in
 * place of a raw result — are shown as what they are; its diffs are the blocks above.
 *
 * A tool known well enough to have a head line (a shell command, a read path) shows that line, and
 * its raw input waits behind a toggle.
 */
export function ToolPayloadView({ entry, query }: { entry: Extract<Entry, { kind: "tool" }>; query: string }) {
  const hasDiff = toolDiffs(entry).length > 0;
  const blocks = (entry.content ?? []).flatMap((item) => item.type === "content" ? [item.content] : []);
  const texts = blocks.flatMap((block) => block.type === "text" ? [block.text] : []);
  const images = blocks.flatMap((block) => block.type === "image" ? [block] : []);
  const head = hasDiff ? undefined : toolHead(entry);
  return (
    <>
      {hasDiff ? null : head === undefined ? <Payload label="input" value={entry.input} query={query} /> : (
        <>
          <ClampedPre><DiffText text={head} query={query} /></ClampedPre>
          <details className="mt-1.5">
            <summary className="w-fit cursor-default text-xs text-muted-foreground select-none hover:text-foreground">Raw input</summary>
            <Payload label="input" value={entry.input} query={query} />
          </details>
        </>
      )}
      {texts.map((text, index) => <Payload key={index} label="content" value={text} query={query} />)}
      {images.length === 0 ? null : (
        <div className="mt-1.5 first:mt-0">
          <p className="m-0 mb-1 text-xs text-muted-foreground">content</p>
          <div className="flex flex-wrap gap-2">
            {images.map((image, index) => (
              <ExpandableImage
                key={index}
                src={`data:${image.mimeType};base64,${image.data}`}
                alt={`Image ${index + 1} of ${images.length}`}
                className="max-h-64 max-w-full rounded-md border border-border"
              />
            ))}
          </div>
        </div>
      )}
      <Payload label="update" value={entry.update} query={query} />
      <Payload label="result" value={entry.result} query={query} />
    </>
  );
}

/** Above this many characters the text is shown but not highlighted — see below. */
const HIGHLIGHT_LIMIT = 20_000;

function Payload({ label, value, query }: { label: string; value: unknown; query: string }) {
  if (value === undefined || value === null || value === "") return null;
  const text = typeof value === "string" ? value : safeJson(value);
  if (text === "") return null;
  const parts = label !== "input" && text.length <= HIGHLIGHT_LIMIT ? structuredDiffParts(value) : undefined;

  return (
    <div className="mt-1.5 first:mt-0">
      <p className="m-0 mb-1 text-xs text-muted-foreground">{label}</p>
      {parts ? parts.map((part) => (
        <Payload key={part.label} label={part.label} value={part.text} query={query} />
      )) : (
        <ClampedPre>
          {/*
           * A megabyte of tool output split into per-match segments is tens of thousands of DOM nodes
           * on a keystroke. Past the limit the text is still all there and find-in-page still finds it
           * — only the `<mark>` is dropped.
           */}
          {text.length > HIGHLIGHT_LIMIT ? text : <DiffText text={text} query={query} />}
        </ClampedPre>
      )}
    </div>
  );
}

/**
 * Eight lines, then a fade and "Show all". The text stays in the DOM either way, so find-in-page
 * still reaches it; only the box is shorter.
 */
function ClampedPre({ children }: { children: ReactNode }) {
  const pre = useRef<HTMLPreElement | null>(null);
  const [overflows, setOverflows] = useState(false);
  const [all, setAll] = useState(false);
  useLayoutEffect(() => {
    const element = pre.current;
    if (!element) return;
    const measure = () => setOverflows(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const clamped = overflows && !all;

  return (
    <div>
      <div className="relative">
        <pre
          ref={pre}
          className={cn(
            "m-0 rounded-md border bg-muted p-2 font-mono text-xs whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]",
            all ? "max-h-72 overflow-auto" : "max-h-[calc(8lh+1rem+2px)] overflow-hidden",
          )}
        >
          {children}
        </pre>
        {clamped ? <div aria-hidden className="pointer-events-none absolute inset-x-px bottom-px h-8 rounded-b-md bg-gradient-to-t from-muted" /> : null}
      </div>
      {overflows || all ? (
        <Button variant="ghost" size="xs" className="mt-0.5 text-muted-foreground" onClick={() => setAll(!all)}>
          {all ? "Show less" : "Show all"}
        </Button>
      ) : null}
    </div>
  );
}

/** Pi/MCP results wrap text blocks in content. Unwrap only real diffs, keeping every other field. */
function structuredDiffParts(value: unknown): { label: string; text: string }[] | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const content = record["content"];
  if (!Array.isArray(content)) return undefined;
  const diffText = (block: unknown): string | undefined => {
    if (!block || typeof block !== "object") return undefined;
    const fields = block as Record<string, unknown>;
    return fields["type"] === "text" && typeof fields["text"] === "string" && textDiff(fields["text"])
      ? fields["text"] : undefined;
  };
  if (!content.some((block) => diffText(block) !== undefined)) return undefined;

  const parts = content.flatMap((block, index) => {
    const text = diffText(block);
    const label = `content ${index + 1}`;
    if (text === undefined) return [{ label, text: safeJson(block) }];
    const { type: _type, text: _text, ...metadata } = block as Record<string, unknown>;
    const parts = [{ label: `${label} (text)`, text }];
    if (Object.keys(metadata).length > 0) parts.push({ label: `${label} metadata`, text: safeJson(metadata) });
    return parts;
  });
  const { content: _content, ...metadata } = record;
  if (Object.keys(metadata).length > 0) parts.push({ label: "metadata", text: safeJson(metadata) });
  return parts;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? "";
  } catch {
    return String(value);
  }
}
