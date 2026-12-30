import type {
  Chunk,
  ChunkedLane,
  Cursor,
  EntryOrder,
  ListEntry,
} from './listNumbering.internal';

const CHUNK_LIMIT = 128;

const failInvariant = (message: string): never => {
  throw new Error(message);
};

export const compare = <TKey>(
  order: EntryOrder<TKey>,
  left: ListEntry<TKey>,
  right: ListEntry<TKey>
) => order(left, right);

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

export const chunked = <TKey>(entries: Chunk<TKey>): ChunkedLane<TKey> => {
  const lane: ChunkedLane<TKey> = [];

  for (let start = 0; start < entries.length; start += CHUNK_LIMIT / 2) {
    lane.push(entries.slice(start, start + CHUNK_LIMIT / 2));
  }

  return lane;
};
