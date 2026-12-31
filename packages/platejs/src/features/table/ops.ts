import {
  blockOf,
  blocksIn,
  caretInto,
  type Editor,
  elementOf,
  type ElementNode,
  findAbove,
  insertBlocks,
  isElementNode,
  type Json,
  type NodeJSON,
  type NodeKey,
  point,
  type Props,
  rangeOf,
  removeNode,
  replace,
  select,
  setProps,
  type Slice,
  type Span,
  span,
  type Transaction,
} from '../../core';
import {
  findCellSlotInGrid,
  openTableGrid,
  replaceRows,
  resolveTableBlock,
  tableTypesAt,
  uncrossedGridRect,
} from './grid';
import {
  computeEqualTableColumnWidths,
  measureDomTableWidthsFromEditor,
} from './measure';
import {
  headerTarget,
  readTableSelectionInfo,
  sortableRows,
  tableSelectionAt,
  tableWidths,
} from './queries';
import {
  buildTableWidthPatch,
  createEmptyCell,
  createTableNode,
  getColSpan,
  getRowSpan,
  getTableRows,
  inferTableRowAndCellTypes,
  isCellElement,
  readStoredTableWidths,
  resolveSchemaTableTypes,
} from './table-map';
import type {
  HeaderOptions,
  TableAxisCommandOptions,
  TableBorderStyle,
  TableCellVerticalAlign,
  TableDensity,
  TableElement,
  TableLayout,
  TableMoveOptions,
  TablePluginOptions,
  TableResize,
  TableSortOptions,
} from './types';

/** Grid dimensions and header option for `tableInsert`. */
export interface InsertTableInput {
  readonly colCount?: number;
  readonly cols?: number;
  readonly header?: boolean;
  readonly rowCount?: number;
  readonly rows?: number;
}

/** Placement and selection options for `tableInsert`. */
export interface InsertTableOptions {
  readonly at?: NodeKey | Span;
  readonly nextBlock?: boolean;
  readonly select?: boolean;
}

/** Target coordinates and scope for `tableSelect`. */
export type TableSelectOptions = Readonly<{
  at?: NodeKey | Span;
  colIndex?: number;
  endCol?: number;
  endRow?: number;
  rowIndex?: number;
  scope?: 'cell' | 'column' | 'range' | 'row' | 'table';
  startCol?: number;
  startRow?: number;
}>;

/** Visual style properties updated by `tableSetStyle`. */
export type TableSetStyleOptions = Readonly<{
  at?: NodeKey | Span;
  borderStyle?: TableBorderStyle | null;
  density?: TableDensity | null;
  layout?: TableLayout | null;
  stickyColumn?: boolean | null;
  stickyHeader?: boolean | null;
  striped?: boolean | null;
}>;

export interface TableUpdateCtx {
  readonly config: TablePluginOptions;
  readonly ed: Editor;
  readonly tx: Transaction;
}

function resolveAxisIndex(
  axis: 'column' | 'row',
  opts: TableAxisCommandOptions | undefined,
  explicitIndex: number | undefined,
  bounds: {
    readonly maxCol: number;
    readonly maxRow: number;
    readonly minCol: number;
    readonly minRow: number;
  },
  limit: number,
  forInsert: boolean
): number {
  if (
    typeof explicitIndex === 'number' &&
    Number.isSafeInteger(explicitIndex)
  ) {
    return Math.max(0, Math.min(forInsert ? limit : limit - 1, explicitIndex));
  }
  if (typeof opts?.index === 'number' && Number.isSafeInteger(opts.index)) {
    return Math.max(0, Math.min(forInsert ? limit : limit - 1, opts.index));
  }
  const base =
    axis === 'row'
      ? opts?.before
        ? bounds.minRow
        : bounds.maxRow
      : opts?.before
        ? bounds.minCol
        : bounds.maxCol;
  return forInsert ? (opts?.before ? base : base + 1) : base;
}

/** Inserts a row using Wave 1's live `readGrid` / `GridPlan`. */
export function insertRowTx(
  { tx }: TableUpdateCtx,
  opts?: TableAxisCommandOptions,
  explicitIndex?: number
): boolean {
  const sel = tableSelectionAt(tx, opts?.at);
  if (!sel) return false;
  const grid = openTableGrid(tx, sel.tableKey);
  if (!grid) return false;
  const at = resolveAxisIndex(
    'row',
    opts,
    explicitIndex,
    sel.bounds,
    grid.rows,
    true
  );
  if (!grid.isPlain && at > 0 && at < grid.rows) {
    for (let c = 0; c < grid.columns; c += 1) {
      const slot = grid.cell(at, c);
      if (slot && slot.row < at && elementOf(tx, slot.key)?.node.locked) {
        tx.refuse('locked');
      }
    }
  }
  const table = grid.isPlain && tx.state.doc.node(sel.tableKey);
  if (table) {
    const { cellType, rowType } = tableTypesAt(tx.state.doc, table.at);
    const children = Array.from({ length: grid.columns }, () =>
      createEmptyCell('', cellType)
    );
    replaceRows(tx, grid, sel.tableKey, at, at, [{ type: rowType, children }]);
  } else grid.plan('row', 'insert', at, 1).apply(tx);
  if (opts?.select === true) {
    const firstCell = openTableGrid(tx, sel.tableKey)?.cell(at, 0);
    const cellBlock = firstCell ? elementOf(tx, firstCell.key) : null;
    if (cellBlock) {
      const inner = blocksIn(
        tx,
        span(cellBlock.start, cellBlock.end, cellBlock.root)
      )[0];
      if (inner) select(tx, point(inner.start, inner.root));
    }
  }
  return true;
}

/** Removes row(s) using Wave 1's live `readGrid` / `GridPlan`. */
export function deleteRowTx(
  { tx }: TableUpdateCtx,
  opts?: TableAxisCommandOptions,
  explicitIndex?: number
): boolean {
  const sel = tableSelectionAt(tx, opts?.at);
  if (!sel) return false;
  const grid = openTableGrid(tx, sel.tableKey);
  if (!grid) return false;
  const hasExplicit =
    typeof explicitIndex === 'number' || typeof opts?.index === 'number';
  if (
    !hasExplicit &&
    sel.anchor !== sel.focus &&
    (sel.bounds.minCol !== 0 || sel.bounds.maxCol !== grid.columns - 1)
  ) {
    return false;
  }
  if (grid.rows <= 1) {
    removeNode(tx, sel.tableKey);
    return true;
  }
  const at = hasExplicit
    ? resolveAxisIndex('row', opts, explicitIndex, sel.bounds, grid.rows, false)
    : sel.bounds.minRow;
  const count = hasExplicit ? 1 : sel.bounds.maxRow - sel.bounds.minRow + 1;
  if (count >= grid.rows) {
    removeNode(tx, sel.tableKey);
    return true;
  }
  const stop = at + count;
  if (grid.isPlain) {
    replaceRows(tx, grid, sel.tableKey, at, stop, []);
    return true;
  }
  const seen = new Set<NodeKey>();
  const shiftedToStop: Array<{
    readonly col: number;
    readonly key: NodeKey;
    readonly newRowSpan: number;
  }> = [];
  const shrunkAbove: Array<{
    readonly key: NodeKey;
    readonly newRowSpan: number;
  }> = [];
  for (let r = 0; r < grid.rows; r += 1) {
    for (let c = 0; c < grid.columns; c += 1) {
      const slot = grid.cell(r, c);
      if (!slot || seen.has(slot.key)) continue;
      seen.add(slot.key);
      const cellEnd = slot.row + slot.rowSpan;
      const overlap = Math.min(stop, cellEnd) - Math.max(at, slot.row);
      if (overlap <= 0 || overlap === slot.rowSpan) continue;
      if (slot.row >= at) {
        shiftedToStop.push({
          col: slot.column,
          key: slot.key,
          newRowSpan: slot.rowSpan - overlap,
        });
      } else {
        shrunkAbove.push({
          key: slot.key,
          newRowSpan: slot.rowSpan - overlap,
        });
      }
    }
  }
  if (shiftedToStop.length === 0) {
    grid.plan('row', 'delete', at, count).apply(tx);
    return true;
  }
  const tableBlock = elementOf(tx, sel.tableKey);
  if (!tableBlock) return false;
  const rowKeys: NodeKey[] = [];
  for (const [k, , n] of tx.state.doc.nodes(
    span(tableBlock.start, tableBlock.end, tableBlock.root)
  )) {
    if (isElementNode(n) && (n.type === 'tableRow' || n.type === 'tr')) {
      rowKeys.push(k);
    }
  }
  const destRowKey = rowKeys[stop];
  if (!destRowKey) return false;
  for (const item of shrunkAbove) {
    setProps(tx, item.key, {
      rowSpan: item.newRowSpan > 1 ? item.newRowSpan : null,
    });
  }
  const clonedEntries: Array<{
    readonly col: number;
    readonly node: ElementNode;
  }> = [];
  for (const item of shiftedToStop) {
    const cb = elementOf(tx, item.key);
    if (!cb) continue;
    const stripped = stripIds([cb.node])[0] as ElementNode;
    const { rowSpan: _oldRs, ...rest } = stripped;
    clonedEntries.push({
      col: item.col,
      node: item.newRowSpan > 1 ? { ...rest, rowSpan: item.newRowSpan } : rest,
    });
  }
  clonedEntries.sort((a, b) => a.col - b.col);
  for (const entry of clonedEntries) {
    const destRow = elementOf(tx, destRowKey);
    if (!destRow) break;
    let insertPos = destRow.end;
    for (let c = entry.col + 1; c < grid.columns; c += 1) {
      const existing = grid.cell(stop, c);
      if (existing && existing.row === stop) {
        const eb = elementOf(tx, existing.key);
        if (eb) {
          insertPos = eb.at;
          break;
        }
      }
    }
    replace(tx, insertPos, insertPos, destRow.root, [entry.node]);
  }
  for (let r = stop - 1; r >= at; r -= 1) {
    const rk = rowKeys[r];
    if (rk) removeNode(tx, rk);
  }
  return true;
}

/** Inserts a column using Wave 1's live `readGrid` / `GridPlan`. */
export function insertColumnTx(
  { tx }: TableUpdateCtx,
  opts?: TableAxisCommandOptions,
  explicitIndex?: number
): boolean {
  const sel = tableSelectionAt(tx, opts?.at);
  if (!sel) return false;
  const grid = openTableGrid(tx, sel.tableKey);
  if (!grid) return false;
  const at = resolveAxisIndex(
    'column',
    opts,
    explicitIndex,
    sel.bounds,
    grid.columns,
    true
  );
  grid.plan('column', 'insert', at, 1).apply(tx);
  const stored = readStoredTableWidths(sel.table[0]);
  if (stored) {
    const next = [...stored];
    const copied =
      stored[Math.max(0, Math.min(stored.length - 1, at - 1))] ?? null;
    next.splice(at, 0, copied);
    setProps(
      tx,
      sel.tableKey,
      buildTableWidthPatch(sel.table[0], next) as Props
    );
  }
  return true;
}

/** Removes column(s) using Wave 1's live `readGrid` / `GridPlan`. */
export function deleteColumnTx(
  { tx }: TableUpdateCtx,
  opts?: TableAxisCommandOptions,
  explicitIndex?: number
): boolean {
  const sel = tableSelectionAt(tx, opts?.at);
  if (!sel) return false;
  const grid = openTableGrid(tx, sel.tableKey);
  if (!grid) return false;
  const hasExplicit =
    typeof explicitIndex === 'number' || typeof opts?.index === 'number';
  if (
    !hasExplicit &&
    sel.anchor !== sel.focus &&
    (sel.bounds.minRow !== 0 || sel.bounds.maxRow !== grid.rows - 1)
  ) {
    return false;
  }
  if (grid.columns <= 1) {
    removeNode(tx, sel.tableKey);
    return true;
  }
  const at = hasExplicit
    ? resolveAxisIndex(
        'column',
        opts,
        explicitIndex,
        sel.bounds,
        grid.columns,
        false
      )
    : sel.bounds.minCol;
  const count = hasExplicit ? 1 : sel.bounds.maxCol - sel.bounds.minCol + 1;
  if (count >= grid.columns) {
    removeNode(tx, sel.tableKey);
    return true;
  }
  grid.plan('column', 'delete', at, count).apply(tx);
  const stored = readStoredTableWidths(sel.table[0]);
  if (stored) {
    const next = [...stored];
    next.splice(at, count);
    setProps(
      tx,
      sel.tableKey,
      buildTableWidthPatch(sel.table[0], next) as Props
    );
  }
  return true;
}

/** Merges cells directly through Wave 1's `grid.merge(first, last).apply(tx)`. */
export function mergeTx(
  { tx }: TableUpdateCtx,
  opts?: Readonly<{
    at?: NodeKey | Span;
    endCol?: number;
    endRow?: number;
    startCol?: number;
    startRow?: number;
  }>
): boolean {
  const sel = tableSelectionAt(tx, opts?.at);
  if (!sel) return false;
  const grid = openTableGrid(tx, sel.tableKey);
  if (!grid) return false;
  const rect = uncrossedGridRect(
    grid,
    opts?.startRow ?? sel.bounds.minRow,
    opts?.endRow ?? sel.bounds.maxRow,
    opts?.startCol ?? sel.bounds.minCol,
    opts?.endCol ?? sel.bounds.maxCol
  );
  const first = grid.cell(rect.minRow, rect.minCol);
  const last = grid.cell(rect.maxRow, rect.maxCol);
  if (!first || !last || first.key === last.key) return false;
  grid.merge(first.key, last.key).apply(tx);
  select(tx, {
    anchor: first.key,
    focus: first.key,
    kind: 'grid',
    table: sel.tableKey,
  });
  return true;
}

/** Splits a spanned cell or subdivides a cell into `rows x columns` over `openTableGrid`. */
export function splitTx(
  { tx }: TableUpdateCtx,
  opts?: Readonly<{
    at?: NodeKey | Span;
    colIndex?: number;
    columns?: number;
    rowIndex?: number;
    rows?: number;
  }>
): boolean {
  const sel = tableSelectionAt(tx, opts?.at);
  if (!sel) return false;
  const grid = openTableGrid(tx, sel.tableKey);
  if (!grid) return false;
  const slot =
    opts?.rowIndex !== undefined && opts?.colIndex !== undefined
      ? grid.cell(opts.rowIndex, opts.colIndex)
      : findCellSlotInGrid(grid, sel.anchor);
  if (!slot) return false;
  const targetCols = Math.max(1, Math.trunc(opts?.columns ?? 1));
  const targetRows = Math.max(1, Math.trunc(opts?.rows ?? 1));
  if (targetCols <= 1 && targetRows <= 1) {
    const mergedKeys =
      opts?.rowIndex !== undefined && opts?.colIndex !== undefined
        ? slot.colSpan > 1 || slot.rowSpan > 1
          ? [slot.key]
          : []
        : sel.cells
            .filter(([cell]) => getColSpan(cell) > 1 || getRowSpan(cell) > 1)
            .map(([, key]) => key);
    if (mergedKeys.length === 0) return false;
    const rows = getTableRows(sel.table[0]);
    for (const key of mergedKeys) {
      const liveGrid = openTableGrid(tx, sel.tableKey);
      const liveSlot = liveGrid && findCellSlotInGrid(liveGrid, key);
      if (
        !liveGrid ||
        !liveSlot ||
        (liveSlot.colSpan <= 1 && liveSlot.rowSpan <= 1)
      ) {
        continue;
      }
      for (let r = liveSlot.row; r < liveSlot.row + liveSlot.rowSpan; r += 1) {
        if (rows[r]?.locked) tx.refuse('locked');
      }
      liveGrid.split(key).apply(tx);
    }
    return true;
  }
  const extraCols = Math.max(0, targetCols - slot.colSpan);
  const extraRows = Math.max(0, targetRows - slot.rowSpan);
  if (extraCols === 0 && extraRows === 0) {
    if (slot.colSpan <= 1 && slot.rowSpan <= 1) return false;
    grid.split(slot.key).apply(tx);
    return true;
  }
  const slotCol = 'column' in slot ? slot.column : slot.col;
  const tableBlock = elementOf(tx, sel.tableKey);
  if (!tableBlock || tableBlock.node.type !== 'table') return false;
  const { cellType, rowType } = inferTableRowAndCellTypes(tableBlock.node);
  if (extraCols > 0) {
    const bumped = new Set<NodeKey>();
    for (let r = 0; r < grid.rows; r += 1) {
      if (r >= slot.row && r < slot.row + slot.rowSpan) continue;
      const other = grid.cell(r, slotCol);
      if (!other || bumped.has(other.key)) continue;
      bumped.add(other.key);
      setProps(tx, other.key, { colSpan: other.colSpan + extraCols });
    }
    const sb = elementOf(tx, slot.key);
    if (!sb) return false;
    replace(
      tx,
      sb.end + 1,
      sb.end + 1,
      sb.root,
      Array.from({ length: extraCols }, () => createEmptyCell('', cellType))
    );
    const stored = readStoredTableWidths(tableBlock.node);
    if (stored && slotCol < stored.length) {
      const next = [...stored];
      const orig = next[slotCol];
      const splitWidth =
        typeof orig === 'number' && Number.isFinite(orig) && orig > 0
          ? Math.max(1, Math.round(orig / targetCols))
          : null;
      next.splice(
        slotCol,
        1,
        ...Array.from({ length: targetCols }, () => splitWidth)
      );
      setProps(
        tx,
        sel.tableKey,
        buildTableWidthPatch(tableBlock.node, next) as Props
      );
    }
  }
  if (extraRows > 0) {
    const grid2 = openTableGrid(tx, sel.tableKey);
    if (!grid2) return true;
    const bumped = new Set<NodeKey>();
    for (let c = 0; c < grid2.columns; c += 1) {
      if (c >= slotCol && c < slotCol + targetCols) continue;
      const other = grid2.cell(slot.row, c);
      if (!other || bumped.has(other.key)) continue;
      bumped.add(other.key);
      setProps(tx, other.key, { rowSpan: other.rowSpan + extraRows });
    }
    const sb2 = elementOf(tx, slot.key);
    const rowBlock = sb2
      ? findAbove(
          tx,
          (n) => n.type === rowType || n.type === 'tableRow' || n.type === 'tr',
          point(sb2.at, sb2.root)
        )
      : null;
    if (rowBlock) {
      replace(
        tx,
        rowBlock.end + 1,
        rowBlock.end + 1,
        rowBlock.root,
        Array.from({ length: extraRows }, () => ({
          children: Array.from({ length: targetCols }, () =>
            createEmptyCell('', cellType)
          ),
          type: rowType,
        }))
      );
    }
  }
  return true;
}

/** Moves a row or column using Wave 1's `grid.plan(axis, 'move', from, 1, to).apply(tx)`. */
export function moveAxisTx(
  { tx }: TableUpdateCtx,
  axis: 'column' | 'row',
  options: TableMoveOptions
): boolean {
  const sel = tableSelectionAt(tx, options.at);
  if (!sel) return false;
  const grid = openTableGrid(tx, sel.tableKey);
  if (!grid) return false;
  const length = axis === 'row' ? grid.rows : grid.columns;
  const from =
    options.from ?? (axis === 'row' ? sel.bounds.minRow : sel.bounds.minCol);
  if (from < 0 || from >= length) return false;
  const to =
    options.to === 'previous'
      ? from - 1
      : options.to === 'next'
        ? from + 2
        : options.to > from
          ? options.to + 1
          : options.to;
  if (to < 0 || to > length || to === from || to === from + 1) return false;
  if (axis === 'column') {
    for (let r = 0; r < grid.rows; r += 1) {
      const slot = grid.cell(r, from);
      if (slot && slot.colSpan > 1) return false;
    }
    for (let r = 0; r < grid.rows; r += 1) {
      for (let c = 0; c < grid.columns; c += 1) {
        const slot = grid.cell(r, c);
        if (slot && slot.column < to && slot.column + slot.colSpan > to) {
          return false;
        }
      }
    }
    const tableBlock = elementOf(tx, sel.tableKey);
    if (!tableBlock) return false;
    const rowKeys: NodeKey[] = [];
    for (const [k, , n] of tx.state.doc.nodes(
      span(tableBlock.start, tableBlock.end, tableBlock.root)
    )) {
      if (isElementNode(n) && (n.type === 'tableRow' || n.type === 'tr')) {
        rowKeys.push(k);
      }
    }
    for (let r = grid.rows - 1; r >= 0; r -= 1) {
      const liveGrid = openTableGrid(tx, sel.tableKey);
      const rk = rowKeys[r];
      const rowBlk = rk ? elementOf(tx, rk) : null;
      if (!liveGrid || !rowBlk) continue;
      const src = liveGrid.cell(r, from);
      if (!src || src.row !== r || src.column !== from) continue;
      const srcBlk = elementOf(tx, src.key);
      if (!srcBlk) continue;
      let destPos = rowBlk.end;
      for (let c = to; c < liveGrid.columns; c += 1) {
        const cand = liveGrid.cell(r, c);
        if (cand && cand.row === r && cand.column >= to) {
          const cb = elementOf(tx, cand.key);
          if (cb) {
            destPos = cb.at;
            break;
          }
        }
      }
      if (destPos === srcBlk.at || destPos === srcBlk.end + 1) continue;
      tx.step({
        kind: 'move',
        range: span(srcBlk.at, srcBlk.end + 1, srcBlk.root),
        to: point(destPos, srcBlk.root),
      });
    }
  } else {
    grid.plan(axis, 'move', from, 1, to).apply(tx);
  }
  if (axis === 'column') {
    const stored = readStoredTableWidths(sel.table[0]);
    if (stored && from < stored.length) {
      const next = [...stored];
      const [moved] = next.splice(from, 1);
      const dest = to > from ? to - 1 : to;
      next.splice(dest, 0, moved ?? null);
      setProps(
        tx,
        sel.tableKey,
        buildTableWidthPatch(sel.table[0], next) as Props
      );
    }
  }
  return true;
}

export function duplicateRowTx(
  ctx: TableUpdateCtx,
  opts?: TableAxisCommandOptions
): boolean {
  const { tx } = ctx;
  const sel = tableSelectionAt(tx, opts?.at);
  if (!sel) return false;
  const grid = openTableGrid(tx, sel.tableKey);
  if (!grid) return false;
  const hasExplicit = typeof opts?.index === 'number';
  const r0 = hasExplicit ? opts.index : sel.bounds.minRow;
  const r1 = hasExplicit ? opts.index : sel.bounds.maxRow;
  if (r0 < 0 || r1 >= grid.rows) return false;
  for (let r = 0; r < grid.rows; r += 1) {
    for (let c = 0; c < grid.columns; c += 1) {
      const slot = grid.cell(r, c);
      if (!slot) continue;
      const cellEnd = slot.row + slot.rowSpan - 1;
      if (
        (slot.row < r0 && cellEnd >= r0) ||
        (slot.row <= r1 && cellEnd > r1)
      ) {
        return false;
      }
    }
  }
  const tableBlock = elementOf(tx, sel.tableKey);
  if (!tableBlock) return false;
  const rowKeys: NodeKey[] = [];
  for (const [k, , n] of tx.state.doc.nodes(
    span(tableBlock.start, tableBlock.end, tableBlock.root)
  )) {
    if (isElementNode(n) && (n.type === 'tableRow' || n.type === 'tr')) {
      rowKeys.push(k);
    }
  }
  const lastRowBlock = rowKeys[r1] ? elementOf(tx, rowKeys[r1]) : null;
  if (!lastRowBlock) return false;
  const rows = getTableRows(tableBlock.node);
  const cloned = stripIds(rows.slice(r0, r1 + 1));
  replace(
    tx,
    lastRowBlock.end + 1,
    lastRowBlock.end + 1,
    lastRowBlock.root,
    cloned
  );
  return true;
}

export function duplicateColumnTx(
  ctx: TableUpdateCtx,
  opts?: TableAxisCommandOptions
): boolean {
  const { tx } = ctx;
  const sel = tableSelectionAt(tx, opts?.at);
  if (!sel) return false;
  const grid = openTableGrid(tx, sel.tableKey);
  if (!grid) return false;
  const hasExplicit = typeof opts?.index === 'number';
  const c0 = hasExplicit ? opts.index : sel.bounds.minCol;
  const c1 = hasExplicit ? opts.index : sel.bounds.maxCol;
  if (c0 < 0 || c1 >= grid.columns) return false;
  for (let r = 0; r < grid.rows; r += 1) {
    for (let c = 0; c < grid.columns; c += 1) {
      const slot = grid.cell(r, c);
      if (!slot) continue;
      const cellEnd = slot.column + slot.colSpan - 1;
      if (
        (slot.column < c0 && cellEnd >= c0) ||
        (slot.column <= c1 && cellEnd > c1)
      ) {
        return false;
      }
    }
  }
  const tableBlock = elementOf(tx, sel.tableKey);
  if (!tableBlock) return false;
  const rowKeys: NodeKey[] = [];
  for (const [k, , n] of tx.state.doc.nodes(
    span(tableBlock.start, tableBlock.end, tableBlock.root)
  )) {
    if (isElementNode(n) && (n.type === 'tableRow' || n.type === 'tr')) {
      rowKeys.push(k);
    }
  }
  for (let r = grid.rows - 1; r >= 0; r -= 1) {
    const rk = rowKeys[r];
    const rowBlock = rk ? elementOf(tx, rk) : null;
    if (!rowBlock) continue;
    const seen = new Set<NodeKey>();
    const clonedCells: NodeJSON[] = [];
    let insertPos = rowBlock.start;
    for (let c = 0; c <= c1; c += 1) {
      const slot = grid.cell(r, c);
      if (!slot || slot.row !== r || seen.has(slot.key)) continue;
      seen.add(slot.key);
      const cb = elementOf(tx, slot.key);
      if (!cb) continue;
      insertPos = cb.end + 1;
      if (slot.column >= c0) {
        clonedCells.push(stripIds([cb.node])[0]);
      }
    }
    if (clonedCells.length > 0) {
      replace(tx, insertPos, insertPos, rowBlock.root, clonedCells);
    }
  }
  const stored = readStoredTableWidths(sel.table[0]);
  if (stored) {
    const next = [...stored];
    const duplicated = stored.slice(c0, c1 + 1);
    next.splice(c1 + 1, 0, ...duplicated);
    setProps(
      tx,
      sel.tableKey,
      buildTableWidthPatch(sel.table[0], next) as Props
    );
  }
  return true;
}

function stripIds(nodes: readonly NodeJSON[]): readonly NodeJSON[] {
  return nodes.map((node) => {
    if (!isElementNode(node)) return node;
    const { id: _id, children, ...rest } = node;
    return { ...rest, children: stripIds(children) };
  });
}

export function clearCellsTx(
  { tx }: TableUpdateCtx,
  options?: Readonly<{ at?: NodeKey | Span }>
): boolean {
  const sel = tableSelectionAt(tx, options?.at);
  if (!sel || sel.cells.length === 0) return false;
  const sorted = [...sel.cells]
    .map(([, key]) => elementOf(tx, key))
    .filter((b): b is NonNullable<typeof b> => b !== null)
    .sort((a, b) => b.start - a.start);
  for (const cell of sorted) {
    replace(tx, cell.start, cell.end, cell.root, [
      { children: [{ text: '' }], type: 'paragraph' },
    ]);
  }
  return sorted.length > 0;
}

export function removeTx(
  { tx }: TableUpdateCtx,
  options?: Readonly<{ at?: NodeKey | Span }>
): boolean {
  const tableBlock = resolveTableBlock(tx, options?.at);
  if (!tableBlock) return false;
  removeNode(tx, tableBlock.key);
  return true;
}

export function insertTableTx(
  { tx }: TableUpdateCtx,
  input?: InsertTableInput,
  opts?: InsertTableOptions
): boolean {
  const rows = input?.rows ?? input?.rowCount ?? 2;
  const cols = input?.cols ?? input?.colCount ?? 2;
  const types = resolveSchemaTableTypes({
    nodes: new Set(Object.keys(tx.state.schema.nodes)),
  });
  const node = createTableNode(rows, cols, {
    ...types,
    header: input?.header,
  });
  const targetBlock =
    typeof opts?.at === 'string'
      ? elementOf(tx, opts.at)
      : blockOf(
          tx,
          opts?.at ? opts.at.focus : rangeOf(tx.state.selection)?.focus
        );
  const insertAt = targetBlock
    ? point(
        opts?.nextBlock === false ? targetBlock.at : targetBlock.end + 1,
        targetBlock.root
      )
    : point(tx.state.doc.size());
  insertBlocks(tx, [node], insertAt);
  if (opts?.select) caretInto(tx, insertAt.pos + 1, insertAt.root, 1);
  return true;
}

export function distributeColumnsTx(
  { config, ed, tx }: TableUpdateCtx,
  options?: Readonly<{ at?: NodeKey | Span; width?: number | null }>
): boolean {
  const tableBlock = resolveTableBlock(tx, options?.at);
  if (!tableBlock) return false;
  const grid = openTableGrid(tx, tableBlock.key);
  if (!grid || grid.columns <= 0) return false;
  if (options?.width === null) {
    setProps(tx, tableBlock.key, { colSizes: null, columnWidths: null });
    return true;
  }
  const minW = config.minColumnWidth ?? 48;
  const measured = measureDomTableWidthsFromEditor(
    ed,
    tableBlock.key,
    grid.columns
  );
  const totalWidth =
    options?.width ??
    (measured
      ? measured.reduce((a, b) => a + b, 0)
      : tableWidths(tableBlock.node, minW, config.defaultTableWidth).reduce(
          (a, b) => a + b,
          0
        ));
  const equal = computeEqualTableColumnWidths(grid.columns, totalWidth, minW);
  setProps(
    tx,
    tableBlock.key,
    buildTableWidthPatch(tableBlock.node, equal) as Props
  );
  return true;
}

export function resizeTableTx(
  { config, tx }: TableUpdateCtx,
  input: TableResize & { readonly at?: NodeKey | Span }
): boolean {
  const tableBlock = resolveTableBlock(tx, input.at);
  if (!tableBlock) return false;
  const grid = openTableGrid(tx, tableBlock.key);
  if (!grid) return false;
  if (input.rowIndex !== undefined) {
    const rows = getTableRows(tableBlock.node);
    const rowNode = rows[input.rowIndex];
    if (!rowNode) return false;
    const rowKey =
      typeof rowNode.id === 'string'
        ? tx.state.doc.byId(rowNode.id, tableBlock.root)
        : null;
    if (!rowKey) return false;
    setProps(tx, rowKey, { height: Math.max(1, Math.round(input.height)) });
    return true;
  }
  const minW = config.minColumnWidth ?? 48;
  const widths = [
    ...tableWidths(tableBlock.node, minW, config.defaultTableWidth),
  ];
  for (const col of input.columns) {
    if (col.colIndex >= 0 && col.colIndex < widths.length) {
      widths[col.colIndex] = Math.max(minW, Math.round(col.width));
    }
  }
  setProps(
    tx,
    tableBlock.key,
    buildTableWidthPatch(tableBlock.node, widths) as Props
  );
  return true;
}

export function selectTx(
  { tx }: TableUpdateCtx,
  options: TableSelectOptions
): boolean {
  const tableBlock = resolveTableBlock(tx, options.at);
  if (!tableBlock) return false;
  const grid = openTableGrid(tx, tableBlock.key);
  if (!grid || grid.rows === 0 || grid.columns === 0) return false;
  const scope = options.scope ?? 'range';
  let r1 = options.startRow ?? options.rowIndex ?? 0;
  let r2 = options.endRow ?? options.rowIndex ?? grid.rows - 1;
  let c1 = options.startCol ?? options.colIndex ?? 0;
  let c2 = options.endCol ?? options.colIndex ?? grid.columns - 1;
  if (scope === 'table') {
    r1 = 0;
    c1 = 0;
    r2 = grid.rows - 1;
    c2 = grid.columns - 1;
  } else if (scope === 'row') {
    c1 = 0;
    c2 = grid.columns - 1;
  } else if (scope === 'column') {
    r1 = 0;
    r2 = grid.rows - 1;
  }
  const anchor = grid.cell(
    Math.max(0, Math.min(grid.rows - 1, r1)),
    Math.max(0, Math.min(grid.columns - 1, c1))
  );
  const focus = grid.cell(
    Math.max(0, Math.min(grid.rows - 1, r2)),
    Math.max(0, Math.min(grid.columns - 1, c2))
  );
  if (!anchor || !focus) return false;
  select(tx, {
    anchor: anchor.key,
    focus: focus.key,
    kind: 'grid',
    table: tableBlock.key,
  });
  return true;
}

export function setCellBackgroundTx(
  { tx }: TableUpdateCtx,
  options: Readonly<{ at?: NodeKey | Span; color: string | null }>
): boolean {
  const sel = tableSelectionAt(tx, options.at);
  if (!sel || sel.cells.length === 0) return false;
  for (const [, key] of sel.cells) {
    setProps(tx, key, {
      background: options.color,
      backgroundColor: options.color,
    });
  }
  return true;
}

export function setCellVerticalAlignTx(
  { tx }: TableUpdateCtx,
  options: Readonly<{
    at?: NodeKey | Span;
    verticalAlign: TableCellVerticalAlign | null;
  }>
): boolean {
  const sel = tableSelectionAt(tx, options.at);
  if (!sel || sel.cells.length === 0) return false;
  for (const [, key] of sel.cells) {
    setProps(tx, key, { verticalAlign: options.verticalAlign });
  }
  return true;
}

export function setStyleTx(
  { tx }: TableUpdateCtx,
  options: TableSetStyleOptions
): boolean {
  const tableBlock = resolveTableBlock(tx, options.at);
  if (!tableBlock) return false;
  const patch: Record<string, Json> = {};
  if (options.borderStyle !== undefined) {
    patch.borderStyle = options.borderStyle;
  }
  if (options.density !== undefined) patch.density = options.density;
  if (options.layout !== undefined) patch.layout = options.layout;
  if (options.stickyColumn !== undefined) {
    patch.stickyColumn = options.stickyColumn;
  }
  if (options.stickyHeader !== undefined) {
    patch.stickyHeader = options.stickyHeader;
  }
  if (options.striped !== undefined) patch.striped = options.striped;
  if (Object.keys(patch).length === 0) return false;
  setProps(tx, tableBlock.key, patch);
  return true;
}

export function toggleHeaderTx(
  { tx }: TableUpdateCtx,
  options?: HeaderOptions & { readonly header?: boolean }
): boolean {
  const target = headerTarget(tx, options);
  if (!target || target.cells.length === 0) return false;
  const nextHeader =
    options?.header ?? !target.cells.every(([cell]) => cell.header === true);
  for (const [, key] of target.cells) {
    setProps(tx, key, { header: nextHeader ? true : null });
  }
  return true;
}

export function sortColumnTx(
  { tx }: TableUpdateCtx,
  options: TableSortOptions
): boolean {
  const tableBlock = resolveTableBlock(tx, options.at);
  if (!tableBlock) return false;
  const info = sortableRows(tx, tableBlock.key, options.colIndex);
  if (!info) return false;
  const dir = options.direction === 'desc' ? -1 : 1;
  const sorted = [...info.rowValues].sort(
    (a, b) => a[1].localeCompare(b[1], undefined, { numeric: true }) * dir
  );
  const rows = getTableRows(tableBlock.node);
  const nextRows: ElementNode[] = [
    ...rows.slice(0, info.headerCount),
    ...sorted.map(([r]) => rows[r]),
  ];
  replace(
    tx,
    tableBlock.start,
    tableBlock.end,
    tableBlock.root,
    stripIds(nextRows)
  );
  return true;
}

/** Pastes a table `Slice` or TSV text into a table grid starting at the active cell. */
export function pasteSliceIntoGrid(tx: Transaction, content: Slice): boolean {
  const sel = readTableSelectionInfo(tx);
  if (!sel) return false;
  const firstNode = content.value.children[0];
  if (!firstNode || !isElementNode(firstNode) || firstNode.type !== 'table') {
    return false;
  }
  const srcRows = getTableRows(firstNode);
  if (!srcRows.length) return false;
  const srcCols = Math.max(
    1,
    ...srcRows.map((r) => r.children.filter(isCellElement).length)
  );
  let grid = openTableGrid(tx, sel.tableKey);
  if (!grid) return false;

  const needRows = sel.bounds.minRow + srcRows.length - grid.rows;
  if (needRows > 0) {
    grid.plan('row', 'insert', grid.rows, needRows).apply(tx);
    grid = openTableGrid(tx, sel.tableKey);
    if (!grid) return false;
  }
  const needCols = sel.bounds.minCol + srcCols - grid.columns;
  if (needCols > 0) {
    grid.plan('column', 'insert', grid.columns, needCols).apply(tx);
    grid = openTableGrid(tx, sel.tableKey);
    if (!grid) return false;
  }

  for (let r = srcRows.length - 1; r >= 0; r -= 1) {
    const srcCells = srcRows[r].children.filter(isCellElement);
    for (let c = srcCells.length - 1; c >= 0; c -= 1) {
      let dstSlot = grid.cell(sel.bounds.minRow + r, sel.bounds.minCol + c);
      if (dstSlot && (dstSlot.colSpan > 1 || dstSlot.rowSpan > 1)) {
        grid.split(dstSlot.key).apply(tx);
        const reopened = openTableGrid(tx, sel.tableKey);
        if (!reopened) return false;
        grid = reopened;
        dstSlot = grid.cell(sel.bounds.minRow + r, sel.bounds.minCol + c);
      }
      const dstBlock = dstSlot ? elementOf(tx, dstSlot.key) : null;
      const srcCell = srcCells[c];
      if (dstBlock && srcCell) {
        replace(
          tx,
          dstBlock.start,
          dstBlock.end,
          dstBlock.root,
          stripIds(srcCell.children)
        );
      }
    }
  }
  return true;
}

export function pasteCells(
  editor: Editor,
  input: Readonly<{ getData: (format: string) => string }>
): boolean {
  const tsv = input.getData('text/plain');
  if (!tsv || (!tsv.includes('\t') && !tsv.includes('\n'))) return false;
  const sel = readTableSelectionInfo(editor);
  if (!sel) return false;
  const rows = tsv
    .replace(/\r\n?/g, '\n')
    .replace(/\n$/, '')
    .split('\n')
    .map((line) => line.split('\t'));
  const { cellType, rowType } = inferTableRowAndCellTypes(sel.table[0]);
  const tableNode: TableElement = {
    children: rows.map((cells) => ({
      children: cells.map((text) => createEmptyCell(text, cellType)),
      type: rowType,
    })),
    type: 'table',
  };
  let ok = false;
  return (
    editor.update((tx) => {
      ok = pasteSliceIntoGrid(tx, {
        openEnd: 0,
        openStart: 0,
        value: { children: [tableNode] },
      });
    }) !== null && ok
  );
}

/** Builds a copy `Slice` for a multi-cell grid selection. */
export function copyGridSelection(state: Editor['state']): Slice | null {
  const sel = readTableSelectionInfo(state);
  if (!sel || sel.cells.length <= 1) return null;
  const grid = openTableGrid(state, sel.tableKey);
  if (!grid) return null;
  const { rowType } = inferTableRowAndCellTypes(sel.table[0]);
  const { minRow, maxRow, minCol, maxCol } = sel.bounds;
  const outRows: ElementNode[] = [];
  for (let r = minRow; r <= maxRow; r += 1) {
    const rowCells: NodeJSON[] = [];
    const seen = new Set<NodeKey>();
    for (let c = minCol; c <= maxCol; c += 1) {
      const slot = grid.cell(r, c);
      if (!slot || seen.has(slot.key) || slot.row !== r) continue;
      seen.add(slot.key);
      const cb = elementOf(state, slot.key);
      if (cb) rowCells.push(stripIds([cb.node])[0]);
    }
    if (rowCells.length > 0) {
      outRows.push({ children: rowCells, type: rowType });
    }
  }
  if (!outRows.length) return null;
  return {
    openEnd: 0,
    openStart: 0,
    value: { children: [{ children: outRows, type: 'table' }] },
  };
}
