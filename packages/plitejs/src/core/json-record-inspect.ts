const hasIntrinsicConstructor = (prototype: object): boolean => {
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'constructor');

  return (
    descriptor !== undefined &&
    Object.hasOwn(descriptor, 'value') &&
    !descriptor.enumerable &&
    typeof descriptor.value === 'function' &&
    descriptor.value.prototype === prototype
  );
};

const hasIntrinsicHasOwnProperty = (prototype: object): boolean => {
  const descriptor = Object.getOwnPropertyDescriptor(
    prototype,
    'hasOwnProperty'
  );

  return (
    descriptor !== undefined &&
    Object.hasOwn(descriptor, 'value') &&
    !descriptor.enumerable &&
    typeof descriptor.value === 'function'
  );
};

// This realm's prototypes pass by identity. Foreign prototypes pass when they
// satisfy ECMA-262 intrinsic Object.prototype / Array.prototype invariants.
/** @internal */
export const isObjectPrototype = (prototype: object | null): boolean =>
  prototype === null ||
  prototype === Object.prototype ||
  (Object.getPrototypeOf(prototype) === null &&
    hasIntrinsicConstructor(prototype) &&
    hasIntrinsicHasOwnProperty(prototype));

/** @internal */
export const isArrayPrototype = (prototype: object | null): boolean =>
  prototype === Array.prototype ||
  (prototype !== null &&
    Array.isArray(prototype) &&
    hasIntrinsicConstructor(prototype) &&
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

type LazyJsonField = Readonly<{ value: unknown }>;

const LAZY_JSON_FIELDS = new WeakMap<object, Map<string, LazyJsonField>>();

/** @internal */
export const registerLazyJsonField = (
  target: object,
  key: string,
  field: LazyJsonField
) => {
  const fields =
    LAZY_JSON_FIELDS.get(target) ?? new Map<string, LazyJsonField>();

  fields.set(key, field);
  LAZY_JSON_FIELDS.set(target, fields);
};

/** @internal */
export const unregisterLazyJsonField = (target: object, key: string) => {
  LAZY_JSON_FIELDS.get(target)?.delete(key);
};

/** @internal */
export const getLazyJsonField = (
  target: object,
  key: string
): LazyJsonField | undefined =>
  Object.hasOwn(target, key)
    ? LAZY_JSON_FIELDS.get(target)?.get(key)
    : undefined;

/** @internal */
export const setLazyJsonField = (
  target: object,
  key: string,
  field: LazyJsonField
) => {
  Object.defineProperty(target, key, {
    enumerable: true,
    get: () => field.value,
  });

  registerLazyJsonField(target, key, field);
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

    const lazy = getLazyJsonField(value, key);

    if (!lazy) return null;
    entries.push([key, lazy.value]);
  }

  return entries;
};

const BUILT_RECORDS_JSON = new WeakSet<object>();

/** @internal */
export const markBuiltRecordsJson = (json: object) => {
  BUILT_RECORDS_JSON.add(json);
};

/** @internal */
export const isBuiltRecordsJson = (json: unknown) =>
  typeof json === 'object' && json !== null && BUILT_RECORDS_JSON.has(json);
