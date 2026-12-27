import { isRecord, isPrototypeKey } from '../values';

export const ENTITY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

const isSafeKey = (key: string): boolean =>
  key.length > 0 && key.length <= 128 && !isPrototypeKey(key);

export const isValidActorId = (actorId: string): boolean =>
  isSafeKey(actorId) && actorId.trim() === actorId && !/\s/.test(actorId);

export const clampInt = (value: number, min: number, max: number): number => {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.floor(value)));
};

export const createNullRecord = <V>(): Record<string, V> =>
  Object.create(null) as Record<string, V>;

export const cloneJsonValue = <T>(value: T): T => {
  if (Array.isArray(value)) {
    return value.map((item) => cloneJsonValue(item)) as T;
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (isPrototypeKey(k)) continue;
      out[k] = cloneJsonValue(v);
    }
    return out as T;
  }
  return value;
};
