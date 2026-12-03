/**
 * Artifacts (CONTEXT.md): interactive HTML documents an agent shows the human, and the comments on
 * them. The revisions are `shown_artifact` transcript events; the comments are mutable and live in a
 * file beside the Artifact (ADR 0051), so they have their own types here.
 */

/**
 * Where an Artifact Comment points.
 *
 * `text` is a text selection, found again by its quote and the text either side of it, with the id of
 * the nearest element that has one to fall back on when the quote is gone. `element` is a clicked
 * element: a CSS path from the nearest id or the document's root, with a snippet of its text to fall
 * back on when the path no longer matches.
 */
export type ArtifactAnchor =
  | { kind: "text"; quote: string; prefix: string; suffix: string; within?: string }
  | { kind: "element"; selector: string; text?: string };

export type ArtifactCommentAuthor = "human" | "agent";

export type ArtifactComment = {
  id: string;
  author: ArtifactCommentAuthor;
  body: string;
  createdAt: string;
  /** The Artifact Revision the comment was written against. */
  revision: number;
};

export type ArtifactThread = {
  id: string;
  /** Absent for a general comment. */
  anchor?: ArtifactAnchor;
  /** The revision the thread was started on, which is the one its anchor was taken from. */
  revision: number;
  resolved: boolean;
  comments: ArtifactComment[];
};

/** One Artifact of an Agent Session, as listed by the host. */
export type ArtifactSummary = {
  artifactId: string;
  /** The latest revision's title. */
  title: string;
  /** Revision numbers, ascending. The last is the latest. */
  revisions: number[];
  openThreads: number;
  threads: number;
};

/** Pushed on the Artifact event stream whenever an Artifact's comments change. Never transcript. */
export type ArtifactCommentsChanged = {
  type: "artifact_comments_changed";
  artifactId: string;
  threads: ArtifactThread[];
};

export const MAX_ARTIFACT_TITLE = 200;
export const MAX_ARTIFACT_THREADS = 500;
export const MAX_ARTIFACT_COMMENTS_PER_THREAD = 200;
export const MAX_ARTIFACT_COMMENT_BODY = 10_000;
/** Bounds on an anchor's parts, so a selection of a whole page cannot become a huge record. */
export const MAX_ARTIFACT_QUOTE = 2_000;
export const MAX_ARTIFACT_CONTEXT = 200;
export const MAX_ARTIFACT_SELECTOR = 1_000;

export const MAX_ARTIFACT_HTML_BYTES = 5 * 1024 * 1024;
export const MAX_ARTIFACT_ASSETS = 100;
export const MAX_ARTIFACT_BUNDLE_BYTES = 25 * 1024 * 1024;

export const ARTIFACT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const ARTIFACT_THREAD_ID = ARTIFACT_ID;

/** Validate an anchor that arrived from a client. Returns undefined for anything malformed. */
export function parseArtifactAnchor(value: unknown): ArtifactAnchor | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const text = (key: string, max: number, required = true): string | undefined => {
    const part = record[key];
    if (part === undefined && !required) return undefined;
    return typeof part === "string" && part.length <= max ? part : undefined;
  };
  if (record.kind === "text") {
    const quote = text("quote", MAX_ARTIFACT_QUOTE);
    const prefix = text("prefix", MAX_ARTIFACT_CONTEXT);
    const suffix = text("suffix", MAX_ARTIFACT_CONTEXT);
    if (!quote || quote.trim() === "" || prefix === undefined || suffix === undefined) return undefined;
    if (record.within === undefined) return { kind: "text", quote, prefix, suffix };
    const within = text("within", MAX_ARTIFACT_SELECTOR);
    return within !== undefined && /^[A-Za-z][\w-]*$/.test(within) ? { kind: "text", quote, prefix, suffix, within } : undefined;
  }
  if (record.kind === "element") {
    const selector = text("selector", MAX_ARTIFACT_SELECTOR);
    if (!selector) return undefined;
    if (record.text === undefined) return { kind: "element", selector };
    const snippet = text("text", MAX_ARTIFACT_QUOTE);
    return snippet === undefined ? undefined : { kind: "element", selector, text: snippet };
  }
  return undefined;
}
