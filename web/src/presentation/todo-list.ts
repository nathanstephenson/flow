import type { TodoItem } from "../../../src/protocol/events.ts";

/**
 * What a Todo List comes to, in the few words a collapsed card or a tool row has room for.
 *
 * Kept out of the components so the wording is tested once and both surfaces say the same thing.
 */
export type TodoProgress = {
  done: number;
  total: number;
  /** The item being worked on, or the next one waiting when nothing is in progress. */
  current: TodoItem | undefined;
  finished: boolean;
};

export function todoProgress(items: readonly TodoItem[]): TodoProgress {
  const done = items.filter((item) => item.status === "completed").length;
  return {
    done,
    total: items.length,
    current: items.find((item) => item.status === "in_progress") ?? items.find((item) => item.status === "pending"),
    finished: items.length > 0 && done === items.length,
  };
}

/** `3/7`, the count every Todo List surface leads with. */
export function todoCount(items: readonly TodoItem[]): string {
  const { done, total } = todoProgress(items);
  return `${done}/${total}`;
}

/** The précis on a todo tool row: what the call did to the list, and where that left it. */
export function todoPrecis(items: readonly TodoItem[]): string {
  return items.length === 0 ? "Cleared todos" : `Updated todos · ${todoCount(items)}`;
}

/**
 * The items a report added or moved, against the report before it. Each report replaces the whole
 * list, so a row that repeated it would show the same list again and again.
 */
export function todoChanges(previous: readonly TodoItem[] | undefined, items: readonly TodoItem[]): readonly TodoItem[] {
  if (previous === undefined) return items;
  const before = new Map(previous.map((item) => [item.content, item.status]));
  const changed = items.filter((item) => before.get(item.content) !== item.status);
  return changed.length === 0 ? items : changed;
}
