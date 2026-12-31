/** The keyboard and the selection of a table on the screen. */
import type { CellValue, RecordOp, RecordRow, RowId } from './contract';
import { same, titleOf, writeOps } from './operations';
import { type DatabaseProperties, TITLE_ID } from './schema';

/** What is on the screen. `limit` is how many of the rows are drawn. */
export interface GridShape {
  readonly columns: ReadonlyArray<Readonly<{ id: string; toggles: boolean }>>;
  readonly editable: boolean;
  readonly limit: number;
  readonly rowIds: readonly RowId[];
}
/** One cell. The row of the column headers is null. */
export interface GridCell {
  readonly columnId: string;
  readonly rowId: RowId | null;
}
/** Keyboard event fields inspected by grid navigation commands. */
export type GridKey = Readonly<
  Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'key' | 'metaKey' | 'shiftKey'>
>;
/** Selected range of cells or rows between an anchor and a focus cell. */
export interface GridRange {
  readonly anchor: GridCell;
  readonly focus: GridCell;
  /** Whether it takes whole rows. */
  readonly rows: boolean;
}
/** The places of a range, with both ends. */
export type GridBounds = Readonly<
  Record<'bottom' | 'left' | 'right' | 'top', number>
>;
/** Action resolved from a keyboard event on a table grid. */
export type GridCommand =
  | Readonly<{ type: 'move'; cell: GridCell; limit: number }>
  | Readonly<{ type: 'extend'; range: GridRange; limit: number }>
  | Readonly<{ type: 'select'; range: GridRange }>
  | Readonly<{ type: 'clear' | 'fill'; bounds: GridBounds }>
  | Readonly<{ type: 'copy'; bounds: GridBounds | null; cut: boolean }>
  /** Null keeps what the cell has, and a text replaces it. */
  | Readonly<{ type: 'edit'; text: string | null }>
  | Readonly<{ type: 'openMenu' | 'openRow' | 'toggle' }>
  | Readonly<{ type: 'leave'; to: 'block' | 'next' | 'previous' }>;
const PAGE_SIZE = 50;

const columnAt = ({ columns }: GridShape, { columnId }: GridCell) =>
  columns.findIndex(({ id }) => id === columnId);
const rowAt = ({ rowIds }: GridShape, { rowId }: GridCell) =>
  rowId === null ? -1 : rowIds.indexOf(rowId);
/** All columns between two rows. */
const across = (
  { columns }: GridShape,
  from: RowId | null,
  to: RowId | null,
  rows: boolean
): GridCommand => ({
  type: 'select',
  range: {
    anchor: { columnId: columns[0].id, rowId: from },
    focus: { columnId: (columns.at(-1) ?? columns[0]).id, rowId: to },
    rows,
  },
});

/** What a key does. Null leaves it to the browser. */
export function gridCommand(
  shape: GridShape,
  cell: GridCell,
  key: GridKey,
  range: GridRange | null = null
): GridCommand | null {
  // Autofill of a browser sends key events without a key.
  if (typeof key.key !== 'string') return null;
  const { columns, editable, rowIds } = shape;
  const { altKey, shiftKey } = key;
  const mod = key.metaKey || key.ctrlKey;
  const isArrow = key.key.startsWith('Arrow');
  if (isArrow && altKey) return null;
  if (isArrow && shiftKey) return extendRange(shape, cell, key, range);
  const drawn = Math.min(shape.limit, rowIds.length);
  const letter = mod && !shiftKey && !altKey ? key.key.toLowerCase() : null;
  if (letter === 'a') {
    return drawn ? across(shape, rowIds[0], rowIds[drawn - 1], false) : null;
  }

  let [column, row] = [columnAt(shape, cell), rowAt(shape, cell)];
  const isHeader = cell.rowId === null;
  if (column < 0 || (row < 0 && !isHeader)) return null;
  const here = { bottom: row, left: column, right: column, top: row };
  const bounds = rangeBounds(shape, range) ?? (isHeader ? null : here);
  if (letter === 'c' || letter === 'x') {
    const cut = letter === 'x' && bounds !== null && editable;
    return { type: 'copy', bounds, cut };
  }
  if (letter === 'd') {
    return bounds && editable ? { type: 'fill', bounds } : null;
  }

  let { limit } = shape;
  const last = columns.length - 1;
  switch (key.key) {
    case 'ArrowLeft': {
      column = mod ? 0 : Math.max(0, column - 1);
      break;
    }
    case 'ArrowRight': {
      column = mod ? last : Math.min(last, column + 1);
      break;
    }
    case 'ArrowUp': {
      row = mod ? -1 : Math.max(-1, row - 1);
      break;
    }
    case 'ArrowDown': {
      row = mod ? drawn - 1 : Math.min(rowIds.length - 1, row + 1);
      if (row >= limit) limit += PAGE_SIZE;
      break;
    }
    case 'Home':
    case 'End': {
      column = key.key === 'Home' ? 0 : last;
      break;
    }
    case 'Tab': {
      if (mod || altKey) return null;
      const next = column + (shiftKey ? -1 : 1);
      column = next < 0 ? last : next > last ? 0 : next;
      row += next < 0 ? -1 : next > last ? 1 : 0;
      if (row < -1) return { type: 'leave', to: 'previous' };
      if (row >= drawn) return { type: 'leave', to: 'next' };
      break;
    }
    case 'Backspace':
    case 'Delete': {
      return altKey || !bounds || !editable ? null : { type: 'clear', bounds };
    }
    case 'Escape': {
      if (isHeader || range?.rows) return { type: 'leave', to: 'block' };
      const { anchor, focus } = range ?? { anchor: cell, focus: cell };
      return across(shape, anchor.rowId, focus.rowId, true);
    }
    case 'Enter': {
      if (altKey || shiftKey) return null;
      if (mod) return isHeader ? null : { type: 'openRow' };
      if (!editable) return null;
      if (isHeader) return { type: 'openMenu' };
      return columns[column].toggles
        ? { type: 'toggle' }
        : { type: 'edit', text: null };
    }
    default: {
      // An input method says `Process` for its first key, and writes the text itself.
      const text = key.key === 'Process' ? '' : key.key;
      if (text.length > 1 || !editable || isHeader || mod) return null;
      if (columns[column].toggles) {
        return text === ' ' ? { type: 'toggle' } : null;
      }
      return { type: 'edit', text };
    }
  }
  const to = { columnId: columns[column].id, rowId: rowIds[row] ?? null };
  return { type: 'move', cell: to, limit };
}
function extendRange(
  shape: GridShape,
  cell: GridCell,
  key: GridKey,
  range: GridRange | null
): GridCommand | null {
  if (cell.rowId === null) return null;
  const { anchor, focus, rows } = range ?? {
    anchor: cell,
    focus: cell,
    rows: false,
  };
  const move = gridCommand(shape, focus, { ...key, shiftKey: false });
  if (move?.type !== 'move') return null;
  const to = {
    columnId: rows ? focus.columnId : move.cell.columnId,
    rowId: move.cell.rowId ?? shape.rowIds[0],
  };
  const { limit } = move;
  return { type: 'extend', range: { anchor, focus: to, rows }, limit };
}

/** Where the keyboard starts: at the cell from last time when it is still drawn, or else at the first one. */
export function startCell(
  shape: GridShape,
  remembered: GridCell | null
): GridCell {
  if (remembered && columnAt(shape, remembered) >= 0) {
    const row = rowAt(shape, remembered);
    const isDrawn = row >= 0 && row < shape.limit;
    if (remembered.rowId === null || isDrawn) return remembered;
  }
  return { columnId: shape.columns[0].id, rowId: shape.rowIds[0] ?? null };
}
/** The same cell after the table changed. In place of one that is gone, it takes the one that is there now. */
export function repairCell(
  before: GridShape,
  after: GridShape,
  cell: GridCell | null
): { cell: GridCell | null; limit: number } {
  let { limit } = after;
  if (!cell) return { cell, limit };
  const place = (at: number, length: number) =>
    Math.min(Math.max(at, 0), length - 1);
  let { columnId, rowId } = cell;
  if (columnAt(after, cell) < 0) {
    const at = place(columnAt(before, cell), after.columns.length);
    columnId = after.columns[at].id;
  }
  if (rowId !== null && rowAt(after, cell) < 0) {
    const at = place(rowAt(before, cell), after.rowIds.length);
    rowId = after.rowIds[at] ?? null;
  }
  const next = { columnId, rowId };
  const hidden = rowAt(after, next) + 1 - limit;
  if (hidden > 0) limit += Math.ceil(hidden / PAGE_SIZE) * PAGE_SIZE;
  return { cell: next, limit };
}
/** The places of a range, whichever way somebody drew it. Null when an end is gone. */
export function rangeBounds(
  shape: GridShape,
  range: GridRange | null
): GridBounds | null {
  if (!range) return null;
  const ends = [range.anchor, range.focus];
  const columns = ends.map((end) => columnAt(shape, end));
  const rows = ends.map((end) => rowAt(shape, end));
  if (Math.min(...columns, ...rows) < 0) return null;
  return {
    bottom: Math.max(...rows),
    left: range.rows ? 0 : Math.min(...columns),
    right: range.rows ? shape.columns.length - 1 : Math.max(...columns),
    top: Math.min(...rows),
  };
}
/** Repairs a grid selection range after rows or columns change. */
export function repairRange(
  before: GridShape,
  after: GridShape,
  range: GridRange | null
): GridRange | null {
  if (!range) return null;
  const [anchor, focus] = [range.anchor, range.focus].map(
    (end) => repairCell(before, after, end).cell
  );
  if (!anchor?.rowId || !focus?.rowId) return null;
  return { anchor, focus, rows: range.rows };
}

/** What a table shows: the properties and the rows in their order on the screen, and the `hasPages` of its source. */
export interface GridTable {
  readonly properties: DatabaseProperties;
  readonly rows: readonly RecordRow[];
  readonly hasPages: boolean;
}
/** Gives the cells of `row` in some columns the values of `source`, or empties them. It leaves out what is the same. */
function copyInto(
  row: RecordRow,
  source: RecordRow | null,
  { hasPages, properties }: GridTable,
  { left, right }: GridBounds
): RecordOp[] {
  const cells: Record<string, CellValue | null> = {};
  const wanted = source && titleOf(source);
  let title: string | null | undefined;
  for (const { id } of properties.slice(left, right + 1)) {
    if (id === TITLE_ID) {
      if ((titleOf(row) || null) !== (wanted || null)) title = wanted || null;
      continue;
    }
    const cell = source?.cells[id] ?? null;
    if (!same(row.cells[id] ?? null, cell)) cells[id] = cell;
  }
  return writeOps(row.id, { title, cells }, hasPages);
}
/** Empties the cells of a range. */
export const clearWrites = (table: GridTable, bounds: GridBounds): RecordOp[] =>
  table.rows
    .slice(bounds.top, bounds.bottom + 1)
    .flatMap((row) => copyInto(row, null, table, bounds));
/** Fills a range from its first row, or a range of one row from the row above it. */
export function fillWrites(table: GridTable, bounds: GridBounds): RecordOp[] {
  const from = bounds.top - Number(bounds.bottom === bounds.top);
  const source = table.rows[from];
  if (!source) return [];
  return table.rows
    .slice(from + 1, bounds.bottom + 1)
    .flatMap((row) => copyInto(row, source, table, bounds));
}
