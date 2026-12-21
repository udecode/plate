import { countWork } from './ports';
import type { Descendant, DocumentValue } from './types';

const CHUNK_TARGET = 64;
const CHUNK_MAX = 128;
const EMPTY_ARRAY: readonly never[] =
  /*#__PURE__*/
  Object.freeze([]);

/** Multi-dimensional SumTree summary tuple per chunk (blocks, utf16, bytes). */
export interface ChunkSummary {
  readonly blocks: number;
  readonly bytes: number;
  readonly utf16: number;
}

/** Structural-sharing COW chunked list for O(log N) root-block edits and diffs. */
export interface ChunkedList<T> {
  readonly chunks: ReadonlyArray<readonly T[]>;
  flatCache?: readonly T[];
  readonly length: number;
  readonly offsets: readonly number[];
  summaryCache?: {
    readonly prefixUtf16: Int32Array;
    readonly total: ChunkSummary;
  };
}

/** Measures total UTF-16 code units and UTF-8 byte length across a node subtree. */
export function measureNodeUtf16AndBytes(
  node: unknown
): readonly [number, number] {
  if (!node || typeof node !== 'object') return [0, 0];
  const rec = node as {
    readonly children?: readonly unknown[];
    readonly text?: string;
  };
  if (typeof rec.text === 'string') {
    let bytes = 0;
    const s = rec.text;
    for (let i = 0; i < s.length; i += 1) {
      const c = s.charCodeAt(i);
      if (
        c >= 0xd8_00 &&
        c <= 0xdb_ff &&
        i + 1 < s.length &&
        s.charCodeAt(i + 1) >= 0xdc_00 &&
        s.charCodeAt(i + 1) <= 0xdf_ff
      ) {
        bytes += 4;
        i += 1;
      } else {
        bytes += c < 0x80 ? 1 : c < 0x8_00 ? 2 : 3;
      }
    }
    return [s.length, bytes];
  }
  if (Array.isArray(rec.children)) {
    let utf16 = 0;
    let bytes = 0;
    for (const child of rec.children) {
      const [u, b] = measureNodeUtf16AndBytes(child);
      utf16 += u;
      bytes += b;
    }
    return [utf16, bytes];
  }
  return [0, 0];
}

const CHUNK_METRICS_CACHE =
  /*#__PURE__*/
  new WeakMap<readonly unknown[], readonly [number, number]>();

function getChunkMetrics<T>(chunk: readonly T[]): readonly [number, number] {
  const cached = CHUNK_METRICS_CACHE.get(chunk);
  if (cached) return cached;
  let utf16 = 0;
  let bytes = 0;
  for (const item of chunk) {
    const [u, b] = measureNodeUtf16AndBytes(item);
    utf16 += u;
    bytes += b;
  }
  const res = [utf16, bytes] as const;
  CHUNK_METRICS_CACHE.set(chunk, res);
  return res;
}

/** Returns cached copy-on-write multi-dimensional summary (blocks, utf16, bytes) for a ChunkedList. */
export function chunkedSummary<T>(list: ChunkedList<T>): ChunkSummary {
  if (list.summaryCache) return list.summaryCache.total;
  const n = list.chunks.length;
  const prefixUtf16 = new Int32Array(n + 1);
  let totalUtf16 = 0;
  let totalBytes = 0;
  for (let i = 0; i < n; i += 1) {
    const [u, b] = getChunkMetrics(list.chunks[i]);
    totalUtf16 += u;
    totalBytes += b;
    prefixUtf16[i + 1] = totalUtf16;
  }
  const total: ChunkSummary = {
    blocks: list.length,
    bytes: totalBytes,
    utf16: totalUtf16,
  };
  list.summaryCache = { prefixUtf16, total };
  return total;
}

/** Locates the chunk index containing `utf16Offset` in O(log(N/64)) via prefix sums. */
export function locateChunkByUtf16<T>(
  list: ChunkedList<T>,
  utf16Offset: number
): { readonly chunkIndex: number; readonly chunkStartUtf16: number } {
  const total = chunkedSummary(list);
  const prefix = list.summaryCache?.prefixUtf16;
  const n = list.chunks.length;
  if (!prefix || n === 0 || utf16Offset <= 0) {
    return { chunkIndex: 0, chunkStartUtf16: 0 };
  }
  if (utf16Offset >= total.utf16) {
    const last = n - 1;
    return { chunkIndex: last, chunkStartUtf16: prefix[last] ?? 0 };
  }
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (prefix[mid + 1] > utf16Offset) hi = mid;
    else lo = mid + 1;
  }
  return { chunkIndex: lo, chunkStartUtf16: prefix[lo] ?? 0 };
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
  const chunks: Array<readonly T[]> = [];
  const offsets: number[] = [];
  pushChunked(chunks, items, offsets);
  return { chunks, flatCache: items, length: len, offsets };
}

function copyItems<T>(size: number, chunks: ReadonlyArray<readonly T[]>): T[] {
  const out = new Array<T>(size);
  let index = 0;
  for (const chunk of chunks) {
    for (const item of chunk) {
      out[index] = item;
      index += 1;
    }
  }
  return out;
}

/** Materializes and caches a flat array view of a ChunkedList on demand. */
export function chunkedToArray<T>(list: ChunkedList<T>): readonly T[] {
  if (list.flatCache !== undefined) return list.flatCache;
  if (list.length === 0) list.flatCache = EMPTY_ARRAY;
  else if (list.chunks.length === 1) list.flatCache = list.chunks[0];
  else {
    countWork('sequence.copy', list.length);
    list.flatCache = copyItems(list.length, list.chunks);
  }
  return list.flatCache;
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
  countWork('sequence.copy', oldChunk.length + list.chunks.length);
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

function pushChunked<T>(
  out: Array<readonly T[]>,
  items: readonly T[],
  offsets?: number[]
): void {
  if (items.length === 0) return;
  if (items.length <= CHUNK_MAX) {
    offsets?.push(0);
    out.push(items);
    return;
  }
  for (let i = 0; i < items.length; i += CHUNK_TARGET) {
    offsets?.push(i);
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
  if (nextLen === 0) return chunkedFromArray(EMPTY_ARRAY);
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

  const copied = leftPart.length + insert.length + rightPart.length;
  const midItems = copyItems(copied, [leftPart, insert, rightPart]);
  const nextChunks = list.chunks.slice(0, startCi);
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

  countWork('sequence.copy', copied + nextChunks.length);
  return {
    chunks: nextChunks,
    length: nextLen,
    offsets: buildOffsets(nextChunks),
  };
}

const childReaders =
  /*#__PURE__*/
  new WeakSet<() => readonly Descendant[]>();
/** Mark a lazy children getter so snapshots can reuse it without reading the nodes. */
export function snapshotReader(read: () => readonly Descendant[]) {
  childReaders.add(read);
  return read;
}
/** Identify a children getter registered with `snapshotReader`. */
export function isSnapshotReader(get: PropertyDescriptor['get']) {
  return !!get && childReaders.has(get);
}

const ownedSequences =
  /*#__PURE__*/
  new WeakSet<readonly Descendant[]>();
/** Check whether the editor owns this sequence of descendants. */
export const isOwnedSequence = (nodes: readonly Descendant[]) =>
  ownedSequences.has(nodes);

const rootChunks =
  /*#__PURE__*/
  new WeakMap<readonly Descendant[], ChunkedList<Descendant>>();

/** Index a named root once and reuse untouched chunks across edits. */
export function getRootChunks(nodes: readonly Descendant[]) {
  let chunks = rootChunks.get(nodes);
  if (!chunks) {
    chunks = chunkedFromArray(nodes);
    rootChunks.set(nodes, chunks);
  }
  return chunks;
}

/** Expose indexed reads without flattening every sibling on a point edit. */
export function readChunkedRoot(
  list: ChunkedList<Descendant>
): readonly Descendant[] {
  if (list.chunks.length <= 1) return chunkedToArray(list);
  const target: Descendant[] = [];
  target.length = list.length;
  const isIndex = (key: PropertyKey) =>
    typeof key === 'string' &&
    Number.isInteger(+key) &&
    +key >= 0 &&
    +key < list.length &&
    String(+key) === key;
  const nodes = new Proxy(target, {
    get: (a, key, receiver) =>
      isIndex(key)
        ? chunkedGet(list, Number(key))
        : Reflect.get(a, key, receiver),
    has: (a, key) => isIndex(key) || Reflect.has(a, key),
    ownKeys: () => [
      ...Array.from({ length: list.length }, (_, i) => String(i)),
      'length',
    ],
    getOwnPropertyDescriptor: (a, key) =>
      isIndex(key)
        ? {
            configurable: true,
            enumerable: true,
            value: chunkedGet(list, Number(key)),
          }
        : Reflect.getOwnPropertyDescriptor(a, key),
    set: () => false,
    deleteProperty: () => false,
  });
  rootChunks.set(nodes, list);
  return nodes;
}

const snapshots =
  /*#__PURE__*/
  new WeakMap<DocumentValue, DocumentValue>();

/** Materialize named sequences only when a consumer reads the snapshot's roots. */
export function snapshotDocument(value: DocumentValue): DocumentValue {
  if (!value.roots) return value;
  const cached = snapshots.get(value);
  if (cached) return cached;
  const entries = Object.entries(value.roots).filter(
    ([, nodes]) =>
      rootChunks.get(nodes)?.flatCache !== nodes && rootChunks.has(nodes)
  );
  if (!entries.length) return value;
  const roots = { ...value.roots };
  for (const [name, nodes] of entries) {
    Object.defineProperty(roots, name, {
      enumerable: true,
      get: () => chunkedToArray(getRootChunks(nodes)),
    });
  }
  const doc = Object.defineProperties(
    {},
    Object.getOwnPropertyDescriptors(value)
  ) as DocumentValue;
  Object.defineProperty(doc, 'roots', { value: roots, enumerable: true });
  snapshots.set(value, doc);
  snapshots.set(doc, doc);
  return doc;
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

  let start = prev.offsets[prefixChunks] ?? prev.length;
  let prevEnd = prev.offsets[pc.length - suffixChunks] ?? prev.length;
  let nextEnd = next.offsets[nc.length - suffixChunks] ?? next.length;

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

const DOC_MAIN_CHUNKS =
  /*#__PURE__*/
  new WeakMap<DocumentValue, ChunkedList<Descendant>>();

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
    get: snapshotReader(() => {
      const nodes = chunkedToArray(mainChunks);
      ownedSequences.add(nodes);
      return nodes;
    }),
  });
  if (roots !== undefined) doc.roots = roots;
  if (records !== undefined) doc.records = records;
  if (meta !== undefined) doc.meta = meta;
  DOC_MAIN_CHUNKS.set(doc as DocumentValue, mainChunks);
  return doc as DocumentValue;
}
