import {
  Bot,
  Brain,
  FilePen,
  FilePlus,
  FileSymlink,
  FileText,
  FileX,
  FolderSearch,
  Globe,
  ListTodo,
  type LucideIcon,
  Plug,
  Search,
  SquareTerminal,
  Wrench,
} from "lucide-react";

import type { ToolCallContent, ToolCallKind } from "../../../src/protocol/events.ts";
import { toolKind, type ToolKind } from "@/presentation/tool-display.ts";
import { cn } from "@/lib/utils.ts";

const ICONS: Record<ToolKind, LucideIcon> = {
  shell: SquareTerminal,
  read: FileText,
  write: FilePlus,
  edit: FilePen,
  delete: FileX,
  move: FileSymlink,
  search: Search,
  list: FolderSearch,
  web: Globe,
  think: Brain,
  agent: Bot,
  todo: ListTodo,
  mcp: Plug,
  other: Wrench,
};

/**
 * `call` is the tool Entry's typed half, where there is one: its ACP kind (`callKind`) decides the icon, and the
 * name decides where it is absent (see `toolKind`).
 */
export function ToolIcon({
  name,
  call,
  className,
}: {
  name: string;
  call?: { callKind?: ToolCallKind; content?: readonly ToolCallContent[] };
  className?: string;
}) {
  const Icon = ICONS[toolKind(name, call)];
  return <Icon aria-hidden className={cn("size-3.5 shrink-0", className)} />;
}
