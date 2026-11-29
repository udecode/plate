const OWNED_JSON_VALUES = new WeakSet<object>();
// JavaScriptCore takes O(length) to freeze an array and to run Object.isFrozen
// on a frozen one, so editor-owned root arrays and >64-child arrays stay
// unfrozen and rely on structural immutability (callers treat them as read-only).
const OWNED_ARRAYS = new WeakSet<object>();
// Tracks objects that are or contain mutable built-ins (Date, Map, Set, RegExp,
// ArrayBuffer, typed arrays / DataView) so read isolation stays O(1) for plain
// frozen values and only clones when mutable built-in state is reachable.
const CONTAINS_MUTABLE_BUILTIN = new WeakSet<object>();

const isMutableBuiltin = (value: object): boolean =>
  value instanceof Date ||
  value instanceof Map ||
  value instanceof Set ||
  value instanceof RegExp ||
  value instanceof ArrayBuffer ||
  (typeof SharedArrayBuffer !== 'undefined' &&
    value instanceof SharedArrayBuffer) ||
  ArrayBuffer.isView(value);

const isSharedArrayBuffer = (value: unknown): value is SharedArrayBuffer =>
  typeof SharedArrayBuffer !== 'undefined' &&
  value instanceof SharedArrayBuffer;

const cloneSharedBufferView = (
  view: ArrayBufferView
): ArrayBufferView<ArrayBuffer> => {
  const bytes = new Uint8Array(view.byteLength);

  bytes.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  if (view instanceof DataView) {
    return new DataView(bytes.buffer);
  }
  const Ctor = view.constructor as new (
    buffer: ArrayBuffer
  ) => ArrayBufferView<ArrayBuffer>;

  return new Ctor(bytes.buffer);
};

const containsSharedArrayBuffer = (
  value: unknown,
  seen = new WeakSet<object>()
): boolean => {
  if (value === null || typeof value !== 'object') return false;
  if (isSharedArrayBuffer(value)) return true;
  if (ArrayBuffer.isView(value)) return isSharedArrayBuffer(value.buffer);
  if (
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof ArrayBuffer
  ) {
    return false;
  }
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => containsSharedArrayBuffer(item, seen));
  }
  if (value instanceof Map) {
    for (const [k, v] of value.entries()) {
      if (
        containsSharedArrayBuffer(k, seen) ||
        containsSharedArrayBuffer(v, seen)
      ) {
        return true;
      }
    }

    return false;
  }
  if (value instanceof Set) {
    for (const item of value.values()) {
      if (containsSharedArrayBuffer(item, seen)) return true;
    }

    return false;
  }
  for (const key of Object.keys(value)) {
    if (
      containsSharedArrayBuffer((value as Record<string, unknown>)[key], seen)
    ) {
      return true;
    }
  }

  return false;
};

const cloneDetachingSharedBuffers = (
  value: unknown,
  clones = new WeakMap<object, unknown>()
): unknown => {
  if (value === null || typeof value !== 'object') return value;
  if (clones.has(value)) return clones.get(value);
  if (isSharedArrayBuffer(value)) {
    const copy = new Uint8Array(value.byteLength);

    copy.set(new Uint8Array(value));
    clones.set(value, copy.buffer);

    return copy.buffer;
  }
  if (ArrayBuffer.isView(value)) {
    const cloned = isSharedArrayBuffer(value.buffer)
      ? cloneSharedBufferView(value)
      : structuredClone(value);

    clones.set(value, cloned);

    return cloned;
  }
  if (
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof ArrayBuffer
  ) {
    return structuredClone(value);
  }
  if (Array.isArray(value)) {
    const copy: unknown[] = [];

    clones.set(value, copy);
    for (const item of value) {
      copy.push(cloneDetachingSharedBuffers(item, clones));
    }

    return copy;
  }
  if (value instanceof Map) {
    const copy = new Map<unknown, unknown>();

    clones.set(value, copy);
    for (const [k, v] of value.entries()) {
      copy.set(
        cloneDetachingSharedBuffers(k, clones),
        cloneDetachingSharedBuffers(v, clones)
      );
    }

    return copy;
  }
  if (value instanceof Set) {
    const copy = new Set<unknown>();

    clones.set(value, copy);
    for (const item of value.values()) {
      copy.add(cloneDetachingSharedBuffers(item, clones));
    }

    return copy;
  }
  const proto = Object.getPrototypeOf(value);
  const copy: Record<string, unknown> =
    proto === null ? Object.create(null) : {};

  clones.set(value, copy);
  for (const key of Object.keys(value)) {
    copy[key] = cloneDetachingSharedBuffers(
      (value as Record<string, unknown>)[key],
      clones
    );
  }

  return copy;
};

export const isOwnedJsonValue = (value: unknown): value is object =>
  value !== null && typeof value === 'object' && OWNED_JSON_VALUES.has(value);

/** Whether `value` is an editor-owned array tracked without `Object.freeze`. */
export const isOwnedArray = (value: unknown): value is readonly unknown[] =>
  Array.isArray(value) && OWNED_ARRAYS.has(value);

/** @internal */
export const rememberOwnedArray = (value: readonly unknown[]) => {
  OWNED_ARRAYS.add(value);
};

/**
 * Whether `value` is structurally immutable under Plite's snapshot contract:
 * either an editor-owned array or runtime-frozen via `Object.isFrozen`.
 */
export const isStructurallyImmutable = (value: object): boolean =>
  OWNED_ARRAYS.has(value) || Object.isFrozen(value);

export const ownJsonValue = (value: object) => {
  OWNED_JSON_VALUES.add(value);
};

/** Register a detached immutable value whose JSON reads are stable. */
export const freezeOwnedJsonValue = <T extends object>(value: T): T => {
  Object.freeze(value);
  OWNED_JSON_VALUES.add(value);

  return value;
};

// Primitives clone to themselves; skipping the host call matters because
// every projected read clones the (usually null) selection.
export const cloneValue = <T>(value: T): T => {
  if (value === null || typeof value !== 'object') return value;
  if (containsSharedArrayBuffer(value)) {
    return cloneDetachingSharedBuffers(value) as T;
  }

  return structuredClone(value);
};

const freezeAndTagMutableBuiltins = (
  value: unknown,
  seen: WeakSet<object>
): boolean => {
  if (value === null || typeof value !== 'object') return false;
  if (seen.has(value)) return CONTAINS_MUTABLE_BUILTIN.has(value);
  seen.add(value);

  if (ArrayBuffer.isView(value)) {
    // Object.freeze throws TypeError on non-empty typed arrays.
    CONTAINS_MUTABLE_BUILTIN.add(value);

    return true;
  }

  let hasMutable = isMutableBuiltin(value);

  if (value instanceof Map) {
    for (const [k, v] of value.entries()) {
      if (freezeAndTagMutableBuiltins(k, seen)) hasMutable = true;
      if (freezeAndTagMutableBuiltins(v, seen)) hasMutable = true;
    }
    if (!isStructurallyImmutable(value)) Object.freeze(value);
    CONTAINS_MUTABLE_BUILTIN.add(value);

    return true;
  }

  if (value instanceof Set) {
    for (const item of value.values()) {
      if (freezeAndTagMutableBuiltins(item, seen)) hasMutable = true;
    }
    if (!isStructurallyImmutable(value)) Object.freeze(value);
    CONTAINS_MUTABLE_BUILTIN.add(value);

    return true;
  }

  if (isStructurallyImmutable(value)) {
    if (CONTAINS_MUTABLE_BUILTIN.has(value)) return true;
    if (hasMutable) {
      CONTAINS_MUTABLE_BUILTIN.add(value);

      return true;
    }

    return false;
  }

  Object.freeze(value);

  for (const key of Object.keys(value)) {
    if (
      freezeAndTagMutableBuiltins((value as Record<string, unknown>)[key], seen)
    ) {
      hasMutable = true;
    }
  }

  if (hasMutable) CONTAINS_MUTABLE_BUILTIN.add(value);

  return hasMutable;
};

export const freezeFresh = <T>(value: T): T => {
  freezeAndTagMutableBuiltins(value, new WeakSet<object>());

  return value;
};

export const cloneFrozen = <T>(value: T): T =>
  isOwnedJsonValue(value) && !CONTAINS_MUTABLE_BUILTIN.has(value)
    ? value
    : freezeFresh(cloneValue(value));

export const containsMutableBuiltin = (value: unknown): boolean =>
  value !== null &&
  typeof value === 'object' &&
  CONTAINS_MUTABLE_BUILTIN.has(value);

/**
 * Returns `value` in O(1) when it is a primitive or already-immutable value
 * containing no mutable built-ins; otherwise returns a fresh frozen clone.
 */
export const isolateReadValue = <T>(value: T): T => {
  if (value === null || typeof value !== 'object') return value;
  if (!CONTAINS_MUTABLE_BUILTIN.has(value) && isStructurallyImmutable(value)) {
    return value;
  }

  return freezeFresh(cloneValue(value));
};

const bytesEqual = (left: Uint8Array, right: Uint8Array): boolean => {
  if (left.byteLength !== right.byteLength) return false;
  for (let i = 0; i < left.byteLength; i += 1) {
    if (left[i] !== right[i]) return false;
  }

  return true;
};

/** Structural equality for cloned live state values including mutable built-ins. */
export const areLiveValuesEqual = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (
    left === null ||
    right === null ||
    typeof left !== 'object' ||
    typeof right !== 'object'
  ) {
    return false;
  }
  if (left instanceof Date || right instanceof Date) {
    return (
      left instanceof Date &&
      right instanceof Date &&
      Object.is(left.getTime(), right.getTime())
    );
  }
  if (left instanceof RegExp || right instanceof RegExp) {
    return (
      left instanceof RegExp &&
      right instanceof RegExp &&
      left.source === right.source &&
      left.flags === right.flags
    );
  }
  if (left instanceof ArrayBuffer || right instanceof ArrayBuffer) {
    return (
      left instanceof ArrayBuffer &&
      right instanceof ArrayBuffer &&
      bytesEqual(new Uint8Array(left), new Uint8Array(right))
    );
  }
  if (ArrayBuffer.isView(left) || ArrayBuffer.isView(right)) {
    return (
      ArrayBuffer.isView(left) &&
      ArrayBuffer.isView(right) &&
      left.constructor === right.constructor &&
      bytesEqual(
        new Uint8Array(left.buffer, left.byteOffset, left.byteLength),
        new Uint8Array(right.buffer, right.byteOffset, right.byteLength)
      )
    );
  }
  if (left instanceof Map || right instanceof Map) {
    if (!(left instanceof Map && right instanceof Map)) return false;
    if (left.size !== right.size) return false;
    const leftEntries = [...left.entries()];
    const rightEntries = [...right.entries()];

    return leftEntries.every(
      ([lk, lv], index) =>
        areLiveValuesEqual(lk, rightEntries[index]?.[0]) &&
        areLiveValuesEqual(lv, rightEntries[index]?.[1])
    );
  }
  if (left instanceof Set || right instanceof Set) {
    if (!(left instanceof Set && right instanceof Set)) return false;
    if (left.size !== right.size) return false;
    const leftValues = [...left.values()];
    const rightValues = [...right.values()];

    return leftValues.every((lv, index) =>
      areLiveValuesEqual(lv, rightValues[index])
    );
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!(Array.isArray(left) && Array.isArray(right))) return false;
    if (left.length !== right.length) return false;

    return left.every((item, index) => areLiveValuesEqual(item, right[index]));
  }
  if (Object.getPrototypeOf(left) !== Object.getPrototypeOf(right)) {
    return false;
  }

  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  if (leftKeys.length !== rightKeys.length) return false;

  return leftKeys.every(
    (key) =>
      Object.hasOwn(right, key) &&
      areLiveValuesEqual(
        (left as Record<string, unknown>)[key],
        (right as Record<string, unknown>)[key]
      )
  );
};
