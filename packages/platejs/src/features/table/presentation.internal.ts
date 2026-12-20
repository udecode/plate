import { isElementNode } from '../../core';
import type { TableElement } from './index';

interface AuthoredMarkLike {
  readonly before?: unknown;
  readonly change?: unknown;
  readonly key?: unknown;
  readonly kind?: unknown;
}

function getNodeAuthoredMarks(node: unknown): readonly AuthoredMarkLike[] {
  if (!node || typeof node !== 'object') return [];
  const raw = (node as { readonly authored?: unknown }).authored;
  if (!Array.isArray(raw) || raw.length === 0) return [];
  return raw as readonly AuthoredMarkLike[];
}

function isPositiveWidthArray(value: unknown): value is readonly number[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((w) => typeof w === 'number' && Number.isFinite(w) && w > 0)
  );
}

export function getPendingColumnWidthsBefore(
  element: TableElement,
  renderedColumnCount: number
): readonly number[] | null {
  const marks = getNodeAuthoredMarks(element);
  if (marks.length === 0) return null;
  let fallback: readonly number[] | null = null;
  for (const mark of marks) {
    if (
      mark.kind !== 'format' ||
      (mark.key !== 'columnWidths' && mark.key !== 'colSizes')
    ) {
      continue;
    }
    if (isPositiveWidthArray(mark.before)) {
      if (
        renderedColumnCount > 0 &&
        mark.before.length === renderedColumnCount
      ) {
        return mark.before;
      }
      if (fallback === null) {
        fallback = mark.before;
      }
    }
  }
  return fallback;
}

export function isDeletedTableRow(row: unknown): boolean {
  return getNodeAuthoredMarks(row).some((mark) => mark.kind === 'delete');
}

export function isTableGridLocked(
  table: TableElement | null | undefined,
  skipDeletedRows = false
): boolean {
  if (!table) return false;
  const tableMarks = getNodeAuthoredMarks(table);
  const own = new Set<string>();
  for (const mark of tableMarks) {
    if (mark.kind === 'delete') return true;
    if (mark.kind === 'insert' && typeof mark.change === 'string') {
      own.add(mark.change);
    }
  }
  for (const mark of tableMarks) {
    if (
      mark.kind === 'format' &&
      (typeof mark.change !== 'string' || !own.has(mark.change))
    ) {
      return true;
    }
  }
  const hasForeignPendingMark = (node: unknown): boolean => {
    const marks = getNodeAuthoredMarks(node);
    for (const mark of marks) {
      if (
        mark.kind !== 'insert' &&
        mark.kind !== 'delete' &&
        mark.kind !== 'format'
      ) {
        continue;
      }
      if (typeof mark.change !== 'string' || !own.has(mark.change)) {
        return true;
      }
    }
    return false;
  };
  for (const row of table.children) {
    if (!isElementNode(row)) continue;
    if (skipDeletedRows && isDeletedTableRow(row)) continue;
    if (hasForeignPendingMark(row)) return true;
    for (const cell of row.children) {
      if (!isElementNode(cell)) continue;
      if (hasForeignPendingMark(cell)) return true;
    }
  }
  return false;
}
