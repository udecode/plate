import { isReserved } from '../../../internal/engine-kit';
import { CELL_REF_RE } from '../records/parser';
import { RESERVED_RELATIONAL_COLUMN_IDS } from '../records/relations';

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** Returns whether the given input satisfies the valid table io column id check in the edge-safe engine. */
export const isValidTableIoColumnId = (id: string): boolean =>
  IDENTIFIER_RE.test(id) &&
  !isReserved(id) &&
  !RESERVED_RELATIONAL_COLUMN_IDS.has(id.toLowerCase()) &&
  !CELL_REF_RE.test(id);

const slugOf = (text: string, allowed: RegExp) =>
  text.replaceAll(allowed, '_').replaceAll(/^_+|_+$/g, '');

/** Runs make valid table io column id from `header`, `usedIds`, `fallbackIndex` within the edge-safe engine. */
export function makeValidTableIoColumnId(
  header: string,
  usedIds: Set<string>,
  fallbackIndex: number
): string {
  let slug = slugOf(header.trim().toLowerCase(), /[^a-z0-9_]+/g);
  if (!/^[a-z_]/.test(slug)) slug = `col_${slug || fallbackIndex + 1}`;
  if (!isValidTableIoColumnId(slug)) slug = `col_${slug}`;
  slug = slug.slice(0, 56);
  if (!isValidTableIoColumnId(slug)) slug = `col_${fallbackIndex + 1}`;
  let candidate = slug;
  for (let suffix = 2; usedIds.has(candidate); suffix += 1) {
    candidate = `${slug}_${suffix}`;
  }
  usedIds.add(candidate);
  return candidate;
}

export function makeOpaqueRowId(
  prefix: string,
  index: number,
  usedRowIds: Set<string>
): string {
  const safePrefix = slugOf(prefix, /[^A-Za-z0-9_-]+/g);
  // Cut after the edges are clean, so a long prefix can still end in `_`.
  const start = safePrefix.slice(0, 24) || 'row';
  let sequence = index + 1;
  while (usedRowIds.has(`${start}_${sequence}`)) sequence += 1;
  const id = `${start}_${sequence}`;
  usedRowIds.add(id);
  return id;
}

export function columnIndexToExcelLetters(colIndex: number): string {
  let letters = '';
  for (let left = colIndex + 1; left > 0; left = Math.floor((left - 1) / 26)) {
    letters = String.fromCharCode(65 + ((left - 1) % 26)) + letters;
  }
  return letters;
}
