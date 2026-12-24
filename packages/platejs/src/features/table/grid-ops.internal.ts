import {
  AuthoredPolicyPort,
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  type Path,
  type Transaction,
  selectionGrid,
  nodesReplaceChildren,
  nodesInsert,
  nodesMove,
  nodesSet,
} from '../../core';
import {
  buildTableSlotGrid,
  isRowNode,
  planColumnInsertion,
  type TableSlotCell,
  type TableSlotRect,
} from './grid-layout.internal';
import {
  buildRowsFromSlots,
  copyTableTile,
  inferTableCellAndRowTypes,
  makeEmptyTableCell,
  readTableWidths,
  replaceTableRowsInTx,
} from './grid-slot-helpers.internal';

export {
  applyTablePasteInTx,
  handleTableTxCommand,
} from './grid-paste.internal';
export { copyTableTile } from './grid-slot-helpers.internal';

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
    nodesInsert(
      tx,
      [
        {
          children: Array.from({ length: grid.w }, (_, col) => createCell(col)),
          type: rowType,
        },
      ],
      { at: [...tablePath, clamped], root }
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
      nodesInsert(tx, [makeEmptyTableCell(cellType)], {
        at: [...tablePath, rowIndex, column],
        root,
      });
    }
    if (nextWidths) {
      nodesSet(
        tx,
        { colSizes: nextWidths, columnWidths: nextWidths },
        { at: tablePath, root }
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
      nodesSet(
        tx,
        { rowSpan: span > 1 ? span : undefined },
        { at: [...tablePath, cell.rowIdx, cell.cellIdx], root }
      );
      if (cell.r >= r0) shifted.push(cell);
    }
    // Move from right to left so the original cell indices remain valid.
    shifted.sort((a, b) => b.c - a.c);
    let insert = nextRow.length;
    for (const cell of shifted) {
      while (insert > 0 && nextRow[insert - 1].c > cell.c) insert -= 1;
      nodesMove(tx, {
        at: [...tablePath, cell.rowIdx, cell.cellIdx],
        to: [...tablePath, r1, insert],
        root,
      });
    }
    nodesReplaceChildren(tx, [], {
      at: tablePath,
      count: r1 - r0,
      index: r0,
      root,
    });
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
  nodesReplaceChildren(tx, [], { at: rowPath, count: 1, index, root });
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
  nodesInsert(tx, copies, { at: [...tablePath, r1 + 1], root });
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
    nodesInsert(tx, copies.slice(start, end), {
      at: [...tablePath, row, source[end - 1].cellIdx + 1],
      root,
    });
    start = end;
  }
  const widths = table.columnWidths ?? table.colSizes;
  if (Array.isArray(widths)) {
    const next = Array.from({ length: grid.w }, (_, i) => widths[i] ?? null);
    next.splice(c1 + 1, 0, ...next.slice(c0, c1 + 1));
    nodesSet(
      tx,
      { columnWidths: next, colSizes: next },
      { at: tablePath, root }
    );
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
  nodesMove(tx, { at: [...tablePath, from], to: [...tablePath, to], root });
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
    nodesMove(tx, {
      at: [...row, cell.cellIdx],
      to: [...row, positions[cell.rowIdx]],
      root,
    });
  }
  const stored = Array.isArray(table.columnWidths)
    ? table.columnWidths
    : Array.isArray(table.colSizes)
      ? table.colSizes
      : null;
  if (stored) {
    const widths = Array.from({ length: grid.w }, (_, i) => stored[i] ?? null);
    const [moved] = widths.splice(from, 1);
    widths.splice(to, 0, moved);
    const patch: Record<string, unknown> = {};
    if (Array.isArray(table.columnWidths)) patch.columnWidths = widths;
    if (Array.isArray(table.colSizes)) patch.colSizes = widths;
    nodesSet(tx, patch, { at: tablePath, root });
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
  nodesReplaceChildren(tx, nextRows.slice(rect.r0, rect.r1), {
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
    selectionGrid({
      anchorCellPath: targetCellPath,
      focusCellPath: targetCellPath,
      root,
    })
  );
  return true;
}
