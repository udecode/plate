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

/** Compose two sequential `V4RecordPropDelta` objects (`first` followed by `second`). */
export const composeRecordPropDeltas = (
  first: V4RecordPropDelta,
  second: V4RecordPropDelta
): V4RecordPropDelta => {
  const remainingFirst = stripOverriddenRecordPropDelta(first, second);
  const set: JsonRecord = {
    ...(remainingFirst.set ? cloneJson(remainingFirst.set) : {}),
    ...(second.set ? cloneJson(second.set) : {}),
  };
  const unset = new Set<string>([
    ...(remainingFirst.unset ?? []),
    ...(second.unset ?? []),
  ]);

  for (const key of Object.keys(second.set ?? {})) unset.delete(key);

  const increment: Record<string, number> = {};

  if (remainingFirst.increment) {
    for (const [key, amount] of Object.entries(remainingFirst.increment)) {
      if (amount !== 0) increment[key] = amount;
    }
  }

  if (second.increment) {
    for (const [key, amount] of Object.entries(second.increment)) {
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

      const combined = clampSafeIntSum(increment[key] ?? 0, amount);

      if (combined === 0) delete increment[key];
      else increment[key] = combined;
    }
  }

  const add: Record<string, unknown[]> = {};
  const remove: Record<string, unknown[]> = {};
  const setKeys = new Set([
    ...Object.keys(remainingFirst.add ?? {}),
    ...Object.keys(remainingFirst.remove ?? {}),
    ...Object.keys(second.add ?? {}),
    ...Object.keys(second.remove ?? {}),
  ]);

  for (const key of setKeys) {
    if (
      Object.hasOwn(set, key) ||
      unset.has(key) ||
      Object.hasOwn(increment, key) ||
      Object.hasOwn(second.set ?? {}, key) ||
      second.unset?.includes(key) ||
      Object.hasOwn(second.increment ?? {}, key)
    ) {
      continue;
    }

    const added = normalizeV4SetValues([
      ...subtractV4SetValues(
        remainingFirst.add?.[key] ?? [],
        second.remove?.[key] ?? []
      ),
      ...(second.add?.[key] ?? []),
    ]);
    const removed = normalizeV4SetValues([
      ...subtractV4SetValues(
        remainingFirst.remove?.[key] ?? [],
        second.add?.[key] ?? []
      ),
      ...(second.remove?.[key] ?? []),
    ]);

    if (added.length > 0) add[key] = added;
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
