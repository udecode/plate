import type { ElementNode } from '../core';
import {
  getAuthoredEntries,
  getMarkChangeId,
  isFormatMark,
  isTableCellElement,
  isTableRowElement,
} from './node-helpers';

export function getTableGridPending(
  table: ElementNode,
  ignoreChangeIds?: ReadonlySet<string>
): {
  readonly hasInsertedRow: boolean;
  readonly hasInsertedTable: boolean;
  readonly hasPendingColumn: boolean;
  readonly hasPendingColumnWidths: boolean;
  readonly hasPendingRow: boolean;
  readonly hasPendingSpan: boolean;
  readonly hasStruckCell: boolean;
  readonly hasStruckRow: boolean;
  readonly hasStruckTable: boolean;
} {
  const isActiveMark = (entry: Readonly<Record<string, unknown>>): boolean => {
    const cid = getMarkChangeId(entry);
    return !(cid && ignoreChangeIds?.has(cid));
  };
  const activeEntries = (node: unknown) =>
    getAuthoredEntries(node).filter(isActiveMark);
  const hasKind = (node: unknown, kind: string) =>
    activeEntries(node).some((m) => m.kind === kind);

  const hasStruckTable = hasKind(table, 'delete');
  const hasInsertedTable = hasKind(table, 'insert');
  const tableInsertions = new Set(
    activeEntries(table)
      .filter((m) => m.kind === 'insert')
      .map(getMarkChangeId)
  );
  const hasPendingColumnWidths = activeEntries(table).some(
    (m) => isFormatMark(m) && (m.key === 'columnWidths' || m.key === 'colSizes')
  );

  let hasStruckRow = false;
  let hasInsertedRow = false;
  let hasStruckCell = false;
  let hasInsertedCell = false;
  let hasPendingSpan = false;

  for (const row of table.children) {
    if (!isTableRowElement(row)) continue;
    const rowStruck = hasKind(row, 'delete');
    const rowInserted = activeEntries(row).some(
      (m) => m.kind === 'insert' && !tableInsertions.has(getMarkChangeId(m))
    );
    if (rowStruck) hasStruckRow = true;
    if (rowInserted) hasInsertedRow = true;
    const rowChangeIds = new Set(
      activeEntries(row)
        .filter((m) => m.kind === 'delete' || m.kind === 'insert')
        .map((m) => getMarkChangeId(m))
        .filter((id): id is string => id !== null)
    );
    for (const cell of row.children) {
      if (!isTableCellElement(cell)) continue;
      for (const m of activeEntries(cell)) {
        if (isFormatMark(m) && (m.key === 'colSpan' || m.key === 'rowSpan')) {
          hasPendingSpan = true;
        }
        const cid = getMarkChangeId(m);
        if (cid && rowChangeIds.has(cid)) continue;
        if (m.kind === 'delete') hasStruckCell = true;
        if (m.kind === 'insert') hasInsertedCell = true;
      }
    }
  }

  return {
    hasInsertedRow,
    hasInsertedTable,
    hasPendingColumn: hasStruckCell || hasInsertedCell,
    hasPendingColumnWidths,
    hasPendingRow: hasStruckRow || hasInsertedRow,
    hasPendingSpan,
    hasStruckCell,
    hasStruckRow,
    hasStruckTable,
  };
}

export type TableGridPending = ReturnType<typeof getTableGridPending>;

export function hasAnyPendingGrid(pending: TableGridPending): boolean {
  return (
    pending.hasPendingRow ||
    pending.hasPendingColumn ||
    pending.hasPendingColumnWidths ||
    pending.hasPendingSpan
  );
}

export function collectTableGridMarkIds(table: ElementNode): Set<string> {
  const ids = new Set<string>();
  const addNodeMarks = (node: unknown, formatKeys: readonly string[]) => {
    for (const m of getAuthoredEntries(node)) {
      if (
        m.kind === 'delete' ||
        m.kind === 'insert' ||
        (isFormatMark(m) &&
          typeof m.key === 'string' &&
          formatKeys.includes(m.key))
      ) {
        ids.add(getMarkChangeId(m) ?? '__anon__');
      }
    }
  };
  addNodeMarks(table, ['columnWidths', 'colSizes']);
  for (const row of table.children) {
    if (!isTableRowElement(row)) continue;
    addNodeMarks(row, ['height', 'size']);
    for (const cell of row.children) {
      if (isTableCellElement(cell)) {
        addNodeMarks(cell, ['colSpan', 'rowSpan']);
      }
    }
  }
  return ids;
}
