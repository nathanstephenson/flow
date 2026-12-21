/**
 * A one-line précis of a tool call's arguments.
 *
 * A collapsed tool call that says only `[complete] Edit` withholds the one thing a reader wants —
 * which file, which command, which pattern. This lives beside the reducer and stays DOM-free: it
 * returns a string, and any front-end can print a string.
 */

/**
 * About a line in a narrow terminal, which is the tighter of the two front-ends. A précis that needs
 * scrolling is not a précis.
 */
const MAX = 60;

type Argument = { key: string; shape: "path" | "text" | "questions" };

/**
 * Ordered, because a tool's input usually carries several of these and the first is the one the
 * question is about: the `description` a model wrote for a call before the `command` or `prompt` it
 * describes, a Grep's `pattern` before the directory it searched.
 *
 * Keyed on the shape of the arguments rather than on the tool's name, because the name is the part
 * that varies: Claude's `Edit` and a pi tool that edits a file are not called the same thing, while
 * `file_path` means the same in both. An unrecognised tool with a recognisable argument still reads.
 */
const ARGUMENTS: readonly Argument[] = [
  { key: "description", shape: "text" },
  { key: "command", shape: "text" },
  // Ahead of `prompt`, which an AskUserQuestion call does not carry but a future asking tool might.
  // Keyed on the argument rather than the tool's name, which is this list's rule.
  { key: "questions", shape: "questions" },
  { key: "file_path", shape: "path" },
  { key: "notebook_path", shape: "path" },
  { key: "pattern", shape: "text" },
  { key: "url", shape: "text" },
  { key: "query", shape: "text" },
  { key: "path", shape: "path" },
  { key: "prompt", shape: "text" },
];

const MAIN_ARGUMENTS = ARGUMENTS.filter(({ key }) => key !== "description");

/**
 * Returns undefined when there is nothing worth saying, so a caller renders the tool's name alone
 * rather than a padded blank. `input` is `unknown` on the wire (`events.ts` — a Backend Adapter
 * passes its backend's arguments through), so every access is narrowed rather than trusted.
 */
export function toolSummary(input: unknown): string | undefined {
  return summarise(input, MAX);
}

/**
 * The précis for a tool row: the backend's own `title` where it gave one, else what the arguments
 * say, else the first file it touched — which is all an ACP agent that leaves out its raw input may
 * offer. Claude and pi set no title, so their rows read as `toolSummary` always made them.
 */
export function toolPrecis(call: { input: unknown; title?: string; locations?: readonly { path: string; line?: number }[] }): string | undefined {
  const title = call.title?.trim();
  if (title) return clipText(title, MAX);
  const summary = toolSummary(call.input);
  if (summary !== undefined) return summary;
  const path = call.locations?.[0]?.path.trim();
  return path ? clipPath(path, MAX) : undefined;
}

/**
 * The first argument after `description`, unclipped — the command or prompt the description
 * stands for — for a card that has room to wrap it.
 */
export function fullToolSummary(input: unknown): string | undefined {
  return summarise(input, Infinity, MAIN_ARGUMENTS);
}

function summarise(input: unknown, max: number, args = ARGUMENTS): string | undefined {
  if (!input || typeof input !== "object") return undefined;
  const record = input as Record<string, unknown>;

  for (const argument of args) {
    const value = record[argument.key];
    if (argument.shape === "questions") {
      const asked = clipQuestions(value, max);
      if (asked !== undefined) return asked;
      continue;
    }
    if (typeof value !== "string" || value.trim() === "") continue;
    return argument.shape === "path" ? clipPath(value.trim(), max) : clipText(value, max);
  }

  // The fallback: a tool nobody here has heard of, whose input is a single string, is describing
  // itself with that string. Two or more and there is no way to know which one matters, so say
  // nothing rather than pick.
  const strings = Object.values(record).filter((value): value is string => typeof value === "string");
  const only = strings.length === 1 ? strings[0] : undefined;
  return only && only.trim() !== "" ? clipText(only, max) : undefined;
}

/**
 * The first question asked, and how many others came with it.
 *
 * Without this an `AskUserQuestion` call precises to nothing — `questions` is an array, so no key
 * above matches it and the single-string fallback finds none — and the row reads `[complete]
 * AskUserQuestion`, which is exactly the withholding this file exists to stop.
 *
 * The front-ends suppress this row where an Enquiry Entry stands beside it, so what this actually
 * serves is the case where one does not: a Subagent's Enquiry, seen from the Agents tab.
 */
function clipQuestions(value: unknown, max: number): string | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const first = value[0];
  if (!first || typeof first !== "object") return undefined;
  const asked = (first as Record<string, unknown>).question;
  if (typeof asked !== "string" || asked.trim() === "") return undefined;
  const rest = value.length - 1;
  // Clipped after the count is appended, not before, so the whole précis obeys MAX rather than
  // MAX-plus-however-long-the-suffix-turned-out-to-be.
  return clipText(rest > 0 ? `${asked} (+${rest} more)` : asked, max);
}

/** Whitespace collapsed so a heredoc or a multi-line prompt still occupies one line. */
function clipText(value: string, max: number): string {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function clipPath(path: string, max: number): string {
  // The tail of a path is what identifies the file; the leading directories are what a reader can
  // afford to lose, which is the opposite of how everything else here truncates.
  return path.length <= max ? path : `…${path.slice(-(max - 1))}`;
}
