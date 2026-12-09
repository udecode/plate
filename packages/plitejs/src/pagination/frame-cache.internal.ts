import type { Descendant, Element, Text } from '..';
import {
  createS3FifoCache,
  getActiveTelemetrySink,
  TELEMETRY_WORK_COUNTER_INDEX,
} from '../telemetry/internal';
import type { TableRowCellSpan } from './page-slicer.internal';

/**
 * Internal Typst `comemo`-style intrinsic block layout cache keyed by
 * `(blockHash, styleHash, exactContentWidthPx)`.
 *
 * Stores ONLY block-intrinsic geometry (`naturalHeight`, `marginTop`,
 * `marginBottom`, `flowFlags`, and ordinal-indexed `tableRowMetrics`) so cache
 * hits never leak pairwise `collapsedMarginTop` or instance-bound `NodeKey`s
 * across different neighbors or table instances.
 */

export type PaginationFrameCacheKey = Readonly<{
  blockHash: string;
  contentWidthPx: number;
  styleHash: string;
}>;

export type CachedTableRowMetrics = Readonly<{
  firstRowOffset: number;
  rowHeights: readonly number[];
  rowSpans: ReadonlyArray<readonly TableRowCellSpan[]>;
}>;

export type PaginationFrameCacheEntry = Readonly<{
  flowFlags: number;
  marginBottom: number;
  marginTop: number;
  naturalHeight: number;
  tableRowMetrics?: CachedTableRowMetrics;
}>;

export type PaginationFrameCache = Readonly<{
  clear: () => void;
  evictBytes: (targetBytes: number) => number;
  get: (key: PaginationFrameCacheKey) => PaginationFrameCacheEntry | undefined;
  readonly hits: number;
  readonly misses: number;
  set: (key: PaginationFrameCacheKey, entry: PaginationFrameCacheEntry) => void;
  readonly size: number;
  readonly usedBytes: number;
}>;

const DEFAULT_MAX_ENTRIES = 16_384;
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
const IGNORED_NODE_PROPS = new Set(['id']);

// Dual 32-bit FNV-1a streaming hash (64-bit hex digest) for low-collision structural block keys.
type HashState = { h1: number; h2: number };

const createHashState = (): HashState => ({
  h1: 0x81_1c_9d_c5,
  h2: 0x05_0c_5d_1f,
});

const feedInt = (state: HashState, value: number) => {
  state.h1 = Math.imul(state.h1 ^ (value & 0xff_ff), 0x01_00_01_93) >>> 0;
  state.h2 =
    Math.imul(state.h2 ^ ((value >>> 16) & 0xff_ff), 0x01_00_01_93) >>> 0;
};

const feedString = (state: HashState, text: string) => {
  feedInt(state, text.length);
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);

    state.h1 = Math.imul(state.h1 ^ code, 0x01_00_01_93) >>> 0;
    state.h2 = Math.imul(state.h2 ^ (code ^ (i & 0xff)), 0x85_eb_ca_6b) >>> 0;
  }
};

const feedValue = (state: HashState, value: unknown): void => {
  if (value === null) {
    feedInt(state, 1);
    return;
  }
  if (value === undefined) {
    feedInt(state, 2);
    return;
  }

  const kind = typeof value;

  if (kind === 'string') {
    feedInt(state, 3);
    feedString(state, value as string);
    return;
  }
  if (typeof value === 'number') {
    feedInt(state, 4);
    feedString(state, Number.isNaN(value) ? 'NaN' : String(value));
    return;
  }
  if (kind === 'boolean') {
    feedInt(state, value ? 5 : 6);
    return;
  }
  if (Array.isArray(value)) {
    feedInt(state, 7);
    feedInt(state, value.length);
    for (const item of value) {
      feedValue(state, item);
    }
    return;
  }
  if (kind === 'object') {
    feedInt(state, 8);
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();

    feedInt(state, keys.length);
    for (const prop of keys) {
      if (IGNORED_NODE_PROPS.has(prop)) continue;
      feedString(state, prop);
      feedValue(state, record[prop]);
    }
    return;
  }

  feedInt(state, 9);
};

const hashDescendant = (state: HashState, node: Descendant): void => {
  if ('text' in node && typeof (node as Text).text === 'string') {
    feedInt(state, 10);
    const record = node as unknown as Record<string, unknown>;
    const keys = Object.keys(record).sort();

    for (const prop of keys) {
      if (IGNORED_NODE_PROPS.has(prop)) continue;
      feedString(state, prop);
      feedValue(state, record[prop]);
    }
    return;
  }

  const element = node as Element;

  feedInt(state, 11);
  const record = element as unknown as Record<string, unknown>;
  const keys = Object.keys(record).sort();

  for (const prop of keys) {
    if (prop === 'children' || IGNORED_NODE_PROPS.has(prop)) continue;
    feedString(state, prop);
    feedValue(state, record[prop]);
  }

  const { children } = element;

  feedInt(state, 12);
  feedInt(state, children.length);
  for (const child of children) {
    hashDescendant(state, child);
  }
};

/**
 * Compute a deterministic structural layout hash for one top-level block node.
 * Excludes transient node `id` so identical blocks share cache entries while
 * hashing all layout-affecting props, marks, text, and child subtrees.
 */
export const hashLayoutBlock = (node: Element): string => {
  const state = createHashState();

  hashDescendant(state, node);

  return `${state.h1.toString(36)}-${state.h2.toString(36)}`;
};

/**
 * Standard CSS vertical margin collapsing between two adjacent flow blocks.
 */
export const collapseVerticalMargins = (
  prevMarginBottom: number,
  nextMarginTop: number
): number => {
  if (prevMarginBottom >= 0 && nextMarginTop >= 0) {
    return Math.max(prevMarginBottom, nextMarginTop);
  }
  if (prevMarginBottom < 0 && nextMarginTop < 0) {
    return Math.min(prevMarginBottom, nextMarginTop);
  }

  return prevMarginBottom + nextMarginTop;
};

const formatCacheKey = (key: PaginationFrameCacheKey): string =>
  `${key.blockHash}|${key.styleHash}|${Math.round(key.contentWidthPx * 100)}`;

const estimateFrameEntryBytes = (
  entry: PaginationFrameCacheEntry,
  key: string
): number => {
  let bytes = 128 + key.length * 2;

  if (entry.tableRowMetrics) {
    bytes += 64 + entry.tableRowMetrics.rowHeights.length * 16;
    for (const row of entry.tableRowMetrics.rowSpans) {
      bytes += 32 + row.length * 32;
    }
  }

  return bytes;
};

export const createPaginationFrameCache = (
  options?: Readonly<{ maxBytes?: number; maxEntries?: number }>
): PaginationFrameCache => {
  const maxEntries = options?.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_BYTES;

  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new RangeError('maxEntries must be a positive integer.');
  }
  if (!Number.isFinite(maxBytes) || maxBytes < 1) {
    throw new RangeError('maxBytes must be a positive finite number.');
  }

  const cache = createS3FifoCache<PaginationFrameCacheEntry>({
    maxBytes,
    maxEntries,
    sizeOf: estimateFrameEntryBytes,
  });

  return {
    clear: () => {
      cache.clear();
    },
    evictBytes: (targetBytes: number) => cache.evictBytes(targetBytes),
    get: (key) => {
      const composite = formatCacheKey(key);
      const found = cache.get(composite);
      const sink = getActiveTelemetrySink();

      if (sink !== null) {
        sink.countWorkByIndex(
          found === undefined
            ? TELEMETRY_WORK_COUNTER_INDEX.paginationCacheMisses
            : TELEMETRY_WORK_COUNTER_INDEX.paginationCacheHits,
          1
        );
      }

      return found;
    },
    get hits() {
      return cache.hits;
    },
    get misses() {
      return cache.misses;
    },
    set: (key, entry) => {
      const composite = formatCacheKey(key);

      cache.set(composite, Object.freeze({ ...entry }));
    },
    get size() {
      return cache.size;
    },
    get usedBytes() {
      return cache.totalBytes;
    },
  };
};
