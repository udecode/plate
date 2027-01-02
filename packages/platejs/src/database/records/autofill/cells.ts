import { isRecord, isReserved } from '../../../internal/engine-kit';
import { compareCodeUnits } from '../records/aggregation';
import { isText } from '../records/checks';
import { isDecimalValue } from '../records/scalars';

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

export type DataSourceCells = Readonly<Record<string, DataSourceCellValue>>;

/** Returns whether the given input satisfies the blocked field key check in the edge-safe engine. */
export const isBlockedFieldKey = (key: string): boolean => isReserved(key);

/** What a row holds in a field. Undefined when it has no such field. */
export const cellOf = (
  cells: DataSourceCells,
  field: string | undefined
): DataSourceCellValue | undefined =>
  field !== undefined && Object.hasOwn(cells, field) ? cells[field] : undefined;

/** Runs encode union row key from `sourceId`, `rowId` within the edge-safe engine. */
export const encodeUnionRowKey = (sourceId: string, rowId: string): string =>
  JSON.stringify([sourceId, rowId]);

/** Runs decode union row key from `key` within the edge-safe engine. */
export function decodeUnionRowKey(
  key: string
): Readonly<{ rowId: string; sourceId: string }> | null {
  try {
    const pair: unknown = JSON.parse(key);
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(isText)) {
      return null;
    }
    return { rowId: pair[1], sourceId: pair[0] };
  } catch {
    return null;
  }
}

/** Returns whether the given input satisfies the decimal like value check in the edge-safe engine. */
export const isDecimalLikeValue = (value: unknown): value is DecimalLikeValue =>
  isDecimalValue(value);

const isWithin = (value: unknown, limit: number): value is number =>
  typeof value === 'number' && value >= -limit && value <= limit;
export const isOnEarth = (lat: unknown, lng: unknown): boolean =>
  isWithin(lat, 90) && isWithin(lng, 180);
/** Returns whether the given input satisfies the place value check in the edge-safe engine. */
export const isPlaceValue = (value: unknown): value is PlaceValue =>
  isRecord(value) &&
  value.kind === 'place' &&
  isOnEarth(value.lat, value.lng) &&
  typeof value.label === 'string';

/** Runs to numeric value from `value` within the edge-safe engine. */
export function toNumericValue(value: unknown): number | null {
  const raw = isDecimalValue(value) ? Number(value.value) : value;
  const number = isText(raw) && raw.trim() !== '' ? Number(raw) : raw;
  return typeof number === 'number' && Number.isFinite(number) ? number : null;
}

/** Formats cell display from `value` into canonical display or wire text in the edge-safe engine. */
export function formatCellDisplay(
  value: DataSourceCellValue | undefined
): string {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? `${value}` : '';
  }
  if (typeof value !== 'object') return String(value ?? '');
  if (Array.isArray(value)) return value.join(', ');
  if (isDecimalValue(value)) return value.value;
  return isPlaceValue(value) ? value.label || `${value.lat}, ${value.lng}` : '';
}
export const foldCell = (value: DataSourceCellValue | undefined): string =>
  formatCellDisplay(value).toLowerCase();

/** Two numbers compare as numbers, and all else as text without case. */
export function compareCells(
  a: DataSourceCellValue | undefined,
  b: DataSourceCellValue | undefined
): number {
  const [x, y] = [toNumericValue(a), toNumericValue(b)];
  return x !== null && y !== null
    ? Math.sign(x - y)
    : compareCodeUnits(foldCell(a), foldCell(b));
}
