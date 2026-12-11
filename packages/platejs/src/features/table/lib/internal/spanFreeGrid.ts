import { ElementApi, type Element, type Path } from '../../../../core';
import type { TableCellElement, TableRowElement } from '../BaseTablePlugin';
import type { TableGrid, TableGridAnchor, TableGridProblem } from './grid';

const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const EMPTY_PROBLEMS: readonly TableGridProblem[] = Object.freeze([]);
const EMPTY_ROW_SPAN_RANGES: readonly TableRowSpanRange[] = Object.freeze([]);
const EMPTY_MERGED_RANGES: readonly TableMergedRange[] = Object.freeze([]);
const SPAN_FREE_ANCHOR_AT = Symbol('spanFreeAnchorAt');

export const TABLE_CELL_OPERATION_KEY = Symbol('tableCellOperationKey');

type TableRowSpanRange = Readonly<{
  cellIndex: number;
  colSpan: number;
  rowSpan: number;
}>;

export type TableMergedRange = Readonly<{
  cellIndex: number;
  colSpan: number;
  row: number;
  rowSpan: number;
}>;

type TableRowSummary = Readonly<{
  allValidCells: boolean;
  cellCount: number;
  childrenRef: readonly unknown[];
  hasAuthored: boolean;
  hasInvalidSpan: boolean;
  hasOpKey: boolean;
  hasSpans: boolean;
  mergedSpans: readonly TableRowSpanRange[];
}>;

export type TableStructureSummary = Readonly<{
  allValidCells: boolean;
  allValidRows: boolean;
  hasAuthored: boolean;
  hasInvalidSpan: boolean;
  hasOpKey: boolean;
  hasSpans: boolean;
  height: number;
  isRectangular: boolean;
  mergedRanges: readonly TableMergedRange[];
  reusedStructuralEpoch: boolean;
  structuralEpoch: number;
  width: number;
}>;

type StructuralEpochHint = Readonly<{
  epoch: number;
  hasAuthored: boolean;
  hasInvalidSpan: boolean;
  hasOpKey: boolean;
  hasSpans: boolean;
  height: number;
  isRectangular: boolean;
  mergedCount: number;
  width: number;
}>;

const rowSummaryCache = new WeakMap<Element, TableRowSummary>();
const tableSummaryCache = new WeakMap<Element, TableStructureSummary>();
const structuralEpochByRow = new WeakMap<Element, StructuralEpochHint>();
let nextStructuralEpoch = 1;

const isValidPositiveSpan = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  Number.isFinite(value) &&
  value > 0;

const summarizeTableRow = (row: Element): TableRowSummary => {
  const cells = row.children;
  const cellCount = cells.length;
  const cached = rowSummaryCache.get(row);

  if (
    cached &&
    cached.childrenRef === cells &&
    cached.cellCount === cellCount
  ) {
    return cached;
  }

  let allValidCells = true;
  let hasAuthored = 'authored' in row;
  let hasInvalidSpan = false;
  let hasOpKey = false;
  let hasSpans = false;
  let mergedSpans: TableRowSpanRange[] | null = null;

  for (let c = 0; c < cellCount; c += 1) {
    const cell = cells[c];

    if (!ElementApi.isElement(cell)) {
      allValidCells = false;
      continue;
    }

    if (!hasAuthored && 'authored' in cell) {
      hasAuthored = true;
    }

    const tableCell = cell as TableCellElement &
      Record<symbol, string | undefined>;

    if (!hasOpKey && tableCell[TABLE_CELL_OPERATION_KEY] !== undefined) {
      hasOpKey = true;
    }

    const rawColSpan = tableCell.colSpan;
    const rawRowSpan = tableCell.rowSpan;

    if (rawColSpan !== undefined || rawRowSpan !== undefined) {
      const validCol =
        rawColSpan === undefined || isValidPositiveSpan(rawColSpan);
      const validRow =
        rawRowSpan === undefined || isValidPositiveSpan(rawRowSpan);

      if (!validCol || !validRow) {
        hasInvalidSpan = true;
      }

      const colSpan = validCol && rawColSpan !== undefined ? rawColSpan : 1;
      const rowSpan = validRow && rawRowSpan !== undefined ? rawRowSpan : 1;

      if (colSpan > 1 || rowSpan > 1) {
        hasSpans = true;
        const range: TableRowSpanRange = IS_PRODUCTION
          ? { cellIndex: c, colSpan, rowSpan }
          : Object.freeze({ cellIndex: c, colSpan, rowSpan });

        if (!mergedSpans) mergedSpans = [range];
        else mergedSpans.push(range);
      }
    }
  }

  const summary: TableRowSummary = {
    allValidCells,
    cellCount,
    childrenRef: cells,
    hasAuthored,
    hasInvalidSpan,
    hasOpKey,
    hasSpans,
    mergedSpans: mergedSpans
      ? IS_PRODUCTION
        ? mergedSpans
        : Object.freeze(mergedSpans)
      : EMPTY_ROW_SPAN_RANGES,
  };
  const finalSummary = IS_PRODUCTION ? summary : Object.freeze(summary);

  rowSummaryCache.set(row, finalSummary);

  return finalSummary;
};

const readMatchingEpochHint = (
  rows: readonly unknown[],
  height: number,
  width: number,
  isRectangular: boolean,
  hasSpans: boolean,
  hasInvalidSpan: boolean,
  hasOpKey: boolean,
  hasAuthored: boolean,
  mergedCount: number
): StructuralEpochHint | null => {
  if (height === 0 || mergedCount > 0) return null;

  const first = rows[0];
  const last = height > 1 ? rows[height - 1] : undefined;
  const candidate =
    (ElementApi.isElement(first)
      ? structuralEpochByRow.get(first)
      : undefined) ??
    (ElementApi.isElement(last) ? structuralEpochByRow.get(last) : undefined);

  if (
    candidate &&
    candidate.height === height &&
    candidate.width === width &&
    candidate.isRectangular === isRectangular &&
    candidate.hasSpans === hasSpans &&
    candidate.hasInvalidSpan === hasInvalidSpan &&
    candidate.hasOpKey === hasOpKey &&
    candidate.hasAuthored === hasAuthored &&
    candidate.mergedCount === mergedCount
  ) {
    return candidate;
  }

  return null;
};

const recordEpochHint = (
  rows: readonly unknown[],
  summary: TableStructureSummary
) => {
  if (summary.height === 0 || summary.mergedRanges.length > 0) return;

  const hint: StructuralEpochHint = {
    epoch: summary.structuralEpoch,
    hasAuthored: summary.hasAuthored,
    hasInvalidSpan: summary.hasInvalidSpan,
    hasOpKey: summary.hasOpKey,
    hasSpans: summary.hasSpans,
    height: summary.height,
    isRectangular: summary.isRectangular,
    mergedCount: 0,
    width: summary.width,
  };
  const first = rows[0];

  if (ElementApi.isElement(first)) structuralEpochByRow.set(first, hint);
  if (summary.height > 1) {
    const last = rows[summary.height - 1];

    if (ElementApi.isElement(last)) structuralEpochByRow.set(last, hint);
  }
};

export const summarizeTableStructure = (
  table: Element
): TableStructureSummary => {
  const cached = tableSummaryCache.get(table);

  if (cached) return cached;

  const rows = table.children;
  const height = rows.length;
  let allValidRows = true;
  let allValidCells = true;
  let hasAuthored = 'authored' in table;
  let hasInvalidSpan = false;
  let hasOpKey = false;
  let hasSpans = false;
  let isRectangular = true;
  let width = 0;
  let mergedRanges: TableMergedRange[] | null = null;

  for (let r = 0; r < height; r += 1) {
    const row = rows[r];

    if (!ElementApi.isElement(row)) {
      allValidRows = false;
      isRectangular = false;
      continue;
    }

    const rowSummary = summarizeTableRow(row);

    if (r === 0) {
      width = rowSummary.cellCount;
    } else if (rowSummary.cellCount !== width) {
      isRectangular = false;
      if (rowSummary.cellCount > width) width = rowSummary.cellCount;
    }

    if (!rowSummary.allValidCells) allValidCells = false;
    if (rowSummary.hasAuthored) hasAuthored = true;
    if (rowSummary.hasInvalidSpan) hasInvalidSpan = true;
    if (rowSummary.hasOpKey) hasOpKey = true;
    if (rowSummary.hasSpans) {
      hasSpans = true;
      for (const span of rowSummary.mergedSpans) {
        const entry: TableMergedRange = IS_PRODUCTION
          ? {
              cellIndex: span.cellIndex,
              colSpan: span.colSpan,
              row: r,
              rowSpan: span.rowSpan,
            }
          : Object.freeze({
              cellIndex: span.cellIndex,
              colSpan: span.colSpan,
              row: r,
              rowSpan: span.rowSpan,
            });

        if (!mergedRanges) mergedRanges = [entry];
        else mergedRanges.push(entry);
      }
    }
  }

  const finalMergedRanges = mergedRanges
    ? IS_PRODUCTION
      ? mergedRanges
      : Object.freeze(mergedRanges)
    : EMPTY_MERGED_RANGES;
  const matchingHint = readMatchingEpochHint(
    rows,
    height,
    width,
    isRectangular,
    hasSpans,
    hasInvalidSpan,
    hasOpKey,
    hasAuthored,
    finalMergedRanges.length
  );
  const structuralEpoch = matchingHint
    ? matchingHint.epoch
    : (nextStructuralEpoch += 1);
  const summary: TableStructureSummary = {
    allValidCells,
    allValidRows,
    hasAuthored,
    hasInvalidSpan,
    hasOpKey,
    hasSpans,
    height,
    isRectangular,
    mergedRanges: finalMergedRanges,
    reusedStructuralEpoch: matchingHint !== null,
    structuralEpoch,
    width,
  };
  const finalSummary = IS_PRODUCTION ? summary : Object.freeze(summary);

  tableSummaryCache.set(table, finalSummary);
  recordEpochHint(rows, finalSummary);

  return finalSummary;
};

export const stampCleanTableStructure = (table: Element): void => {
  if (tableSummaryCache.has(table) || 'authored' in table) return;

  const rows = table.children;
  const height = rows.length;

  if (height === 0) return;

  const firstRow = rows[0];

  if (!ElementApi.isElement(firstRow)) return;

  const width = firstRow.children.length;

  for (let r = 0; r < height; r += 1) {
    const row = rows[r];

    if (!ElementApi.isElement(row) || row.children.length !== width) return;
    if (!rowSummaryCache.has(row)) {
      const rowSummary: TableRowSummary = {
        allValidCells: true,
        cellCount: width,
        childrenRef: row.children,
        hasAuthored: false,
        hasInvalidSpan: false,
        hasOpKey: false,
        hasSpans: false,
        mergedSpans: EMPTY_ROW_SPAN_RANGES,
      };

      rowSummaryCache.set(
        row,
        IS_PRODUCTION ? rowSummary : Object.freeze(rowSummary)
      );
    }
  }

  const summary: TableStructureSummary = {
    allValidCells: true,
    allValidRows: true,
    hasAuthored: false,
    hasInvalidSpan: false,
    hasOpKey: false,
    hasSpans: false,
    height,
    isRectangular: true,
    mergedRanges: EMPTY_MERGED_RANGES,
    reusedStructuralEpoch: false,
    structuralEpoch: (nextStructuralEpoch += 1),
    width,
  };
  const finalSummary = IS_PRODUCTION ? summary : Object.freeze(summary);

  tableSummaryCache.set(table, finalSummary);
  recordEpochHint(rows, finalSummary);
};

type SpanFreeTableGrid = TableGrid & {
  readonly [SPAN_FREE_ANCHOR_AT]?: (
    row: number,
    col: number
  ) => TableGridAnchor | null;
};

export const freezeGridMap = <K, V>(map: Map<K, V>): ReadonlyMap<K, V> => {
  if (IS_PRODUCTION) return map;
  const view: ReadonlyMap<K, V> = {
    [Symbol.iterator]: () => map[Symbol.iterator](),
    entries: () => map.entries(),
    forEach: (callback, thisArg) => {
      map.forEach((value, key) => {
        callback.call(thisArg, value, key, view);
      });
    },
    get: (key) => map.get(key),
    has: (key) => map.has(key),
    keys: () => map.keys(),
    get size() {
      return map.size;
    },
    values: () => map.values(),
  };

  return Object.freeze(view);
};

export const isSpanFreeTableGrid = (grid: TableGrid): boolean =>
  (grid as SpanFreeTableGrid)[SPAN_FREE_ANCHOR_AT] !== undefined;

export const getTableGridAnchorAt = (
  grid: TableGrid,
  row: number,
  col: number
): TableGridAnchor | null => {
  const fast = (grid as SpanFreeTableGrid)[SPAN_FREE_ANCHOR_AT];

  return fast ? fast(row, col) : (grid.slots[row]?.[col] ?? null);
};

export const createGridPathMap = (
  anchorAt: (row: number, col: number) => TableGridAnchor | null | undefined,
  rowCount: number,
  rowLengthAt: (row: number) => number,
  size: number
): ReadonlyMap<string, TableGridAnchor> => {
  const lookup = (pathStr: string): TableGridAnchor | undefined => {
    if (typeof pathStr !== 'string') return undefined;
    const len = pathStr.length;

    if (len < 3) return undefined;

    const c0 = pathStr.charCodeAt(0);

    if (c0 < 48 || c0 > 57) return undefined;

    let row = c0 - 48;
    let i = 1;

    if (row !== 0) {
      while (i < len) {
        const ch = pathStr.charCodeAt(i);

        if (ch === 44) break;
        if (ch < 48 || ch > 57) return undefined;
        row = row * 10 + (ch - 48);
        i += 1;
      }
    }

    if (i >= len - 1 || pathStr.charCodeAt(i) !== 44) return undefined;
    i += 1;

    const c1 = pathStr.charCodeAt(i);

    if (c1 < 48 || c1 > 57) return undefined;

    let col = c1 - 48;
    i += 1;

    if (col === 0) {
      if (i !== len) return undefined;
    } else {
      while (i < len) {
        const ch = pathStr.charCodeAt(i);

        if (ch < 48 || ch > 57) return undefined;
        col = col * 10 + (ch - 48);
        i += 1;
      }
    }

    return anchorAt(row, col) ?? undefined;
  };
  const view: ReadonlyMap<string, TableGridAnchor> = {
    [Symbol.iterator]: () => view.entries(),
    *entries(): MapIterator<[string, TableGridAnchor]> {
      for (let r = 0; r < rowCount; r += 1) {
        const len = rowLengthAt(r);

        for (let c = 0; c < len; c += 1) {
          const anchor = anchorAt(r, c);

          if (anchor) yield [`${r},${c}`, anchor];
        }
      }
    },
    forEach(callback, thisArg) {
      for (const [k, v] of view.entries()) {
        callback.call(thisArg, v, k, view);
      }
    },
    get: lookup,
    has: (key) => lookup(key) !== undefined,
    *keys(): MapIterator<string> {
      for (let r = 0; r < rowCount; r += 1) {
        const len = rowLengthAt(r);

        for (let c = 0; c < len; c += 1) {
          yield `${r},${c}`;
        }
      }
    },
    get size() {
      return size;
    },
    *values(): MapIterator<TableGridAnchor> {
      for (let r = 0; r < rowCount; r += 1) {
        const len = rowLengthAt(r);

        for (let c = 0; c < len; c += 1) {
          const anchor = anchorAt(r, c);

          if (anchor) yield anchor;
        }
      }
    },
  };

  return IS_PRODUCTION ? view : Object.freeze(view);
};

export const createSpanFreeTableGrid = (
  table: Element,
  height: number,
  width: number,
  structuralEpoch = 0
): TableGrid => {
  const rows = table.children;
  const total = height * width;
  const rowCache = new Array<Array<TableGridAnchor | undefined> | undefined>(
    height
  );

  const anchorAt = (row: number, col: number): TableGridAnchor | null => {
    if (
      !Number.isInteger(row) ||
      !Number.isInteger(col) ||
      row < 0 ||
      row >= height ||
      col < 0 ||
      col >= width
    ) {
      return null;
    }

    let cachedRow = rowCache[row];

    if (cachedRow) {
      const hit = cachedRow[col];

      if (hit) return hit;
    } else {
      cachedRow = new Array<TableGridAnchor | undefined>(width);
      rowCache[row] = cachedRow;
    }

    const tableRow = rows[row] as TableRowElement;
    const cell = (tableRow.children as readonly TableCellElement[])[col];
    const path: Path = IS_PRODUCTION ? [row, col] : Object.freeze([row, col]);
    const rawAnchor: TableGridAnchor = {
      cell,
      cellIndex: col,
      col,
      colSpan: 1,
      key: `${row},${col}`,
      order: row * width + col,
      path,
      row,
      rowSpan: 1,
    };
    const anchor = IS_PRODUCTION ? rawAnchor : Object.freeze(rawAnchor);

    cachedRow[col] = anchor;

    return anchor;
  };

  let materializedAnchors: readonly TableGridAnchor[] | null = null;
  let materializedRows: ReadonlyArray<readonly TableGridAnchor[]> | null = null;
  let materializedByCell: ReadonlyMap<
    TableCellElement,
    TableGridAnchor
  > | null = null;

  const ensureMaterializedRows = () => {
    if (materializedRows) return materializedRows;

    const allRows: TableGridAnchor[][] = new Array(height);

    for (let r = 0; r < height; r += 1) {
      const rowList: TableGridAnchor[] = new Array(width);

      for (let c = 0; c < width; c += 1) {
        rowList[c] = anchorAt(r, c) as TableGridAnchor;
      }
      allRows[r] = IS_PRODUCTION
        ? rowList
        : (Object.freeze(rowList) as unknown as TableGridAnchor[]);
    }
    materializedRows = IS_PRODUCTION ? allRows : Object.freeze(allRows);

    return materializedRows;
  };

  const ensureMaterializedAnchors = () => {
    if (materializedAnchors) return materializedAnchors;

    const allRows = ensureMaterializedRows();
    const list: TableGridAnchor[] = new Array(total);
    let idx = 0;

    for (let r = 0; r < height; r += 1) {
      const rowList = allRows[r];

      for (let c = 0; c < width; c += 1) {
        list[idx] = rowList[c];
        idx += 1;
      }
    }
    materializedAnchors = IS_PRODUCTION ? list : Object.freeze(list);

    return materializedAnchors;
  };

  const ensureMaterializedByCell = () => {
    if (materializedByCell) return materializedByCell;

    const map = new Map<TableCellElement, TableGridAnchor>();

    for (const anchor of ensureMaterializedAnchors()) {
      map.set(anchor.cell, anchor);
    }
    materializedByCell = freezeGridMap(map);

    return materializedByCell;
  };

  const frozenByPath = createGridPathMap(anchorAt, height, () => width, total);

  const grid: SpanFreeTableGrid = {
    [SPAN_FREE_ANCHOR_AT]: anchorAt,
    get anchors() {
      return ensureMaterializedAnchors();
    },
    get anchorsByRow() {
      return ensureMaterializedRows();
    },
    get byCell() {
      return ensureMaterializedByCell();
    },
    byKey: frozenByPath,
    byPath: frozenByPath,
    hasSpans: false,
    height,
    mergedRanges: EMPTY_MERGED_RANGES,
    problems: EMPTY_PROBLEMS,
    get slots() {
      return ensureMaterializedRows();
    },
    structuralEpoch,
    width,
  };

  return IS_PRODUCTION ? grid : Object.freeze(grid);
};
