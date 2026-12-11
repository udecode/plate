import { IS_PRODUCTION } from './is-production';

const OWNED_JSON_VALUES = new WeakSet<object>();
const DOCUMENT_NODES = new WeakSet<object>();
// JavaScriptCore takes O(length) to freeze an array and to run Object.isFrozen
// on a frozen one, so editor-owned root arrays and >64-child arrays stay
// unfrozen and rely on structural immutability (callers treat them as read-only).
const OWNED_ARRAYS = new WeakSet<object>();
// Tracks frozen objects/arrays verified to contain no mutable built-ins so
// `isolateReadValue` and repeated `freezeFresh` stay O(1) without calling
// `Object.isFrozen` on large arrays.
const SAFE_FROZEN_VALUES = new WeakSet<object>();
// Tracks objects that are or contain mutable built-ins (Date, Map, Set, RegExp,
// ArrayBuffer, typed arrays / DataView) so read isolation only clones when
// mutable built-in state is reachable.
const CONTAINS_MUTABLE_BUILTIN = new WeakSet<object>();

const HAS_SHARED_ARRAY_BUFFER = typeof SharedArrayBuffer !== 'undefined';

const isMutableBuiltin = (value: object): boolean =>
  value instanceof Date ||
  value instanceof Map ||
  value instanceof Set ||
  value instanceof RegExp ||
  value instanceof ArrayBuffer ||
  (HAS_SHARED_ARRAY_BUFFER && value instanceof SharedArrayBuffer) ||
  ArrayBuffer.isView(value);

const isSharedArrayBuffer = (value: unknown): value is SharedArrayBuffer =>
  HAS_SHARED_ARRAY_BUFFER && value instanceof SharedArrayBuffer;

const cloneBufferView = (
  view: ArrayBufferView
): ArrayBufferView<ArrayBuffer> => {
  const bytes = new Uint8Array(view.byteLength);

  bytes.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  if (view instanceof DataView) {
    return new DataView(bytes.buffer);
  }
  if (view instanceof Uint8Array) {
    return bytes;
  }
  const Ctor = view.constructor as new (
    buffer: ArrayBuffer
  ) => ArrayBufferView<ArrayBuffer>;

  return new Ctor(bytes.buffer);
};

const isPlainObject = (value: object): boolean => {
  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
};

const containsSharedArrayBuffer = (
  value: unknown,
  depth = 0,
  seen?: WeakSet<object>
): boolean => {
  if (!HAS_SHARED_ARRAY_BUFFER || value === null || typeof value !== 'object') {
    return false;
  }

  const isArray = Array.isArray(value);
  const isPlain = !isArray && isPlainObject(value);
  let nextSeen = seen;

  if (depth > 16 || (!isArray && !isPlain)) {
    nextSeen ??= new WeakSet<object>();
    if (nextSeen.has(value)) return false;
    nextSeen.add(value);
  }

  if (isArray || isPlain) {
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue;
      const child = (value as Record<string, unknown>)[key];

      if (
        child !== null &&
        typeof child === 'object' &&
        containsSharedArrayBuffer(child, depth + 1, nextSeen)
      ) {
        return true;
      }
    }

    return false;
  }

  if (isSharedArrayBuffer(value)) return true;
  if (ArrayBuffer.isView(value)) return isSharedArrayBuffer(value.buffer);
  if (
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof ArrayBuffer
  ) {
    return false;
  }
  if (value instanceof Map) {
    for (const [k, v] of value.entries()) {
      if (
        containsSharedArrayBuffer(k, depth + 1, nextSeen) ||
        containsSharedArrayBuffer(v, depth + 1, nextSeen)
      ) {
        return true;
      }
    }

    return false;
  }
  if (value instanceof Set) {
    for (const item of value.values()) {
      if (containsSharedArrayBuffer(item, depth + 1, nextSeen)) return true;
    }

    return false;
  }
  for (const key of Object.keys(value)) {
    const child = (value as Record<string, unknown>)[key];

    if (
      child !== null &&
      typeof child === 'object' &&
      containsSharedArrayBuffer(child, depth + 1, nextSeen)
    ) {
      return true;
    }
  }

  return false;
};

const getBoxedPrimitiveTag = (
  value: object
): '[object Boolean]' | '[object Number]' | '[object String]' | null => {
  const tag = Object.prototype.toString.call(value);

  return tag === '[object Boolean]' ||
    tag === '[object Number]' ||
    tag === '[object String]'
    ? tag
    : null;
};

const createDataCloneError = (message: string): Error =>
  typeof DOMException === 'function'
    ? new DOMException(message, 'DataCloneError')
    : new TypeError(message);

const cloneError = (value: Error, clones: WeakMap<object, unknown>): Error => {
  const Ctor =
    value.name === 'EvalError'
      ? EvalError
      : value.name === 'RangeError'
        ? RangeError
        : value.name === 'ReferenceError'
          ? ReferenceError
          : value.name === 'SyntaxError'
            ? SyntaxError
            : value.name === 'TypeError'
              ? TypeError
              : value.name === 'URIError'
                ? URIError
                : Error;
  const copy = new Ctor(value.message);

  clones.set(value, copy);
  if (typeof value.stack === 'string') {
    Object.defineProperty(copy, 'stack', {
      configurable: true,
      enumerable: false,
      value: value.stack,
      writable: true,
    });
  }
  if (Object.hasOwn(value, 'cause')) {
    Object.defineProperty(copy, 'cause', {
      configurable: true,
      enumerable: false,
      value: cloneValueFallback((value as { cause?: unknown }).cause, clones),
      writable: true,
    });
  }

  return copy;
};

const cloneValueFallback = (
  value: unknown,
  clones = new WeakMap<object, unknown>()
): unknown => {
  if (typeof value === 'function' || typeof value === 'symbol') {
    throw createDataCloneError('Value could not be cloned.');
  }
  if (value === null || typeof value !== 'object') return value;
  if (clones.has(value)) return clones.get(value);
  if (isSharedArrayBuffer(value)) {
    const copy = new Uint8Array(value.byteLength);

    copy.set(new Uint8Array(value));
    clones.set(value, copy.buffer);

    return copy.buffer;
  }
  if (value instanceof ArrayBuffer) {
    const copy = value.slice(0);

    clones.set(value, copy);

    return copy;
  }
  if (ArrayBuffer.isView(value)) {
    let cloned: ArrayBufferView<ArrayBuffer>;

    if (isSharedArrayBuffer(value.buffer)) {
      cloned = cloneBufferView(value);
    } else {
      const clonedBuffer = cloneValueFallback(
        value.buffer,
        clones
      ) as ArrayBuffer;

      if (value instanceof DataView) {
        cloned = new DataView(clonedBuffer, value.byteOffset, value.byteLength);
      } else {
        const Ctor = value.constructor as new (
          buffer: ArrayBuffer,
          byteOffset: number,
          length: number
        ) => ArrayBufferView<ArrayBuffer>;

        cloned = new Ctor(
          clonedBuffer,
          value.byteOffset,
          (value as ArrayBufferView & { readonly length: number }).length
        );
      }
    }

    clones.set(value, cloned);

    return cloned;
  }
  if (value instanceof Date) {
    const copy = new Date(value);

    clones.set(value, copy);

    return copy;
  }
  if (value instanceof RegExp) {
    const copy = new RegExp(value.source, value.flags);

    clones.set(value, copy);

    return copy;
  }
  if (value instanceof Error) {
    return cloneError(value, clones);
  }
  if (getBoxedPrimitiveTag(value) !== null) {
    const copy = new Object(value.valueOf());

    clones.set(value, copy);

    return copy;
  }
  if (Array.isArray(value)) {
    const copy: unknown[] = new Array(value.length);

    clones.set(value, copy);
    for (const key of Object.keys(value)) {
      const cloned = cloneValueFallback(Reflect.get(value, key), clones);

      if (key === '__proto__') {
        Object.defineProperty(copy, key, {
          configurable: true,
          enumerable: true,
          value: cloned,
          writable: true,
        });
      } else {
        Reflect.set(copy, key, cloned);
      }
    }

    return copy;
  }
  if (value instanceof Map) {
    const copy = new Map<unknown, unknown>();

    clones.set(value, copy);
    for (const [k, v] of value.entries()) {
      copy.set(cloneValueFallback(k, clones), cloneValueFallback(v, clones));
    }

    return copy;
  }
  if (value instanceof Set) {
    const copy = new Set<unknown>();

    clones.set(value, copy);
    for (const item of value.values()) {
      copy.add(cloneValueFallback(item, clones));
    }

    return copy;
  }
  const proto = Object.getPrototypeOf(value);
  const copy: Record<string, unknown> =
    proto === null ? Object.create(null) : {};

  clones.set(value, copy);
  for (const key of Object.keys(value)) {
    const cloned = cloneValueFallback(
      (value as Record<string, unknown>)[key],
      clones
    );

    if (key === '__proto__') {
      Object.defineProperty(copy, key, {
        configurable: true,
        enumerable: true,
        value: cloned,
        writable: true,
      });
    } else {
      copy[key] = cloned;
    }
  }

  return copy;
};

export const isOwnedJsonValue = (value: unknown): value is object =>
  value !== null && typeof value === 'object' && OWNED_JSON_VALUES.has(value);

/** Whether `value` is an editor-owned array tracked without `Object.freeze`. */
export const isOwnedArray = (value: unknown): value is readonly unknown[] =>
  Array.isArray(value) && OWNED_ARRAYS.has(value);

/** @internal */
export const rememberDocumentNode = <T extends object>(node: T): T => {
  DOCUMENT_NODES.add(node);

  return node;
};

/** @internal */
export const rememberDocumentNodes = <T>(nodes: readonly T[]): readonly T[] => {
  for (const node of nodes) {
    if (node === null || typeof node !== 'object' || DOCUMENT_NODES.has(node)) {
      continue;
    }
    DOCUMENT_NODES.add(node);
    const { children } = node as { children?: unknown };

    if (Array.isArray(children)) {
      rememberDocumentNodes(children);
    }
  }

  return nodes;
};

/** @internal */
export const isDocumentNode = (value: unknown): boolean =>
  value !== null && typeof value === 'object' && DOCUMENT_NODES.has(value);

/** @internal */
export const rememberOwnedArray = (value: readonly unknown[]) => {
  OWNED_ARRAYS.add(value);
};

/**
 * Whether `value` is structurally immutable under Plite's snapshot contract:
 * either an editor-owned array or runtime-frozen via `Object.isFrozen`.
 */
export const isStructurallyImmutable = (value: object): boolean =>
  OWNED_ARRAYS.has(value) ||
  OWNED_JSON_VALUES.has(value) ||
  SAFE_FROZEN_VALUES.has(value) ||
  Object.isFrozen(value);

export const ownJsonValue = (value: object) => {
  OWNED_JSON_VALUES.add(value);
};

/** Freeze internal wrapper objects only outside production. */
export const freezeInDev = <T extends object>(value: T): T =>
  IS_PRODUCTION ? value : Object.freeze(value);

/** Register a detached immutable value whose JSON reads are stable. */
export const freezeOwnedJsonValue = <T extends object>(value: T): T => {
  if (!IS_PRODUCTION) Object.freeze(value);
  OWNED_JSON_VALUES.add(value);

  return value;
};

const CLONE_PLAIN_BAIL = Symbol('clonePlainBail');

const clonePlainFast = (value: unknown, depth: number): unknown => {
  if (value === null || typeof value !== 'object') {
    return typeof value === 'function' || typeof value === 'symbol'
      ? CLONE_PLAIN_BAIL
      : value;
  }
  if (depth > 16) return CLONE_PLAIN_BAIL;

  if (Array.isArray(value)) {
    const { length } = value;

    if (Object.keys(value).length !== length) {
      return CLONE_PLAIN_BAIL;
    }

    const copy = new Array(length);

    for (let index = 0; index < length; index += 1) {
      const item = value[index];

      if (item === undefined && !(index in value)) {
        return CLONE_PLAIN_BAIL;
      }
      if (item === null || typeof item !== 'object') {
        if (typeof item === 'function' || typeof item === 'symbol') {
          return CLONE_PLAIN_BAIL;
        }
        copy[index] = item;
      } else {
        const cloned = clonePlainFast(item, depth + 1);

        if (cloned === CLONE_PLAIN_BAIL) return CLONE_PLAIN_BAIL;
        copy[index] = cloned;
      }
    }

    return copy;
  }

  if (Object.getPrototypeOf(value) !== Object.prototype) {
    return CLONE_PLAIN_BAIL;
  }

  const copy: Record<string, unknown> = {};
  const record = value as Record<string, unknown>;

  for (const key in record) {
    if (!Object.hasOwn(record, key)) continue;
    if (key === '__proto__') return CLONE_PLAIN_BAIL;
    const child = record[key];

    if (child === null || typeof child !== 'object') {
      if (typeof child === 'function' || typeof child === 'symbol') {
        return CLONE_PLAIN_BAIL;
      }
      copy[key] = child;
    } else {
      const cloned = clonePlainFast(child, depth + 1);

      if (cloned === CLONE_PLAIN_BAIL) return CLONE_PLAIN_BAIL;
      copy[key] = cloned;
    }
  }

  return copy;
};

// Primitives (including Symbol annotation tokens) clone to themselves; skipping
// the host call matters because every projected read clones selection.
export const cloneValue = <T>(value: T): T => {
  if (value === null || typeof value !== 'object') return value;

  const fast = clonePlainFast(value, 0);

  if (fast !== CLONE_PLAIN_BAIL) return fast as T;

  if (
    typeof globalThis.structuredClone !== 'function' ||
    containsSharedArrayBuffer(value)
  ) {
    return cloneValueFallback(value) as T;
  }

  return globalThis.structuredClone(value);
};

type CycleState = { hit: boolean };

const freezeAndTagMutableBuiltins = (
  value: unknown,
  depth = 0,
  seen?: WeakSet<object>,
  cycleState?: CycleState
): boolean => {
  if (value === null || typeof value !== 'object') return false;
  if (
    OWNED_JSON_VALUES.has(value) ||
    SAFE_FROZEN_VALUES.has(value) ||
    OWNED_ARRAYS.has(value)
  ) {
    return false;
  }
  if (CONTAINS_MUTABLE_BUILTIN.has(value)) return true;

  const isArray = Array.isArray(value);
  const isPlain = !isArray && isPlainObject(value);
  let nextSeen = seen;
  let nextCycle = cycleState;

  if (depth > 16 || (!isArray && !isPlain)) {
    nextSeen ??= new WeakSet<object>();
    nextCycle ??= { hit: false };
    if (nextSeen.has(value)) {
      nextCycle.hit = true;

      return CONTAINS_MUTABLE_BUILTIN.has(value);
    }
    nextSeen.add(value);
  }

  if (isArray || isPlain) {
    let hasMutable = false;

    if (!Object.isFrozen(value)) Object.freeze(value);

    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue;
      const child = (value as Record<string, unknown>)[key];

      if (
        child !== null &&
        typeof child === 'object' &&
        freezeAndTagMutableBuiltins(child, depth + 1, nextSeen, nextCycle)
      ) {
        hasMutable = true;
      }
    }

    if (hasMutable) CONTAINS_MUTABLE_BUILTIN.add(value);
    else if (!nextCycle?.hit) SAFE_FROZEN_VALUES.add(value);

    return hasMutable;
  }

  if (ArrayBuffer.isView(value)) {
    // Object.freeze throws TypeError on non-empty typed arrays.
    CONTAINS_MUTABLE_BUILTIN.add(value);

    return true;
  }

  if (value instanceof Map) {
    for (const [k, v] of value.entries()) {
      freezeAndTagMutableBuiltins(k, depth + 1, nextSeen, nextCycle);
      freezeAndTagMutableBuiltins(v, depth + 1, nextSeen, nextCycle);
    }
    if (!Object.isFrozen(value)) Object.freeze(value);
    CONTAINS_MUTABLE_BUILTIN.add(value);

    return true;
  }

  if (value instanceof Set) {
    for (const item of value.values()) {
      freezeAndTagMutableBuiltins(item, depth + 1, nextSeen, nextCycle);
    }
    if (!Object.isFrozen(value)) Object.freeze(value);
    CONTAINS_MUTABLE_BUILTIN.add(value);

    return true;
  }

  let hasMutable = isMutableBuiltin(value);

  if (!Object.isFrozen(value)) Object.freeze(value);

  for (const key of Object.keys(value)) {
    const child = (value as Record<string, unknown>)[key];

    if (
      child !== null &&
      typeof child === 'object' &&
      freezeAndTagMutableBuiltins(child, depth + 1, nextSeen, nextCycle)
    ) {
      hasMutable = true;
    }
  }

  if (hasMutable) CONTAINS_MUTABLE_BUILTIN.add(value);
  else if (!nextCycle?.hit) SAFE_FROZEN_VALUES.add(value);

  return hasMutable;
};

const isDeeplyFrozenAndSafe = (
  value: unknown,
  depth = 0,
  seen?: WeakSet<object>,
  cycleState?: CycleState
): boolean => {
  if (value === null || typeof value !== 'object') return true;
  if (
    OWNED_JSON_VALUES.has(value) ||
    SAFE_FROZEN_VALUES.has(value) ||
    OWNED_ARRAYS.has(value)
  ) {
    return true;
  }
  if (CONTAINS_MUTABLE_BUILTIN.has(value)) return false;
  if (isMutableBuiltin(value)) {
    CONTAINS_MUTABLE_BUILTIN.add(value);

    return false;
  }
  if (!Object.isFrozen(value)) return false;

  const isArray = Array.isArray(value);
  const isPlain = !isArray && isPlainObject(value);
  let nextSeen = seen;
  let nextCycle = cycleState;

  if (depth > 16 || (!isArray && !isPlain)) {
    nextSeen ??= new WeakSet<object>();
    nextCycle ??= { hit: false };
    if (nextSeen.has(value)) {
      nextCycle.hit = true;

      return true;
    }
    nextSeen.add(value);
  }

  if (isArray || isPlain) {
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue;
      const child = (value as Record<string, unknown>)[key];

      if (
        child !== null &&
        typeof child === 'object' &&
        !isDeeplyFrozenAndSafe(child, depth + 1, nextSeen, nextCycle)
      ) {
        return false;
      }
    }
    if (!nextCycle?.hit) SAFE_FROZEN_VALUES.add(value);

    return true;
  }

  for (const key of Object.keys(value)) {
    const child = (value as Record<string, unknown>)[key];

    if (
      child !== null &&
      typeof child === 'object' &&
      !isDeeplyFrozenAndSafe(child, depth + 1, nextSeen, nextCycle)
    ) {
      return false;
    }
  }
  if (!nextCycle?.hit) SAFE_FROZEN_VALUES.add(value);

  return true;
};

export const freezeFresh = <T>(value: T): T => {
  if (value === null || typeof value !== 'object') return value;
  if (
    OWNED_JSON_VALUES.has(value) ||
    SAFE_FROZEN_VALUES.has(value) ||
    OWNED_ARRAYS.has(value)
  ) {
    return value;
  }
  if (!freezeAndTagMutableBuiltins(value, 0)) {
    SAFE_FROZEN_VALUES.add(value);
  }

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
  if (
    OWNED_JSON_VALUES.has(value) ||
    SAFE_FROZEN_VALUES.has(value) ||
    OWNED_ARRAYS.has(value)
  ) {
    return value;
  }
  if (
    !CONTAINS_MUTABLE_BUILTIN.has(value) &&
    Object.isFrozen(value) &&
    isDeeplyFrozenAndSafe(value)
  ) {
    SAFE_FROZEN_VALUES.add(value);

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

const areLiveValuesEqualInner = (
  left: unknown,
  right: unknown,
  seen?: WeakMap<object, WeakSet<object>>
): boolean => {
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
  const leftBoxTag = getBoxedPrimitiveTag(left);
  const rightBoxTag = getBoxedPrimitiveTag(right);

  if (leftBoxTag !== null || rightBoxTag !== null) {
    return (
      leftBoxTag === rightBoxTag && Object.is(left.valueOf(), right.valueOf())
    );
  }
  if (left instanceof Error || right instanceof Error) {
    return (
      left instanceof Error &&
      right instanceof Error &&
      left.constructor === right.constructor &&
      left.name === right.name &&
      left.message === right.message &&
      areLiveValuesEqualInner(
        (left as { cause?: unknown }).cause,
        (right as { cause?: unknown }).cause,
        seen
      )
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

  const nextSeen = seen ?? new WeakMap<object, WeakSet<object>>();
  let seenRight = nextSeen.get(left);

  if (seenRight?.has(right)) return true;
  if (!seenRight) {
    seenRight = new WeakSet<object>();
    nextSeen.set(left, seenRight);
  }
  seenRight.add(right);

  if (left instanceof Map || right instanceof Map) {
    if (!(left instanceof Map && right instanceof Map)) return false;
    if (left.size !== right.size) return false;
    const leftEntries = [...left.entries()];
    const rightEntries = [...right.entries()];

    return leftEntries.every(
      ([lk, lv], index) =>
        areLiveValuesEqualInner(lk, rightEntries[index]?.[0], nextSeen) &&
        areLiveValuesEqualInner(lv, rightEntries[index]?.[1], nextSeen)
    );
  }
  if (left instanceof Set || right instanceof Set) {
    if (!(left instanceof Set && right instanceof Set)) return false;
    if (left.size !== right.size) return false;
    const leftValues = [...left.values()];
    const rightValues = [...right.values()];

    return leftValues.every((lv, index) =>
      areLiveValuesEqualInner(lv, rightValues[index], nextSeen)
    );
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!(Array.isArray(left) && Array.isArray(right))) return false;
    if (left.length !== right.length) return false;

    return left.every((item, index) =>
      areLiveValuesEqualInner(item, right[index], nextSeen)
    );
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
      areLiveValuesEqualInner(
        (left as Record<string, unknown>)[key],
        (right as Record<string, unknown>)[key],
        nextSeen
      )
  );
};

/** Structural equality for cloned live state values including mutable built-ins. */
export const areLiveValuesEqual = (left: unknown, right: unknown): boolean =>
  areLiveValuesEqualInner(left, right);
