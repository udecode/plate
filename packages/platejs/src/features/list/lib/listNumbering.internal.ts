import {
  type CompoundLaneOps,
  compoundReferencedAncestors,
  hasCompoundLevelLabel,
  readCompoundAncestorEntries,
} from './listCompound.internal';
import {
  advance,
  at,
  before,
  chunked,
  compare,
  lastOf,
  lowerBound,
} from './listLanes.internal';

type ListLevels = Readonly<
  Record<
    string,
    {
      readonly label?: string;
      readonly restartAfter?: number;
      readonly start?: number;
      readonly style?: string;
    }
  >
>;

export type ListFacts = Readonly<{
  id: string;
  level: number;
  levels: ListLevels | undefined;
  numbered: boolean;
  restart: number | undefined;
  start: number | undefined;
  style?: string | undefined;
}>;

export type ListEntry<TKey> = {
  facts: ListFacts;
  readonly key: TKey;
  ordinal: number | undefined;
};

export type EntryOrder<TKey> = (
  left: ListEntry<TKey>,
  right: ListEntry<TKey>
) => number;

export type Chunk<TKey> = Array<ListEntry<TKey>>;

export type ChunkedLane<TKey> = Array<Chunk<TKey>>;

export type Cursor = { chunk: number; index: number };

export type ListLanes<TKey> = {
  compound: Map<number, ChunkedLane<TKey>>;
  compoundCount: number;
  compoundRefs: Map<number, Map<number, number>>;
  customRestartCount: number;
  items: Map<number, ChunkedLane<TKey>>;
  numbered: Map<number, ChunkedLane<TKey>>;
  size: number;
};

const hasCustomRestartAfter = (facts: ListFacts): boolean => {
  if (!facts.levels) return false;

  for (const rule of Object.values(facts.levels)) {
    if (rule.restartAfter !== undefined) return true;
  }

  return false;
};

const trackFactsMeta = <TKey>(
  lanes: ListLanes<TKey>,
  facts: ListFacts,
  delta: -1 | 1
) => {
  const refs = compoundReferencedAncestors(facts);

  if (refs.length > 0) {
    lanes.compoundCount += delta;
    let byAncestor = lanes.compoundRefs.get(facts.level);

    if (!byAncestor && delta > 0) {
      byAncestor = new Map();
      lanes.compoundRefs.set(facts.level, byAncestor);
    }
    if (byAncestor) {
      for (const ref of refs) {
        const next = (byAncestor.get(ref) ?? 0) + delta;

        if (next <= 0) byAncestor.delete(ref);
        else byAncestor.set(ref, next);
      }
      if (byAncestor.size === 0) lanes.compoundRefs.delete(facts.level);
    }
  }
  if (hasCustomRestartAfter(facts)) {
    lanes.customRestartCount += delta;
  }
};

const restartLimit = (facts: ListFacts) => {
  const restartAfter = facts.levels?.[facts.level]?.restartAfter;

  return restartAfter === 0
    ? Number.NEGATIVE_INFINITY
    : Math.min(facts.level - 1, restartAfter ?? facts.level - 1);
};

const ordinalOf = (facts: ListFacts, previous: number | undefined) =>
  facts.restart ??
  (previous === undefined
    ? (facts.start ?? facts.levels?.[facts.level]?.start ?? 1)
    : previous + 1);

const latestAtOrAbove = (
  ancestors: ReadonlyArray<{ index: number; level: number }>,
  limit: number
) => {
  let low = 0;
  let high = ancestors.length;

  while (low < high) {
    const middle = (low + high) >> 1;

    if (ancestors[middle].level <= limit) low = middle + 1;
    else high = middle;
  }

  return low === 0 ? -1 : ancestors[low - 1].index;
};

const setOrdinal = <TKey>(
  entry: ListEntry<TKey>,
  ordinal: number | undefined,
  onChange?: (entry: ListEntry<TKey>) => void
) => {
  if (entry.ordinal === ordinal) return;
  entry.ordinal = ordinal;
  onChange?.(entry);
};

export const countAll = <TKey>(
  inDocumentOrder: ReadonlyArray<ListEntry<TKey>>,
  onChange?: (entry: ListEntry<TKey>) => void
) => {
  const lastNumbered = new Map<number, number>();
  const ancestors: Array<{ index: number; level: number }> = [];

  inDocumentOrder.forEach((entry, index) => {
    const { facts } = entry;

    if (facts.numbered) {
      const previous = lastNumbered.get(facts.level);
      const continued =
        previous !== undefined &&
        latestAtOrAbove(ancestors, restartLimit(facts)) < previous
          ? inDocumentOrder[previous].ordinal
          : undefined;

      setOrdinal(entry, ordinalOf(facts, continued), onChange);
      lastNumbered.set(facts.level, index);
    } else setOrdinal(entry, undefined, onChange);
    while (
      (ancestors.at(-1)?.level ?? Number.NEGATIVE_INFINITY) >= facts.level
    ) {
      ancestors.pop();
    }
    ancestors.push({ index, level: facts.level });
  });
};

export const createLanes = <TKey>(
  inDocumentOrder: Iterable<ListEntry<TKey>>
): ListLanes<TKey> => {
  const compound = new Map<number, Chunk<TKey>>();
  const items = new Map<number, Chunk<TKey>>();
  const numbered = new Map<number, Chunk<TKey>>();
  const lanes: ListLanes<TKey> = {
    compound: new Map(),
    compoundCount: 0,
    compoundRefs: new Map(),
    customRestartCount: 0,
    items: new Map(),
    numbered: new Map(),
    size: 0,
  };
  const append = (map: Map<number, Chunk<TKey>>, entry: ListEntry<TKey>) => {
    const level = map.get(entry.facts.level);

    if (level) level.push(entry);
    else map.set(entry.facts.level, [entry]);
  };

  for (const entry of inDocumentOrder) {
    lanes.size += 1;
    trackFactsMeta(lanes, entry.facts, 1);
    append(items, entry);
    if (entry.facts.numbered) append(numbered, entry);
    if (hasCompoundLevelLabel(entry.facts)) append(compound, entry);
  }
  for (const [level, entries] of compound) {
    lanes.compound.set(level, chunked(entries));
  }
  for (const [level, entries] of items) {
    lanes.items.set(level, chunked(entries));
  }
  for (const [level, entries] of numbered) {
    lanes.numbered.set(level, chunked(entries));
  }

  return lanes;
};

const compoundOps = <TKey>(): CompoundLaneOps<TKey> => ({
  advance,
  at,
  before,
  compare,
  lastOf,
  lowerBound,
  onCompoundVisited: () => {},
  restartLimit,
});

export const readAncestorEntries = <TKey>(
  lanes: ListLanes<TKey>,
  entry: ListEntry<TKey>,
  order: EntryOrder<TKey>
): ReadonlyMap<number, ListEntry<TKey>> =>
  readCompoundAncestorEntries(lanes, entry, order, compoundOps());
