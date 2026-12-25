import {
  AuthoredPolicyPort,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  LockPolicyPort,
  type Path,
  type Transaction,
  blocksInsert,
  nodesBlock,
  pointsEnd,
  pointsStart,
  selectionGet,
  selectionSet,
  nodesInsert,
  nodesReplaceChildren,
  nodesSet,
} from '../../core';
import { getEditorViewAuthored } from '../../core/scope';
import {
  buildTableSlotGrid,
  type TableSlotCell,
  type TableSlotGrid,
} from './grid-layout.internal';
import {
  applySlotDuplicateColumnInTx,
  applySlotDuplicateRowInTx,
  applySlotInsertColumnInTx,
  applySlotInsertRowInTx,
  applySlotMoveColumnInTx,
  applySlotMoveRowInTx,
  applySlotRemoveColumnsInTx,
  applySlotRemoveRowsInTx,
  removeTableCellInTx,
} from './grid-ops.internal';
import { isDeletedTableRow, isTableGridLocked } from './presentation.internal';
import { resolveTableTarget } from './queries-cell';
import { clampDim, createEmptyRow, resolveSchemaTableTypes } from './table-map';
import type {
  TableAxisCommandOptions,
  TableElement,
  TableMoveOptions,
} from './types';
import {
  getSelectionRoot,
  resolvePathOrNode,
  resolveTablePathForTx,
  resolveTxGridContext,
  type TableUpdateCtx,
} from './update-context';

const isPathInTable = (tablePath: Path, p: Path): boolean =>
  p.length >= tablePath.length && tablePath.every((seg, i) => p[i] === seg);

const isSelectionInTable = (
  tablePath: Path,
  sel: ReturnType<Transaction['selection']>
): boolean => {
  if (!sel) return false;
  if (sel.kind === 'grid') return isPathInTable(tablePath, sel.tablePath);
  if (sel.kind === 'text') {
    return (
      isPathInTable(tablePath, sel.anchor.path) ||
      isPathInTable(tablePath, sel.focus.path)
    );
  }
  if (sel.kind === 'node') {
    return sel.paths.some((p) => isPathInTable(tablePath, p));
  }
  return false;
};

const isGridSelectionStale = (
  tx: Transaction,
  tablePath: Path,
  root: string | undefined,
  sel: ReturnType<Transaction['selection']>,
  remaining: TableSlotGrid
): boolean => {
  if (!sel || sel.kind !== 'grid' || !isPathInTable(tablePath, sel.tablePath)) {
    return false;
  }
  const [ar, ac] = sel.anchorCell;
  const [fr, fc] = sel.focusCell;
  if (
    ar < 0 ||
    ar >= remaining.h ||
    ac < 0 ||
    ac >= remaining.w ||
    fr < 0 ||
    fr >= remaining.h ||
    fc < 0 ||
    fc >= remaining.w
  ) {
    return true;
  }
  const doc = tx.getValue();
  if (sel.anchorCellPath && !getNodeAtDoc(doc, sel.anchorCellPath, root)) {
    return true;
  }
  if (sel.focusCellPath && !getNodeAtDoc(doc, sel.focusCellPath, root)) {
    return true;
  }
  return false;
};

const resolveSurvivingCellPoint = (
  tx: Transaction,
  tablePath: Path,
  root: string | undefined,
  remaining: TableSlotGrid,
  targetRow: number,
  targetCol: number,
  edge: 'start' | 'end'
) => {
  if (remaining.h === 0 || remaining.w === 0) return null;
  const r = Math.max(0, Math.min(targetRow, remaining.h - 1));
  const c = Math.max(0, Math.min(targetCol, remaining.w - 1));
  const cellId = remaining.slots[r]?.[c];
  const cell =
    (cellId !== undefined && cellId >= 0 ? remaining.cells[cellId] : null) ??
    remaining.cells[0];
  if (!cell) return null;
  const target = [...tablePath, cell.rowIdx, cell.cellIdx];
  return edge === 'end'
    ? pointsEnd(tx, target, root)
    : pointsStart(tx, target, root);
};

export function removeTx(
  u: TableUpdateCtx,
  options?: Path | Readonly<{ at?: ElementNode | Path }>
): boolean {
  const { tx, ed } = u;
  const root = getSelectionRoot(u);
  let candidatePath: Path | null = null;
  if (Array.isArray(options)) {
    candidatePath = options;
  } else if (options && typeof options === 'object' && 'at' in options) {
    const atTarget = (options as Readonly<{ at?: ElementNode | Path }>).at;
    candidatePath = resolvePathOrNode(ed, atTarget, root);
  }
  if (!candidatePath) {
    const sel = tx.selection() ?? selectionGet(ed);
    if (sel?.kind === 'grid') {
      candidatePath = sel.tablePath;
    } else if (sel?.kind === 'text') {
      candidatePath = sel.anchor.path;
    } else if (sel?.kind === 'node' && sel.paths.length > 0) {
      candidatePath = sel.paths[0];
    }
  }
  if (!candidatePath || candidatePath.length === 0) return false;
  const docVal = tx.getValue();
  let tablePath: Path | null = null;
  for (let depth = candidatePath.length; depth >= 1; depth -= 1) {
    const prefix = candidatePath.slice(0, depth);
    const node = getNodeAtDoc(docVal, prefix, root);
    if (node && isElementNode(node) && node.type === 'table') {
      tablePath = prefix;
      break;
    }
  }
  if (!tablePath || tablePath.length === 0) return false;
  const parentPath = tablePath.slice(0, -1);
  const idx = tablePath.at(-1);
  if (idx === undefined) return false;
  const prevSel = tx.selection() ?? selectionGet(ed);
  const prevSelInTable =
    prevSel === null || isSelectionInTable(tablePath, prevSel);
  const readParentChildrenCount = (doc: typeof docVal): number => {
    if (parentPath.length === 0) {
      return root && root !== 'main'
        ? doc.roots && Object.hasOwn(doc.roots, root)
          ? doc.roots[root].length
          : 0
        : doc.children.length;
    }
    const parentNode = getNodeAtDoc(doc, parentPath, root);
    return parentNode && isElementNode(parentNode)
      ? parentNode.children.length
      : 0;
  };
  const beforeLen = readParentChildrenCount(docVal);
  nodesReplaceChildren(tx, [], { at: parentPath, count: 1, index: idx, root });
  if (parentPath.length === 0 && readParentChildrenCount(tx.getValue()) === 0) {
    nodesInsert(tx, [{ type: 'paragraph', children: [{ text: '' }] }], {
      at: [0],
      root,
    });
  }
  const afterLen = readParentChildrenCount(tx.getValue());
  if (afterLen < beforeLen && (prevSelInTable || tx.selection() === null)) {
    const nextPt =
      idx < afterLen
        ? pointsStart(tx, [...parentPath, idx], root)
        : idx > 0
          ? pointsEnd(tx, [...parentPath, idx - 1], root)
          : null;
    if (nextPt) {
      tx.setSelection({
        anchor: { offset: nextPt.offset, path: nextPt.path },
        focus: { offset: nextPt.offset, path: nextPt.path },
        kind: 'text',
        ...(root ? { root } : {}),
      });
    }
  }
  return true;
}

export function deleteColumnTx(
  u: TableUpdateCtx,
  tablePathOrOptions?: Path | TableAxisCommandOptions,
  index?: number
): boolean {
  const { tx } = u;
  const ctxInfo = resolveTxGridContext(u, tablePathOrOptions, index);
  if (!ctxInfo) return false;
  const {
    anchorCell,
    explicitIndex,
    grid,
    isMultiCell,
    rect,
    root,
    table,
    tablePath,
  } = ctxInfo;
  let c0: number;
  let c1: number;
  if (explicitIndex !== undefined) {
    if (
      !Number.isSafeInteger(explicitIndex) ||
      explicitIndex < 0 ||
      explicitIndex >= grid.w
    ) {
      return false;
    }
    c0 = explicitIndex;
    c1 = explicitIndex + 1;
  } else if (isMultiCell && rect) {
    if (rect.r0 !== 0 || rect.r1 !== grid.h) {
      return false;
    }
    ({ c0, c1 } = rect);
  } else if (anchorCell) {
    c0 = anchorCell.c;
    c1 = anchorCell.c + anchorCell.cs;
  } else {
    c0 = 0;
    c1 = 1;
  }
  if (c0 === 0 && c1 === grid.w) {
    return removeTx(u, tablePath);
  }
  const selection = tx.selection();
  const hadSelectionInTable = isSelectionInTable(tablePath, selection);
  const cellsByRow = new Map<number, TableSlotCell[]>();
  for (const cell of grid.cells) {
    const list = cellsByRow.get(cell.rowIdx);
    if (list) list.push(cell);
    else cellsByRow.set(cell.rowIdx, [cell]);
  }
  let canMutateSurgically = true;
  for (const [rowIdx, rowCells] of cellsByRow) {
    const rowNode = table.children[rowIdx];
    if (!rowNode || !isElementNode(rowNode)) {
      canMutateSurgically = false;
      break;
    }
    let remaining = rowNode.children.length;
    for (const cell of rowCells) {
      const overlap = Math.max(
        0,
        Math.min(cell.c + cell.cs, c1) - Math.max(cell.c, c0)
      );
      if (overlap === cell.cs) remaining -= 1;
    }
    if (remaining <= 0) {
      canMutateSurgically = false;
      break;
    }
  }
  if (!canMutateSurgically) {
    const removed = applySlotRemoveColumnsInTx(
      tx,
      table,
      tablePath,
      c0,
      c1,
      root,
      () => removeTx(u, tablePath)
    );
    if (!removed) return false;
  } else {
    for (const [rowIdx, rowCells] of cellsByRow) {
      const sortedDesc = [...rowCells].sort((a, b) => b.cellIdx - a.cellIdx);
      const rowPath = [...tablePath, rowIdx];
      for (const cell of sortedDesc) {
        const overlap = Math.max(
          0,
          Math.min(cell.c + cell.cs, c1) - Math.max(cell.c, c0)
        );
        if (overlap <= 0) continue;
        if (overlap === cell.cs) {
          removeTableCellInTx(tx, rowPath, cell.cellIdx, root);
        } else {
          const nextColSpan = cell.cs - overlap;
          nodesSet(
            tx,
            { colSpan: nextColSpan > 1 ? nextColSpan : undefined },
            { at: [...rowPath, cell.cellIdx], root }
          );
        }
      }
    }
    const rec = table as Readonly<Record<string, unknown>>;
    const rawWidths = Array.isArray(rec.columnWidths)
      ? rec.columnWidths
      : Array.isArray(rec.colSizes)
        ? rec.colSizes
        : null;
    if (
      rawWidths &&
      rawWidths.length === grid.w &&
      rawWidths.every(
        (item) => typeof item === 'number' && Number.isFinite(item) && item > 0
      )
    ) {
      const nextWidths = (rawWidths as number[]).filter(
        (_, c) => c < c0 || c >= c1
      );
      nodesSet(
        tx,
        { colSizes: nextWidths, columnWidths: nextWidths },
        { at: tablePath, root }
      );
    }
  }
  if (c1 - c0 < grid.w && hadSelectionInTable) {
    const updated = getNodeAtDoc(tx.getValue(), tablePath, root);
    const remaining = isElementNode(updated) && buildTableSlotGrid(updated);
    if (remaining) {
      const nextSel = tx.selection();
      const gridBandHit =
        selection?.kind === 'grid' &&
        isPathInTable(tablePath, selection.tablePath) &&
        Math.min(selection.anchorCell[1], selection.focusCell[1]) < c1 &&
        Math.max(selection.anchorCell[1], selection.focusCell[1]) >= c0;
      const keepMultiCellText =
        !ctxInfo.opts?.at &&
        explicitIndex === undefined &&
        isMultiCell &&
        selection?.kind === 'text';
      if (
        !nextSel ||
        gridBandHit ||
        isGridSelectionStale(tx, tablePath, root, nextSel, remaining) ||
        keepMultiCellText
      ) {
        const targetCol = Math.min(c0, remaining.w - 1);
        const edge = c0 >= remaining.w ? 'end' : 'start';
        if (keepMultiCellText) {
          const anchor = resolveSurvivingCellPoint(
            tx,
            tablePath,
            root,
            remaining,
            selection.anchor.path[tablePath.length] ?? 0,
            targetCol,
            edge
          );
          const focus = resolveSurvivingCellPoint(
            tx,
            tablePath,
            root,
            remaining,
            selection.focus.path[tablePath.length] ?? 0,
            targetCol,
            edge
          );
          if (anchor && focus) selectionSet(tx, { anchor, focus });
        } else {
          const targetRow =
            anchorCell?.r ??
            (selection?.kind === 'grid'
              ? selection.anchorCell[0]
              : selection?.kind === 'text'
                ? (selection.anchor.path[tablePath.length] ?? 0)
                : 0);
          const point = resolveSurvivingCellPoint(
            tx,
            tablePath,
            root,
            remaining,
            targetRow,
            targetCol,
            edge
          );
          if (point) selectionSet(tx, point);
        }
      }
    }
  }
  return true;
}

export function deleteRowTx(
  u: TableUpdateCtx,
  tablePathOrOptions?: Path | TableAxisCommandOptions,
  index?: number
): boolean {
  const { tx, ed } = u;
  const ctxInfo = resolveTxGridContext(u, tablePathOrOptions, index);
  if (!ctxInfo) return false;
  const {
    anchorCell,
    explicitIndex,
    grid,
    isMultiCell,
    rect,
    root,
    table,
    tablePath,
  } = ctxInfo;
  let r0: number;
  let r1: number;
  if (explicitIndex !== undefined) {
    if (
      !Number.isSafeInteger(explicitIndex) ||
      explicitIndex < 0 ||
      explicitIndex >= grid.h
    ) {
      return false;
    }
    r0 = explicitIndex;
    r1 = explicitIndex + 1;
  } else if (isMultiCell && rect) {
    const at = ctxInfo.opts?.at;
    const textRange =
      at && typeof at === 'object' && 'anchor' in at && 'focus' in at;
    if (!textRange && (rect.c0 !== 0 || rect.c1 !== grid.w)) {
      return false;
    }
    ({ r0, r1 } = rect);
    if (
      textRange &&
      r0 === 0 &&
      r1 === grid.h &&
      table.children.some(isDeletedTableRow)
    ) {
      // Keep the targeted rows visible to the review guard before the
      // whole-table shortcut can turn the range into a table removal.
      nodesReplaceChildren(tx, [], {
        at: tablePath,
        count: r1 - r0,
        index: r0,
        root,
      });
      return true;
    }
  } else if (anchorCell) {
    r0 = anchorCell.r;
    r1 = anchorCell.r + anchorCell.rs;
  } else {
    r0 = 0;
    r1 = 1;
  }
  const selection = tx.selection();
  const hadSelectionInTable = isSelectionInTable(tablePath, selection);
  const collapse =
    !ctxInfo.opts?.at &&
    explicitIndex === undefined &&
    isMultiCell &&
    selection?.kind === 'text';
  const removed = applySlotRemoveRowsInTx(
    tx,
    table,
    tablePath,
    r0,
    r1,
    root,
    () => removeTx(u, tablePath),
    ed.getPort(AuthoredPolicyPort)?.getMode() === 'suggesting'
  );
  if (removed && hadSelectionInTable && r1 - r0 < grid.h) {
    const updated = getNodeAtDoc(tx.getValue(), tablePath, root);
    const remaining = isElementNode(updated) && buildTableSlotGrid(updated);
    if (remaining) {
      const nextSel = tx.selection();
      const gridBandHit =
        selection?.kind === 'grid' &&
        isPathInTable(tablePath, selection.tablePath) &&
        Math.min(selection.anchorCell[0], selection.focusCell[0]) < r1 &&
        Math.max(selection.anchorCell[0], selection.focusCell[0]) >= r0;
      if (
        collapse ||
        !nextSel ||
        gridBandHit ||
        isGridSelectionStale(tx, tablePath, root, nextSel, remaining)
      ) {
        const targetRow = r1 === grid.h ? r0 - 1 : r0;
        const targetCol =
          anchorCell?.c ??
          (selection?.kind === 'grid' ? selection.anchorCell[1] : 0);
        const point = resolveSurvivingCellPoint(
          tx,
          tablePath,
          root,
          remaining,
          targetRow,
          targetCol,
          r1 === grid.h ? 'end' : 'start'
        );
        if (point) selectionSet(tx, point);
      }
    }
  }
  return removed;
}

export function insertColumnTx(
  u: TableUpdateCtx,
  tablePathOrOptions?: Path | TableAxisCommandOptions,
  index?: number
): boolean {
  const { tx, config } = u;
  const ctxInfo = resolveTxGridContext(u, tablePathOrOptions, index);
  if (!ctxInfo) return false;
  const { anchorCell, explicitIndex, opts, root, table, tablePath } = ctxInfo;
  const targetCol =
    explicitIndex !== undefined
      ? explicitIndex
      : anchorCell
        ? opts?.before
          ? anchorCell.c
          : anchorCell.c + anchorCell.cs
        : 0;
  if (!Number.isSafeInteger(targetCol) || targetCol < 0) return false;
  const inserted = applySlotInsertColumnInTx(
    tx,
    table,
    tablePath,
    targetCol,
    root,
    config
  );
  if (inserted && (opts?.select || (anchorCell && !tx.selection()))) {
    const updated = getNodeAtDoc(tx.getValue(), tablePath, root);
    const nextGrid = isElementNode(updated) && buildTableSlotGrid(updated);
    const point = nextGrid
      ? resolveSurvivingCellPoint(
          tx,
          tablePath,
          root,
          nextGrid,
          anchorCell?.r ?? 0,
          targetCol,
          'start'
        )
      : pointsStart(
          tx,
          [...tablePath, anchorCell?.rowIdx ?? 0, targetCol],
          root
        );
    if (point) selectionSet(tx, point);
  }
  return inserted;
}

export function insertRowTx(
  u: TableUpdateCtx,
  tablePathOrOptions?: Path | TableAxisCommandOptions,
  index?: number
): boolean {
  const { tx } = u;
  const ctxInfo = resolveTxGridContext(u, tablePathOrOptions, index);
  if (!ctxInfo) return false;
  const { anchorCell, explicitIndex, opts, root, table, tablePath } = ctxInfo;
  const at = opts?.at;
  const row =
    Array.isArray(at) && at.length === tablePath.length + 1
      ? at[tablePath.length]
      : undefined;
  const targetRow =
    row !== undefined && explicitIndex === undefined
      ? row + (opts?.before ? 0 : 1)
      : explicitIndex !== undefined
        ? explicitIndex
        : anchorCell
          ? opts?.before
            ? anchorCell.r
            : anchorCell.r + anchorCell.rs
          : 0;
  if (!Number.isSafeInteger(targetRow) || targetRow < 0) return false;
  const inserted = applySlotInsertRowInTx(
    tx,
    table,
    tablePath,
    targetRow,
    root
  );
  if (inserted && (opts?.select || (anchorCell && !tx.selection()))) {
    const updated = getNodeAtDoc(tx.getValue(), tablePath, root);
    const nextGrid = isElementNode(updated) && buildTableSlotGrid(updated);
    const point = nextGrid
      ? resolveSurvivingCellPoint(
          tx,
          tablePath,
          root,
          nextGrid,
          targetRow,
          0,
          'start'
        )
      : pointsStart(tx, [...tablePath, targetRow, 0], root);
    if (point) selectionSet(tx, point);
  }
  return inserted;
}

export function duplicateRowTx(
  u: TableUpdateCtx,
  tablePathOrOptions?: Path | TableAxisCommandOptions
): boolean {
  const { tx, ed } = u;
  const ctxInfo = resolveTxGridContext(u, tablePathOrOptions);
  if (!ctxInfo || isTableGridLocked(ctxInfo.table as TableElement)) {
    return false;
  }
  const { table, tablePath, grid, root, opts } = ctxInfo;
  const row =
    Array.isArray(opts?.at) && opts.at.length === tablePath.length + 1
      ? opts.at[tablePath.length]
      : ctxInfo.explicitIndex;
  const anchor =
    row === undefined ? ctxInfo.anchorCell : grid.byPhysical.get(`${row}:0`);
  if (!anchor) return false;
  const inserted = applySlotDuplicateRowInTx(
    ed,
    tx,
    table,
    tablePath,
    anchor,
    root
  );
  if (inserted && opts?.select) {
    const point = pointsStart(
      tx,
      [...tablePath, anchor.r + anchor.rs, 0],
      root
    );
    if (point) selectionSet(tx, point);
  }
  return inserted;
}

export function duplicateColumnTx(
  u: TableUpdateCtx,
  tablePathOrOptions?: Path | TableAxisCommandOptions
): boolean {
  const { tx, ed } = u;
  const ctxInfo = resolveTxGridContext(u, tablePathOrOptions);
  if (
    !ctxInfo?.anchorCell ||
    isTableGridLocked(ctxInfo.table as TableElement)
  ) {
    return false;
  }
  return applySlotDuplicateColumnInTx(
    ed,
    tx,
    ctxInfo.table,
    ctxInfo.tablePath,
    ctxInfo.anchorCell,
    ctxInfo.root
  );
}

export function moveAxis(
  u: TableUpdateCtx,
  axis: 'column' | 'row',
  options: TableMoveOptions
): boolean {
  const { tx, ed } = u;
  const valid = (index: number) => Number.isSafeInteger(index) && index >= 0;
  if (
    (options.from !== undefined && !valid(options.from)) ||
    (options.to !== 'previous' && options.to !== 'next' && !valid(options.to))
  ) {
    throw new TypeError('Invalid table move index or direction.');
  }
  const context = resolveTxGridContext(u, options);
  const viewAuthored = getEditorViewAuthored(ed);
  const authoredPort = ed.getPort(AuthoredPolicyPort) as
    | { readonly getViewMode?: () => 'accepted' | 'proposed' | 'raw' }
    | undefined;
  const authoredViewMode = authoredPort?.getViewMode?.() ?? 'raw';
  const inAuthoredPreview = Boolean(
    (viewAuthored && 'preview' in viewAuthored && viewAuthored.preview) ||
    (!viewAuthored &&
      (authoredViewMode === 'accepted' || authoredViewMode === 'proposed'))
  );
  if (
    !context ||
    ed.state.readOnly ||
    inAuthoredPreview ||
    isTableGridLocked(context.table as TableElement)
  ) {
    return false;
  }
  const { anchorCell, rect, table, tablePath, root } = context;
  if (ed.getPort(LockPolicyPort)?.isPathLocked(tablePath, root)) {
    return false;
  }
  const row = axis === 'row';
  if (
    options.from === undefined &&
    rect &&
    (row ? rect.r1 - rect.r0 : rect.c1 - rect.c0) > 1
  ) {
    return false;
  }
  const source = row ? anchorCell?.r : anchorCell?.c;
  const direct = row
    ? resolveTableTarget(ed, options.at, root)?.path
    : undefined;
  const from =
    options.from ??
    source ??
    (direct?.length === tablePath.length + 1 ? direct.at(-1) : undefined);
  if (from === undefined) return false;
  const to =
    typeof options.to === 'number'
      ? options.to
      : from + (options.to === 'next' ? 1 : -1);
  const move = row ? applySlotMoveRowInTx : applySlotMoveColumnInTx;
  return move(tx, table, tablePath, from, to, root);
}

/** Dimensions and header options when inserting a new table block. */
export type InsertTableInput = {
  readonly colCount?: number;
  readonly cols?: number;
  readonly columns?: number;
  readonly header?: boolean;
  readonly rowCount?: number;
  readonly rows?: number;
  readonly [key: string]: unknown;
};

/** Placement options when inserting or upserting a table block. */
export type InsertTableOptions = {
  readonly after?: Path;
  readonly at?: Path;
  readonly before?: Path;
  readonly replaceEmpty?: boolean;
  readonly root?: string;
  readonly select?: boolean;
};

export function insertTableTx(
  u: TableUpdateCtx,
  input?: InsertTableInput,
  opts?: InsertTableOptions
): boolean {
  const { tx, ed } = u;
  const rows = clampDim(input?.rowCount ?? input?.rows ?? 2, 2);
  const cols = clampDim(
    input?.colCount ?? input?.cols ?? input?.columns ?? 2,
    2
  );
  const types = resolveSchemaTableTypes(tx.schema ?? ed.state?.schema);
  const tableRows: ElementNode[] = Array.from({ length: rows }, (_, r) =>
    r === 0 && input?.header
      ? createEmptyRow(cols, {
          cellType: types.headerCellType,
          header: true,
          rowType: types.rowType,
        })
      : createEmptyRow(cols, {
          cellType: types.cellType,
          rowType: types.rowType,
        })
  );
  const tableNode: ElementNode = {
    children: tableRows,
    type: 'table',
  };
  const currentBlock =
    !opts?.after && !opts?.before && !opts?.at
      ? (resolveTablePathForTx(u)?.path ?? nodesBlock(tx)?.[1])
      : undefined;
  const inserted = blocksInsert(tx, tableNode, {
    ...(currentBlock ? { after: currentBlock } : {}),
    replaceEmpty: true,
    ...opts,
  });
  if (inserted === false || inserted === undefined) return false;
  if (opts?.select && Array.isArray(inserted)) {
    const pt = pointsStart(tx, [...(inserted as Path), 0, 0, 0], opts.root);
    if (pt) selectionSet(tx, pt);
  }
  return true;
}
