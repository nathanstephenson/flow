/**
 * Where a finished turn's work folds into one row.
 *
 * A turn runs from a `user:` row to the next one. Its work is every row before its final message —
 * the parent's last message, stamped with `endedAt`. Only a turn that a later turn follows folds:
 * the newest turn stays open, because it is what the reader came back to look at.
 *
 * Generic over the item, so a caller can fold Tool Chain segments as one row each. A row that
 * `standsAlone` (a Shown Image, an Enquiry) splits the fold rather than leave it, so order stays.
 * `turn` is set only on a fold that holds all of its turn's work, so its time span is the turn's.
 */
export type Fold<T> = { kind: "item"; item: T } | { kind: "turn"; items: T[]; turn: { user: T; final: T } | undefined };

const MIN_FOLD = 2;

export function turnFolds<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  isFinal: (key: string) => boolean,
  standsAlone: (key: string) => boolean,
): Fold<T>[] {
  const starts = items.flatMap((item, index) => (keyOf(item).startsWith("user:") ? [index] : []));
  const folded = new Map<number, { end: number; turn: { user: T; final: T } | undefined }>();
  for (let turn = 0; turn < starts.length - 1; turn += 1) {
    const from = starts[turn]! + 1;
    const next = starts[turn + 1]!;
    let final = next - 1;
    while (final >= from && !isFinal(keyOf(items[final]!))) final -= 1;
    let run = from;
    for (let index = from; index <= final; index += 1) {
      if (index < final && !standsAlone(keyOf(items[index]!))) continue;
      const whole = run === from && index === final;
      if (index - run >= MIN_FOLD) folded.set(run, { end: index, turn: whole ? { user: items[from - 1]!, final: items[final]! } : undefined });
      run = index + 1;
    }
  }

  const parts: Fold<T>[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const fold = folded.get(index);
    if (fold === undefined) parts.push({ kind: "item", item: items[index]! });
    else {
      parts.push({ kind: "turn", items: items.slice(index, fold.end), turn: fold.turn });
      index = fold.end - 1;
    }
  }
  return parts;
}
