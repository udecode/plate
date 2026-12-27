/** Structured payload carrying `kind`, `value` for the edge-safe engine. */
export type DecimalLikeValue = Readonly<{
  kind: 'decimal';
  value: string;
}>;

/** Structured payload carrying `address`, `country`, `kind`, `label`, `lat`, and more for the edge-safe engine. */
export type PlaceValue = Readonly<{
  address?: string;
  country?: string;
  kind: 'place';
  label: string;
  lat: number;
  lng: number;
  region?: string;
}>;

/** Discriminated union of 6 data source scalar value shapes in the edge-safe engine. */
export type DataSourceScalarValue =
  | DecimalLikeValue
  | PlaceValue
  | boolean
  | number
  | string
  | null;

/** Discriminated union of 2 data source cell value shapes in the edge-safe engine. */
export type DataSourceCellValue = DataSourceScalarValue | readonly string[];

const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Returns whether the given input satisfies the blocked field key check in the edge-safe engine. */
export function isBlockedFieldKey(key: string): boolean {
  return BLOCKED_KEYS.has(key);
}

/** Runs encode union row key from `sourceId`, `rowId` within the edge-safe engine. */
export function encodeUnionRowKey(sourceId: string, rowId: string): string {
  return JSON.stringify([sourceId, rowId]);
}

/** Runs decode union row key from `key` within the edge-safe engine. */
export function decodeUnionRowKey(
  key: string
): Readonly<{ rowId: string; sourceId: string }> | null {
  try {
    const parsed: unknown = JSON.parse(key);
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      typeof parsed[1] === 'string'
    ) {
      return { rowId: parsed[1], sourceId: parsed[0] };
    }
    return null;
  } catch {
    return null;
  }
}

/** Returns whether the given input satisfies the decimal like value check in the edge-safe engine. */
export function isDecimalLikeValue(value: unknown): value is DecimalLikeValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    (value as { kind?: unknown }).kind === 'decimal' &&
    typeof (value as { value?: unknown }).value === 'string'
  );
}

/** Returns whether the given input satisfies the place value check in the edge-safe engine. */
export function isPlaceValue(value: unknown): value is PlaceValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    candidate.kind === 'place' &&
    typeof candidate.lat === 'number' &&
    Number.isFinite(candidate.lat) &&
    candidate.lat >= -90 &&
    candidate.lat <= 90 &&
    typeof candidate.lng === 'number' &&
    Number.isFinite(candidate.lng) &&
    candidate.lng >= -180 &&
    candidate.lng <= 180 &&
    typeof candidate.label === 'string'
  );
}

/** Runs to numeric value from `value` within the edge-safe engine. */
export function toNumericValue(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (isDecimalLikeValue(value)) {
    const parsed = Number(value.value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Formats cell display from `value` into canonical display or wire text in the edge-safe engine. */
export function formatCellDisplay(
  value: DataSourceCellValue | undefined
): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) return value.join(', ');
  if (isDecimalLikeValue(value)) return value.value;
  if (isPlaceValue(value)) return value.label || `${value.lat}, ${value.lng}`;
  return '';
}

export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareCellValues(
  a: DataSourceCellValue | undefined,
  b: DataSourceCellValue | undefined
): number {
  const aEmpty = a === null || a === undefined || a === '';
  const bEmpty = b === null || b === undefined || b === '';
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;

  const numA = toNumericValue(a);
  const numB = toNumericValue(b);
  if (numA !== null && numB !== null) {
    return numA < numB ? -1 : numA > numB ? 1 : 0;
  }
  return compareCodeUnits(
    formatCellDisplay(a).toLowerCase(),
    formatCellDisplay(b).toLowerCase()
  );
}
