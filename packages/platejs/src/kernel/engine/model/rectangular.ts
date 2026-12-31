import type { Pos } from './doc';
import type { Edit } from './edit';
import { must } from './loom-helpers';
import { type Correction, type RuleContext, UNNAMED, isHollow } from './schema';
import { type SpanName, spanOf } from './shape';
import {
  type ElementJSON,
  type Tree,
  contentOf,
  eachChild,
  keptContent,
  leaf,
  sizeOf,
} from './tree';

export interface Cell {
  readonly node: ElementJSON;
  readonly start: Pos;
  readonly row: number;
  readonly column: number;
  readonly width: number;
  readonly height: number;
}
export interface Row {
  readonly node: ElementJSON;
  readonly start: Pos;
  readonly cells: readonly Cell[];
}
export interface Grid {
  readonly rows: readonly Row[];
  readonly width: number;
  readonly slots: ReadonlyArray<ReadonlyArray<Cell | undefined>>;
  readonly overlaps: readonly Cell[];
  readonly overflows: readonly Cell[];
}
export function gridOf(
  content: Tree,
  start: Pos,
  bound?: (
    slot: ReadonlyArray<Cell | undefined>,
    column: number,
    width: number
  ) => number
): Grid {
  const rows: Row[] = [];
  const slots: Array<Array<Cell | undefined>> = [];
  const overlaps: Cell[] = [];
  const overflows: Cell[] = [];
  const slot = (row: number) => (slots[row] ??= []);
  eachChild(content, 0, content.size, (node, at) => {
    const row = rows.length;
    const own = slot(row);
    const cells: Cell[] = [];
    const open = start + at;
    const inside = contentOf(node as ElementJSON);
    let column = 0;
    eachChild(inside, 0, inside.size, (child, offset) => {
      const cell = child as ElementJSON;
      while (own[column]) column += 1;
      const across = spanOf(cell, 'colspan');
      const width = bound ? bound(own, column, across) : across;
      if (!width) return;
      const down = spanOf(cell, 'rowspan');
      const height = bound ? Math.min(down, content.count - row) : down;
      const placed: Cell = {
        node: cell,
        start: open + 1 + offset,
        row,
        column,
        width,
        height,
      };
      cells.push(placed);
      let clash = false;
      for (let r = row; r < Math.min(row + height, content.count); r += 1) {
        for (let c = column; c < column + width; c += 1) {
          if (slot(r)[c]) clash = true;
          else slot(r)[c] = placed;
        }
      }
      if (clash) overlaps.push(placed);
      if (row + height > content.count) overflows.push(placed);
      column += width;
    });
    rows.push({ node: node as ElementJSON, start: open, cells });
  });
  const width = slots.reduce((n, row) => Math.max(n, row.length), 0);
  return { rows, width, slots, overlaps, overflows };
}
const SPANS = ['colspan', 'rowspan', 'colSpan', 'rowSpan'];
const kinds = new WeakMap<object, readonly string[]>();
/**
 * The types of the cells of a row, with '' for a cell that spans more than one place. Each page of a row is read once,
 * so a change of a column reads the page of each row that it changed.
 */
export function cellKinds(
  row: ElementJSON,
  page = keptContent(row)
): readonly string[] {
  let own = kinds.get(page ?? row);
  if (!own) {
    const { height, items } = page ?? leaf(row.children ?? []);
    const found = (items as ReadonlyArray<ElementJSON & Tree>).flatMap(
      (item) =>
        height
          ? cellKinds(row, item)
          : SPANS.some((name) => (item[name] ?? 1) !== 1)
            ? ''
            : item.type
    );
    kinds.set(page ?? row, (own = [...new Set(found)]));
  }
  return own;
}
/** How many cells a row has, or -1 when one of them spans more than one place. */
export const plainWidth = (row: ElementJSON): number =>
  cellKinds(row).includes('')
    ? -1
    : (keptContent(row)?.count ?? row.children?.length ?? 0);
function commonWidth(widths: readonly number[]): number {
  const votes = new Map<number, number>();
  for (const width of widths) votes.set(width, (votes.get(width) ?? 0) + 1);
  return [...votes].reduce((a, b) =>
    b[1] > a[1] || (b[1] === a[1] && b[0] > a[0]) ? b : a
  )[0];
}
export const gridCorrection = (
  table: string,
  cellType: string
): Correction => ({
  type: table,
  fills: cellType,
  ignoresText: true,
  check: (node, start, context) => repairGrid(node, start, context, cellType),
  isCurrent,
});
function repairGrid(
  node: ElementJSON,
  start: Pos,
  { schema, isRevived }: RuleContext,
  cellType: string
): readonly Edit[] {
  const content = contentOf(node);
  let plain = -2;
  let same = true;
  eachChild(content, 0, content.size, (row) => {
    const width = plainWidth(row as ElementJSON);
    if (plain === -2) plain = width;
    same &&= width >= 0 && width === plain;
  });
  if (same) return [];
  const { rows, slots, width, overlaps, overflows } = gridOf(
    content,
    start + 1
  );
  const edits: Edit[] = [];
  const setSpan = (cell: Cell, name: SpanName, span: number): void => {
    const { start: from, node: own } = cell;
    // A document writes `colSpan` or `colspan`. A write to the name it does not use would change nothing.
    const camel = name === 'colspan' ? 'colSpan' : 'rowSpan';
    const attrs = {
      [own[name] === undefined ? camel : name]: span > 1 ? span : null,
    };
    edits.push({ from, to: from + 1, attrs, node: true });
  };
  for (const { cells } of rows) {
    for (const cell of cells) {
      for (const [name, span] of [
        ['colspan', cell.width],
        ['rowspan', cell.height],
      ] as const) {
        const value = cell.node[name];
        if (value !== undefined && value !== span) setSpan(cell, name, span);
      }
    }
  }
  if (edits.length) return edits;
  for (const cell of overflows) {
    setSpan(cell, 'rowspan', rows.length - cell.row);
  }
  if (edits.length) return edits;
  for (const cell of overlaps) {
    let free = 1;
    while (
      free < cell.width &&
      must(slots[cell.row])[cell.column + free] === cell
    ) {
      free += 1;
    }
    if (free < cell.width) setSpan(cell, 'colspan', free);
    else {
      let deep = 1;
      const own = (r: number) =>
        must(slots[r])
          .slice(cell.column, cell.column + free)
          .every((c) => c === cell);
      while (deep < cell.height && own(cell.row + deep)) deep += 1;
      setSpan(cell, 'rowspan', deep);
    }
  }
  if (edits.length) return edits;
  const widths = slots.map((row) => row.filter(Boolean).length);
  const target = commonWidth(widths);
  rows.forEach(({ cells }, r) => {
    let extra = must(widths[r]) - target;
    let i = cells.length - 1;
    for (; i > 0 && extra > 0; i -= 1) {
      const cell = must(cells[i]);
      const { width: across, height } = cell;
      if (height > 1 || !isHollow(cell.node)) break;
      if (across > extra) break;
      edits.push({ from: cell.start, to: cell.start + sizeOf(cell.node) });
      extra -= across;
    }
    for (; i >= 0 && extra > 0; i -= 1) {
      const cell = must(cells[i]);
      const less = Math.min(extra, cell.width - 1);
      if (!less || cell.height > 1) continue;
      setSpan(cell, 'colspan', cell.width - less);
      extra -= less;
    }
  });
  if (edits.length) return edits;
  const full = slots.find((_, r) => widths[r] === width);
  const isLost = (column: number, cell: Cell): boolean => {
    const other = full?.[column];
    return !!other && isRevived(other.start) && !isRevived(cell.start);
  };
  rows.forEach(({ start: open, cells }, r) => {
    let pos = open + 1;
    let next = 0;
    for (let c = 0; c < width;) {
      const cell = cells[next];
      const taken = must(slots[r])[c];
      if (taken && taken.row < r) c += 1;
      else if (cell && !(must(widths[r]) < width && isLost(c, cell))) {
        pos = cell.start + sizeOf(cell.node);
        c += cell.width;
        next += 1;
      } else {
        const insert = [schema.make(cellType, UNNAMED)];
        edits.push({ from: pos, to: pos, insert });
        widths[r] = must(widths[r]) + 1;
        c += 1;
      }
    }
  });
  return edits;
}
export interface ColumnPlan {
  readonly key: string;
  readonly cells: readonly string[];
}
export function columnPlan(cells: readonly Cell[], column: number): ColumnPlan {
  const single = cells.find(({ width }) => width === 1);
  const first = must(cells[0]);
  const key = single
    ? single.node.id
    : `${first.node.id}/${column - first.column}`;
  return { key, cells: cells.map(({ node }) => node.id) };
}
export const columnCells = (
  { slots }: Grid,
  column: number
): readonly Cell[] => [...new Set(slots.flatMap((row) => row[column] ?? []))];
const isPlan = (plan: unknown): plan is ColumnPlan => {
  const { key, cells } = (plan ?? {}) as Partial<ColumnPlan>;
  return typeof key === 'string' && Array.isArray(cells);
};
function isCurrent(table: ElementJSON, plan: unknown): boolean {
  if (!isPlan(plan)) return false;
  const { key, cells } = plan;
  const grid = gridOf(contentOf(table), 0);
  const [id, offset] = key.split('/') as [string, string?];
  const cell = grid.rows
    .flatMap((row) => row.cells)
    .find(({ node }) => node.id === id);
  if (!cell || Number(offset ?? 0) >= cell.width) return false;
  const column = cell.column + Number(offset ?? 0);
  const now = columnPlan(columnCells(grid, column), column);
  return now.key === key && now.cells.join(',') === cells.join(',');
}
