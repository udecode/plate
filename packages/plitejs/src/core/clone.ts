const OWNED_JSON_VALUES = new WeakSet<object>();
// JavaScriptCore takes O(length) to freeze an array and to run Object.isFrozen
// on a frozen one, so editor-owned root arrays and >64-child arrays stay
// unfrozen and rely on structural immutability (callers treat them as read-only).
const OWNED_ARRAYS = new WeakSet<object>();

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
export const cloneValue = <T>(value: T): T =>
  value === null || typeof value !== 'object' ? value : structuredClone(value);

export const freezeFresh = <T>(value: T): T => {
  if (
    value == null ||
    typeof value !== 'object' ||
    isStructurallyImmutable(value)
  ) {
    return value;
  }

  Object.freeze(value);

  for (const key of Object.keys(value)) {
    freezeFresh((value as Record<string, unknown>)[key]);
  }

  return value;
};

export const cloneFrozen = <T>(value: T): T =>
  isOwnedJsonValue(value) ? value : freezeFresh(cloneValue(value));
