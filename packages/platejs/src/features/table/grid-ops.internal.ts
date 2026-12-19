import {
  cloneValue,
  type Descendant,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  type Transaction,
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

const isRowNode = (node: Descendant): node is ElementNode =>
  isElementNode(node) && (node.type === 'tableRow' || node.type === 'tr');

const readSpan = (cell: ElementNode, prop: 'colSpan' | 'rowSpan'): number => {
  const raw = (cell as Readonly<Record<string, unknown>>)[prop];
  return typeof raw === 'number' && Number.isInteger(raw) && raw > 1 ? raw : 1;
};

export function inferTableCellAndRowTypes(table: ElementNode): {
  readonly cellType: 'tableCell' | 'td';
  readonly rowType: 'tableRow' | 'tr';
} {
  for (const child of table.children) {
    if (!isRowNode(child)) continue;
    const rowType = child.type === 'tr' ? 'tr' : 'tableRow';
    for (const cell of child.children) {
      if (!isElementNode(cell)) continue;
      if (cell.type === 'td' || cell.type === 'th') {
        return { cellType: 'td', rowType };
      }
      if (cell.type === 'tableCell' || cell.type === 'tableHeader') {
        return { cellType: 'tableCell', rowType };
      }
    }
    return { cellType: rowType === 'tr' ? 'td' : 'tableCell', rowType };
  }
  return { cellType: 'tableCell', rowType: 'tableRow' };
}

export function makeEmptyTableCell(
  cellType: 'tableCell' | 'td' | 'th' = 'tableCell'
): ElementNode {
  return {
    children: [{ children: [{ text: '' }], type: 'paragraph' }],
    ...(cellType === 'th' ? { header: true } : {}),
    type: cellType,
  };
}

export function cloneDescendantWithoutIds<T extends Descendant>(node: T): T {
  if (isTextNode(node)) {
    return { ...node };
  }
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'id') continue;
    if (key === 'children' && Array.isArray(value)) {
      copy.children = value.map((child) =>
        cloneDescendantWithoutIds(child as Descendant)
      );
    } else if (value && typeof value === 'object') {
      copy[key] = cloneValue(value);
    } else {
      copy[key] = value;
    }
  }
  return copy as T;
}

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

function withSpans(cell: ElementNode, rs: number, cs: number): ElementNode {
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

function buildRowsFromSlots(
  table: ElementNode,
  nextSlots: ReadonlyArray<readonly number[]>,
  resolveCell: (id: number) => ElementNode
): ElementNode[] {
  const { rowType } = inferTableCellAndRowTypes(table);
  const extents = new Map<
    number,
    { c: number; cs: number; id: number; r: number; rs: number }
  >();
  for (let r = 0; r < nextSlots.length; r += 1) {
    const row = nextSlots[r];
    for (let c = 0; c < row.length; c += 1) {
      const id = row[c];
      const existing = extents.get(id);
      if (existing) {
        existing.rs = Math.max(existing.rs, r - existing.r + 1);
        existing.cs = Math.max(existing.cs, c - existing.c + 1);
      } else {
        extents.set(id, { c, cs: 1, id, r, rs: 1 });
      }
    }
  }
  const byRow: Array<
    Array<{ c: number; cs: number; id: number; r: number; rs: number }>
  > = Array.from({ length: nextSlots.length }, () => []);
  for (const ext of extents.values()) {
    byRow[ext.r].push(ext);
  }
  return byRow.map((rowEntries) => {
    rowEntries.sort((a, b) => a.c - b.c);
    return {
      children: rowEntries.map((ext) =>
        withSpans(resolveCell(ext.id), ext.rs, ext.cs)
      ),
      type: rowType,
    };
  });
}

function readTableWidths(
  table: ElementNode,
  expectedWidth: number
): number[] | null {
  const rec = table as Readonly<Record<string, unknown>>;
  const raw = Array.isArray(rec.columnWidths)
    ? rec.columnWidths
    : Array.isArray(rec.colSizes)
      ? rec.colSizes
      : null;
  if (!raw || raw.length !== expectedWidth) return null;
  const out: number[] = [];
  for (const item of raw) {
    if (typeof item !== 'number' || !Number.isFinite(item) || item <= 0) {
      return null;
    }
    out.push(item);
  }
  return out;
}

function replaceTableRowsInTx(
  tx: Transaction,
  tablePath: Path,
  table: ElementNode,
  nextRows: readonly ElementNode[],
  root?: string,
  nextWidths?: readonly number[] | null
): void {
  const oldLen = table.children.length;
  tx.insertNodes(tablePath, 0, nextRows, root);
  if (oldLen > 0) {
    tx.removeNodes(tablePath, nextRows.length, oldLen, root);
  }
  if (nextWidths) {
    tx.setNodeProps(
      tablePath,
      { colSizes: [...nextWidths], columnWidths: [...nextWidths] },
      root
    );
  }
}

export function applySlotInsertRowInTx(
  tx: Transaction,
  table: ElementNode,
  tablePath: Path,
  targetRow: number,
  root?: string
): boolean {
  const grid = buildTableSlotGrid(table);
  if (!grid) return false;
  const clamped = Math.max(0, Math.min(targetRow, grid.h));
  const { cellType } = inferTableCellAndRowTypes(table);

  const insertedRow: number[] = [];
  let nextNewId = -1;
  for (let c = 0; c < grid.w; c += 1) {
    const above = clamped > 0 ? grid.slots[clamped - 1][c] : -1;
    const below = clamped < grid.h ? grid.slots[clamped][c] : -1;
    if (above >= 0 && above === below) {
      insertedRow.push(above);
    } else {
      insertedRow.push(nextNewId);
      nextNewId -= 1;
    }
  }

  const nextSlots: number[][] = [
    ...grid.slots.slice(0, clamped).map((row) => [...row]),
    insertedRow,
    ...grid.slots.slice(clamped).map((row) => [...row]),
  ];

  const nextRows = buildRowsFromSlots(table, nextSlots, (id) =>
    id >= 0 ? grid.cells[id].node : makeEmptyTableCell(cellType)
  );
  replaceTableRowsInTx(tx, tablePath, table, nextRows, root);
  return true;
}

export function applySlotInsertColumnInTx(
  tx: Transaction,
  table: ElementNode,
  tablePath: Path,
  targetCol: number,
  root?: string
): boolean {
  const grid = buildTableSlotGrid(table);
  if (!grid) return false;
  const clamped = Math.max(0, Math.min(targetCol, grid.w));
  const { cellType } = inferTableCellAndRowTypes(table);

  let nextNewId = -1;
  const nextSlots: number[][] = grid.slots.map((row) => {
    const left = clamped > 0 ? row[clamped - 1] : -1;
    const right = clamped < grid.w ? row[clamped] : -1;
    let slotId: number;
    if (left >= 0 && left === right) {
      slotId = left;
    } else {
      slotId = nextNewId;
      nextNewId -= 1;
    }
    return [...row.slice(0, clamped), slotId, ...row.slice(clamped)];
  });

  const widths = readTableWidths(table, grid.w);
  let nextWidths: number[] | null = null;
  if (widths) {
    const refIdx = Math.min(clamped, widths.length - 1);
    const refW = widths[Math.max(0, refIdx)] ?? 120;
    nextWidths = [...widths];
    nextWidths.splice(clamped, 0, refW);
  }

  const nextRows = buildRowsFromSlots(table, nextSlots, (id) =>
    id >= 0 ? grid.cells[id].node : makeEmptyTableCell(cellType)
  );
  replaceTableRowsInTx(tx, tablePath, table, nextRows, root, nextWidths);
  return true;
}

export function applySlotRemoveRowsInTx(
  tx: Transaction,
  table: ElementNode,
  tablePath: Path,
  r0: number,
  r1: number,
  root: string | undefined,
  removeTable: () => boolean
): boolean {
  const grid = buildTableSlotGrid(table);
  if (!grid || r0 < 0 || r1 > grid.h || r0 >= r1) return false;
  if (r0 === 0 && r1 === grid.h) {
    return removeTable();
  }
  const { cellType } = inferTableCellAndRowTypes(table);
  const nextSlots = grid.slots
    .filter((_, r) => r < r0 || r >= r1)
    .map((row) => [...row]);
  const nextRows = buildRowsFromSlots(table, nextSlots, (id) =>
    id >= 0 ? grid.cells[id].node : makeEmptyTableCell(cellType)
  );
  replaceTableRowsInTx(tx, tablePath, table, nextRows, root);
  return true;
}

export function applySlotRemoveColumnsInTx(
  tx: Transaction,
  table: ElementNode,
  tablePath: Path,
  c0: number,
  c1: number,
  root: string | undefined,
  removeTable: () => boolean
): boolean {
  const grid = buildTableSlotGrid(table);
  if (!grid || c0 < 0 || c1 > grid.w || c0 >= c1) return false;
  if (c0 === 0 && c1 === grid.w) {
    return removeTable();
  }
  const { cellType } = inferTableCellAndRowTypes(table);
  const nextSlots = grid.slots.map((row) =>
    row.filter((_, c) => c < c0 || c >= c1)
  );
  const widths = readTableWidths(table, grid.w);
  const nextWidths = widths ? widths.filter((_, c) => c < c0 || c >= c1) : null;
  const nextRows = buildRowsFromSlots(table, nextSlots, (id) =>
    id >= 0 ? grid.cells[id].node : makeEmptyTableCell(cellType)
  );
  replaceTableRowsInTx(tx, tablePath, table, nextRows, root, nextWidths);
  return true;
}

export function applySlotDuplicateRowInTx(
  tx: Transaction,
  table: ElementNode,
  tablePath: Path,
  anchorCell: TableSlotCell,
  root?: string
): boolean {
  const grid = buildTableSlotGrid(table);
  if (!grid) return false;
  const r0 = anchorCell.r;
  const r1 = anchorCell.r + anchorCell.rs - 1;
  for (const other of grid.cells) {
    if (
      (other.r < r0 && other.r + other.rs - 1 >= r0) ||
      (other.r <= r1 && other.r + other.rs - 1 > r1)
    ) {
      return false;
    }
  }
  const offset = grid.cells.length;
  const copied = grid.slots
    .slice(r0, r1 + 1)
    .map((row) => row.map((id) => (id >= 0 ? id + offset : id)));
  const nextSlots = [
    ...grid.slots.slice(0, r1 + 1).map((row) => [...row]),
    ...copied,
    ...grid.slots.slice(r1 + 1).map((row) => [...row]),
  ];
  const { cellType } = inferTableCellAndRowTypes(table);
  const nextRows = buildRowsFromSlots(table, nextSlots, (id) => {
    if (id < 0) return makeEmptyTableCell(cellType);
    if (id >= offset) {
      return cloneDescendantWithoutIds(grid.cells[id - offset].node);
    }
    return grid.cells[id].node;
  });
  replaceTableRowsInTx(tx, tablePath, table, nextRows, root);
  return true;
}

export function applySlotDuplicateColumnInTx(
  tx: Transaction,
  table: ElementNode,
  tablePath: Path,
  anchorCell: TableSlotCell,
  root?: string
): boolean {
  const grid = buildTableSlotGrid(table);
  if (!grid) return false;
  const c0 = anchorCell.c;
  const c1 = anchorCell.c + anchorCell.cs - 1;
  for (const other of grid.cells) {
    if (
      (other.c < c0 && other.c + other.cs - 1 >= c0) ||
      (other.c <= c1 && other.c + other.cs - 1 > c1)
    ) {
      return false;
    }
  }
  const offset = grid.cells.length;
  const nextSlots = grid.slots.map((row) => [
    ...row.slice(0, c1 + 1),
    ...row.slice(c0, c1 + 1).map((id) => (id >= 0 ? id + offset : id)),
    ...row.slice(c1 + 1),
  ]);
  const widths = readTableWidths(table, grid.w);
  const nextWidths = widths
    ? [
        ...widths.slice(0, c1 + 1),
        ...widths.slice(c0, c1 + 1),
        ...widths.slice(c1 + 1),
      ]
    : null;
  const { cellType } = inferTableCellAndRowTypes(table);
  const nextRows = buildRowsFromSlots(table, nextSlots, (id) => {
    if (id < 0) return makeEmptyTableCell(cellType);
    if (id >= offset) {
      return cloneDescendantWithoutIds(grid.cells[id - offset].node);
    }
    return grid.cells[id].node;
  });
  replaceTableRowsInTx(tx, tablePath, table, nextRows, root, nextWidths);
  return true;
}

export function applySlotMoveRowInTx(
  tx: Transaction,
  table: ElementNode,
  tablePath: Path,
  from: number,
  to: number,
  root?: string
): boolean {
  const grid = buildTableSlotGrid(table);
  if (!grid) return false;
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from === to ||
    from < 0 ||
    from >= grid.h ||
    to < 0 ||
    to >= grid.h
  ) {
    return false;
  }
  for (let c = 0; c < grid.w; c += 1) {
    const id = grid.slots[from][c];
    if (id >= 0 && grid.cells[id].rs > 1) return false;
  }
  const gap = to > from ? to + 1 : to;
  for (const cell of grid.cells) {
    if (cell.r < gap && cell.r + cell.rs > gap) return false;
  }
  const nextSlots = grid.slots.map((row) => [...row]);
  const [moved] = nextSlots.splice(from, 1);
  nextSlots.splice(to, 0, moved);
  const { cellType } = inferTableCellAndRowTypes(table);
  const nextRows = buildRowsFromSlots(table, nextSlots, (id) =>
    id >= 0 ? grid.cells[id].node : makeEmptyTableCell(cellType)
  );
  replaceTableRowsInTx(tx, tablePath, table, nextRows, root);
  return true;
}

export function applySlotMoveColumnInTx(
  tx: Transaction,
  table: ElementNode,
  tablePath: Path,
  from: number,
  to: number,
  root?: string
): boolean {
  const grid = buildTableSlotGrid(table);
  if (!grid) return false;
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from === to ||
    from < 0 ||
    from >= grid.w ||
    to < 0 ||
    to >= grid.w
  ) {
    return false;
  }
  for (let r = 0; r < grid.h; r += 1) {
    const id = grid.slots[r][from];
    if (id >= 0 && grid.cells[id].cs > 1) return false;
  }
  const gap = to > from ? to + 1 : to;
  for (const cell of grid.cells) {
    if (cell.c < gap && cell.c + cell.cs > gap) return false;
  }
  const nextSlots = grid.slots.map((row) => {
    const next = [...row];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    return next;
  });
  const widths = readTableWidths(table, grid.w);
  let nextWidths: number[] | null = null;
  if (widths) {
    nextWidths = [...widths];
    const [movedW] = nextWidths.splice(from, 1);
    nextWidths.splice(to, 0, movedW);
  }
  const { cellType } = inferTableCellAndRowTypes(table);
  const nextRows = buildRowsFromSlots(table, nextSlots, (id) =>
    id >= 0 ? grid.cells[id].node : makeEmptyTableCell(cellType)
  );
  replaceTableRowsInTx(tx, tablePath, table, nextRows, root, nextWidths);
  return true;
}

export function applySlotMergeInTx(
  tx: Transaction,
  table: ElementNode,
  tablePath: Path,
  rect: TableSlotRect,
  root?: string
): boolean {
  const grid = buildTableSlotGrid(table);
  if (!grid) return false;
  if (
    rect.r0 < 0 ||
    rect.c0 < 0 ||
    rect.r1 > grid.h ||
    rect.c1 > grid.w ||
    rect.r1 <= rect.r0 ||
    rect.c1 <= rect.c0
  ) {
    return false;
  }
  const covered = grid.cells.filter(
    (cell) =>
      cell.r >= rect.r0 &&
      cell.r + cell.rs <= rect.r1 &&
      cell.c >= rect.c0 &&
      cell.c + cell.cs <= rect.c1
  );
  if (covered.length < 2) return false;

  const keep = covered[0];
  const mergedChildren = covered.flatMap((cell) => cell.node.children);
  const mergedCell: ElementNode = {
    ...keep.node,
    children:
      mergedChildren.length > 0
        ? mergedChildren
        : [{ children: [{ text: '' }], type: 'paragraph' }],
  };

  const nextSlots = grid.slots.map((row, r) =>
    row.map((id, c) =>
      r >= rect.r0 && r < rect.r1 && c >= rect.c0 && c < rect.c1 ? keep.id : id
    )
  );

  const { cellType } = inferTableCellAndRowTypes(table);
  const nextRows = buildRowsFromSlots(table, nextSlots, (id) => {
    if (id === keep.id) return mergedCell;
    return id >= 0 ? grid.cells[id].node : makeEmptyTableCell(cellType);
  });
  replaceTableRowsInTx(tx, tablePath, table, nextRows, root);

  // Locate merged cell in the updated table and select its full contents.
  const keepCellIdx = nextRows[rect.r0]?.children.findIndex(
    (child) => isElementNode(child) && child.children === mergedCell.children
  );
  const targetCellPath: Path = [
    ...tablePath,
    rect.r0,
    keepCellIdx !== undefined && keepCellIdx >= 0 ? keepCellIdx : keep.cellIdx,
  ];
  const startPt = tx.points.start(targetCellPath, root);
  const endPt = tx.points.end(targetCellPath, root);
  if (startPt && endPt) {
    tx.setSelection({
      anchor: startPt,
      focus: endPt,
      kind: 'text',
      ...(root ? { root } : {}),
    });
  }
  return true;
}

function findTableAndCellAtPath(
  doc: ReturnType<Transaction['getValue']>,
  path: Path,
  root?: string
): {
  readonly cell: TableSlotCell;
  readonly cellPath: Path;
  readonly grid: TableSlotGrid;
  readonly table: ElementNode;
  readonly tablePath: Path;
} | null {
  for (let depth = path.length; depth >= 1; depth -= 1) {
    const prefix = path.slice(0, depth);
    const node = getNodeAtDoc(doc, prefix, root);
    if (node && isElementNode(node) && node.type === 'table') {
      if (path.length < depth + 2) return null;
      const grid = buildTableSlotGrid(node);
      if (!grid) return null;
      const r = path[depth];
      const c = path[depth + 1];
      const cell = grid.byPhysical.get(`${r}:${c}`);
      if (!cell) return null;
      return {
        cell,
        cellPath: path.slice(0, depth + 2),
        grid,
        table: node,
        tablePath: prefix,
      };
    }
  }
  return null;
}

function samePath(a: Path, b: Path): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function replaceCellChildrenInTx(
  tx: Transaction,
  cellPath: Path,
  nextChildren: readonly Descendant[],
  root?: string
): void {
  const doc = tx.getValue();
  const cellNode = getNodeAtDoc(doc, cellPath, root);
  if (!cellNode || !isElementNode(cellNode)) return;
  const oldLen = cellNode.children.length;
  const safeChildren: readonly Descendant[] =
    nextChildren.length > 0
      ? nextChildren.map((child) => cloneDescendantWithoutIds(child))
      : [{ children: [{ text: '' }], type: 'paragraph' }];
  tx.insertNodes(cellPath, 0, safeChildren, root);
  if (oldLen > 0) {
    tx.removeNodes(cellPath, safeChildren.length, oldLen, root);
  }
}

function extractSliceContent(rawSlice: unknown): readonly Descendant[] {
  if (!rawSlice || typeof rawSlice !== 'object') return [];
  const rec = rawSlice as Readonly<Record<string, unknown>>;
  if (Array.isArray(rec.content)) return rec.content as readonly Descendant[];
  if (Array.isArray(rec.fragment)) return rec.fragment as readonly Descendant[];
  if (typeof rec.toJSON === 'function') {
    const json = (rec.toJSON as () => Readonly<Record<string, unknown>>)();
    if (Array.isArray(json.content)) {
      return json.content as readonly Descendant[];
    }
  }
  return [];
}

function applyPasteTableIntoCellInTx(
  tx: Transaction,
  table: ElementNode,
  tablePath: Path,
  grid: TableSlotGrid,
  targetCell: TableSlotCell,
  pastedTable: ElementNode,
  root?: string
): boolean {
  const pastedGrid = buildTableSlotGrid(pastedTable);
  if (!pastedGrid) return false;
  const { cellType } = inferTableCellAndRowTypes(table);

  const nextSlots = grid.slots.map((row, r) =>
    row.map((id, c) =>
      id === targetCell.id && (r !== targetCell.r || c !== targetCell.c)
        ? -1 - (r * grid.w + c)
        : id
    )
  );

  const pastedOrigin = pastedGrid.cells[0];
  const pastedBlocks: readonly Descendant[] =
    pastedOrigin && pastedOrigin.node.children.length > 0
      ? pastedOrigin.node.children.map((child) =>
          cloneDescendantWithoutIds(child)
        )
      : [{ children: [{ text: '' }], type: 'paragraph' }];

  const nextRows = buildRowsFromSlots(table, nextSlots, (id) => {
    if (id === targetCell.id) {
      return {
        ...targetCell.node,
        children: pastedBlocks,
      };
    }
    return id >= 0 ? grid.cells[id].node : makeEmptyTableCell(cellType);
  });
  replaceTableRowsInTx(tx, tablePath, table, nextRows, root);
  return true;
}

export function handleTableTxCommand(
  tx: Transaction,
  cmdName: string,
  rawInput?: unknown
): boolean | undefined {
  const input = (rawInput ?? {}) as Readonly<Record<string, unknown>>;
  const doc = tx.getValue();
  const sel = tx.selection();
  const root =
    sel && 'root' in sel && typeof sel.root === 'string' && sel.root !== 'main'
      ? sel.root
      : undefined;

  if (cmdName === 'insertText') {
    const text = typeof input.text === 'string' ? input.text : '';
    const opts = input.options as Readonly<Record<string, unknown>> | undefined;
    const at = opts?.at as
      | Readonly<{
          anchor?: Readonly<{ offset: number; path: Path }>;
          focus?: Readonly<{ offset: number; path: Path }>;
        }>
      | undefined;
    if (at?.anchor?.path && at.focus?.path) {
      const aHit = findTableAndCellAtPath(doc, at.anchor.path, root);
      const fHit = findTableAndCellAtPath(doc, at.focus.path, root);
      if (
        aHit &&
        fHit &&
        samePath(aHit.tablePath, fHit.tablePath) &&
        aHit.cell.id !== fHit.cell.id
      ) {
        const rect = expandUncrossedTableRect(aHit.grid, aHit.cell, fHit.cell);
        for (const cell of aHit.grid.cells) {
          const inRect =
            cell.r >= rect.r0 &&
            cell.r + cell.rs <= rect.r1 &&
            cell.c >= rect.c0 &&
            cell.c + cell.cs <= rect.c1;
          if (!inRect) continue;
          const cellPath: Path = [...aHit.tablePath, cell.rowIdx, cell.cellIdx];
          replaceCellChildrenInTx(
            tx,
            cellPath,
            cell.id === fHit.cell.id
              ? [{ children: [{ text }], type: 'paragraph' }]
              : [{ children: [{ text: '' }], type: 'paragraph' }],
            root
          );
        }
        return true;
      }
    }
  }

  if (sel?.kind === 'node' && sel.paths.length > 0) {
    const pickedHits = sel.paths
      .map((p) => findTableAndCellAtPath(doc, p, root))
      .filter((h): h is NonNullable<typeof h> => h !== null);
    if (
      pickedHits.length > 0 &&
      pickedHits.every((h) => samePath(h.tablePath, pickedHits[0].tablePath))
    ) {
      const base = pickedHits[0];
      let rect = expandUncrossedTableRect(base.grid, base.cell, base.cell);
      for (let i = 1; i < pickedHits.length; i += 1) {
        const mergedAnchor = base.grid.cells.find(
          (c) => c.r === rect.r0 && c.c === rect.c0
        );
        const expanded = expandUncrossedTableRect(
          base.grid,
          mergedAnchor ?? base.cell,
          pickedHits[i].cell
        );
        rect = {
          c0: Math.min(rect.c0, expanded.c0),
          c1: Math.max(rect.c1, expanded.c1),
          r0: Math.min(rect.r0, expanded.r0),
          r1: Math.max(rect.r1, expanded.r1),
        };
      }
      const covered = base.grid.cells.filter(
        (cell) =>
          cell.r >= rect.r0 &&
          cell.r + cell.rs <= rect.r1 &&
          cell.c >= rect.c0 &&
          cell.c + cell.cs <= rect.c1
      );

      if (cmdName === 'deleteSlice' || cmdName === 'delete') {
        for (const cell of covered) {
          replaceCellChildrenInTx(
            tx,
            [...base.tablePath, cell.rowIdx, cell.cellIdx],
            [{ children: [{ text: '' }], type: 'paragraph' }],
            root
          );
        }
        return true;
      }
      if (cmdName === 'insertText') {
        const text = typeof input.text === 'string' ? input.text : '';
        const focusPath =
          'focusPath' in sel && Array.isArray(sel.focusPath)
            ? (sel.focusPath as Path)
            : sel.paths.at(-1);
        const focusHit = focusPath
          ? findTableAndCellAtPath(doc, focusPath, root)
          : null;
        const focusId = focusHit?.cell.id ?? base.cell.id;
        for (const cell of covered) {
          replaceCellChildrenInTx(
            tx,
            [...base.tablePath, cell.rowIdx, cell.cellIdx],
            cell.id === focusId
              ? [{ children: [{ text }], type: 'paragraph' }]
              : [{ children: [{ text: '' }], type: 'paragraph' }],
            root
          );
        }
        return true;
      }
      if (cmdName === 'replaceSlice') {
        const content = extractSliceContent(input.slice);
        const pastedTable = content.find(
          (node): node is ElementNode =>
            isElementNode(node) && node.type === 'table'
        );
        if (pastedTable) {
          return applyPasteTableIntoCellInTx(
            tx,
            base.table,
            base.tablePath,
            base.grid,
            base.cell,
            pastedTable,
            root
          );
        }
        const blocks = content.filter(isElementNode);
        for (const cell of covered) {
          replaceCellChildrenInTx(
            tx,
            [...base.tablePath, cell.rowIdx, cell.cellIdx],
            cell.id === base.cell.id && blocks.length > 0
              ? blocks
              : [{ children: [{ text: '' }], type: 'paragraph' }],
            root
          );
        }
        return true;
      }
    }
  }

  if (sel?.kind === 'text') {
    const aHit = findTableAndCellAtPath(doc, sel.anchor.path, root);
    const fHit = findTableAndCellAtPath(doc, sel.focus.path, root);
    if (aHit && fHit && samePath(aHit.tablePath, fHit.tablePath)) {
      if (aHit.cell.id !== fHit.cell.id) {
        const rect = expandUncrossedTableRect(aHit.grid, aHit.cell, fHit.cell);
        const covered = aHit.grid.cells.filter(
          (cell) =>
            cell.r >= rect.r0 &&
            cell.r + cell.rs <= rect.r1 &&
            cell.c >= rect.c0 &&
            cell.c + cell.cs <= rect.c1
        );
        if (cmdName === 'deleteSlice' || cmdName === 'delete') {
          for (const cell of covered) {
            replaceCellChildrenInTx(
              tx,
              [...aHit.tablePath, cell.rowIdx, cell.cellIdx],
              [{ children: [{ text: '' }], type: 'paragraph' }],
              root
            );
          }
          const pt = tx.points.start(aHit.cellPath, root);
          if (pt) {
            tx.setSelection({
              anchor: pt,
              focus: pt,
              kind: 'text',
              ...(root ? { root } : {}),
            });
          }
          return true;
        }
        if (cmdName === 'insertText') {
          const text = typeof input.text === 'string' ? input.text : '';
          for (const cell of covered) {
            replaceCellChildrenInTx(
              tx,
              [...aHit.tablePath, cell.rowIdx, cell.cellIdx],
              cell.id === fHit.cell.id
                ? [{ children: [{ text }], type: 'paragraph' }]
                : [{ children: [{ text: '' }], type: 'paragraph' }],
              root
            );
          }
          return true;
        }
      } else {
        const isCollapsed =
          samePath(sel.anchor.path, sel.focus.path) &&
          sel.anchor.offset === sel.focus.offset;
        if (cmdName === 'delete' && isCollapsed) {
          const direction =
            input.direction === 'forward' ? 'forward' : 'backward';
          const edgePt =
            direction === 'forward'
              ? tx.points.end(aHit.cellPath, root)
              : tx.points.start(aHit.cellPath, root);
          if (
            edgePt &&
            samePath(edgePt.path, sel.anchor.path) &&
            edgePt.offset === sel.anchor.offset
          ) {
            return true;
          }
        }
        if (cmdName === 'replaceSlice') {
          const content = extractSliceContent(input.slice);
          const pastedTable = content.find(
            (node): node is ElementNode =>
              isElementNode(node) && node.type === 'table'
          );
          if (pastedTable) {
            return applyPasteTableIntoCellInTx(
              tx,
              aHit.table,
              aHit.tablePath,
              aHit.grid,
              aHit.cell,
              pastedTable,
              root
            );
          }
        }
      }
    }
  }

  return undefined;
}
