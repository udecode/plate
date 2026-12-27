import { CELL_REF_RE } from '../records/parser';
import { RESERVED_RELATIONAL_COLUMN_IDS } from '../records/relations';

export const BLOCKED_OBJECT_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Returns whether the given input satisfies the valid table io column id check in the edge-safe engine. */
export function isValidTableIoColumnId(id: string): boolean {
  if (
    !id ||
    id.length > 64 ||
    id.includes('.') ||
    BLOCKED_OBJECT_KEYS.has(id) ||
    RESERVED_RELATIONAL_COLUMN_IDS.has(id.toLowerCase()) ||
    CELL_REF_RE.test(id) ||
    !IDENTIFIER_RE.test(id)
  ) {
    return false;
  }
  return true;
}

/** Runs make valid table io column id from `header`, `usedIds`, `fallbackIndex` within the edge-safe engine. */
export function makeValidTableIoColumnId(
  header: string,
  usedIds: Set<string>,
  fallbackIndex: number
): string {
  let slug = header
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9_]+/g, '_')
    .replaceAll(/^_+|_+$/g, '');
  if (!slug || !/^[a-z_]/.test(slug)) {
    slug = `col_${slug || String(fallbackIndex + 1)}`;
  }
  if (!isValidTableIoColumnId(slug)) {
    slug = `col_${slug}`;
  }
  if (slug.length > 56) {
    slug = slug.slice(0, 56);
  }
  if (!isValidTableIoColumnId(slug)) {
    slug = `col_${String(fallbackIndex + 1)}`;
  }
  let candidate = slug;
  let suffix = 2;
  while (
    usedIds.has(candidate.toLowerCase()) ||
    !isValidTableIoColumnId(candidate)
  ) {
    candidate = `${slug}_${String(suffix)}`;
    suffix += 1;
  }
  usedIds.add(candidate.toLowerCase());
  return candidate;
}

export function makeOpaqueRowId(
  prefix: string,
  index: number,
  usedRowIds: Set<string>
): string {
  const safePrefix =
    prefix
      .replaceAll(/[^A-Za-z0-9_-]+/g, '_')
      .replaceAll(/^_+|_+$/g, '')
      .slice(0, 24) || 'row';
  let seq = index + 1;
  let candidate = `${safePrefix}_${String(seq)}`;
  while (usedRowIds.has(candidate) || BLOCKED_OBJECT_KEYS.has(candidate)) {
    seq += 1;
    candidate = `${safePrefix}_${String(seq)}`;
  }
  usedRowIds.add(candidate);
  return candidate;
}

export function columnIndexToExcelLetters(colIndex: number): string {
  let n = colIndex + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}
