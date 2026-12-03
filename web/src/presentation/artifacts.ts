import type { ArtifactAnchor, ArtifactThread } from "../../../src/protocol/artifacts.ts";
import { parseArtifactAnchor } from "../../../src/protocol/artifacts.ts";

/**
 * The Artifact viewer's decisions, DOM-free (ADR 0051): which messages from the sandboxed frame are
 * believed, how an anchor is named in the sidebar and the printed appendix, and which threads show.
 */

/** What the bridge in the frame may say. Anything else is dropped. */
export type BridgeMessage =
  | { type: "ready" }
  | { type: "select"; anchor: ArtifactAnchor }
  | { type: "element"; anchor: ArtifactAnchor }
  | { type: "located"; missing: string[] }
  | { type: "activate"; id: string };

/**
 * A message from the frame, if it is one. The caller has already checked that it came from the
 * frame's own window; this checks the render's nonce and the shape, since the Artifact's own scripts
 * share that window and can post anything.
 */
export function bridgeMessage(data: unknown, nonce: string): BridgeMessage | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const message = data as Record<string, unknown>;
  if (message.flow !== "artifact" || message.nonce !== nonce || nonce === "") return undefined;
  switch (message.type) {
    case "ready":
      return { type: "ready" };
    case "select":
    case "element": {
      const anchor = parseArtifactAnchor(message.anchor);
      if (!anchor || (message.type === "select") !== (anchor.kind === "text")) return undefined;
      return { type: message.type, anchor };
    }
    case "located":
      return Array.isArray(message.missing) && message.missing.every((id) => typeof id === "string")
        ? { type: "located", missing: (message.missing as string[]).slice(0, 1000) }
        : undefined;
    case "activate":
      return typeof message.id === "string" && message.id.length <= 100 ? { type: "activate", id: message.id } : undefined;
    default:
      return undefined;
  }
}

/** How the sidebar and the appendix name what a thread is about. */
export function anchorLabel(anchor: ArtifactAnchor | undefined, max = 80): string {
  if (anchor === undefined) return "General comment";
  const clip = (text: string) => {
    const collapsed = text.replace(/\s+/g, " ").trim();
    return collapsed.length > max ? `${collapsed.slice(0, max - 1)}…` : collapsed;
  };
  if (anchor.kind === "text") return `“${clip(anchor.quote)}”`;
  return anchor.text ? `Element: ${clip(anchor.text)}` : `Element ${clip(anchor.selector)}`;
}

export type ThreadFilter = "open" | "all";

/** Open threads first, then resolved ones, each in the order they were started. */
export function visibleThreads(threads: readonly ArtifactThread[], filter: ThreadFilter): ArtifactThread[] {
  const shown = filter === "open" ? threads.filter((thread) => !thread.resolved) : [...threads];
  return shown.sort((a, b) => Number(a.resolved) - Number(b.resolved));
}

export type PrintComments = "none" | "open" | "all";

export type AppendixEntry = { label: string; comments: { author: "human" | "agent"; body: string }[] };

/** The comments appendix a printed Artifact carries, or none. */
export function printAppendix(threads: readonly ArtifactThread[], which: PrintComments, outdated: ReadonlySet<string>): AppendixEntry[] {
  if (which === "none") return [];
  return visibleThreads(threads, which === "open" ? "open" : "all").map((thread, index) => ({
    label: `${index + 1}. ${anchorLabel(thread.anchor, 200)}${outdated.has(thread.id) ? " (outdated)" : ""}${thread.resolved ? " — resolved" : ""}`,
    comments: thread.comments.map((comment) => ({ author: comment.author, body: comment.body })),
  }));
}

/** The anchors the frame should highlight: every visible thread that has one. */
export function anchorsToShow(threads: readonly ArtifactThread[]): { id: string; anchor: ArtifactAnchor }[] {
  return threads.flatMap((thread) => (thread.anchor ? [{ id: thread.id, anchor: thread.anchor }] : []));
}
