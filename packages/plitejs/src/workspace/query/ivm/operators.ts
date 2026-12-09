import type { EditorJsonValue } from '../../../interfaces/json';
import { compareCodePoints } from '../../shape-filter';
import { type IvmWorkCounter, OrderStatBTree } from './btree';
import {
  encodeCompoundKey,
  encodeJoinScalarKey,
  jsonDeepEqual,
} from './values';
import { coalesceZSetDelta, type ZSetChange, type ZSetDelta } from './zset';

export type IvmOperator<TIn, TOut> = Readonly<{
  reset: () => void;
  step: (delta: ZSetDelta<TIn>) => ZSetDelta<TOut>;
}>;

/** Stateless O(|delta|) Z-set filter operator. */
export const createIvmFilter = <TRow>(
  predicate: (row: TRow) => boolean
): IvmOperator<TRow, TRow> => ({
  reset: () => {},
  step: (delta) => {
    if (delta.length === 0) return [];
    const out: Array<ZSetChange<TRow>> = [];

    for (const change of delta) {
      if (change.weight !== 0 && predicate(change.row)) {
        out.push(change);
      }
    }

    return out;
  },
});

// --- Stateful Hash Join (Inner & Left Outer, Scalar & Multi-Key Array FKs) ---

type IvmHashJoinOptions<TLeft, TRight, TOut> = Readonly<{
  combine: (left: TLeft, right: TRight | null, outputKey: string) => TOut;
  counter?: IvmWorkCounter;
  kind?: 'inner' | 'left';
  leftKey: (
    row: TLeft
  ) => EditorJsonValue | readonly EditorJsonValue[] | undefined;
  leftMulti?: boolean;
  rightKey: (row: TRight) => EditorJsonValue | undefined;
}>;

export type IvmHashJoinOperator<TLeft, TRight, TOut> = Readonly<{
  reset: () => void;
  step: (
    leftDelta: ZSetDelta<TLeft>,
    rightDelta: ZSetDelta<TRight>
  ) => ZSetDelta<TOut>;
}>;

const extractLeftJoinKeys = (
  raw: EditorJsonValue | readonly EditorJsonValue[] | undefined,
  leftMulti: boolean
): readonly string[] => {
  if (leftMulti) {
    if (!Array.isArray(raw)) {
      const single = encodeJoinScalarKey(raw);

      return single === null ? [] : [single];
    }
    const unique = new Set<string>();

    for (const item of raw) {
      const encoded = encodeJoinScalarKey(item);

      if (encoded !== null) {
        unique.add(encoded);
      }
    }

    return [...unique];
  }
  const encoded = encodeJoinScalarKey(raw);

  return encoded === null ? [] : [encoded];
};

const addIndexEntry = (
  map: Map<string, Set<string>>,
  joinKey: string,
  rowKey: string
): void => {
  let set = map.get(joinKey);

  if (set === undefined) {
    set = new Set();
    map.set(joinKey, set);
  }
  set.add(rowKey);
};

const removeIndexEntry = (
  map: Map<string, Set<string>>,
  joinKey: string,
  rowKey: string
): void => {
  const set = map.get(joinKey);

  if (set === undefined) return;
  set.delete(rowKey);
  if (set.size === 0) {
    map.delete(joinKey);
  }
};

/**
 * Stateful incremental equijoin supporting `'inner'` and `'left'` outer joins,
 * scalar or deduplicated multi-key (`leftMulti`) FKs, and simultaneous `(dL, dR)` batches.
 */
export const createIvmHashJoin = <TLeft, TRight, TOut>(
  options: IvmHashJoinOptions<TLeft, TRight, TOut>
): IvmHashJoinOperator<TLeft, TRight, TOut> => {
  const { counter, kind = 'inner', leftMulti = false } = options;

  const leftRows = new Map<string, TLeft>();
  const leftJoinKeysByRow = new Map<string, readonly string[]>();
  const leftByJoinKey = new Map<string, Set<string>>();
  const leftMatchCount = new Map<string, number>();

  const rightRows = new Map<string, TRight>();
  const rightJoinKeyByRow = new Map<string, string | null>();
  const rightByJoinKey = new Map<string, Set<string>>();

  const emitPair = (
    out: Array<ZSetChange<TOut>>,
    leftKey: string,
    leftRow: TLeft,
    rightKey: string | null,
    rightRow: TRight | null,
    weight: number
  ): void => {
    const outputKey = encodeCompoundKey([leftKey, rightKey]);

    out.push({
      key: outputKey,
      row: options.combine(leftRow, rightRow, outputKey),
      weight,
    });
  };

  return {
    reset: () => {
      leftRows.clear();
      leftJoinKeysByRow.clear();
      leftByJoinKey.clear();
      leftMatchCount.clear();
      rightRows.clear();
      rightJoinKeyByRow.clear();
      rightByJoinKey.clear();
    },

    step: (leftDelta, rightDelta) => {
      if (leftDelta.length === 0 && rightDelta.length === 0) return [];
      const rawOut: Array<ZSetChange<TOut>> = [];

      // Phase 1: Left retractions against R_prev.
      for (const change of leftDelta) {
        if (change.weight >= 0) continue;
        const storedLeft = leftRows.get(change.key);

        if (storedLeft === undefined) continue;
        const jks = leftJoinKeysByRow.get(change.key) ?? [];

        leftRows.delete(change.key);
        leftJoinKeysByRow.delete(change.key);

        let matched = 0;

        for (const jk of jks) {
          removeIndexEntry(leftByJoinKey, jk, change.key);
          const rightKeys = rightByJoinKey.get(jk);

          if (rightKeys === undefined) continue;
          for (const rk of rightKeys) {
            if (counter !== undefined) counter.joinProbes += 1;
            const rRow = rightRows.get(rk);

            if (rRow !== undefined) {
              matched += 1;
              emitPair(rawOut, change.key, storedLeft, rk, rRow, -1);
            }
          }
        }

        if (kind === 'left') {
          leftMatchCount.delete(change.key);
          if (matched === 0) {
            emitPair(rawOut, change.key, storedLeft, null, null, -1);
          }
        }
      }

      // Phase 2: Left insertions against R_prev.
      for (const change of leftDelta) {
        if (change.weight <= 0) continue;
        const jks = extractLeftJoinKeys(options.leftKey(change.row), leftMulti);

        leftRows.set(change.key, change.row);
        leftJoinKeysByRow.set(change.key, jks);

        let matched = 0;

        for (const jk of jks) {
          addIndexEntry(leftByJoinKey, jk, change.key);
          const rightKeys = rightByJoinKey.get(jk);

          if (rightKeys === undefined) continue;
          for (const rk of rightKeys) {
            if (counter !== undefined) counter.joinProbes += 1;
            const rRow = rightRows.get(rk);

            if (rRow !== undefined) {
              matched += 1;
              emitPair(rawOut, change.key, change.row, rk, rRow, 1);
            }
          }
        }

        if (kind === 'left') {
          leftMatchCount.set(change.key, matched);
          if (matched === 0) {
            emitPair(rawOut, change.key, change.row, null, null, 1);
          }
        }
      }

      // Phase 3: Right retractions against L_next.
      for (const change of rightDelta) {
        if (change.weight >= 0) continue;
        const storedRight = rightRows.get(change.key);

        if (storedRight === undefined) continue;
        const jk = rightJoinKeyByRow.get(change.key) ?? null;

        rightRows.delete(change.key);
        rightJoinKeyByRow.delete(change.key);

        if (jk === null) continue;
        removeIndexEntry(rightByJoinKey, jk, change.key);
        const leftKeys = leftByJoinKey.get(jk);

        if (leftKeys === undefined) continue;
        for (const lk of leftKeys) {
          if (counter !== undefined) counter.joinProbes += 1;
          const lRow = leftRows.get(lk);

          if (lRow === undefined) continue;
          emitPair(rawOut, lk, lRow, change.key, storedRight, -1);

          if (kind === 'left') {
            const prevCount = leftMatchCount.get(lk) ?? 1;
            const nextCount = Math.max(0, prevCount - 1);

            leftMatchCount.set(lk, nextCount);
            if (prevCount > 0 && nextCount === 0) {
              emitPair(rawOut, lk, lRow, null, null, 1);
            }
          }
        }
      }

      // Phase 4: Right insertions against L_next.
      for (const change of rightDelta) {
        if (change.weight <= 0) continue;
        const jk = encodeJoinScalarKey(options.rightKey(change.row));

        rightRows.set(change.key, change.row);
        rightJoinKeyByRow.set(change.key, jk);

        if (jk === null) continue;
        addIndexEntry(rightByJoinKey, jk, change.key);
        const leftKeys = leftByJoinKey.get(jk);

        if (leftKeys === undefined) continue;
        for (const lk of leftKeys) {
          if (counter !== undefined) counter.joinProbes += 1;
          const lRow = leftRows.get(lk);

          if (lRow === undefined) continue;
          if (kind === 'left') {
            const prevCount = leftMatchCount.get(lk) ?? 0;

            leftMatchCount.set(lk, prevCount + 1);
            if (prevCount === 0) {
              emitPair(rawOut, lk, lRow, null, null, -1);
            }
          }
          emitPair(rawOut, lk, lRow, change.key, change.row, 1);
        }
      }

      return coalesceZSetDelta(rawOut);
    },
  };
};

// --- Stateful Incremental Order-Statistic Sort + Top-K Window Operator ---

type IvmSortTopKOptions<TRow> = Readonly<{
  compare: (left: TRow, right: TRow) => number;
  counter?: IvmWorkCounter;
  limit: number;
  offset: number;
  tieDirection?: 'asc' | 'desc';
}>;

type IvmSortTopKSnapshot<TRow> = Readonly<{
  changed: boolean;
  items: readonly TRow[];
  itemsChanged: boolean;
  totalCount: number;
}>;

export type IvmSortTopKOperator<TRow> = Readonly<{
  reset: () => IvmSortTopKSnapshot<TRow>;
  snapshot: () => IvmSortTopKSnapshot<TRow>;
  step: (delta: ZSetDelta<TRow>) => IvmSortTopKSnapshot<TRow>;
}>;

interface RankedEntry<TRow> {
  key: string;
  row: TRow;
}

/**
 * Stateful O(|delta| log N) incremental sorted window maintainer backed by `OrderStatBTree`.
 * Preserves `items` referential identity when edits fall strictly outside `[0, offset + limit)`.
 */
export const createIvmSortTopK = <TRow>(
  options: IvmSortTopKOptions<TRow>
): IvmSortTopKOperator<TRow> => {
  const { compare, counter, limit, offset } = options;
  const tieDir = options.tieDirection === 'desc' ? -1 : 1;
  const windowEnd = offset + limit;

  const entryCompare = (
    left: RankedEntry<TRow>,
    right: RankedEntry<TRow>
  ): number => {
    const primary = compare(left.row, right.row);

    if (primary !== 0) return primary;

    return compareCodePoints(left.key, right.key) * tieDir;
  };

  const tree = new OrderStatBTree<RankedEntry<TRow>>(entryCompare, counter);
  const byKey = new Map<string, TRow>();
  let currentItems: readonly TRow[] = Object.freeze([]);
  let currentTotal = 0;

  return {
    reset: () => {
      const hadData = currentItems.length > 0 || currentTotal !== 0;

      tree.clear();
      byKey.clear();
      currentItems = Object.freeze([]);
      currentTotal = 0;

      return {
        changed: hadData,
        items: currentItems,
        itemsChanged: hadData,
        totalCount: 0,
      };
    },

    snapshot: () => ({
      changed: false,
      items: currentItems,
      itemsChanged: false,
      totalCount: currentTotal,
    }),

    step: (delta) => {
      if (delta.length === 0) {
        return {
          changed: false,
          items: currentItems,
          itemsChanged: false,
          totalCount: currentTotal,
        };
      }

      let windowTouched = false;
      const prevTotal = currentTotal;

      // Apply retractions first, then insertions (clean in-place key updates).
      for (const change of delta) {
        if (change.weight >= 0) continue;
        const existing = byKey.get(change.key);

        if (existing === undefined) continue;
        byKey.delete(change.key);
        const removedRank = tree.delete({ key: change.key, row: existing });

        if (removedRank !== -1 && removedRank < windowEnd) {
          windowTouched = true;
        }
      }

      for (const change of delta) {
        if (change.weight <= 0) continue;
        const existing = byKey.get(change.key);

        if (existing !== undefined) {
          const oldRank = tree.delete({ key: change.key, row: existing });

          if (oldRank !== -1 && oldRank < windowEnd) {
            windowTouched = true;
          }
        }
        byKey.set(change.key, change.row);
        const { rank } = tree.insert({ key: change.key, row: change.row });

        if (rank < windowEnd) {
          windowTouched = true;
        }
      }

      currentTotal = tree.size;
      const totalChanged = currentTotal !== prevTotal;
      let itemsChanged = false;

      if (windowTouched && limit > 0) {
        const sliced = tree.slice(offset, limit);
        const nextRows = sliced.map((entry) => entry.row);
        const sameAsPrev =
          nextRows.length === currentItems.length &&
          nextRows.every((row, idx) => jsonDeepEqual(row, currentItems[idx]));

        if (!sameAsPrev) {
          currentItems = Object.freeze(nextRows);
          itemsChanged = true;
        }
      }

      return {
        changed: itemsChanged || totalChanged,
        items: currentItems,
        itemsChanged,
        totalCount: currentTotal,
      };
    },
  };
};
