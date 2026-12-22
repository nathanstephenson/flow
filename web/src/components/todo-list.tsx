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
 * The back card of the composer's running-work stack, so the composer still owns its edge.
 */
export function TodoListCard({ items }: { items: readonly TodoItem[] }) {
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const open = pinned || hovered;
  const { current, finished, done, total } = todoProgress(items);

  return (
    <div
      onPointerEnter={(event) => event.pointerType === "mouse" && setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      className="overflow-hidden rounded-t-xl border border-b-0 bg-card text-xs leading-4 text-muted-foreground shadow-sm"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-label={pinned ? "Hide Todo List" : "Show Todo List"}
        onClick={() => {
          setPinned(!pinned);
          setHovered(false);
        }}
        className={cn(
          "group/todo flex w-full items-center gap-2 px-3 pt-1.5 pb-4.5 text-left outline-none hover:text-foreground",
          "focus-visible:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30 focus-visible:ring-inset",
        )}
      >
        <ListTodo aria-hidden className="size-3.5 shrink-0" />
        <span className="shrink-0 font-mono text-foreground/80">{todoCount(items)}</span>
        <span aria-hidden className="h-1 w-10 shrink-0 overflow-hidden rounded-full bg-muted">
          <span className="block h-full rounded-full bg-primary transition-[width]" style={{ width: `${total === 0 ? 0 : (done / total) * 100}%` }} />
        </span>
        <span className={cn("min-w-0 truncate", !finished && current?.status === "in_progress" && "text-foreground")}>
          {finished ? "All done" : current?.content ?? ""}
        </span>
        <ChevronRight
          aria-hidden
          className={cn("ml-auto size-3.5 shrink-0 transition-transform motion-reduce:transition-none", open && "-rotate-90")}
        />
      </button>
      <div
        aria-hidden={!open}
        inert={!open}
        className={cn(
          "grid transition-[grid-template-rows,opacity,margin] duration-200 ease-out motion-reduce:transition-none",
          open ? "-mt-3 grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="overflow-hidden">
          <TodoChecklist items={items} className="max-h-48 overflow-y-auto px-3 pb-4.5" />
        </div>
      </div>
    </div>
  );
}
