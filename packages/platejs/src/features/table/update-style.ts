import {
  AuthoredPolicyPort,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  type Path,
  type Transaction,
  selectionSetNodes,
  nodesSet,
} from '../../core';
import {
  directionsForBorderTarget,
  resolveBorderTargetScope,
  resolvePhysicalBorderTargets,
} from './borders';
import { computeEqualTableColumnWidths } from './measure';
import { isTableGridLocked } from './presentation.internal';
import {
  checkIndex,
  checkSize,
  findTableAndCellInEditor,
  isCellBorderEdgeVisible,
  readTableCellInfo,
  resolveTableEntryForTarget,
  resolveTableTarget,
  sortableRows,
  sortTableRows,
} from './queries-cell';
import { headerTarget, readTableSelectionInfo } from './queries-selection';
import { getColSpan, getRowSpan, TableMap } from './table-map';
import type {
  BorderDirection,
  BorderOptions,
  HeaderOptions,
  TableAxisCommandOptions,
  TableBorderStyle,
  TableBorderTarget,
  TableCellBorder,
  TableCellElement,
  TableCellVerticalAlign,
  TableDensity,
  TableElement,
  TableLayout,
  TableMoveOptions,
  TablePluginOptions,
  TableResize,
  TableSortOptions,
} from './types';
import {
  deleteColumnTx,
  deleteRowTx,
  duplicateColumnTx,
  duplicateRowTx,
  type InsertTableInput,
  type InsertTableOptions,
  insertColumnTx,
  insertRowTx,
  insertTableTx,
  moveAxis,
  removeTx,
} from './update-axis';
import { clearCellsTx, mergeTx, splitTx } from './update-cells';
import {
  getSelectionRoot,
  resolveCellStyleTargets,
  resolveTablePathForTx,
  type TableUpdateCtx,
} from './update-context';

function resizeTableTx(
  u: TableUpdateCtx,
  input: TableResize & { at?: unknown }
): boolean {
  const { tx, ed } = u;
  const resolved = resolveTablePathForTx(u, input.at);
  if (
    !resolved ||
    (isTableGridLocked(resolved.table) && !ed.getPort(AuthoredPolicyPort))
  ) {
    return false;
  }
  const { table, path, root } = resolved;
  if (input.rowIndex !== undefined) {
    checkIndex('row', input.rowIndex, table.children.length);
    checkSize('row height', input.height);
    nodesSet(
      tx,
      { height: input.height },
      { at: [...path, input.rowIndex], root }
    );
  } else {
    const count = TableMap.get(table).width;
    const widths = Array.from(
      { length: count },
      (_, i) => table.columnWidths?.[i] ?? null
    );
    for (const { colIndex, width } of input.columns) {
      checkIndex('column', colIndex, count);
      checkSize('column width', width);
      widths[colIndex] = width;
    }
    nodesSet(tx, { columnWidths: widths }, { at: path, root });
  }
  return true;
}

function writeBordersTx(
  u: TableUpdateCtx,
  options: BorderOptions,
  preserveStyle: boolean
): boolean {
  const { tx, ed } = u;
  const { width } = options.value;
  if (width !== undefined && (!Number.isFinite(width) || width < 0)) {
    throw new TypeError('Border width must be a non-negative finite number');
  }
  const scope = resolveBorderTargetScope(ed, options.at, tx.selection());
  if (!scope || scope.cells.length === 0) return false;
  const updates = new Map<
    string,
    { borders: Record<string, TableCellBorder>; path: Path }
  >();
  for (const item of scope.cells) {
    const dirs = directionsForBorderTarget(
      item.row,
      item.col,
      item.rowSpan,
      item.colSpan,
      scope.bounds,
      options.border
    );
    if (dirs.length === 0) continue;
    for (const dir of dirs) {
      const physicalTargets = resolvePhysicalBorderTargets(
        scope.table,
        scope.tablePath,
        item.row,
        item.col,
        item.rowSpan,
        item.colSpan,
        item.cell,
        item.path,
        dir
      );
      for (const physical of physicalTargets) {
        const pathKey = physical.path.join(',');
        let entry = updates.get(pathKey);
        if (!entry) {
          const liveCell = getNodeAtDoc(
            tx.getValue(),
            physical.path,
            scope.root
          );
          const existing =
            liveCell && isElementNode(liveCell)
              ? ((liveCell as TableCellElement).borders ?? {})
              : (physical.cell.borders ?? {});
          entry = {
            borders: { ...existing },
            path: physical.path,
          };
          updates.set(pathKey, entry);
        }
        entry.borders[physical.direction] = {
          ...(preserveStyle ? entry.borders[physical.direction] : {}),
          ...options.value,
        };
      }
    }
  }
  if (updates.size === 0) return false;
  for (const entry of updates.values()) {
    nodesSet(
      tx,
      { borders: entry.borders },
      { at: entry.path, root: scope.root }
    );
  }
  return true;
}

function toggleBordersTx(
  u: TableUpdateCtx,
  options: Readonly<{
    at?: unknown;
    border: BorderDirection | 'none' | 'outer';
  }>
): boolean {
  const { tx, ed } = u;
  const scope = resolveBorderTargetScope(ed, options.at, tx.selection());
  if (!scope || scope.cells.length === 0) return false;
  const target: TableBorderTarget =
    options.border === 'none' ? 'all' : options.border;
  const visible: boolean[] = [];
  for (const item of scope.cells) {
    for (const dir of directionsForBorderTarget(
      item.row,
      item.col,
      item.rowSpan,
      item.colSpan,
      scope.bounds,
      target
    )) {
      const physicalTargets = resolvePhysicalBorderTargets(
        scope.table,
        scope.tablePath,
        item.row,
        item.col,
        item.rowSpan,
        item.colSpan,
        item.cell,
        item.path,
        dir
      );
      for (const physical of physicalTargets) {
        visible.push(
          isCellBorderEdgeVisible(
            physical.cell,
            physical.direction,
            scope.table.borderStyle
          )
        );
      }
    }
  }
  if (visible.length === 0) return false;
  const width =
    options.border === 'none'
      ? visible.every((v) => !v)
        ? 1
        : 0
      : visible.every(Boolean)
        ? 0
        : 1;
  return writeBordersTx(
    u,
    {
      at: options.at,
      border: target,
      value: { width },
    },
    true
  );
}

/** Styling properties accepted when updating table visual presets. */
export type TableSetStyleOptions = Readonly<{
  at?: unknown;
  borderStyle?: TableBorderStyle;
  density?: TableDensity;
  layout?: TableLayout;
  stickyColumn?: boolean;
  stickyHeader?: boolean;
  striped?: boolean;
}>;

function setStyleTx(u: TableUpdateCtx, options: TableSetStyleOptions): boolean {
  const resolved = resolveTablePathForTx(u, options.at);
  if (!resolved || isTableGridLocked(resolved.table)) return false;
  const patch: Record<string, unknown> = {};
  const allowed = {
    borderStyle: ['grid', 'horizontal', 'none'],
    density: ['comfortable', 'compact'],
    layout: ['default', 'full', 'wide'],
    stickyColumn: [false, true],
    stickyHeader: [false, true],
    striped: [false, true],
  };
  for (const key of Object.keys(allowed) as Array<keyof typeof allowed>) {
    const value = options[key];
    if (value === undefined) continue;
    const values: readonly unknown[] = allowed[key];
    if (!values.includes(value)) {
      throw new TypeError(`Invalid table ${key}.`);
    }
    const next = value === values[0] ? undefined : value;
    if (resolved.table[key] !== next) patch[key] = next;
  }
  if (Object.keys(patch).length === 0) return false;
  nodesSet(u.tx, patch, { at: resolved.path, root: resolved.root });
  return true;
}

function distributeColumnsTx(
  u: TableUpdateCtx,
  options?: Readonly<{ at?: unknown; width?: number | null }>
): boolean {
  const { tx, config } = u;
  const resolved = resolveTablePathForTx(u, options?.at);
  if (!resolved) return false;
  const width =
    options?.width === undefined ? config.defaultTableWidth : options.width;
  const stored = resolved.table.columnWidths ?? resolved.table.colSizes;
  if (width == null) {
    if (!stored) return false;
    nodesSet(
      tx,
      { colSizes: undefined, columnWidths: undefined },
      { at: resolved.path, root: resolved.root }
    );
    return true;
  }
  checkSize('table width', width);
  const map = TableMap.get(resolved.table);
  if (map.width <= 0) return false;
  const widths = computeEqualTableColumnWidths(
    map.width,
    width,
    config.minColumnWidth ?? 48
  );
  if (
    stored?.length === widths.length &&
    widths.every((size, index) => size === stored[index])
  ) {
    return false;
  }
  nodesSet(
    tx,
    { colSizes: widths, columnWidths: widths },
    { at: resolved.path, root: resolved.root }
  );
  return true;
}

function setCellBackgroundTx(
  u: TableUpdateCtx,
  options: Readonly<{ at?: unknown; color: string | null }>
): boolean {
  const scope = resolveCellStyleTargets(u, options.at);
  if (!scope || scope.cells.length === 0) return false;
  const color = options.color ?? undefined;
  for (const item of scope.cells) {
    nodesSet(
      u.tx,
      { background: color, backgroundColor: color },
      { at: item.path, root: scope.root }
    );
  }
  return true;
}

function setCellVerticalAlignTx(
  u: TableUpdateCtx,
  options: Readonly<{
    at?: unknown;
    verticalAlign: TableCellVerticalAlign | null;
  }>
): boolean {
  const scope = resolveCellStyleTargets(u, options.at);
  if (!scope || scope.cells.length === 0) return false;
  const table = resolveTablePathForTx(u, options.at)?.table;
  if (table && isTableGridLocked(table)) return false;
  if (
    options.verticalAlign !== null &&
    !['top', 'middle', 'bottom'].includes(options.verticalAlign)
  ) {
    throw new TypeError('Invalid cell vertical alignment.');
  }
  const verticalAlign =
    options.verticalAlign === 'top'
      ? undefined
      : (options.verticalAlign ?? undefined);
  let changed = false;
  for (const item of scope.cells) {
    if (item.cell.verticalAlign === verticalAlign) continue;
    nodesSet(u.tx, { verticalAlign }, { at: item.path, root: scope.root });
    changed = true;
  }
  return changed;
}

/** Target descriptor for programmatic table cell/row/column/table selection. */
export type TableSelectOptions = Readonly<
  | { anchor: unknown; focus: unknown }
  | { at?: unknown; colIndex: number }
  | { at?: unknown; rowIndex: number }
  | { at?: unknown; scope: 'cell' | 'column' | 'row' | 'table' }
>;

function selectTx(u: TableUpdateCtx, options: TableSelectOptions): boolean {
  const { tx, ed } = u;
  if (
    'scope' in options &&
    !['table', 'row', 'column', 'cell'].includes(options.scope)
  ) {
    throw new TypeError('Invalid table selection scope.');
  }
  let root = ed.state.root ?? getSelectionRoot(u);
  if ('at' in options && options.at !== undefined) {
    const target = resolveTableTarget(ed, options.at, root);
    if (!target) return false;
    ({ root } = target);
  }
  const selectRect = (
    table: TableElement,
    tablePath: Path,
    minRow: number,
    maxRow: number,
    minCol: number,
    maxCol: number
  ): boolean => {
    const map = TableMap.get(table);
    if (map.height === 0 || map.width === 0) return false;
    let r0 = Math.max(0, Math.min(minRow, map.height - 1));
    let r1 = Math.max(0, Math.min(maxRow, map.height - 1));
    let c0 = Math.max(0, Math.min(minCol, map.width - 1));
    let c1 = Math.max(0, Math.min(maxCol, map.width - 1));
    let changed = true;
    while (changed) {
      changed = false;
      for (let ord = 0; ord < map.cellCount; ord += 1) {
        const cr0 = map.cellRows[ord];
        const cr1 = cr0 + map.cellRowSpans[ord] - 1;
        const cc0 = map.cellCols[ord];
        const cc1 = cc0 + map.cellColSpans[ord] - 1;
        if (cr0 <= r1 && cr1 >= r0 && cc0 <= c1 && cc1 >= c0) {
          if (cr0 < r0) {
            r0 = cr0;
            changed = true;
          }
          if (cr1 > r1) {
            r1 = cr1;
            changed = true;
          }
          if (cc0 < c0) {
            c0 = cc0;
            changed = true;
          }
          if (cc1 > c1) {
            c1 = cc1;
            changed = true;
          }
        }
      }
    }
    const cellPaths: Path[] = [];
    const rowCounts = new Map<number, number>();
    for (let ord = 0; ord < map.cellCount; ord += 1) {
      const r = map.cellRows[ord];
      const physCol = rowCounts.get(r) ?? 0;
      rowCounts.set(r, physCol + 1);
      const c = map.cellCols[ord];
      if (r >= r0 && r <= r1 && c >= c0 && c <= c1) {
        cellPaths.push([...tablePath, r, physCol]);
      }
    }
    if (cellPaths.length === 0) return false;
    const first = cellPaths[0];
    const last = cellPaths.at(-1) ?? first;
    selectionSetNodes(tx, cellPaths, {
      anchor: first,
      focus: last,
      root: root ?? 'main',
    });
    return true;
  };

  const resolveTableFromOption = (
    at?: unknown
  ): readonly [TableElement, Path] | null => {
    if (at !== undefined) {
      const resolved = resolveTableEntryForTarget(ed, at, root);
      return resolved ? [resolved[0], resolved[1]] : null;
    }
    const current = tx.selection();
    if (current?.kind === 'node' && current.paths.length === 1) {
      const attached = resolveTableEntryForTarget(ed, current.paths[0], root);
      if (attached) return [attached[0], attached[1]];
    }
    const tableSel = readTableSelectionInfo(ed);
    if (tableSel) return tableSel.table;
    const cellInfo = readTableCellInfo(ed);
    if (cellInfo) {
      const resolved = resolveTableEntryForTarget(
        ed,
        cellInfo.entry[1],
        cellInfo.root
      );
      return resolved ? [resolved[0], resolved[1]] : null;
    }
    return null;
  };

  if ('anchor' in options && 'focus' in options) {
    const anchor = resolveTableTarget(ed, options.anchor, root);
    const focus = resolveTableTarget(ed, options.focus, root);
    if (!anchor || !focus || anchor.root !== focus.root) return false;
    ({ root } = anchor);
    const anchorPath = anchor.path;
    const focusPath = focus.path;
    const anchorInfo = findTableAndCellInEditor(ed, anchorPath, root);
    const focusInfo = findTableAndCellInEditor(ed, focusPath, root);
    if (!anchorInfo || !focusInfo) return false;
    if (
      anchorInfo.tablePath.length !== focusInfo.tablePath.length ||
      anchorInfo.tablePath.some((s, i) => s !== focusInfo.tablePath[i])
    ) {
      return false;
    }
    return selectRect(
      anchorInfo.table,
      anchorInfo.tablePath,
      Math.min(anchorInfo.rowIdx, focusInfo.rowIdx),
      Math.max(
        anchorInfo.rowIdx + getRowSpan(anchorInfo.cell) - 1,
        focusInfo.rowIdx + getRowSpan(focusInfo.cell) - 1
      ),
      Math.min(anchorInfo.colIdx, focusInfo.colIdx),
      Math.max(
        anchorInfo.colIdx + getColSpan(anchorInfo.cell) - 1,
        focusInfo.colIdx + getColSpan(focusInfo.cell) - 1
      )
    );
  }

  if ('colIndex' in options && options.colIndex !== undefined) {
    if (!Number.isSafeInteger(options.colIndex) || options.colIndex < 0) {
      throw new TypeError(
        'Table column index must be a non-negative safe integer.'
      );
    }
    const found = resolveTableFromOption(options.at);
    if (!found) return false;
    const [table, tablePath] = found;
    const map = TableMap.get(table);
    if (options.colIndex >= map.width) return false;
    return selectRect(
      table,
      tablePath,
      0,
      map.height - 1,
      options.colIndex,
      options.colIndex
    );
  }

  if ('rowIndex' in options && options.rowIndex !== undefined) {
    if (!Number.isSafeInteger(options.rowIndex) || options.rowIndex < 0) {
      throw new TypeError(
        'Table row index must be a non-negative safe integer.'
      );
    }
    const found = resolveTableFromOption(options.at);
    if (!found) return false;
    const [table, tablePath] = found;
    const map = TableMap.get(table);
    if (options.rowIndex >= map.height) return false;
    return selectRect(
      table,
      tablePath,
      options.rowIndex,
      options.rowIndex,
      0,
      map.width - 1
    );
  }

  if ('scope' in options) {
    const found = resolveTableFromOption(options.at);
    if (!found) return false;
    const [table, tablePath] = found;
    const map = TableMap.get(table);
    if (options.scope === 'table') {
      return selectRect(table, tablePath, 0, map.height - 1, 0, map.width - 1);
    }
    const cellInfo = readTableCellInfo(ed, options.at);
    if (!cellInfo) return false;
    if (options.scope === 'cell') {
      return selectRect(
        table,
        tablePath,
        cellInfo.row,
        cellInfo.row + cellInfo.rowSpan - 1,
        cellInfo.col,
        cellInfo.col + cellInfo.colSpan - 1
      );
    }
    if (options.scope === 'row') {
      return selectRect(
        table,
        tablePath,
        cellInfo.row,
        cellInfo.row + cellInfo.rowSpan - 1,
        0,
        map.width - 1
      );
    }
    return selectRect(
      table,
      tablePath,
      0,
      map.height - 1,
      cellInfo.col,
      cellInfo.col + cellInfo.colSpan - 1
    );
  }

  return false;
}

function toggleHeaderTx(
  u: TableUpdateCtx,
  options: HeaderOptions & { header?: boolean } = {}
): boolean {
  const { tx, ed } = u;
  if (ed.state.readOnly) return false;
  const target = headerTarget(ed, options);
  if (!target || isTableGridLocked(target.table)) return false;
  const { cells, root } = target;
  const next = options.header ?? !cells.every(([cell]) => cell.header === true);
  let changed = false;
  for (const [cell, path] of cells) {
    if ((cell.header === true) === next) continue;
    nodesSet(tx, { header: next ? true : undefined }, { at: path, root });
    changed = true;
  }
  return changed;
}

export function createTableUpdate(ctx: {
  readonly editor: Editor;
  readonly options: TablePluginOptions;
  readonly tx: Transaction;
}) {
  const { editor: ed, options: pluginOptions, tx } = ctx;
  const config =
    (pluginOptions.initialState as TablePluginOptions | undefined) ??
    pluginOptions;
  const u: TableUpdateCtx = { config, ed, tx };
  const deleteColumn = (
    tablePathOrOptions?: Path | TableAxisCommandOptions,
    index?: number
  ) => deleteColumnTx(u, tablePathOrOptions, index);
  const deleteRow = (
    tablePathOrOptions?: Path | TableAxisCommandOptions,
    index?: number
  ) => deleteRowTx(u, tablePathOrOptions, index);
  const insert = (input?: InsertTableInput, opts?: InsertTableOptions) =>
    insertTableTx(u, input, opts);

  return {
    clearCells: (options?: Readonly<{ at?: unknown }>) =>
      clearCellsTx(u, options),
    deleteColumn,
    deleteRow,
    distributeColumns: (
      options?: Readonly<{ at?: unknown; width?: number | null }>
    ) => distributeColumnsTx(u, options),
    duplicateColumn: (tablePathOrOptions?: Path | TableAxisCommandOptions) =>
      duplicateColumnTx(u, tablePathOrOptions),
    duplicateRow: (tablePathOrOptions?: Path | TableAxisCommandOptions) =>
      duplicateRowTx(u, tablePathOrOptions),
    insert,
    insertColumn: (
      tablePathOrOptions?: Path | TableAxisCommandOptions,
      index?: number
    ) => insertColumnTx(u, tablePathOrOptions, index),
    insertRow: (
      tablePathOrOptions?: Path | TableAxisCommandOptions,
      index?: number
    ) => insertRowTx(u, tablePathOrOptions, index),
    merge: (
      tablePathOrOptions?: Path | Readonly<Record<string, unknown>>,
      startRow?: number,
      startCol?: number,
      endRow?: number,
      endCol?: number
    ) => mergeTx(u, tablePathOrOptions, startRow, startCol, endRow, endCol),
    moveColumn: (options: TableMoveOptions) => moveAxis(u, 'column', options),
    moveRow: (options: TableMoveOptions) => moveAxis(u, 'row', options),
    remove: (options?: Path | Readonly<{ at?: ElementNode | Path }>) =>
      removeTx(u, options),
    removeColumn: deleteColumn,
    removeRow: deleteRow,
    resize: (input: TableResize & { at?: unknown }) => resizeTableTx(u, input),
    select: (options: TableSelectOptions) => selectTx(u, options),
    setBorders: (options: BorderOptions) => writeBordersTx(u, options, false),
    setCellBackground: (
      options: Readonly<{ at?: unknown; color: string | null }>
    ) => setCellBackgroundTx(u, options),
    setCellVerticalAlign: (
      options: Readonly<{
        at?: unknown;
        verticalAlign: TableCellVerticalAlign | null;
      }>
    ) => setCellVerticalAlignTx(u, options),
    setStyle: (options: TableSetStyleOptions) => setStyleTx(u, options),
    sortColumn: ({
      at,
      colIndex,
      direction = 'asc',
    }: TableSortOptions): boolean => {
      if (direction !== 'asc' && direction !== 'desc') {
        throw new TypeError('Invalid table sort direction.');
      }
      const resolved = resolveTablePathForTx(u, at);
      if (!resolved) return false;
      const { table, path, root } = resolved;
      const rows = sortableRows(ed, table, path, root, colIndex);
      return !!rows && sortTableRows(tx, rows, path, root, direction);
    },
    split: (
      tablePathOrOptions?: Path | Readonly<Record<string, unknown>>,
      explicitRowIndex?: number,
      explicitCellIndex?: number
    ) => splitTx(u, tablePathOrOptions, explicitRowIndex, explicitCellIndex),
    toggleBorders: (
      options: Readonly<{
        at?: unknown;
        border: BorderDirection | 'none' | 'outer';
      }>
    ) => toggleBordersTx(u, options),
    toggleHeader: (options?: HeaderOptions & { header?: boolean }) =>
      toggleHeaderTx(u, options),
    upsert: insert,
  };
}
