import {
  type Block,
  chainAt,
  type Doc,
  type Editor,
  type ElementNode,
  elementOf,
  findAbove,
  getPluginStore,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  point,
  rangeOf,
  type Reader,
  type Selection,
  type Span,
  stateOf,
  textOf,
  type Transaction,
  type UpdateMeta,
  widthOf,
} from '../../core';
import { type Grid, readGrid } from '../../kernel/model';
import {
  boundsOf,
  findSlot,
  growBounds,
  isMerged,
  outline,
  slotsAcross,
  slotsIn,
  slotsOfRow,
  type TableCellSlot,
  type TableSelectionBounds,
} from '../../kernel/model/table';
import {
  CELL_TYPES,
  countTableLeadingHeaderRows,
  createEmptyCell,
  isCellElement,
  readStoredTableWidths,
  TableMap,
} from './table-map';
import type {
  BorderDirection,
  HeaderOptions,
  TableBorderState,
  TableBorderStates,
  TableCellBorder,
  TableCellElement,
  TableCellInfo,
  TableElement,
  TablePluginOptions,
  TableResize,
  TableResizeTarget,
  TableSelection,
  TableSortOptions,
  TableTargetOptions,
} from './types';

export { findSlot, slotsIn, slotsOfRow };
type BlockOf<T extends ElementNode> = Block & Readonly<{ node: T }>;
type Place = NodeKey | Span;

interface OpenTable {
  readonly cellType: 'tableCell' | 'td';
  readonly grid: Grid;
  readonly rowType: 'tableRow' | 'tr';
}
function readTable(reader: Reader, key: NodeKey): OpenTable | null {
  const at = elementOf(reader, key);
  const row = at && chainAt(reader, point(at.start + 1, at.root)).at(-1)?.node;
  const isOld = row?.type === 'tr';
  const isTd = isOld && !row.children.some((c) => c.type === 'tableCell');
  const cellType = isTd ? 'td' : 'tableCell';
  const rowType = isOld ? 'tr' : 'tableRow';
  const empty = createEmptyCell('', cellType);
  const roles = { cells: CELL_TYPES, empty: () => empty, row: rowType };
  try {
    const grid = readGrid(stateOf(reader).doc, key, roles);
    return { cellType, grid, rowType };
  } catch {
    // It has something else than rows of cells in it.
    return null;
  }
}
const tables = new WeakMap<Doc, Map<NodeKey, OpenTable | null>>();
/** The grid of a table and what it is made of. Each state of the document reads it once. */
function openTable(reader: Reader, key: NodeKey): OpenTable | null {
  const { doc } = stateOf(reader);
  let known = tables.get(doc);
  if (!known) tables.set(doc, (known = new Map()));
  let table = known.get(key);
  if (table === undefined) known.set(key, (table = readTable(reader, key)));
  return table;
}
/** Opens the live kernel `Grid` of a table in the current state. */
export const openTableGrid = (reader: Reader, tableKey: NodeKey): Grid | null =>
  openTable(reader, tableKey)?.grid ?? null;
/** The elements of cells with their places in the document. */
export const blocksOf = (reader: Reader, slots: readonly TableCellSlot[]) =>
  slots.flatMap(
    ({ key }) =>
      (elementOf(reader, key) as BlockOf<TableCellElement> | null) ?? []
  );
const isSelection = (at: unknown): at is Selection =>
  typeof at === 'object' && !!at && 'kind' in at;
type At = Selection | Place | null;
/** The nearest element of a kind around a place, or around what is selected. */
function above<T extends ElementNode>(
  reader: Reader,
  at: At | undefined,
  match: string | ((node: ElementNode) => boolean)
): BlockOf<T> | null {
  let place = at ?? stateOf(reader).selection;
  if (isSelection(place)) {
    if (place.kind === 'grid') place = place.anchor;
    else place = place.kind === 'node' ? place.keys[0] : rangeOf(place);
  }
  const block = typeof place === 'string' ? elementOf(reader, place) : null;
  const text = typeof place === 'string' ? null : place;
  const from = block ? point(block.start, block.root) : text?.anchor;
  return from ? (findAbove(reader, match, from) as BlockOf<T> | null) : null;
}
/** The nearest table around a place, or around the selection. */
export const resolveTableBlock = (reader: Reader, at?: At) =>
  above<TableElement>(reader, at, 'table');
/** The nearest cell around a place, or around the selection. */
export const resolveCellBlock = (reader: Reader, at?: At) =>
  above<TableCellElement>(reader, at, isCellElement);
/** A row of a table with its place. */
export function rowAt(
  reader: Reader,
  { node, root, start }: Block,
  index: number
): Block | null {
  if (!node.children[index]) return null;
  const at = node.children
    .slice(0, index)
    .reduce((pos, row) => pos + widthOf(stateOf(reader), row), start);
  return chainAt(reader, point(at + 1, root)).at(-1) ?? null;
}
/** What a selection or a place covers in a table. */
export interface TableArea extends OpenTable {
  readonly anchor: NodeKey;
  readonly bounds: TableSelectionBounds;
  readonly focus: NodeKey;
  readonly rectangular: boolean;
  /** Its cells. An edit of a row or a column has no need of them. */
  readonly slots: readonly TableCellSlot[];
  readonly table: BlockOf<TableElement>;
}
/** Reads what a selection, an element or a range covers in a table. Without any it is the selection of the document. */
export function areaAt(reader: Reader, at?: At): TableArea | null {
  const target = at ?? stateOf(reader).selection;
  const selection = isSelection(target) ? target : null;
  const table = resolveTableBlock(reader, target);
  const open = table && openTable(reader, table.key);
  if (!open) return null;
  const { grid } = open;
  const picked = selection?.kind === 'node' ? selection.keys : null;
  const range = rangeOf(selection);
  const keys = range
    ? [range.anchor, range.focus].map(
        (end) => resolveCellBlock(reader, { anchor: end, focus: end })?.key
      )
    : selection?.kind === 'grid'
      ? [selection.anchor, selection.focus]
      : (picked ?? [resolveCellBlock(reader, target)?.key]);
  const named = keys.flatMap((key) => (key && findSlot(grid, key)) || []);
  // A node that is no cell of the table is a place.
  if (picked && !named.length) return areaAt(reader, picked[0]);
  if (selection && !picked && named.length < 2) return null;
  // A place outside its cells stands for the whole table.
  const corners = named.length ? named : outline(grid);
  const [first, last] = [corners[0], corners.at(-1)];
  if (!first || !last) return null;
  const covered = boundsOf(corners);
  const bounds = picked ? covered : growBounds(grid, covered);
  const rectangular =
    !picked || slotsIn(grid, bounds).every(({ key }) => picked.includes(key));
  let slots: readonly TableCellSlot[] | undefined;
  return {
    ...open,
    anchor: first.key,
    bounds,
    focus: last.key,
    rectangular,
    get slots() {
      return (slots ??= rectangular ? slotsIn(grid, bounds) : named);
    },
    table,
  };
}

/** Runs an edit in the transaction that it gets, or in one of its own. */
export function edit(
  target: Editor | Transaction,
  run: (tx: Transaction) => boolean,
  meta?: UpdateMeta
): boolean {
  if ('step' in target) return run(target);
  let isDone = false;
  const receipt = target.update((tx) => {
    isDone = run(tx);
  }, meta);
  return receipt !== null && isDone;
}
type Target = Editor | Transaction;
/** Runs an edit of what a place or the selection covers in a table. It did nothing when it returns false. */
export const editArea = (
  target: Target,
  at: Place | undefined,
  run: (tx: Transaction, area: TableArea) => boolean
): boolean =>
  edit(target, (tx) => {
    const area = areaAt(tx, at);
    return !!area && run(tx, area);
  });
/** Runs an edit of the table around a place or the selection. It did nothing when it returns false. */
export const editTable = (
  target: Target,
  at: Place | undefined,
  run: (tx: Transaction, table: TableArea['table']) => boolean
): boolean =>
  edit(target, (tx) => {
    const table = resolveTableBlock(tx, at);
    return !!table && run(tx, table);
  });
/** The rows after the header with the text to sort them by, or null when a span or too few rows are in the way. */
export function sortableRows(
  reader: Reader,
  { at, colIndex = 0 }: TableSortOptions
) {
  const table = resolveTableBlock(reader, at);
  const grid = table && openTableGrid(reader, table.key);
  if (!grid || colIndex < 0 || colIndex >= grid.columns) return null;
  const first = countTableLeadingHeaderRows(table.node);
  const isHeld = slotsIn(grid, { minRow: first }).some((s) => s.rowSpan > 1);
  if (grid.rows - first <= 1 || isHeld) return null;
  const body = table.node.children.slice(first).map((row, i) => {
    const cell = grid.cell(first + i, colIndex);
    return { row, text: cell ? textOf(reader, cell.key).trim() : '' };
  });
  return { body, header: table.node.children.slice(0, first), table };
}
/** The cells that an option for headers names: the targeted ones, or all in their rows or columns. */
export function headerCells(reader: Reader, options: HeaderOptions = {}) {
  const { at, colIndex, rowIndex, scope = 'row' } = options;
  const area = areaAt(reader, at);
  if (!area) return [];
  if (scope === 'cell') return blocksOf(reader, area.slots);
  const { maxCol, maxRow, minCol, minRow } = area.bounds;
  const bounds =
    scope === 'column'
      ? { maxCol: colIndex ?? maxCol, minCol: colIndex ?? minCol }
      : { maxRow: rowIndex ?? maxRow, minRow: rowIndex ?? minRow };
  return blocksOf(reader, slotsIn(area.grid, bounds));
}
export const isWidth = (value: unknown): value is number =>
  Number.isFinite(value) && Number(value) > 0;
export const sum = (values: ReadonlyArray<number | null>): number =>
  values.reduce<number>((total, value) => total + Number(value), 0);
/** The width of each column. The stored ones count when every column has one. */
export function tableWidths(
  table: ElementNode,
  { defaultTableWidth, minColumnWidth = 48 }: TablePluginOptions = {}
): number[] {
  const { width: length } = TableMap.get(table);
  if (length <= 0) return [];
  const stored = readStoredTableWidths(table);
  const own = stored?.length === length ? stored : [];
  const each = defaultTableWidth ? Math.floor(defaultTableWidth / length) : 120;
  return Array.from({ length }, (_, i) =>
    Math.max(minColumnWidth, Number(own[i]) > 0 ? Number(own[i]) : each)
  );
}

/** Resolves effective table plugin options for `editor`. */
export const resolveTableConfig = (
  editor: Editor,
  override?: TablePluginOptions
): TablePluginOptions => override ?? getPluginStore(editor, 'table').get();

/** Resolves the active or targeted multi-cell table selection in `editor`. */
export function tableSelection(
  editor: Editor,
  options?: Readonly<{ at?: Selection | NodeKey | Span }>
): TableSelection | null {
  const area = areaAt(editor, options?.at);
  if (!area) return null;
  const { anchor, bounds, focus, rectangular, slots } = area;
  const { key, node, root } = area.table;
  return {
    anchor,
    bounds,
    cells: blocksOf(editor, slots).map((cell) => [cell.node, cell.key]),
    focus,
    rectangular,
    ...(root && { root }),
    table: [node, key],
    tableKey: key,
  };
}
/** Returns whether the current multi-cell selection in `editor` can be merged. */
export function tableCanMerge(editor: Editor): boolean {
  const area = editor.readOnly ? null : areaAt(editor);
  return !!area?.rectangular && area.slots.length > 1;
}
/** Returns whether the targeted table cell or selection in `editor` can be split. */
export function tableCanSplit(
  editor: Editor,
  options: TableTargetOptions &
    Readonly<{ columns?: number; rows?: number }> = {}
): boolean {
  const { at, columns, rows } = options;
  const isLocked =
    editor.readOnly ||
    resolveTableConfig(editor).allowCellSpanEditing === false;
  const { slots = [] } = (!isLocked && areaAt(editor, at)) || {};
  return columns === undefined && rows === undefined
    ? slots.some(isMerged)
    : slots.length === 1 && Math.max(columns ?? 1, rows ?? 1) > 1;
}
/** Returns whether the targeted column in `editor` can be sorted. */
export const tableCanSortColumn = (
  editor: Editor,
  options: TableSortOptions
): boolean => !!sortableRows(editor, options);

/** Reads header status (`true`, `false`, `'mixed'`, or `null`) for the targeted table scope in `editor`. */
export function tableHeader(
  editor: Editor,
  options?: HeaderOptions
): boolean | 'mixed' | null {
  const cells = headerCells(editor, options);
  const states = new Set(cells.map(({ node }) => node.header === true));
  return states.size > 1 ? 'mixed' : ([...states][0] ?? null);
}
const BORDER = { color: 'currentColor', style: 'solid', width: 1 };
const resolveBorder = (own?: TableCellBorder) => ({ ...BORDER, ...own });
/** Reads grid coordinates, spans, borders, and size info for a table cell in `editor`. */
export function tableCell(
  editor: Editor,
  target?: NodeKey | Span
): TableCellInfo | null {
  const cell = resolveCellBlock(editor, target);
  const area = cell && areaAt(editor, cell.key);
  const slot = area?.slots[0];
  if (!cell || !slot) return null;
  const { key: _, ...place } = slot;
  const { col, colSpan, row } = place;
  const { bottom, left, right, top } = cell.node.borders ?? {};
  const { height, size } = area.table.node.children[row] as ElementNode;
  const minHeight = typeof height === 'number' ? height : size;
  const widths = tableWidths(area.table.node).slice(col, col + colSpan);
  return {
    ...place,
    borders: {
      bottom: resolveBorder(bottom),
      ...((!col || left) && { left: resolveBorder(left) }),
      right: resolveBorder(right),
      ...((!row || top) && { top: resolveBorder(top) }),
    },
    entry: [cell.node, cell.key],
    ...(cell.root && { root: cell.root }),
    size: {
      ...(typeof minHeight === 'number' && { minHeight }),
      width: sum(widths),
    },
  };
}
/** Reads resolved border visibility states across the targeted table selection in `editor`. */
export function tableBorders(
  editor: Reader,
  options?: TableTargetOptions
): TableBorderStates | null {
  const area = areaAt(editor, options?.at);
  if (!area) return null;
  const cells = blocksOf(editor, area.slots);
  const merge = (states: readonly TableBorderState[]): TableBorderState =>
    states.every((state) => state === states[0]) ? states[0] : 'mixed';
  const shown = (side: BorderDirection) =>
    merge(
      cells.map(({ node }) => {
        const { style, width = 1 } = node.borders?.[side] ?? {};
        return width > 0 && style !== 'none';
      })
    );
  const sides = {
    bottom: shown('bottom'),
    left: shown('left'),
    right: shown('right'),
    top: shown('top'),
  };
  const outer = merge(Object.values(sides));
  return { ...sides, none: outer === 'mixed' ? outer : !outer, outer };
}
const holdsLock = (node?: NodeJSON): boolean =>
  isElementNode(node) && (!!node.locked || node.children.some(holdsLock));
/** What the locks in a table keep an edit of an area from. Without an area nothing is locked. */
function readLocks(reader?: Reader, area?: TableArea) {
  const { maxCol = 0, maxRow = 0, minCol = 0, minRow = 0 } = area?.bounds ?? {};
  const { slots = [], table } = area ?? {};
  const tableLocked = !!table?.node.locked;
  const rows = (table?.node.children ?? []).map(
    (row) => tableLocked || (isElementNode(row) && !!row.locked)
  );
  const cellOf = ({ key }: TableCellSlot) =>
    reader && elementOf(reader, key)?.node;
  const isLocked = (slot: TableCellSlot): boolean =>
    !!cellOf(slot)?.locked ||
    rows.slice(slot.row, slot.row + slot.rowSpan).includes(true);
  const isHeld = (slot: TableCellSlot) =>
    isLocked(slot) || holdsLock(cellOf(slot));
  const has = (part: Partial<TableSelectionBounds>, test = isLocked) =>
    !!area && slotsIn(area.grid, part).some(test);
  const crosses = (axis: 'column' | 'row', line: number) =>
    !!area && slotsAcross(area.grid, axis, line).some(isLocked);

  const ownColumns = { maxCol, minCol };
  const ownRows = { maxRow, minRow };
  const isAnyRow = rows.includes(true);
  const isOwnRow = rows.slice(minRow, maxRow + 1).includes(true);
  const cellFormatLocked = slots.some(
    (slot) => rows[slot.row] || cellOf(slot)?.locked
  );
  // A border belongs to the cells on both sides of it.
  const inRow = (row: number) => ({ ...ownColumns, maxRow: row, minRow: row });
  const inColumn = (col: number) => ({ ...ownRows, maxCol: col, minCol: col });
  const sides = {
    borderBottomLocked: cellFormatLocked || has(inRow(maxRow + 1)),
    borderLeftLocked: cellFormatLocked || has(inColumn(minCol - 1)),
    borderRightLocked: cellFormatLocked || has(inColumn(maxCol + 1)),
    borderTopLocked: cellFormatLocked || has(inRow(minRow - 1)),
  };
  const columns = {
    columnInsertAfterLocked: isAnyRow || crosses('column', maxCol + 1),
    columnInsertBeforeLocked: isAnyRow || crosses('column', minCol),
  };
  const borderOuterLocked = Object.values(sides).includes(true);
  return Object.freeze({
    ...sides,
    ...columns,
    borderNoneLocked: borderOuterLocked,
    borderOuterLocked,
    cellFormatLocked,
    columnDeleteLocked: isAnyRow || has(ownColumns, isHeld),
    columnInsertLocked: Object.values(columns).includes(true),
    rowDeleteLocked: isOwnRow || has(ownRows, isHeld),
    rowInsertAfterLocked: tableLocked || crosses('row', maxRow + 1),
    rowInsertBeforeLocked: tableLocked || crosses('row', minRow),
    selectionContentLocked:
      cellFormatLocked || slots.some((slot) => holdsLock(cellOf(slot))),
    sortLocked: !!area,
    splitCellColumnsLocked: cellFormatLocked || isAnyRow || has(ownColumns),
    splitCellRowsLocked: cellFormatLocked || isOwnRow || has(ownRows),
    tableContainsLocked: !!area,
    tableLocked,
    unmergeLocked: cellFormatLocked || slots.some(isLocked),
  });
}
/** Granular lock flags governing which table mutations are blocked. */
export type TableLockState = ReturnType<typeof readLocks>;
/** Frozen TableLockState instance with all lock flags set to false. */
export const UNLOCKED_TABLE_LOCK_STATE: TableLockState =
  /*#__PURE__*/
  readLocks();
/** Computes granular lock flags governing allowed table edits in `editor`. */
export function tableLockState(
  editor: Reader,
  options?: TableTargetOptions
): TableLockState {
  const area = areaAt(editor, options?.at);
  return area && holdsLock(area.table.node)
    ? readLocks(editor, area)
    : UNLOCKED_TABLE_LOCK_STATE;
}

/** Resolves effective pixel column widths for `table` using `editor`'s table configuration. */
export const tableColumnWidths = (
  editor: Editor,
  table: TableElement
): number[] => tableWidths(table, resolveTableConfig(editor));
/** Returns the cached `TableMap` grid index for `table`. */
export const tableGetMap = (_editor: Editor, table: ElementNode): TableMap =>
  TableMap.get(table);
function check(isValid: boolean, message: string): void {
  if (!isValid) throw new RangeError(message);
}
const checkDelta = (delta: number) =>
  check(Number.isFinite(delta), 'The change of a size must be finite.');
/** Creates a pure delta-to-resize calculator for dragging a table column or row handle in `editor`. */
export function tableCreateResize(
  editor: Editor,
  table: TableElement,
  target: TableResizeTarget
): (delta: number) => TableResize {
  if (target.rowIndex !== undefined) {
    const { height, rowIndex } = target;
    const isRow = rowIndex in table.children && isWidth(height);
    check(isRow, 'Expected a row of the table and its height.');
    return (delta) => {
      checkDelta(delta);
      return { height: Math.max(1, height + delta), rowIndex };
    };
  }
  const config = resolveTableConfig(editor);
  const { minColumnWidth: min = 48 } = config;
  const { colIndex, widths = tableWidths(table, config) } = target;
  const isFull = widths.length === TableMap.get(table).width;
  check(
    isFull && colIndex in widths && widths.every(isWidth),
    'Expected a column of the table and a width for each of them.'
  );
  const stored = readStoredTableWidths(table);
  const sized = widths.map((width, i) => ({ colIndex: i, width }));
  const [own, next, ...after] = sized.slice(colIndex);
  // The page can show other widths than the stored ones, and keeps them.
  const others = target.widths
    ? [...sized.slice(0, colIndex), ...after].filter(
        ({ colIndex: i, width }) => stored?.[i] !== width
      )
    : [];
  const least = Math.min(min - own.width, 0);
  const most = next ? Math.max(0, next.width - min) : Infinity;
  return (delta) => {
    checkDelta(delta);
    const move = Math.max(least, Math.min(delta, most));
    const sizedOwn = { colIndex, width: own.width + move };
    const beside = next ? [{ ...next, width: next.width - move }] : [];
    return { columns: [sizedOwn, ...beside, ...others] };
  };
}
