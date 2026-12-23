import { useCallback, useState } from "react";

/**
 * Whether a `<details>` body is mounted: from the first time it opens, and from then on, so state
 * inside it survives closing. Give `mount` to both `onClick` and `onToggle`. The click comes before
 * the browser opens the section, so it never paints empty; the toggle covers an opening with no click.
 */
export function useMountOnOpen(open = false): [mounted: boolean, mount: () => void] {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  return [mounted, useCallback(() => setMounted(true), [])];
}
