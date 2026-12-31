import {
  type Editor,
  elementOf,
  isElementNode,
  type NodeKey,
  rangeOf,
  type Reader,
  type Selection,
  span,
  type Span,
  stateOf,
  textOf,
} from '../../core';
import { resolveCellBorders } from './borders';
import {
  collectGridCellsInRect,
  findCellSlotInGrid,
  openTableCells,
  resolveCellBlock,
  resolveTableBlock,
  tableAndCellAtPoint,
  uncrossedGridRect,
} from './grid';
import {
  countTableLeadingHeaderRows,
  getColSpan,
  getRowSpan,
  getTableRows,
  isCellElement,
  isTableRowNode,
  readPositiveTableWidths,
  TableMap,
} from './table-map';
import {
  type HeaderOptions,
  type TableCellElement,
  type TableCellInfo,
  type TableElement,
  type TableLockState,
  type TableSelection,
  UNLOCKED_TABLE_LOCK_STATE,
} from './types';

export function checkIndex(label: string, index: number, length: number): void {
  if (!Number.isSafeInteger(index) || index < 0 || index >= length) {
    throw new RangeError(
      `Table ${label} index ${index} out of bounds (0..${length - 1})`
    );
  }
}

export function checkSize(label: string, size: number): void {
  if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) {
    throw new RangeError(`Invalid table ${label}: ${String(size)}`);
  }
}

export function tableWidths(
  table: TableElement,
  minColumnWidth = 48,
  defaultTableWidth?: number
): number[] {
  const map = TableMap.get(table);
  const cols = map.width;
  if (cols <= 0) return [];
  const stored = readPositiveTableWidths(table, cols);
  if (stored) {
    return stored.map((w) => Math.max(minColumnWidth, w));
  }
  const each = defaultTableWidth
    ? Math.max(minColumnWidth, Math.floor(defaultTableWidth / cols))
    : Math.max(minColumnWidth, 120);
  return Array.from({ length: cols }, () => each);
}

/** Resolves the active multi-cell or single-cell table selection from `reader`. */
export function readTableSelectionInfo(reader: Reader): TableSelection | null {
  const state = stateOf(reader);
  const sel = state.selection;
  if (!sel) return null;

  if (sel.kind === 'grid') {
    const tableBlock = elementOf(state, sel.table);
    if (!tableBlock || tableBlock.node.type !== 'table') return null;
    const grid = openTableCells(state, sel.table);
    if (!grid) return null;
    const a = findCellSlotInGrid(grid, sel.anchor);
    const b = findCellSlotInGrid(grid, sel.focus);
    if (!a || !b) return null;
    const { maxCol, maxRow, minCol, minRow } = uncrossedGridRect(
      grid,
      Math.min(a.row, b.row),
      Math.max(a.row + a.rowSpan - 1, b.row + b.rowSpan - 1),
      Math.min(a.col, b.col),
      Math.max(a.col + a.colSpan - 1, b.col + b.colSpan - 1)
    );
    const slots = collectGridCellsInRect(grid, minRow, maxRow, minCol, maxCol);
    const cells: Array<readonly [TableCellElement, NodeKey]> = [];
    let rectangular = true;
    for (const slot of slots) {
      if (
        slot.row < minRow ||
        slot.row + slot.rowSpan - 1 > maxRow ||
        slot.col < minCol ||
        slot.col + slot.colSpan - 1 > maxCol
      ) {
        rectangular = false;
      }
      const cellBlock = elementOf(state, slot.key);
      if (cellBlock && isCellElement(cellBlock.node)) {
        cells.push([cellBlock.node, cellBlock.key]);
      }
    }
    return {
      anchor: sel.anchor,
      bounds: { maxCol, maxRow, minCol, minRow },
      cells,
      focus: sel.focus,
      rectangular,
      ...(tableBlock.root ? { root: tableBlock.root } : {}),
      table: [tableBlock.node as TableElement, tableBlock.key],
      tableKey: tableBlock.key,
    };
  }

  const range = rangeOf(sel);
  if (range) {
    const startHit = tableAndCellAtPoint(state, range.anchor);
    const endHit = tableAndCellAtPoint(state, range.focus);
    if (!startHit || !endHit || startHit.table.key !== endHit.table.key) {
      return null;
    }
    const grid = openTableCells(state, startHit.table.key);
    if (!grid) return null;
    const a = findCellSlotInGrid(grid, startHit.cell.key);
    const b = findCellSlotInGrid(grid, endHit.cell.key);
    if (!a || !b) return null;
    const { maxCol, maxRow, minCol, minRow } = uncrossedGridRect(
      grid,
      Math.min(a.row, b.row),
      Math.max(a.row + a.rowSpan - 1, b.row + b.rowSpan - 1),
      Math.min(a.col, b.col),
      Math.max(a.col + a.colSpan - 1, b.col + b.colSpan - 1)
    );
    const slots = collectGridCellsInRect(grid, minRow, maxRow, minCol, maxCol);
    const cells: Array<readonly [TableCellElement, NodeKey]> = [];
    for (const slot of slots) {
      const cb = elementOf(state, slot.key);
      if (cb && isCellElement(cb.node)) cells.push([cb.node, cb.key]);
    }
    return {
      anchor: startHit.cell.key,
      bounds: { maxCol, maxRow, minCol, minRow },
      cells,
      focus: endHit.cell.key,
      rectangular: true,
      ...(startHit.table.root ? { root: startHit.table.root } : {}),
      table: [startHit.table.node, startHit.table.key],
      tableKey: startHit.table.key,
    };
  }

  if (sel.kind === 'node' && sel.keys.length > 0) {
    const first = sel.keys[0];
    if (!first) return null;
    if (
      sel.keys.length === 1 &&
      elementOf(state, first)?.node.type === 'table'
    ) {
      return tableSelectionAt(state, first);
    }
    const tableBlock = resolveTableBlock(state, first);
    if (!tableBlock) return null;
    const grid = openTableCells(state, tableBlock.key);
    if (!grid) return null;
    const pickedSlots = sel.keys
      .map((key) => findCellSlotInGrid(grid, key))
      .filter((slot): slot is NonNullable<typeof slot> => slot !== null);
    if (pickedSlots.length === 0) return tableSelectionAt(state, first);
    let minRow = Infinity;
    let maxRow = -1;
    let minCol = Infinity;
    let maxCol = -1;
    const pickedSet = new Set<NodeKey>();
    for (const slot of pickedSlots) {
      minRow = Math.min(minRow, slot.row);
      maxRow = Math.max(maxRow, slot.row + slot.rowSpan - 1);
      minCol = Math.min(minCol, slot.col);
      maxCol = Math.max(maxCol, slot.col + slot.colSpan - 1);
      pickedSet.add(slot.key);
    }
    const rectSlots = collectGridCellsInRect(
      grid,
      minRow,
      maxRow,
      minCol,
      maxCol
    );
    const rectangular =
      rectSlots.length === pickedSet.size &&
      rectSlots.every(
        (slot) =>
          pickedSet.has(slot.key) &&
          slot.row >= minRow &&
          slot.row + slot.rowSpan - 1 <= maxRow &&
          slot.col >= minCol &&
          slot.col + slot.colSpan - 1 <= maxCol
      );
    const orderedSlots = rectangular ? rectSlots : pickedSlots;
    const cells: Array<readonly [TableCellElement, NodeKey]> = [];
    for (const slot of orderedSlots) {
      const cb = elementOf(state, slot.key);
      if (cb && isCellElement(cb.node)) cells.push([cb.node, cb.key]);
    }
    return {
      anchor: sel.keys[0],
      bounds: { maxCol, maxRow, minCol, minRow },
      cells,
      focus: sel.keys.at(-1) ?? sel.keys[0],
      rectangular,
      ...(tableBlock.root ? { root: tableBlock.root } : {}),
      table: [tableBlock.node, tableBlock.key],
      tableKey: tableBlock.key,
    };
  }
  return null;
}

/** Resolves a `TableSelection` at an explicit `NodeKey`, `Span`, `Selection`, or active selection. */
export function tableSelectionAt(
  reader: Reader,
  at?: Selection | NodeKey | Span | null
): TableSelection | null {
  if (at === undefined || at === null) return readTableSelectionInfo(reader);
  const state = stateOf(reader);
  if (typeof at === 'object' && 'kind' in at) {
    return readTableSelectionInfo({ ...state, selection: at });
  }
  const tableBlock = resolveTableBlock(state, at);
  if (!tableBlock) return null;
  const grid = openTableCells(state, tableBlock.key);
  if (!grid || grid.rows === 0 || grid.columns === 0) return null;

  const cellBlock = resolveCellBlock(state, at);
  if (cellBlock) {
    const slot = findCellSlotInGrid(grid, cellBlock.key);
    if (!slot) return null;
    return {
      anchor: cellBlock.key,
      bounds: {
        maxCol: slot.col + slot.colSpan - 1,
        maxRow: slot.row + slot.rowSpan - 1,
        minCol: slot.col,
        minRow: slot.row,
      },
      cells: [[cellBlock.node, cellBlock.key]],
      focus: cellBlock.key,
      rectangular: true,
      ...(tableBlock.root ? { root: tableBlock.root } : {}),
      table: [tableBlock.node, tableBlock.key],
      tableKey: tableBlock.key,
    };
  }

  const slots = collectGridCellsInRect(
    grid,
    0,
    grid.rows - 1,
    0,
    grid.columns - 1
  );
  const cells: Array<readonly [TableCellElement, NodeKey]> = [];
  for (const slot of slots) {
    const cb = elementOf(state, slot.key);
    if (cb && isCellElement(cb.node)) cells.push([cb.node, cb.key]);
  }
  const first = slots[0];
  const last = slots.at(-1);
  if (!first || !last) return null;
  return {
    anchor: first.key,
    bounds: {
      maxCol: grid.columns - 1,
      maxRow: grid.rows - 1,
      minCol: 0,
      minRow: 0,
    },
    cells,
    focus: last.key,
    rectangular: true,
    ...(tableBlock.root ? { root: tableBlock.root } : {}),
    table: [tableBlock.node, tableBlock.key],
    tableKey: tableBlock.key,
  };
}

/** Reads grid coordinates, spans, borders, and size info for a table cell. */
export function readTableCellInfo(
  editor: Editor,
  target?: NodeKey | Span
): TableCellInfo | null {
  const cellBlock = resolveCellBlock(editor, target);
  if (!cellBlock) return null;
  const tableBlock = resolveTableBlock(editor, cellBlock.key);
  if (!tableBlock) return null;
  const grid = openTableCells(editor, tableBlock.key);
  if (!grid) return null;
  const slot = findCellSlotInGrid(grid, cellBlock.key);
  if (!slot) return null;
  const widths = tableWidths(tableBlock.node);
  let width = 0;
  for (let c = slot.col; c < slot.col + slot.colSpan; c += 1) {
    width += widths[c] ?? 120;
  }
  const candidateRow = tableBlock.node.children[slot.row];
  const rowNode = isTableRowNode(candidateRow)
    ? candidateRow
    : getTableRows(tableBlock.node)[slot.row];
  const minHeight =
    typeof rowNode?.height === 'number'
      ? rowNode.height
      : typeof rowNode?.size === 'number'
        ? rowNode.size
        : undefined;
  return {
    borders: resolveCellBorders(cellBlock.node, slot.row, slot.col),
    col: slot.col,
    colSpan: slot.colSpan,
    entry: [cellBlock.node, cellBlock.key],
    ...(cellBlock.root ? { root: cellBlock.root } : {}),
    row: slot.row,
    rowSpan: slot.rowSpan,
    size: {
      ...(minHeight !== undefined ? { minHeight } : {}),
      width,
    },
  };
}

export function headerTarget(
  reader: Reader,
  options: HeaderOptions = {}
): {
  readonly cells: ReadonlyArray<readonly [TableCellElement, NodeKey]>;
  readonly tableKey: NodeKey;
} | null {
  const sel = tableSelectionAt(reader, options.at);
  if (!sel) return null;
  const state = stateOf(reader);
  const grid = openTableCells(state, sel.tableKey);
  if (!grid) return null;
  const scope = options.scope ?? 'row';
  if (scope === 'cell') {
    return { cells: sel.cells, tableKey: sel.tableKey };
  }
  const slots =
    scope === 'column'
      ? collectGridCellsInRect(
          grid,
          0,
          grid.rows - 1,
          options.colIndex ?? sel.bounds.minCol,
          options.colIndex ?? sel.bounds.maxCol
        )
      : collectGridCellsInRect(
          grid,
          options.rowIndex ?? sel.bounds.minRow,
          options.rowIndex ?? sel.bounds.maxRow,
          0,
          grid.columns - 1
        );
  const cells: Array<readonly [TableCellElement, NodeKey]> = [];
  for (const slot of slots) {
    const cb = elementOf(state, slot.key);
    if (cb && isCellElement(cb.node)) cells.push([cb.node, cb.key]);
  }
  return cells.length > 0 ? { cells, tableKey: sel.tableKey } : null;
}

export function sortableRows(
  reader: Reader,
  tableKey: NodeKey,
  colIndex?: number
): {
  readonly col: number;
  readonly headerCount: number;
  readonly rowValues: ReadonlyArray<readonly [number, string]>;
} | null {
  const state = stateOf(reader);
  const tableBlock = elementOf(state, tableKey);
  if (!tableBlock || tableBlock.node.type !== 'table') return null;
  const grid = openTableCells(state, tableKey);
  if (!grid || grid.rows <= 1) return null;
  const col = colIndex ?? 0;
  if (col < 0 || col >= grid.columns) return null;
  const headerCount = countTableLeadingHeaderRows(tableBlock.node);
  if (grid.rows - headerCount <= 1) return null;
  const rowValues: Array<readonly [number, string]> = [];
  for (let r = headerCount; r < grid.rows; r += 1) {
    for (let c = 0; c < grid.columns; c += 1) {
      const slot = grid.cell(r, c);
      if (slot && slot.rowSpan > 1) return null;
    }
    const cell = grid.cell(r, col);
    rowValues.push([r, cell ? textOf(state, cell.key).trim() : '']);
  }
  return { col, headerCount, rowValues };
}

export function canSplitTableCells(
  editor: Editor,
  options?: Readonly<{ at?: NodeKey | Span; columns?: number; rows?: number }>
): boolean {
  const sel = tableSelectionAt(editor, options?.at);
  if (!sel || sel.cells.length === 0) return false;
  if (options?.columns !== undefined || options?.rows !== undefined) {
    if (sel.cells.length !== 1) return false;
    const cols = options?.columns ?? 1;
    const rows = options?.rows ?? 1;
    return cols > 1 || rows > 1;
  }
  return sel.cells.some(
    ([cell]) => getColSpan(cell) > 1 || getRowSpan(cell) > 1
  );
}

const hasLockedDescendant = (node: unknown): boolean =>
  isElementNode(node) &&
  (Boolean(node.locked) || node.children.some(hasLockedDescendant));

export function computeTableLockState(
  editor: Editor,
  options?: Readonly<{ at?: NodeKey | Span }>
): TableLockState {
  const sel = tableSelectionAt(editor, options?.at);
  if (!sel) return UNLOCKED_TABLE_LOCK_STATE;
  const tableEl = sel.table[0];
  const rows = getTableRows(tableEl);
  const tableLocked = Boolean(tableEl.locked);
  const tableContainsLocked = hasLockedDescendant(tableEl);
  if (!tableLocked && !tableContainsLocked) {
    return UNLOCKED_TABLE_LOCK_STATE;
  }

  const rowIsLocked = (r: number): boolean => Boolean(rows[r]?.locked);
  const anyRowLocked = rows.some((r) => Boolean(r.locked));
  const grid = openTableCells(editor, sel.tableKey);

  const cellRowOf = (cellKey: NodeKey): number | null => {
    if (!grid) return null;
    for (let r = 0; r < grid.rows; r += 1) {
      for (let c = 0; c < grid.columns; c += 1) {
        const slot = grid.cell(r, c);
        if (slot?.key === cellKey) return slot.row;
      }
    }
    return null;
  };

  const slotSelfLocked = (slot: {
    readonly key: NodeKey;
    readonly row: number;
    readonly rowSpan: number;
  }): boolean => {
    if (tableLocked) return true;
    const node = elementOf(editor, slot.key)?.node;
    if (node?.locked) return true;
    for (let r = slot.row; r < slot.row + slot.rowSpan; r += 1) {
      if (rowIsLocked(r)) return true;
    }
    return false;
  };

  const slotContainsLocked = (slot: {
    readonly key: NodeKey;
    readonly row: number;
    readonly rowSpan: number;
  }): boolean => {
    if (slotSelfLocked(slot)) return true;
    const node = elementOf(editor, slot.key)?.node;
    return node ? hasLockedDescendant(node) : false;
  };

  const cellFormatLocked =
    tableLocked ||
    sel.cells.some(([c, key]) => {
      if (c.locked) return true;
      const r = cellRowOf(key);
      return r !== null && rowIsLocked(r);
    });
  const selectionContentLocked =
    cellFormatLocked || sel.cells.some(([c]) => hasLockedDescendant(c));

  const { minRow, maxRow, minCol, maxCol } = sel.bounds;

  const selectedRowsLocked = (() => {
    for (let r = minRow; r <= maxRow; r += 1) {
      if (rowIsLocked(r)) return true;
    }
    return false;
  })();

  const rowHasLockedCell = grid
    ? collectGridCellsInRect(grid, minRow, maxRow, 0, grid.columns - 1).some(
        slotSelfLocked
      )
    : false;
  const rowHasLockedDescendant = grid
    ? collectGridCellsInRect(grid, minRow, maxRow, 0, grid.columns - 1).some(
        slotContainsLocked
      )
    : false;

  const colHasLockedCell = grid
    ? collectGridCellsInRect(grid, 0, grid.rows - 1, minCol, maxCol).some(
        slotSelfLocked
      )
    : false;
  const colHasLockedDescendant = grid
    ? collectGridCellsInRect(grid, 0, grid.rows - 1, minCol, maxCol).some(
        slotContainsLocked
      )
    : false;

  const crossesLockedRowBoundary = (boundaryRow: number): boolean => {
    if (!grid || boundaryRow <= 0 || boundaryRow >= grid.rows) return false;
    for (let c = 0; c < grid.columns; c += 1) {
      const slot = grid.cell(boundaryRow, c);
      if (slot && slot.row < boundaryRow && slotSelfLocked(slot)) return true;
    }
    return false;
  };

  const crossesLockedColBoundary = (boundaryCol: number): boolean => {
    if (!grid || boundaryCol <= 0 || boundaryCol >= grid.columns) return false;
    for (let r = 0; r < grid.rows; r += 1) {
      const slot = grid.cell(r, boundaryCol);
      if (slot && slot.column < boundaryCol && slotSelfLocked(slot)) {
        return true;
      }
    }
    return false;
  };

  const adjacentRowLocked = (adjRow: number): boolean => {
    if (!grid || adjRow < 0 || adjRow >= grid.rows) return false;
    for (let c = minCol; c <= maxCol; c += 1) {
      const slot = grid.cell(adjRow, c);
      if (slot && slotSelfLocked(slot)) return true;
    }
    return false;
  };

  const adjacentColLocked = (adjCol: number): boolean => {
    if (!grid || adjCol < 0 || adjCol >= grid.columns) return false;
    for (let r = minRow; r <= maxRow; r += 1) {
      const slot = grid.cell(r, adjCol);
      if (slot && slotSelfLocked(slot)) return true;
    }
    return false;
  };

  const columnInsertBeforeLocked =
    tableLocked || anyRowLocked || crossesLockedColBoundary(minCol);
  const columnInsertAfterLocked =
    tableLocked || anyRowLocked || crossesLockedColBoundary(maxCol + 1);
  const columnInsertLocked =
    columnInsertBeforeLocked || columnInsertAfterLocked;
  const columnDeleteLocked =
    tableLocked || anyRowLocked || colHasLockedDescendant;

  const rowInsertBeforeLocked = tableLocked || crossesLockedRowBoundary(minRow);
  const rowInsertAfterLocked =
    tableLocked || crossesLockedRowBoundary(maxRow + 1);
  const rowDeleteLocked =
    tableLocked || selectedRowsLocked || rowHasLockedDescendant;

  const borderTopLocked = cellFormatLocked || adjacentRowLocked(minRow - 1);
  const borderBottomLocked = cellFormatLocked || adjacentRowLocked(maxRow + 1);
  const borderLeftLocked = cellFormatLocked || adjacentColLocked(minCol - 1);
  const borderRightLocked = cellFormatLocked || adjacentColLocked(maxCol + 1);
  const borderOuterLocked =
    borderTopLocked ||
    borderBottomLocked ||
    borderLeftLocked ||
    borderRightLocked;
  const borderNoneLocked = borderOuterLocked;

  const unmergeLocked =
    cellFormatLocked ||
    (grid
      ? sel.cells.some(([, key]) => {
          for (let r = 0; r < grid.rows; r += 1) {
            for (let c = 0; c < grid.columns; c += 1) {
              const slot = grid.cell(r, c);
              if (slot?.key !== key) continue;
              if (slot.rowSpan > 1 || slot.colSpan > 1) {
                for (let rr = slot.row; rr < slot.row + slot.rowSpan; rr += 1) {
                  if (rowIsLocked(rr)) return true;
                }
              }
              return false;
            }
          }
          return false;
        })
      : false);

  return Object.freeze({
    borderBottomLocked,
    borderLeftLocked,
    borderNoneLocked,
    borderOuterLocked,
    borderRightLocked,
    borderTopLocked,
    cellFormatLocked,
    columnDeleteLocked,
    columnInsertAfterLocked,
    columnInsertBeforeLocked,
    columnInsertLocked,
    rowDeleteLocked,
    rowInsertAfterLocked,
    rowInsertBeforeLocked,
    selectionContentLocked,
    sortLocked: tableLocked || tableContainsLocked,
    splitCellColumnsLocked:
      cellFormatLocked || anyRowLocked || colHasLockedCell,
    splitCellRowsLocked:
      cellFormatLocked || selectedRowsLocked || rowHasLockedCell,
    tableContainsLocked,
    tableLocked,
    unmergeLocked,
  });
}

/** Returns content `Span`s of every selected cell in document order for `gridFacet.cells`. */
export function gridSelectionCellSpans(
  state: Editor['state']
): readonly Span[] | null {
  if (state.selection?.kind !== 'grid') return null;
  const sel = readTableSelectionInfo(state);
  if (!sel) return null;
  const grid = openTableCells(state, sel.tableKey);
  if (!grid) return null;
  const slots = collectGridCellsInRect(
    grid,
    sel.bounds.minRow,
    sel.bounds.maxRow,
    sel.bounds.minCol,
    sel.bounds.maxCol
  );
  const spans: Span[] = [];
  for (const slot of slots) {
    const cb = elementOf(state, slot.key);
    if (cb) spans.push(span(cb.start, cb.end, cb.root));
  }
  return spans.length > 0 ? spans : null;
}
