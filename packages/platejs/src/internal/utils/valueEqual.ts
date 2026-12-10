const isPlainObject = (value: object): boolean => {
  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
};

export const omitUndefined = <T extends object>(value: T): Partial<T> => {
  const result: Record<string, unknown> = {};
  const record = value as Record<string, unknown>;

  for (const key in record) {
    if (Object.hasOwn(record, key) && record[key] !== undefined) {
      result[key] = record[key];
    }
  }

  return result as Partial<T>;
};

export const valueEqual = (left: unknown, right: unknown): boolean => {
  if (left === right) return true;
  if (Number.isNaN(left) && Number.isNaN(right)) return true;
  if (
    typeof left !== 'object' ||
    left === null ||
    typeof right !== 'object' ||
    right === null
  ) {
    return false;
  }

  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
      if (!valueEqual(left[i], right[i])) return false;
    }

    return true;
  }
  if (Array.isArray(right)) return false;

  if (isPlainObject(left)) {
    if (!isPlainObject(right)) return false;
    const leftObj = left as Record<string, unknown>;
    const rightObj = right as Record<string, unknown>;
    let leftCount = 0;

    for (const key in leftObj) {
      if (!Object.hasOwn(leftObj, key)) continue;
      leftCount += 1;
      if (!Object.hasOwn(rightObj, key)) return false;
      if (!valueEqual(leftObj[key], rightObj[key])) return false;
    }

    let rightCount = 0;

    for (const key in rightObj) {
      if (!Object.hasOwn(rightObj, key)) continue;
      rightCount += 1;
      if (rightCount > leftCount) return false;
    }

    return leftCount === rightCount;
  }
  if (isPlainObject(right)) return false;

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
  if (left instanceof Set || right instanceof Set) {
    if (
      !(left instanceof Set) ||
      !(right instanceof Set) ||
      left.size !== right.size
    ) {
      return false;
    }
    const remaining = [...right];

    for (const item of left) {
      const idx = remaining.findIndex((candidate) =>
        valueEqual(item, candidate)
      );

      if (idx === -1) return false;
      remaining.splice(idx, 1);
    }

    return true;
  }
  if (left instanceof Map || right instanceof Map) {
    if (
      !(left instanceof Map) ||
      !(right instanceof Map) ||
      left.size !== right.size
    ) {
      return false;
    }
    for (const [key, val] of left) {
      if (!right.has(key) || !valueEqual(val, right.get(key))) return false;
    }

    return true;
  }
  if (ArrayBuffer.isView(left) || ArrayBuffer.isView(right)) {
    if (
      !ArrayBuffer.isView(left) ||
      !ArrayBuffer.isView(right) ||
      left.constructor !== right.constructor ||
      left.byteLength !== right.byteLength
    ) {
      return false;
    }
    const leftBytes = new Uint8Array(
      left.buffer,
      left.byteOffset,
      left.byteLength
    );
    const rightBytes = new Uint8Array(
      right.buffer,
      right.byteOffset,
      right.byteLength
    );

    for (let i = 0; i < leftBytes.length; i += 1) {
      if (leftBytes[i] !== rightBytes[i]) return false;
    }

    return true;
  }

  return false;
};
