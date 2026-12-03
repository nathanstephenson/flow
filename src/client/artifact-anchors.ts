/**
 * Finding an Artifact Comment's anchor again (CONTEXT.md: Artifact Comment), DOM-free.
 *
 * These run in two places: under `node --test`, and inside the sandboxed Artifact frame, where the
 * bridge script carries their source text (`artifact-bridge.ts`). That second home is why each one is
 * **self-contained** — no imports, no calls to another function in this module, no closure over
 * module state — so its `toString()` is a complete function wherever it is pasted.
 */

export type TextQuote = { quote: string; prefix: string; suffix: string };

/** How much text either side of a selection is kept to tell repeated quotes apart. */
export const ANCHOR_CONTEXT = 32;

/** A text anchor for `text.slice(start, end)`, with up to `context` characters either side. */
export function textAnchorAt(text: string, start: number, end: number, context = 32): TextQuote {
  const from = Math.max(0, Math.min(start, end));
  const to = Math.min(text.length, Math.max(start, end));
  return {
    quote: text.slice(from, to),
    prefix: text.slice(Math.max(0, from - context), from),
    suffix: text.slice(to, to + context),
  };
}

/**
 * Where a text anchor is in `text`, or undefined when its quote is not there at all.
 *
 * Every occurrence of the quote is scored by how much of the stored prefix ends right before it and
 * how much of the stored suffix starts right after it, and the best one wins. A tie goes to the
 * first. An anchor whose quote is gone is not moved somewhere near — it is reported as missing.
 */
export function locateTextAnchor(text: string, anchor: TextQuote): { start: number; end: number } | undefined {
  const quote = anchor.quote;
  if (quote === "") return undefined;
  let best: { start: number; score: number } | undefined;
  for (let at = text.indexOf(quote); at !== -1; at = text.indexOf(quote, at + 1)) {
    let before = 0;
    while (before < anchor.prefix.length && at - before - 1 >= 0
      && text[at - before - 1] === anchor.prefix[anchor.prefix.length - before - 1]) before++;
    let after = 0;
    const end = at + quote.length;
    while (after < anchor.suffix.length && end + after < text.length
      && text[end + after] === anchor.suffix[after]) after++;
    const score = before + after;
    if (best === undefined || score > best.score) best = { start: at, score };
    if (score === anchor.prefix.length + anchor.suffix.length) break;
  }
  return best === undefined ? undefined : { start: best.start, end: best.start + quote.length };
}

/** The parts of an element `cssPath` reads, so it can be tested without a DOM. */
export type PathElement = {
  tagName: string;
  id?: string;
  parentElement: PathElement | null;
  children?: ArrayLike<PathElement>;
};

/**
 * A CSS selector for `element` from the nearest ancestor with a usable id, or from `html`.
 *
 * Each step is `tag:nth-of-type(n)`, which survives text edits and changes to the element's
 * siblings of other kinds. An id is used only when it is a plain identifier, so the selector never
 * needs escaping; uniqueness is the caller's check, because only it has the document.
 */
export function cssPath(element: PathElement): string {
  const steps: string[] = [];
  let current: PathElement | null = element;
  while (current) {
    const tag = current.tagName.toLowerCase();
    if (current.id && /^[A-Za-z][\w-]*$/.test(current.id)) {
      steps.unshift(`#${current.id}`);
      break;
    }
    if (tag === "html" || !current.parentElement) {
      steps.unshift(tag);
      break;
    }
    const siblings: ArrayLike<PathElement> | undefined = current.parentElement.children;
    let index = 0;
    let count = 0;
    if (siblings) {
      for (let i = 0; i < siblings.length; i++) {
        const sibling: PathElement = siblings[i]!;
        if (sibling.tagName.toLowerCase() !== tag) continue;
        count++;
        if (sibling === current) index = count;
      }
    }
    steps.unshift(count > 1 ? `${tag}:nth-of-type(${index})` : tag);
    current = current.parentElement;
  }
  return steps.join(" > ");
}

/**
 * The id of `element` or its nearest ancestor that has a plain-identifier id. An agent that keeps its
 * ids across revisions lets an anchor whose text changed still find the place it was about.
 */
export function nearestId(element: PathElement): string | undefined {
  for (let current: PathElement | null = element; current; current = current.parentElement) {
    if (current.id && /^[A-Za-z][\w-]*$/.test(current.id)) return current.id;
  }
  return undefined;
}

/** A short, whitespace-collapsed snippet of an element's text, kept beside an element anchor. */
export function textSnippet(text: string, max = 120): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > max ? collapsed.slice(0, max) : collapsed;
}
