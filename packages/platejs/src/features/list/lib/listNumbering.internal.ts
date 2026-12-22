import { countWork, type Descendant, type ElementNode } from '../../../core';
import {
  collectRemovedCompoundSeeds,
  type CompoundLaneOps,
  compoundReferencedAncestors,
  type CompoundSeed,
  hasCompoundLevelLabel,
  notifyCompoundDescendants,
  readCompoundAncestorEntries,
} from './listCompound.internal';
import {
  advance,
  at,
  before,
  chunked,
  compare,
  failInvariant,
  gallop,
  gallopMerge,
  insert,
  laneOf,
  lastOf,
  lowerBound,
  remove,
  sitsBetweenAnchors,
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

type Closer<TKey> = {
  cursor: Cursor | null;
  lane: ChunkedLane<TKey>;
  level: number;
};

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

const GALLOP_AFTER = 4;

const rebuildsInOnePass = (changed: number, size: number) => changed * 8 > size;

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

    countWork('list.compares', 1);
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
  countWork('list.visited', inDocumentOrder.length);
};

const firstAfterInNumberedLanes = <TKey>(
  lanes: ListLanes<TKey>,
  point: ListEntry<TKey>,
  fromLevel: number,
  order: EntryOrder<TKey>
) => {
  const seeds: Array<ListEntry<TKey>> = [];

  for (const [level, lane] of lanes.numbered) {
    if (level < fromLevel) continue;

    const cursor = lowerBound(lane, point, order);

    if (cursor) seeds.push(at(lane, cursor));
  }

  return seeds;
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

const placeEntry = <TKey>(
  lanes: ListLanes<TKey>,
  entry: ListEntry<TKey>,
  order: EntryOrder<TKey>
) => {
  const { level, numbered } = entry.facts;

  lanes.size += 1;
  trackFactsMeta(lanes, entry.facts, 1);
  insert(laneOf(lanes.items, level), entry, order);

  const seeds = firstAfterInNumberedLanes(lanes, entry, level + 1, order);

  if (numbered) {
    const lane = laneOf(lanes.numbered, level);
    const cursor = insert(lane, entry, order);

    seeds.push(entry);
    if (advance(lane, cursor)) seeds.push(at(lane, cursor));
  }
  if (hasCompoundLevelLabel(entry.facts)) {
    insert(laneOf(lanes.compound, level), entry, order);
  }

  return seeds;
};

const removeEntry = <TKey>(
  lanes: ListLanes<TKey>,
  entry: ListEntry<TKey>,
  placedWith: ListFacts,
  placedIn: EntryOrder<TKey>
) => {
  const { level, numbered } = placedWith;

  lanes.size -= 1;
  trackFactsMeta(lanes, placedWith, -1);
  remove(lanes.items, entry, level, placedIn);
  if (numbered) remove(lanes.numbered, entry, level, placedIn);
  if (hasCompoundLevelLabel(placedWith)) {
    remove(lanes.compound, entry, level, placedIn);
  }

  return firstAfterInNumberedLanes(
    lanes,
    entry,
    numbered ? level : level + 1,
    placedIn
  );
};

const closersAfter = <TKey>(
  lanes: ListLanes<TKey>,
  level: number,
  previous: ListEntry<TKey>,
  order: EntryOrder<TKey>
): Array<Closer<TKey>> => {
  const closers: Array<Closer<TKey>> = [];

  for (const [closerLevel, lane] of lanes.items) {
    if (closerLevel < level) {
      closers.push({
        cursor: lowerBound(lane, previous, order),
        lane,
        level: closerLevel,
      });
    }
  }

  return closers;
};

const passClosers = <TKey>(
  closers: ReadonlyArray<Closer<TKey>>,
  entry: ListEntry<TKey>,
  order: EntryOrder<TKey>
) => {
  const limit = restartLimit(entry.facts);
  let closed = false;

  for (const closer of closers) {
    let steps = 0;

    while (
      closer.cursor &&
      compare(order, at(closer.lane, closer.cursor), entry) < 0
    ) {
      if (closer.level <= limit) closed = true;
      if (steps === GALLOP_AFTER) {
        closer.cursor = gallop(closer.lane, closer.cursor, entry, order);
        break;
      }
      steps += 1;
      if (!advance(closer.lane, closer.cursor)) closer.cursor = null;
    }
  }

  return closed;
};

const walkLane = <TKey>(
  lanes: ListLanes<TKey>,
  level: number,
  cursor: Cursor,
  order: EntryOrder<TKey>,
  onChange: (entry: ListEntry<TKey>) => void,
  stopWhereHeld: boolean
) => {
  const lane =
    lanes.numbered.get(level) ?? failInvariant('A walked level has no lane.');
  let previous = before(lane, cursor);
  let closers: Array<Closer<TKey>> | undefined;
  let walked: ListEntry<TKey> | undefined;

  do {
    const entry = at(lane, cursor);
    let ordinal: number | undefined;

    if (previous) {
      closers ??= closersAfter(lanes, level, previous, order);
      ordinal = ordinalOf(
        entry.facts,
        passClosers(closers, entry, order) ? undefined : previous.ordinal
      );
    } else ordinal = ordinalOf(entry.facts, undefined);

    countWork('list.visited', 1);
    walked = entry;
    if (stopWhereHeld && ordinal === entry.ordinal) break;
    setOrdinal(entry, ordinal, onChange);
    previous = entry;
  } while (advance(lane, cursor));

  return walked;
};

const recountLanes = <TKey>(
  lanes: ListLanes<TKey>,
  seeds: Iterable<ListEntry<TKey>>,
  order: EntryOrder<TKey>,
  onChange: (entry: ListEntry<TKey>) => void
) => {
  const byLevel = new Map<number, Array<ListEntry<TKey>>>();

  for (const seed of seeds) {
    if (!seed.facts.numbered) continue;

    const levelSeeds = byLevel.get(seed.facts.level) ?? [];

    levelSeeds.push(seed);
    byLevel.set(seed.facts.level, levelSeeds);
  }
  for (const [level, levelSeeds] of byLevel) {
    const lane = lanes.numbered.get(level);

    if (!lane) continue;

    let walked: ListEntry<TKey> | undefined;

    levelSeeds.sort((left, right) => compare(order, left, right));
    for (const seed of levelSeeds) {
      if (walked && compare(order, seed, walked) <= 0) continue;

      const cursor = lowerBound(lane, seed, order);

      if (cursor) {
        walked = walkLane(lanes, level, cursor, order, onChange, true);
      }
    }
  }
};

const compoundOps = <TKey>(): CompoundLaneOps<TKey> => ({
  advance,
  at,
  before,
  compare,
  lastOf,
  lowerBound,
  onCompoundVisited: () => {
    countWork('list.compoundVisited', 1);
  },
  restartLimit,
});

const stayedInPlace = <TKey>(
  lanes: ListLanes<TKey>,
  entry: ListEntry<TKey>,
  placedIn: EntryOrder<TKey>,
  order: EntryOrder<TKey>,
  removed: ReadonlyMap<ListEntry<TKey>, ListFacts>
): boolean => {
  const oldFacts = removed.get(entry);

  return (
    oldFacts !== undefined &&
    oldFacts.level === entry.facts.level &&
    sitsBetweenAnchors(
      lanes,
      entry,
      placedIn,
      order,
      (candidate) => !removed.has(candidate),
      8
    )
  );
};

export const readAncestorEntries = <TKey>(
  lanes: ListLanes<TKey>,
  entry: ListEntry<TKey>,
  order: EntryOrder<TKey>
): ReadonlyMap<number, ListEntry<TKey>> =>
  readCompoundAncestorEntries(lanes, entry, order, compoundOps());

const moveEntries = <TKey>(
  lanes: ListLanes<TKey>,
  removed: ReadonlyMap<ListEntry<TKey>, ListFacts>,
  placed: ReadonlyArray<ListEntry<TKey>>,
  placedIn: EntryOrder<TKey>,
  order: EntryOrder<TKey>,
  onChange: (entry: ListEntry<TKey>) => void
) => {
  const seeds = new Set<ListEntry<TKey>>();
  const notified = new Set<ListEntry<TKey>>();
  const compoundTriggers = new Set<ListEntry<TKey>>();
  const closerTriggers = new Set<ListEntry<TKey>>();
  const removedCompoundSeeds = new Map<number, Array<CompoundSeed<TKey>>>();
  const inPlaceEntries = new Set<ListEntry<TKey>>();

  if (
    lanes.compoundCount > 0 ||
    placed.some((e) => hasCompoundLevelLabel(e.facts))
  ) {
    for (const entry of placed) {
      if (stayedInPlace(lanes, entry, placedIn, order, removed)) {
        inPlaceEntries.add(entry);
      } else {
        closerTriggers.add(entry);
      }
    }
  }
  const emitChange = (entry: ListEntry<TKey>) => {
    if (notified.has(entry)) return;
    notified.add(entry);
    onChange(entry);
  };
  const trackChange = (entry: ListEntry<TKey>) => {
    if (lanes.compoundCount > 0) compoundTriggers.add(entry);
    emitChange(entry);
  };

  const ops = compoundOps<TKey>();

  collectRemovedCompoundSeeds(
    lanes,
    removed,
    placedIn,
    removedCompoundSeeds,
    inPlaceEntries,
    ops
  );
  for (const [entry, facts] of removed) {
    seeds.delete(entry);
    for (const seed of removeEntry(lanes, entry, facts, placedIn)) {
      seeds.add(seed);
    }
  }
  for (const entry of placed) {
    for (const seed of placeEntry(lanes, entry, order)) seeds.add(seed);
  }
  recountLanes(lanes, seeds, order, trackChange);

  for (const entry of placed) {
    // Re-placed entries whose ordinal held still need writer updates when their
    // style, levels, or compound ancestry changed, and they still trigger
    // deeper compound descendants.
    emitChange(entry);
    if (lanes.compoundCount > 0) compoundTriggers.add(entry);
  }

  notifyCompoundDescendants(
    lanes,
    [...compoundTriggers],
    closerTriggers,
    removedCompoundSeeds,
    order,
    emitChange,
    ops
  );

  return lanes;
};

const rebuildLanes = <TKey>(
  lanes: ListLanes<TKey>,
  removed: ReadonlyMap<ListEntry<TKey>, ListFacts>,
  placed: ReadonlyArray<ListEntry<TKey>>,
  placedIn: EntryOrder<TKey>,
  order: EntryOrder<TKey>,
  onChange: (entry: ListEntry<TKey>) => void
) => {
  const added = [...placed].sort((left, right) => compare(order, left, right));
  const rebuilt = createLanes<TKey>([]);
  const levels = new Set([
    ...lanes.items.keys(),
    ...added.map((entry) => entry.facts.level),
  ]);

  for (const level of levels) {
    const items = gallopMerge(
      (lanes.items.get(level) ?? [])
        .flat()
        .filter((entry) => !removed.has(entry)),
      added.filter((entry) => entry.facts.level === level),
      order
    );
    const numbered = items.filter((entry) => entry.facts.numbered);
    const compound = numbered.filter((entry) =>
      hasCompoundLevelLabel(entry.facts)
    );

    countWork('list.moved', items.length);
    rebuilt.size += items.length;
    for (const item of items) {
      trackFactsMeta(rebuilt, item.facts, 1);
    }
    if (items.length > 0) rebuilt.items.set(level, chunked(items));
    if (numbered.length > 0) rebuilt.numbered.set(level, chunked(numbered));
    if (compound.length > 0) rebuilt.compound.set(level, chunked(compound));
  }

  const removedCompoundSeeds = new Map<number, Array<CompoundSeed<TKey>>>();
  const inPlaceEntries = new Set<ListEntry<TKey>>();
  const closerTriggers = new Set<ListEntry<TKey>>();

  const ops = compoundOps<TKey>();

  if (rebuilt.compoundCount > 0) {
    for (const entry of placed) {
      if (stayedInPlace(lanes, entry, placedIn, order, removed)) {
        inPlaceEntries.add(entry);
      } else {
        closerTriggers.add(entry);
      }
    }
    collectRemovedCompoundSeeds(
      lanes,
      removed,
      placedIn,
      removedCompoundSeeds,
      inPlaceEntries,
      ops
    );
  }

  const notified = new Set<ListEntry<TKey>>();
  const compoundTriggers = new Set<ListEntry<TKey>>();
  const emitChange = (entry: ListEntry<TKey>) => {
    if (notified.has(entry)) return;
    notified.add(entry);
    onChange(entry);
  };
  const trackChange = (entry: ListEntry<TKey>) => {
    if (rebuilt.compoundCount > 0) compoundTriggers.add(entry);
    emitChange(entry);
  };

  for (const level of rebuilt.numbered.keys()) {
    walkLane(rebuilt, level, { chunk: 0, index: 0 }, order, trackChange, false);
  }
  for (const entry of placed) {
    emitChange(entry);
    if (rebuilt.compoundCount > 0) compoundTriggers.add(entry);
  }
  notifyCompoundDescendants(
    rebuilt,
    [...compoundTriggers],
    closerTriggers,
    removedCompoundSeeds,
    order,
    emitChange,
    ops
  );

  return rebuilt;
};

export const changeLanes = <TKey>(
  lanes: ListLanes<TKey>,
  removed: ReadonlyMap<ListEntry<TKey>, ListFacts>,
  placed: ReadonlyArray<ListEntry<TKey>>,
  placedIn: EntryOrder<TKey>,
  order: EntryOrder<TKey>,
  onChange: (entry: ListEntry<TKey>) => void
): ListLanes<TKey> =>
  rebuildsInOnePass(removed.size + placed.length, lanes.size)
    ? rebuildLanes(lanes, removed, placed, placedIn, order, onChange)
    : moveEntries(lanes, removed, placed, placedIn, order, onChange);

export const changedListMarkers = new WeakMap<
  readonly Descendant[],
  ReadonlySet<ElementNode>
>();
