import type { EditorJsonValue } from '../../../interfaces/json';
import { compareCodePoints } from '../../shape-filter';
import type { RecordAggregateFn, RecordAggregateGroup } from '../types';
import { type IvmWorkCounter, OrderedMultiset, OrderStatBTree } from './btree';
import {
  compareMinMaxValues,
  encodeCompoundKey,
  encodeJoinScalarKey,
  encodeTypedValueKey,
  isMinMaxComparable,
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

/** O(|delta|) Z-set projection operator with batch-level early cutoff when projected output is unchanged. */
export const createIvmProject = <TIn, TOut>(
  project: (row: TIn) => TOut,
  equals: (a: TOut, b: TOut) => boolean = jsonDeepEqual
): IvmOperator<TIn, TOut> => ({
  reset: () => {},
  step: (delta) => {
    if (delta.length === 0) return [];
    const mapped: Array<ZSetChange<TOut>> = [];

    for (const change of delta) {
      if (change.weight !== 0) {
        mapped.push({
          key: change.key,
          row: project(change.row),
          weight: change.weight,
        });
      }
    }

    return coalesceZSetDelta(mapped, equals);
  },
});

// --- Stateful Hash Join (Inner & Left Outer, Scalar & Multi-Key Array FKs) ---

export type IvmHashJoinOptions<TLeft, TRight, TOut> = Readonly<{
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

// --- Exact Overflow-Safe Shewchuk Floating-Point Expansion Accumulator ---

const addToShewchukExpansion = (
  expansion: readonly number[],
  value: number
): number[] | null => {
  const out: number[] = [];
  let q = value;

  for (const e of expansion) {
    const sum = q + e;

    if (!Number.isFinite(sum)) return null;
    const bv = sum - q;
    const err = q - (sum - bv) + (e - bv);

    if (!Number.isFinite(err)) return null;
    if (err !== 0) {
      out.push(err);
    }
    q = sum;
  }
  if (q !== 0) {
    out.push(q);
  }

  return out;
};

const FLOAT_BUF = new ArrayBuffer(8);
const FLOAT_VIEW = new DataView(FLOAT_BUF);
const EXP_MASK = (1n << 11n) - 1n;
const FRAC_MASK = (1n << 52n) - 1n;

/**
 * Converts any finite IEEE-754 double into an exact signed integer multiple of
 * `2^-1074` (`value === result * 2^-1074`), avoiding all rounding and overflow.
 */
const floatToScaledBigInt = (value: number): bigint => {
  if (value === 0) return 0n;
  FLOAT_VIEW.setFloat64(0, value, false);
  const bits = FLOAT_VIEW.getBigUint64(0, false);
  const neg = bits >> 63n !== 0n;
  const expBits = Number((bits >> 52n) & EXP_MASK);
  const frac = bits & FRAC_MASK;
  const mantissa = expBits === 0 ? frac : (1n << 52n) | frac;
  const shift = expBits === 0 ? 0n : BigInt(expBits - 1);
  const mag = mantissa << shift;

  return neg ? -mag : mag;
};

/**
 * Rounds an exact `scaled * 2^-1074` value back to the nearest IEEE-754 double
 * (round-to-nearest-even), returning `null` if its magnitude overflows `Number.MAX_VALUE`.
 */
const scaledBigIntToNumber = (scaled: bigint): number | null => {
  if (scaled === 0n) return 0;
  const neg = scaled < 0n;
  const mag = neg ? -scaled : scaled;
  const bitLen = mag.toString(2).length;
  let expBits: number;
  let frac: bigint;

  if (bitLen <= 52) {
    expBits = 0;
    frac = mag;
  } else {
    const shift = BigInt(bitLen - 53);
    let mantissa = mag >> shift;

    if (shift > 0n) {
      const half = 1n << (shift - 1n);
      const rem = mag & ((1n << shift) - 1n);

      if (rem > half || (rem === half && (mantissa & 1n) === 1n)) {
        mantissa += 1n;
      }
    }
    let unbExp = bitLen - 1075;

    if (mantissa >= 1n << 53n) {
      mantissa >>= 1n;
      unbExp += 1;
    }
    expBits = unbExp + 1023;
    if (expBits >= 2047) {
      return null;
    }
    frac = mantissa & FRAC_MASK;
  }

  const signBit = neg ? 1n << 63n : 0n;
  const bits = signBit | (BigInt(expBits) << 52n) | frac;

  FLOAT_VIEW.setBigUint64(0, bits, false);
  const out = FLOAT_VIEW.getFloat64(0, false);

  return Number.isFinite(out) ? (out === 0 ? 0 : out) : null;
};

class ExactNumericAccumulator {
  count = 0;
  private bigSum: bigint | null = null;
  private expansion: number[] = [];

  add(rawValue: number, weight: number): void {
    if (!Number.isFinite(rawValue) || weight === 0) return;
    const value = rawValue === 0 ? 0 : rawValue;

    this.count += weight;

    if (this.bigSum !== null) {
      this.bigSum += BigInt(weight) * floatToScaledBigInt(value);
      if (this.count <= 0) {
        this.count = 0;
        this.bigSum = null;
        this.expansion = [];
      }

      return;
    }

    const absWeight = Math.abs(weight);
    const signedValue = weight > 0 ? value : -value;
    let exp = this.expansion;

    for (let i = 0; i < absWeight; i += 1) {
      const next = addToShewchukExpansion(exp, signedValue);

      if (next === null) {
        // Overflowed 1e308 during twoSum: promote exact expansion + this delta to exact BigInt.
        let sum = 0n;

        for (const term of this.expansion) {
          sum += floatToScaledBigInt(term);
        }
        sum += BigInt(weight) * floatToScaledBigInt(value);
        this.bigSum = sum;
        this.expansion = [];
        if (this.count <= 0) {
          this.count = 0;
          this.bigSum = null;
        }

        return;
      }
      exp = next;
    }

    this.expansion = exp;
    if (this.count <= 0) {
      this.count = 0;
      this.expansion = [];
    }
  }

  private sumExpansion(exp: readonly number[]): number | null {
    if (exp.length === 0) return 0;
    if (exp.length === 1) {
      const single = exp[0];

      return Number.isFinite(single) ? (single === 0 ? 0 : single) : null;
    }
    let exact = 0n;

    for (const term of exp) {
      exact += floatToScaledBigInt(term);
    }

    return scaledBigIntToNumber(exact);
  }

  sum(): number | null {
    if (this.count <= 0) return null;
    if (this.bigSum !== null) {
      return scaledBigIntToNumber(this.bigSum);
    }

    return this.sumExpansion(this.expansion);
  }

  avg(): number | null {
    if (this.count <= 0) return null;
    const total = this.sum();

    if (total === null) return null;
    const result = total / this.count;

    if (!Number.isFinite(result)) return null;

    return result === 0 ? 0 : result;
  }
}

// --- Stateful Incremental Aggregate Operator ---

export type IvmAggregateMetricSpec<TRow> = Readonly<{
  as: string;
  fn: RecordAggregateFn;
  read?: (row: TRow) => { present: boolean; value?: EditorJsonValue };
}>;

export type IvmAggregateOptions<TRow> = Readonly<{
  aggregates: ReadonlyArray<IvmAggregateMetricSpec<TRow>>;
  counter?: IvmWorkCounter;
  groupBy?: (row: TRow) => EditorJsonValue | undefined;
}>;

export type IvmAggregateOperator<TRow> = Readonly<{
  initialSnapshot: () => ZSetDelta<RecordAggregateGroup>;
  reset: () => ZSetDelta<RecordAggregateGroup>;
  step: (delta: ZSetDelta<TRow>) => ZSetDelta<RecordAggregateGroup>;
}>;

interface MetricState {
  count: number;
  distinct: Map<string, number> | null;
  minMax: OrderedMultiset<number | string> | null;
  numeric: ExactNumericAccumulator | null;
}

interface GroupState {
  count: number;
  groupKey: EditorJsonValue | undefined;
  lastEmitted: RecordAggregateGroup | null;
  metrics: MetricState[];
}

const UNGROUPED_KEY = '__ungrouped__';

/**
 * Stateful O(|delta| log M) incremental aggregate operator matching `store-aggregate.ts`:
 * - Ungrouped empty input emits 1 group `{ count: 0, groupKey: undefined, metrics: ... }`.
 * - `count(field)` counts present fields including explicit JSON `null`.
 * - `countDistinct` distinguishes all JSON types (`false` != `0` != `'0'` != `null`).
 * - `sum`/`avg` use overflow-safe exact Shewchuk expansion.
 * - `min`/`max` use O(log M) `OrderedMultiset` over finite numbers < code-point strings.
 */
export const createIvmAggregate = <TRow>(
  options: IvmAggregateOptions<TRow>
): IvmAggregateOperator<TRow> => {
  const { aggregates, counter, groupBy } = options;
  const groups = new Map<string, GroupState>();

  const createGroupState = (
    groupKey: EditorJsonValue | undefined
  ): GroupState => ({
    count: 0,
    groupKey,
    lastEmitted: null,
    metrics: aggregates.map((metric) => ({
      count: 0,
      distinct: metric.fn === 'countDistinct' ? new Map() : null,
      minMax:
        metric.fn === 'min' || metric.fn === 'max'
          ? new OrderedMultiset(
              compareMinMaxValues,
              (v) => encodeTypedValueKey(v),
              counter
            )
          : null,
      numeric:
        metric.fn === 'sum' || metric.fn === 'avg'
          ? new ExactNumericAccumulator()
          : null,
    })),
  });

  const materializeGroup = (state: GroupState): RecordAggregateGroup => {
    const metrics: Record<string, EditorJsonValue | null> = {};

    for (let i = 0; i < aggregates.length; i += 1) {
      const spec = aggregates[i];
      const ms = state.metrics[i];

      switch (spec.fn) {
        case 'count': {
          metrics[spec.as] = spec.read === undefined ? state.count : ms.count;
          break;
        }
        case 'countDistinct': {
          metrics[spec.as] = ms.distinct?.size ?? 0;
          break;
        }
        case 'sum': {
          metrics[spec.as] = ms.numeric?.sum() ?? null;
          break;
        }
        case 'avg': {
          metrics[spec.as] = ms.numeric?.avg() ?? null;
          break;
        }
        case 'min': {
          metrics[spec.as] = ms.minMax?.min() ?? null;
          break;
        }
        case 'max': {
          metrics[spec.as] = ms.minMax?.max() ?? null;
          break;
        }
      }
    }

    return Object.freeze({
      count: state.count,
      groupKey: state.groupKey,
      metrics: Object.freeze(metrics),
    });
  };

  const ensureUngroupedInitial = (): ZSetDelta<RecordAggregateGroup> => {
    if (groupBy !== undefined) return [];
    let state = groups.get(UNGROUPED_KEY);

    if (state === undefined) {
      state = createGroupState(undefined);
      groups.set(UNGROUPED_KEY, state);
    }
    const row = materializeGroup(state);

    state.lastEmitted = row;

    return [{ key: UNGROUPED_KEY, row, weight: 1 }];
  };

  return {
    initialSnapshot: () => {
      if (groupBy === undefined && groups.size === 0) {
        return ensureUngroupedInitial();
      }
      const out: Array<ZSetChange<RecordAggregateGroup>> = [];

      for (const [gk, state] of groups) {
        if (state.lastEmitted !== null) {
          out.push({ key: gk, row: state.lastEmitted, weight: 1 });
        }
      }

      return out;
    },

    reset: () => {
      groups.clear();

      return ensureUngroupedInitial();
    },

    step: (delta) => {
      if (delta.length === 0) return [];
      const touchedKeys = new Set<string>();

      for (const change of delta) {
        if (change.weight === 0) continue;
        const gVal = groupBy === undefined ? undefined : groupBy(change.row);
        const gKey =
          groupBy === undefined ? UNGROUPED_KEY : encodeTypedValueKey(gVal);
        let state = groups.get(gKey);

        if (state === undefined) {
          state = createGroupState(gVal);
          groups.set(gKey, state);
        }
        touchedKeys.add(gKey);
        state.count += change.weight;

        for (let i = 0; i < aggregates.length; i += 1) {
          const spec = aggregates[i];
          const ms = state.metrics[i];

          if (spec.fn === 'count') {
            if (spec.read !== undefined) {
              const found = spec.read(change.row);

              if (found.present) {
                ms.count += change.weight;
              }
            }
            continue;
          }

          if (spec.read === undefined) continue;
          const found = spec.read(change.row);

          if (!found.present) continue;
          const val = found.value;

          if (spec.fn === 'countDistinct' && ms.distinct !== null) {
            const dk = encodeTypedValueKey(val);
            const nextCount = (ms.distinct.get(dk) ?? 0) + change.weight;

            if (nextCount <= 0) {
              ms.distinct.delete(dk);
            } else {
              ms.distinct.set(dk, nextCount);
            }
          } else if (
            (spec.fn === 'sum' || spec.fn === 'avg') &&
            ms.numeric !== null &&
            typeof val === 'number' &&
            Number.isFinite(val)
          ) {
            ms.numeric.add(val, change.weight);
          } else if (
            (spec.fn === 'min' || spec.fn === 'max') &&
            ms.minMax !== null &&
            isMinMaxComparable(val)
          ) {
            ms.minMax.add(val, change.weight);
          }
        }
      }

      const out: Array<ZSetChange<RecordAggregateGroup>> = [];

      for (const gKey of touchedKeys) {
        const state = groups.get(gKey);

        if (state === undefined) continue;
        const prev = state.lastEmitted;

        if (state.count <= 0 && groupBy !== undefined) {
          groups.delete(gKey);
          if (prev !== null) {
            out.push({ key: gKey, row: prev, weight: -1 });
          }
          continue;
        }

        if (state.count < 0) {
          state.count = 0;
        }

        const next = materializeGroup(state);

        if (prev !== null && jsonDeepEqual(prev, next)) continue;
        if (prev !== null) {
          out.push({ key: gKey, row: prev, weight: -1 });
        }
        state.lastEmitted = next;
        out.push({ key: gKey, row: next, weight: 1 });
      }

      return out;
    },
  };
};

// --- Stateful Incremental Order-Statistic Sort + Top-K Window Operator ---

export type IvmSortTopKOptions<TRow> = Readonly<{
  compare: (left: TRow, right: TRow) => number;
  counter?: IvmWorkCounter;
  limit: number;
  offset: number;
  tieDirection?: 'asc' | 'desc';
}>;

export type IvmSortTopKSnapshot<TRow> = Readonly<{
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
