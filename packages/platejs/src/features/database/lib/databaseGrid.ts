import type {
  DatabaseRow,
  DatabaseRowValues,
  DatabaseSnapshot,
} from './databaseTypes';

/** Column metadata required to map between visible grid indices and database properties. */
export type GridColumn = { id: string; toggles: boolean };

/** Current visible row IDs and column metadata of a database table grid. */
export type GridShape = {
  columns: readonly GridColumn[];
  editable: boolean;
  limit: number;
  rowIds: readonly string[];
};

/** Row and column coordinate of a single cell inside a database table grid. */
export type GridCell = { columnId: string; rowId: string | null };

/** Keyboard event subset consumed by `gridCommand`. */
export type GridKey = {
  altKey: boolean;
  ctrlKey: boolean;
  key: string;
  metaKey: boolean;
  shiftKey: boolean;
};

/** Anchor and focus cell coordinates describing a rectangular grid selection. */
export type GridRange = { anchor: GridCell; focus: GridCell; rows: boolean };

/** Normalized inclusive row and column index bounds for a grid range. */
export type GridBounds = {
  bottom: number;
  left: number;
  right: number;
  top: number;
};

/** Discriminated navigation, editing, selection, or clipboard command returned by `gridCommand`. */
export type GridCommand =
  | { cell: GridCell; limit: number; type: 'move' }
  | { limit: number; range: GridRange; type: 'extend' }
  | { range: GridRange; type: 'select' }
  | { bounds: GridBounds; type: 'clear' }
  | { bounds: GridBounds; type: 'fill' }
  | { bounds: GridBounds | null; cut: boolean; type: 'copy' }
  | { text: string | null; type: 'edit' }
  | { type: 'toggle' }
  | { type: 'openMenu' }
  | { type: 'openRow' }
  | { to: 'block' | 'next' | 'previous'; type: 'leave' };

/** Default page size for incremental table row rendering. */
const TABLE_PAGE_SIZE = 50;

/** Translate a keyboard event on a table grid cell into a structured `GridCommand`. */
export function gridCommand(
  shape: GridShape,
  cell: GridCell,
  key: GridKey,
  range: GridRange | null = null
): GridCommand | null {
  if (typeof key.key !== 'string') return null;

  const mod = key.metaKey || key.ctrlKey;
  const lastColumn = shape.columns.length - 1;

  if (key.altKey && key.key.startsWith('Arrow')) return null;
  if (key.shiftKey && key.key.startsWith('Arrow')) {
    return extendRange(shape, cell, key, range);
  }
  if (mod && !key.shiftKey && !key.altKey && key.key.toLowerCase() === 'a') {
    const rendered = Math.min(shape.limit, shape.rowIds.length);

    if (rendered === 0) return null;

    return {
      range: {
        anchor: { columnId: shape.columns[0].id, rowId: shape.rowIds[0] },
        focus: {
          columnId: shape.columns[lastColumn].id,
          rowId: shape.rowIds[rendered - 1],
        },
        rows: false,
      },
      type: 'select',
    };
  }

  let columnIndex = shape.columns.findIndex(
    (column) => column.id === cell.columnId
  );
  let rowIndex = cell.rowId === null ? -1 : shape.rowIds.indexOf(cell.rowId);

  if (columnIndex < 0 || (cell.rowId !== null && rowIndex < 0)) return null;

  const target =
    rangeBounds(shape, range) ??
    (cell.rowId === null
      ? null
      : {
          bottom: rowIndex,
          left: columnIndex,
          right: columnIndex,
          top: rowIndex,
        });
  const letter = key.key.toLowerCase();

  if (mod && !key.shiftKey && !key.altKey) {
    if (letter === 'c' || letter === 'x') {
      return {
        bounds: target,
        cut: letter === 'x' && target !== null && shape.editable,
        type: 'copy',
      };
    }
    if (letter === 'd') {
      return target && shape.editable ? { bounds: target, type: 'fill' } : null;
    }
  }

  let { limit } = shape;
  const renderedRows = Math.min(limit, shape.rowIds.length);

  switch (key.key) {
    case 'ArrowLeft': {
      columnIndex = mod ? 0 : Math.max(0, columnIndex - 1);
      break;
    }
    case 'ArrowRight': {
      columnIndex = mod ? lastColumn : Math.min(lastColumn, columnIndex + 1);
      break;
    }
    case 'ArrowUp': {
      rowIndex = mod ? -1 : Math.max(-1, rowIndex - 1);
      break;
    }
    case 'ArrowDown': {
      if (mod) {
        rowIndex = renderedRows - 1;
      } else if (rowIndex < shape.rowIds.length - 1) {
        rowIndex += 1;
        if (rowIndex >= limit) limit += TABLE_PAGE_SIZE;
      }
      break;
    }
    case 'Home':
    case 'End': {
      columnIndex = key.key === 'Home' ? 0 : lastColumn;
      break;
    }
    case 'Tab': {
      if (mod || key.altKey) return null;
      columnIndex += key.shiftKey ? -1 : 1;
      if (columnIndex < 0) {
        columnIndex = lastColumn;
        rowIndex -= 1;
      } else if (columnIndex > lastColumn) {
        columnIndex = 0;
        rowIndex += 1;
      }
      if (rowIndex < -1) return { to: 'previous', type: 'leave' };
      if (rowIndex >= renderedRows) return { to: 'next', type: 'leave' };
      break;
    }
    case 'Backspace':
    case 'Delete': {
      if (key.altKey || !target || !shape.editable) return null;

      return { bounds: target, type: 'clear' };
    }
    case 'Escape': {
      if (cell.rowId === null || range?.rows) {
        return { to: 'block', type: 'leave' };
      }

      return {
        range: {
          anchor: {
            columnId: shape.columns[0].id,
            rowId: range?.anchor.rowId ?? cell.rowId,
          },
          focus: {
            columnId: shape.columns[lastColumn].id,
            rowId: range?.focus.rowId ?? cell.rowId,
          },
          rows: true,
        },
        type: 'select',
      };
    }
    case 'Enter': {
      if (key.altKey || key.shiftKey) return null;
      if (mod) return cell.rowId === null ? null : { type: 'openRow' };
      if (!shape.editable) return null;
      if (cell.rowId === null) return { type: 'openMenu' };
      return shape.columns[columnIndex].toggles
        ? { type: 'toggle' }
        : { text: null, type: 'edit' };
    }
    default: {
      const text =
        key.key === 'Process' ? '' : key.key.length === 1 ? key.key : null;

      if (text === null || !shape.editable || cell.rowId === null || mod) {
        return null;
      }
      if (shape.columns[columnIndex].toggles) {
        return key.key === ' ' ? { type: 'toggle' } : null;
      }
      return { text, type: 'edit' };
    }
  }

  return {
    cell: {
      columnId: shape.columns[columnIndex].id,
      rowId: shape.rowIds[rowIndex] ?? null,
    },
    limit,
    type: 'move',
  };
}

/** Return the initial focusable cell for a grid shape, or `null` when empty. */
export function startCell(
  shape: GridShape,
  remembered: GridCell | null
): GridCell {
  if (
    remembered &&
    shape.columns.some((column) => column.id === remembered.columnId)
  ) {
    const rowIndex =
      remembered.rowId === null ? -1 : shape.rowIds.indexOf(remembered.rowId);

    if (
      remembered.rowId === null ||
      (rowIndex >= 0 && rowIndex < shape.limit)
    ) {
      return remembered;
    }
  }

  return { columnId: shape.columns[0].id, rowId: shape.rowIds[0] ?? null };
}

/** Clamp or resolve a previously focused grid cell against the current grid shape. */
export function repairCell(
  before: GridShape,
  after: GridShape,
  cell: GridCell | null
): { cell: GridCell | null; limit: number } {
  if (cell === null) return { cell: null, limit: after.limit };

  let { columnId, rowId } = cell;

  if (!after.columns.some((column) => column.id === columnId)) {
    const oldIndex = before.columns.findIndex(
      (column) => column.id === columnId
    );
    const nextIndex = Math.min(Math.max(oldIndex, 0), after.columns.length - 1);

    columnId = after.columns[nextIndex].id;
  }
  if (rowId !== null && !after.rowIds.includes(rowId)) {
    const oldIndex = before.rowIds.indexOf(rowId);
    const nextIndex = Math.min(Math.max(oldIndex, 0), after.rowIds.length - 1);

    rowId = after.rowIds[nextIndex] ?? null;
  }

  const rowIndex = rowId === null ? -1 : after.rowIds.indexOf(rowId);
  let { limit } = after;

  if (rowIndex >= limit) {
    limit +=
      Math.ceil((rowIndex + 1 - limit) / TABLE_PAGE_SIZE) * TABLE_PAGE_SIZE;
  }

  return { cell: { columnId, rowId }, limit };
}

function extendRange(
  shape: GridShape,
  cell: GridCell,
  key: GridKey,
  range: GridRange | null
): GridCommand | null {
  if (cell.rowId === null) return null;

  const anchor = range?.anchor ?? cell;
  const from = range?.focus ?? cell;
  const move = gridCommand(shape, from, { ...key, shiftKey: false });

  if (move?.type !== 'move') return null;

  const rows = range?.rows ?? false;
  const focus = {
    columnId: rows ? from.columnId : move.cell.columnId,
    rowId: move.cell.rowId ?? shape.rowIds[0],
  };

  return { limit: move.limit, range: { anchor, focus, rows }, type: 'extend' };
}

/** Return normalized inclusive row and column bounds for a `GridRange`. */
export function rangeBounds(
  shape: GridShape,
  range: GridRange | null
): GridBounds | null {
  if (!range) return null;

  const column = (cell: GridCell) =>
    shape.columns.findIndex((candidate) => candidate.id === cell.columnId);
  const row = (cell: GridCell) =>
    cell.rowId === null ? -1 : shape.rowIds.indexOf(cell.rowId);
  const ends = [range.anchor, range.focus];
  const columns = ends.map(column);
  const rows = ends.map(row);

  if ([...columns, ...rows].some((index) => index < 0)) return null;

  return {
    bottom: Math.max(...rows),
    left: range.rows ? 0 : Math.min(...columns),
    right: range.rows ? shape.columns.length - 1 : Math.max(...columns),
    top: Math.min(...rows),
  };
}

/** Clamp or resolve a previously selected grid range against the current grid shape. */
export function repairRange(
  before: GridShape,
  after: GridShape,
  range: GridRange | null
): GridRange | null {
  if (!range) return null;

  const anchor = repairCell(before, after, range.anchor).cell;
  const focus = repairCell(before, after, range.focus).cell;

  if (anchor?.rowId == null || focus?.rowId == null) return null;

  return { anchor, focus, rows: range.rows };
}

type WriteSource = Pick<DatabaseSnapshot, 'properties' | 'rows'>;

function rowWrite(
  row: DatabaseRow,
  columns: Array<WriteSource['properties'][number]>,
  source: DatabaseRow | null
): DatabaseRowValues[] {
  const write: DatabaseRowValues = { rowId: row.id };

  for (const property of columns) {
    if (property.type === 'title') {
      const title = source?.title ?? null;

      if ((row.title ?? null) !== title) write.title = title;
    } else {
      const cell = source?.cells[property.id] ?? null;

      if (
        JSON.stringify(row.cells[property.id] ?? null) !== JSON.stringify(cell)
      ) {
        write.cells = { ...write.cells, [property.id]: cell };
      }
    }
  }

  return write.title === undefined && write.cells === undefined ? [] : [write];
}

/** Build row writes that clear every editable cell inside a grid range. */
export function clearWrites(
  { properties, rows }: WriteSource,
  bounds: GridBounds
): DatabaseRowValues[] {
  const columns = properties.slice(bounds.left, bounds.right + 1);

  return rows
    .slice(bounds.top, bounds.bottom + 1)
    .flatMap((row) => rowWrite(row, columns, null));
}

/** Build row writes that copy the anchor cells across a target fill range. */
export function fillWrites(
  { properties, rows }: WriteSource,
  bounds: GridBounds
): DatabaseRowValues[] {
  const columns = properties.slice(bounds.left, bounds.right + 1);
  const from = bounds.bottom > bounds.top ? bounds.top : bounds.top - 1;
  const source = rows[from];

  if (!source) return [];

  return rows
    .slice(from + 1, bounds.bottom + 1)
    .flatMap((row) => rowWrite(row, columns, source));
}
