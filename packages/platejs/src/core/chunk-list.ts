import { getOrInit, isString } from './plugin-utils';
import { CountOrderTree, createCountOrderTree } from './storage/count-tree';
import type { Descendant, DocumentValue } from './types';

export {
  type ChunkDiffRange,
  type ChunkDiffSpan,
  chunkedSummary,
  diffArraySpans,
  diffChunkedLists,
  diffChunkedListSpans,
  locateChunkByUtf16,
  measureNodeUtf16AndBytes,
} from './storage/chunk-diff';

/** Multi-dimensional SumTree summary tuple per chunk (blocks, utf16, bytes). */
export interface ChunkSummary {
  readonly blocks: number;
  readonly bytes: number;
  readonly utf16: number;
}

/** Structural-sharing COW chunked list backed by persistent 32-way `OrderTree`. */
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

const asTree = <T>(list: ChunkedList<T>): CountOrderTree<T> =>
  list instanceof CountOrderTree
    ? list
    : createCountOrderTree<T>(list.flatCache ?? list.chunks.flat());

/** Builds a ChunkedList from a flat array without mutating the source. */
export function chunkedFromArray<T>(items: readonly T[]) {
  return createCountOrderTree(items);
}
/** Materializes and caches a flat array view of a ChunkedList on demand. */
export const chunkedToArray = <T>(list: ChunkedList<T>): readonly T[] =>
  asTree(list).toArray();
/** Reads an element at `index` in O(log(N/64)) without flattening. */
export const chunkedGet = <T>(list: ChunkedList<T>, i: number): T | undefined =>
  asTree(list).at(i);
/** Returns a new ChunkedList with element at `index` replaced in O(1) chunk copy. */
export const chunkedSet = <T>(list: ChunkedList<T>, i: number, v: T) =>
  asTree(list).set(i, v);
/** Splices `deleteCount` items at `index` and inserts `insert` while sharing untouched chunks. */
export const chunkedSplice = <T>(
  list: ChunkedList<T>,
  i: number,
  del: number,
  ins: readonly T[]
) => asTree(list).replace(i, del, ins);

const childReaders =
  /*#__PURE__*/
  new WeakSet<() => readonly Descendant[]>();
/** Mark a lazy children getter so snapshots can reuse it without reading the nodes. */
export function snapshotReader(read: () => readonly Descendant[]) {
  childReaders.add(read);
  return read;
}
/** Identify a children getter registered with `snapshotReader`. */
export const isSnapshotReader = (get: PropertyDescriptor['get']) =>
  Boolean(get && childReaders.has(get));

const ownedSequences =
  /*#__PURE__*/
  new WeakSet<readonly Descendant[]>();
/** Check whether the editor owns this sequence of descendants. */
export const isOwnedSequence = (nodes: readonly Descendant[]) =>
  ownedSequences.has(nodes);

const rootChunks =
  /*#__PURE__*/
  new WeakMap<readonly Descendant[], CountOrderTree<Descendant>>();
/** Index a named root once and reuse untouched chunks across edits. */
export const getRootChunks = (
  nodes: readonly Descendant[]
): CountOrderTree<Descendant> =>
  getOrInit(rootChunks, nodes, () => createCountOrderTree(nodes));

/** Expose indexed reads without flattening every sibling on a point edit. */
export function readChunkedRoot(
  list: ChunkedList<Descendant>
): readonly Descendant[] {
  const tree = asTree(list);
  if (tree.root.height === 0) return tree.toArray();
  if (tree.proxyCache) return tree.proxyCache;
  const len = tree.length;
  const target: Descendant[] = [];
  target.length = len;
  const idx = (k: PropertyKey) =>
    isString(k) && +k >= 0 && +k < len && String(+k | 0) === k ? +k : -1;
  const nodes = new Proxy(target, {
    deleteProperty: () => false,
    get: (a, k, r) => {
      if (k === Symbol.iterator) {
        return function* get() {
          for (let i = 0; i < len; i += 1) {
            const item = tree.at(i);
            if (item !== undefined) yield item;
          }
        };
      }
      const i = idx(k);
      return i >= 0 ? tree.at(i) : Reflect.get(a, k, r);
    },
    getOwnPropertyDescriptor: (a, k) => {
      const i = idx(k);
      return i >= 0
        ? { configurable: true, enumerable: true, value: tree.at(i) }
        : Reflect.getOwnPropertyDescriptor(a, k);
    },
    has: (a, k) => idx(k) >= 0 || Reflect.has(a, k),
    ownKeys: () =>
      Array.from({ length: len + 1 }, (_, i) =>
        i < len ? String(i) : 'length'
      ),
    set: () => false,
  });
  rootChunks.set(nodes, tree);
  return (tree.proxyCache = nodes);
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
    ([, n]) => rootChunks.get(n)?.flatCache !== n && rootChunks.has(n)
  );
  if (!entries.length) return value;
  const roots = { ...value.roots };
  for (const [name, n] of entries) {
    Object.defineProperty(roots, name, {
      enumerable: true,
      get: () => getRootChunks(n).toArray(),
    });
  }
  const doc = Object.defineProperties(
    {},
    Object.getOwnPropertyDescriptors(value)
  ) as DocumentValue;
  Object.defineProperty(doc, 'roots', { enumerable: true, value: roots });
  snapshots.set(value, doc);
  snapshots.set(doc, doc);
  return doc;
}

const DOC_MAIN =
  /*#__PURE__*/
  new WeakMap<DocumentValue, CountOrderTree<Descendant>>();
/** Returns the ChunkedList backing a DocumentValue's main root, creating and caching it lazily. */
export const getDocMainChunks = (
  value: DocumentValue
): CountOrderTree<Descendant> =>
  getOrInit(DOC_MAIN, value, () => createCountOrderTree(value.children));

/** Creates an immutable DocumentValue backed by a COW ChunkedList without eager flattening. */
export function createChunkedDocValue(
  mainChunks: ChunkedList<Descendant>,
  roots?: DocumentValue['roots'],
  records?: DocumentValue['records'],
  meta?: DocumentValue['meta']
): DocumentValue {
  const tree = asTree(mainChunks);
  const doc: Record<string, unknown> = {};
  Object.defineProperty(doc, 'children', {
    configurable: true,
    enumerable: true,
    get: snapshotReader(() => {
      const n = chunkedToArray(mainChunks);
      ownedSequences.add(n);
      return n;
    }),
  });
  if (roots !== undefined) doc.roots = roots;
  if (records !== undefined) doc.records = records;
  if (meta !== undefined) doc.meta = meta;
  DOC_MAIN.set(doc as unknown as DocumentValue, tree);
  return doc as unknown as DocumentValue;
}
