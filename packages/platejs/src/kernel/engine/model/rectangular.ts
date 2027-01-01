import type { Pos } from './doc';
import type { Edit } from './edit';
import { must } from './loom-helpers';
import { type Correction, type RuleContext, UNNAMED, isHollow } from './schema';
import { CAMEL, type SpanName, spanOf } from './shape';
import {
  type ElementJSON,
  type Shape,
  type Tree,
  contentOf,
  eachChild,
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
}
/** No cell goes past the limit, past the last row or over another. */
export function gridOf(content: Tree, start: Pos, limit = Infinity): Grid {
  const rows: Row[] = [];
  const slots = Array.from(
    { length: content.count },
    (): Array<Cell | undefined> => []
  );
  eachChild(content, 0, content.size, (node, at, row) => {
    const own = must(slots[row]);
    const cells: Cell[] = [];
    const open = start + at;
    const inside = contentOf(node as ElementJSON);
    let column = 0;
    eachChild(inside, 0, inside.size, (child, offset) => {
      const cell = child as ElementJSON;
      while (own[column]) column += 1;
      const most = Math.min(spanOf(cell, 'colspan'), limit - column);
      if (most < 1) return;
      let width = 1;
      while (width < most && !own[column + width]) width += 1;
      const height = Math.min(spanOf(cell, 'rowspan'), content.count - row);
      const placed: Cell = {
        node: cell,
        start: open + 1 + offset,
        row,
        column,
        width,
        height,
      };
      cells.push(placed);
      for (const line of slots.slice(row, row + height)) {
        for (let c = column; c < column + width; c += 1) line[c] = placed;
      }
      column += width;
    });
    rows.push({ node: node as ElementJSON, start: open, cells });
  });
  const width = slots.reduce((n, row) => Math.max(n, row.length), 0);
  return { rows, width, slots };
}
/** Reads each page once, so a change of a row reads that row and the page that it is in. */
export function shapeOf(page: Tree, isRow = false): Shape {
  if (page.shape) return page.shape;
  let width = isRow ? page.count : undefined;
  let types = isRow ? page.types : 0n;
  for (const item of page.items as ReadonlyArray<ElementJSON & Tree>) {
    if (isRow && !page.height) {
      const { colspan = 1, colSpan = 1, rowspan = 1, rowSpan = 1 } = item;
      if (colspan !== 1 || colSpan !== 1 || rowspan !== 1 || rowSpan !== 1) {
        width = -1;
      }
      continue;
    }
    const part = page.height
      ? shapeOf(item, isRow)
      : shapeOf(contentOf(item), true);
    types |= part.types;
    if (isRow ? part.width < 0 : (width ??= part.width) !== part.width) {
      width = -1;
    }
  }
  return (page.shape = { width: width ?? 0, types });
}
function commonWidth(widths: readonly number[]): number {
  const votes = new Map<number, number>();
  for (const width of widths) votes.set(width, (votes.get(width) ?? 0) + 1);
  return [...votes].reduce((a, b) =>
    b[1] > a[1] || (b[1] === a[1] && b[0] > a[0]) ? b : a
  )[0];
}
/** Keeps a table a grid, where every place belongs to one cell. */
export const repairGrid = (table: string, cellType: string): Correction => ({
  type: table,
  fills: cellType,
  check: (node, start, context) => gridEdits(node, start, context, cellType),
});
function gridEdits(
  node: ElementJSON,
  start: Pos,
  { schema, isRevived }: RuleContext,
  cellType: string
): readonly Edit[] {
  const content = contentOf(node);
  if (shapeOf(content).width >= 0) return [];
  const { rows, slots, width } = gridOf(content, start + 1);
  const edits: Edit[] = [];
  const setSpan = (cell: Cell, name: SpanName, span: number): void => {
    const { start: from, node: own } = cell;
    // A document writes `colSpan` or `colspan`. A write to the name it does not use would change nothing.
    const key = own[name] === undefined ? CAMEL[name] : name;
    if (own[key] === undefined || own[key] === span) return;
    const attrs = { [key]: span > 1 ? span : null };
    edits.push({ from, to: from + 1, attrs, node: true });
  };
  for (const { cells } of rows) {
    for (const cell of cells) {
      setSpan(cell, 'colspan', cell.width);
      setSpan(cell, 'rowspan', cell.height);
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
