export type SessionTree = ReadonlyMap<string, { parentId?: string | undefined; lifecycle: string }>;

export const MAX_DEPTH = 3;

export function ancestors(tree: SessionTree, id: string): string[] {
  const found: string[] = [];
  for (let parent = tree.get(id)?.parentId; parent !== undefined; parent = tree.get(parent)?.parentId) found.push(parent);
  return found;
}

export function descendants(tree: SessionTree, id: string): string[] {
  const found = [id];
  for (let index = 0; index < found.length; index++) {
    for (const [childId, node] of tree) if (node.parentId === found[index]) found.push(childId);
  }
  return found.slice(1);
}

export function depth(tree: SessionTree, id: string): number {
  return ancestors(tree, id).length + 1;
}

export function height(tree: SessionTree, id: string): number {
  return Math.max(0, ...descendants(tree, id).map(child => depth(tree, child) - depth(tree, id)));
}

export function parentRefusal(tree: SessionTree, childId: string | undefined, parentId: string): string | undefined {
  const parent = tree.get(parentId);
  if (!parent) return `No Agent Session ${parentId}`;
  if (childId !== undefined && (parentId === childId || ancestors(tree, parentId).includes(childId))) return "An Agent Session cannot be under itself or under one of its descendants";
  if (parent.lifecycle === "ended") return "An Ended Agent Session cannot be a Parent";
  if (depth(tree, parentId) + 1 + (childId === undefined ? 0 : height(tree, childId)) > MAX_DEPTH) return `An Agent Session tree can have at most ${MAX_DEPTH} levels`;
  return undefined;
}
