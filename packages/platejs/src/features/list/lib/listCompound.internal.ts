import type {
  ChunkedLane,
  Cursor,
  EntryOrder,
  ListEntry,
  ListFacts,
  ListLanes,
} from './listNumbering.internal';

export type CompoundSeed<TKey> = Readonly<{
  closerOnly: boolean;
  start: ListEntry<TKey>;
  triggerLevel: number;
}>;

type CompoundRange<TKey> = Readonly<{
  closerOnly: boolean;
  end: ListEntry<TKey> | undefined;
  start: ListEntry<TKey>;
  triggerLevel: number;
}>;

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

const labelReferencesLevel = (
  label: string | undefined,
  ancestorLevel: number
): boolean => {
  if (typeof label !== 'string' || label.length === 0) return false;

  const token = `%${ancestorLevel}`;
  let index = label.indexOf(token);

  while (index !== -1) {
    const nextCode = label.charCodeAt(index + token.length);

    if (!(nextCode >= 48 && nextCode <= 57)) return true;
    index = label.indexOf(token, index + token.length);
  }

  return false;
};

const labelReferencesLevelAbove = (
  label: string | undefined,
  triggerLevel: number,
  deeperLevel: number
): boolean => {
  if (typeof label !== 'string' || label.length === 0) return false;

  for (const match of label.matchAll(/%([1-9]\d*)/g)) {
    const referenced = Number(match[1]);

    if (referenced > triggerLevel && referenced < deeperLevel) return true;
  }

  return false;
};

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

export const collectRemovedCompoundSeeds = <TKey>(
  lanes: ListLanes<TKey>,
  removed: ReadonlyMap<ListEntry<TKey>, ListFacts>,
  placedIn: EntryOrder<TKey>,
  byDeeperLevel: Map<number, Array<CompoundSeed<TKey>>>,
  inPlaceEntries: ReadonlySet<ListEntry<TKey>>,
  ops: CompoundLaneOps<TKey>
) => {
  if (lanes.compoundCount <= 0 || removed.size === 0) return;

  const sortedRemoved = [...removed.entries()].sort(([left], [right]) =>
    ops.compare(placedIn, left, right)
  );

  for (const [deeperLevel, compoundLane] of lanes.compound) {
    let survivor: ListEntry<TKey> | undefined;
    let exhausted = false;
    let seenForSurvivor: Set<string> | undefined;

    const advanceToSurvivorAfter = (point: ListEntry<TKey>) => {
      if (exhausted) return undefined;
      if (survivor && ops.compare(placedIn, survivor, point) > 0) {
        return survivor;
      }

      const cursor = ops.lowerBound(compoundLane, point, placedIn);

      survivor = undefined;
      seenForSurvivor = undefined;

      if (!cursor) {
        exhausted = true;

        return undefined;
      }

      do {
        const candidate = ops.at(compoundLane, cursor);

        if (candidate === point) continue;
        if (!removed.has(candidate)) {
          survivor = candidate;
          seenForSurvivor = new Set();

          return survivor;
        }
        ops.onCompoundVisited();
      } while (ops.advance(compoundLane, cursor));

      exhausted = true;

      return undefined;
    };

    for (const [entry, facts] of sortedRemoved) {
      if (deeperLevel <= facts.level) continue;

      const closerOnly = !facts.numbered;
      const inPlace = inPlaceEntries.has(entry);

      if (closerOnly && (inPlace || deeperLevel <= facts.level + 1)) continue;

      const target = advanceToSurvivorAfter(entry);

      if (!target) break;

      const addSeed = (seedCloserOnly: boolean) => {
        const seedKey = `${facts.level}:${seedCloserOnly ? 1 : 0}`;

        if (seenForSurvivor?.has(seedKey)) return;
        seenForSurvivor?.add(seedKey);

        const list = byDeeperLevel.get(deeperLevel) ?? [];

        list.push({
          closerOnly: seedCloserOnly,
          start: target,
          triggerLevel: facts.level,
        });
        byDeeperLevel.set(deeperLevel, list);
      };

      addSeed(closerOnly);
      if (!closerOnly && !inPlace && deeperLevel >= facts.level + 2) {
        addSeed(true);
      }
    }
  }
};

const findCompoundBoundary = <TKey>(
  lanes: ListLanes<TKey>,
  trigger: ListEntry<TKey>,
  triggerLevel: number,
  closerOnly: boolean,
  order: EntryOrder<TKey>,
  ops: CompoundLaneOps<TKey>
): ListEntry<TKey> | undefined => {
  let boundary: ListEntry<TKey> | undefined;
  const consider = (lane: ChunkedLane<TKey>) => {
    const cursor = ops.lowerBound(lane, trigger, order);

    if (!cursor) return;

    const first = ops.at(lane, cursor);
    const candidate =
      first === trigger
        ? ops.advance(lane, cursor)
          ? ops.at(lane, cursor)
          : undefined
        : first;

    if (
      candidate &&
      (!boundary || ops.compare(order, candidate, boundary) < 0)
    ) {
      boundary = candidate;
    }
  };

  if (closerOnly) {
    if (lanes.customRestartCount === 0) {
      for (const [itemLevel, itemLane] of lanes.items) {
        if (itemLevel <= triggerLevel) consider(itemLane);
      }
    }

    return boundary;
  }

  const sameNumbered = lanes.numbered.get(triggerLevel);

  if (sameNumbered) consider(sameNumbered);
  if (lanes.customRestartCount === 0) {
    for (const [itemLevel, itemLane] of lanes.items) {
      if (itemLevel < triggerLevel) consider(itemLane);
    }
  }

  return boundary;
};

export const notifyCompoundDescendants = <TKey>(
  lanes: ListLanes<TKey>,
  triggers: ReadonlyArray<ListEntry<TKey>>,
  closerTriggers: ReadonlySet<ListEntry<TKey>>,
  removedSeeds: ReadonlyMap<number, Array<CompoundSeed<TKey>>>,
  order: EntryOrder<TKey>,
  onChange: (entry: ListEntry<TKey>) => void,
  ops: CompoundLaneOps<TKey>
) => {
  if (lanes.compoundCount <= 0) return;

  const buckets = new Map<
    string,
    {
      closerOnly: boolean;
      deeperLevel: number;
      ranges: Array<CompoundRange<TKey>>;
      triggerLevel: number;
    }
  >();
  const laneMatchesPredicate = (
    deeperLevel: number,
    triggerLevel: number,
    closerOnly: boolean
  ): boolean => {
    const refs = lanes.compoundRefs.get(deeperLevel);

    if (!refs || refs.size === 0) return false;
    if (!closerOnly) return (refs.get(triggerLevel) ?? 0) > 0;

    for (const ref of refs.keys()) {
      if (ref > triggerLevel) return true;
    }

    return false;
  };
  const addRange = (deeperLevel: number, range: CompoundRange<TKey>) => {
    if (
      !laneMatchesPredicate(deeperLevel, range.triggerLevel, range.closerOnly)
    ) {
      return;
    }
    const bucketKey = `${deeperLevel}:${range.closerOnly ? 'c' : 'n'}:${range.triggerLevel}`;
    let bucket = buckets.get(bucketKey);

    if (!bucket) {
      bucket = {
        closerOnly: range.closerOnly,
        deeperLevel,
        ranges: [],
        triggerLevel: range.triggerLevel,
      };
      buckets.set(bucketKey, bucket);
    }
    bucket.ranges.push(range);
  };

  for (const [deeperLevel, seeds] of removedSeeds) {
    if (!lanes.compound.has(deeperLevel)) continue;

    for (const seed of seeds) {
      addRange(deeperLevel, {
        closerOnly: seed.closerOnly,
        end: findCompoundBoundary(
          lanes,
          seed.start,
          seed.triggerLevel,
          seed.closerOnly,
          order,
          ops
        ),
        start: seed.start,
        triggerLevel: seed.triggerLevel,
      });
    }
  }

  for (const trigger of triggers) {
    const triggerLevel = trigger.facts.level;
    const isNumbered = trigger.facts.numbered;
    const emitsCloser = closerTriggers.has(trigger);

    if (!isNumbered && !emitsCloser) continue;

    let numberedBoundary: ListEntry<TKey> | undefined;
    let numberedBoundaryComputed = false;
    let closerBoundary: ListEntry<TKey> | undefined;
    let closerBoundaryComputed = false;

    for (const [deeperLevel, compoundLane] of lanes.compound) {
      if (deeperLevel <= triggerLevel) continue;
      if (!isNumbered && deeperLevel <= triggerLevel + 1) continue;

      const cursor = ops.lowerBound(compoundLane, trigger, order);

      if (!cursor) continue;

      const first = ops.at(compoundLane, cursor);
      const start =
        first === trigger
          ? ops.advance(compoundLane, cursor)
            ? ops.at(compoundLane, cursor)
            : undefined
          : first;

      if (!start) continue;

      if (isNumbered) {
        if (!numberedBoundaryComputed) {
          numberedBoundary = findCompoundBoundary(
            lanes,
            trigger,
            triggerLevel,
            false,
            order,
            ops
          );
          numberedBoundaryComputed = true;
        }
        if (
          !numberedBoundary ||
          ops.compare(order, start, numberedBoundary) < 0
        ) {
          addRange(deeperLevel, {
            closerOnly: false,
            end: numberedBoundary,
            start,
            triggerLevel,
          });
        }
      }

      if (emitsCloser && deeperLevel >= triggerLevel + 2) {
        if (!closerBoundaryComputed) {
          closerBoundary = findCompoundBoundary(
            lanes,
            trigger,
            triggerLevel,
            true,
            order,
            ops
          );
          closerBoundaryComputed = true;
        }
        if (!closerBoundary || ops.compare(order, start, closerBoundary) < 0) {
          addRange(deeperLevel, {
            closerOnly: true,
            end: closerBoundary,
            start,
            triggerLevel,
          });
        }
      }
    }
  }

  if (buckets.size === 0) return;

  const notified = new Set<ListEntry<TKey>>();

  for (const {
    closerOnly,
    deeperLevel,
    ranges,
    triggerLevel,
  } of buckets.values()) {
    const compoundLane = lanes.compound.get(deeperLevel);

    if (!compoundLane) continue;

    ranges.sort((left, right) => ops.compare(order, left.start, right.start));

    let walked: ListEntry<TKey> | undefined;

    for (const range of ranges) {
      if (walked && range.end && ops.compare(order, range.end, walked) <= 0) {
        continue;
      }

      const startFrom =
        walked && ops.compare(order, range.start, walked) <= 0
          ? walked
          : range.start;
      const cursor = ops.lowerBound(compoundLane, startFrom, order);

      if (!cursor) continue;
      if (
        walked &&
        ops.at(compoundLane, cursor) === walked &&
        !ops.advance(compoundLane, cursor)
      ) {
        continue;
      }

      do {
        const entry = ops.at(compoundLane, cursor);

        if (range.end && ops.compare(order, entry, range.end) >= 0) break;

        ops.onCompoundVisited();
        walked = entry;

        if (notified.has(entry)) continue;

        const label = entry.facts.levels?.[String(deeperLevel)]?.label;
        const matches = closerOnly
          ? labelReferencesLevelAbove(label, triggerLevel, deeperLevel)
          : labelReferencesLevel(label, triggerLevel);

        if (matches) {
          notified.add(entry);
          onChange(entry);
        }
      } while (ops.advance(compoundLane, cursor));
    }
  }
};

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
