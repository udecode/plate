import { type ElementNode, isElementNode } from '../../core';
import { countWork } from '../../core/ports';
import {
  buildTableSlotGrid,
  type TableSlotCell,
  type TableSlotGrid,
} from './grid-layout.internal';

type IndexedGrid = TableSlotGrid & {
  readonly byKey: ReadonlyMap<string, TableSlotCell>;
};
const cache = new WeakMap<
  ElementNode,
  { revision: number; grid: IndexedGrid }
>();
const layouts = new WeakMap<ElementNode, TableSlotGrid['slots']>();

// A text edit can replace the table and one row. Only reuse the slot matrix,
// which holds ordinals and cannot keep old cells or their content alive.
function reuseLayout(table: ElementNode): TableSlotGrid | null {
  const rows = table.children;
  const slots =
    layouts.get(rows[0] as ElementNode) ??
    layouts.get(rows.at(-1) as ElementNode);
  if (!slots || slots.length !== rows.length) return null;
  const w = slots[0].length;
  const cells: TableSlotCell[] = [];
  const byPhysical = new Map<string, TableSlotCell>();
  for (const [r, row] of rows.entries()) {
    if (!isElementNode(row) || row.children.length !== w) return null;
    for (const [c, node] of row.children.entries()) {
      if (
        !isElementNode(node) ||
        (node.colSpan ?? 1) !== 1 ||
        (node.rowSpan ?? 1) !== 1
      ) {
        return null;
      }
      const cell = {
        c,
        cellIdx: c,
        cs: 1,
        id: cells.length,
        node,
        r,
        rowIdx: r,
        rs: 1,
      };
      byPhysical.set(`${r}:${c}`, cell);
      cells.push(cell);
    }
  }
  return { byPhysical, cells, h: rows.length, slots, w };
}

export function compileTableGrid(
  table: ElementNode,
  revision = 0
): IndexedGrid | null {
  const previous = cache.get(table);
  if (previous?.revision === revision) {
    countWork('table.grid.cacheHitCount');
    return previous.grid;
  }
  let layout = reuseLayout(table);
  if (layout) countWork('table.grid.cacheHitCount');
  else {
    countWork('table.grid.compileCount');
    layout = buildTableSlotGrid(table);
    if (!layout) return null;
  }
  const { byPhysical, cells, h, slots, w } = layout;
  const keys = new Map<string, TableSlotCell>();
  let dense = cells.length === w * h;
  for (const cell of cells) {
    if (typeof cell.node.id === 'string') keys.set(cell.node.id, cell);
    if (cell.cs !== 1 || cell.rs !== 1) dense = false;
  }
  if (dense) {
    for (const row of table.children) {
      if (isElementNode(row)) layouts.set(row, slots);
    }
  }
  const grid = { ...layout, byKey: keys.size ? keys : byPhysical };
  cache.set(table, { grid, revision });
  return grid;
}
