import { countWork } from '../../../core';
import type {
  Chunk,
  ChunkedLane,
  Cursor,
  EntryOrder,
  ListEntry,
  ListLanes,
} from './listNumbering.internal';

const CHUNK_LIMIT = 128;
const CHUNK_FLOOR = 16;

export const failInvariant = (message: string): never => {
  throw new Error(message);
};

export const compare = <TKey>(
  order: EntryOrder<TKey>,
  left: ListEntry<TKey>,
  right: ListEntry<TKey>
) => {
  countWork('list.compares', 1);

  return order(left, right);
};

export const lastOf = <T>(items: readonly T[]) =>
  items.at(-1) ?? failInvariant('A lane or chunk is empty.');

export const lowerBound = <TKey>(
  lane: ChunkedLane<TKey>,
  entry: ListEntry<TKey>,
  order: EntryOrder<TKey>
): Cursor | null => {
  let low = 0;
  let high = lane.length;

  while (low < high) {
    const middle = (low + high) >> 1;
    const chunk = lane[middle];

    if (compare(order, lastOf(chunk), entry) < 0) low = middle + 1;
    else high = middle;
  }
  if (low === lane.length) return null;

  const chunk = lane[low];
  let start = 0;
  let end = chunk.length;

  while (start < end) {
    const middle = (start + end) >> 1;

    if (compare(order, chunk[middle], entry) < 0) start = middle + 1;
    else end = middle;
  }

  return { chunk: low, index: start };
};

export const at = <TKey>(lane: ChunkedLane<TKey>, cursor: Cursor) =>
  lane[cursor.chunk][cursor.index];

const endOf = <TKey>(lane: ChunkedLane<TKey>): Cursor => ({
  chunk: lane.length - 1,
  index: lastOf(lane).length,
});

const searchChunk = <TKey>(
  chunk: Chunk<TKey>,
  from: number,
  entry: ListEntry<TKey>,
  order: EntryOrder<TKey>
) => {
  let low = from;
  let high = chunk.length;

  while (low < high) {
    const middle = (low + high) >> 1;

    if (compare(order, chunk[middle], entry) < 0) low = middle + 1;
    else high = middle;
  }

  return low;
};

export const gallop = <TKey>(
  lane: ChunkedLane<TKey>,
  cursor: Cursor,
  entry: ListEntry<TKey>,
  order: EntryOrder<TKey>
): Cursor | null => {
  const last = (chunk: number) => lastOf(lane[chunk]);

  if (compare(order, last(cursor.chunk), entry) >= 0) {
    return {
      chunk: cursor.chunk,
      index: searchChunk(lane[cursor.chunk], cursor.index, entry, order),
    };
  }

  let low = cursor.chunk + 1;
  let high = low;
  let step = 1;

  while (high < lane.length && compare(order, last(high), entry) < 0) {
    low = high + 1;
    high = low + step;
    step *= 2;
  }
  high = Math.min(high, lane.length);
  while (low < high) {
    const middle = (low + high) >> 1;

    if (compare(order, last(middle), entry) < 0) low = middle + 1;
    else high = middle;
  }

  return low === lane.length
    ? null
    : { chunk: low, index: searchChunk(lane[low], 0, entry, order) };
};

export const advance = <TKey>(lane: ChunkedLane<TKey>, cursor: Cursor) => {
  cursor.index += 1;
  if (cursor.index < lane[cursor.chunk].length) return true;
  cursor.chunk += 1;
  cursor.index = 0;

  return cursor.chunk < lane.length;
};

export const before = <TKey>(lane: ChunkedLane<TKey>, cursor: Cursor) =>
  cursor.index > 0
    ? lane[cursor.chunk][cursor.index - 1]
    : lane[cursor.chunk - 1]?.at(-1);

export const laneOf = <TKey>(
  map: Map<number, ChunkedLane<TKey>>,
  level: number
) => {
  let lane = map.get(level);

  if (!lane) {
    lane = [];
    map.set(level, lane);
  }

  return lane;
};

export const insert = <TKey>(
  lane: ChunkedLane<TKey>,
  entry: ListEntry<TKey>,
  order: EntryOrder<TKey>
): Cursor => {
  if (lane.length === 0) {
    lane.push([entry]);

    return { chunk: 0, index: 0 };
  }

  const cursor = lowerBound(lane, entry, order) ?? endOf(lane);
  const chunk = lane[cursor.chunk];

  chunk.splice(cursor.index, 0, entry);
  countWork('list.moved', chunk.length - cursor.index);
  if (chunk.length > CHUNK_LIMIT) {
    lane.splice(cursor.chunk + 1, 0, chunk.splice(CHUNK_LIMIT / 2));
    countWork('list.moved', CHUNK_LIMIT / 2 + lane.length - cursor.chunk);
    if (cursor.index >= CHUNK_LIMIT / 2) {
      return { chunk: cursor.chunk + 1, index: cursor.index - CHUNK_LIMIT / 2 };
    }
  }

  return cursor;
};

const mergeSmall = <TKey>(lane: ChunkedLane<TKey>, index: number) => {
  if (lane[index].length >= CHUNK_FLOOR || lane.length === 1) return;

  const first = index + 1 < lane.length ? index : index - 1;
  const merged = [...lane[first], ...lane[first + 1]];
  const half = merged.length >> 1;

  countWork('list.moved', merged.length + lane.length - first);
  lane.splice(
    first,
    2,
    ...(merged.length > CHUNK_LIMIT
      ? [merged.slice(0, half), merged.slice(half)]
      : [merged])
  );
};

export const remove = <TKey>(
  map: Map<number, ChunkedLane<TKey>>,
  entry: ListEntry<TKey>,
  level: number,
  placedIn: EntryOrder<TKey>
) => {
  const lane = map.get(level);
  const cursor = lane && lowerBound(lane, entry, placedIn);

  if (!lane || !cursor || at(lane, cursor) !== entry) {
    throw new Error('A list entry is not where its lane order puts it.');
  }

  const chunk = lane[cursor.chunk];

  chunk.splice(cursor.index, 1);
  countWork('list.moved', chunk.length - cursor.index);
  if (chunk.length === 0) {
    lane.splice(cursor.chunk, 1);
    countWork('list.moved', lane.length - cursor.chunk);
    if (lane.length === 0) map.delete(level);
  } else mergeSmall(lane, cursor.chunk);
};

export const chunked = <TKey>(entries: Chunk<TKey>): ChunkedLane<TKey> => {
  const lane: ChunkedLane<TKey> = [];

  for (let start = 0; start < entries.length; start += CHUNK_LIMIT / 2) {
    lane.push(entries.slice(start, start + CHUNK_LIMIT / 2));
  }

  return lane;
};

const stepBack = <TKey>(lane: ChunkedLane<TKey>, cursor: Cursor) => {
  if (cursor.index > 0) {
    cursor.index -= 1;

    return true;
  }
  if (cursor.chunk === 0) return false;
  cursor.chunk -= 1;
  cursor.index = lane[cursor.chunk].length - 1;

  return true;
};

const nearestAnchor = <TKey>(
  lane: ChunkedLane<TKey>,
  from: Cursor,
  step: (lane: ChunkedLane<TKey>, cursor: Cursor) => boolean,
  isAnchor: (entry: ListEntry<TKey>) => boolean,
  reach: number
): ListEntry<TKey> | 'beyond-reach' | 'edge' => {
  const cursor = { ...from };

  for (let seen = 0; seen < reach; seen += 1) {
    const entry = at(lane, cursor);

    if (isAnchor(entry)) return entry;
    if (!step(lane, cursor)) return 'edge';
  }

  return 'beyond-reach';
};

export const sitsBetweenAnchors = <TKey>(
  lanes: ListLanes<TKey>,
  entry: ListEntry<TKey>,
  placedIn: EntryOrder<TKey>,
  order: EntryOrder<TKey>,
  isAnchor: (entry: ListEntry<TKey>) => boolean,
  reach: number
) => {
  for (const [level, lane] of lanes.items) {
    const cursor = lowerBound(lane, entry, placedIn);
    const own = level === entry.facts.level;

    if (own && (!cursor || at(lane, cursor) !== entry)) return false;

    const back = cursor ? { ...cursor } : endOf(lane);
    const previous = stepBack(lane, back)
      ? nearestAnchor(lane, back, stepBack, isAnchor, reach)
      : 'edge';
    const forward = cursor ? { ...cursor } : null;
    const next =
      forward && (!own || advance(lane, forward))
        ? nearestAnchor(lane, forward, advance, isAnchor, reach)
        : 'edge';

    if (previous === 'beyond-reach' || next === 'beyond-reach') return false;
    if (previous !== 'edge' && compare(order, previous, entry) >= 0) {
      return false;
    }
    if (next !== 'edge' && compare(order, entry, next) >= 0) return false;
  }

  return true;
};

export const gallopMerge = <TKey>(
  kept: Chunk<TKey>,
  added: Chunk<TKey>,
  order: EntryOrder<TKey>
) => {
  if (added.length === 0) return kept;

  const merged: Chunk<TKey> = [];
  let from = 0;

  for (const entry of added) {
    let step = 1;
    let low = from;
    let high = from;

    while (high < kept.length && compare(order, kept[high], entry) < 0) {
      low = high + 1;
      high = from + step;
      step *= 2;
    }
    high = Math.min(high, kept.length);
    while (low < high) {
      const middle = (low + high) >> 1;

      if (compare(order, kept[middle], entry) < 0) low = middle + 1;
      else high = middle;
    }
    for (let index = from; index < low; index += 1) merged.push(kept[index]);
    merged.push(entry);
    from = low;
  }
  for (let index = from; index < kept.length; index += 1) {
    merged.push(kept[index]);
  }

  return merged;
};
