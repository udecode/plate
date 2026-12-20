import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
} from '../../core';

export interface TableSlotCell {
  readonly c: number;
  readonly cellIdx: number;
  readonly cs: number;
  readonly id: number;
  readonly node: ElementNode;
  readonly r: number;
  readonly rowIdx: number;
  readonly rs: number;
}

export interface TableSlotRect {
  readonly c0: number;
  readonly c1: number;
  readonly r0: number;
  readonly r1: number;
}

export interface TableSlotGrid {
  readonly byPhysical: ReadonlyMap<string, TableSlotCell>;
  readonly cells: readonly TableSlotCell[];
  readonly h: number;
  readonly slots: ReadonlyArray<readonly number[]>;
  readonly w: number;
}

export const isRowNode = (node: Descendant): node is ElementNode =>
  isElementNode(node) && (node.type === 'tableRow' || node.type === 'tr');

const readSpan = (cell: ElementNode, prop: 'colSpan' | 'rowSpan'): number => {
  const raw = (cell as Readonly<Record<string, unknown>>)[prop];
  return typeof raw === 'number' && Number.isInteger(raw) && raw > 1 ? raw : 1;
};

export function buildTableSlotGrid(table: ElementNode): TableSlotGrid | null {
  const rows = table.children.filter(isRowNode);
  const h = rows.length;
  if (h === 0) return null;

  const owner: number[][] = Array.from({ length: h }, () => []);
  const cells: TableSlotCell[] = [];
  const byPhysical = new Map<string, TableSlotCell>();

  for (let r = 0; r < h; r += 1) {
    const row = rows[r];
    let c = 0;
    for (let cellIdx = 0; cellIdx < row.children.length; cellIdx += 1) {
      const cell = row.children[cellIdx];
      if (!isElementNode(cell)) continue;
      while (owner[r][c] !== undefined) c += 1;
      const cs = readSpan(cell, 'colSpan');
      const rs = Math.min(readSpan(cell, 'rowSpan'), h - r);
      if (cs > 1000 || (c + cs) * h > 250_000) return null;
      const id = cells.length;
      const entry: TableSlotCell = {
        c,
        cellIdx,
        cs,
        id,
        node: cell,
        r,
        rowIdx: r,
        rs,
      };
      cells.push(entry);
      byPhysical.set(`${r}:${cellIdx}`, entry);
      for (let rr = r; rr < r + rs; rr += 1) {
        for (let cc = c; cc < c + cs; cc += 1) {
          owner[rr][cc] = id;
        }
      }
      c += cs;
    }
  }

  let w = 0;
  for (const row of owner) {
    if (row.length > w) w = row.length;
  }
  if (w === 0) return null;

  for (let r = 0; r < h; r += 1) {
    for (let c = 0; c < w; c += 1) {
      if (owner[r][c] === undefined) {
        owner[r][c] = -1;
      }
    }
  }

  return { byPhysical, cells, h, slots: owner, w };
}

export function expandUncrossedTableRect(
  grid: TableSlotGrid,
  anchor: TableSlotCell,
  focus: TableSlotCell
): TableSlotRect {
  let r0 = Math.min(anchor.r, focus.r);
  let r1 = Math.max(anchor.r + anchor.rs, focus.r + focus.rs);
  let c0 = Math.min(anchor.c, focus.c);
  let c1 = Math.max(anchor.c + anchor.cs, focus.c + focus.cs);

  for (let grown = true; grown;) {
    grown = false;
    for (const cell of grid.cells) {
      const overlaps =
        cell.r < r1 &&
        cell.r + cell.rs > r0 &&
        cell.c < c1 &&
        cell.c + cell.cs > c0;
      if (!overlaps) continue;
      const nextR0 = Math.min(r0, cell.r);
      const nextR1 = Math.max(r1, cell.r + cell.rs);
      const nextC0 = Math.min(c0, cell.c);
      const nextC1 = Math.max(c1, cell.c + cell.cs);
      if (nextR0 !== r0 || nextR1 !== r1 || nextC0 !== c0 || nextC1 !== c1) {
        r0 = nextR0;
        r1 = nextR1;
        c0 = nextC0;
        c1 = nextC1;
        grown = true;
      }
    }
  }

  return { c0, c1, r0, r1 };
}

export function withSpans(
  cell: ElementNode,
  rs: number,
  cs: number
): ElementNode {
  const rec = { ...cell } as Record<string, unknown>;
  if (cs > 1) {
    rec.colSpan = cs;
  } else {
    delete rec.colSpan;
  }
  if (rs > 1) {
    rec.rowSpan = rs;
  } else {
    delete rec.rowSpan;
  }
  return rec as ElementNode;
}

export function planColumnInsertion(grid: TableSlotGrid, column: number) {
  return grid.slots.map((row, rowIndex) => {
    const left = column > 0 ? row[column - 1] : -1;
    const merged = left >= 0 && left === row[column];
    return { cell: merged ? left : -1 - rowIndex, column, rowIndex };
  });
}

export function prepareTablePaste(
  slice: { readonly content: readonly Descendant[] },
  options: {
    createCell: () => ElementNode;
    createRow: () => ElementNode;
    isVoid?: (node: ElementNode) => boolean;
    maxHeight?: number;
    maxWidth?: number;
    tableType: string;
  }
) {
  const table = slice.content[0];
  if (!table || !isElementNode(table) || table.type !== options.tableType) {
    return null;
  }
  const rows = table.children.filter(isRowNode);
  if (!rows.length || rows.length !== table.children.length) return null;
  let height = rows.length;
  const normalized = rows.map((row, r) => ({
    ...row,
    children: row.children.map((cell) => {
      if (!isElementNode(cell)) return cell;
      const rs = readSpan(cell, 'rowSpan');
      // Keep short overflow spans without expanding a single malformed cell into thousands of rows.
      if (rs <= 32) height = Math.max(height, r + rs);
      return withSpans(cell, rs, Math.min(1000, readSpan(cell, 'colSpan')));
    }),
  }));
  height = Math.min(height, options.maxHeight ?? height);
  while (normalized.length < height) {
    normalized.push({ ...options.createRow(), children: [] });
  }
  const grid = buildTableSlotGrid({ ...table, children: normalized });
  if (!grid) return null;
  const width = Math.min(grid.w, options.maxWidth ?? grid.w);
  const hasContent = (node: Descendant): boolean =>
    isTextNode(node)
      ? !!node.text
      : !!options.isVoid?.(node) || node.children.some(hasContent);
  const cropped = grid.cells.some(
    (cell) => (cell.r >= height || cell.c >= width) && hasContent(cell.node)
  );
  const cells: ElementNode[] = [];
  const copies = new Map<number, number>();
  const slots = grid.slots.slice(0, height).map((row) =>
    row.slice(0, width).map((id) => {
      if (id < 0) return cells.push(options.createCell()) - 1;
      const existing = copies.get(id);
      if (existing !== undefined) return existing;
      const index = cells.push(grid.cells[id].node) - 1;
      copies.set(id, index);
      return index;
    })
  );
  return { cells, cropped, height, slots, width };
}

export function planPreparedTablePaste(
  grid: TableSlotGrid,
  tablePath: Path,
  source: NonNullable<ReturnType<typeof prepareTablePaste>>,
  rect: TableSlotRect
) {
  type Placement = { at: Path; sourceIndex: number };
  const placementGroups: Array<{ placements: Placement[] }> = [];
  const reset = new Map<number, number[]>();
  const touched = new Set<number>();
  for (let r = rect.r0; r < rect.r1; r += source.height) {
    for (let c = rect.c0; c < rect.c1; c += source.width) {
      const placements: Placement[] = [];
      for (let y = 0; y < source.height && r + y < rect.r1; y++) {
        for (let x = 0; x < source.width && c + x < rect.c1; x++) {
          const row = r + y;
          const col = c + x;
          placements.push({
            at: [...tablePath, row, col],
            sourceIndex: source.slots[y][x],
          });
          const id = grid.slots[row]?.[col];
          const cell = grid.cells[id];
          if (!cell || (cell.cs === 1 && cell.rs === 1) || touched.has(id)) {
            continue;
          }
          touched.add(id);
          // A paste through part of a merged cell splits its uncovered slots.
          for (let i = cell.r; i < cell.r + cell.rs; i++) {
            for (let j = cell.c; j < cell.c + cell.cs; j++) {
              if (i >= rect.r0 && i < rect.r1 && j >= rect.c0 && j < rect.c1) {
                continue;
              }
              const columns = reset.get(i) ?? [];
              columns.push(j);
              reset.set(i, columns);
            }
          }
        }
      }
      placementGroups.push({ placements });
    }
  }
  return {
    operations: Array.from(reset, ([row, columns]) => ({
      path: [...tablePath, row],
      columns,
    })),
    placementGroups,
  };
}
