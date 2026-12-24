import { Bot, Check, ChevronRight, Copy, Expand, FileText, LoaderCircle, MessageCircleQuestionMark } from "lucide-react";
import { memo, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { parseMarkdown } from "@client/markdown.ts";
import type { Entry } from "@client/reduce.ts";
import type { TodoItem } from "../../../src/protocol/events.ts";
import { authorisationLabel } from "@client/permission.ts";
import { toolPrecis } from "@client/tool-summary.ts";
import { sessionLabel } from "@client/session-label.ts";
import { useAgentSessions } from "@/agent-sessions.tsx";
import { formatRoute } from "@/presentation/route.ts";
import { Highlighted } from "@/components/highlighted.tsx";
import { useOpenSubagent } from "@/components/subagent-open.tsx";
import { useOpenArtifact } from "@/components/artifact-open.tsx";
import { useArtifactList } from "@/artifacts.ts";
import { entryKey } from "@/presentation/entry-key.ts";
import { backgroundTiming } from "@/presentation/activity.ts";
import { useMountOnOpen } from "@/lib/use-mount-on-open.ts";
import { useNow } from "@/lib/use-now.ts";
import { useToolCall } from "@/tool-call.ts";
import { EditDiffView, ToolPayloadView } from "@/components/edit-diff-view.tsx";
import { Markdown } from "@/components/markdown.tsx";
import { TextWithReferences } from "@/components/draft-reference-card.tsx";
import { cn } from "@/lib/utils.ts";
import { Button } from "@/components/ui/button.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import { Clamp } from "@/components/clamp.tsx";
import { ToolName } from "@/components/tool-name.tsx";
import { ExpandableImage } from "@/components/expandable-image.tsx";
import { ToolIcon } from "@/components/tool-icon.tsx";
import { InToolChain } from "@/components/tool-chain.tsx";
import { toolOutcome } from "@client/tool-display.ts";
import { sentMessage, type SentMessage } from "@client/sent-message.ts";
import { todoChanges, todoPrecis } from "@/presentation/todo-list.ts";
import { TodoChecklist } from "@/components/todo-list.tsx";
import { messageTime } from "@/presentation/message-time.ts";
import { MessageActionButtons, useOpenDiff, useOpenSession } from "@/components/message-actions.tsx";
import { TourExcerptsProvider } from "@/components/tour-excerpts.tsx";

/**
 * One Entry of the Presentation Transcript.
 *
 * **The props are `{ entry, query }` and nothing else, by contract.** Both are a primitive or a
 * stable object, so `memo` actually holds and a streamed snapshot re-renders exactly one row. Every
 * callback, inline object, inline style or `className` added to this signature breaks that silently,
 * with no failing test to catch it — it is the single largest maintenance risk in this front end. If
 * a row needs to *do* something, it dispatches to context; it does not take a handler.
 *
 * What a model writes is markdown, so it is lexed (`src/client/markdown.ts`) and rendered as a
 * document rather than shown as its own source. Prose is therefore the chrome font, and monospace is
 * spent only where alignment is the point: a code span, a fenced block, and the tool payloads and
 * diffs below, which are not prose and never pass through the markdown renderer.
 */
export type TranscriptEntryProps = {
  entry: Entry;
  query: string;
  sessionId: string;
  /** The Background Call a tool call launched, drawn on the tool row. A store Entry, so `memo` holds. */
  background?: Of<"background_call"> | undefined;
  /** The Todo List the report before this one left, for a todo row. A store array, so `memo` holds. */
  previousTodos?: readonly TodoItem[] | undefined;
};

export const TranscriptEntry = memo(function TranscriptEntry(props: TranscriptEntryProps) {
  // Still the human's record, but no longer what the model sees.
  return props.entry.rewound ? <div className="opacity-50">{entryView(props)}</div> : entryView(props);
});

function entryView({ entry, query, sessionId, background, previousTodos }: TranscriptEntryProps) {
  switch (entry.kind) {
    case "user":
      return <UserEntryView entry={entry} query={query} sessionId={sessionId} />;
    case "assistant":
      return <AssistantEntryView entry={entry} query={query} />;
    case "thinking":
      return <ThinkingEntryView entry={entry} query={query} />;
    case "tool": {
      const message = sentMessage(entry);
      return entry.artifact
        ? <ArtifactEntryView entry={entry} artifact={entry.artifact} query={query} sessionId={sessionId} />
        : entry.shown
        ? <ShownImageEntryView entry={entry} shown={entry.shown} query={query} sessionId={sessionId} />
        : message
        ? <SentMessageEntryView message={message} query={query} />
        : <ToolCallEntryView entry={entry} query={query} sessionId={sessionId} background={background} previousTodos={previousTodos} />;
    }
    case "subagent":
      return <SubagentEntryView entry={entry} query={query} />;
    case "background_call":
      return <BackgroundCallEntryView entry={entry} />;
    case "enquiry":
      return <EnquiryEntryView entry={entry} query={query} />;
    case "notice":
      return <NoticeEntryView entry={entry} query={query} />;
    case "marker":
      return <TranscriptMarker entry={entry} />;
    default: {
      // An Entry kind this file has not thought about is a compile error here, not a row that
      // renders nothing. `reduce.ts` and the CLI already fail this way; this file did not,
      // which made a missing case invisible in the one front-end that shows it.
      //
      // Unreachable at runtime, and returning null rather than throwing for that reason. `Entry` is
      // built in memory by the reducer this bundle ships with, so unlike a durable `AgentEvent`
      // there is no older-client-newer-daemon skew for it to survive.
      const unhandled: never = entry;
      void unhandled;
      return null;
    }
  }
}

type Of<K extends Entry["kind"]> = Extract<Entry, { kind: K }>;

function UserEntryView({ entry, query, sessionId }: { entry: Of<"user">; query: string; sessionId: string }) {
  const human = entry.fromSessionId === undefined && entry.producer === undefined;
  return (
    // The `before` band spans the transcript's width, so hovering anywhere at this message's height
    // shows its actions. The scroll container clips it.
    <div className="group/message relative flex flex-col items-end py-3 before:absolute before:inset-y-0 before:-right-[100vw] before:-left-[100vw] before:content-['']">
      {human ? null : (
        <p className="m-0 mb-1 flex items-center gap-1 text-xs text-muted-foreground">
          <Bot aria-hidden className="size-3.5 shrink-0" />
          {entry.fromSessionId === undefined ? "From the parent agent" : <>From <SessionLink sessionId={entry.fromSessionId} query={query} /></>}
        </p>
      )}
      <div
        className={cn(
          "relative min-w-0 max-w-[90%] rounded-2xl rounded-br-sm px-4 py-3 sm:max-w-[80%]",
          human ? "bg-muted" : "border border-border bg-muted/40 text-muted-foreground",
        )}
      >
        {entry.attachments?.length ? <Attachments ids={entry.attachments} sessionId={sessionId} /> : null}
        <Clamp collapsed="max-h-[10lh]" more="Show more">
          {human ? (
            <div className="space-y-3">
              <TextWithReferences text={entry.text} query={query} compact={false} />
            </div>
          ) : <Markdown blocks={parseMarkdown(entry.text)} query={query} />}
        </Clamp>
        {entry.note === undefined ? null : (
          <p className="-mx-4 -mb-3 mt-3 rounded-b-2xl rounded-br-sm border-t border-border bg-background/60 px-4 py-2 text-xs text-muted-foreground">
            {entry.note.replace(/^\[Flow\] /, "")}
          </p>
        )}
      </div>
      {entry.at ? (
        <MessageTime at={entry.at} side="right">
          {entry.rewound || entry.producer ? null : (
            <span className="inline-flex [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/message:opacity-100 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100">
              <MessageActionButtons userMessageId={entry.id} />
            </span>
          )}
        </MessageTime>
      ) : null}
    </div>
  );
}

/**
 * The Attachments a message carried, above its words — the order the model received them in, and the
 * order they were composed in.
 *
 * **This is not the thing ADR 0012 refuses.** That decision will not fetch an image a *model* named
 * in its markdown, because a remote image in a transcript is a tracking pixel with extra steps.
 * These are bytes the Session Host holds, put there by the person reading this, served from its own
 * origin under the same bearer check as everything else — so a plain `src` works without the page
 * handling the token, and no third party learns that the transcript was opened.
 *
 * Capped in height rather than shown full size: a pasted screenshot is often taller than the pane,
 * and a transcript where one Entry pushes the rest off the screen has stopped being a document.
 * Clicking one opens it at full size.
 */
function Attachments({ ids, sessionId }: { ids: string[]; sessionId: string }) {
  return (
    <div className="mb-2 flex flex-wrap gap-2">
      {ids.map((id) => (
        <ExpandableImage
          key={id}
          src={`/api/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(id)}`}
          alt=""
          className="max-h-64 max-w-full rounded-md border border-border"
        />
      ))}
    </div>
  );
}

/**
 * Images the agent showed the reader with `show_image` (a Shown Image), drawn as the images rather
 * than as a tool row: showing them is the whole of what the call was for. The bytes are the Session
 * Host's copy, served by the Attachments route for the reasons `Attachments` gives — the model never
 * named a URL here, so ADR 0012 has nothing to refuse.
 */
function ShownImageEntryView({ entry, shown, query, sessionId }: {
  entry: Of<"tool">;
  shown: NonNullable<Of<"tool">["shown"]>;
  query: string;
  sessionId: string;
}) {
  return (
    <figure className="m-0 flex flex-col gap-2 py-2">
      <div className="flex flex-wrap gap-2">
        {shown.images.map((id, index) => (
          <ExpandableImage
            key={id}
            src={`/api/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(id)}`}
            alt={shown.caption ? `${shown.caption} (${index + 1} of ${shown.images.length})` : `Image ${index + 1} of ${shown.images.length}`}
            className="max-h-80 max-w-full rounded-md border border-border"
          />
        ))}
      </div>
      {shown.caption ? (
        <figcaption className="text-sm text-muted-foreground">
          <Highlighted text={shown.caption} query={query} />
        </figcaption>
      ) : null}
      {entry.status === "error" ? <p className="m-0 text-xs text-destructive">The call that showed these failed.</p> : null}
    </figure>
  );
}

function SentMessageEntryView({ message, query }: { message: SentMessage; query: string }) {
  return (
    <div className="flex flex-col items-start py-3">
      <div className="relative min-w-0 max-w-[90%] rounded-2xl rounded-bl-sm border border-border bg-muted/40 px-4 py-3 text-muted-foreground sm:max-w-[80%]">
        <p className="m-0 mb-2 text-xs text-muted-foreground">
          To {message.sessionId === undefined ? "a new Agent Session" : <SessionLink sessionId={message.sessionId} query={query} />}
        </p>
        <Markdown blocks={parseMarkdown(message.text)} query={query} />
        {message.failed ? <p className="m-0 mt-2 text-xs text-destructive">Not sent.</p> : null}
      </div>
    </div>
  );
}

/**
 * An Artifact Revision the agent showed the reader with `show_artifact`, drawn as a card rather than a
 * tool row. The document is not drawn here — it can be large and runs scripts — so the card names it
 * and opens it in the Artifacts Dock pane or full screen. The open-comment count is the Artifact's,
 * across revisions, because comments belong to the Artifact.
 */
function ArtifactEntryView({ entry, artifact, query, sessionId }: {
  entry: Of<"tool">;
  artifact: NonNullable<Of<"tool">["artifact"]>;
  query: string;
  sessionId: string;
}) {
  const open = useOpenArtifact();
  const { artifacts, refresh } = useArtifactList(sessionId);
  const summary = artifacts?.find((item) => item.artifactId === artifact.artifactId);
  const known = summary?.revisions.includes(artifact.revision) ?? false;
  // The transcript can be ahead of the list: ask once for the revision this card names.
  const asked = useRef(false);
  useLayoutEffect(() => {
    if (artifacts === undefined || known || asked.current) return;
    asked.current = true;
    refresh();
  }, [artifacts, known, refresh]);
  const latest = summary?.revisions.at(-1);
  return (
    <div className="my-1 flex items-center gap-3 rounded-lg border border-border bg-card px-3 py-2 text-card-foreground">
      <FileText aria-hidden className={cn("size-5 shrink-0", entry.status === "error" ? "text-destructive" : "text-muted-foreground")} />
      <div className="min-w-0 flex-1">
        <p className="m-0 truncate text-sm font-medium"><Highlighted text={artifact.title} query={query} /></p>
        <p className="m-0 text-xs text-muted-foreground">
          Artifact · revision {artifact.revision}
          {latest !== undefined && latest > artifact.revision ? ` (latest is ${latest})` : ""}
          {summary && summary.openThreads > 0 ? ` · ${summary.openThreads} open ${summary.openThreads === 1 ? "comment" : "comments"}` : ""}
        </p>
      </div>
      {open ? (
        <>
          <Button variant="outline" size="sm" onClick={() => open.inDock(artifact.artifactId, artifact.revision)}>Open</Button>
          <Button variant="ghost" size="icon-sm" onClick={() => open.full(artifact.artifactId, artifact.revision)} aria-label="Full view" title="Full view">
            <Expand aria-hidden />
          </Button>
        </>
      ) : null}
    </div>
  );
}

/**
 * The one place a caret earns its keep: while `final` is false the model is still writing, and a
 * blinking block after the last character says so better than any spinner in the chrome could. The
 * UI this replaces had no streaming signal at all.
 */
function AssistantEntryView({ entry, query }: { entry: Of<"assistant">; query: string }) {
  const blocks = useMemo(() => parseMarkdown(entry.text), [entry.text]);
  const { openDiff, branch } = useOpenDiff();
  const markdown = <Markdown blocks={blocks} query={query} trailing={entry.final ? undefined : <StreamingCaret />} />;
  return (
    <div className="group/message relative">
      <Row>
        {entry.excerpts ? <TourExcerptsProvider value={{ excerpts: entry.excerpts, openDiff, branch }}>{markdown}</TourExcerptsProvider> : markdown}
      </Row>
      {entry.endedAt ? (
        <MessageTime at={entry.endedAt} side="left">
          <span className="inline-flex [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/message:opacity-100 focus-within:opacity-100">
            <CopyButton text={entry.text} />
          </span>
        </MessageTime>
      ) : null}
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const label = copied ? "Copied" : "Copy message";
  const copy = () => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <Tooltip>
      <TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label={label} onClick={copy}>{copied ? <Check aria-hidden /> : <Copy aria-hidden />}</Button>} />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * When a message was sent, or when the agent's turn ended. In the transcript's margin beside the
 * message's last line when the margin has room — the user's on the right, the agent's on the left —
 * and under the message, on its own side, when it does not.
 */
function MessageTime({ at, side, children }: { at: string; side: "left" | "right"; children?: ReactNode }) {
  return (
    <div
      className={cn(
        "relative mt-1 flex items-center gap-1 text-xs whitespace-nowrap text-muted-foreground/70",
        side === "right" && "flex-row-reverse @min-[68rem]/transcript:flex-row",
        // The message's own line height in the margin, so the time's baseline meets the text's.
        "@min-[68rem]/transcript:absolute @min-[68rem]/transcript:mt-0 @min-[68rem]/transcript:leading-[1.375rem]",
        side === "right"
          ? "text-right @min-[68rem]/transcript:bottom-6 @min-[68rem]/transcript:left-full @min-[68rem]/transcript:ml-4"
          : "@min-[68rem]/transcript:right-full @min-[68rem]/transcript:bottom-1 @min-[68rem]/transcript:mr-4",
      )}
    >
      <time dateTime={at} title={new Date(at).toLocaleString()}>{messageTime(at, new Date())}</time>
      {children}
    </div>
  );
}

/**
 * Threaded into the last block of a tree rather than placed after it, so it follows the final
 * character the model has sent instead of sitting on a line of its own below the text.
 */
function StreamingCaret() {
  return (
    <span className="animate-caret-blink ml-px inline-block w-[1ch] text-primary" aria-hidden>
      ▍
    </span>
  );
}

/**
 * Reasoning is the model talking to itself, so it is set apart by italics and clamped once it is done
 * — but expanded while it streams, because watching it arrive is the only time anyone wants all of
 * it. The full text stays in the DOM either way: a clamp is a CSS decision, and ADR 0001's record of
 * what a human saw is not something to trim.
 */
function ThinkingEntryView({ entry, query }: { entry: Of<"thinking">; query: string }) {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const blocks = useMemo(() => parseMarkdown(entry.text), [entry.text]);
  const clamped = entry.final && !expanded;
  const empty = entry.text.trim() === "";

  // Observed rather than measured once: a row inside a closed Tool Chain has no size until it opens.
  useLayoutEffect(() => {
    const element = body.current;
    if (!element || !clamped) return;
    const observer = new ResizeObserver(() => setOverflows(element.scrollHeight > element.clientHeight + 1));
    observer.observe(element);
    return () => observer.disconnect();
  }, [clamped, empty]);

  // Redacted or empty reasoning has nothing to show.
  if (empty) return null;

  return (
    <Row>
      {/* A height clamp, not `line-clamp`: that needs `display: -webkit-box`, which holds one block. */}
      <div ref={body} className={cn("text-muted-foreground italic", clamped && "max-h-[4.5rem] overflow-hidden")}>
        <Markdown blocks={blocks} query={query} trailing={entry.final ? undefined : <StreamingCaret />} />
      </div>
      {entry.final && (expanded || overflows) ? (
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="mt-0.5 text-xs text-muted-foreground hover:text-foreground"
        >
          {expanded ? "less" : "more"}
        </button>
      ) : null}
    </Row>
  );
}

/**
 * Native `<details>` rather than a component: the disclosure state survives in
 * the DOM (which an append-only transcript never unmounts), and it is keyboard-accessible without a
 * line of code. The body mounts when it first opens.
 *
 * An error opens itself outside a Tool Chain. A failure the reader has to click to see is a failure
 * they will not see.
 */
function ToolCallEntryView({
  entry,
  query,
  sessionId,
  background,
  previousTodos,
}: {
  entry: Of<"tool">;
  query: string;
  sessionId: string;
  background: Of<"background_call"> | undefined;
  previousTodos: readonly TodoItem[] | undefined;
}) {
  const [toggled, setToggled] = useState<boolean | undefined>(undefined);
  const inChain = useContext(InToolChain);
  // Explicit intent wins; otherwise the status decides, and it decides again if the call fails
  // *after* it was rendered — which is the usual order of events. Inside a Tool Chain the header
  // names the failure instead.
  const open = toggled ?? (!inChain && entry.status === "error");
  const [mounted, mount] = useMountOnOpen(open);
  // A todo call that produced a Todo List snapshot says what it left rather than its raw input.
  const precis = entry.todos ? todoPrecis(entry.todos) : toolPrecis(entry);
  // Only where somebody was asked. Absent is the common case — pre-approved, or already carrying a
  // Standing Authorisation — and a badge on every row would imply a judgement nobody made.
  const authorised = authorisationLabel(entry.authorisation);

  const outcome = toolOutcome(entry);

  return (
    <details
      open={open}
      onClick={mount}
      onToggle={(event) => {
        mount();
        setToggled((event.currentTarget as HTMLDetailsElement).open);
      }}
      className="group/tool text-foreground"
    >
      {/*
        * One quiet line rather than a card: an icon for the kind of tool, its name and précis, and
        * at the far end whatever is worth knowing without opening it. Only the details get a box.
        */}
      <summary className="flex cursor-default items-center gap-2 rounded-md px-1.5 py-1 select-none hover:bg-muted/50 cursor-tilt relative [--tilt-angle-x:10deg] [--tilt-angle-y:1.5deg] [--tilt-lift:1.005]">
        <ToolIcon
          name={entry.name}
          call={entry}
          className={entry.status === "error" || background?.status === "error" ? "text-destructive" : "text-muted-foreground"}
        />
        <span className="min-w-0 shrink-0 text-sm text-muted-foreground [overflow-wrap:anywhere]"><ToolName name={entry.name} /></span>
        {precis === undefined ? null : (
          <span className="min-w-0 truncate font-mono text-xs text-muted-foreground/80">{precis}</span>
        )}
          {/*
            * `ml-auto` here rather than on the running label, so the two cannot both claim the right
            * edge — a call awaiting authorisation is running, and would otherwise print both.
            *
            * `denied` and `asked` are the two worth colouring, and they take different hues because
            * they are different things. `denied` is a refusal, which is what `--destructive` is for.
            * `asked` is the reader's turn — the state that sits there until they come back — so it
            * wears `--status-awaiting`, the same purple the rail's Awaiting dot spends for exactly
            * that meaning (web/src/components/status-indicator.tsx). Colouring it as a refusal read
            * as though something had gone wrong, when nothing has: the turn is simply waiting.
            *
            * An ordinary authorised call is a footnote and is styled as one.
            */}
        {authorised ? (
          <span
            className={cn(
              "ml-auto shrink-0 text-xs",
              entry.authorisation === "denied"
                ? "text-destructive"
                : entry.authorisation === "asked"
                  ? "text-status-awaiting"
                  : "text-muted-foreground",
            )}
          >
            {authorised}
          </span>
        ) : entry.status === "running" ? (
          <LoaderCircle aria-label="running" className="ml-auto size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />
        ) : background ? (
          <BackgroundStatus entry={background} />
        ) : outcome ? (
          <span className={cn("ml-auto shrink-0 font-mono text-xs", entry.status === "error" ? "text-destructive" : "text-muted-foreground")}>
            {outcome}
          </span>
        ) : null}
      </summary>

      {mounted ? (
        <div className="my-1 ml-6 rounded-lg border p-3">
          {entry.todos ? (
            entry.todos.length === 0
              ? <p className="text-xs text-muted-foreground">The Todo List was cleared.</p>
              : <TodoChecklist items={todoChanges(previousTodos, entry.todos)} query={query} />
          ) : <ToolBody entry={entry} query={query} sessionId={sessionId} open={open} />}
        </div>
      ) : null}
    </details>
  );
}

/** A call's diff and payload, read from the Session Host first where the transcript left them out (ADR 0029). */
function ToolBody({ entry, query, sessionId, open }: { entry: Of<"tool">; query: string; sessionId: string; open: boolean }) {
  const body = useRef<HTMLDivElement>(null);
  const { call, error, retry } = useToolCall(sessionId, entry, open, body);
  return (
    <div ref={body}>
      {call ? (
        <>
          <EditDiffView entry={call} query={query} />
          <ToolPayloadView entry={call} query={query} />
        </>
      ) : error === undefined ? (
        <p role="status" className="m-0 flex items-center gap-1.5 text-xs text-muted-foreground">
          <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
          Loading…
        </p>
      ) : null}
      {error === undefined ? null : (
        <p role="alert" className="m-0 text-xs text-destructive">
          Could not load this call: {error}{" "}
          <Button variant="ghost" size="xs" className="text-foreground" onClick={retry}>Retry</Button>
        </p>
      )}
    </div>
  );
}

/**
 * That a Subagent was started, and how far it has got (ADR 0015).
 *
 * Deliberately not expandable, and deliberately not the work itself. What a Subagent did lives in
 * the Agents tab: interleaved here it read as the session's own work, and with two running at once
 * it read as nobody's in particular — a flat list ordered by `seq` has one axis and parallel work
 * needs two. So this row is the notice, and the tab is the record.
 *
 * Waiting states name what is being waited on. "Waiting" alone is a spinner with extra steps.
 */
/**
 * What the model asked, and what it was told.
 *
 * **No controls.** A live Enquiry renders here as a row and nothing more; the answering surface is
 * the composer and only the composer. Two answering surfaces for one Enquiry is two cursors, two
 * selections and one blocked turn — and the duplication with the open picker is the same duplication
 * `SubagentStrip` has with the Subagent rows, which reads the same way.
 *
 * The chosen labels come off the Entry rather than the tool result beside it, because the SDK writes
 * that result as prose: reading it back would be parsing an English sentence to recover what this
 * client's own user clicked.
 */
function EnquiryEntryView({ entry, query }: { entry: Of<"enquiry">; query: string }) {
  return (
    <div className="text-foreground">
      {entry.questions.map((question, index) => (
        <EnquiryQuestionView key={question.question} entry={entry} index={index} query={query} />
      ))}
    </div>
  );
}

function EnquiryQuestionView({ entry, index, query }: { entry: Of<"enquiry">; index: number; query: string }) {
  const question = entry.questions[index]!;
  const chosen = entry.answers?.[index] ?? [];
  const others = question.options.filter((option) => !chosen.includes(option.label)).map((option) => option.label);
  const [mounted, mount] = useMountOnOpen();
  return (
    <details onClick={mount} onToggle={mount} className="group/question">
      <summary className="flex cursor-default items-center gap-2 rounded-md px-1.5 py-1 text-sm select-none hover:bg-muted/50 cursor-tilt relative [--tilt-angle-x:10deg] [--tilt-angle-y:1.5deg] [--tilt-lift:1.005]">
        <MessageCircleQuestionMark aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground", index > 0 && "invisible")} />
        <span className="min-w-0 truncate">
          <span className="text-muted-foreground">{question.header} </span>
          {chosen.length === 0 ? (
            <span className="text-muted-foreground italic">{entry.status === "asked" ? "waiting…" : "no answer"}</span>
          ) : (
            <Highlighted text={chosen.join(", ")} query={query} />
          )}
        </span>
        <ChevronRight aria-hidden className="ml-auto size-3.5 shrink-0 text-muted-foreground transition-transform group-open/question:rotate-90" />
      </summary>
      {mounted ? (
        <div className="mt-0.5 mb-1.5 ml-7 space-y-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          <p>
            <Highlighted text={question.question} query={query} />
          </p>
          {others.length === 0 ? null : (
            <p className="text-muted-foreground/70">
              {chosen.length === 0 ? "Options: " : "Other options: "}
              <Highlighted text={others.join(" · ")} query={query} />
            </p>
          )}
        </div>
      ) : null}
    </details>
  );
}

function SubagentEntryView({ entry, query }: { entry: Of<"subagent">; query: string }) {
  const status = entry.waitingOn ? `waiting on ${entry.waitingOn}` : entry.status;
  const live = entry.status === "running" || entry.status === "waiting";
  const open = useOpenSubagent();

  const body = (
    <>
      <Bot aria-hidden className={cn("size-3.5 shrink-0", subagentDot(entry.status) === "error" ? "text-destructive" : "text-muted-foreground")} />
      <span className="min-w-0 text-sm text-muted-foreground [overflow-wrap:anywhere] max-sm:col-start-2 max-sm:row-start-1 max-sm:truncate">{entry.name}</span>
      {entry.description === undefined ? null : (
        <span className="min-w-0 truncate font-mono text-xs text-muted-foreground/80 max-sm:col-start-2 max-sm:col-end-4 max-sm:row-start-2">
          <Highlighted text={entry.description} query={query} />
        </span>
      )}
      <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground max-sm:col-start-3 max-sm:row-start-1">
        {live ? <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" /> : null}
        {status}
      </span>
    </>
  );

  const shell = "flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-foreground max-sm:grid max-sm:grid-cols-[14px_minmax(0,1fr)_auto] max-sm:gap-y-1";

  return open === undefined ? (
    // Inert where there is nowhere to send a reader, rather than a click that goes nowhere.
    <div className={shell}>{body}</div>
  ) : (
    <button type="button" onClick={() => open(entryKey(entry))} className={cn(shell, "text-left hover:bg-muted/50 cursor-tilt relative [--tilt-angle-x:10deg] [--tilt-angle-y:1.5deg] [--tilt-lift:1.005]")}>
      {body}
    </button>
  );
}

/** Aborted is a stop, not a failure: only an error earns the one coloured token. */
function subagentDot(status: Of<"subagent">["status"]): "running" | "complete" | "error" {
  if (status === "error") return "error";
  return status === "running" ? "running" : "complete";
}

/**
 * One Background Call: the work the tool row above it is still doing (ADR 0021).
 *
 * **It reads as a continuation of that row, not as a free-standing notice**, and it has to. The row
 * above ends `complete` the moment the call is backgrounded — which is true of the launch, and the
 * only signal a launch *failed* — so this card is what corrects the impression that the work
 * finished.
 *
 * Never a button. A Subagent's card opens its own nested transcript; a Background Call has none, and
 * what a reader wants next — the command, the shell id the launch handed back — is on the tool row
 * they can already see.
 *
 * **Elapsed time, which a Subagent's card leaves to the Subagents Pane.** There is no second surface
 * here, and the gap ADR 0016 recorded is precisely a call running for minutes while the Agent
 * Session reads Idle: "running" without "for how long" is the still dot that gap was about.
 *
 * `now` comes from `useNow()` inside rather than a prop, because `TranscriptEntryProps` is
 * `{ entry, query, sessionId }` by contract — a fourth prop would silently break `memo` for every
 * row in the transcript.
 */
function BackgroundCallEntryView({ entry }: { entry: Of<"background_call"> }) {
  const now = useNow();
  const when = backgroundTiming(entry, now);

  return (
    <div className="flex items-center gap-2 rounded-md px-1.5 py-1 text-foreground">
      <ToolIcon name={entry.tool} className={backgroundDot(entry.status) === "error" ? "text-destructive" : "text-muted-foreground"} />
      <span className="min-w-0 text-sm text-muted-foreground [overflow-wrap:anywhere]">{entry.tool}</span>
      <span className="shrink-0 text-xs text-muted-foreground/70">in background</span>
      <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
        {entry.status === "running" ? <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" /> : null}
        {when.label} {when.at}
      </span>
    </div>
  );
}

/**
 * A Background Call's status at the end of the tool row that launched it: a spinner and its age
 * while it runs, then how long ago it finished. Its own component, because `useNow` re-renders
 * every second and only this needs to.
 */
function BackgroundStatus({ entry }: { entry: Of<"background_call"> }) {
  const now = useNow();
  const when = backgroundTiming(entry, now);
  return (
    <span
      className={cn(
        "ml-auto flex shrink-0 items-center gap-1.5 text-xs",
        entry.status === "error" ? "text-destructive" : "text-muted-foreground",
      )}
    >
      {entry.status === "running" ? (
        <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
      ) : null}
      <span className="sr-only">in background,</span>
      {when.label} {when.at}
    </span>
  );
}

/** The same reading `subagentDot` makes, for the same three outcomes. */
function backgroundDot(status: Of<"background_call">["status"]): "running" | "complete" | "error" {
  if (status === "error") return "error";
  return status === "running" ? "running" : "complete";
}

/**
 * Distinguished by its own level, still. The UI this replaces painted every notice as a warning,
 * throwing away the `info`/`warn`/`error` the reducer records faithfully — so an informational
 * notice shouted and a real error did not stand out.
 *
 * `warn` used to be `--chart-4`, which rhea renders as a grey a shade off the muted text `info`
 * uses. The three levels are a contrast ladder now — receded, full, destructive — which is the one
 * axis a monochrome palette has three legible steps on. `error` keeps `--destructive`: a notice at
 * error level is one of the three genuine failures this app spends it on.
 */
const NOTICE_TONE: Record<Of<"notice">["level"], string> = {
  info: "text-muted-foreground",
  warn: "text-foreground",
  error: "text-destructive",
};

export function SessionLink({ sessionId, query }: { sessionId: string; query: string }) {
  const { sessions } = useAgentSessions();
  const named = sessions.find((session) => session.id === sessionId);
  return named ? (
    <a
      href={formatRoute({ sessionId: named.id })}
      className="rounded-sm font-sans font-medium text-foreground outline-none transition-[text-shadow] duration-150 hover:[text-shadow:0_0_8px_color-mix(in_srgb,currentColor_60%,transparent)] focus-visible:ring-3 focus-visible:ring-ring/30"
    >
      <Highlighted text={sessionLabel(named)} query={query} />
    </a>
  ) : (
    <span className="text-foreground">
      <Highlighted text={sessionId} query={query} />
    </span>
  );
}

function NoticeEntryView({ entry, query }: { entry: Of<"notice">; query: string }) {
  const tone = NOTICE_TONE[entry.level];
  const at = entry.sessionId === undefined ? -1 : entry.text.indexOf(entry.sessionId);
  return (
    <Row gutter="!" gutterClassName={tone}>
      <p className={cn("m-0 font-mono text-sm whitespace-pre-wrap [overflow-wrap:anywhere]", tone)}>
        {at === -1 || entry.sessionId === undefined ? (
          <Highlighted text={entry.text} query={query} />
        ) : (
          <>
            <Highlighted text={entry.text.slice(0, at)} query={query} />
            <SessionLink sessionId={entry.sessionId} query={query} />
            <Highlighted text={entry.text.slice(at + entry.sessionId.length)} query={query} />
          </>
        )}
      </p>
    </Row>
  );
}

/**
 * ADR 0003 asks a Revive to continue the same Presentation Transcript "behind a visible marker", and
 * this is that marker made visible: a rule with a centred label.
 *
 * It switches on `entry.marker`, never on the text. The reducer grew a distinct `marker` kind
 * precisely so no front-end has to sniff a string prefix to find out what happened.
 */
const MARKER_TONE: Record<Of<"marker">["marker"], string> = {
  // A Revive is the one that *started* something, so it is the one at full contrast.
  revived: "text-primary",
  settled: "text-muted-foreground",
  dormant: "text-muted-foreground",
  // Receded with the other two: compaction is something a reader wants to be able to find later,
  // not something to interrupt them with. It is also the only marker that can appear mid-turn.
  compacted: "text-muted-foreground",
  rewound: "text-muted-foreground",
  forked: "text-muted-foreground",
};

function TranscriptMarker({ entry }: { entry: Of<"marker"> }) {
  // These two read `--color-status-settled` and `--color-status-dormant` until the mapping that
  // defined them was deleted; the label already says which of the two this is.
  const tone = MARKER_TONE[entry.marker];
  const openSession = useOpenSession();
  return (
    <div
      className={cn("flex items-center gap-2 py-2", tone)}
      role="separator"
      aria-label={entry.text}
    >
      <span className="h-px flex-1 bg-current opacity-50" aria-hidden />
      {entry.fromSessionId && openSession ? (
        <Button variant="link" size="xs" className="h-auto p-0 text-xs text-current" onClick={() => openSession(entry.fromSessionId!)}>
          Forked from another Agent Session
        </Button>
      ) : (
        <span className="text-xs">{entry.text}</span>
      )}
      <span className="h-px flex-1 bg-current opacity-50" aria-hidden />
    </div>
  );
}

function Row({
  gutter,
  gutterClassName,
  children,
}: {
  gutter?: string | undefined;
  gutterClassName?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className={cn("py-1", gutter && "grid grid-cols-[2ch_minmax(0,1fr)] gap-0")}>
      {gutter ? (
        <span aria-hidden className={cn("font-mono text-sm select-none", gutterClassName)}>
          {gutter}
        </span>
      ) : null}
      {children}
    </div>
  );
}
