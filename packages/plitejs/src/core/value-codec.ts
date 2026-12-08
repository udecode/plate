import type { Descendant } from '../interfaces';
import type {
  EditorEffect,
  EditorEffectHistoryKind,
  EditorEffectType,
  EditorValuePersistence,
  SerializedEditorEffect,
  SerializedEditorValue,
} from '../interfaces/editor';
import type { EditorJsonValue } from '../interfaces/json';
import { lazyRootOf } from './change/lazy-root';
import {
  cloneValue,
  freezeOwnedJsonValue,
  isOwnedArray,
  isOwnedJsonValue,
  ownJsonValue,
} from './clone';
import { getEffectTypeRuntime } from './state-handles';
import { createEditorEffect } from './transaction-values';

const getFunctionSource = (value: object) =>
  Function.prototype.toString.call(value);
const arrayConstructorSource = getFunctionSource(Array);
const objectConstructorSource = getFunctionSource(Object);

const hasIntrinsicConstructor = (
  prototype: object,
  constructorSource: string
) => {
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'constructor');

  return (
    Object.hasOwn(descriptor ?? {}, 'value') &&
    typeof descriptor?.value === 'function' &&
    getFunctionSource(descriptor.value) === constructorSource
  );
};

// This realm's prototypes pass by identity. Any other prototype passes when it
// looks intrinsic, so a plain value from another realm reads as one.
const isObjectPrototype = (prototype: object | null) =>
  prototype === null ||
  prototype === Object.prototype ||
  (Object.getPrototypeOf(prototype) === null &&
    hasIntrinsicConstructor(prototype, objectConstructorSource));

const isArrayPrototype = (prototype: object | null) =>
  prototype === Array.prototype ||
  (prototype !== null &&
    hasIntrinsicConstructor(prototype, arrayConstructorSource) &&
    isObjectPrototype(Object.getPrototypeOf(prototype)));

/**
 * Read one strict JSON array without traversing its values.
 *
 * @internal
 */
export const getEditorJsonArrayItems = (
  value: unknown
): readonly unknown[] | null => {
  if (
    !Array.isArray(value) ||
    !isArrayPrototype(Object.getPrototypeOf(value))
  ) {
    return null;
  }

  const len = value.length;
  const keys = Reflect.ownKeys(value);

  if (
    keys.length !== len + 1 ||
    (keys[len] !== 'length' && !keys.includes('length'))
  ) {
    return null;
  }

  const items = new Array<unknown>(len);

  for (let index = 0; index < len; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, index);

    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) {
      return null;
    }

    items[index] = descriptor.value;
  }

  return items;
};

const LAZY_JSON_FIELDS = new WeakMap<
  object,
  Map<string, { readonly value: unknown }>
>();

/** @internal */
export const setLazyJsonField = (
  target: object,
  key: string,
  field: { readonly value: unknown }
) => {
  Object.defineProperty(target, key, {
    enumerable: true,
    get: () => field.value,
  });

  const fields = LAZY_JSON_FIELDS.get(target) ?? new Map();

  fields.set(key, field);
  LAZY_JSON_FIELDS.set(target, fields);
};

/**
 * Read one strict JSON record without traversing its values.
 *
 * @internal
 */
export const getEditorJsonRecordEntries = (
  value: unknown,
  only?: (key: string) => boolean
): ReadonlyArray<readonly [string, unknown]> | null => {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    !isObjectPrototype(Object.getPrototypeOf(value))
  ) {
    return null;
  }

  const entries: Array<readonly [string, unknown]> = [];

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') return null;
    if (only && !only(key)) continue;

    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor?.enumerable) return null;
    if (Object.hasOwn(descriptor, 'value')) {
      entries.push([key, descriptor.value]);
      continue;
    }

    const lazy =
      lazyRootOf(value, key) ?? LAZY_JSON_FIELDS.get(value)?.get(key);

    if (!lazy) return null;
    entries.push([key, lazy.value]);
  }

  return entries;
};

export const isEditorJsonValue = (
  value: unknown,
  seen?: WeakSet<object>,
  depth = 0
): value is EditorJsonValue => {
  if (value === null) return true;

  switch (typeof value) {
    case 'boolean':
    case 'string': {
      return true;
    }
    case 'number': {
      return Number.isFinite(value) && !Object.is(value, -0);
    }
    case 'object': {
      const owned: boolean = isOwnedJsonValue(value);

      if (owned) {
        return true;
      }
      const nextSeen = seen ?? (depth > 8 ? new WeakSet<object>() : undefined);

      if (nextSeen) {
        if (nextSeen.has(value)) return false;
        nextSeen.add(value);
      }

      try {
        if (Array.isArray(value)) {
          if (!isArrayPrototype(Object.getPrototypeOf(value))) return false;
          const len = value.length;
          const keys = Reflect.ownKeys(value);

          if (
            keys.length !== len + 1 ||
            (keys[len] !== 'length' && !keys.includes('length'))
          ) {
            return false;
          }

          let allOwned = isOwnedArray(value) || Object.isFrozen(value);

          for (let index = 0; index < len; index += 1) {
            const descriptor = Object.getOwnPropertyDescriptor(value, index);

            if (
              !descriptor?.enumerable ||
              !Object.hasOwn(descriptor, 'value')
            ) {
              return false;
            }
            const item = descriptor.value;

            if (!isEditorJsonValue(item, nextSeen, depth + 1)) return false;
            if (
              allOwned &&
              item !== null &&
              typeof item === 'object' &&
              !isOwnedJsonValue(item)
            ) {
              allOwned = false;
            }
          }
          if (allOwned) ownJsonValue(value);

          return true;
        }

        if (!isObjectPrototype(Object.getPrototypeOf(value))) return false;
        const keys = Reflect.ownKeys(value);
        let allOwned = Object.isFrozen(value);
        const lazyFields = LAZY_JSON_FIELDS.get(value);

        for (const key of keys) {
          if (typeof key !== 'string') return false;
          const descriptor = Object.getOwnPropertyDescriptor(value, key);

          if (!descriptor?.enumerable) return false;
          let item: unknown;

          if (Object.hasOwn(descriptor, 'value')) {
            item = descriptor.value;
          } else {
            const lazy = lazyRootOf(value, key) ?? lazyFields?.get(key);

            if (!lazy) return false;
            item = lazy.value;
          }
          if (!isEditorJsonValue(item, nextSeen, depth + 1)) return false;
          if (
            allOwned &&
            item !== null &&
            typeof item === 'object' &&
            !isOwnedJsonValue(item)
          ) {
            allOwned = false;
          }
        }
        if (allOwned) ownJsonValue(value);

        return true;
      } finally {
        nextSeen?.delete(value);
      }
    }
    default: {
      return false;
    }
  }
};

const hasComparedPair = (
  compared: WeakMap<object, WeakSet<object>>,
  left: object,
  right: object
) => {
  const rights = compared.get(left);

  if (rights?.has(right)) return true;

  if (rights) {
    rights.add(right);
  } else {
    compared.set(left, new WeakSet([right]));
  }

  return false;
};

const areJsonValuesStructurallyEqual = (
  left: unknown,
  right: unknown,
  compared = new WeakMap<object, WeakSet<object>>()
): boolean => {
  if (Object.is(left, right)) return true;
  if (
    left === null ||
    right === null ||
    typeof left !== typeof right ||
    typeof left !== 'object' ||
    typeof right !== 'object' ||
    Array.isArray(left) !== Array.isArray(right)
  ) {
    return false;
  }
  if (hasComparedPair(compared, left, right)) return true;

  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, index) =>
        areJsonValuesStructurallyEqual(item, right[index], compared)
      )
    );
  }

  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord);

  return (
    leftKeys.length === Object.keys(rightRecord).length &&
    leftKeys.every(
      (key) =>
        Object.hasOwn(rightRecord, key) &&
        areJsonValuesStructurallyEqual(
          leftRecord[key],
          rightRecord[key],
          compared
        )
    )
  );
};

export const areEditorJsonValuesEqual = (
  left: unknown,
  right: unknown
): boolean => {
  if (Object.is(left, right)) return true;
  if (!isEditorJsonValue(left) || !isEditorJsonValue(right)) return false;

  return areJsonValuesStructurallyEqual(left, right);
};

type Text = Extract<Descendant, { text: string }>;

export const textPropertiesEqual = (left: Text, right: Text) => {
  let leftCount = 0;

  for (const key in left) {
    if (key === 'text' || !Object.hasOwn(left, key)) continue;
    const leftValue = left[key];

    if (leftValue === undefined) continue;
    leftCount += 1;
    if (!Object.hasOwn(right, key)) return false;
    const rightValue = right[key];

    if (
      !Object.is(leftValue, rightValue) &&
      !areEditorJsonValuesEqual(leftValue, rightValue)
    ) {
      return false;
    }
  }

  let rightCount = 0;

  for (const key in right) {
    if (key === 'text' || !Object.hasOwn(right, key)) continue;
    if (right[key] === undefined) continue;
    rightCount += 1;
    if (rightCount > leftCount) return false;
  }

  return leftCount === rightCount;
};

export const cloneEditorJsonValue = <T>(value: T): T => cloneValue(value);

/**
 * Validate, detach, and freeze JSON-compatible data in one pass.
 *
 * @internal
 */
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const UNIQUE_OWNED_LISTS = new WeakSet<object>();

export const isUniqueOwnedList = (value: unknown): boolean =>
  value !== null && typeof value === 'object' && UNIQUE_OWNED_LISTS.has(value);

export const snapshotEditorJsonValue = <T>(
  value: T,
  label: string,
  options?: Readonly<{ detach?: boolean }>
): T => {
  const detach = options?.detach === true;
  let reusedOwned = false;
  const invalid: () => never = () => {
    throw new Error(`${label} must encode to JSON-compatible data.`);
  };
  const clone = (
    input: unknown,
    seen: WeakSet<object> | undefined,
    depth: number
  ): unknown => {
    if (input === null) return null;

    switch (typeof input) {
      case 'boolean':
      case 'string': {
        return input;
      }
      case 'number': {
        if (!Number.isFinite(input) || Object.is(input, -0)) invalid();

        return input;
      }
      case 'object': {
        const owned: boolean = !detach && isOwnedJsonValue(input);

        if (owned) {
          reusedOwned = true;

          return input;
        }
        const nextSeen =
          seen ?? (depth > 8 ? new WeakSet<object>() : undefined);

        if (nextSeen) {
          if (nextSeen.has(input)) invalid();
          nextSeen.add(input);
        }

        try {
          if (Array.isArray(input)) {
            if (!isArrayPrototype(Object.getPrototypeOf(input))) invalid();
            const len = input.length;
            const out = new Array<unknown>(len);

            if (IS_PRODUCTION) {
              for (let index = 0; index < len; index += 1) {
                const item = input[index];

                if (item === undefined) invalid();
                out[index] = clone(item, nextSeen, depth + 1);
              }
            } else {
              const keys = Reflect.ownKeys(input);

              if (
                keys.length !== len + 1 ||
                (keys[len] !== 'length' && !keys.includes('length'))
              ) {
                invalid();
              }
              for (let index = 0; index < len; index += 1) {
                const descriptor = Object.getOwnPropertyDescriptor(
                  input,
                  index
                );

                if (
                  !descriptor?.enumerable ||
                  !Object.hasOwn(descriptor, 'value')
                ) {
                  invalid();
                }
                out[index] = clone(descriptor.value, nextSeen, depth + 1);
              }
            }

            const result = freezeOwnedJsonValue(out);

            if (!reusedOwned) UNIQUE_OWNED_LISTS.add(result);

            return result;
          }

          const proto = Object.getPrototypeOf(input);

          if (!isObjectPrototype(proto)) invalid();
          const out: Record<string, unknown> = {};
          const lazyFields = LAZY_JSON_FIELDS.get(input);

          if (
            IS_PRODUCTION &&
            proto === Object.prototype &&
            !lazyFields &&
            !lazyRootOf(input, 'children')
          ) {
            const record = input as Record<string, unknown>;

            for (const key in record) {
              if (!Object.hasOwn(record, key)) continue;
              const cloned = clone(record[key], nextSeen, depth + 1);

              if (key === '__proto__') {
                Object.defineProperty(out, key, {
                  configurable: true,
                  enumerable: true,
                  value: cloned,
                  writable: true,
                });
              } else {
                out[key] = cloned;
              }
            }

            return freezeOwnedJsonValue(out);
          }

          const keys = Reflect.ownKeys(input);

          for (const key of keys) {
            if (typeof key !== 'string') invalid();
            const descriptor = Object.getOwnPropertyDescriptor(input, key);

            if (!descriptor?.enumerable) invalid();
            let rawItem: unknown;

            if (Object.hasOwn(descriptor, 'value')) {
              rawItem = descriptor.value;
            } else {
              const lazy = lazyRootOf(input, key) ?? lazyFields?.get(key);

              if (!lazy) invalid();
              rawItem = lazy.value;
            }
            const cloned = clone(rawItem, nextSeen, depth + 1);

            if (key === '__proto__') {
              Object.defineProperty(out, key, {
                configurable: true,
                enumerable: true,
                value: cloned,
                writable: true,
              });
            } else {
              out[key] = cloned;
            }
          }

          return freezeOwnedJsonValue(out);
        } finally {
          nextSeen?.delete(input);
        }
      }
      default: {
        return invalid();
      }
    }
  };

  return clone(value, undefined, 0) as T;
};

const assertPersistenceVersion = (version: number) => {
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new Error(
      'Editor value persistence version must be a positive integer.'
    );
  }
};

const assertJsonValue = (value: unknown, label: string) => {
  if (!isEditorJsonValue(value)) {
    throw new Error(`${label} must encode to JSON-compatible data.`);
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** @internal */
export const normalizeEditorValuePersistence = <
  TValue,
  TEncoded extends EditorJsonValue = EditorJsonValue,
>(
  persistence: EditorValuePersistence<TValue, TEncoded>
): EditorValuePersistence<TValue, TEncoded> => {
  if (
    !persistence ||
    typeof persistence !== 'object' ||
    typeof persistence.decode !== 'function' ||
    typeof persistence.encode !== 'function'
  ) {
    throw new Error(
      'Editor value persistence requires decode and encode functions.'
    );
  }
  assertPersistenceVersion(persistence.version);

  const legacyDecoders = persistence.legacyDecoders
    ? Object.freeze({ ...persistence.legacyDecoders })
    : undefined;
  for (const [savedVersion, decode] of Object.entries(legacyDecoders ?? {})) {
    const version = Number(savedVersion);
    if (
      !Number.isSafeInteger(version) ||
      version < 1 ||
      version >= persistence.version ||
      typeof decode !== 'function'
    ) {
      throw new Error(
        'Editor value persistence legacy versions must be positive integers below the current version.'
      );
    }
  }

  return Object.freeze({
    decode: persistence.decode,
    encode: persistence.encode,
    ...(legacyDecoders ? { legacyDecoders } : {}),
    version: persistence.version,
  });
};

/** @internal */
const supportsEditorValuePersistenceVersion = <
  TValue,
  TEncoded extends EditorJsonValue,
>(
  persistence: EditorValuePersistence<TValue, TEncoded>,
  version: number
) =>
  version === persistence.version ||
  Object.hasOwn(persistence.legacyDecoders ?? {}, version);

export const encodeVersionedValue = <TValue, TEncoded extends EditorJsonValue>(
  persistence: EditorValuePersistence<TValue, TEncoded>,
  value: TValue,
  label: string
): SerializedEditorValue<TEncoded> =>
  snapshotEditorJsonValue(
    {
      value: persistence.encode(value),
      version: persistence.version,
    },
    label
  );

export const decodeVersionedValue = <TValue, TEncoded extends EditorJsonValue>(
  persistence: EditorValuePersistence<TValue, TEncoded>,
  input: unknown,
  label: string
): TValue => {
  if (
    !isRecord(input) ||
    !Object.hasOwn(input, 'value') ||
    !Number.isSafeInteger(input.version)
  ) {
    throw new Error(`Invalid ${label} envelope.`);
  }
  const version = input.version as number;
  if (!supportsEditorValuePersistenceVersion(persistence, version)) {
    const supported = [
      ...Object.keys(persistence.legacyDecoders ?? {}).map(Number),
      persistence.version,
    ].sort((left, right) => left - right);
    throw new Error(
      `Unsupported ${label} version ${String(version)}; expected ${supported.join(
        ' or '
      )}.`
    );
  }

  const decode =
    version === persistence.version
      ? persistence.decode
      : persistence.legacyDecoders?.[version];
  if (!decode) throw new Error(`Unsupported ${label} version.`);

  return decode(snapshotEditorJsonValue(input.value, 'Editor value'));
};

export const encodeEditorEffect = <TValue>(
  effect: EditorEffect<TValue>
): SerializedEditorEffect => {
  const { persist } = getEffectTypeRuntime(effect.type);

  if (!persist) {
    throw new Error(
      `Editor effect "${effect.type.key}" does not define persistence.`
    );
  }

  return Object.freeze({
    key: effect.type.key,
    ...encodeVersionedValue(
      persist,
      effect.value,
      `editor effect "${effect.type.key}"`
    ),
  });
};

export const decodeEditorEffect = <
  TValue,
  THistory extends EditorEffectHistoryKind = EditorEffectHistoryKind,
>(
  type: EditorEffectType<TValue, THistory>,
  input: unknown
): EditorEffect<TValue, THistory> => {
  if (!isRecord(input) || input.key !== type.key) {
    throw new Error(`Invalid editor effect "${type.key}" envelope.`);
  }
  const { persist } = getEffectTypeRuntime(type);

  if (!persist) {
    throw new Error(`Editor effect "${type.key}" does not define persistence.`);
  }

  return createEditorEffect(
    type,
    decodeVersionedValue(persist, input, `editor effect "${type.key}"`)
  );
};

export const assertEditorJsonValue = assertJsonValue;
