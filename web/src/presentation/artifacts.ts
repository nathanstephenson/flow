import type { ArtifactAnchor, ArtifactThread } from "../../../src/protocol/artifacts.ts";
import { parseArtifactAnchor } from "../../../src/protocol/artifacts.ts";

/**
 * The Artifact viewer's decisions, DOM-free (ADR 0051): which messages from the sandboxed frame are
 * believed, how an anchor is named in the viewer and the printed appendix, and which threads show
 * where.
 */

/** Where an anchor is in the frame's viewport. The id `""` is the target picked last. */
export type AnchorRect = { id: string; top: number; left: number; width: number; height: number };

/** What the bridge in the frame may say. Anything else is dropped. */
export type BridgeMessage =
  | { type: "ready" }
  | { type: "press" }
  | { type: "select"; anchor: ArtifactAnchor }
  | { type: "element"; anchor: ArtifactAnchor }
  | { type: "located"; missing: string[]; changed: string[] }
  | { type: "rects"; rects: AnchorRect[] };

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
    case "press":
      return { type: "press" };
    case "select":
    case "element": {
      const anchor = parseArtifactAnchor(message.anchor);
      if (!anchor || (message.type === "select") !== (anchor.kind === "text")) return undefined;
      return { type: message.type, anchor };
    }
    case "located": {
      const ids = (value: unknown) => Array.isArray(value) && value.every((id) => typeof id === "string") ? (value as string[]).slice(0, 1000) : undefined;
      const missing = ids(message.missing);
      const changed = ids(message.changed);
      return missing && changed ? { type: "located", missing, changed } : undefined;
    }
    case "rects": {
      if (!Array.isArray(message.rects) || message.rects.length > 1001) return undefined;
      const rects = message.rects.map(anchorRect);
      return rects.every((rect) => rect !== undefined) ? { type: "rects", rects: rects as AnchorRect[] } : undefined;
    }
    default:
      return undefined;
  }
}

function anchorRect(data: unknown): AnchorRect | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { id, top, left, width, height } = data as Record<string, unknown>;
  if (typeof id !== "string" || id.length > 100) return undefined;
  const numbers = [top, left, width, height];
  if (!numbers.every((value) => typeof value === "number" && Number.isFinite(value))) return undefined;
  return { id, top: top as number, left: left as number, width: width as number, height: height as number };
}

/** How the viewer and the appendix name what a thread is about. */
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

/** Threads whose anchor the frame could not find, and those found only by the id they fell back on. */
export type Located = { missing: ReadonlySet<string>; changed: ReadonlySet<string> };

export type AppendixEntry = { label: string; comments: { author: "human" | "agent"; body: string }[] };

/** The comments appendix a printed Artifact carries, or none. */
export function printAppendix(threads: readonly ArtifactThread[], which: PrintComments, located: Located): AppendixEntry[] {
  if (which === "none") return [];
  return visibleThreads(threads, which === "open" ? "open" : "all").map((thread, index) => ({
    label: `${index + 1}. ${anchorLabel(thread.anchor, 200)}${located.missing.has(thread.id) ? " (outdated)" : ""}${located.changed.has(thread.id) ? ` (changed since revision ${thread.revision})` : ""}${thread.resolved ? " — resolved" : ""}`,
    comments: thread.comments.map((comment) => ({ author: comment.author, body: comment.body })),
  }));
}

/** The anchors the frame should highlight: every visible thread that has one. */
export function anchorsToShow(threads: readonly ArtifactThread[]): { id: string; anchor: ArtifactAnchor }[] {
  return threads.flatMap((thread) => (thread.anchor ? [{ id: thread.id, anchor: thread.anchor }] : []));
}

export type PinGroup = { key: string; rect: AnchorRect; threads: ArtifactThread[] };

/** One pin for each place in the frame that visible threads are anchored to. */
export function pinGroups(threads: readonly ArtifactThread[], rects: readonly AnchorRect[], filter: ThreadFilter): PinGroup[] {
  const where = new Map(rects.filter((rect) => rect.id !== "").map((rect) => [rect.id, rect]));
  const groups = new Map<string, PinGroup>();
  for (const thread of visibleThreads(threads, filter)) {
    const rect = where.get(thread.id);
    if (!thread.anchor || !rect) continue;
    const place = [rect.top, rect.left, rect.width, rect.height].map(Math.round).join(",");
    const group = groups.get(place);
    if (group) group.threads.push(thread);
    else groups.set(place, { key: thread.id, rect, threads: [thread] });
  }
  return [...groups.values()];
}
