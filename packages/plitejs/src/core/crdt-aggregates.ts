import type { EditorJsonValue } from '../interfaces/json';
import { cloneJson } from './change/json';
import { isSafeV4Key, normalizeV4SetValues } from './change/v4/types';
import { canonicalRecordJson } from './record-store';

/**
 * Totally-ordered Lamport stamp string (`<lamport_base36_padded>:<writer>:<seq_base36_padded>`),
 * ordered strictly by UTF-16 code units.
 */
export type RecordStamp = string;

// Number.MAX_SAFE_INTEGER.toString(36) is 11 chars ("2gosa7pa2gv").
const STAMP_INT_WIDTH = 11;
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

/** Compare two `RecordStamp` values in total UTF-16 order, treating `null` as less than any stamp. */
export const compareRecordStamp = (
  left: RecordStamp | null,
  right: RecordStamp | null
): number => {
  if (left === right) return 0;
  if (left === null) return -1;
  if (right === null) return 1;

  return left < right ? -1 : left > right ? 1 : 0;
};

export const maxRecordStamp = (
  left: RecordStamp | null,
  right: RecordStamp | null
): RecordStamp | null => (compareRecordStamp(left, right) >= 0 ? left : right);

/**
 * Create a canonical totally-ordered Lamport `RecordStamp`.
 * Fixed-width base-36 padding guarantees numeric order equals UTF-16 order
 * across all safe non-negative integers.
 */
export const createRecordStamp = (
  lamport: number,
  writer: string,
  seq = 0
): RecordStamp => {
  if (!Number.isSafeInteger(lamport) || lamport < 0) {
    throw new RangeError(
      `Invalid RecordStamp lamport "${String(lamport)}": expected non-negative integer.`
    );
  }
  if (typeof writer !== 'string' || writer.length === 0) {
    throw new TypeError('RecordStamp writer must be a non-empty string.');
  }
  if (!Number.isSafeInteger(seq) || seq < 0) {
    throw new RangeError(
      `Invalid RecordStamp seq "${String(seq)}": expected non-negative integer.`
    );
  }

  return `${lamport.toString(36).padStart(STAMP_INT_WIDTH, '0')}:${writer}:${seq.toString(36).padStart(STAMP_INT_WIDTH, '0')}`;
};

const extractRecordStampWriter = (stamp: RecordStamp): string => {
  if (
    stamp.length > STAMP_INT_WIDTH * 2 + 2 &&
    stamp[STAMP_INT_WIDTH] === ':' &&
    stamp[stamp.length - STAMP_INT_WIDTH - 1] === ':'
  ) {
    return stamp.slice(STAMP_INT_WIDTH + 1, stamp.length - STAMP_INT_WIDTH - 1);
  }

  const first = stamp.indexOf(':');
  const last = stamp.lastIndexOf(':');

  if (first !== -1 && last > first + 1) {
    return stamp.slice(first + 1, last);
  }

  return stamp;
};

export const clampBigIntToSafeNumber = (value: bigint): number => {
  if (value > MAX_SAFE_BIGINT) return Number.MAX_SAFE_INTEGER;
  if (value < MIN_SAFE_BIGINT) return Number.MIN_SAFE_INTEGER;

  return Number(value);
};

const assertSafeInteger = (value: number, label: string): void => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new RangeError(
      `Invalid ${label} "${String(value)}": expected safe integer.`
    );
  }
};

const assertSafeActorKey = (actor: string, label: string): void => {
  if (!isSafeV4Key(actor)) {
    throw new TypeError(`Invalid ${label} "${String(actor)}".`);
  }
};

const freezeSortedNumberMap = (
  entries: Readonly<Record<string, number>>
): Readonly<Record<string, number>> => {
  const sorted: Record<string, number> = {};

  for (const key of Object.keys(entries).sort()) {
    const value = entries[key];

    if (value !== undefined && value > 0) {
      sorted[key] = value;
    }
  }

  return Object.freeze(sorted);
};

const freezeSortedStampMap = (
  entries: Readonly<Record<string, RecordStamp>>
): Readonly<Record<string, RecordStamp>> => {
  const sorted: Record<string, RecordStamp> = {};

  for (const key of Object.keys(entries).sort()) {
    const value = entries[key];

    if (value !== undefined) {
      sorted[key] = value;
    }
  }

  return Object.freeze(sorted);
};

const mergeNumberMapsByMax = (
  left: Readonly<Record<string, number>>,
  right: Readonly<Record<string, number>>
): Readonly<Record<string, number>> => {
  const merged: Record<string, number> = {};
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);

  for (const key of [...keys].sort()) {
    const a = left[key] ?? 0;
    const b = right[key] ?? 0;
    const next = a >= b ? a : b;

    if (next > 0) merged[key] = next;
  }

  return Object.freeze(merged);
};

const mergeStampMapsByMax = (
  left: Readonly<Record<string, RecordStamp>>,
  right: Readonly<Record<string, RecordStamp>>
): Readonly<Record<string, RecordStamp>> => {
  const merged: Record<string, RecordStamp> = {};
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);

  for (const key of [...keys].sort()) {
    const a = left[key] ?? null;
    const b = right[key] ?? null;
    const next = maxRecordStamp(a, b);

    if (next !== null) merged[key] = next;
  }

  return Object.freeze(merged);
};

/**
 * Pure state-based Positive-Negative Counter (`PN-Counter`) join-semilattice.
 * Each actor owns monotonically non-decreasing `positive` and `negative` buckets;
 * merges take pointwise `max`, ensuring strict commutativity, associativity, and idempotency.
 */
export type PNCounterState = Readonly<{
  negative: Readonly<Record<string, number>>;
  positive: Readonly<Record<string, number>>;
}>;

const EMPTY_PN_COUNTER: PNCounterState = Object.freeze({
  negative: Object.freeze({}),
  positive: Object.freeze({}),
});

/** Create a frozen `PNCounterState`, optionally seeded with per-actor signed integer counts. */
export const createPNCounter = (
  initial?: Readonly<Record<string, number>>
): PNCounterState => {
  if (!initial) return EMPTY_PN_COUNTER;

  const positive: Record<string, number> = {};
  const negative: Record<string, number> = {};

  for (const [actor, value] of Object.entries(initial)) {
    assertSafeActorKey(actor, 'PNCounter actor');
    assertSafeInteger(value, `PNCounter initial count for "${actor}"`);
    if (value > 0) positive[actor] = value;
    else if (value < 0) negative[actor] = -value;
  }

  if (
    Object.keys(positive).length === 0 &&
    Object.keys(negative).length === 0
  ) {
    return EMPTY_PN_COUNTER;
  }

  return Object.freeze({
    negative: freezeSortedNumberMap(negative),
    positive: freezeSortedNumberMap(positive),
  });
};

/**
 * Apply a signed safe-integer `delta` (default `1`) for `actor` to a `PNCounterState`.
 * Returns `state` unchanged when `delta === 0`.
 */
export const addPNCounter = (
  state: PNCounterState,
  actor: string,
  delta = 1
): PNCounterState => {
  assertSafeActorKey(actor, 'PNCounter actor');
  assertSafeInteger(delta, 'PNCounter delta');
  if (delta === 0) return state;

  if (delta > 0) {
    const current = state.positive[actor] ?? 0;
    const next = current + delta;

    if (!Number.isSafeInteger(next)) {
      throw new RangeError(
        `PNCounter positive bucket overflow for actor "${actor}".`
      );
    }

    return Object.freeze({
      negative: state.negative,
      positive: freezeSortedNumberMap({ ...state.positive, [actor]: next }),
    });
  }

  const current = state.negative[actor] ?? 0;
  const next = current + -delta;

  if (!Number.isSafeInteger(next)) {
    throw new RangeError(
      `PNCounter negative bucket overflow for actor "${actor}".`
    );
  }

  return Object.freeze({
    negative: freezeSortedNumberMap({ ...state.negative, [actor]: next }),
    positive: state.positive,
  });
};

/** Join two `PNCounterState` snapshots via pointwise `max` (commutative, associative, idempotent). */
export const mergePNCounter = (
  left: PNCounterState,
  right: PNCounterState
): PNCounterState => {
  if (left === right) return left;

  const positive = mergeNumberMapsByMax(left.positive, right.positive);
  const negative = mergeNumberMapsByMax(left.negative, right.negative);

  if (
    Object.keys(positive).length === 0 &&
    Object.keys(negative).length === 0
  ) {
    return EMPTY_PN_COUNTER;
  }

  return Object.freeze({ negative, positive });
};

/**
 * Project a `PNCounterState` to its signed integer value (`sum(positive) - sum(negative)`).
 * Uses `BigInt` internally so intermediate sums never lose precision, clamping only
 * if the net value exceeds JavaScript safe-integer bounds.
 */
export const readPNCounter = (state: PNCounterState): number => {
  let total = 0n;

  for (const count of Object.values(state.positive)) {
    if (Number.isSafeInteger(count) && count > 0) total += BigInt(count);
  }
  for (const count of Object.values(state.negative)) {
    if (Number.isSafeInteger(count) && count > 0) total -= BigInt(count);
  }

  return clampBigIntToSafeNumber(total);
};

/**
 * Per-member Observed-Remove Set (`OR-Set`) entry bounded to `O(writers)` space.
 * A member is present iff at least one writer satisfies `adds[writer] > removed[writer]`.
 */
export type ORSetEntry<T extends EditorJsonValue = EditorJsonValue> = Readonly<{
  adds: Readonly<Record<string, RecordStamp>>;
  removed: Readonly<Record<string, RecordStamp>>;
  value: T;
}>;

/**
 * Pure Observed-Remove Set (`OR-Set`) join-semilattice keyed by canonical JSON member identity.
 * Concurrent add + remove converges to add-wins regardless of Lamport clock skew.
 */
export type ORSetState<T extends EditorJsonValue = EditorJsonValue> = Readonly<
  Record<string, ORSetEntry<T>>
>;

const EMPTY_OR_SET: ORSetState<never> = Object.freeze({});

const canonicalValueFromKey = <T extends EditorJsonValue>(
  memberKey: string,
  fallback: T
): T => {
  try {
    return JSON.parse(memberKey) as T;
  } catch {
    return cloneJson(fallback);
  }
};

/** Create an empty frozen `ORSetState`. */
export const createORSet = <
  T extends EditorJsonValue = EditorJsonValue,
>(): ORSetState<T> => EMPTY_OR_SET;

const freezeSortedORSet = <T extends EditorJsonValue>(
  entries: Readonly<Record<string, ORSetEntry<T>>>
): ORSetState<T> => {
  const keys = Object.keys(entries).sort();

  if (keys.length === 0) return EMPTY_OR_SET;

  const sorted: Record<string, ORSetEntry<T>> = {};

  for (const key of keys) {
    const entry = entries[key];

    if (entry) sorted[key] = entry;
  }

  return Object.freeze(sorted);
};

/** Add `value` to an `ORSetState` under a writer's monotonic `RecordStamp`. */
export const addORSet = <T extends EditorJsonValue>(
  state: ORSetState<T>,
  value: T,
  stamp: RecordStamp
): ORSetState<T> => {
  if (typeof stamp !== 'string' || stamp.length === 0) {
    throw new TypeError('ORSet stamp must be a non-empty string.');
  }

  const memberKey = canonicalRecordJson(value);
  const writer = extractRecordStampWriter(stamp);
  assertSafeActorKey(writer, 'ORSet writer');

  const existing = state[memberKey];
  const prevAdd = existing?.adds[writer] ?? null;

  if (prevAdd !== null && compareRecordStamp(prevAdd, stamp) >= 0) {
    return state;
  }

  const nextEntry: ORSetEntry<T> = Object.freeze({
    adds: freezeSortedStampMap({ ...existing?.adds, [writer]: stamp }),
    removed: existing?.removed ?? Object.freeze({}),
    value: canonicalValueFromKey(memberKey, value),
  });

  return freezeSortedORSet({ ...state, [memberKey]: nextEntry });
};

/**
 * Observe-remove `value` from an `ORSetState`.
 * - When `observed` is omitted, tombstones every writer add stamp currently present in `state`.
 * - When `observed` is supplied, tombstones only those observed writer add stamps (creating a
 *   tombstone-only entry if `value` is absent from `state`, and acting as a no-op if `observed` is empty).
 */
export const removeORSet = <T extends EditorJsonValue>(
  state: ORSetState<T>,
  value: T,
  observed?: Readonly<Record<string, RecordStamp>>
): ORSetState<T> => {
  const memberKey = canonicalRecordJson(value);
  const existing = state[memberKey];

  const toRemove = observed ?? existing?.adds;

  if (!toRemove) return state;

  const removeKeys = Object.keys(toRemove);

  if (removeKeys.length === 0) return state;

  const nextRemoved: Record<string, RecordStamp> = {
    ...existing?.removed,
  };
  let changed = !existing;

  for (const writer of removeKeys) {
    assertSafeActorKey(writer, 'ORSet writer');
    const stamp = toRemove[writer];

    if (typeof stamp !== 'string' || stamp.length === 0) continue;
    const prev = nextRemoved[writer] ?? null;

    if (prev === null || compareRecordStamp(stamp, prev) > 0) {
      nextRemoved[writer] = stamp;
      changed = true;
    }
  }

  if (!changed) return state;

  const nextEntry: ORSetEntry<T> = Object.freeze({
    adds: existing?.adds ?? Object.freeze({}),
    removed: freezeSortedStampMap(nextRemoved),
    value: canonicalValueFromKey(memberKey, value),
  });

  return freezeSortedORSet({ ...state, [memberKey]: nextEntry });
};

/** Join two `ORSetState` snapshots via pointwise `max` on `adds` and `removed`. */
export const mergeORSet = <T extends EditorJsonValue>(
  left: ORSetState<T>,
  right: ORSetState<T>
): ORSetState<T> => {
  if (left === right) return left;

  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);

  if (keys.size === 0) return EMPTY_OR_SET;

  const merged: Record<string, ORSetEntry<T>> = {};

  for (const key of [...keys].sort()) {
    const a = left[key];
    const b = right[key];

    if (a && b) {
      merged[key] = Object.freeze({
        adds: mergeStampMapsByMax(a.adds, b.adds),
        removed: mergeStampMapsByMax(a.removed, b.removed),
        value: canonicalValueFromKey(key, a.value),
      });
    } else if (a) {
      merged[key] = a;
    } else if (b) {
      merged[key] = b;
    }
  }

  return Object.freeze(merged);
};

/** Return the currently observed per-writer add stamps for `value` in `state`. */
export const observeORSetAdds = <T extends EditorJsonValue>(
  state: ORSetState<T>,
  value: T
): Readonly<Record<string, RecordStamp>> => {
  const entry = state[canonicalRecordJson(value)];

  return entry ? entry.adds : Object.freeze({});
};

const isORSetEntryLive = (entry: ORSetEntry): boolean => {
  for (const [writer, addStamp] of Object.entries(entry.adds)) {
    const removedStamp = entry.removed[writer] ?? null;

    if (compareRecordStamp(addStamp, removedStamp) > 0) {
      return true;
    }
  }

  return false;
};

/** Test whether `value` is currently live in an `ORSetState`. */
export const hasORSet = <T extends EditorJsonValue>(
  state: ORSetState<T>,
  value: T
): boolean => {
  const entry = state[canonicalRecordJson(value)];

  return entry ? isORSetEntryLive(entry) : false;
};

/** Materialize the canonically sorted list of live values in an `ORSetState`. */
export const readORSet = <T extends EditorJsonValue>(
  state: ORSetState<T>
): readonly T[] => {
  const live: T[] = [];

  for (const entry of Object.values(state)) {
    if (isORSetEntryLive(entry)) {
      live.push(cloneJson(entry.value));
    }
  }

  return Object.freeze(normalizeV4SetValues(live) as T[]);
};

/**
 * Stamp-keyed embedded counter cell for `#1` `RecordCrdtFieldCell`.
 * Keys have the form `<RecordStamp>#<stepIndex>` so multiple composed steps inside one
 * oplog entry remain uniquely addressable and idempotent, and entries strictly dominated
 * by monotone reset/drop/scalar thresholds are pruned on merge.
 */
export type RecordCrdtCounterCell = Readonly<{
  negative: Readonly<Record<string, number>>;
  positive: Readonly<Record<string, number>>;
}>;

export const createCounterSlotKey = (
  stamp: RecordStamp,
  stepIndex = 0
): string => `${stamp}#${stepIndex.toString(36).padStart(6, '0')}`;

const counterSlotStamp = (slotKey: string): RecordStamp => {
  const hashIndex = slotKey.lastIndexOf('#');

  return hashIndex === -1 ? slotKey : slotKey.slice(0, hashIndex);
};

export const mergeRecordCrdtCounterCell = (
  left: RecordCrdtCounterCell | undefined,
  right: RecordCrdtCounterCell | undefined
): RecordCrdtCounterCell | undefined => {
  if (!left) return right;
  if (!right) return left;

  const positive = mergeNumberMapsByMax(left.positive, right.positive);
  const negative = mergeNumberMapsByMax(left.negative, right.negative);

  if (
    Object.keys(positive).length === 0 &&
    Object.keys(negative).length === 0
  ) {
    return undefined;
  }

  return Object.freeze({ negative, positive });
};

/**
 * Prune contribution slots whose stamp is `<= threshold` (monotone reset/drop/scalar bound).
 * Because thresholds only advance monotonically under `maxRecordStamp`, pruning preserves
 * strict join-semilattice commutativity, associativity, and idempotency.
 */
export const pruneRecordCrdtCounterCell = (
  cell: RecordCrdtCounterCell | undefined,
  threshold: RecordStamp | null
): RecordCrdtCounterCell | undefined => {
  if (!cell || threshold === null) return cell;

  const filterMap = (
    map: Readonly<Record<string, number>>
  ): Readonly<Record<string, number>> => {
    const kept: Record<string, number> = {};

    for (const [slot, amount] of Object.entries(map)) {
      if (compareRecordStamp(counterSlotStamp(slot), threshold) > 0) {
        kept[slot] = amount;
      }
    }

    return freezeSortedNumberMap(kept);
  };

  const positive = filterMap(cell.positive);
  const negative = filterMap(cell.negative);

  if (
    Object.keys(positive).length === 0 &&
    Object.keys(negative).length === 0
  ) {
    return undefined;
  }

  return Object.freeze({ negative, positive });
};

export const sumRecordCrdtCounterCell = (
  cell: RecordCrdtCounterCell,
  minExclusiveStamp: RecordStamp | null
): Readonly<{
  hasLiveSlot: boolean;
  maxLiveStamp: RecordStamp | null;
  sum: bigint;
}> => {
  let sum = 0n;
  let hasLiveSlot = false;
  let maxLiveStamp: RecordStamp | null = null;

  for (const [slot, amount] of Object.entries(cell.positive)) {
    const slotStamp = counterSlotStamp(slot);

    if (
      minExclusiveStamp !== null &&
      compareRecordStamp(slotStamp, minExclusiveStamp) <= 0
    ) {
      continue;
    }
    if (Number.isSafeInteger(amount) && amount > 0) {
      sum += BigInt(amount);
      hasLiveSlot = true;
      if (
        maxLiveStamp === null ||
        compareRecordStamp(slotStamp, maxLiveStamp) > 0
      ) {
        maxLiveStamp = slotStamp;
      }
    }
  }
  for (const [slot, amount] of Object.entries(cell.negative)) {
    const slotStamp = counterSlotStamp(slot);

    if (
      minExclusiveStamp !== null &&
      compareRecordStamp(slotStamp, minExclusiveStamp) <= 0
    ) {
      continue;
    }
    if (Number.isSafeInteger(amount) && amount > 0) {
      sum -= BigInt(amount);
      hasLiveSlot = true;
      if (
        maxLiveStamp === null ||
        compareRecordStamp(slotStamp, maxLiveStamp) > 0
      ) {
        maxLiveStamp = slotStamp;
      }
    }
  }

  return { hasLiveSlot, maxLiveStamp, sum };
};
