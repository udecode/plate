import { cloneJson, type JsonRecord } from '../json';
import { stripOverriddenPropDelta } from './text-ot';
import {
  applyPropDeltaToRecord,
  isEmptyPropDelta,
  isSafeV4Key,
  normalizeV4SetValues,
  subtractV4SetValues,
  type V4RecordPropDelta,
} from './types';

const RECORD_DELTA_OPTIONS = Object.freeze({
  allowReservedNodeKeys: true,
  keepEmptySet: true,
});

const clampSafeIntSum = (base: number, delta: number): number => {
  const sum = BigInt(base) + BigInt(delta);

  if (sum > BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER;
  if (sum < BigInt(Number.MIN_SAFE_INTEGER)) return Number.MIN_SAFE_INTEGER;

  return Number(sum);
};

export const isEmptyRecordPropDelta = (delta: V4RecordPropDelta): boolean =>
  isEmptyPropDelta(delta) &&
  (!delta.increment || Object.keys(delta.increment).length === 0);

export const touchedRecordDeltaKeys = (
  delta: V4RecordPropDelta
): ReadonlySet<string> => {
  const keys = new Set<string>();

  if (delta.set) for (const key of Object.keys(delta.set)) keys.add(key);
  if (delta.unset) for (const key of delta.unset) keys.add(key);
  if (delta.add) for (const key of Object.keys(delta.add)) keys.add(key);
  if (delta.remove) for (const key of Object.keys(delta.remove)) keys.add(key);
  if (delta.increment) {
    for (const key of Object.keys(delta.increment)) keys.add(key);
  }

  return keys;
};

export const applyRecordPropDelta = (
  base: Readonly<JsonRecord>,
  delta: V4RecordPropDelta
): JsonRecord => {
  const next = applyPropDeltaToRecord(base, delta, RECORD_DELTA_OPTIONS);

  if (delta.increment) {
    for (const [key, amount] of Object.entries(delta.increment)) {
      if (!isSafeV4Key(key)) {
        throw new Error(`Invalid v4 record increment key "${String(key)}".`);
      }
      if (typeof amount !== 'number' || !Number.isSafeInteger(amount)) {
        throw new Error(
          `Invalid v4 record increment "${key}": expected safe integer.`
        );
      }
      if (amount === 0) continue;

      const current = next[key];
      const baseInt =
        typeof current === 'number' && Number.isSafeInteger(current)
          ? current
          : 0;

      next[key] = clampSafeIntSum(baseInt, amount);
    }
  }

  return next;
};

export const stripOverriddenRecordPropDelta = (
  earlier: V4RecordPropDelta,
  later: V4RecordPropDelta
): V4RecordPropDelta => {
  const baseStripped = stripOverriddenPropDelta(
    earlier,
    later,
    RECORD_DELTA_OPTIONS
  );

  // Strip scalar set/unset from earlier when later applies a set/unset, and keep
  // earlier increment only if later does not overwrite the same key with set/unset.
  const increment: Record<string, number> = {};

  if (earlier.increment) {
    for (const [key, amount] of Object.entries(earlier.increment)) {
      if (amount === 0) continue;
      if (
        Object.hasOwn(later.set ?? {}, key) ||
        later.unset?.includes(key) ||
        Object.hasOwn(later.add ?? {}, key) ||
        Object.hasOwn(later.remove ?? {}, key)
      ) {
        continue;
      }
      increment[key] = amount;
    }
  }

  return {
    ...baseStripped,
    ...(Object.keys(increment).length > 0 ? { increment } : {}),
  };
};

const normalizeRecordPropDelta = (
  delta: V4RecordPropDelta
): V4RecordPropDelta => {
  const set: JsonRecord = delta.set ? cloneJson(delta.set) : {};
  const unset = new Set<string>(delta.unset);
  const add: Record<string, unknown[]> = {};
  const remove: Record<string, unknown[]> = {};
  const increment: Record<string, number> = {};

  for (const key of Object.keys(set)) unset.delete(key);

  const scalarKeys = new Set<string>([...Object.keys(set), ...unset]);

  for (const key of scalarKeys) {
    const addValues =
      delta.add && Object.hasOwn(delta.add, key) ? delta.add[key] : undefined;
    const removeValues =
      delta.remove && Object.hasOwn(delta.remove, key)
        ? delta.remove[key]
        : undefined;
    const incAmount =
      delta.increment && Object.hasOwn(delta.increment, key)
        ? delta.increment[key]
        : undefined;

    if (
      addValues === undefined &&
      removeValues === undefined &&
      (incAmount === undefined || incAmount === 0)
    ) {
      continue;
    }

    const baseRec: JsonRecord = Object.hasOwn(set, key)
      ? { [key]: set[key] }
      : {};
    const applied = applyRecordPropDelta(baseRec, {
      ...(addValues !== undefined ? { add: { [key]: addValues } } : {}),
      ...(removeValues !== undefined
        ? { remove: { [key]: removeValues } }
        : {}),
      ...(incAmount !== undefined && incAmount !== 0
        ? { increment: { [key]: incAmount } }
        : {}),
    });

    if (Object.hasOwn(applied, key)) {
      set[key] = applied[key];
      unset.delete(key);
    } else {
      delete set[key];
      unset.add(key);
    }
  }

  const remainingSetKeys = new Set<string>([
    ...Object.keys(delta.add ?? {}),
    ...Object.keys(delta.remove ?? {}),
  ]);

  for (const key of remainingSetKeys) {
    if (scalarKeys.has(key)) continue;

    const hasAdd = Object.hasOwn(delta.add ?? {}, key);
    const incAmount =
      delta.increment && Object.hasOwn(delta.increment, key)
        ? delta.increment[key]
        : undefined;

    if (hasAdd && incAmount !== undefined && incAmount !== 0) {
      set[key] = incAmount;
      continue;
    }

    const rem = normalizeV4SetValues(delta.remove?.[key] ?? []);
    const added = normalizeV4SetValues(
      subtractV4SetValues(delta.add?.[key] ?? [], rem)
    );

    if (hasAdd) add[key] = added;
    if (rem.length > 0) remove[key] = rem;
  }

  if (delta.increment) {
    for (const [key, amount] of Object.entries(delta.increment)) {
      if (amount === 0 || scalarKeys.has(key) || Object.hasOwn(set, key)) {
        continue;
      }
      increment[key] = amount;
    }
  }

  return {
    ...(Object.keys(add).length > 0 ? { add } : {}),
    ...(Object.keys(increment).length > 0 ? { increment } : {}),
    ...(Object.keys(remove).length > 0 ? { remove } : {}),
    ...(Object.keys(set).length > 0 ? { set } : {}),
    ...(unset.size > 0 ? { unset: [...unset].sort() } : {}),
  };
};

/** Compose two sequential `V4RecordPropDelta` objects (`first` followed by `second`). */
export const composeRecordPropDeltas = (
  first: V4RecordPropDelta,
  second: V4RecordPropDelta
): V4RecordPropDelta => {
  const normFirst = normalizeRecordPropDelta(first);
  const normSecond = normalizeRecordPropDelta(second);
  const remainingFirst = stripOverriddenRecordPropDelta(normFirst, normSecond);
  const set: JsonRecord = {
    ...(remainingFirst.set ? cloneJson(remainingFirst.set) : {}),
    ...(normSecond.set ? cloneJson(normSecond.set) : {}),
  };
  const unset = new Set<string>([
    ...(remainingFirst.unset ?? []),
    ...(normSecond.unset ?? []),
  ]);

  for (const key of Object.keys(normSecond.set ?? {})) unset.delete(key);

  const increment: Record<string, number> = {};

  if (remainingFirst.increment) {
    for (const [key, amount] of Object.entries(remainingFirst.increment)) {
      if (amount !== 0) increment[key] = amount;
    }
  }

  if (normSecond.increment) {
    for (const [key, amount] of Object.entries(normSecond.increment)) {
      if (amount === 0) continue;

      if (Object.hasOwn(set, key)) {
        const cur = set[key];
        const baseInt =
          typeof cur === 'number' && Number.isSafeInteger(cur) ? cur : 0;

        set[key] = clampSafeIntSum(baseInt, amount);
        continue;
      }
      if (unset.has(key)) {
        unset.delete(key);
        set[key] = amount;
        continue;
      }
      if (Object.hasOwn(normFirst.add ?? {}, key)) {
        set[key] = amount;
        continue;
      }

      const combined = clampSafeIntSum(increment[key] ?? 0, amount);

      if (combined === 0) delete increment[key];
      else increment[key] = combined;
    }
  }

  const add: Record<string, unknown[]> = {};
  const remove: Record<string, unknown[]> = {};
  const setKeys = new Set([
    ...Object.keys(normFirst.add ?? {}),
    ...Object.keys(remainingFirst.add ?? {}),
    ...Object.keys(remainingFirst.remove ?? {}),
    ...Object.keys(normSecond.add ?? {}),
    ...Object.keys(normSecond.remove ?? {}),
  ]);

  for (const key of setKeys) {
    if (
      Object.hasOwn(set, key) ||
      unset.has(key) ||
      Object.hasOwn(increment, key) ||
      Object.hasOwn(normSecond.set ?? {}, key) ||
      normSecond.unset?.includes(key) ||
      Object.hasOwn(normSecond.increment ?? {}, key)
    ) {
      continue;
    }

    const hasAdd =
      Object.hasOwn(normFirst.add ?? {}, key) ||
      Object.hasOwn(normSecond.add ?? {}, key);
    const added = normalizeV4SetValues([
      ...subtractV4SetValues(
        remainingFirst.add?.[key] ?? [],
        normSecond.remove?.[key] ?? []
      ),
      ...(normSecond.add?.[key] ?? []),
    ]);
    const removed = normalizeV4SetValues([
      ...subtractV4SetValues(
        remainingFirst.remove?.[key] ?? [],
        normSecond.add?.[key] ?? []
      ),
      ...(normSecond.remove?.[key] ?? []),
    ]);

    if (added.length > 0 || hasAdd) add[key] = added;
    if (removed.length > 0) remove[key] = removed;
  }

  return {
    ...(Object.keys(add).length > 0 ? { add } : {}),
    ...(Object.keys(increment).length > 0 ? { increment } : {}),
    ...(Object.keys(remove).length > 0 ? { remove } : {}),
    ...(Object.keys(set).length > 0 ? { set } : {}),
    ...(unset.size > 0 ? { unset: [...unset].sort() } : {}),
  };
};
