import type {
  CalcCellRef,
  CalcFieldSetQuery,
  CalcNodeKey,
  CalcNodeRef,
  CalcRangeRef,
} from './types';

export const normalizeRangeRef = (range: CalcRangeRef): CalcRangeRef => {
  const startRow = Math.min(range.startRow, range.endRow);
  const endRow = Math.max(range.startRow, range.endRow);
  const startCol = Math.min(range.startCol, range.endCol);
  const endCol = Math.max(range.startCol, range.endCol);

  if (
    startRow === range.startRow &&
    endRow === range.endRow &&
    startCol === range.startCol &&
    endCol === range.endCol
  ) {
    return Object.freeze({
      ...(range.docId !== undefined ? { docId: range.docId } : {}),
      endCol,
      endRow,
      kind: 'range' as const,
      sheet: range.sheet,
      startCol,
      startRow,
    });
  }

  return Object.freeze({
    ...(range.docId !== undefined ? { docId: range.docId } : {}),
    endCol,
    endRow,
    kind: 'range' as const,
    sheet: range.sheet,
    startCol,
    startRow,
  });
};

export const normalizeNodeRef = (ref: CalcNodeRef): CalcNodeRef => {
  switch (ref.kind) {
    case 'cell': {
      return Object.freeze({
        col: ref.col,
        ...(ref.docId !== undefined ? { docId: ref.docId } : {}),
        kind: 'cell' as const,
        row: ref.row,
        sheet: ref.sheet,
      });
    }
    case 'range': {
      return normalizeRangeRef(ref);
    }
    case 'field': {
      return Object.freeze({
        ...(ref.docId !== undefined ? { docId: ref.docId } : {}),
        field: ref.field,
        kind: 'field' as const,
        recordId: ref.recordId,
        recordSet: ref.recordSet,
      });
    }
    case 'custom': {
      return Object.freeze({
        ...(ref.docId !== undefined ? { docId: ref.docId } : {}),
        id: ref.id,
        kind: 'custom' as const,
      });
    }
    default: {
      throw new TypeError(`Unknown CalcNodeRef kind.`);
    }
  }
};

/**
 * Compute an injective, collision-free canonical key for any `CalcNodeRef`.
 * Uses JSON-array encoding so sheet names, doc IDs, or field names containing
 * colons, slashes, or NUL bytes can never collide.
 */
export const calcNodeKey = (ref: CalcNodeRef): CalcNodeKey => {
  switch (ref.kind) {
    case 'cell': {
      return JSON.stringify([
        'cell',
        ref.docId ?? null,
        ref.sheet,
        ref.row,
        ref.col,
      ]);
    }
    case 'range': {
      const norm = normalizeRangeRef(ref);

      return JSON.stringify([
        'range',
        norm.docId ?? null,
        norm.sheet,
        norm.startRow,
        norm.startCol,
        norm.endRow,
        norm.endCol,
      ]);
    }
    case 'field': {
      return JSON.stringify([
        'field',
        ref.docId ?? null,
        ref.recordSet,
        ref.recordId,
        ref.field,
      ]);
    }
    case 'custom': {
      return JSON.stringify(['custom', ref.docId ?? null, ref.id]);
    }
    default: {
      throw new TypeError(`Unknown CalcNodeRef kind.`);
    }
  }
};

export const calcSheetKey = (
  docId: string | undefined,
  sheet: string
): string => JSON.stringify([docId ?? null, sheet]);

export const calcFieldSetKey = (query: CalcFieldSetQuery): string =>
  JSON.stringify([query.docId ?? null, query.recordSet, query.field]);

export const rangeContainsCell = (
  range: CalcRangeRef,
  cell: CalcCellRef
): boolean =>
  (range.docId ?? undefined) === (cell.docId ?? undefined) &&
  range.sheet === cell.sheet &&
  cell.row >= range.startRow &&
  cell.row <= range.endRow &&
  cell.col >= range.startCol &&
  cell.col <= range.endCol;

export const cellCoordKey = (row: number, col: number): string =>
  `${row}:${col}`;
