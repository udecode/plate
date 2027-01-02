type Limits = Readonly<Record<string, number>>;
type Result<T> = { ok: true; value: T } | { ok: false; error: string };
type Exists = (id: string, value?: unknown) => boolean;
type Parser<T> = (raw: unknown, limits: Limits, stored: boolean) => Result<T>;

type Field<T, P = T> = {
  parse: Parser<P>;
  merge?(before: T, patch: P | undefined): T;
  prune?: (value: T, exists: Exists) => T;
  invert?(before: T, patch: P): P;
};

export type RecordSchema<T, P = Partial<T>> = {
  read: (raw: unknown) => T;
  patch: (raw: unknown, limits?: Limits) => Result<P>;
  merge: (current: T, patch: P) => T;
  prune: (current: T, exists: Exists) => T;
  invert: (before: T, patch: P) => P;
};

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = (error: string): Result<never> => ({ error, ok: false });
const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

export const safeKey = (key: string) =>
  key !== '__proto__' && key !== 'constructor' && key !== 'prototype';

export function safeInput(raw: unknown) {
  const pending = [raw];
  const seen = new Set<object>();
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== 'object' || seen.has(value)) continue;
    seen.add(value);
    const proto = Object.getPrototypeOf(value);
    const base = Array.isArray(value) ? Array.prototype : Object.prototype;
    if (proto !== null && proto !== base) return false;
    for (const key of Object.getOwnPropertyNames(value)) {
      const own = Object.getOwnPropertyDescriptor(value, key);
      if (!safeKey(key) || !own || !('value' in own)) return false;
      pending.push(own.value);
    }
  }
  return true;
}

export const field = <T>(parse: Parser<T>): Field<T> => ({ parse });
const scalar = <T>(check: (value: unknown) => value is T, error: string) =>
  field((v) => (check(v) ? ok(v) : fail(error)));
export const int = (min: number, max: number, error: string) =>
  scalar(
    (v): v is number =>
      typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max,
    error
  );
export const str = (max: number, error: string) =>
  scalar((v): v is string => typeof v === 'string' && v.length <= max, error);
export const bool = (error: string) =>
  scalar((v) => typeof v === 'boolean', error);
export const enumOf = <T extends string>(
  values: readonly T[],
  error: string
) => {
  const allowed = new Set<string>(values);
  return scalar((v): v is T => typeof v === 'string' && allowed.has(v), error);
};

export function optional<T>(item: Field<T>, fallback?: T) {
  return {
    parse(raw, limits, stored): Result<T | undefined> {
      if (raw === undefined) return ok(undefined);
      const result = item.parse(raw, limits, stored);
      return stored && fallback !== undefined && !result.ok
        ? ok(undefined)
        : result;
    },
    invert: (before) => before ?? fallback,
  } satisfies Field<T | undefined>;
}

export const nullable = <T>(item: Field<T>) =>
  field<T | null>((raw, limits, stored) =>
    raw === null ? ok(null) : item.parse(raw, limits, stored)
  );

export type Shape<T> = { [K in keyof T]-?: { parse: Parser<T[K]> } };

export function object<T extends object>(
  fields: Shape<T>,
  error: string,
  partial = false
) {
  const keys = Object.keys(fields) as Array<keyof T & string>;
  return field<T>((raw, limits, stored) => {
    if (!isObject(raw)) return fail(error);
    const result = {} as T;
    for (const key of keys) {
      if (partial && raw[key] === undefined) continue;
      const parsed = fields[key].parse(raw[key], limits, stored);
      if (!parsed.ok) return parsed;
      if (parsed.value !== undefined) result[key] = parsed.value;
    }
    return ok(result);
  });
}

export function list<T>(
  item: Field<T>,
  options: {
    error: string;
    limit: string;
    unique?: (item: T) => string;
    duplicate?: string;
    ref?: (item: T, exists: Exists) => boolean;
    normalize?: (values: readonly T[]) => readonly T[];
  }
): Field<readonly T[]> {
  const { error, limit, unique, ref, normalize } = options;
  return {
    parse(raw, limits, stored) {
      if (!Array.isArray(raw) || raw.length > (limits[limit] ?? Infinity)) {
        return fail(error);
      }
      const result: T[] = [];
      const seen = new Set<string>();
      for (const entry of raw) {
        const parsed = item.parse(entry, limits, stored);
        if (!parsed.ok) return parsed;
        if (unique) {
          const key = unique(parsed.value);
          if (seen.has(key)) return fail(options.duplicate ?? error);
          seen.add(key);
        }
        result.push(parsed.value);
      }
      return ok(stored && normalize ? normalize(result) : result);
    },
    merge: (before, patch) =>
      normalize ? (patch ? normalize(patch) : [...before]) : (patch ?? before),
    prune: (values, exists) =>
      ref ? values.filter((v) => ref(v, exists)) : values,
  };
}

export function map<T>(
  key: Field<string>,
  item: Field<T>,
  options: {
    error: string;
    tolerant?: boolean;
    remove?: T;
    adjust?: (v: T) => T;
  }
): Field<Record<string, T>, Record<string, T | null>> {
  const entry = nullable(item);
  return {
    parse(raw, limits, stored) {
      const result: Record<string, T | null> = {};
      const skip = stored && options.tolerant;
      if (!isObject(raw)) return skip ? ok(result) : fail(options.error);
      for (const [id, value] of Object.entries(raw)) {
        const k = key.parse(id, limits, stored);
        const v = (stored ? item : entry).parse(value, limits, stored);
        if (skip && (!k.ok || !v.ok || value === options.remove)) continue;
        if (!k.ok) return k;
        if (!v.ok) return v;
        if (id === '__proto__') return fail(options.error);
        result[id] = v.value;
      }
      return ok(result);
    },
    merge(before, patch) {
      const result = { ...before };
      for (const [id, value] of Object.entries(patch ?? {})) {
        if (id === '__proto__' || !key.parse(id, {}, true).ok) continue;
        if (value === null || value === options.remove) delete result[id];
        else if (options.adjust) result[id] = options.adjust(value);
        else if (item.parse(value, {}, true).ok) result[id] = value;
      }
      return result;
    },
    prune: (values, exists) =>
      Object.fromEntries(
        Object.entries(values).filter(([id, v]) => exists(id, v))
      ),
    invert: (before, patch) =>
      Object.fromEntries(
        Object.keys(patch).map((id) => [
          id,
          (Object.hasOwn(before, id) ? before[id] : null) ?? null,
        ])
      ),
  };
}

export function record<
  T extends object,
  P extends Partial<Record<keyof T, unknown>> = Partial<T>,
>(
  fields: { [K in keyof T]-?: Field<T[K], P[K]> },
  empty: () => T,
  error: string,
  limits: Limits = {}
): RecordSchema<T, P> {
  const keys = Object.keys(fields) as Array<keyof T>;
  const shape = object<P>(fields as Shape<P>, error, true);
  return {
    read(raw) {
      const parsed = shape.parse(raw, limits, true);
      return parsed.ok ? { ...empty(), ...parsed.value } : empty();
    },
    patch(raw, bounds = limits) {
      if (!safeInput(raw)) return fail(error);
      return shape.parse(raw, { ...limits, ...bounds }, false);
    },
    merge(current, patch) {
      const result = {} as T;
      for (const key of keys) {
        const rule = fields[key];
        const next = patch[key];
        const update = next === undefined ? current[key] : next;
        const value = rule.merge ? rule.merge(current[key], next) : update;
        if (value !== undefined) result[key] = value as T[typeof key];
      }
      return result;
    },
    prune(current, exists) {
      const result = { ...current };
      for (const key of keys) {
        const { prune } = fields[key];
        if (prune) result[key] = prune(current[key], exists);
      }
      return result;
    },
    invert(before, patch) {
      const result: Partial<Record<keyof T, unknown>> = {};
      for (const key of keys) {
        const rule = fields[key];
        const value = patch[key];
        if (value === undefined) continue;
        const old = before[key];
        result[key] = rule.invert ? rule.invert(old, value) : old;
      }
      return result as P;
    },
  };
}
