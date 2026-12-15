import type { Descendant, DocumentValue } from './types';

const CHUNK_TARGET = 64;
const CHUNK_MAX = 128;
const EMPTY_ARRAY: readonly never[] = Object.freeze([]);

/** Structural-sharing COW chunked list for O(log N) root-block edits and diffs. */
export interface ChunkedList<T> {
  readonly chunks: ReadonlyArray<readonly T[]>;
  flatCache?: readonly T[];
  readonly length: number;
  readonly offsets: readonly number[];
}

/** Index span describing the changed slice between two ChunkedList versions. */
export interface ChunkDiffRange {
  readonly nextEnd: number;
  readonly prevEnd: number;
  readonly start: number;
}

function buildOffsets<T>(chunks: ReadonlyArray<readonly T[]>): number[] {
  const offsets = new Array<number>(chunks.length);
  let acc = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    offsets[i] = acc;
    acc += chunks[i].length;
  }
  return offsets;
}

/** Builds a ChunkedList from a flat array without mutating the source. */
export function chunkedFromArray<T>(items: readonly T[]): ChunkedList<T> {
  const len = items.length;
  if (len === 0) {
    return {
      chunks: EMPTY_ARRAY,
      flatCache: EMPTY_ARRAY,
      length: 0,
      offsets: EMPTY_ARRAY,
    };
  }
  if (len <= CHUNK_MAX) {
    return {
      chunks: [items],
      flatCache: items,
      length: len,
      offsets: [0],
    };
  }
  const chunkCount = Math.ceil(len / CHUNK_TARGET);
  const chunks = new Array<readonly T[]>(chunkCount);
  const offsets = new Array<number>(chunkCount);
  for (let i = 0; i < chunkCount; i += 1) {
    const start = i * CHUNK_TARGET;
    offsets[i] = start;
    chunks[i] = items.slice(start, Math.min(len, start + CHUNK_TARGET));
  }
  return {
    chunks,
    flatCache: items,
    length: len,
    offsets,
  };
}

/** Materializes and caches a flat array view of a ChunkedList on demand. */
export function chunkedToArray<T>(list: ChunkedList<T>): readonly T[] {
  if (list.flatCache !== undefined) return list.flatCache;
  if (list.length === 0) {
    list.flatCache = EMPTY_ARRAY;
    return EMPTY_ARRAY;
  }
  if (list.chunks.length === 1) {
    list.flatCache = list.chunks[0];
    return list.chunks[0];
  }
  const out = new Array<T>(list.length);
  let w = 0;
  for (const chunk of list.chunks) {
    for (const item of chunk) {
      out[w] = item;
      w += 1;
    }
  }
  list.flatCache = out;
  return out;
}

function locateChunk<T>(list: ChunkedList<T>, index: number): number {
  const { offsets } = list;
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (offsets[mid] <= index) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Reads an element at `index` in O(log(N/64)) without flattening. */
export function chunkedGet<T>(
  list: ChunkedList<T>,
  index: number
): T | undefined {
  if (index < 0 || index >= list.length) return undefined;
  if (list.flatCache !== undefined) return list.flatCache[index];
  const ci = locateChunk(list, index);
  return list.chunks[ci]?.[index - list.offsets[ci]];
}

/** Returns a new ChunkedList with element at `index` replaced in O(1) chunk copy. */
export function chunkedSet<T>(
  list: ChunkedList<T>,
  index: number,
  value: T
): ChunkedList<T> {
  const ci = locateChunk(list, index);
  const localIdx = index - list.offsets[ci];
  const oldChunk = list.chunks[ci];
  if (oldChunk[localIdx] === value) return list;
  const nextChunk = oldChunk.slice();
  nextChunk[localIdx] = value;
  const nextChunks = list.chunks.slice();
  nextChunks[ci] = nextChunk;
  return {
    chunks: nextChunks,
    length: list.length,
    offsets: list.offsets,
  };
}

function pushChunked<T>(out: Array<readonly T[]>, items: readonly T[]): void {
  if (items.length === 0) return;
  if (items.length <= CHUNK_MAX) {
    out.push(items);
    return;
  }
  for (let i = 0; i < items.length; i += CHUNK_TARGET) {
    out.push(items.slice(i, Math.min(items.length, i + CHUNK_TARGET)));
  }
}

/** Splices `deleteCount` items at `index` and inserts `insert` while sharing untouched chunks. */
export function chunkedSplice<T>(
  list: ChunkedList<T>,
  index: number,
  deleteCount: number,
  insert: readonly T[]
): ChunkedList<T> {
  const nextLen = list.length - deleteCount + insert.length;
  if (nextLen === 0) {
    return {
      chunks: EMPTY_ARRAY,
      flatCache: EMPTY_ARRAY,
      length: 0,
      offsets: EMPTY_ARRAY,
    };
  }
  if (list.length === 0) {
    return chunkedFromArray(insert);
  }

  const endIdx = index + deleteCount;
  const startCi =
    index >= list.length ? list.chunks.length - 1 : locateChunk(list, index);
  const endCi =
    endIdx >= list.length
      ? list.chunks.length - 1
      : endIdx === 0
        ? 0
        : locateChunk(list, Math.max(0, endIdx - 1));

  const startLocal = index - list.offsets[startCi];
  const endLocal = endIdx - list.offsets[endCi];

  const leftPart = list.chunks[startCi].slice(0, startLocal);
  const rightPart = list.chunks[endCi].slice(endLocal);

  const midItems = new Array<T>(
    leftPart.length + insert.length + rightPart.length
  );
  let w = 0;
  for (const item of leftPart) {
    midItems[w] = item;
    w += 1;
  }
  for (const item of insert) {
    midItems[w] = item;
    w += 1;
  }
  for (const item of rightPart) {
    midItems[w] = item;
    w += 1;
  }

  const nextChunks: Array<readonly T[]> = [];
  for (let i = 0; i < startCi; i += 1) nextChunks.push(list.chunks[i]);
  pushChunked(nextChunks, midItems);
  for (let i = endCi + 1; i < list.chunks.length; i += 1) {
    nextChunks.push(list.chunks[i]);
  }

  // Merge tiny single chunk into neighbor when adjacent chunk stays within cap
  if (nextChunks.length > 1) {
    for (let i = Math.max(0, startCi - 1); i < nextChunks.length - 1; i += 1) {
      if (
        nextChunks[i].length + nextChunks[i + 1].length <= CHUNK_TARGET &&
        nextChunks[i].length < 16
      ) {
        nextChunks.splice(i, 2, [...nextChunks[i], ...nextChunks[i + 1]]);
        break;
      }
    }
  }

  return {
    chunks: nextChunks,
    length: nextLen,
    offsets: buildOffsets(nextChunks),
  };
}

/** Finds the tightest changed index range between two ChunkedLists by structural sharing. */
export function diffChunkedLists<T>(
  prev: ChunkedList<T>,
  next: ChunkedList<T>
): ChunkDiffRange | null {
  if (prev === next) return null;
  const pc = prev.chunks;
  const nc = next.chunks;
  let prefixChunks = 0;
  const minChunks = Math.min(pc.length, nc.length);
  while (prefixChunks < minChunks && pc[prefixChunks] === nc[prefixChunks]) {
    prefixChunks += 1;
  }
  if (prefixChunks === pc.length && prefixChunks === nc.length) return null;

  let suffixChunks = 0;
  const maxSuffix = minChunks - prefixChunks;
  while (
    suffixChunks < maxSuffix &&
    pc[pc.length - 1 - suffixChunks] === nc[nc.length - 1 - suffixChunks]
  ) {
    suffixChunks += 1;
  }

  let start =
    prefixChunks < pc.length ? prev.offsets[prefixChunks] : prev.length;
  let prevEnd =
    suffixChunks > 0 ? prev.offsets[pc.length - suffixChunks] : prev.length;
  let nextEnd =
    suffixChunks > 0 ? next.offsets[nc.length - suffixChunks] : next.length;

  // Narrow inside the boundary chunks by element reference equality
  while (
    start < prevEnd &&
    start < nextEnd &&
    chunkedGet(prev, start) === chunkedGet(next, start)
  ) {
    start += 1;
  }
  while (
    prevEnd > start &&
    nextEnd > start &&
    chunkedGet(prev, prevEnd - 1) === chunkedGet(next, nextEnd - 1)
  ) {
    prevEnd -= 1;
    nextEnd -= 1;
  }

  if (start === prevEnd && start === nextEnd) return null;
  return { nextEnd, prevEnd, start };
}

const DOC_MAIN_CHUNKS = new WeakMap<DocumentValue, ChunkedList<Descendant>>();

/** Returns the ChunkedList backing a DocumentValue's main root, creating and caching it lazily. */
export function getDocMainChunks(
  value: DocumentValue
): ChunkedList<Descendant> {
  let chunks = DOC_MAIN_CHUNKS.get(value);
  if (!chunks) {
    chunks = chunkedFromArray(value.children);
    DOC_MAIN_CHUNKS.set(value, chunks);
  }
  return chunks;
}

/** Creates an immutable DocumentValue backed by a COW ChunkedList without eager flattening. */
export function createChunkedDocValue(
  mainChunks: ChunkedList<Descendant>,
  roots?: DocumentValue['roots'],
  records?: DocumentValue['records'],
  meta?: DocumentValue['meta']
): DocumentValue {
  const doc = {} as {
    children?: readonly Descendant[];
    meta?: DocumentValue['meta'];
    records?: DocumentValue['records'];
    roots?: DocumentValue['roots'];
  };
  Object.defineProperty(doc, 'children', {
    configurable: true,
    enumerable: true,
    get() {
      return chunkedToArray(mainChunks);
    },
  });
  if (roots !== undefined) doc.roots = roots;
  if (records !== undefined) doc.records = records;
  if (meta !== undefined) doc.meta = meta;
  DOC_MAIN_CHUNKS.set(doc as DocumentValue, mainChunks);
  return doc as DocumentValue;
}
