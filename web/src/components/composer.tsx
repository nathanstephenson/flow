import { ArrowUp, Bot, Loader2, Square, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type SyntheticEvent } from "react";

import { attachPasted } from "@/attachments.ts";
import type { ComposerActions } from "@/composer-actions.ts";
import { appendDraftText, outgoing, type Draft, type PendingAttachment } from "@/presentation/drafts.ts";
import type { DraftStash } from "@/drafts.ts";
import { composerPlaceholder, sendLabel } from "@/presentation/composer-hint.ts";
import { nestedLabel, type RunningWork } from "@/presentation/running-work.ts";
import { modelLabel } from "@/presentation/subagent-list.ts";
import { ToolIcon } from "@/components/tool-icon.tsx";
import type { Chrome } from "@/store/contract.ts";
import { AttachmentTray } from "@/components/attachment-tray.tsx";
import { ComposerInput, type ComposerInputHandle } from "@/components/composer-input.tsx";
import { TextWithReferences } from "@/components/draft-reference-card.tsx";
import { DictationButton } from "@/components/dictation-button.tsx";
import { ComposerEnquiry } from "@/components/composer-enquiry.tsx";
import { ComposerPermission } from "@/components/composer-permission.tsx";
import { permissionChoices } from "@client/permission.ts";
import { occupied } from "@client/status.ts";
import { ComposerMenu } from "@/components/composer-menu.tsx";
import {
  answersOf,
  canCommit,
  cursorAfter,
  cursorAfterTyping,
  isFinished,
  progressLabel,
  rowsFor,
  startAnswering,
  toggled,
  type Answering,
} from "../../../src/client/enquiry.ts";
import { completed, matching, menuQuery, triggerables, triggeredBy } from "@/presentation/composer-menu.ts";
import { answerCurrentEnquiry } from "@/presentation/enquiry-commit.ts";
import type { ModelInfo, PermissionDecision, Skill, TodoItem } from "../../../src/protocol/events.ts";
import { TurnStrip, type TurnStripControls } from "@/components/turn-strip.tsx";
import { TurnOptionsButton, TurnSummary } from "@/components/composer-turn-options.tsx";
import { ComposerPlus } from "@/components/composer-plus.tsx";
import { useIsMobile } from "@/lib/use-mobile.ts";
import { ComposerActivity } from "@/components/status-indicator.tsx";
import { TodoListCard } from "@/components/todo-list.tsx";
import { Button } from "@/components/ui/button.tsx";
import { toast } from "@/components/ui/toaster.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/utils.ts";
import { ExpandableImage } from "@/components/expandable-image.tsx";
import { Markdown } from "@/components/markdown.tsx";
import { SessionLink } from "@/components/transcript-entry.tsx";
import { parseMarkdown } from "@client/markdown.ts";

export type AppendResult = "added" | "question" | "locked";
export type ComposerHandle = { append: (block: string) => AppendResult };

export function appendToComposer(composer: ComposerHandle | null, drafts: DraftStash, id: string, block: string): AppendResult {
  if (composer) return composer.append(block);
  const draft = drafts.read(id);
  drafts.write(id, { ...draft, text: appendDraftText(draft.text, block) });
  return "added";
}

/**
 * Where a message goes in, and what the next turn will cost to run.
 *
 * The pane's header says what this Agent Session *is*; this says what the next turn will *do*. That
 * is why the model, the Effort level, the Conversation Context meter and the branch live here and
 * not up there — every one of them is a property of the message about to be sent rather than of the
 * Agent Session.
 *
 * Two bands, and the split between them is *doing* versus *describing*. The input carries the one
 * control that acts, so the send button sits beside the text rather than below it. Everything that
 * merely describes the next turn — which model, how hard, how much room is left, which branch — is
 * one quiet row underneath (`TurnStrip`), styled as readings rather than as controls.
 *
 * The branch took the most getting to. It reads like identity and was in the header first, but what
 * the control is *for* is the edits this message will cause, which land in that Scope on that
 * branch — so it belongs with the model, not with the Project name.
 *
 * **Nothing here is optimistic.** No user Entry is added locally: it appears because the Session Host
 * appended it to the Presentation Transcript and it arrived over the stream (ADR 0001). No pending
 * list is kept either — the Steering Queue belongs to the host, and its depth comes from
 * `Chrome.queueDepth` and from nothing else (ADR 0002).
 *
 * The honest cost of that is a gap between Enter and the message appearing on a slow send, and it is
 * paid *on the composer* rather than by faking the transcript: the input clears at once, the button
 * spins, and a rejection puts the text back and says why.
 */
export function Composer({
  handle,
  id,
  chrome,
  actions,
  floating = true,
  unavailable,
  placeholder,
  drafts,
  seed: given,
  authorisingSummary,
  work = NO_WORK,
  onOpenWork,
  controls,
  inputLabel,
  attachmentsEnabled = true,
  skillsEnabled = true,
  abortDisabled = false,
  abortLabel,
  footer,
  extras,
  extrasChanged = false,
}: {
  handle?: React.RefObject<ComposerHandle | null>;
  /**
   * What this composer's Draft is filed under, and what its listbox ids are built from — an Agent
   * Session id for a session, and a reserved key for the one on the New Agent Session view.
   *
   * Not `sessionId`, because there need not be a session: the verbs arrive on `actions` instead, so
   * this is the only thing left that has to be unique per composer.
   */
  id: string;
  chrome: Chrome;
  /** What sending, choosing a model and switching branch actually do here. */
  actions: ComposerActions;
  /**
   * Whether this hangs over a scrolling transcript.
   *
   * True in a pane, where the panel is pinned to the bottom edge and a gradient fades the text
   * scrolling behind it. False on the New Agent Session view, where there is no transcript to hang
   * over: pinned to the bottom there, it would sit at the foot of whatever box contained it with a
   * dead gap above, and the gradient would fade nothing.
   */
  floating?: boolean | undefined;
  /**
   * Why nothing can be typed, where something outside this component makes that so.
   *
   * Set on the New Agent Session view until model capabilities are confirmed for the chosen
   * backend. A send before discovery finishes could create an Agent Session whose first turn is
   * refused, so leave the Draft intact until it can be sent.
   */
  unavailable?: string | undefined;
  /**
   * What the empty box says, where the derived hint would be wrong.
   *
   * `composerPlaceholder` reads the status, the queue and the model, which is the whole answer for a
   * session that exists. It has no way to say "Enter starts the Agent Session", because a Chrome
   * describing a session that does not exist yet is still an Idle one — so that copy is passed in
   * rather than inferred from a flag added to the store's contract for one view's benefit.
   */
  placeholder?: string | undefined;
  /**
   * Where this Composer's unsent message lives between mounts.
   *
   * Passed in rather than reached for, because the pane above remounts on every change of focus and
   * so this component cannot be the thing that owns a Draft (web/src/drafts.ts). The whole stash
   * rather than one Draft plus a setter: `write` is keyed, and a send that resolves after the reader
   * has moved on still has to clear the Draft it came from.
   */
  drafts: DraftStash;
  /** Starts the Composer with this instead of the stashed Draft, e.g. a rewound message. */
  seed?: Draft | undefined;
  /**
   * The précis of the call awaiting authorisation, passed in rather than looked up.
   *
   * This component is handed `chrome` and nothing else on purpose (store/contract.ts), and a
   * Permission Prompt carries only the tool's name — the arguments are in the transcript under the
   * same id, which the pane above can read and this cannot.
   */
  authorisingSummary: string | undefined;
  /** Subagents and Background Calls running beside the turn, drawn as cards behind the panel. */
  work?: readonly RunningWork[];
  /** Where a card goes. A callback rather than the Docks or the transcript, so the Composer stays
   * ignorant of both — it knows there is somewhere to go, not where. */
  onOpenWork?: (work: RunningWork) => void;
  /** Hide readings which do not describe this conversation; defaults preserve Agent Session chrome. */
  controls?: TurnStripControls;
  inputLabel?: string;
  /** Restricted authoring conversations support text only, without Skills or Commands. */
  attachmentsEnabled?: boolean;
  skillsEnabled?: boolean;
  /** Cleanup may continue after capabilities were revoked. Keep Abort visible but inert then. */
  abortDisabled?: boolean;
  abortLabel?: string;
  footer?: ReactNode;
  /** Rows beside "Attach image" behind the "+" button. Without them "+" attaches directly. */
  extras?: ReactNode;
  extrasChanged?: boolean;
}) {
  /*
   * Seeded from the stash and written back on unmount, which is what makes a Draft survive a glance
   * at another Agent Session. A read rather than a take — see web/src/drafts.ts for why StrictMode
   * requires that — and `useRef` so the seed is taken once rather than on every render.
   */
  const seed = useRef(given ?? drafts.read(id)).current;
  const [text, setText] = useState(seed.text);
  const [attachments, setAttachments] = useState<PendingAttachment[]>(seed.attachments);
  /** A Workflow relay borrows the input for free text without consuming the ordinary Draft. */
  const relayedDraft = useRef<Draft | undefined>(undefined);
  const relayedFor = useRef<string | undefined>(undefined);
  const submittedFor = useRef<string | undefined>(undefined);
  // Invalidates asynchronous attachment work whenever the relay borrows or releases the composer.
  const attachmentEpoch = useRef(0);
  const [sending, setSending] = useState(false);
  const mobile = useIsMobile();
  const input = useRef<ComposerInputHandle | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  // `undefined` until the first fetch answers, which is not the same as "none": one is a menu still
  // looking and the other is a menu with nothing to offer, and they have to read differently.
  const [skills, setSkills] = useState<Skill[] | undefined>(undefined);
  const [query, setQuery] = useState<string | undefined>(undefined);
  const [highlighted, setHighlighted] = useState(0);
  /*
   * Where the human is up to in the Enquiry on screen, and which Enquiry that is.
   *
   * Local, not on Chrome: the index moves on every commit and the cursor on every keystroke, and
   * Chrome's whole job is not changing while a turn streams. The id is held beside it so a second
   * Enquiry cannot inherit the first's cursor — `chrome.asking` changing identity is the only signal
   * that this is a different question.
   */
  const [answering, setAnswering] = useState<Answering | undefined>(undefined);
  const [answeringFor, setAnsweringFor] = useState<string | undefined>(undefined);
  const [hint, setHint] = useState<string | undefined>(undefined);
  /*
   * The cursor in the Permission Prompt panel, and which prompt it belongs to.
   *
   * Local for the reason `answering` is: it moves on every keystroke, and Chrome's whole job is not
   * changing while a turn streams. The id beside it is what stops a second prompt inheriting the
   * first's cursor — which matters more here than for an Enquiry, since a cursor left on Always
   * would put the widest decision under an unsuspecting Enter.
   */
  const [deciding, setDeciding] = useState(0);
  const [decidingFor, setDecidingFor] = useState<string | undefined>(undefined);

  const asking = chrome.asking;
  const askingRef = useRef(asking);
  askingRef.current = asking;
  const authorising = chrome.authorising;
  const answered = submittedFor.current !== undefined && submittedFor.current !== asking?.askId;
  if (answered) {
    submittedFor.current = undefined;
    setText("");
  }
  // Existing parent Enquiries keep their established behaviour. A Workflow relay is different: it
  // can wake an otherwise idle parent while the human is drafting a normal message, and that Draft
  // must come back byte-for-byte after the relayed answer is submitted or canceled.
  if (asking?.context && relayedFor.current !== asking.askId) {
    // A coalesced terminal snapshot and next request can replace one relay with another in a single
    // render. Keep the original message Draft, not the answer text from the relay that just closed.
    relayedDraft.current ??= { text: answered ? "" : text, attachments };
    relayedFor.current = asking.askId;
    attachmentEpoch.current++;
    setText("");
    setAttachments([]);
  } else if (!asking?.context && relayedFor.current !== undefined) {
    const saved = relayedDraft.current;
    relayedDraft.current = undefined;
    relayedFor.current = undefined;
    attachmentEpoch.current++;
    if (saved) {
      setText(saved.text);
      setAttachments(saved.attachments);
    }
  }
  const permissionRows = useMemo(() => permissionChoices(authorising?.allowAlways), [authorising?.allowAlways]);
  /** Either callback the CLI is blocked on. Nothing may be sent while one is open. */
  const blocked = asking !== undefined || authorising !== undefined;

  const ended = chrome.status === "ended";
  // Locked either because the Agent Session is over, or because the view above says so.
  const locked = ended || unavailable !== undefined;
  // `occupied`, not `=== "running"`: a turn blocked on a Permission Prompt is Awaiting, and the
  // button there must stay Abort rather than flipping back to Send on a turn still open.
  const running = occupied(chrome.status);
  /*
   * An unknown model counts as one that cannot, which is the safe direction: this is the *positive*
   * check the Session Host cannot make — it has no way to name the model in force when nobody
   * overrode the default — so a paste allowed here on a guess is one nothing downstream will catch.
   * The window is the moment between opening a session and its first `model_changed`, and a replayed
   * transcript closes it before anyone can paste into it.
   */
  const acceptsImages = attachmentsEnabled && chrome.model?.acceptsImages === true;

  /*
   * The panel floats over the transcript, so the transcript has to know how tall it is or the last
   * line of every message ends up behind it. Written straight onto the DOM as a custom property
   * rather than held in React state — the same `style.setProperty` idiom web/src/fonts.ts uses —
   * because the input growing by one row must not re-render the transcript to say so.
   */
  useEffect(() => {
    const element = panel.current;
    if (!element) return;
    const pane = element.closest<HTMLElement>("[data-pane]");
    if (!pane) return;

    const observer = new ResizeObserver(([entry]) => {
      if (entry) pane.style.setProperty("--composer-inset", `${entry.contentRect.height}px`);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      pane.style.removeProperty("--composer-inset");
    };
  }, []);

  /*
   * Object URLs are the only thing here React cannot clean up for us, and who owns them is stated in
   * web/src/drafts.ts. This half: what leaves the *live* list is revoked here, the moment it leaves.
   * A leaked one pins the whole image in memory for the life of the tab, which for a run of pasted
   * screenshots is not a rounding error.
   */
  const forget = useCallback((pending: PendingAttachment[]): void => {
    for (const attachment of pending) URL.revokeObjectURL(attachment.url);
  }, []);

  /*
   * Hand the unsent message to the stash on the way out — and deliberately do *not* revoke its
   * object URLs, which is what this effect used to do.
   *
   * That sweep was correct while the Composer owned the Draft and is a bug now that it does not: it
   * would revoke the very URLs the surviving Draft still points at, so coming back to an Agent
   * Session would show broken thumbnails above the text that survived. What is left behind belongs
   * to the stash, which revokes it when the Draft is replaced by one dropping it or pruned with a
   * Reaped Agent Session.
   *
   * Reads a ref rather than closing over the state, and the dependency list is empty on purpose: an
   * effect depending on `text` or `attachments` would run its *previous* cleanup on every keystroke,
   * writing a stale Draft back over a fresher one.
   */
  const latest = useRef<Draft>(seed);
  useEffect(() => {
    latest.current = relayedDraft.current ?? { text, attachments };
  }, [text, attachments]);
  useEffect(
    () => () => {
      drafts.write(id, latest.current);
    },
    [drafts, id],
  );

  const appendState = useRef({ blocked, locked });
  appendState.current = { blocked, locked };
  useEffect(() => {
    if (!handle) return;
    handle.current = {
      append: (block) => {
        const relayed = relayedDraft.current;
        if (relayed) {
          relayedDraft.current = { ...relayed, text: appendDraftText(relayed.text, block) };
          latest.current = relayedDraft.current;
          return "added";
        }
        if (appendState.current.blocked) return "question";
        if (appendState.current.locked) return "locked";
        input.current?.append(block);
        return "added";
      },
    };
    return () => { handle.current = null; };
  }, [handle]);

  /*
   * Returns synchronously whether the paste was ours, because that is what decides whether the
   * editor inserts anything — a promise resolves long after the event has been let through. The
   * files themselves are read and attached afterwards. Filtering the clipboard for files is the
   * editor's job now, so this is handed the ones it found.
   *
   * The caps, the toasts and the base64 are in web/src/attachments.ts, shared with the New Agent
   * Session view. The *policy* above stays here, because that view disagrees with it: it chooses the
   * model itself and so always knows, where this treats an unknown model as one that cannot.
   */
  const paste = useCallback(
    (files: File[]): boolean => {
      // A relayed Enquiry owns only temporary answer text. It must never acquire files that would
      // either be silently discarded or race into the ordinary Draft when the relay closes.
      if (relayedFor.current !== undefined) return true;
      if (!attachmentsEnabled) {
        toast.info("Attachments unavailable", "This conversation accepts text only");
        return true;
      }
      if (!acceptsImages) {
        toast.info("This model cannot be shown an image", chrome.model?.label ?? chrome.model?.id);
        return true;
      }
      const epoch = attachmentEpoch.current;
      void attachPasted(files, attachments.length).then((accepted) => {
        if (epoch !== attachmentEpoch.current || relayedFor.current !== undefined) {
          forget(accepted);
          return;
        }
        if (accepted.length > 0) setAttachments((current) => [...current, ...accepted]);
      });
      return true;
    },
    [acceptsImages, attachments.length, attachmentsEnabled, chrome.model, forget],
  );

  const catalogue = useMemo(
    () => skillsEnabled ? triggerables(chrome.capabilities?.compaction, skills ?? []) : [],
    [chrome.capabilities?.compaction, skills, skillsEnabled],
  );
  const items = useMemo(
    () => (query === undefined ? [] : matching(catalogue, query)),
    [catalogue, query],
  );
  /*
   * Open is the *query*, not the items.
   *
   * It used to be the items, which meant `/` did nothing at all until a round trip came back — and
   * did nothing *ever* if it came back empty. A menu that is invisible when it cannot answer is
   * indistinguishable from one that was never built, which is precisely the report this fixed.
   */
  const menuOpen = skillsEnabled && query !== undefined;

  /*
   * Fetched when the menu first opens, not on mount and not on every keystroke.
   *
   * Reading a Skill directory is a disk listing behind an HTTP round trip, and most sessions never
   * press `/` at all — so paying for it on mount would be paying for it in every pane, forever, to
   * answer a question nobody asked. Re-fetched whenever the menu opens from closed, because the
   * whole point of asking the backend rather than caching is that someone may have just written one.
   */
  useEffect(() => {
    if (query === undefined || !skillsEnabled) return;
    let live = true;
    void actions.listSkills().then((found) => {
      // An empty answer is still an answer: a host that cannot answer at all says so with an empty
      // list, and a truthiness check left the menu saying "Looking for Skills…" forever instead of
      // admitting it had none.
      if (live) setSkills(found);
    });
    return () => {
      live = false;
    };
    // Deliberately not `query`: this fires when the menu opens, not as it filters.
  }, [query === undefined, actions, skillsEnabled]);

  /*
   * Start again whenever the Enquiry changes identity, including when it goes away. Done in render
   * rather than an effect: it is a cache of `asking`, so running it twice does what running it once
   * does, and an effect would leave one frame showing the previous question's cursor.
   */
  if (answeringFor !== asking?.askId) {
    setAnsweringFor(asking?.askId);
    setAnswering(asking ? startAnswering(asking.questions) : undefined);
    setHint(undefined);
  }

  // Start again whenever the prompt changes identity, including when it goes away. In render rather
  // than an effect, for the reason the Enquiry's reset above is.
  if (decidingFor !== authorising?.callId) {
    setDecidingFor(authorising?.callId);
    setDeciding(0);
  }

  const question = asking && answering ? asking.questions[answering.index] : undefined;
  const rows = useMemo(() => (question ? rowsFor(question, text) : []), [question, text]);
  const chosen = answering?.chosen[answering.index] ?? [];

  /**
   * Record one Question's Answer and move on — sending the whole Enquiry once the last is in.
   *
   * One command at the end, because the backend holds a single promise for the whole tool call. The
   * pacing is this component's; the wire sees one answer. Nothing is optimistic here either: the
   * picker closes because the host appended an `answered` snapshot and it arrived over the stream,
   * which is the same promise the rest of this file makes.
   */
  const commit = useCallback(
    async (answer: string[]): Promise<void> => {
      if (!asking || !answering) return;
      const next: Answering = {
        index: answering.index + 1,
        cursor: 0,
        chosen: answering.chosen.map((was, index) => (index === answering.index ? answer : was)),
      };
      setHint(undefined);
      if (isFinished(next, asking.questions)) {
        const answer = actions.answerEnquiry;
        if (!answer) return;
        if (!asking.context) submittedFor.current = asking.askId;
        const accepted = await answerCurrentEnquiry(
          asking.askId,
          answersOf(next, asking.questions),
          answer,
          () => askingRef.current?.askId,
        );
        submittedFor.current = undefined;
        if (!accepted) return;
      }
      setText("");
      input.current?.replace("", 0);
      setAnswering(next);
    },
    [actions, answering, asking],
  );

  /** Choose or toggle the row at `index`, which is what both a digit and a click mean. */
  const answerRow = useCallback(
    (index: number): void => {
      const row = rows[index];
      if (!question || !answering || !row) return;
      if (question.multiSelect) {
        setHint(undefined);
        setAnswering({
          ...answering,
          cursor: index,
          chosen: answering.chosen.map((was, at) =>
            at === answering.index ? toggled(was, row.label) : was,
          ),
        });
        return;
      }
      void commit([row.label]);
    },
    [answering, commit, question, rows],
  );

  /**
   * Settle the Permission Prompt in hand.
   *
   * Nothing optimistic, as everywhere else in this file: the panel closes because the host appended a
   * `decided` snapshot and it arrived over the stream. `deciding` is not reset here either — the
   * identity check in render does it, so a decision that is refused leaves the cursor where the human
   * left it rather than jumping to Allow.
   */
  const decide = useCallback(
    (decision: PermissionDecision): void => {
      if (!authorising) return;
      actions.answerPermission?.(authorising.callId, decision);
    },
    [actions, authorising],
  );

  /** Take the choice at `index`, which is what both a digit and a click mean. */
  const decideRow = useCallback(
    (index: number): void => {
      const choice = permissionRows[index];
      if (choice) decide(choice.decision);
    },
    [decide, permissionRows],
  );

  /*
   * What the editor borrows while a Permission Prompt is open. Rebuilt per keystroke and read through
   * a ref by the extension, never captured — the arrangement `menuKeys` and `enquiryKeys` use.
   */
  const permissionKeys = useMemo(
    () => ({
      context: (composing: boolean) => ({
        open: authorising !== undefined,
        composing,
        rows: permissionRows.length,
      }),
      move: (delta: number) =>
        setDeciding((current) => cursorAfter(current, delta, permissionRows.length)),
      pick: (row: number) => decideRow(row),
      commit: () => decideRow(deciding),
      // Escape refuses, where an Enquiry's Escape goes back a Question. A denial is a real answer
      // here — see `permissionAction`.
      deny: () => decide("deny"),
    }),
    [authorising, decide, decideRow, deciding, permissionRows.length],
  );

  /*
   * What the editor borrows while an Enquiry is open. Rebuilt per keystroke and read through a ref
   * by the extension, never captured — the arrangement `menuKeys` already uses.
   */
  const enquiryKeys = useMemo(
    () => ({
      context: (composing: boolean) => ({
        open: question !== undefined,
        composing,
        multiSelect: question?.multiSelect === true,
        typing: text.trim() !== "",
        multiline: text.includes("\n"),
        hasPrevious: (answering?.index ?? 0) > 0,
        rows: rows.length,
      }),
      move: (delta: number) =>
        setAnswering((current) =>
          current === undefined ? current : { ...current, cursor: cursorAfter(current.cursor, delta, rows.length) },
        ),
      toggle: () => answerRow(answering?.cursor ?? 0),
      pick: (row: number) => answerRow(row),
      commit: () => {
        if (!question || !answering) return;
        const row = rows[answering.cursor];
        const answer = question.multiSelect ? chosen : row ? [row.label] : [];
        // Refused rather than sent as nothing — and said, rather than the box simply not responding.
        if (!canCommit(question, answer)) {
          setHint("Choose at least one, or type your own answer.");
          return;
        }
        commit(answer);
      },
      back: () =>
        setAnswering((current) =>
          current === undefined || current.index === 0
            ? current
            : { ...current, index: current.index - 1, cursor: 0 },
        ),
    }),
    [answering, answerRow, chosen, commit, question, rows, text],
  );

  const remove = useCallback(
    (key: string): void => {
      setAttachments((current) => {
        forget(current.filter((attachment) => attachment.key === key));
        return current.filter((attachment) => attachment.key !== key);
      });
    },
    [forget],
  );

  /*
   * `override` is what lets Enter complete a name and send it in one keystroke: `setText` has not
   * settled by the time this runs, so the completed message is handed in rather than read back out
   * of state that is still a render behind.
   */
  const send = useCallback(async (override?: string): Promise<void> => {
    /*
     * Above everything, including the Command branch. `/compact` typed from memory never touches the
     * menu, so the menu being shut is not what makes it unavailable — this is. An Enquiry or a
     * Permission Prompt is holding the turn, and a Command occupies the Agent Session: running one
     * against a backend that is already blocked is asking the host to hold two things at once.
     */
    if (blocked || locked) return;

    const message = (override ?? text).trim();
    // An image with no words is a message — "look at this" is what the paste already said.
    if ((message === "" && attachments.length === 0) || sending || ended) return;

    /*
     * A Command is not a message, so it does not become one.
     *
     * This is the whole of the difference the blue pill stands for: nothing is appended to the
     * Presentation Transcript, no turn is started, no model is asked anything. Whatever follows the
     * name is the instruction — `/compact keep the API decisions` — and Attachments are left where
     * they are, since a Command has nowhere to carry them and losing a screenshot to one would be
     * the same theft a refused send is careful to avoid.
     */
    const command = triggeredBy(message, catalogue);
    if (command?.kind === "command") {
      const instructions = message.slice(command.name.length + 1).trim();
      setText("");
      await actions.compact?.(instructions === "" ? undefined : instructions);
      return;
    }

    const sent = attachments;
    setText("");
    setAttachments([]);
    setSending(true);
    const result = await actions.send(message, sent.map(outgoing));
    setSending(false);

    // Put it back rather than lose it. useCommand has already said what went wrong. The attachments
    // go back too, still holding their object URLs — a refused send must not cost someone a
    // screenshot they can no longer reach, since a clipboard has already moved on.
    if (result === undefined) {
      setText(message);
      setAttachments((current) => [...sent, ...current]);
      input.current?.focus();
    } else {
      forget(sent);
    }
  }, [actions, attachments, blocked, catalogue, ended, locked, forget, sending, text]);

  /**
   * Put the highlighted name in the box.
   *
   * `andSend` is the difference between the two keys that pick from this menu, and it is the whole
   * reason there are two. Tab completes and leaves the caret after the name, which is what someone
   * reaching for `/code-review [<pr#>]` wants — its arguments are the point. Enter takes the name
   * as the whole message and goes, which is what someone reaching for `/tdd` wants, and having to
   * press Enter twice for that would be a keystroke spent on nothing.
   */
  const choose = useCallback(
    (item: (typeof catalogue)[number], andSend = false): void => {
      const filled = completed(text, item.name);
      setQuery(undefined);
      if (andSend) {
        void send(filled.text);
        return;
      }
      setText(filled.text);
      input.current?.replace(filled.text, filled.caret);
      input.current?.focus();
    },
    [send, text],
  );

  /*
   * The caret decides whether the menu is open, so it arrives with the text. Reset to the first item
   * on every change: after filtering, the third of five is a different thing than it was, and
   * keeping the index would leave the highlight on whatever happened to land there.
   */
  const onChange = useCallback(
    (next: string, caret: number): void => {
      const had = text.trim() !== "";
      setText(next);
      /*
       * Gated here rather than at `menuOpen`, because leaving `query` set would fire the
       * `list_skills` effect — and a composer locked out of sending a Skill has no business listing
       * a Skill directory over HTTP to offer one.
       */
      setQuery(blocked || !skillsEnabled ? undefined : menuQuery(next, caret));
      setHighlighted(0);
      // The cursor follows the typing onto the Other row, so an answer someone typed is not thrown
      // away by an Enter aimed at it. See `cursorAfterTyping` for the trap this closes.
      if (question) {
        const count = rowsFor(question, next).length;
        setAnswering((current) =>
          current === undefined
            ? current
            : { ...current, cursor: cursorAfterTyping(current.cursor, had, next.trim() !== "", count) },
        );
      }
    },
    [blocked, question, skillsEnabled, text],
  );

  const dictation = useRef<{ before: string; after: string } | undefined>(undefined);
  const startDictation = (): void => {
    dictation.current = undefined;
  };
  const dictate = (spoken: string): void => {
    if (spoken === "") return;
    if (!dictation.current) {
      const caret = input.current?.caret() ?? text.length;
      dictation.current = { before: text.slice(0, caret), after: text.slice(caret) };
    }
    const { before, after } = dictation.current;
    const head = `${before}${before === "" || /\s$/.test(before) ? "" : " "}${spoken}`;
    const next = `${head}${after === "" || /^\s/.test(after) ? "" : " "}${after}`;
    if (input.current) input.current.replace(next, head.length);
    else setText(next);
  };

  /*
   * `active` is the *rendered* list rather than the query, which is what makes an unrecognised name
   * fall back to being text. Type `/zzz` and nothing matches, so the menu is not open, so Enter is
   * an ordinary send — no special case for it anywhere, and none needed.
   */
  const menuKeys = useMemo(() => {
    const pick = (andSend: boolean) => (): boolean => {
      const picked = items[highlighted];
      if (!picked) return false;
      choose(picked, andSend);
      return true;
    };
    return {
      active: menuOpen,
      // Guarded, because an open menu can legitimately have nothing in it and `% 0` is NaN.
      move: (delta: number) =>
        setHighlighted((current) =>
          items.length === 0 ? 0 : (current + delta + items.length) % items.length,
        ),
      complete: pick(false),
      submit: pick(true),
      dismiss: () => setQuery(undefined),
    };
  }, [choose, highlighted, items, menuOpen]);

  const abort = useCallback((): void => {
    if (abortDisabled) return;
    const dropped = chrome.queueDepth;
    void actions.abort?.().then(() => {
      // Aborting means stop, not stop-then-continue, so the queue goes with it. Saying exactly what
      // was discarded is the difference between a stop and a surprise.
      toast.info(
        dropped > 0 ? `aborted · ${dropped} queued message${dropped === 1 ? "" : "s"} discarded` : "aborted",
      );
    }, () => toast.info("Could not abort the current turn"));
  }, [abortDisabled, actions, chrome.queueDepth]);

  return (
    /*
     * The gradient is what makes floating legible: transcript text scrolling up fades into the
     * background instead of colliding with the panel's edge. `pointer-events-none` on the wrapper so
     * the faded strip is not a dead zone over a scrollable document — the panel turns them back on.
     *
     * The wrapper stops at the measured scrollbar, so the panel lines up with the transcript column.
     * The fade stops further in: overlay scrollbars measure 0px, so it keeps at least the
     * transcript's own 0.75rem side padding clear.
     *
     * Both are dropped where this is not floating: there is nothing behind it to fade, and a wrapper
     * that swallowed pointer events would need the panel to hand them back for no reason.
     */
    <div
      className={cn(
        floating
          ? [
              "safe-composer-bottom pointer-events-none absolute right-[var(--scrollbar-width,0px)] bottom-0 left-0 isolate px-3 pt-8 pb-3",
            ]
          : "relative",
      )}
    >
      {floating ? (
        <div
          aria-hidden
          className="absolute inset-y-0 left-0 right-[max(0px,calc(0.75rem-var(--scrollbar-width,0px)))] -z-10 bg-gradient-to-t from-background via-background to-transparent"
        />
      ) : null}
      {/* Measured as one: the cards stand above the panel, and the transcript has to clear both. */}
      <div ref={panel} className="pane-measure">
      <WorkStack running={work} todoList={chrome.todoList} models={chrome.capabilities?.models ?? []} onOpen={onOpenWork} />
      <div
        className={cn(
          "relative z-10 rounded-xl border shadow-lg",
          floating ? "pointer-events-auto bg-card/85 backdrop-blur-sm" : "bg-card",
        )}
      >
        <ComposerActivity status={chrome.status} />
        {/*
          * The input and its one action, side by side.
          *
          * The button gets its own box centred against the input rather than sitting in the row of
          * settings below, because it is the only thing here that *does* something — everything in
          * the strip underneath describes what it will do when pressed. Centred rather than pinned
          * to a corner, so it stays beside the text as the box grows.
          */}
        {/*
          * Above the Attachments, so it owns the panel's top edge — the panel has no
          * `overflow-hidden`, so a child has to round its own corners to sit in them.
          *
          * Inside the measured element, not the gradient wrapper around it: the ResizeObserver
          * reports this div's height as `--composer-inset`, so a strip in here pads the transcript
          * clear of itself as it appears and goes away. Outside it, the last line of the transcript
          * would sit behind it.
          */}
        {chrome.queuedMessages?.length ? (
          <div aria-label="Queued messages" className="max-h-48 space-y-2 overflow-y-auto border-b p-3">
            {chrome.queuedMessages.map((message, index) => (
              <div key={message.id ?? index} className="group/queued flex items-center justify-end gap-2">
                <div className="flex shrink-0 gap-1 transition-opacity [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:opacity-0 group-hover/queued:pointer-events-auto group-hover/queued:opacity-100 group-focus-within/queued:pointer-events-auto group-focus-within/queued:opacity-100">
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label="Steer now"
                          disabled={!message.id || !actions.steerQueued}
                          onClick={() => void actions.steerQueued?.(message.id!)}
                        />
                      }
                    >
                      <ArrowUp aria-hidden />
                    </TooltipTrigger>
                    <TooltipContent>
                      {message.id ? "Steer now" : "Restart the Session Host to enable queue controls"}
                    </TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label="Cancel queued message"
                          disabled={!message.id || !actions.cancelQueued}
                          onClick={() => void actions.cancelQueued?.(message.id!)}
                        />
                      }
                    >
                      <X aria-hidden />
                    </TooltipTrigger>
                    <TooltipContent>
                      {message.id ? "Cancel queued message" : "Restart the Session Host to enable queue controls"}
                    </TooltipContent>
                  </Tooltip>
                </div>
                <div
                  className={cn(
                    "min-w-0 max-w-[80%] space-y-2 rounded-2xl rounded-br-sm px-3 py-2",
                    message.fromSessionId === undefined ? "bg-muted" : "border border-border bg-muted/40 text-muted-foreground",
                  )}
                >
                  {message.fromSessionId === undefined ? null : (
                    <p className="m-0 text-xs text-muted-foreground">
                      From <SessionLink sessionId={message.fromSessionId} query="" />
                    </p>
                  )}
                  {message.attachments?.length ? (
                    <div className="flex flex-wrap gap-2">
                      {message.attachments.map((attachmentId) => (
                        <ExpandableImage
                          key={attachmentId}
                          src={`/api/sessions/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}`}
                          alt="Queued attachment"
                          className="size-14 rounded-md border border-border object-cover"
                        />
                      ))}
                    </div>
                  ) : null}
                  {!message.text ? null : message.fromSessionId === undefined ? (
                    <div className="space-y-2 text-sm [overflow-wrap:anywhere]"><TextWithReferences text={message.text} /></div>
                  ) : (
                    <Markdown blocks={parseMarkdown(message.text)} query="" />
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : null}

        {/*
          * Above the Attachments and the input both, so the panel grows upward into the transcript
          * rather than pushing the box someone is typing in down the screen. It is inside the
          * measured element, so `--composer-inset` accounts for it as it opens and closes.
          */}
        {/*
          * Above the menu and inside the measured element, so `--composer-inset` follows it open and
          * closed. Above rather than below because the two can never be open at once — the lockout
          * sees to that — so the order is argued from meaning: an Enquiry is a fact about the turn
          * already running, which is what everything above the box has in common.
          */}
        {/*
          * Above the Enquiry panel, and the two can never both be open — the CLI is blocked on one
          * callback at a time and the lockout sees to the rest. Ordered by meaning rather than by
          * chance: both are facts about the turn already running, which is what everything above the
          * box has in common.
          */}
        <ComposerPermission
          authorising={authorising}
          summary={authorisingSummary}
          choices={permissionRows}
          cursor={deciding}
          listboxId={`permission-${id}`}
          rowId={(index) => `permission-${id}-${index}`}
          onChoose={decideRow}
          onHighlight={setDeciding}
        />

        {asking?.context ? (
          <div className="border-b border-border/40 px-3 py-1.5 text-xs text-muted-foreground">
            {asking.context}
          </div>
        ) : null}

        <ComposerEnquiry
          question={question}
          rows={rows}
          cursor={answering?.cursor ?? 0}
          chosen={chosen}
          progress={asking && answering ? progressLabel(answering, asking.questions) : undefined}
          hint={hint}
          listboxId={`enquiry-${id}`}
          rowId={(index) => `enquiry-${id}-${index}`}
          onChoose={answerRow}
          onHighlight={(index) =>
            setAnswering((current) => (current === undefined ? current : { ...current, cursor: index }))
          }
        />

        <ComposerMenu
          open={menuOpen}
          items={items}
          loading={skills === undefined}
          highlighted={highlighted}
          onChoose={choose}
          onHighlight={setHighlighted}
        />

        {attachments.length === 0 ? null : (
          <AttachmentTray attachments={attachments} onRemove={remove} />
        )}

        <div className="flex items-center gap-1">
          {ended ? null : (
            <ComposerPlus attachments={attachmentsEnabled} extras={extras} changed={extrasChanged} onFiles={(files) => void paste(files)} />
          )}
          {/*
            * Enter sends and Shift+Enter is a newline, which is the editor's business now rather
            * than this component's. While a turn runs Enter is the *only* way to reach the Steering
            * Queue, because the button beside it is Abort.
            */}
          <ComposerInput
            value={text}
            ariaLabel={inputLabel}
            placeholder={
              unavailable ??
              placeholder ??
              composerPlaceholder(
                chrome,
                asking && answering
                  ? {
                      index: answering.index,
                      count: asking.questions.length,
                      multiSelect: question?.multiSelect === true,
                    }
                  : undefined,
              )
            }
            disabled={locked}
            catalogue={catalogue}
            menu={menuKeys}
            enquiry={enquiryKeys}
            permission={permissionKeys}
            handle={input}
            onChange={onChange}
            onSubmit={() => void send()}
            onPasteFiles={paste}
          />

          <div className="flex shrink-0 items-center pr-2">
            {ended ? null : <DictationButton disabled={locked} onStart={startDictation} onText={dictate} />}
            {ended ? null : running ? (
              <AbortButton onAbort={abort} disabled={abortDisabled} label={abortLabel} />
            ) : (
              <SendButton
                chrome={chrome}
                sending={sending}
                disabled={locked || blocked || (text.trim() === "" && attachments.length === 0)}
                onSend={send}
              />
            )}
          </div>
        </div>

        {mobile ? (
          <TurnSummary chrome={chrome}>
            <TurnOptionsButton chrome={chrome} actions={actions} controls={controls} onReturnFocus={() => input.current?.focus()} />
          </TurnSummary>
        ) : <TurnStrip chrome={chrome} actions={actions} {...controls} />}
        {footer ? (
          <div className="flex flex-wrap items-center gap-1 rounded-b-xl border-t border-border/40 bg-muted/40 px-2 py-1">{footer}</div>
        ) : null}
      </div>
      </div>
    </div>
  );
}

/** Cards beyond this collapse into one "+N more" card at the back, so the stack stays short. */
const MAX_CARDS = 4;
/** How long a card takes to slide in or out. Matches `duration-200` below, plus a frame to spare. */
const CARD_EXIT_MS = 220;
const NO_WORK: readonly RunningWork[] = [];

type Card = RunningWork | { kind: "more"; key: "more"; count: number };

function cardsFor(running: readonly RunningWork[]): Card[] {
  if (running.length <= MAX_CARDS) return [...running];
  const more = running.length - (MAX_CARDS - 1);
  return [{ kind: "more", key: "more", count: more }, ...running.slice(-(MAX_CARDS - 1))];
}

/**
 * The cards on screen: the current ones, plus any that just finished, kept for long enough to slide
 * back out. A finished card keeps its place, so the others do not jump while it leaves.
 */
function useCardTransitions(running: readonly RunningWork[]): { card: Card; leaving: boolean }[] {
  const [shown, setShown] = useState(() => cardsFor(running).map((card) => ({ card, leaving: false })));

  useEffect(() => {
    const next = cardsFor(running);
    const byKey = new Map(next.map((card) => [card.key, card]));
    setShown((current) => {
      const merged = current.map(({ card }) => {
        const kept = byKey.get(card.key);
        if (kept) return { card: kept, leaving: false };
        return { card, leaving: true };
      });
      const known = new Set(current.map(({ card }) => card.key));
      for (const card of next) if (!known.has(card.key)) merged.push({ card, leaving: false });
      return merged;
    });
    const timer = setTimeout(() => setShown((current) => current.filter(({ leaving }) => !leaving)), CARD_EXIT_MS);
    return () => clearTimeout(timer);
  }, [running]);

  return shown;
}

/**
 * The Subagents and Background Calls running beside the turn, as cards stacked behind the panel's
 * top edge: each one shows a single line, and each further back is a little narrower, so the stack
 * reads as depth rather than as a list. The newest is nearest the panel. Hovered or focused, a card
 * grows upwards to show all of its detail, and the cards behind it move up by the same amount so
 * they stay on its top edge. They move by `translate`, not by layout, so the panel keeps its height
 * and the transcript does not move.
 *
 * A card slides up from behind the one in front as it appears, and back behind it as it finishes:
 * its height grows from the part that is always tucked away, so everything above it moves with it
 * rather than jumping.
 *
 * The Todo List is the card at the back, so it moves and narrows with the rest of the stack.
 */
function WorkStack({ running, todoList, models, onOpen }: {
  running: readonly RunningWork[];
  todoList: readonly TodoItem[] | undefined;
  models: readonly ModelInfo[];
  onOpen: ((work: RunningWork) => void) | undefined;
}) {
  const cards = useCardTransitions(running);
  const [open, setOpen] = useState<{ key: string; extra: number }>();
  if (cards.length === 0 && !todoList) return null;
  const depthOf = (index: number) => cards.slice(index).filter(({ leaving }) => !leaving).length;
  const openIndex = cards.findIndex(({ card, leaving }) => !leaving && card.key === open?.key);
  const track = (key: string) => (event: SyntheticEvent<HTMLElement>) => {
    const button = event.currentTarget;
    const extra = button.scrollHeight + button.offsetHeight - button.clientHeight - (button.parentElement?.offsetHeight ?? 0);
    setOpen((current) => button.matches(":hover, :focus-visible") ? { key, extra } : current?.key === key ? undefined : current);
  };

  return (
    <ul aria-label="Running beside this turn" className="flex flex-col">
      {todoList ? (
        <li
          className="pointer-events-auto relative -mb-3 transition-[margin,translate] duration-200 ease-out motion-reduce:transition-none"
          style={{
            marginInline: `${(depthOf(0) + 1) * 0.5}rem`,
            ...(openIndex >= 0 && open ? { translate: `0 -${open.extra}px` } : {}),
          }}
        >
          <TodoListCard items={todoList} />
        </li>
      ) : null}
      {cards.map(({ card, leaving }, index) => (
        <li
          key={card.key}
          aria-hidden={leaving || undefined}
          // Tucked 0.75rem behind the card in front, with 1.75rem showing; narrower with depth.
          className={cn(
            "relative -mb-3 transition-[height,opacity,margin,translate] duration-200 ease-out motion-reduce:transition-none",
            leaving ? "pointer-events-none h-3 opacity-0" : "pointer-events-auto h-10 opacity-100 starting:h-3 starting:opacity-0",
          )}
          style={{
            marginInline: `${Math.max(1, depthOf(index)) * 0.5}rem`,
            zIndex: index,
            ...(index < openIndex && open ? { translate: `0 -${open.extra}px` } : {}),
          }}
        >
          {card.kind === "more" ? (
            <p className="h-full overflow-hidden rounded-t-xl border border-b-0 bg-card px-3 py-1.5 text-xs leading-4 text-muted-foreground shadow-sm">
              +{card.count} more running
            </p>
          ) : (
            <button
              type="button"
              tabIndex={leaving ? -1 : undefined}
              onClick={() => onOpen?.(card)}
              onPointerEnter={track(card.key)}
              onPointerLeave={track(card.key)}
              onFocus={track(card.key)}
              onBlur={track(card.key)}
              aria-label={card.kind === "agent" ? `Open agent ${card.name}` : `Show ${card.tool} in the transcript`}
              style={open?.key === card.key ? { height: `calc(100% + ${open.extra}px)` } : undefined}
              className={cn(
                "group/card absolute inset-x-0 bottom-0 h-full overflow-hidden rounded-t-xl border border-b-0 bg-card px-3 pt-1.5 pb-3",
                "text-left text-xs leading-4 text-muted-foreground shadow-sm outline-none hover:pb-4.5 hover:text-foreground",
                "transition-[height,scale,box-shadow,color] duration-200 ease-out motion-reduce:transition-none",
                "hover:scale-[1.005] hover:shadow-[0_6px_16px_-6px_rgb(0_0_0/0.35)]",
                "focus-visible:pb-4.5 focus-visible:border-ring focus-visible:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30",
              )}
            >
              <span className="flex items-start gap-2">
                {card.kind === "agent" ? <Bot aria-hidden className="my-px size-3.5 shrink-0" /> : <ToolIcon name={card.tool} className="my-px" />}
                <span className="shrink-0 text-foreground/80">{card.kind === "agent" ? card.name : card.tool}</span>
                {card.detail ? (
                  <span className="min-w-0 truncate [overflow-wrap:anywhere] group-hover/card:line-clamp-8 group-hover/card:whitespace-normal group-focus-visible/card:line-clamp-8 group-focus-visible/card:whitespace-normal">
                    {card.detail}
                  </span>
                ) : null}
                <span className="ml-auto flex h-4 shrink-0 items-center gap-2">
                  {card.kind === "agent" ? nestedLabel(card.nested) : null}
                  <Loader2 aria-hidden className="size-3 shrink-0 animate-spin motion-reduce:animate-none" />
                </span>
              </span>
              {card.full ? (
                <span
                  className={cn(
                    "mt-1.5 ml-5.5 hidden rounded-md bg-muted px-2 py-1 whitespace-normal [overflow-wrap:anywhere]",
                    "group-hover/card:line-clamp-6 group-focus-visible/card:line-clamp-6",
                    card.kind === "call" && "font-mono",
                  )}
                >
                  {card.full}
                </span>
              ) : null}
              {card.kind === "agent" && (card.model || card.effort) ? (
                <span className="mt-1 hidden pl-5.5 font-mono group-hover/card:block group-focus-visible/card:block">
                  {[card.model && modelLabel(card.model, models), card.effort].filter(Boolean).join(" · ")}
                </span>
              ) : null}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * Abort takes the send button's place while a turn runs rather than sitting beside it, so there is
 * one control in one position and no guessing which of two adjacent buttons is about to fire.
 *
 * Steering is not lost with it: `send` is still bound to Enter. `--destructive` is one of the three things this palette spends colour on,
 * and discarding a queue someone typed is worth it.
 */
function AbortButton({ onAbort, disabled = false, label }: { onAbort: () => void; disabled?: boolean; label?: string | undefined }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={label ?? "Abort the current turn"}
            disabled={disabled}
            className="corner-round rounded-full text-destructive hover:text-destructive"
            onClick={onAbort}
          />
        }
      >
        <Square aria-hidden />
      </TooltipTrigger>
      <TooltipContent>{label ?? "Abort the current turn — this also discards the Steering Queue"}</TooltipContent>
    </Tooltip>
  );
}

/**
 * An arrow, not a word — but the word it replaced carried state ("Send" against "Queue"), so that
 * meaning moves into the accessible name and the tooltip, where it survives the placeholder being
 * typed over. The spinner is the promise in this file's header kept: the gap before a message appears
 * is shown here rather than papered over in the transcript.
 */
function SendButton({
  chrome,
  sending,
  disabled,
  onSend,
}: {
  chrome: Chrome;
  sending: boolean;
  disabled: boolean;
  onSend: () => Promise<void>;
}) {
  const label = sendLabel(chrome);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon"
            className="corner-round rounded-full"
            aria-label={label}
            disabled={sending || disabled}
            onClick={() => void onSend()}
          />
        }
      >
        {sending ? <Loader2 className="animate-spin" aria-hidden /> : <ArrowUp aria-hidden />}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
