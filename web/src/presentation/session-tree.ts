import type { SessionStatus, SessionSummary } from "../../../src/protocol/commands.ts";
import { railGroup, working } from "../../../src/client/status.ts";
import type { SessionTree } from "../../../src/daemon/session-tree.ts";
import { RAIL_SECTIONS, railSection, type RailSection } from "./rail-sections.ts";

export type RailTreeRow =
  | { session: SessionSummary; depth: number; children: SessionSummary[]; open: boolean }
  | { settledUnder: string; depth: number; count: number; open: boolean };

export type RailTree = { section: RailSection; sessions: SessionSummary[]; rows: RailTreeRow[] };

export function railTrees(
  sessions: readonly SessionSummary[],
  pinned: ReadonlySet<string> = new Set(),
  closed: ReadonlySet<string> = new Set(),
  unfolded: ReadonlySet<string> = new Set(),
): RailTree[] {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const parentOf = (session: SessionSummary) => (session.parentId === undefined ? undefined : byId.get(session.parentId));
  const childrenOf = (session: SessionSummary) => sessions.filter((candidate) => parentOf(candidate) === session);
  const membersOf = (session: SessionSummary): SessionSummary[] => [session, ...childrenOf(session).flatMap(membersOf)];
  const rootOf = (session: SessionSummary): SessionSummary => {
    const parent = parentOf(session);
    return parent ? rootOf(parent) : session;
  };
  const filedAway = (session: SessionSummary) => railGroup(session) === "filed-away";
  const sectionOf = (root: SessionSummary) =>
    RAIL_SECTIONS[Math.min(...membersOf(root).map((member) => RAIL_SECTIONS.indexOf(railSection(member, member === root ? pinned : undefined))))];

  const rowsOf = (session: SessionSummary, depth: number): RailTreeRow[] => {
    const children = childrenOf(session);
    const open = !closed.has(session.id) || membersOf(session).slice(1).some((member) => railGroup(member) === "needs-input");
    const row = { session, depth, children, open };
    if (!open) return [row];
    const settled = filedAway(session) ? [] : children.filter((child) => membersOf(child).every(filedAway));
    const settledOpen = unfolded.has(session.id);
    return [
      row,
      ...children.filter((child) => !settled.includes(child)).flatMap((child) => rowsOf(child, depth + 1)),
      ...(settled.length > 0 ? [{ settledUnder: session.id, depth: depth + 1, count: settled.length, open: settledOpen }] : []),
      ...(settledOpen ? settled.flatMap((child) => rowsOf(child, depth + 1)) : []),
    ];
  };

  const roots = [...new Set(sessions.map(rootOf))];
  return RAIL_SECTIONS.map((section) => {
    const trees = roots.filter((root) => sectionOf(root) === section);
    return { section, sessions: trees.flatMap(membersOf), rows: trees.flatMap((root) => rowsOf(root, 0)) };
  }).filter(({ rows }) => rows.length > 0);
}

const MAX_CHILD_DOTS = 5;
const DOT_ORDER: readonly SessionStatus[] = ["awaiting", "running", "idle"];

export function childDots(children: readonly SessionSummary[]): { shown: SessionSummary[]; hidden: number } {
  const rank = (child: SessionSummary) => DOT_ORDER.indexOf(working(child) ? "running" : child.status);
  const live = children.filter((child) => rank(child) >= 0).sort((a, b) => rank(a) - rank(b));
  return { shown: live.slice(0, MAX_CHILD_DOTS), hidden: Math.max(0, live.length - MAX_CHILD_DOTS) };
}

export function sessionTree(sessions: readonly SessionSummary[]): SessionTree {
  return new Map(sessions.map((session) => [session.id, { parentId: session.parentId, lifecycle: session.status }]));
}

export type PathStep = { session: SessionSummary; siblings: SessionSummary[] };

export function sessionPath(sessions: readonly SessionSummary[], id: string): PathStep[] {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const path: PathStep[] = [];
  for (let session = byId.get(id); session; session = session.parentId === undefined ? undefined : byId.get(session.parentId)) {
    const { parentId } = session;
    const siblings = parentId !== undefined && byId.has(parentId) ? sessions.filter((candidate) => candidate.parentId === parentId) : [];
    path.unshift({ session, siblings: siblings.length > 1 ? siblings : [] });
  }
  return path;
}
