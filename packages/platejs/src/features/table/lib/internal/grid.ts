import {
  ElementApi,
  type EditorStateView,
  type Element,
  type NodeKey,
  type Path,
} from '../../../../core';
import type { TableCellElement, TableRowElement } from '../BaseTablePlugin';
import {
  createGridPathMap as createIndexedGridPathMap,
  createSpanFreeTableGrid,
  freezeGridMap,
  getTableGridAnchorAt,
  isSpanFreeTableGrid,
  summarizeTableStructure,
  TABLE_CELL_OPERATION_KEY,
  type TableStructureSummary,
} from './spanFreeGrid';
import { getColSpan, getRowSpan } from './tableCellHtml';

export {
  getTableGridAnchorAt,
  isSpanFreeTableGrid,
  summarizeTableStructure,
  TABLE_CELL_OPERATION_KEY,
};

export type TableGridProblem =
  | Readonly<{
      cellPath: Path;
      kind: 'collision';
      occupiedCellPath: Path;
      slot: Readonly<{ col: number; row: number }>;
    }>
  | Readonly<{
      cellPath: Path;
      kind: 'invalid-col-span' | 'invalid-row-span';
      value: unknown;
    }>
  | Readonly<{
      actual: number;
      cellPath: Path;
      kind: 'row-span-overflow';
      requested: number;
    }>
  | Readonly<{
      kind: 'uncovered-slot';
      slot: Readonly<{ col: number; row: number }>;
    }>;

export type TableGridAnchor = Readonly<{
  cell: TableCellElement;
  cellIndex: number;
  col: number;
  colSpan: number;
  key: string;
  order: number;
  path: Path;
  row: number;
  rowSpan: number;
}>;

export type TableGrid = Readonly<{
  anchors: readonly TableGridAnchor[];
  anchorsByRow: ReadonlyArray<readonly TableGridAnchor[]>;
  byCell: ReadonlyMap<TableCellElement, TableGridAnchor>;
  byKey: ReadonlyMap<string, TableGridAnchor>;
  byPath: ReadonlyMap<string, TableGridAnchor>;
  hasSpans: boolean;
  height: number;
  problems: readonly TableGridProblem[];
  slots: ReadonlyArray<ReadonlyArray<TableGridAnchor | null>>;
  width: number;
}>;

type TableGridCompilerMetrics = Readonly<{
  cacheHitCount: number;
  compileCount: number;
}>;

export type TableSpanIndex = Readonly<{
  rowIndex: ReadonlyMap<unknown, number>;
  spannedGaps: ReadonlySet<number>;
  spannedRows: ReadonlySet<number>;
}>;

type TableSpanIndexMetrics = Readonly<{
  buildCount: number;
  cacheHitCount: number;
}>;

const cache = new WeakMap<Element, TableGrid>();
const spanIndexCache = new WeakMap<Element, TableSpanIndex>();
const EMPTY_SPANNED_SET: ReadonlySet<number> = new Set<number>();
let cacheHitCount = 0;
let compileCount = 0;
let spanIndexBuildCount = 0;
let spanIndexCacheHitCount = 0;

const isValidSpan = (value: unknown) =>
  value === undefined ||
  (typeof value === 'number' &&
    Number.isInteger(value) &&
    Number.isFinite(value) &&
    value > 0);

export const isTableColumnSizes = (
  value: unknown
): value is Array<number | null> =>
  Array.isArray(value) &&
  value.every(
    (size) =>
      size === null ||
      (typeof size === 'number' && Number.isFinite(size) && size > 0)
  );

export const getTableColumnSizes = (node: Element) =>
  isTableColumnSizes(node.columnWidths) ? node.columnWidths : undefined;

const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const freezeMap = freezeGridMap;

const createGridPathMap = (
  anchorsByRow: ReadonlyArray<readonly TableGridAnchor[]>,
  size: number
): ReadonlyMap<string, TableGridAnchor> =>
  createIndexedGridPathMap(
    (row, col) => anchorsByRow[row]?.[col],
    anchorsByRow.length,
    (row) => anchorsByRow[row]?.length ?? 0,
    size
  );

export const getTableColumnCount = (table: Element): number => {
  const isFrozenTable =
    Object.isFrozen(table) && Object.isFrozen(table.children);

  if (isFrozenTable) {
    const cached = cache.get(table);

    if (cached) return cached.width;
  }

  const summary = summarizeTableStructure(table);

  if (
    summary.height > 0 &&
    summary.width > 0 &&
    summary.allValidRows &&
    summary.allValidCells &&
    summary.isRectangular &&
    !summary.hasSpans &&
    !summary.hasInvalidSpan
  ) {
    return summary.width;
  }

  return isFrozenTable
    ? compileCachedTableGrid(table).width
    : buildTableGrid(table, undefined, summary).width;
};

const buildSpanFreeKeyedGrid = (
  table: Element,
  summary: TableStructureSummary,
  getKey?: (cell: TableCellElement, path: Path) => string
): TableGrid => {
  compileCount += 1;

  const rows = table.children;
  const { height, width } = summary;
  const total = height * width;
  const anchors = new Array<TableGridAnchor>(total);
  const anchorsByRow = new Array<TableGridAnchor[]>(height);
  const byCell = new Map<TableCellElement, TableGridAnchor>();
  const customByKey = new Map<string, TableGridAnchor>();
  let order = 0;

  for (let row = 0; row < height; row += 1) {
    const tableRow = rows[row] as TableRowElement;
    const cells = tableRow.children as readonly TableCellElement[];
    const rowAnchors = new Array<TableGridAnchor>(width);

    for (let col = 0; col < width; col += 1) {
      const cell = cells[col];
      const cellPath: Path = IS_PRODUCTION
        ? [row, col]
        : Object.freeze([row, col]);
      const opKey = (
        cell as TableCellElement & {
          [TABLE_CELL_OPERATION_KEY]?: string;
        }
      )[TABLE_CELL_OPERATION_KEY];
      const key = getKey?.(cell, cellPath) ?? opKey ?? `${row},${col}`;
      const anchor: TableGridAnchor = {
        cell,
        cellIndex: col,
        col,
        colSpan: 1,
        key,
        order,
        path: cellPath,
        row,
        rowSpan: 1,
      };

      anchors[order] = anchor;
      rowAnchors[col] = anchor;
      byCell.set(cell, anchor);
      customByKey.set(key, anchor);
      order += 1;
    }

    anchorsByRow[row] = IS_PRODUCTION
      ? rowAnchors
      : (Object.freeze(rowAnchors) as unknown as TableGridAnchor[]);
  }

  const byPath = createGridPathMap(anchorsByRow, total);
  const byKey = IS_PRODUCTION ? customByKey : freezeMap(customByKey);

  return IS_PRODUCTION
    ? {
        anchors,
        anchorsByRow,
        byCell,
        byKey,
        byPath,
        hasSpans: false,
        height,
        problems: Object.freeze([]),
        slots: anchorsByRow,
        width,
      }
    : Object.freeze({
        anchors: Object.freeze(anchors),
        anchorsByRow: Object.freeze(anchorsByRow),
        byCell: freezeMap(byCell),
        byKey,
        byPath,
        hasSpans: false,
        height,
        problems: Object.freeze([]),
        slots: Object.freeze(anchorsByRow),
        width,
      });
};

const buildTableGrid = (
  table: Element,
  getKey?: (cell: TableCellElement, path: Path) => string,
  summary?: TableStructureSummary
): TableGrid => {
  if (
    summary &&
    summary.height > 0 &&
    summary.width > 0 &&
    summary.allValidRows &&
    summary.allValidCells &&
    summary.isRectangular &&
    !summary.hasSpans &&
    !summary.hasInvalidSpan
  ) {
    return buildSpanFreeKeyedGrid(table, summary, getKey);
  }

  compileCount += 1;

  const rows = table.children;
  const height = rows.length;
  let hasSpans = false;
  const slots = new Array<Array<TableGridAnchor | null>>(height);
  const anchorsByRow: TableGridAnchor[][] = new Array(height);

  for (let i = 0; i < height; i++) {
    slots[i] = [];
    anchorsByRow[i] = [];
  }

  const anchors: TableGridAnchor[] = [];
  const byCell = new Map<TableCellElement, TableGridAnchor>();
  let customByKey: Map<string, TableGridAnchor> | null = getKey
    ? new Map<string, TableGridAnchor>()
    : null;
  const problems: TableGridProblem[] = [];
  let width = 0;

  for (let row = 0; row < height; row++) {
    const tableRow = rows[row] as TableRowElement;
    const cells = tableRow.children as readonly TableCellElement[];
    const rowSlots = slots[row];
    const rowAnchors = anchorsByRow[row];
    let col = 0;

    for (let cellIndex = 0; cellIndex < cells.length; cellIndex++) {
      const cell = cells[cellIndex];

      while (rowSlots[col]) col += 1;

      const cellPath: Path = IS_PRODUCTION
        ? [row, cellIndex]
        : Object.freeze([row, cellIndex]);
      const rawColSpan = cell.colSpan;
      const rawRowSpan = cell.rowSpan;
      const requestedRowSpan = rawRowSpan === undefined ? 1 : getRowSpan(cell);
      const colSpan = rawColSpan === undefined ? 1 : getColSpan(cell);
      const rowSpan =
        requestedRowSpan === 1
          ? 1
          : Math.min(requestedRowSpan, Math.max(height - row, 1));

      if (rawColSpan !== undefined && !isValidSpan(rawColSpan)) {
        problems.push(
          Object.freeze({
            cellPath,
            kind: 'invalid-col-span',
            value: rawColSpan,
          })
        );
      }
      if (rawRowSpan !== undefined && !isValidSpan(rawRowSpan)) {
        problems.push(
          Object.freeze({
            cellPath,
            kind: 'invalid-row-span',
            value: rawRowSpan,
          })
        );
      }
      if (requestedRowSpan > rowSpan) {
        problems.push(
          Object.freeze({
            actual: rowSpan,
            cellPath,
            kind: 'row-span-overflow',
            requested: requestedRowSpan,
          })
        );
      }

      const opKey = (
        cell as TableCellElement & {
          [TABLE_CELL_OPERATION_KEY]?: string;
        }
      )[TABLE_CELL_OPERATION_KEY];
      const explicitKey = getKey?.(cell, cellPath) ?? opKey;
      const key = explicitKey ?? `${row},${cellIndex}`;
      const anchor: TableGridAnchor = {
        cell,
        cellIndex,
        col,
        colSpan,
        key,
        order: anchors.length,
        path: cellPath,
        row,
        rowSpan,
      };

      anchors.push(anchor);
      rowAnchors.push(anchor);
      byCell.set(cell, anchor);
      if (explicitKey !== undefined && customByKey === null) {
        customByKey = new Map<string, TableGridAnchor>();
        for (let i = 0; i < anchors.length - 1; i += 1) {
          customByKey.set(anchors[i].key, anchors[i]);
        }
      }
      if (customByKey !== null) {
        customByKey.set(key, anchor);
      }

      if (rowSpan === 1 && colSpan === 1) {
        rowSlots[col] = anchor;
      } else {
        hasSpans = true;
        for (let rowOffset = 0; rowOffset < rowSpan; rowOffset++) {
          const targetRowSlots = slots[row + rowOffset];

          for (let colOffset = 0; colOffset < colSpan; colOffset++) {
            const slotCol = col + colOffset;
            const occupied = targetRowSlots[slotCol];

            if (occupied) {
              problems.push(
                Object.freeze({
                  cellPath,
                  kind: 'collision',
                  occupiedCellPath: occupied.path,
                  slot: Object.freeze({ col: slotCol, row: row + rowOffset }),
                })
              );
            } else {
              targetRowSlots[slotCol] = anchor;
            }
          }
        }
      }

      col += colSpan;
      if (col > width) width = col;
    }
  }

  for (let row = 0; row < height; row++) {
    const rowSlots = slots[row];

    if (rowSlots.length === width) {
      let hasGap = false;

      for (let col = 0; col < width; col++) {
        if (!rowSlots[col]) {
          hasGap = true;
          break;
        }
      }

      if (!hasGap) continue;
    }

    for (let col = 0; col < width; col++) {
      if (!rowSlots[col]) {
        rowSlots[col] = null;
        problems.push(
          Object.freeze({
            kind: 'uncovered-slot',
            slot: Object.freeze({ col, row }),
          })
        );
      }
    }
  }

  const byPath = createGridPathMap(anchorsByRow, anchors.length);
  const byKey = customByKey
    ? IS_PRODUCTION
      ? customByKey
      : freezeMap(customByKey)
    : byPath;

  const grid: TableGrid = IS_PRODUCTION
    ? {
        anchors,
        anchorsByRow,
        byCell,
        byKey,
        byPath,
        hasSpans,
        height,
        problems,
        slots,
        width,
      }
    : Object.freeze({
        anchors: Object.freeze(anchors),
        anchorsByRow: Object.freeze(
          anchorsByRow.map((row) => Object.freeze(row))
        ),
        byCell: freezeMap(byCell),
        byKey,
        byPath,
        hasSpans,
        height,
        problems: Object.freeze(problems),
        slots: Object.freeze(slots.map((row) => Object.freeze(row))),
        width,
      });

  return grid;
};

const recentBaseGrids: Array<WeakRef<Element>> = [];

const createOverlayMap = <K, V>(
  base: ReadonlyMap<K, V>,
  removedKey: K,
  addedKey: K,
  addedValue: V
): ReadonlyMap<K, V> => {
  const sameKey = Object.is(removedKey, addedKey);
  const view: ReadonlyMap<K, V> = {
    [Symbol.iterator]: () => view.entries(),
    *entries(): MapIterator<[K, V]> {
      for (const [k, v] of base.entries()) {
        if (Object.is(k, removedKey)) {
          if (sameKey) {
            yield [addedKey, addedValue];
          }
          continue;
        }
        yield [k, v];
      }
      if (!sameKey) {
        yield [addedKey, addedValue];
      }
    },
    forEach: (callback, thisArg) => {
      for (const [k, v] of view.entries()) {
        callback.call(thisArg, v, k, view);
      }
    },
    get: (key) => {
      if (Object.is(key, addedKey)) return addedValue;
      if (!sameKey && Object.is(key, removedKey)) return undefined;

      return base.get(key);
    },
    has: (key) => {
      if (Object.is(key, addedKey)) return true;
      if (!sameKey && Object.is(key, removedKey)) return false;

      return base.has(key);
    },
    *keys(): MapIterator<K> {
      for (const [k] of view.entries()) yield k;
    },
    get size() {
      return base.size;
    },
    *values(): MapIterator<V> {
      for (const [, v] of view.entries()) yield v;
    },
  };

  return IS_PRODUCTION ? view : Object.freeze(view);
};

const findSingleChangedCell = (
  table: Element,
  baseTable: Element,
  expectedWidth?: number
):
  | Readonly<{ kind: 'same' }>
  | Readonly<{
      baseRowNode: Element;
      changedCellIndex: number;
      changedRow: number;
      kind: 'cell';
      rowNode: Element;
    }>
  | null => {
  const rows = table.children;
  const baseRows = baseTable.children;

  if (rows.length !== baseRows.length || rows.length === 0) return null;

  let changedRow = -1;

  for (let r = 0; r < rows.length; r += 1) {
    if (rows[r] !== baseRows[r]) {
      if (changedRow !== -1) return null;
      changedRow = r;
    }
  }

  if (changedRow === -1) return { kind: 'same' };

  const rowNode = rows[changedRow];
  const baseRowNode = baseRows[changedRow];

  if (
    !ElementApi.isElement(rowNode) ||
    !ElementApi.isElement(baseRowNode) ||
    rowNode.children.length !== (expectedWidth ?? baseRowNode.children.length)
  ) {
    return null;
  }

  let changedCellIndex = -1;

  for (let c = 0; c < rowNode.children.length; c += 1) {
    if (rowNode.children[c] !== baseRowNode.children[c]) {
      if (changedCellIndex !== -1) return null;
      changedCellIndex = c;
    }
  }

  if (changedCellIndex === -1) return { kind: 'same' };

  return {
    baseRowNode,
    changedCellIndex,
    changedRow,
    kind: 'cell',
    rowNode,
  };
};

const tryDeriveSingleCellGrid = (
  table: Element,
  baseTable: Element,
  baseGrid: TableGrid
): TableGrid | null => {
  if (baseGrid.problems.length > 0) return null;

  const diff = findSingleChangedCell(table, baseTable);

  if (!diff) return null;
  if (diff.kind === 'same') return baseGrid;

  const { baseRowNode, changedCellIndex, changedRow, rowNode } = diff;

  const nextCell = rowNode.children[changedCellIndex];
  const prevCell = baseRowNode.children[changedCellIndex];

  if (
    !ElementApi.isElement(nextCell) ||
    !ElementApi.isElement(prevCell) ||
    nextCell.colSpan !== prevCell.colSpan ||
    nextCell.rowSpan !== prevCell.rowSpan ||
    (nextCell as TableCellElement & { [TABLE_CELL_OPERATION_KEY]?: string })[
      TABLE_CELL_OPERATION_KEY
    ] !==
      (prevCell as TableCellElement & { [TABLE_CELL_OPERATION_KEY]?: string })[
        TABLE_CELL_OPERATION_KEY
      ]
  ) {
    return null;
  }

  const prevAnchor = baseGrid.byCell.get(prevCell as TableCellElement);
  const baseRowAnchors = baseGrid.anchorsByRow[changedRow];

  if (
    !prevAnchor ||
    !baseRowAnchors ||
    baseRowAnchors.length !== rowNode.children.length ||
    baseRowAnchors[changedCellIndex] !== prevAnchor
  ) {
    return null;
  }

  const nextAnchor: TableGridAnchor = IS_PRODUCTION
    ? { ...prevAnchor, cell: nextCell as TableCellElement }
    : Object.freeze({ ...prevAnchor, cell: nextCell as TableCellElement });

  const anchors = baseGrid.anchors.slice();
  anchors[prevAnchor.order] = nextAnchor;

  const anchorsByRow = baseGrid.anchorsByRow.slice();
  const nextRowAnchors = baseRowAnchors.slice();
  nextRowAnchors[changedCellIndex] = nextAnchor;
  anchorsByRow[changedRow] = IS_PRODUCTION
    ? nextRowAnchors
    : Object.freeze(nextRowAnchors);

  const slots = baseGrid.slots.slice();
  for (let dr = 0; dr < prevAnchor.rowSpan; dr += 1) {
    const r = prevAnchor.row + dr;
    const nextSlotRow = baseGrid.slots[r].slice();
    for (let dc = 0; dc < prevAnchor.colSpan; dc += 1) {
      nextSlotRow[prevAnchor.col + dc] = nextAnchor;
    }
    slots[r] = IS_PRODUCTION ? nextSlotRow : Object.freeze(nextSlotRow);
  }

  const byCell = createOverlayMap(
    baseGrid.byCell,
    prevCell as TableCellElement,
    nextCell as TableCellElement,
    nextAnchor
  );
  const byPath = createGridPathMap(anchorsByRow, anchors.length);
  const byKey =
    baseGrid.byKey === baseGrid.byPath
      ? byPath
      : createOverlayMap(
          baseGrid.byKey,
          prevAnchor.key,
          nextAnchor.key,
          nextAnchor
        );

  return IS_PRODUCTION
    ? {
        anchors,
        anchorsByRow,
        byCell,
        byKey,
        byPath,
        hasSpans: baseGrid.hasSpans,
        height: baseGrid.height,
        problems: baseGrid.problems,
        slots,
        width: baseGrid.width,
      }
    : Object.freeze({
        anchors: Object.freeze(anchors),
        anchorsByRow: Object.freeze(anchorsByRow),
        byCell,
        byKey,
        byPath,
        hasSpans: baseGrid.hasSpans,
        height: baseGrid.height,
        problems: baseGrid.problems,
        slots: Object.freeze(slots),
        width: baseGrid.width,
      });
};

const tryDeriveSpanFreeSingleCell = (
  table: Element,
  baseTable: Element,
  baseGrid: TableGrid
): TableGrid | null => {
  if (baseGrid.hasSpans || baseGrid.problems.length > 0) return null;

  const diff = findSingleChangedCell(table, baseTable, baseGrid.width);

  if (!diff) return null;
  if (diff.kind === 'same') return baseGrid;

  const nextCell = diff.rowNode.children[
    diff.changedCellIndex
  ] as TableCellElement;

  if (
    !ElementApi.isElement(nextCell) ||
    (nextCell.colSpan !== undefined && nextCell.colSpan !== 1) ||
    (nextCell.rowSpan !== undefined && nextCell.rowSpan !== 1) ||
    (nextCell as TableCellElement & { [TABLE_CELL_OPERATION_KEY]?: string })[
      TABLE_CELL_OPERATION_KEY
    ] !== undefined
  ) {
    return null;
  }

  return createSpanFreeTableGrid(table, baseGrid.height, baseGrid.width);
};

const compileCachedTableGrid = (table: Element): TableGrid => {
  const cached = cache.get(table);

  if (cached) {
    cacheHitCount += 1;

    return cached;
  }

  for (let i = recentBaseGrids.length - 1; i >= 0; i -= 1) {
    const baseTable = recentBaseGrids[i]?.deref();

    if (!baseTable) {
      recentBaseGrids.splice(i, 1);
      continue;
    }

    const baseGrid = cache.get(baseTable);

    if (!baseGrid) {
      recentBaseGrids.splice(i, 1);
      continue;
    }

    const derived = isSpanFreeTableGrid(baseGrid)
      ? tryDeriveSpanFreeSingleCell(table, baseTable, baseGrid)
      : tryDeriveSingleCellGrid(table, baseTable, baseGrid);

    if (derived) {
      cache.set(table, derived);
      cacheHitCount += 1;

      return derived;
    }
  }

  const summary = summarizeTableStructure(table);

  if (
    summary.height > 0 &&
    summary.width > 0 &&
    summary.allValidRows &&
    summary.allValidCells &&
    summary.isRectangular &&
    !summary.hasSpans &&
    !summary.hasInvalidSpan &&
    !summary.hasOpKey
  ) {
    compileCount += 1;
    const grid = createSpanFreeTableGrid(table, summary.height, summary.width);

    cache.set(table, grid);
    if (summary.height * summary.width >= 16) {
      recentBaseGrids.push(new WeakRef(table));
      if (recentBaseGrids.length > 4) recentBaseGrids.shift();
    }

    return grid;
  }

  const grid = buildTableGrid(table, undefined, summary);

  cache.set(table, grid);
  if (grid.problems.length === 0 && grid.anchors.length >= 16) {
    recentBaseGrids.push(new WeakRef(table));
    if (recentBaseGrids.length > 4) recentBaseGrids.shift();
  }

  return grid;
};

type TableGridStateView = Readonly<{
  key: EditorStateView['key'];
  nodes: EditorStateView['nodes'];
}>;

const createLazyKeyMap = (
  base: TableGrid,
  state: TableGridStateView,
  tablePath: Path,
  root?: string
): ReadonlyMap<string, TableGridAnchor> => {
  const resolved = new Map<string, TableGridAnchor>();
  let materialized: Map<string, TableGridAnchor> | null = null;

  const ensureMaterialized = () => {
    if (materialized) return materialized;
    materialized = new Map<string, TableGridAnchor>();
    for (const anchor of base.anchors) {
      const cellPath = tablePath.concat(anchor.path);
      const key = state.key(
        root ? { offset: 0, path: cellPath, root } : cellPath
      );

      if (!key) {
        throw new Error(`No table cell key found at path ${cellPath}`);
      }
      materialized.set(key, anchor);
    }

    return materialized;
  };

  const lookup = (key: string): TableGridAnchor | undefined => {
    if (materialized) return materialized.get(key);
    if (root !== undefined) return ensureMaterialized().get(key);
    const cached = resolved.get(key);

    if (cached) return cached;
    const entry = state.nodes.get(key as NodeKey);

    if (!entry) return undefined;
    const path = entry[1];

    if (path.length !== tablePath.length + 2) return undefined;
    for (let i = 0; i < tablePath.length; i++) {
      if (path[i] !== tablePath[i]) return undefined;
    }
    const anchor = base.byPath.get(
      `${path[tablePath.length]},${path[tablePath.length + 1]}`
    );

    if (anchor) resolved.set(key, anchor);

    return anchor;
  };

  const lazyMap: ReadonlyMap<string, TableGridAnchor> = {
    [Symbol.iterator]: () => ensureMaterialized()[Symbol.iterator](),
    entries: () => ensureMaterialized().entries(),
    forEach: (callbackfn, thisArg) =>
      ensureMaterialized().forEach(callbackfn, thisArg),
    get: lookup,
    has: (key) => lookup(key) !== undefined,
    keys: () => ensureMaterialized().keys(),
    get size() {
      return ensureMaterialized().size;
    },
    values: () => ensureMaterialized().values(),
  };

  return Object.freeze(lazyMap);
};

export function compileTableGrid(
  state: TableGridStateView,
  tablePath: Path,
  root?: string
): TableGrid;
export function compileTableGrid(table: Element): TableGrid;
export function compileTableGrid(
  stateOrTable: Element | TableGridStateView,
  tablePath?: Path,
  root?: string
): TableGrid {
  if (tablePath !== undefined) {
    const state = stateOrTable as TableGridStateView;
    const table = state.nodes.get(
      root ? { offset: 0, path: tablePath, root } : tablePath,
      { match: ElementApi.isElement }
    )?.[0];

    if (!table) {
      throw new Error(`No table found at path ${tablePath}`);
    }

    const base = compileCachedTableGrid(table);
    const wrapped = Object.create(base, {
      byKey: {
        configurable: false,
        enumerable: true,
        value: createLazyKeyMap(base, state, tablePath, root),
        writable: false,
      },
    }) as TableGrid;

    return IS_PRODUCTION ? wrapped : Object.freeze(wrapped);
  }

  return compileCachedTableGrid(stateOrTable as Element);
}

export const getTableSpanIndex = (table: Element): TableSpanIndex => {
  const isFrozenTable =
    Object.isFrozen(table) && Object.isFrozen(table.children);

  if (isFrozenTable) {
    const cached = spanIndexCache.get(table);

    if (cached) {
      spanIndexCacheHitCount += 1;

      return cached;
    }
  }

  const summary = summarizeTableStructure(table);
  spanIndexBuildCount += 1;

  const rowIndex = new Map<unknown, number>();

  table.children.forEach((row, index) => {
    rowIndex.set(row, index);
  });

  if (!summary.hasSpans) {
    const index: TableSpanIndex = Object.freeze({
      rowIndex: freezeMap(rowIndex),
      spannedGaps: EMPTY_SPANNED_SET,
      spannedRows: EMPTY_SPANNED_SET,
    });

    if (isFrozenTable) spanIndexCache.set(table, index);

    return index;
  }

  const spannedGaps = new Set<number>();
  const spannedRows = new Set<number>();

  for (const { row, rowSpan } of summary.mergedRanges) {
    const clampedRowSpan = Math.min(rowSpan, Math.max(summary.height - row, 1));

    if (clampedRowSpan <= 1) continue;

    const endRow = row + clampedRowSpan;

    for (let r = row; r < endRow; r += 1) {
      spannedRows.add(r);
      if (r > row) spannedGaps.add(r);
    }
  }

  const index: TableSpanIndex = Object.freeze({
    rowIndex: freezeMap(rowIndex),
    spannedGaps,
    spannedRows,
  });

  if (isFrozenTable) spanIndexCache.set(table, index);

  return index;
};

export const getTableSpanIndexMetrics = (): TableSpanIndexMetrics => ({
  buildCount: spanIndexBuildCount,
  cacheHitCount: spanIndexCacheHitCount,
});

export const resetTableSpanIndexMetrics = () => {
  spanIndexBuildCount = 0;
  spanIndexCacheHitCount = 0;
};

export type DetachedTableGrid =
  | Readonly<{ grid: TableGrid; kind: 'merged' }>
  | Readonly<{ kind: 'flat' }>
  | Readonly<{ kind: 'too-large' }>;

/**
 * Lay out a caller-owned table, which may change between reads, without the
 * identity cache. `flat` means no cell spans more than one slot. `too-large`
 * means the layout could hold more than `maxEmptySlots` empty slots, checked
 * before allocating, since any positive span is valid.
 */
export const compileDetachedTableGrid = (
  table: Element,
  maxEmptySlots: number
): DetachedTableGrid => {
  const rows = table.children as readonly TableRowElement[];
  // Row spans carry columns into the rows below them.
  const carryEndsAt = new Array<number>(rows.length + 1).fill(0);
  let carried = 0;
  let cells = 0;
  let merged = false;
  let width = 0;

  rows.forEach((row, rowIndex) => {
    carried -= carryEndsAt[rowIndex];

    let rowWidth = carried;

    for (const cell of row.children as readonly TableCellElement[]) {
      const colSpan = getColSpan(cell);
      const rowSpan = Math.min(getRowSpan(cell), rows.length - rowIndex);

      cells += 1;
      merged ||= colSpan > 1 || rowSpan > 1;
      rowWidth += colSpan;
      if (rowSpan > 1) {
        carried += colSpan;
        carryEndsAt[rowIndex + rowSpan] += colSpan;
      }
    }
    width = Math.max(width, rowWidth);
  });
  if (!merged) return { kind: 'flat' };

  return rows.length * width - cells > maxEmptySlots
    ? { kind: 'too-large' }
    : { grid: buildTableGrid(table), kind: 'merged' };
};

export const readTableGridCompilerMetrics = (): TableGridCompilerMetrics =>
  Object.freeze({ cacheHitCount, compileCount });
