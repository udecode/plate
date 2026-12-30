import type {
  ChunkedLane,
  Cursor,
  EntryOrder,
  ListEntry,
  ListFacts,
  ListLanes,
} from './listNumbering.internal';

export type CompoundLaneOps<TKey> = Readonly<{
  advance: (lane: ChunkedLane<TKey>, cursor: Cursor) => boolean;
  at: (lane: ChunkedLane<TKey>, cursor: Cursor) => ListEntry<TKey>;
  before: (
    lane: ChunkedLane<TKey>,
    cursor: Cursor
  ) => ListEntry<TKey> | undefined;
  compare: (
    order: EntryOrder<TKey>,
    left: ListEntry<TKey>,
    right: ListEntry<TKey>
  ) => number;
  lastOf: <T>(items: readonly T[]) => T;
  lowerBound: (
    lane: ChunkedLane<TKey>,
    target: ListEntry<TKey>,
    order: EntryOrder<TKey>
  ) => Cursor | null;
  onCompoundVisited: () => void;
  restartLimit: (facts: ListFacts) => number;
}>;

export const compoundReferencedAncestors = (facts: ListFacts): number[] => {
  if (!facts.numbered || !facts.levels) return [];
  const label = facts.levels[String(facts.level)]?.label;

  if (typeof label !== 'string' || label.length === 0) return [];

  const refs: number[] = [];

  for (const match of label.matchAll(/%([1-9]\d*)/g)) {
    const ref = Number(match[1]);

    if (ref < facts.level && !refs.includes(ref)) refs.push(ref);
  }

  return refs;
};

export const hasCompoundLevelLabel = (facts: ListFacts): boolean =>
  compoundReferencedAncestors(facts).length > 0;

export const readCompoundAncestorEntries = <TKey>(
  lanes: ListLanes<TKey>,
  entry: ListEntry<TKey>,
  order: EntryOrder<TKey>,
  ops: CompoundLaneOps<TKey>
): ReadonlyMap<number, ListEntry<TKey>> => {
  const result = new Map<number, ListEntry<TKey>>();
  const { level } = entry.facts;

  for (const [ancestorLevel, lane] of lanes.numbered) {
    if (ancestorLevel >= level || lane.length === 0) continue;

    const cursor = ops.lowerBound(lane, entry, order);
    const candidate = cursor
      ? ops.before(lane, cursor)
      : ops.lastOf(ops.lastOf(lane));

    if (!candidate || candidate.ordinal === undefined) continue;

    const limit = ops.restartLimit({
      ...candidate.facts,
      level: ancestorLevel,
      levels: entry.facts.levels ?? candidate.facts.levels,
    });
    let closed = false;

    for (const [closerLevel, closerLane] of lanes.items) {
      if (closerLevel > limit || closerLevel >= ancestorLevel) continue;

      const closerCursor = ops.lowerBound(closerLane, candidate, order);

      if (!closerCursor) continue;

      const first = ops.at(closerLane, closerCursor);
      const closer =
        first === candidate
          ? ops.advance(closerLane, closerCursor)
            ? ops.at(closerLane, closerCursor)
            : undefined
          : first;

      if (closer && ops.compare(order, closer, entry) < 0) {
        closed = true;
        break;
      }
    }

    if (!closed) result.set(ancestorLevel, candidate);
  }

  return result;
};
