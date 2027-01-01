import {
  type Block,
  blockOf,
  caretInto,
  definePlugin,
  type Editor,
  editorOf,
  type ElementNode,
  elementOf,
  insertBlocks,
  type NodeJSON,
  type NodeKey,
  type Point,
  point,
  type Props,
  removeNode,
  replace,
  select,
  setEach,
  setProps,
  type Span,
  type Transaction,
} from '../../core';
import { withoutIds } from '../../kernel/model/slice';
import {
  findSlot,
  growBounds,
  isMerged,
  range,
  slotOf,
  slotsAcross,
  slotsIn,
  slotsOfRow,
} from '../../kernel/model/table';
import { measureTableWidths } from './measure';
import {
  blocksOf,
  edit,
  editArea,
  editTable,
  headerCells,
  openTableGrid,
  resolveTableConfig,
  rowAt,
  sortableRows,
  sum,
  type TableArea,
  tableBorders,
  tableLockState,
  tableWidths,
} from './queries';
import {
  createEmptyCell,
  createTableNode,
  readStoredTableWidths,
} from './table-map';
import type {
  HeaderOptions,
  TableBorderStates,
  TableBorderTarget,
  TableCellBorder,
  TableCellVerticalAlign,
  TableElement,
  TableResize,
  TableSortOptions,
  TableTargetOptions,
} from './types';

/** An edit that runs in a transaction, or as an update of its own in an editor. It returns whether it did something. */
export type TableEdit<Own = object> = (
  target: Editor | Transaction,
  ...options: Partial<Own> extends Own
    ? [options?: TableTargetOptions & Readonly<Own>]
    : [options: TableTargetOptions & Readonly<Own>]
) => boolean;
/** Target options for inserting, deleting, or selecting a table row or column. */
export type TableAxisCommandOptions = TableTargetOptions &
  Readonly<{ before?: boolean; index?: number; [key: string]: unknown }>;
/** Options for moving a table row or column to an adjacent or explicit index. */
export type TableMoveOptions = TableTargetOptions &
  Readonly<{ from?: number; to: number | 'next' | 'previous' }>;
/** Options for writing border styling onto targeted table cells. */
export type BorderOptions = TableTargetOptions &
  Readonly<{ border: TableBorderTarget; value: TableCellBorder }>;
/** Grid dimensions and header option for `tableInsert`. */
export type InsertTableInput = Readonly<{ header?: boolean }> &
  Partial<Record<'colCount' | 'cols' | 'rowCount' | 'rows', number>>;
/** Placement and selection options for `tableInsert`. */
export type InsertTableOptions = TableTargetOptions &
  Readonly<{ nextBlock?: boolean; select?: boolean }>;
/** Target coordinates and scope for `tableSelect`. */
export type TableSelectOptions = TableTargetOptions &
  Readonly<{
    colIndex?: number;
    endCol?: number;
    endRow?: number;
    rowIndex?: number;
    scope?: 'cell' | 'column' | 'range' | 'row' | 'table';
    startCol?: number;
    startRow?: number;
  }>;
type Style =
  | 'borderStyle'
  | 'density'
  | 'layout'
  | 'stickyColumn'
  | 'stickyHeader'
  | 'striped';
/** Visual style properties updated by `tableSetStyle`. */
export type TableSetStyleOptions = TableTargetOptions &
  Readonly<{ [Name in Style]?: TableElement[Name] | null }>;
type Target = Editor | Transaction;
type Place = NodeKey | Span;
/** Sets properties of the targeted cells. */
const editCells = (target: Target, at: Place | undefined, props: Props) =>
  editArea(target, at, (tx, { slots }) => {
    setEach(tx, blocksOf(tx, slots), props);
    return true;
  });
const insertAfter = (
  tx: Transaction,
  { end, root }: Block,
  nodes: NodeJSON[]
) => replace(tx, end + 1, end + 1, root, nodes);
type Widths = Array<number | null>;
const widthProps = (table: ElementNode, widths: Widths): Props => ({
  ...(Array.isArray(table.colSizes) && { colSizes: widths }),
  columnWidths: widths,
});
/** Keeps the stored widths of a table in step with its columns. An edit of its rows has nothing to change. */
function editWidths(
  tx: Transaction,
  { key, node }: Block,
  axis: Axis,
  change: (widths: Widths) => void
): void {
  const stored = axis === 'column' && readStoredTableWidths(node);
  if (!stored) return;
  const widths = [...stored];
  change(widths);
  setProps(tx, key, widthProps(node, widths));
}
const AXES = {
  column: { max: 'maxCol', min: 'minCol', size: 'columns', span: 'colSpan' },
  row: { max: 'maxRow', min: 'minRow', size: 'rows', span: 'rowSpan' },
} as const;
type Axis = keyof typeof AXES;
type AxisEdit = (
  target: Target,
  options?: TableAxisCommandOptions,
  index?: number
) => boolean;
type AxisCopy = (target: Target, options?: TableAxisCommandOptions) => boolean;
type AxisMove = (target: Target, options: TableMoveOptions) => boolean;
type CanMove = (editor: Editor, options: TableMoveOptions) => boolean;
const repeat = <T>(count: number, value: T) => new Array<T>(count).fill(value);
const clamp = (value: number, max: number) => Math.max(0, Math.min(max, value));
/** Whether a cell reaches over one of some lines, so that what is between them cannot leave its place. */
const isHeld = (grid: TableArea['grid'], axis: Axis, lines: number[]) =>
  lines.some((line) => slotsAcross(grid, axis, line).length > 0);
const insertAxis = (
  axis: Axis,
  ...[target, options = {}, index = options.index]: Parameters<AxisEdit>
) =>
  editArea(target, options.at, (tx, { bounds, grid, table }) => {
    const { max, min, size } = AXES[axis];
    const beside = options.before ? bounds[min] : bounds[max] + 1;
    const at = index === undefined ? beside : clamp(index, grid[size]);
    const grown = axis === 'row' ? slotsAcross(grid, axis, at) : [];
    const isLocked = blocksOf(tx, grown).some(({ node }) => node.locked);
    if (isLocked) tx.refuse('locked');
    grid.plan(axis, 'insert', at, 1).apply(tx);
    editWidths(tx, table, axis, (widths) =>
      widths.splice(at, 0, widths[clamp(at - 1, widths.length - 1)] ?? null)
    );
    const isAsked = axis === 'row' && !!options.select;
    const first = isAsked && openTableGrid(tx, table.key)?.cell(at, 0);
    const cell = first && elementOf(tx, first.key);
    if (cell) caretInto(tx, cell.start, cell.root, 1);
    return true;
  });
/** Inserts a column into the targeted table in `target`. */
export const tableInsertColumn: AxisEdit = (...options) =>
  insertAxis('column', ...options);
/** Inserts a row into the targeted table in `target`. */
export const tableInsertRow: AxisEdit = (...options) =>
  insertAxis('row', ...options);
/** Gives the part of each cell that reaches below some rows to the row after them. */
function keepBelow(
  tx: Transaction,
  { grid, table }: TableArea,
  from: number,
  to: number
): void {
  const across = slotsAcross(grid, 'row', to)
    .filter(({ row }) => row >= from)
    .sort((a, b) => a.col - b.col);
  for (const { col, key, row, rowSpan } of across) {
    const cell = elementOf(tx, key);
    const live = elementOf(tx, table.key);
    const below = live && rowAt(tx, live, to);
    if (!cell || !below) continue;
    const [next] = slotsOfRow(grid, to, { minCol: col + 1 });
    const at = (next && elementOf(tx, next.key)?.at) ?? below.end;
    const { rowSpan: _, rowspan: _r, ...rest } = cell.node;
    const left = row + rowSpan - to;
    const lower = left > 1 ? { ...rest, rowSpan: left } : rest;
    replace(tx, at, at, below.root, withoutIds([lower]));
    setProps(tx, key, {
      rowSpan: to - row > 1 ? to - row : null,
      rowspan: null,
    });
  }
}
const removeAxis = (
  axis: Axis,
  ...[target, options = {}, index = options.index]: Parameters<AxisEdit>
) =>
  editArea(target, options.at, (tx, area) => {
    const { bounds, grid, table } = area;
    const { max, min, size } = AXES[axis];
    const isNamed = index !== undefined;
    const { selection } = tx.state;
    const isPicked = !options.at && selection?.kind === 'node';
    const isMany = () =>
      area.slots.length > 1 || (isPicked && selection.keys.length > 1);
    const isWhole =
      axis === 'row'
        ? !bounds.minCol && bounds.maxCol === grid.columns - 1
        : !bounds.minRow && bounds.maxRow === grid.rows - 1;
    // Cells that fill no row or column say nothing about which one should go.
    if (!isNamed && !isWhole && isMany()) return false;
    const at = isNamed ? clamp(index, grid[size] - 1) : bounds[min];
    const count = isNamed ? 1 : bounds[max] - at + 1;
    if (count >= grid[size]) return tableRemove(tx, { at: table.key });
    if (axis === 'row') keepBelow(tx, area, at, at + count);
    openTableGrid(tx, table.key)?.plan(axis, 'delete', at, count).apply(tx);
    editWidths(tx, table, axis, (widths) => widths.splice(at, count));
    return true;
  });
/** Removes a column from the targeted table in `target`. */
export const tableRemoveColumn: AxisEdit = (...options) =>
  removeAxis('column', ...options);
/** Removes a row from the targeted table in `target`. */
export const tableRemoveRow: AxisEdit = (...options) =>
  removeAxis('row', ...options);
const moveAxis = (axis: Axis, ...[target, options]: Parameters<AxisMove>) =>
  editArea(target, options.at, (tx, { bounds, grid, table }) => {
    const { min, size } = AXES[axis];
    const { from = bounds[min], to: asked } = options;
    const steps = { next: from + 1, previous: from - 1 };
    const index = typeof asked === 'number' ? asked : steps[asked];
    const to = index > from ? index + 1 : index;
    const isInside = [from, index].every((at) => at >= 0 && at < grid[size]);
    if (!isInside || index === from) return false;
    if (isHeld(grid, axis, [from, from + 1, to])) return false;
    grid.plan(axis, 'move', from, 1, to).apply(tx);
    editWidths(tx, table, axis, (widths) =>
      widths.splice(index, 0, ...widths.splice(from, 1))
    );
    return true;
  });
/** Moves a table column to an adjacent or explicit destination index in `target`. */
export const tableMoveColumn: AxisMove = (...options) =>
  moveAxis('column', ...options);
/** Moves a table row to an adjacent or explicit destination index in `target`. */
export const tableMoveRow: AxisMove = (...options) =>
  moveAxis('row', ...options);
const canMove = (move: AxisMove, ...[editor, options]: Parameters<CanMove>) =>
  !editor.readOnly &&
  editor.can((tx) => {
    if (!move(tx, options)) tx.refuse('table-cannot-move');
  });
/** Returns whether the targeted table column can be moved in `editor`. */
export const tableCanMoveColumn: CanMove = (...options) =>
  canMove(tableMoveColumn, ...options);
/** Returns whether the targeted table row can be moved in `editor`. */
export const tableCanMoveRow: CanMove = (...options) =>
  canMove(tableMoveRow, ...options);
const duplicateAxis = (
  axis: Axis,
  ...[target, options = {}]: Parameters<AxisCopy>
) =>
  editArea(target, options.at, (tx, { bounds, grid, table }) => {
    const { max, min, size } = AXES[axis];
    const { index: first = bounds[min] } = options;
    const last = options.index ?? bounds[max];
    if (first < 0 || last >= grid[size]) return false;
    if (isHeld(grid, axis, [first, last + 1])) return false;
    if (axis === 'row') {
      const row = rowAt(tx, table, last);
      const copied = table.node.children.slice(first, last + 1);
      if (row) insertAfter(tx, row, withoutIds(copied));
      return !!row;
    }
    for (const row of range(0, grid.rows - 1).reverse()) {
      const slots = slotsOfRow(grid, row, { maxCol: last, minCol: first });
      const own = blocksOf(tx, slots);
      const end = own.at(-1);
      if (end) insertAfter(tx, end, withoutIds(own.map(({ node }) => node)));
    }
    editWidths(tx, table, axis, (widths) =>
      widths.splice(last + 1, 0, ...widths.slice(first, last + 1))
    );
    return true;
  });
/** Duplicates the targeted table column in `target`. */
export const tableDuplicateColumn: AxisCopy = (...options) =>
  duplicateAxis('column', ...options);
/** Duplicates the targeted table row in `target`. */
export const tableDuplicateRow: AxisCopy = (...options) =>
  duplicateAxis('row', ...options);
/** Sorts sortable table rows by column index and direction in `target`. */
export const tableSortColumn: TableEdit<TableSortOptions> = (
  target,
  options = {}
) =>
  edit(target, (tx) => {
    const sortable = sortableRows(tx, options);
    if (!sortable) return false;
    const { body, header, table } = sortable;
    const order = options.direction === 'desc' ? -1 : 1;
    const opts = { numeric: true };
    body.sort((a, b) => a.text.localeCompare(b.text, undefined, opts) * order);
    const rows = [...header, ...body.map(({ row }) => row)];
    replace(tx, table.start, table.end, table.root, withoutIds(rows));
    return true;
  });
/** Merges the selected or targeted rectangular range of table cells in `target`. */
export const tableMerge: TableEdit<
  Omit<TableSelectOptions, 'colIndex' | 'rowIndex' | 'scope'>
> = (target, options = {}) =>
  editArea(target, options.at, (tx, { bounds, grid, table }) => {
    const { maxCol, maxRow, minCol, minRow } = growBounds(grid, {
      maxCol: clamp(options.endCol ?? bounds.maxCol, grid.columns - 1),
      maxRow: clamp(options.endRow ?? bounds.maxRow, grid.rows - 1),
      minCol: Math.max(0, options.startCol ?? bounds.minCol),
      minRow: Math.max(0, options.startRow ?? bounds.minRow),
    });
    const first = grid.cell(minRow, minCol)?.key;
    const last = grid.cell(maxRow, maxCol)?.key;
    if (!first || !last || first === last) return false;
    grid.merge(first, last).apply(tx);
    select(tx, { anchor: first, focus: first, kind: 'grid', table: table.key });
    return true;
  });
/** Splits a spanned table cell or subdivides a cell into `rows x columns` in `target`. */
export const tableSplit: TableEdit<
  Partial<Record<'colIndex' | 'columns' | 'rowIndex' | 'rows', number>>
> = (target, options = {}) =>
  editArea(target, options.at, (tx, area) => {
    const { grid, rowType, table } = area;
    const { colIndex, columns = 1, rowIndex, rows = 1 } = options;
    const isNamed = rowIndex !== undefined && colIndex !== undefined;
    const slot = isNamed
      ? slotOf(grid.cell(rowIndex, colIndex))
      : findSlot(grid, area.anchor);
    if (!slot) return false;
    const moreCols = Math.max(0, Math.trunc(columns) - slot.colSpan);
    const moreRows = Math.max(0, Math.trunc(rows) - slot.rowSpan);
    const isOne = isNamed || columns >= 2 || rows >= 2;
    const parts = (isOne ? [slot] : area.slots).filter(
      (each) => moreCols || moreRows || isMerged(each)
    );
    for (const { row, rowSpan } of parts) {
      const held = table.node.children.slice(row, row + rowSpan);
      if (held.some(({ locked }) => locked)) tx.refuse('locked');
    }
    // The cell takes the places of its parts first, and its neighbours make room. Then it splits as a merged one.
    const bottom = slot.row + slot.rowSpan - 1;
    const right = slot.col + slot.colSpan - 1;
    const grow = (axis: Axis, line: number, more: number) => {
      const { max, min, span } = AXES[axis];
      const lower = span.toLowerCase();
      for (const each of slotsIn(grid, { [max]: line, [min]: line })) {
        setProps(tx, each.key, { [lower]: null, [span]: each[span] + more });
      }
    };
    if (moreCols) {
      grow('column', right, moreCols);
      editWidths(tx, table, 'column', (widths) => {
        const own = widths.slice(slot.col, right + 1);
        const count = own.length && own.length + moreCols;
        const each = Math.max(1, Math.round(sum(own) / count));
        const width = own.every(Boolean) ? each : null;
        widths.splice(slot.col, own.length, ...repeat(count, width));
      });
    }
    if (moreRows) {
      grow('row', bottom, moreRows);
      const live = elementOf(tx, table.key);
      const last = live && rowAt(tx, live, bottom);
      const row = { children: [], type: rowType };
      if (last) insertAfter(tx, last, repeat(moreRows, row));
    }
    for (const { key } of parts) {
      openTableGrid(tx, table.key)?.split(key).apply(tx);
    }
    return parts.length > 0;
  });
function insertTable(tx: Transaction, place: Point, input: InsertTableInput) {
  const { colCount, header, rowCount } = input;
  const { cols = colCount, rows = rowCount } = input;
  const { nodes } = tx.state.schema;
  const rowType = 'tableRow' in nodes || !('tr' in nodes) ? 'tableRow' : 'tr';
  insertBlocks(tx, [createTableNode(rows, cols, { header, rowType })], place);
}
/** Inserts a new table block at the selection or placement options in `target`. */
export const tableInsert = (
  target: Target,
  input: InsertTableInput = {},
  { at, nextBlock, select: isSelected }: InsertTableOptions = {}
): boolean =>
  edit(target, (tx) => {
    const block = blockOf(tx, typeof at === 'string' ? at : at?.focus);
    const beside = nextBlock === false ? block?.at : block && block.end + 1;
    const place = point(beside ?? tx.state.doc.size(), block?.root);
    insertTable(tx, place, input);
    if (isSelected) caretInto(tx, place.pos + 1, place.root, 1);
    return true;
  });
/** Inserts or upserts a table block at the selection or placement options in `target`. */
export const tableUpsert: typeof tableInsert = (...input) =>
  tableInsert(...input);
/** Inserts a new table block at a point or end of document with `rows` by `cols` dimensions. */
export const tableInsertTable = (
  target: Target,
  atPos: number,
  rows?: number,
  cols?: number
): boolean =>
  Number.isSafeInteger(atPos) &&
  atPos >= 0 &&
  edit(target, (tx) => {
    const place = point(Math.min(atPos, tx.state.doc.size()));
    insertTable(tx, place, { cols, rows });
    return true;
  });
/** Removes the targeted or active table block in `target`. */
export const tableRemove: TableEdit = (target, options) =>
  editTable(target, options?.at, (tx, { key }) => {
    removeNode(tx, key);
    return true;
  });
/** Sets a rectangular cell, row, column, or whole-table selection in `target`. */
export const tableSelect: TableEdit<TableSelectOptions> = (
  target,
  options = {}
) =>
  editTable(target, options.at, (tx, { key }) => {
    const grid = openTableGrid(tx, key);
    if (!grid) return false;
    const { colIndex, rowIndex, scope } = options;
    const { startCol = colIndex, startRow = rowIndex } = options;
    const { endCol = colIndex, endRow = rowIndex } = options;
    const isWide = scope === 'table' || scope === 'row';
    const isTall = scope === 'table' || scope === 'column';
    const [lastRow, lastCol] = [grid.rows - 1, grid.columns - 1];
    const first = grid.cell(
      isTall ? 0 : clamp(startRow ?? 0, lastRow),
      isWide ? 0 : clamp(startCol ?? 0, lastCol)
    );
    const last = grid.cell(
      isTall ? lastRow : clamp(endRow ?? lastRow, lastRow),
      isWide ? lastCol : clamp(endCol ?? lastCol, lastCol)
    );
    if (!first || !last) return false;
    const [anchor, focus] = [first.key, last.key];
    select(tx, { anchor, focus, kind: 'grid', table: key });
    return true;
  });
/** Distributes table columns to equal widths across `width` or clears explicit widths in `target`. */
export const tableDistributeColumns: TableEdit<{ width?: number | null }> = (
  target,
  { at, width } = {}
) =>
  editTable(target, at, (tx, { key, node }) => {
    if (width === null) {
      setProps(tx, key, { colSizes: null, columnWidths: null });
      return true;
    }
    const editor = editorOf(tx);
    const config = resolveTableConfig(editor);
    const widths = tableWidths(node, config);
    const { length } = widths;
    if (!length) return false;
    const least = Math.ceil(config.minColumnWidth ?? 48) * length;
    const now = measureTableWidths(editor, key, length) ?? widths;
    const total = Math.max(Math.round(width ?? sum(now)), least);
    const each = Math.floor(total / length);
    const equal = widths.map((_, i) => (i < total % length ? each + 1 : each));
    setProps(tx, key, widthProps(node, equal));
    return true;
  });
/** Applies a column width or row height resize update to a table in `target`. */
export const tableResize: TableEdit<TableResize> = (target, input) =>
  editTable(target, input.at, (tx, table) => {
    if (input.rowIndex !== undefined) {
      const row = rowAt(tx, table, input.rowIndex);
      const height = Math.max(1, Math.round(input.height));
      if (row) setProps(tx, row.key, { height });
      return !!row;
    }
    const config = resolveTableConfig(editorOf(tx));
    const { minColumnWidth = 48 } = config;
    const widths = tableWidths(table.node, config);
    for (const { colIndex, width } of input.columns) {
      if (!(colIndex in widths)) continue;
      widths[colIndex] = Math.max(minColumnWidth, Math.round(width));
    }
    setProps(tx, table.key, widthProps(table.node, widths));
    return true;
  });
/** Updates table presentation properties (borderStyle, density, layout, striped, sticky) in `target`. */
export const tableSetStyle: TableEdit<TableSetStyleOptions> = (
  target,
  { at, ...style } = {}
) =>
  editTable(target, at, (tx, { key }) => {
    const given = Object.entries(style).filter(([, v]) => v !== undefined);
    if (given.length) setProps(tx, key, Object.fromEntries(given));
    return given.length > 0;
  });
/** Clears the content of selected or targeted table cells in `target`. */
export const tableClearCells: TableEdit = (target, options) =>
  editArea(target, options?.at, (tx, { slots }) => {
    const empty = createEmptyCell().children;
    const cells = blocksOf(tx, slots).sort((a, b) => b.at - a.at);
    for (const c of cells) replace(tx, c.start, c.end, c.root, empty);
    return true;
  });
/** Sets or clears background color on targeted table cells in `target`. */
export const tableSetCellBackground: TableEdit<{ color: string | null }> = (
  target,
  { at, color }
) => editCells(target, at, { background: color, backgroundColor: color });
/** Sets or clears vertical alignment on targeted table cells in `target`. */
export const tableSetCellVerticalAlign: TableEdit<{
  verticalAlign: TableCellVerticalAlign | null;
}> = (target, { at, verticalAlign }) =>
  editCells(target, at, { verticalAlign });
/** Toggles header flag on targeted table row, column, or cell scope in `target`. */
export const tableToggleHeader: TableEdit<
  HeaderOptions & { header?: boolean }
> = (target, options) =>
  edit(target, (tx) => {
    const cells = headerCells(tx, options);
    const isOn = cells.every(({ node }) => node.header === true);
    setEach(tx, cells, { header: (options?.header ?? !isOn) || null });
    return cells.length > 0;
  });
const LOCKS = {
  all: 'borderNoneLocked',
  bottom: 'borderBottomLocked',
  left: 'borderLeftLocked',
  outer: 'borderOuterLocked',
  right: 'borderRightLocked',
  top: 'borderTopLocked',
} as const;
/** Writes border styling onto targeted table cells in `target`. */
export const tableSetBorders: TableEdit<BorderOptions> = (
  target,
  { at, border, value }
) =>
  editArea(target, at, (tx, { bounds, slots }) => {
    if (tableLockState(tx, { at })[LOCKS[border]]) tx.refuse('locked');
    for (const { col, colSpan, key, row, rowSpan } of slots) {
      const isOuter = {
        bottom: row + rowSpan - 1 === bounds.maxRow,
        left: col === bounds.minCol,
        right: col + colSpan - 1 === bounds.maxCol,
        top: row === bounds.minRow,
      };
      const sides = Object.entries(isOuter).flatMap(([side, is]) =>
        side === border || border === 'all' || (border === 'outer' && is)
          ? [[side, value]]
          : []
      );
      const own = elementOf(tx, key)?.node.borders as object | undefined;
      setProps(tx, key, { borders: { ...own, ...Object.fromEntries(sides) } });
    }
    return true;
  });
/** Toggles visibility of a border edge or group on targeted table cells in `target`. */
export const tableToggleBorders: TableEdit<{
  border: keyof TableBorderStates;
}> = (target, { at, border }) =>
  edit(target, (tx) => {
    const states = tableBorders(tx, { at });
    if (!states) return false;
    const isNone = border === 'none';
    const isShown = (states[border] === true) === isNone;
    const value = { style: isShown ? 'solid' : 'none', width: isShown ? 1 : 0 };
    return tableSetBorders(tx, { at, border: isNone ? 'all' : border, value });
  });
/** Binds row, column, and cell commands to the current transaction. */
export function tableCommands(tx: Transaction) {
  const bind =
    <Options extends unknown[]>(
      run: (target: Transaction, ...options: Options) => boolean
    ) =>
    (...options: Options) =>
      run(tx, ...options);
  return {
    deleteColumn: bind(tableRemoveColumn),
    deleteRow: bind(tableRemoveRow),
    insertColumn: bind(tableInsertColumn),
    insertRow: bind(tableInsertRow),
    removeColumn: bind(tableRemoveColumn),
    removeRow: bind(tableRemoveRow),
    resize: bind(tableResize),
    setCellBackground: bind(tableSetCellBackground),
  };
}
/** Adds the table command domain marker plugin. */
export const TableTx =
  /*#__PURE__*/
  definePlugin({ build: () => [], key: '__tableTx' });
