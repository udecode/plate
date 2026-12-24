import {
  type ContentSlice,
  type Descendant,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  type Path,
  type Transaction,
  pointsEnd,
  pointsStart,
  nodesInsert,
  nodesReplaceChildren,
} from '../../core';
import {
  buildTableSlotGrid,
  expandUncrossedTableRect,
  planPreparedTablePaste,
  prepareTablePaste,
  type TableSlotCell,
  type TableSlotGrid,
  type TableSlotRect,
} from './grid-layout.internal';
import {
  buildRowsFromSlots,
  cloneDescendantWithoutIds,
  copyTableTile,
  inferTableCellAndRowTypes,
  makeEmptyTableCell,
  readTableWidths,
  replaceTableRowsInTx,
} from './grid-slot-helpers.internal';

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
  nodesInsert(tx, safeChildren, { at: [...cellPath, oldLen], root });
  if (oldLen > 0) {
    nodesReplaceChildren(tx, [], {
      at: cellPath,
      count: oldLen,
      index: 0,
      root,
    });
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
    const focus = pointsEnd(
      tx,
      [...tablePath, last.rowIdx, last.cellIdx],
      root
    );
    const anchor =
      first === last
        ? focus
        : pointsStart(tx, [...tablePath, first.rowIdx, first.cellIdx], root);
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
  if (input.at !== undefined) return undefined;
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
          const pt = pointsStart(tx, aHit.cellPath, root);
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
              ? pointsEnd(tx, aHit.cellPath, root)
              : pointsStart(tx, aHit.cellPath, root);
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
