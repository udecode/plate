import {
  cloneValue,
  AuthoredPolicyPort,
  type Editor,
  type Descendant,
  type ContentSlice,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  SelectionApi,
  type Transaction,
} from '../../core';
import {
  buildTableSlotGrid,
  expandUncrossedTableRect,
  isRowNode,
  planColumnInsertion,
  planPreparedTablePaste,
  prepareTablePaste,
  type TableSlotCell,
  type TableSlotGrid,
  type TableSlotRect,
  withSpans,
} from './grid-layout.internal';

function inferTableCellAndRowTypes(table: ElementNode): {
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

function makeEmptyTableCell(
  cellType: 'tableCell' | 'td' | 'th' = 'tableCell'
): ElementNode {
  return {
    children: [{ children: [{ text: '' }], type: 'paragraph' }],
    ...(cellType === 'th' ? { header: true } : {}),
    type: cellType,
  };
}

function cloneDescendantWithoutIds<T extends Descendant>(node: T): T {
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
  nextWidths?: ReadonlyArray<number | null> | null
): void {
  tx.nodes.replaceChildren(nextRows, {
    at: tablePath,
    count: table.children.length,
    root,
  });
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
  const { cellType, rowType } = inferTableCellAndRowTypes(table);
  const createCell = (col: number) => {
    const header =
      clamped === 0
        ? grid.cells[grid.slots[0][col]]?.node.header === true
        : grid.h > 1 &&
          grid.slots.every((row) => grid.cells[row[col]]?.node.header === true);
    const cell = makeEmptyTableCell(cellType);
    return header ? { ...cell, header: true } : cell;
  };
  if (grid.cells.every((cell) => cell.rs === 1)) {
    tx.insertNodes(
      tablePath,
      clamped,
      [
        {
          children: Array.from({ length: grid.w }, (_, col) => createCell(col)),
          type: rowType,
        },
      ],
      root
    );
    return true;
  }

  const insertedRow: number[] = [];
  const newCells: ElementNode[] = [];
  for (let c = 0; c < grid.w; c += 1) {
    const above = clamped > 0 ? grid.slots[clamped - 1][c] : -1;
    const below = clamped < grid.h ? grid.slots[clamped][c] : -1;
    if (above >= 0 && above === below) {
      insertedRow.push(above);
    } else {
      insertedRow.push(-newCells.push(createCell(c)));
    }
  }

  const nextSlots: number[][] = [
    ...grid.slots.slice(0, clamped).map((row) => [...row]),
    insertedRow,
    ...grid.slots.slice(clamped).map((row) => [...row]),
  ];

  const nextRows = buildRowsFromSlots(table, nextSlots, (id) =>
    id >= 0 ? grid.cells[id].node : newCells[-id - 1]
  );
  replaceTableRowsInTx(tx, tablePath, table, nextRows, root);
  return true;
}

export function applySlotInsertColumnInTx(
  tx: Transaction,
  table: ElementNode,
  tablePath: Path,
  targetCol: number,
  root?: string,
  options: { defaultTableWidth?: number; minColumnWidth?: number } = {}
): boolean {
  const grid = buildTableSlotGrid(table);
  if (!grid) return false;
  const clamped = Math.max(0, Math.min(targetCol, grid.w));
  const { cellType } = inferTableCellAndRowTypes(table);

  const insertions = planColumnInsertion(grid, clamped);

  const stored = table.columnWidths ?? table.colSizes;
  let nextWidths: Array<number | null> | null = null;
  if (Array.isArray(stored)) {
    nextWidths = Array.from({ length: grid.w }, (_, index) => {
      const width = stored[index];
      return typeof width === 'number' && Number.isFinite(width) && width > 0
        ? width
        : null;
    });
    nextWidths.splice(
      clamped,
      0,
      nextWidths[Math.min(clamped, grid.w - 1)] ?? null
    );
    const total = options.defaultTableWidth;
    if (total && total > 0) {
      const minimum = options.minColumnWidth ?? 48;
      const resolved = nextWidths.map((width) => width ?? total / (grid.w + 1));
      const sum = resolved.reduce((a, b) => a + b, 0);
      if (sum > total && nextWidths.some((width) => width !== null)) {
        nextWidths = resolved.map((width) =>
          Math.max(minimum, Math.floor((width * total) / sum))
        );
      }
    }
  }

  if (
    grid.cells.length === grid.h * grid.w &&
    grid.cells.every((cell) => cell.cs === 1 && cell.rs === 1)
  ) {
    for (const { rowIndex, column } of insertions) {
      tx.insertNodes(
        [...tablePath, rowIndex],
        column,
        [makeEmptyTableCell(cellType)],
        root
      );
    }
    if (nextWidths) {
      tx.setNodeProps(
        tablePath,
        { colSizes: nextWidths, columnWidths: nextWidths },
        root
      );
    }
  } else {
    const nextSlots = insertions.map(({ cell, column, rowIndex }) => {
      const row = grid.slots[rowIndex];
      return [...row.slice(0, column), cell, ...row.slice(column)];
    });
    const nextRows = buildRowsFromSlots(table, nextSlots, (id) =>
      id >= 0 ? grid.cells[id].node : makeEmptyTableCell(cellType)
    );
    replaceTableRowsInTx(tx, tablePath, table, nextRows, root, nextWidths);
  }
  return true;
}

export function applySlotRemoveRowsInTx(
  tx: Transaction,
  table: ElementNode,
  tablePath: Path,
  r0: number,
  r1: number,
  root: string | undefined,
  removeTable: () => boolean,
  suggesting: boolean
): boolean {
  const grid = buildTableSlotGrid(table);
  if (!grid || r0 < 0 || r1 > grid.h || r0 >= r1) return false;
  if (r0 === 0 && r1 === grid.h) {
    return removeTable();
  }
  if (!suggesting || grid.cells.every((cell) => cell.rs === 1)) {
    const shifted: TableSlotCell[] = [];
    const nextRow: TableSlotCell[] = [];
    for (const cell of grid.cells) {
      if (cell.r === r1) nextRow.push(cell);
      const overlap = Math.min(cell.r + cell.rs, r1) - Math.max(cell.r, r0);
      if (overlap <= 0 || overlap === cell.rs) continue;
      const span = cell.rs - overlap;
      tx.setNodeProps(
        [...tablePath, cell.rowIdx, cell.cellIdx],
        { rowSpan: span > 1 ? span : undefined },
        root
      );
      if (cell.r >= r0) shifted.push(cell);
    }
    // Move from right to left so the original cell indices remain valid.
    shifted.sort((a, b) => b.c - a.c);
    let insert = nextRow.length;
    for (const cell of shifted) {
      while (insert > 0 && nextRow[insert - 1].c > cell.c) insert -= 1;
      tx.moveNode(
        [...tablePath, cell.rowIdx, cell.cellIdx],
        [...tablePath, r1, insert],
        root,
        root
      );
    }
    tx.removeNodes(tablePath, r0, r1 - r0, root);
    return true;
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

export function removeTableCellInTx(
  tx: Transaction,
  rowPath: Path,
  index: number,
  root?: string
) {
  const row = getNodeAtDoc(tx.getValue(), rowPath, root);
  if (
    !isElementNode(row) ||
    !isRowNode(row) ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= row.children.length
  ) {
    throw new RangeError('Table cell index is outside the row');
  }
  tx.removeNodes(rowPath, index, 1, root);
}

export function applySlotRemoveColumnsInTx(
  tx: Transaction,
  table: ElementNode,
  tablePath: Path,
  c0: number,
  endColumn: number,
  root: string | undefined,
  removeTable: () => boolean
): boolean {
  const grid = buildTableSlotGrid(table);
  if (!grid || c0 < 0 || c0 >= grid.w || c0 >= endColumn) return false;
  const c1 = Math.min(grid.w, endColumn);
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

function duplicateTableNodes(
  editor: Editor,
  tx: Transaction,
  children: readonly Descendant[]
) {
  const authored = editor.getPort(AuthoredPolicyPort);
  const projected =
    authored?.project({ children }, 'proposed').children ?? children;
  const copies = copyTableTile(tx, projected, tx.getValue().roots);
  const unlock = (node: Descendant) => {
    if (!isElementNode(node)) return;
    delete (node as Record<string, unknown>).locked;
    node.children.forEach(unlock);
  };
  copies.forEach(unlock);
  return copies;
}

export function applySlotDuplicateRowInTx(
  editor: Editor,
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
  const copies = duplicateTableNodes(
    editor,
    tx,
    table.children.slice(r0, r1 + 1)
  );
  if (!copies.length) return false;
  tx.insertNodes(tablePath, r1 + 1, copies, root);
  return true;
}

export function applySlotDuplicateColumnInTx(
  editor: Editor,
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
  const source = grid.cells.filter((cell) => cell.c >= c0 && cell.c <= c1);
  const copies = duplicateTableNodes(
    editor,
    tx,
    source.map((cell) => cell.node)
  );
  if (copies.length !== source.length) return false;
  for (let start = 0; start < source.length;) {
    const row = source[start].rowIdx;
    let end = start + 1;
    while (end < source.length && source[end].rowIdx === row) end += 1;
    tx.insertNodes(
      [...tablePath, row],
      source[end - 1].cellIdx + 1,
      copies.slice(start, end),
      root
    );
    start = end;
  }
  const widths = table.columnWidths ?? table.colSizes;
  if (Array.isArray(widths)) {
    const next = Array.from({ length: grid.w }, (_, i) => widths[i] ?? null);
    next.splice(c1 + 1, 0, ...next.slice(c0, c1 + 1));
    tx.setNodeProps(tablePath, { columnWidths: next, colSizes: next }, root);
  }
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
  tx.moveNode([...tablePath, from], [...tablePath, to], root, root);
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
  // The target slot can be covered by an earlier row's span. Only anchors
  // occupy physical child positions, and moveNode addresses the post-removal gap.
  const positions = new Int32Array(grid.h);
  for (const cell of grid.cells) {
    if (cell.c < gap && cell.c !== from) positions[cell.rowIdx] += 1;
  }
  for (const cell of grid.cells) {
    if (cell.c !== from || positions[cell.rowIdx] === cell.cellIdx) continue;
    const row = [...tablePath, cell.rowIdx];
    tx.moveNode(
      [...row, cell.cellIdx],
      [...row, positions[cell.rowIdx]],
      root,
      root
    );
  }
  if (Array.isArray(table.columnWidths)) {
    const original = table.columnWidths;
    const widths = Array.from(
      { length: grid.w },
      (_, i) => original[i] ?? null
    );
    const [moved] = widths.splice(from, 1);
    widths.splice(to, 0, moved);
    tx.setNodeProps(tablePath, { columnWidths: widths }, root);
  }
  return true;
}

export function hasDefaultCellContent(cell: ElementNode) {
  const block = cell.children[0];
  return (
    cell.children.length === 1 &&
    isElementNode(block) &&
    block.type === 'paragraph' &&
    Object.keys(block).every(
      (key) => key === 'type' || key === 'id' || key === 'children'
    ) &&
    block.children.every(
      (child) => child.text === '' && Object.keys(child).length === 1
    )
  );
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
  const mergedChildren = covered.flatMap(({ node }) =>
    hasDefaultCellContent(node) ? [] : node.children
  );
  const mergedCell: ElementNode = {
    ...keep.node,
    children: mergedChildren.length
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
  tx.nodes.replaceChildren(nextRows.slice(rect.r0, rect.r1), {
    at: tablePath,
    index: rect.r0,
    count: rect.r1 - rect.r0,
    root,
  });

  // Suggested merges retain the replaced rows ahead of the live band.
  const updated = getNodeAtDoc(tx.getValue(), tablePath, root);
  if (!updated || !isElementNode(updated) || updated === table) return false;
  const retained = updated.children.length - table.children.length;
  const keepCellIdx = nextRows[rect.r0]?.children.findIndex(
    (child) => isElementNode(child) && child.children === mergedCell.children
  );
  const targetCellPath: Path = [
    ...tablePath,
    rect.r0 + retained,
    keepCellIdx !== undefined && keepCellIdx >= 0 ? keepCellIdx : keep.cellIdx,
  ];
  tx.setSelection(
    SelectionApi.grid({
      anchorCellPath: targetCellPath,
      focusCellPath: targetCellPath,
      root,
    })
  );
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

// A tile is one copy scope. Resolve forward references only after all of its IDs exist.
export function copyTableTile<T extends Descendant>(
  tx: Transaction,
  nodes: readonly T[],
  roots?: ContentSlice['roots'],
  rootCopies = new Map<string, string>()
): T[] {
  const copies = nodes.map((node) => cloneDescendantWithoutIds(node));
  const renamed = new Map<string, Map<unknown, unknown>>();
  const references: Array<() => void> = [];
  const visit = (node: Descendant) => {
    if (!isElementNode(node)) return;
    const props = node as Record<string, unknown>;
    if (roots && node.childRoots && typeof node.childRoots === 'object') {
      const owned = node.childRoots as Record<string, string>;
      for (const [slot, name] of Object.entries(owned)) {
        if (!Object.hasOwn(roots, name)) continue;
        let copy = rootCopies.get(name);
        if (!copy) {
          let suffix = 1;
          while (
            Object.hasOwn(tx.getValue().roots ?? {}, `${name}:copy:${suffix}`)
          ) {
            suffix += 1;
          }
          copy = `${name}:copy:${suffix}`;
          rootCopies.set(name, copy);
          tx.createRoot(
            copy,
            copyTableTile(tx, roots[name], roots, rootCopies)
          );
        }
        owned[slot] = copy;
      }
    }
    for (const key of Object.keys(node)) {
      if (key === 'children' || key === 'type') continue;
      const descriptor = tx.schema.property(node.type, key);
      const generate = descriptor?.value?.opts?.generate;
      if (descriptor?.unique && typeof generate === 'function') {
        const ids = renamed.get(key) ?? new Map();
        const value = generate();
        ids.set(props[key], value);
        renamed.set(key, ids);
        props[key] = value;
      }
      const ref = descriptor?.references;
      if (typeof ref?.map === 'function') {
        references.push(() => {
          props[key] = ref.map(props[key], (id: unknown) =>
            renamed.get(ref.key)?.get(id)
          );
        });
      }
    }
    node.children.forEach(visit);
  };
  copies.forEach(visit);
  for (const resolve of references) resolve();
  return copies;
}

export function applyTablePasteInTx(
  tx: Transaction,
  table: ElementNode,
  tablePath: Path,
  grid: TableSlotGrid,
  rect: TableSlotRect,
  pastedTable: ElementNode,
  root?: string,
  expand = true,
  roots?: ContentSlice['roots']
): boolean {
  const { cellType, rowType } = inferTableCellAndRowTypes(table);
  const multiple =
    grid.slots[rect.r0][rect.c0] !== grid.slots[rect.r1 - 1][rect.c1 - 1];
  const source = prepareTablePaste(
    { content: [pastedTable] },
    {
      createCell: () => makeEmptyTableCell(cellType),
      createRow: () => ({ children: [], type: rowType }),
      tableType: 'table',
      ...(multiple
        ? { maxHeight: rect.r1 - rect.r0, maxWidth: rect.c1 - rect.c0 }
        : {}),
    }
  );
  if (!source) return false;
  const endRow = multiple ? rect.r1 : rect.r0 + source.height;
  const endCol = multiple ? rect.c1 : rect.c0 + source.width;
  const height = Math.max(grid.h, endRow);
  const width = Math.max(grid.w, endCol);
  if (
    (!expand && (width > grid.w || height > grid.h)) ||
    height * width > 250_000
  ) {
    return false;
  }
  const cells = grid.cells.map((cell) => cell.node);
  const plan = planPreparedTablePaste(grid, tablePath, source, {
    ...rect,
    r1: endRow,
    c1: endCol,
  });
  const slots = Array.from({ length: height }, (_, r) =>
    Array.from({ length: width }, (_column, c) => {
      const id = grid.slots[r]?.[c] ?? -1;
      return id < 0 ? -1 - r * width - c : id;
    })
  );
  for (const { path, columns } of plan.operations) {
    const row = path[tablePath.length];
    for (const col of columns) slots[row][col] = -1 - row * width - col;
  }
  for (const { placements } of plan.placementGroups) {
    const offset = cells.length;
    for (const copy of copyTableTile(tx, source.cells, roots)) cells.push(copy);
    for (const { at, sourceIndex } of placements) {
      slots[at[tablePath.length]][at[tablePath.length + 1]] =
        offset + sourceIndex;
    }
  }
  const nextRows = buildRowsFromSlots(table, slots, (id) =>
    id < 0 ? makeEmptyTableCell(cellType) : cells[id]
  );
  const widths = width > grid.w ? readTableWidths(table, grid.w) : null;
  if (widths) {
    const lastWidth = widths[grid.w - 1];
    while (widths.length < width) widths.push(lastWidth);
  }
  replaceTableRowsInTx(tx, tablePath, table, nextRows, root, widths);
  const nextGrid = buildTableSlotGrid({ ...table, children: nextRows });
  if (nextGrid) {
    const first = nextGrid.cells[nextGrid.slots[rect.r0][rect.c0]];
    const last = nextGrid.cells[nextGrid.slots[endRow - 1][endCol - 1]];
    const focus = tx.points.end(
      [...tablePath, last.rowIdx, last.cellIdx],
      root
    );
    const anchor =
      first === last
        ? focus
        : tx.points.start([...tablePath, first.rowIdx, first.cellIdx], root);
    if (anchor && focus) {
      tx.setSelection({
        kind: 'text',
        anchor,
        focus,
        ...(root ? { root } : {}),
      });
    }
  }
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
      if (cmdName === 'replaceSlice') {
        const content = extractSliceContent(input.slice);
        const pastedTable = content.find(
          (node): node is ElementNode =>
            isElementNode(node) && node.type === 'table'
        );
        if (pastedTable) {
          return applyTablePasteInTx(
            tx,
            base.table,
            base.tablePath,
            base.grid,
            rect,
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
            return applyTablePasteInTx(
              tx,
              aHit.table,
              aHit.tablePath,
              aHit.grid,
              expandUncrossedTableRect(aHit.grid, aHit.cell, aHit.cell),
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
