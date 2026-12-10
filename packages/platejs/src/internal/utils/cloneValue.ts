const cloneTypedArray = (value: ArrayBufferView): ArrayBufferView => {
  if (value instanceof DataView) {
    return new DataView(
      value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
    );
  }

  const TypedArrayCtor = value.constructor as new (
    buffer: ArrayBufferLike,
    byteOffset?: number,
    length?: number
  ) => ArrayBufferView;

  return new TypedArrayCtor(
    value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
  );
};

export const cloneValue = <T>(
  value: T,
  seen = new WeakMap<object, unknown>()
): T => {
  if (value === null || typeof value !== 'object') return value;

  const existing = seen.get(value);

  if (existing !== undefined) return existing as T;

  if (Array.isArray(value)) {
    const out = new Array(value.length);

    seen.set(value, out);
    for (let i = 0; i < value.length; i += 1) {
      out[i] = cloneValue(value[i], seen);
    }

    return out as unknown as T;
  }

  if (value instanceof Date) {
    return new Date(value) as unknown as T;
  }
  if (value instanceof RegExp) {
    const out = new RegExp(value.source, value.flags);

    out.lastIndex = value.lastIndex;

    return out as unknown as T;
  }
  if (value instanceof Map) {
    const out = new Map();

    seen.set(value, out);
    for (const [key, entryValue] of value.entries()) {
      out.set(cloneValue(key, seen), cloneValue(entryValue, seen));
    }

    return out as unknown as T;
  }
  if (value instanceof Set) {
    const out = new Set();

    seen.set(value, out);
    for (const entryValue of value.values()) {
      out.add(cloneValue(entryValue, seen));
    }

    return out as unknown as T;
  }
  if (value instanceof ArrayBuffer) {
    return value.slice(0) as unknown as T;
  }
  if (ArrayBuffer.isView(value)) {
    return cloneTypedArray(value) as unknown as T;
  }

  const proto = Object.getPrototypeOf(value);
  const out: Record<PropertyKey, unknown> =
    proto === Object.prototype ? {} : Object.create(proto);
  const record = value as Record<PropertyKey, unknown>;

  seen.set(value, out);

  for (const key in record) {
    if (!Object.hasOwn(record, key)) continue;
    const cloned = cloneValue(record[key], seen);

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

  for (const sym of Object.getOwnPropertySymbols(record)) {
    const descriptor = Object.getOwnPropertyDescriptor(record, sym);

    if (descriptor?.enumerable) {
      out[sym] = cloneValue(record[sym], seen);
    }
  }

  return out as T;
};
