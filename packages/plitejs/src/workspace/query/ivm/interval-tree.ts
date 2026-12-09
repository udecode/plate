import { compareCodePoints } from '../../shape-filter';
import type { IntervalQueryMode } from '../types';
import type { IvmWorkCounter } from './btree';
import type { FieldLookupResult } from './values';
import type { ZSetChange, ZSetDelta } from './zset';

type IntervalBound = number | string;

export type ExtractedInterval =
  | Readonly<{ high: number; kind: 'number'; low: number }>
  | Readonly<{ high: string; kind: 'string'; low: string }>;

const compareNumbers = (a: number, b: number): number =>
  a < b ? -1 : a > b ? 1 : 0;

/**
 * Extracts a valid `[low, high]` interval from `start` and optional `end` lookups.
 * - Rejects non-finite numbers, non-string/number bounds, mismatched types, and inverted rows (`high < low`).
 * - When `end` is omitted or explicitly `null`/absent, produces point interval `[start, start]`.
 */
const extractRowInterval = (
  startLookup: FieldLookupResult,
  endLookup: FieldLookupResult | undefined
): ExtractedInterval | null => {
  if (!startLookup.present) return null;
  const startVal = startLookup.value;

  if (typeof startVal === 'number') {
    if (!Number.isFinite(startVal)) return null;
    const low = startVal === 0 ? 0 : startVal;

    if (
      endLookup === undefined ||
      !endLookup.present ||
      endLookup.value === null
    ) {
      return { high: low, kind: 'number', low };
    }
    const endVal = endLookup.value;

    if (typeof endVal !== 'number' || !Number.isFinite(endVal)) return null;
    const high = endVal === 0 ? 0 : endVal;

    if (high < low) return null;

    return { high, kind: 'number', low };
  }

  if (typeof startVal === 'string') {
    const low = startVal;

    if (
      endLookup === undefined ||
      !endLookup.present ||
      endLookup.value === null
    ) {
      return { high: low, kind: 'string', low };
    }
    const endVal = endLookup.value;

    if (typeof endVal !== 'string') return null;
    if (compareCodePoints(endVal, low) < 0) return null;

    return { high: endVal, kind: 'string', low };
  }

  return null;
};

const boundOverlaps = <TBound extends IntervalBound>(
  low: TBound,
  high: TBound,
  rangeStart: TBound,
  rangeEnd: TBound,
  mode: IntervalQueryMode,
  cmp: (a: TBound, b: TBound) => number
): boolean => {
  if (mode === 'half-open') {
    if (cmp(rangeStart, rangeEnd) === 0) return false;
    if (cmp(low, high) === 0) {
      return cmp(low, rangeStart) >= 0 && cmp(low, rangeEnd) < 0;
    }

    return cmp(low, rangeEnd) < 0 && cmp(high, rangeStart) > 0;
  }

  return cmp(low, rangeEnd) <= 0 && cmp(high, rangeStart) >= 0;
};

/** Exact overlap predicate matching `AvlIntervalTree.queryOverlap` semantics. */
export const intervalOverlapsRange = (
  interval: ExtractedInterval,
  rangeStart: IntervalBound,
  rangeEnd: IntervalBound,
  mode: IntervalQueryMode
): boolean => {
  if (interval.kind === 'number') {
    if (typeof rangeStart !== 'number' || typeof rangeEnd !== 'number') {
      return false;
    }

    return boundOverlaps(
      interval.low,
      interval.high,
      rangeStart,
      rangeEnd,
      mode,
      compareNumbers
    );
  }

  if (typeof rangeStart !== 'string' || typeof rangeEnd !== 'string') {
    return false;
  }

  return boundOverlaps(
    interval.low,
    interval.high,
    rangeStart,
    rangeEnd,
    mode,
    compareCodePoints
  );
};

/** Stateless interval overlap check over one row's start/end field lookups. */
export const matchesIntervalRange = (
  startLookup: FieldLookupResult,
  endLookup: FieldLookupResult | undefined,
  rangeStart: IntervalBound,
  rangeEnd: IntervalBound,
  mode: IntervalQueryMode
): boolean => {
  const interval = extractRowInterval(startLookup, endLookup);

  if (interval === null) return false;

  return intervalOverlapsRange(interval, rangeStart, rangeEnd, mode);
};

interface AvlNode<TBound extends IntervalBound, TRow> {
  height: number;
  high: TBound;
  key: string;
  left: AvlNode<TBound, TRow> | null;
  low: TBound;
  maxHigh: TBound;
  right: AvlNode<TBound, TRow> | null;
  row: TRow;
}

/**
 * Pure-TS dynamic AVL Augmented Interval Tree.
 * Guarantees height <= 1.44 * log2(N), O(log N) dynamic insert/delete,
 * and O(log N + K) overlap queries with exact half-open and inclusive pruning.
 */
class AvlIntervalTree<TBound extends IntervalBound, TRow> {
  private readonly cmp: (a: TBound, b: TBound) => number;
  private nodeCount = 0;
  private root: AvlNode<TBound, TRow> | null = null;

  constructor(cmp: (a: TBound, b: TBound) => number) {
    this.cmp = cmp;
  }

  get size(): number {
    return this.nodeCount;
  }

  clear(): void {
    this.root = null;
    this.nodeCount = 0;
  }

  private compareEntries(
    lowA: TBound,
    highA: TBound,
    keyA: string,
    lowB: TBound,
    highB: TBound,
    keyB: string
  ): number {
    const cLow = this.cmp(lowA, lowB);

    if (cLow !== 0) return cLow;
    const cHigh = this.cmp(highA, highB);

    if (cHigh !== 0) return cHigh;

    return compareCodePoints(keyA, keyB);
  }

  private update(node: AvlNode<TBound, TRow>): void {
    const lh = node.left !== null ? node.left.height : 0;
    const rh = node.right !== null ? node.right.height : 0;

    node.height = (lh > rh ? lh : rh) + 1;
    let maxHigh = node.high;

    if (node.left !== null && this.cmp(node.left.maxHigh, maxHigh) > 0) {
      ({ maxHigh } = node.left);
    }
    if (node.right !== null && this.cmp(node.right.maxHigh, maxHigh) > 0) {
      ({ maxHigh } = node.right);
    }
    node.maxHigh = maxHigh;
  }

  private balanceFactor(node: AvlNode<TBound, TRow>): number {
    const lh = node.left !== null ? node.left.height : 0;
    const rh = node.right !== null ? node.right.height : 0;

    return lh - rh;
  }

  private rotateRight(y: AvlNode<TBound, TRow>): AvlNode<TBound, TRow> {
    const x = y.left;

    if (x === null) return y;

    y.left = x.right;
    x.right = y;
    this.update(y);
    this.update(x);

    return x;
  }

  private rotateLeft(x: AvlNode<TBound, TRow>): AvlNode<TBound, TRow> {
    const y = x.right;

    if (y === null) return x;

    x.right = y.left;
    y.left = x;
    this.update(x);
    this.update(y);

    return y;
  }

  private rebalance(node: AvlNode<TBound, TRow>): AvlNode<TBound, TRow> {
    this.update(node);
    const bf = this.balanceFactor(node);

    if (bf > 1) {
      if (node.left !== null && this.balanceFactor(node.left) < 0) {
        node.left = this.rotateLeft(node.left);
      }

      return this.rotateRight(node);
    }
    if (bf < -1) {
      if (node.right !== null && this.balanceFactor(node.right) > 0) {
        node.right = this.rotateRight(node.right);
      }

      return this.rotateLeft(node);
    }

    return node;
  }

  insert(low: TBound, high: TBound, key: string, row: TRow): void {
    this.root = this.insertNode(this.root, low, high, key, row);
  }

  private insertNode(
    node: AvlNode<TBound, TRow> | null,
    low: TBound,
    high: TBound,
    key: string,
    row: TRow
  ): AvlNode<TBound, TRow> {
    if (node === null) {
      this.nodeCount += 1;

      return {
        height: 1,
        high,
        key,
        left: null,
        low,
        maxHigh: high,
        right: null,
        row,
      };
    }

    const c = this.compareEntries(
      low,
      high,
      key,
      node.low,
      node.high,
      node.key
    );

    if (c === 0) {
      node.row = row;

      return node;
    }
    if (c < 0) {
      node.left = this.insertNode(node.left, low, high, key, row);
    } else {
      node.right = this.insertNode(node.right, low, high, key, row);
    }

    return this.rebalance(node);
  }

  delete(low: TBound, high: TBound, key: string): void {
    this.root = this.deleteNode(this.root, low, high, key);
  }

  private extractMin(node: AvlNode<TBound, TRow>): Readonly<{
    min: AvlNode<TBound, TRow>;
    nextRoot: AvlNode<TBound, TRow> | null;
  }> {
    if (node.left === null) {
      return { min: node, nextRoot: node.right };
    }
    const res = this.extractMin(node.left);

    node.left = res.nextRoot;

    return { min: res.min, nextRoot: this.rebalance(node) };
  }

  private deleteNode(
    node: AvlNode<TBound, TRow> | null,
    low: TBound,
    high: TBound,
    key: string
  ): AvlNode<TBound, TRow> | null {
    if (node === null) return null;

    const c = this.compareEntries(
      low,
      high,
      key,
      node.low,
      node.high,
      node.key
    );

    if (c < 0) {
      node.left = this.deleteNode(node.left, low, high, key);

      return this.rebalance(node);
    }
    if (c > 0) {
      node.right = this.deleteNode(node.right, low, high, key);

      return this.rebalance(node);
    }

    this.nodeCount -= 1;
    if (node.left === null) return node.right;
    if (node.right === null) return node.left;

    const { min, nextRoot } = this.extractMin(node.right);

    min.left = node.left;
    min.right = nextRoot;

    return this.rebalance(min);
  }

  queryOverlap(
    start: TBound,
    end: TBound,
    mode: IntervalQueryMode,
    out: Array<Readonly<{ key: string; row: TRow }>>,
    counter?: IvmWorkCounter
  ): void {
    if (this.root === null) return;
    if (mode === 'half-open' && this.cmp(start, end) === 0) return;

    const stack: Array<AvlNode<TBound, TRow>> = [this.root];

    while (stack.length > 0) {
      const node = stack.pop();

      if (node === undefined) break;

      if (counter !== undefined) {
        counter.intervalProbes += 1;
      }

      // Right subtree: prune on `node.low >= end` (half-open) or `node.low > end` (inclusive).
      if (node.right !== null) {
        const lowVsEnd = this.cmp(node.low, end);
        const canDescendRight =
          mode === 'half-open' ? lowVsEnd < 0 : lowVsEnd <= 0;

        if (canDescendRight) {
          stack.push(node.right);
        }
      }

      if (boundOverlaps(node.low, node.high, start, end, mode, this.cmp)) {
        out.push({ key: node.key, row: node.row });
      }

      // Left subtree: prune ONLY on strict `left.maxHigh < start` in BOTH modes
      // so point intervals `[t, t]` at `range.start` are never dropped.
      if (node.left !== null && this.cmp(node.left.maxHigh, start) >= 0) {
        stack.push(node.left);
      }
    }
  }
}

type StoredInterval<TRow> = Readonly<{
  interval: ExtractedInterval;
  row: TRow;
}>;

/** Partitioned dynamic AVL interval index (`numberTree` + `stringTree`) shared by `LiveViewHost`. */
export interface IntervalIndex<TRow> {
  applyDelta: (delta: ZSetDelta<TRow>) => void;
  clear: () => void;
  delete: (key: string) => void;
  queryOverlap: (
    start: IntervalBound,
    end: IntervalBound,
    mode: IntervalQueryMode,
    counter?: IvmWorkCounter
  ) => ReadonlyArray<Readonly<{ key: string; row: TRow }>>;
  queryOverlapDelta: (
    start: IntervalBound,
    end: IntervalBound,
    mode: IntervalQueryMode,
    counter?: IvmWorkCounter
  ) => ZSetDelta<TRow>;
  size: () => number;
  upsert: (key: string, row: TRow) => void;
}

export const createIntervalIndex = <TRow>(
  readStart: (row: TRow) => FieldLookupResult,
  readEnd: ((row: TRow) => FieldLookupResult) | undefined
): IntervalIndex<TRow> => {
  const numberTree = new AvlIntervalTree<number, TRow>(compareNumbers);
  const stringTree = new AvlIntervalTree<string, TRow>(compareCodePoints);
  const byKey = new Map<string, StoredInterval<TRow>>();

  const removeStored = (key: string, stored: StoredInterval<TRow>): void => {
    if (stored.interval.kind === 'number') {
      numberTree.delete(stored.interval.low, stored.interval.high, key);
    } else {
      stringTree.delete(stored.interval.low, stored.interval.high, key);
    }
  };

  const deleteKey = (key: string): void => {
    const existing = byKey.get(key);

    if (existing === undefined) return;
    byKey.delete(key);
    removeStored(key, existing);
  };

  const upsertKey = (key: string, row: TRow): void => {
    const existing = byKey.get(key);

    if (existing !== undefined) {
      byKey.delete(key);
      removeStored(key, existing);
    }

    const startLookup = readStart(row);
    const endLookup = readEnd !== undefined ? readEnd(row) : undefined;
    const interval = extractRowInterval(startLookup, endLookup);

    if (interval === null) return;

    byKey.set(key, { interval, row });
    if (interval.kind === 'number') {
      numberTree.insert(interval.low, interval.high, key, row);
    } else {
      stringTree.insert(interval.low, interval.high, key, row);
    }
  };

  const queryOverlap = (
    start: IntervalBound,
    end: IntervalBound,
    mode: IntervalQueryMode,
    counter?: IvmWorkCounter
  ): ReadonlyArray<Readonly<{ key: string; row: TRow }>> => {
    const out: Array<Readonly<{ key: string; row: TRow }>> = [];

    if (typeof start === 'number' && typeof end === 'number') {
      numberTree.queryOverlap(start, end, mode, out, counter);
    } else if (typeof start === 'string' && typeof end === 'string') {
      stringTree.queryOverlap(start, end, mode, out, counter);
    }

    return out;
  };

  return {
    applyDelta: (delta) => {
      for (const change of delta) {
        if (change.weight < 0) {
          deleteKey(change.key);
        }
      }
      for (const change of delta) {
        if (change.weight > 0) {
          upsertKey(change.key, change.row);
        }
      }
    },
    clear: () => {
      numberTree.clear();
      stringTree.clear();
      byKey.clear();
    },
    delete: deleteKey,
    queryOverlap,
    queryOverlapDelta: (start, end, mode, counter) => {
      const matches = queryOverlap(start, end, mode, counter);
      const out: Array<ZSetChange<TRow>> = [];

      for (const entry of matches) {
        out.push({ key: entry.key, row: entry.row, weight: 1 });
      }

      return out;
    },
    size: () => byKey.size,
    upsert: upsertKey,
  };
};
