const MAX_JSON_DEPTH = 32;
const ENCODER = new TextEncoder();
const DANGEROUS_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const hasLoneSurrogate = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);

    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;

      if (next < 0xdc_00 || next > 0xdf_ff) return true;
      i += 1;
    } else if (code >= 0xdc_00 && code <= 0xdf_ff) {
      return true;
    }
  }

  return false;
};

export const isPlainObject = (
  value: unknown
): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
};

const cloneJsonValue = (
  value: unknown,
  seen = new Set<object>(),
  depth = 0
): { ok: true; value: unknown } | { ok: false } => {
  if (depth > MAX_JSON_DEPTH) return { ok: false };
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return { ok: true, value };
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? { ok: true, value } : { ok: false };
  }
  if (Array.isArray(value)) {
    if (
      Object.getPrototypeOf(value) !== Array.prototype ||
      Object.getOwnPropertySymbols(value).length > 0
    ) {
      return { ok: false };
    }
    for (const key of Object.getOwnPropertyNames(value)) {
      if (key === 'length') continue;
      const index = Number(key);

      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= value.length ||
        String(index) !== key
      ) {
        return { ok: false };
      }
    }
    if (seen.has(value)) return { ok: false };
    seen.add(value);
    const out: unknown[] = [];

    for (let index = 0; index < value.length; index += 1) {
      if (!(index in value)) {
        seen.delete(value);

        return { ok: false };
      }
      const cloned = cloneJsonValue(value[index], seen, depth + 1);

      if (!cloned.ok) {
        seen.delete(value);

        return { ok: false };
      }
      out.push(cloned.value);
    }
    seen.delete(value);

    return { ok: true, value: Object.freeze(out) };
  }
  if (!isPlainObject(value)) return { ok: false };
  if (Object.getOwnPropertySymbols(value).length > 0) return { ok: false };
  if (seen.has(value)) return { ok: false };
  seen.add(value);

  const out: Record<string, unknown> = {};

  for (const key of Object.keys(value)) {
    if (DANGEROUS_JSON_KEYS.has(key)) {
      seen.delete(value);

      return { ok: false };
    }
    const cloned = cloneJsonValue(value[key], seen, depth + 1);

    if (!cloned.ok) {
      seen.delete(value);

      return { ok: false };
    }
    out[key] = cloned.value;
  }
  seen.delete(value);

  return { ok: true, value: Object.freeze(out) };
};

export const utf8ByteLength = (text: string): number =>
  ENCODER.encode(text).length;

export const readJsonMeta = (
  value: unknown,
  maxBytes: number
): Readonly<Record<string, unknown>> | null => {
  if (!isPlainObject(value)) return null;
  const cloned = cloneJsonValue(value);

  if (!cloned.ok) return null;
  const normalized = cloned.value as Readonly<Record<string, unknown>>;

  if (utf8ByteLength(JSON.stringify(normalized)) > maxBytes) {
    return null;
  }

  return normalized;
};

export const isValidEventName = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  !value.includes('\0') &&
  !hasLoneSurrogate(value);

export const readRoomEventPayload = (
  value: unknown
): { hasPayload: false } | { hasPayload: true; payload: unknown } | null => {
  if (value === undefined) return { hasPayload: false };
  const cloned = cloneJsonValue(value);

  if (!cloned.ok) return null;

  return { hasPayload: true, payload: cloned.value };
};

export const readRoomEventFrame = (
  event: unknown,
  maxBytes: number
): Readonly<{
  event: Readonly<{ name: string; payload?: unknown }>;
  frame: string;
}> | null => {
  if (!isPlainObject(event)) return null;

  const keys = Object.keys(event);

  for (const key of keys) {
    if (key !== 'name' && key !== 'payload') return null;
  }
  if (!isValidEventName(event.name)) return null;

  const payloadResult =
    'payload' in event
      ? readRoomEventPayload(event.payload)
      : { hasPayload: false as const };

  if (!payloadResult) return null;

  const wire = payloadResult.hasPayload
    ? { name: event.name, payload: payloadResult.payload, type: 'event' }
    : { name: event.name, type: 'event' };
  const frame = JSON.stringify(wire);

  if (utf8ByteLength(frame) > maxBytes) return null;

  const normalizedEvent = Object.freeze(
    payloadResult.hasPayload
      ? { name: event.name, payload: payloadResult.payload }
      : { name: event.name }
  );

  return { event: normalizedEvent, frame };
};

const compareJsonKeys = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

export const canonicalizeWireJson = (value: unknown): string => {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeWireJson(item)).join(',')}]`;
  }
  const entries = Object.keys(value)
    .sort(compareJsonKeys)
    .map(
      (key) =>
        `${JSON.stringify(key)}:${canonicalizeWireJson((value as Record<string, unknown>)[key])}`
    );

  return `{${entries.join(',')}}`;
};
