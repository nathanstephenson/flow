import type { TodoItem } from "../../protocol/events.ts";

/**
 * The Agent Session's Todo List, as Claude's todo tools build it.
 *
 * Claude has two ways to keep one. `TodoWrite` hands over the whole list every time, so its input is
 * already the snapshot. The `Task*` tools edit one task at a time, so their effect is folded into a
 * list here and the whole list reported — the protocol's `plan` event is a snapshot, never a delta.
 *
 * Fed only the Agent Session's own model's calls, and only settled ones: a denied or failed call
 * changed nothing, so it reports nothing. The live adapter and Import both drive this, so an imported
 * conversation reconstructs the same list a live one showed.
 *
 * Deliberately free of the SDK: Import reads Claude Code's records without opening a session.
 */

/** The todo tools this reads. `TaskGet` is one too, but reading a task changes nothing. */
export const TODO_TOOLS: ReadonlySet<string> = new Set(["TodoWrite", "TaskCreate", "TaskUpdate", "TaskList"]);

type Item = { id?: string; item: TodoItem };

const STATUSES: ReadonlySet<string> = new Set(["pending", "in_progress", "completed"]);

function statusOf(value: unknown): TodoItem["status"] | undefined {
  return typeof value === "string" && STATUSES.has(value) ? value as TodoItem["status"] : undefined;
}

function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : {};
}

function idOf(value: unknown): string | undefined {
  if (typeof value === "string" && value !== "") return value;
  if (typeof value === "number") return String(value);
  return undefined;
}

export class TodoList {
  private items: Item[] = [];

  /**
   * Fold one settled todo call into the list.
   *
   * `input` is the call's own input and `result` the SDK's structured `tool_use_result`. Returns
   * the whole new list when the call changed it, and undefined when it did not — including for a
   * call that is not a todo call at all, so a caller can hand over every result it sees.
   */
  settle(name: string, input: unknown, result: unknown, isError: boolean): TodoItem[] | undefined {
    if (isError || !TODO_TOOLS.has(name)) return undefined;
    const next = this.apply(name, recordOf(input), recordOf(result));
    if (next === undefined) return undefined;
    const changed = !sameItems(this.items, next);
    // Kept even when the list reads the same: a `TaskList` can bring back the ids a `TodoWrite` list
    // never had, and the next `TaskUpdate` needs them.
    this.items = next;
    return changed ? this.snapshot() : undefined;
  }

  snapshot(): TodoItem[] {
    return this.items.map(({ item }) => ({ ...item }));
  }

  private apply(name: string, input: Record<string, unknown>, result: Record<string, unknown>): Item[] | undefined {
    switch (name) {
      case "TodoWrite": {
        if (!Array.isArray(input["todos"])) return undefined;
        return input["todos"].flatMap((raw): Item[] => {
          const todo = recordOf(raw);
          const status = statusOf(todo["status"]);
          // `activeForm` is the spinner's wording, not the item's; the list shows what the item is.
          return typeof todo["content"] === "string" && status ? [{ item: { content: todo["content"], status } }] : [];
        });
      }
      case "TaskCreate": {
        const task = recordOf(result["task"]);
        const id = idOf(task["id"]);
        const subject = typeof task["subject"] === "string" ? task["subject"] : input["subject"];
        if (id === undefined || typeof subject !== "string") return undefined;
        const created: Item = { id, item: { content: subject, status: "pending" } };
        const at = this.items.findIndex((item) => item.id === id);
        return at < 0 ? [...this.items, created] : this.items.map((item, index) => index === at ? created : item);
      }
      case "TaskUpdate": {
        if (result["success"] === false) return undefined;
        const id = idOf(input["taskId"]) ?? idOf(result["taskId"]);
        const at = this.items.findIndex((item) => item.id !== undefined && item.id === id);
        // A task this list never saw created — most often one from before a Revive, which a
        // `TaskList` will bring back. Guessing where it belongs would be worse than leaving it out.
        if (at < 0) return undefined;
        if (input["status"] === "deleted") return this.items.filter((_, index) => index !== at);
        const existing = this.items[at]!;
        const status = statusOf(input["status"]) ?? existing.item.status;
        const content = typeof input["subject"] === "string" ? input["subject"] : existing.item.content;
        return this.items.map((item, index) => index === at ? { ...item, item: { ...item.item, content, status } } : item);
      }
      case "TaskList": {
        if (!Array.isArray(result["tasks"])) return undefined;
        return result["tasks"].flatMap((raw): Item[] => {
          const task = recordOf(raw);
          const id = idOf(task["id"]);
          const status = statusOf(task["status"]);
          return id !== undefined && typeof task["subject"] === "string" && status
            ? [{ id, item: { content: task["subject"], status } }] : [];
        });
      }
      default:
        return undefined;
    }
  }
}

/** Whether two lists read the same to a human. Ids are bookkeeping, not part of the snapshot. */
function sameItems(left: Item[], right: Item[]): boolean {
  return left.length === right.length && left.every(({ item }, index) => {
    const other = right[index]!.item;
    return item.content === other.content && item.status === other.status && item.priority === other.priority;
  });
}
