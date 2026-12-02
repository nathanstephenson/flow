import { ChevronRight, Circle, CircleCheck, CircleDot, ListTodo } from "lucide-react";
import { useState } from "react";

import type { TodoItem } from "../../../src/protocol/events.ts";
import { Highlighted } from "@/components/highlighted.tsx";
import { todoCount, todoProgress } from "@/presentation/todo-list.ts";
import { cn } from "@/lib/utils.ts";

const STATUS_LABEL: Record<TodoItem["status"], string> = {
  pending: "pending",
  in_progress: "in progress",
  completed: "completed",
};

function TodoStatusIcon({ status }: { status: TodoItem["status"] }) {
  const Icon = status === "completed" ? CircleCheck : status === "in_progress" ? CircleDot : Circle;
  return (
    <Icon
      aria-hidden
      className={cn("my-px size-3.5 shrink-0", status === "in_progress" ? "text-foreground" : "text-muted-foreground")}
    />
  );
}

/**
 * A Todo List as a checklist. Shared by the card above the composer and the todo tool rows in the
 * transcript, so the two read the same.
 */
export function TodoChecklist({ items, query = "", className }: { items: readonly TodoItem[]; query?: string; className?: string }) {
  return (
    <ul aria-label="Todo List" className={cn("space-y-1 text-xs leading-4", className)}>
      {items.map((item, index) => (
        <li key={`${index}:${item.content}`} className="flex items-start gap-2">
          <TodoStatusIcon status={item.status} />
          <span className="sr-only">{STATUS_LABEL[item.status]}: </span>
          <span
            className={cn(
              "min-w-0 [overflow-wrap:anywhere]",
              item.status === "completed" ? "text-muted-foreground line-through decoration-muted-foreground/60"
                : item.status === "in_progress" ? "text-foreground" : "text-muted-foreground",
            )}
          >
            <Highlighted text={item.content} query={query} />
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The Agent Session's Todo List, standing above the composer.
 *
 * Collapsed it is one line — how far the list has got and what is being worked on — because it sits
 * over the transcript for the whole of a long turn and has to earn that space. Expanded it is the
 * whole checklist. Once every item is done it says so, and the reducer drops it at the next message.
 *
 * Tucked behind the panel the way the running-work cards are, so the composer still owns its edge.
 */
export function TodoListCard({ items }: { items: readonly TodoItem[] }) {
  const [open, setOpen] = useState(false);
  const { current, finished } = todoProgress(items);

  return (
    <div className="pointer-events-auto relative mx-2 -mb-3 overflow-hidden rounded-t-xl border border-b-0 bg-card text-xs leading-4 text-muted-foreground shadow-sm">
      <button
        type="button"
        aria-expanded={open}
        aria-label={open ? "Hide Todo List" : "Show Todo List"}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          "group/todo flex w-full items-center gap-2 px-3 pt-1.5 pb-4.5 text-left outline-none hover:text-foreground",
          "focus-visible:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30 focus-visible:ring-inset",
        )}
      >
        <ListTodo aria-hidden className="size-3.5 shrink-0" />
        <span className="shrink-0 font-mono text-foreground/80">{todoCount(items)}</span>
        <span className={cn("min-w-0 truncate", !finished && current?.status === "in_progress" && "text-foreground")}>
          {finished ? "All done" : current?.content ?? ""}
        </span>
        <ChevronRight
          aria-hidden
          className={cn("ml-auto size-3.5 shrink-0 transition-transform motion-reduce:transition-none", open && "-rotate-90")}
        />
      </button>
      {open ? (
        <TodoChecklist items={items} className="-mt-3 max-h-48 overflow-y-auto px-3 pb-4.5" />
      ) : null}
    </div>
  );
}
