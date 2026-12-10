import type {
  SensitivityLabel,
  SensitivityLattice,
} from '../../../core/sensitivity';
import type { EditorJsonValue } from '../../../interfaces/json';
import { WorkspaceQueryError } from '../errors';
import type {
  GroupingSpec,
  QuerySortSpec,
  RecordAggregateFn,
  RecordAggregateGroup,
} from '../types';
import { type IvmWorkCounter, OrderedMultiset } from './btree';
import {
  compareGroupKeyValues,
  compareMinMaxValues,
  compareOrderByValues,
  encodeTypedValueKey,
  isMinMaxComparable,
  jsonDeepEqual,
} from './values';
import type { ZSetChange, ZSetDelta } from './zset';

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

/**
 * Rounds an exact `(scaled / count) * 2^-1074` quotient to the nearest IEEE-754 double
 * (round-to-nearest-even), returning `null` only if the quotient itself overflows `Number.MAX_VALUE`.
 */
const scaledBigIntDivToNumber = (
  scaled: bigint,
  count: bigint
): number | null => {
  if (scaled === 0n) return 0;
  const neg = scaled < 0n;
  const num = neg ? -scaled : scaled;
  const den = count;
  let q = num / den;
  const r = num % den;

  if (q === 0n) {
    if (r << 1n > den) {
      return neg ? -Number.MIN_VALUE : Number.MIN_VALUE;
    }

    return 0;
  }

  const qBitLen = q.toString(2).length;
  let expBits: number;
  let frac: bigint;

  if (qBitLen <= 52) {
    const twiceR = r << 1n;

    if (twiceR > den || (twiceR === den && (q & 1n) === 1n)) {
      q += 1n;
    }
    if (q >= 1n << 52n) {
      expBits = 1;
      frac = 0n;
    } else {
      expBits = 0;
      frac = q;
    }
  } else {
    const shift = BigInt(qBitLen - 53);
    const scaledDen = den << shift;
    let mantissa = num / scaledDen;
    const rem = num % scaledDen;
    const twiceRem = rem << 1n;

    if (
      twiceRem > scaledDen ||
      (twiceRem === scaledDen && (mantissa & 1n) === 1n)
    ) {
      mantissa += 1n;
    }
    let unbExp = qBitLen - 1075;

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

    if (total !== null) {
      const result = total / this.count;

      if (!Number.isFinite(result)) return null;

      return result === 0 ? 0 : result;
    }
    if (this.bigSum !== null) {
      return scaledBigIntDivToNumber(this.bigSum, BigInt(this.count));
    }
    let exact = 0n;

    for (const term of this.expansion) {
      exact += floatToScaledBigInt(term);
    }

    return scaledBigIntDivToNumber(exact, BigInt(this.count));
  }
}

// --- Reusable Incremental Metric Accumulator Bucket ---

export type IvmAggregateMetricSpec<TRow> = Readonly<{
  as: string;
  fn: RecordAggregateFn;
  read?: (row: TRow) => { present: boolean; value?: EditorJsonValue };
}>;

interface MetricState {
  count: number;
  distinct: Map<string, number> | null;
  minMax: OrderedMultiset<number | string> | null;
  numeric: ExactNumericAccumulator | null;
}

interface MetricAccumulatorBucket<TRow> {
  apply: (row: TRow, weight: number) => void;
  count: number;
  materialize: () => Readonly<Record<string, EditorJsonValue | null>>;
}

const createMetricAccumulatorBucket = <TRow>(
  aggregates: ReadonlyArray<IvmAggregateMetricSpec<TRow>>,
  counter?: IvmWorkCounter
): MetricAccumulatorBucket<TRow> => {
  const states: MetricState[] = aggregates.map((metric) => ({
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
  }));

  const bucket: MetricAccumulatorBucket<TRow> = {
    apply: (row, weight) => {
      if (weight === 0) return;
      bucket.count += weight;

      for (let i = 0; i < aggregates.length; i += 1) {
        const spec = aggregates[i];
        const ms = states[i];

        if (spec.fn === 'count') {
          if (spec.read !== undefined) {
            const found = spec.read(row);

            if (found.present) {
              ms.count += weight;
            }
          }
          continue;
        }

        if (spec.read === undefined) continue;
        const found = spec.read(row);

        if (!found.present) continue;
        const val = found.value;

        if (spec.fn === 'countDistinct' && ms.distinct !== null) {
          const dk = encodeTypedValueKey(val);
          const nextCount = (ms.distinct.get(dk) ?? 0) + weight;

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
          ms.numeric.add(val, weight);
        } else if (
          (spec.fn === 'min' || spec.fn === 'max') &&
          ms.minMax !== null &&
          isMinMaxComparable(val)
        ) {
          ms.minMax.add(val, weight);
        }
      }
    },
    count: 0,
    materialize: () => {
      const metrics: Record<string, EditorJsonValue | null> = {};

      for (let i = 0; i < aggregates.length; i += 1) {
        const spec = aggregates[i];
        const ms = states[i];

        switch (spec.fn) {
          case 'count': {
            metrics[spec.as] =
              spec.read === undefined ? bucket.count : ms.count;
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

      return Object.freeze(metrics);
    },
  };

  return bucket;
};

// --- Grouping Algebra, Key Encoding, and Aggregate Comparator ---

const MAX_GROUP_BY_FIELDS = 8;
const MAX_CUBE_FIELDS = 6;
const MAX_GROUPING_SETS = 64;

/** Resolves `groupBy` + `grouping` into validated unique grouping bitmasks (bit `i === 1` means dim `i` rolled up). */
export const resolveGroupingMasks = (
  groupBy: readonly string[],
  grouping: GroupingSpec | undefined
): readonly number[] => {
  const dimCount = groupBy.length;

  if (dimCount > MAX_GROUP_BY_FIELDS) {
    throw new WorkspaceQueryError(
      'invalid-query',
      `groupBy supports at most ${MAX_GROUP_BY_FIELDS} fields.`
    );
  }
  const indexByField = new Map<string, number>();

  for (let i = 0; i < dimCount; i += 1) {
    const field = groupBy[i];

    if (indexByField.has(field)) {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Duplicate groupBy field "${field}".`
      );
    }
    indexByField.set(field, i);
  }

  if (grouping === undefined || grouping === 'flat') {
    return Object.freeze([0]);
  }

  if (grouping === 'rollup') {
    if (dimCount === 0) {
      throw new WorkspaceQueryError(
        'invalid-query',
        'grouping "rollup" requires at least one groupBy field.'
      );
    }
    const masks: number[] = [];

    for (let keep = dimCount; keep >= 0; keep -= 1) {
      let mask = 0;

      for (let i = keep; i < dimCount; i += 1) {
        mask |= 1 << i;
      }
      masks.push(mask);
    }

    return Object.freeze(masks);
  }

  if (grouping === 'cube') {
    if (dimCount === 0) {
      throw new WorkspaceQueryError(
        'invalid-query',
        'grouping "cube" requires at least one groupBy field.'
      );
    }
    if (dimCount > MAX_CUBE_FIELDS) {
      throw new WorkspaceQueryError(
        'invalid-query',
        `grouping "cube" supports at most ${MAX_CUBE_FIELDS} groupBy fields.`
      );
    }
    const total = 1 << dimCount;
    const masks: number[] = [];

    for (let m = 0; m < total; m += 1) {
      masks.push(m);
    }

    return Object.freeze(masks);
  }

  if (Array.isArray(grouping)) {
    if (grouping.length === 0 || grouping.length > MAX_GROUPING_SETS) {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Explicit grouping sets must contain between 1 and ${MAX_GROUPING_SETS} sets.`
      );
    }
    if (dimCount === 0) {
      if (
        grouping.length === 1 &&
        Array.isArray(grouping[0]) &&
        grouping[0].length === 0
      ) {
        return Object.freeze([0]);
      }
      throw new WorkspaceQueryError(
        'invalid-query',
        'Explicit grouping sets without groupBy only allow [[]].'
      );
    }

    const allMask = (1 << dimCount) - 1;
    const seenMasks = new Set<number>();
    const masks: number[] = [];

    for (const set of grouping) {
      if (!Array.isArray(set)) {
        throw new WorkspaceQueryError(
          'invalid-query',
          'Each grouping set must be an array of field paths.'
        );
      }
      const seenInSet = new Set<string>();
      let mask = allMask;

      for (const field of set) {
        if (typeof field !== 'string') {
          throw new WorkspaceQueryError(
            'invalid-query',
            'Grouping set field must be a string.'
          );
        }
        const idx = indexByField.get(field);

        if (idx === undefined) {
          throw new WorkspaceQueryError(
            'invalid-query',
            `Grouping set field "${field}" is not listed in groupBy.`
          );
        }
        if (seenInSet.has(field)) {
          throw new WorkspaceQueryError(
            'invalid-query',
            `Duplicate field "${field}" inside grouping set.`
          );
        }
        seenInSet.add(field);
        mask &= ~(1 << idx);
      }
      if (seenMasks.has(mask)) {
        throw new WorkspaceQueryError(
          'invalid-query',
          'Duplicate grouping set in grouping specification.'
        );
      }
      seenMasks.add(mask);
      masks.push(mask);
    }

    return Object.freeze(masks);
  }

  throw new WorkspaceQueryError(
    'invalid-query',
    `Invalid grouping specification "${String(grouping)}".`
  );
};

/** Injective JSON-safe key for a `RecordAggregateGroup` encoding `(groupingMask, typedValues)`. */
export const encodeAggregateGroupKey = (
  groupingMask: number,
  rawValues: ReadonlyArray<EditorJsonValue | undefined>
): string => {
  const parts: Array<string | null> = [];

  for (let i = 0; i < rawValues.length; i += 1) {
    parts.push(
      (groupingMask & (1 << i)) !== 0 ? null : encodeTypedValueKey(rawValues[i])
    );
  }

  return `g:${groupingMask}:${JSON.stringify(parts)}`;
};

/** Reconstructs the typed JS comparison value for dimension `dimIdx` of a `RecordAggregateGroup`. */
const readAggregateGroupDimValue = (
  group: RecordAggregateGroup,
  dimIdx: number
): EditorJsonValue | undefined =>
  (group.missingMask & (1 << dimIdx)) !== 0
    ? undefined
    : (group.groupKeys[dimIdx] ?? null);

/** Deterministic comparator for `RecordAggregateGroup` matching SQLite `store-aggregate.ts`. */
export const createAggregateGroupComparator = (
  groupBy: readonly string[],
  orderBy: readonly QuerySortSpec[]
): ((left: RecordAggregateGroup, right: RecordAggregateGroup) => number) => {
  const dimIndex = new Map<string, number>();

  for (let i = 0; i < groupBy.length; i += 1) {
    dimIndex.set(groupBy[i], i);
  }
  const dimCount = groupBy.length;

  return (left, right) => {
    for (const term of orderBy) {
      const direction = term.direction ?? 'asc';
      const nulls = term.nulls ?? 'last';
      let cmp = 0;

      const idx = dimIndex.get(term.field);

      if (term.field === 'count') {
        cmp = left.count < right.count ? -1 : left.count > right.count ? 1 : 0;
        if (direction === 'desc') cmp = -cmp;
      } else if (term.field === 'groupingMask') {
        cmp =
          left.groupingMask < right.groupingMask
            ? -1
            : left.groupingMask > right.groupingMask
              ? 1
              : 0;
        if (direction === 'desc') cmp = -cmp;
      } else if (idx !== undefined) {
        cmp = compareGroupKeyValues(
          readAggregateGroupDimValue(left, idx),
          readAggregateGroupDimValue(right, idx)
        );
        if (direction === 'desc') cmp = -cmp;
      } else {
        const lv = left.metrics[term.field];
        const rv = right.metrics[term.field];

        cmp = compareOrderByValues(
          lv === undefined ? { present: false } : { present: true, value: lv },
          rv === undefined ? { present: false } : { present: true, value: rv },
          direction,
          nulls
        );
      }

      if (cmp !== 0) return cmp;
    }

    // Default tie-breaker: (groupingMask ASC, groupKeys[0] ASC, ...).
    if (left.groupingMask !== right.groupingMask) {
      return left.groupingMask < right.groupingMask ? -1 : 1;
    }
    for (let i = 0; i < dimCount; i += 1) {
      const cmp = compareGroupKeyValues(
        readAggregateGroupDimValue(left, i),
        readAggregateGroupDimValue(right, i)
      );

      if (cmp !== 0) return cmp;
    }

    return 0;
  };
};

// --- Stateful Incremental Multi-Key Aggregate Operator ---

type IvmAggregateOptions<TRow> = Readonly<{
  aggregates: ReadonlyArray<IvmAggregateMetricSpec<TRow>>;
  counter?: IvmWorkCounter;
  groupBy?: ReadonlyArray<(row: TRow) => EditorJsonValue | undefined>;
  groupingMasks?: readonly number[];
  maxGroups?: number;
  sensitivity?: Readonly<{
    lattice: SensitivityLattice;
    readLabel: (row: TRow) => SensitivityLabel | undefined;
  }>;
}>;

export type IvmAggregateOperator<TRow> = Readonly<{
  initialSnapshot: () => ZSetDelta<RecordAggregateGroup>;
  reset: () => ZSetDelta<RecordAggregateGroup>;
  step: (delta: ZSetDelta<TRow>) => ZSetDelta<RecordAggregateGroup>;
}>;

interface GroupState<TRow> {
  bucket: MetricAccumulatorBucket<TRow>;
  groupKeys: ReadonlyArray<EditorJsonValue | null>;
  groupingMask: number;
  key: string;
  labelCounts: Map<string, { count: number; label: SensitivityLabel }> | null;
  lastEmitted: RecordAggregateGroup | null;
  missingMask: number;
}

const UNGROUPED_KEY = 'g:0:[]';

/**
 * Stateful O(|delta| * numSets * log M) incremental aggregate operator matching `store-aggregate.ts`:
 * - Pure ungrouped (`groupBy.length === 0`) emits 1 group `{ count: 0, groupKeys: [], groupingMask: 0, missingMask: 0, key: 'g:0:[]', metrics }`.
 * - Multi-key `groupBy` + `ROLLUP`/`CUBE`/`GROUPING SETS` over empty input emits 0 groups.
 * - `count(field)` counts present fields including explicit JSON `null`.
 * - `countDistinct` distinguishes all JSON types (`false` != `0` != `'0'` != `null`).
 * - `sum`/`avg` use overflow-safe exact Shewchuk/BigInt expansion.
 * - `min`/`max` use O(log M) `OrderedMultiset` over finite numbers < code-point strings.
 */
export const createIvmAggregate = <TRow>(
  options: IvmAggregateOptions<TRow>
): IvmAggregateOperator<TRow> => {
  const { aggregates, counter, maxGroups, sensitivity } = options;
  const groupReaders = options.groupBy ?? [];
  const dimCount = groupReaders.length;
  const isPureUngrouped = dimCount === 0;
  const groupingMasks = options.groupingMasks ?? [0];
  const groups = new Map<string, GroupState<TRow>>();

  const createGroupState = (
    key: string,
    groupingMask: number,
    rawValues: ReadonlyArray<EditorJsonValue | undefined>
  ): GroupState<TRow> => {
    let missingMask = 0;
    const groupKeys: Array<EditorJsonValue | null> = [];

    for (let i = 0; i < dimCount; i += 1) {
      if ((groupingMask & (1 << i)) !== 0) {
        groupKeys.push(null);
      } else {
        const val = rawValues[i];

        if (val === undefined) {
          missingMask |= 1 << i;
          groupKeys.push(null);
        } else {
          groupKeys.push(val);
        }
      }
    }

    return {
      bucket: createMetricAccumulatorBucket(aggregates, counter),
      groupKeys: Object.freeze(groupKeys),
      groupingMask,
      key,
      labelCounts: sensitivity ? new Map() : null,
      lastEmitted: null,
      missingMask,
    };
  };

  const applySensitivity = (
    state: GroupState<TRow>,
    row: TRow,
    weight: number
  ): void => {
    if (!sensitivity || !state.labelCounts) return;
    const rawLabel = sensitivity.readLabel(row);

    if (!rawLabel) return;
    const norm = sensitivity.lattice.normalize(rawLabel);
    const lk = JSON.stringify(norm);
    const existing = state.labelCounts.get(lk);
    const nextCount = (existing?.count ?? 0) + weight;

    if (nextCount <= 0) {
      state.labelCounts.delete(lk);
    } else {
      state.labelCounts.set(lk, { count: nextCount, label: norm });
    }
  };

  const materializeGroup = (state: GroupState<TRow>): RecordAggregateGroup => {
    let groupSensitivity: SensitivityLabel | undefined;

    if (sensitivity && state.labelCounts && state.labelCounts.size > 0) {
      for (const entry of state.labelCounts.values()) {
        if (entry.count <= 0) continue;
        groupSensitivity = groupSensitivity
          ? sensitivity.lattice.join(groupSensitivity, entry.label)
          : entry.label;
      }
    }

    return Object.freeze({
      count: state.bucket.count,
      groupKeys: state.groupKeys,
      groupingMask: state.groupingMask,
      key: state.key,
      metrics: state.bucket.materialize(),
      missingMask: state.missingMask,
      ...(groupSensitivity ? { sensitivity: groupSensitivity } : {}),
    });
  };

  const ensureUngroupedInitial = (): ZSetDelta<RecordAggregateGroup> => {
    if (!isPureUngrouped) return [];
    let state = groups.get(UNGROUPED_KEY);

    if (state === undefined) {
      state = createGroupState(UNGROUPED_KEY, 0, []);
      groups.set(UNGROUPED_KEY, state);
    }
    const row = materializeGroup(state);

    state.lastEmitted = row;

    return [{ key: UNGROUPED_KEY, row, weight: 1 }];
  };

  return {
    initialSnapshot: () => {
      if (isPureUngrouped && groups.size === 0) {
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
      const evictedEmitted = new Map<string, RecordAggregateGroup>();

      if (isPureUngrouped) {
        let state = groups.get(UNGROUPED_KEY);

        for (const change of delta) {
          if (change.weight === 0) continue;
          if (state === undefined) {
            state = createGroupState(UNGROUPED_KEY, 0, []);
            groups.set(UNGROUPED_KEY, state);
          }
          touchedKeys.add(UNGROUPED_KEY);
          state.bucket.apply(change.row, change.weight);
          applySensitivity(state, change.row, change.weight);
        }
      } else {
        // Apply retractions before insertions so re-keying at maxGroups never trips on emptied groups.
        for (const change of delta) {
          if (change.weight >= 0) continue;

          const rawValues: Array<EditorJsonValue | undefined> = [];

          for (let i = 0; i < dimCount; i += 1) {
            rawValues.push(groupReaders[i](change.row));
          }

          for (const mask of groupingMasks) {
            const gKey = encodeAggregateGroupKey(mask, rawValues);
            const state = groups.get(gKey);

            if (state === undefined) continue;
            touchedKeys.add(gKey);
            state.bucket.apply(change.row, change.weight);
            applySensitivity(state, change.row, change.weight);
            if (state.bucket.count <= 0) {
              if (state.lastEmitted !== null && !evictedEmitted.has(gKey)) {
                evictedEmitted.set(gKey, state.lastEmitted);
              }
              groups.delete(gKey);
            }
          }
        }

        for (const change of delta) {
          if (change.weight <= 0) continue;

          const rawValues: Array<EditorJsonValue | undefined> = [];

          for (let i = 0; i < dimCount; i += 1) {
            rawValues.push(groupReaders[i](change.row));
          }

          for (const mask of groupingMasks) {
            const gKey = encodeAggregateGroupKey(mask, rawValues);
            let state = groups.get(gKey);

            if (state === undefined) {
              if (maxGroups !== undefined && groups.size >= maxGroups) {
                throw new WorkspaceQueryError(
                  'invalid-query',
                  `Live aggregate exceeded maxGroups limit (${maxGroups}).`
                );
              }
              state = createGroupState(gKey, mask, rawValues);
              const priorEmitted = evictedEmitted.get(gKey);

              if (priorEmitted !== undefined) {
                state.lastEmitted = priorEmitted;
                evictedEmitted.delete(gKey);
              }
              groups.set(gKey, state);
            }
            touchedKeys.add(gKey);
            state.bucket.apply(change.row, change.weight);
            applySensitivity(state, change.row, change.weight);
          }
        }
      }

      const out: Array<ZSetChange<RecordAggregateGroup>> = [];

      for (const [gKey, prev] of evictedEmitted) {
        out.push({ key: gKey, row: prev, weight: -1 });
      }

      for (const gKey of touchedKeys) {
        const state = groups.get(gKey);

        if (state === undefined) continue;
        const prev = state.lastEmitted;

        if (state.bucket.count <= 0 && !isPureUngrouped) {
          groups.delete(gKey);
          if (prev !== null) {
            out.push({ key: gKey, row: prev, weight: -1 });
          }
          continue;
        }

        if (state.bucket.count < 0) {
          state.bucket.count = 0;
        }

        const next = materializeGroup(state);

        if (prev !== null && jsonDeepEqual(prev, next)) continue;
        if (prev !== null) {
          out.push({ key: gKey, row: prev, weight: -1 });
        }
        state.lastEmitted = next;
        out.push({ key: gKey, row: next, weight: 1 });
      }

      if (maxGroups !== undefined && groups.size > maxGroups) {
        throw new WorkspaceQueryError(
          'invalid-query',
          `Live aggregate exceeded maxGroups limit (${maxGroups}).`
        );
      }

      return out;
    },
  };
};
