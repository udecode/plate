import {
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  nodesInsert,
  nodesReplaceChildren,
  nodesSet,
  type Path,
  selectionGrid,
  selectionSetNodes,
  type Transaction,
} from '../../core';
import { clearTableCellsInTx } from './cell-ops';
import { subdivisionSize } from './lock';
import {
  computeEqualTableColumnWidths,
  measureDomTableWidthsFromEditor,
  roundMeasuredTableColumnWidths,
} from './measure';
import { tableWidths } from './queries-cell';
import { readTableSelectionInfo, tableSelectionAt } from './queries-selection';
import {
  buildRowsFromSlots,
  buildTableWidthPatch,
  createEmptyCell,
  getColSpan,
  getRowSpan,
  inferTableRowAndCellTypes,
  isTableRowNode,
  MAX_TABLE_GRID_CELLS,
  readPositiveTableWidths,
  readStoredTableWidths,
  TableMap,
} from './table-map';
import type { TableCellElement, TableElement, TableRect } from './types';
import {
  getSelectionRoot,
  resolveTxGridContext,
  type TableUpdateCtx,
} from './update-context';

export function hasDefaultCellContent(cell: ElementNode) {
  const block = cell.children[0];
  return (
    cell.children.length === 1 &&
    isElementNode(block) &&
    block.type === 'paragraph' &&
    Object.keys(block).every(
      (k) => k === 'type' || k === 'id' || k === 'children'
    ) &&
    block.children.every((c) => c.text === '' && Object.keys(c).length === 1)
  );
}

function applyMergeInTx(
  tx: Transaction,
  table: ElementNode,
  tablePath: Path,
  rect: TableRect,
  root?: string
): boolean {
  const map = TableMap.get(table);
  if (
    !map.width ||
    rect.startRow < 0 ||
    rect.startCol < 0 ||
    rect.endRow > map.height ||
    rect.endCol > map.width ||
    rect.endRow <= rect.startRow ||
    rect.endCol <= rect.startCol
  ) {
    return false;
  }
  const coveredOrds: number[] = [];
  map.forEachCellInRect(rect, (ord, r) => {
    if (
      map.cellCols[ord] + map.cellColSpans[ord] <= rect.endCol &&
      r + map.cellRowSpans[ord] <= rect.endRow
    ) {
      coveredOrds.push(ord);
    }
  });
  if (coveredOrds.length < 2) return false;

  const keepOrd = coveredOrds[0];
  const keepNode = map.cellNode(table, keepOrd);
  if (!keepNode) return false;
  const mergedChildren = coveredOrds.flatMap((ord) => {
    const node = map.cellNode(table, ord);
    return !node || hasDefaultCellContent(node) ? [] : node.children;
  });
  const mergedCell: ElementNode = {
    ...keepNode,
    children: mergedChildren.length
      ? mergedChildren
      : [{ children: [{ text: '' }], type: 'paragraph' }],
  };
  const nextSlots = Array.from({ length: map.height }, (_, r) =>
    Array.from({ length: map.width }, (__, c) =>
      r >= rect.startRow &&
      r < rect.endRow &&
      c >= rect.startCol &&
      c < rect.endCol
        ? keepOrd
        : map.grid[r * map.width + c]
    )
  );
  const { cellType } = inferTableRowAndCellTypes(table);
  const nextRows = buildRowsFromSlots(table, nextSlots, (id) =>
    id === keepOrd
      ? mergedCell
      : ((id >= 0 ? map.cellNode(table, id) : null) ??
        createEmptyCell('', cellType))
  );
  nodesReplaceChildren(tx, nextRows.slice(rect.startRow, rect.endRow), {
    at: tablePath,
    count: rect.endRow - rect.startRow,
    index: rect.startRow,
    root,
  });

  // Suggested merges retain the replaced rows ahead of the live band.
  const updated = getNodeAtDoc(tx.getValue(), tablePath, root);
  if (!isElementNode(updated) || updated === table) return false;
  const retained = updated.children.length - table.children.length;
  const keepCellIdx = nextRows[rect.startRow]?.children.findIndex(
    (child) => isElementNode(child) && child.children === mergedCell.children
  );
  const targetCellPath: Path = [
    ...tablePath,
    rect.startRow + retained,
    keepCellIdx !== undefined && keepCellIdx >= 0
      ? keepCellIdx
      : map.cellPhysCols[keepOrd],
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

export function mergeTx(
  u: TableUpdateCtx,
  tablePathOrOptions?: Path | Readonly<Record<string, unknown>>,
  startRow?: number,
  startCol?: number,
  endRow?: number,
  endCol?: number
): boolean {
  const { tx } = u;
  if (
    Array.isArray(tablePathOrOptions) &&
    typeof startRow === 'number' &&
    typeof startCol === 'number' &&
    typeof endRow === 'number' &&
    typeof endCol === 'number'
  ) {
    const root = getSelectionRoot(u);
    const candidate = getNodeAtDoc(tx.getValue(), tablePathOrOptions, root);
    if (!isElementNode(candidate)) return false;
    const map = TableMap.get(candidate);
    if (!map.width) return false;
    const aOrd = map.ordinalAt(startRow, startCol);
    const fOrd = map.ordinalAt(endRow - 1, endCol - 1);
    const rect: TableRect =
      aOrd >= 0 && fOrd >= 0
        ? map.expandCellPair(aOrd, fOrd)
        : { endCol, endRow, startCol, startRow };
    return applyMergeInTx(tx, candidate, tablePathOrOptions, rect, root);
  }
  const ctx = resolveTxGridContext(u, tablePathOrOptions);
  return (
    !!ctx?.rect &&
    applyMergeInTx(tx, ctx.table, ctx.tablePath, ctx.rect, ctx.root)
  );
}

export function splitTx(
  u: TableUpdateCtx,
  tablePathOrOptions?: Path | Readonly<Record<string, unknown>>,
  explicitRowIndex?: number,
  explicitCellIndex?: number
): boolean {
  const { tx, ed, config } = u;
  let tablePath: Path;
  let rowIndex: number;
  let cellIndex: number;
  let root = getSelectionRoot(u);
  let subRows = 1;
  let subCols = 1;
  let hasSubdivision = false;
  if (
    Array.isArray(tablePathOrOptions) &&
    typeof explicitRowIndex === 'number' &&
    typeof explicitCellIndex === 'number'
  ) {
    tablePath = tablePathOrOptions;
    rowIndex = explicitRowIndex;
    cellIndex = explicitCellIndex;
  } else {
    const opts =
      tablePathOrOptions && !Array.isArray(tablePathOrOptions)
        ? (tablePathOrOptions as Readonly<Record<string, unknown>>)
        : undefined;
    if (config.allowCellSpanEditing === false) return false;
    hasSubdivision = opts?.columns !== undefined || opts?.rows !== undefined;
    subCols = subdivisionSize(opts?.columns);
    subRows = subdivisionSize(opts?.rows);
    const ctx = resolveTxGridContext(u, opts);
    if (!ctx || ctx.anchorOrd < 0) return false;
    const { anchorOrd, map } = ctx;
    if (
      hasSubdivision &&
      ((subCols === 1 && subRows === 1) ||
        ctx.isMultiCell ||
        map.cellColSpans[anchorOrd] !== 1 ||
        map.cellRowSpans[anchorOrd] !== 1 ||
        (map.width + subCols - 1) * (map.height + subRows - 1) >
          MAX_TABLE_GRID_CELLS)
    ) {
      return false;
    }
    ({ tablePath, root } = ctx);
    rowIndex = map.cellRows[anchorOrd];
    cellIndex = map.cellPhysCols[anchorOrd];
  }
  if (
    !Number.isSafeInteger(rowIndex) ||
    !Number.isSafeInteger(cellIndex) ||
    rowIndex < 0 ||
    cellIndex < 0
  ) {
    return false;
  }
  const table = getNodeAtDoc(tx.getValue(), tablePath, root);
  if (!isElementNode(table)) return false;
  const originRow = table.children[rowIndex];
  const cell = isElementNode(originRow) ? originRow.children[cellIndex] : null;
  if (!isElementNode(originRow) || !isElementNode(cell)) return false;
  const cs = getColSpan(cell);
  const rs = getRowSpan(cell);
  const map = TableMap.get(table);
  const selfOrd = map.ordinalAtPhysical(rowIndex, cellIndex);
  const targetCol = selfOrd >= 0 ? map.cellCols[selfOrd] : cellIndex;

  if (hasSubdivision && cs === 1 && rs === 1) {
    const isHeaderCell =
      cell.type === 'th' || (cell as TableCellElement).header === true;
    const baseCellType =
      cell.type === 'tableCell' || cell.type === 'tableHeader'
        ? 'tableCell'
        : 'td';
    const makeNewCell = (): ElementNode => {
      const base = createEmptyCell('', baseCellType);
      return isHeaderCell ? { ...base, header: true, type: cell.type } : base;
    };

    if (subCols > 1) {
      const tableEl = table as TableElement;
      const stored = readStoredTableWidths(tableEl);
      const pos = readPositiveTableWidths(tableEl);
      const measured =
        !pos || pos.length < map.width
          ? measureDomTableWidthsFromEditor(ed, table, tablePath, map.width)
          : null;
      const baseWidths =
        pos && pos.length >= map.width
          ? pos.slice(0, map.width)
          : measured
            ? roundMeasuredTableColumnWidths(measured, stored ?? undefined)
            : config.defaultTableWidth
              ? tableWidths(
                  tableEl,
                  config.minColumnWidth ?? 48,
                  config.defaultTableWidth
                )
              : null;
      if (baseWidths && targetCol < baseWidths.length) {
        const nextWidths = [...baseWidths];
        nextWidths.splice(
          targetCol,
          1,
          ...computeEqualTableColumnWidths(subCols, baseWidths[targetCol], 1)
        );
        nodesSet(tx, buildTableWidthPatch(table, nextWidths), {
          at: tablePath,
          root,
        });
      }
      for (let r = 0; r < table.children.length; r += 1) {
        const rowNode = table.children[r];
        if (!isTableRowNode(rowNode)) continue;
        if (r === rowIndex) {
          nodesInsert(tx, Array.from({ length: subCols - 1 }, makeNewCell), {
            at: [
              ...tablePath,
              r,
              Math.min(cellIndex + 1, rowNode.children.length),
            ],
            root,
          });
          continue;
        }
        for (
          let ord = map.rowStartOrds[r];
          ord < map.rowStartOrds[r + 1];
          ord += 1
        ) {
          const cStart = map.cellCols[ord];
          const cSpan = map.cellColSpans[ord];
          if (cStart <= targetCol && targetCol < cStart + cSpan) {
            nodesSet(
              tx,
              { colSpan: cSpan + subCols - 1 },
              { at: [...tablePath, r, map.cellPhysCols[ord]], root }
            );
            break;
          }
        }
      }
    }

    if (subRows > 1) {
      for (let r = 0; r <= rowIndex; r += 1) {
        if (!isTableRowNode(table.children[r])) continue;
        for (
          let ord = map.rowStartOrds[r];
          ord < map.rowStartOrds[r + 1];
          ord += 1
        ) {
          const physIdx = map.cellPhysCols[ord];
          const rSpan = map.cellRowSpans[ord];
          if (
            (r === rowIndex && physIdx === cellIndex) ||
            r > rowIndex ||
            rowIndex >= r + rSpan
          ) {
            continue;
          }
          const targetPhysIdx =
            r === rowIndex && subCols > 1 && physIdx > cellIndex
              ? physIdx + subCols - 1
              : physIdx;
          nodesSet(
            tx,
            { rowSpan: rSpan + subRows - 1 },
            { at: [...tablePath, r, targetPhysIdx], root }
          );
        }
      }
      nodesInsert(
        tx,
        Array.from({ length: subRows - 1 }, () => ({
          children: Array.from({ length: subCols }, makeNewCell),
          type: originRow.type,
        })),
        { at: [...tablePath, rowIndex + 1], root }
      );
    }
    return true;
  }

  const plainOpts =
    tablePathOrOptions &&
    !Array.isArray(tablePathOrOptions) &&
    typeof tablePathOrOptions === 'object'
      ? (tablePathOrOptions as Readonly<Record<string, unknown>>)
      : null;
  const isPlainSplitCall =
    tablePathOrOptions === undefined ||
    (plainOpts !== null &&
      plainOpts.rows === undefined &&
      plainOpts.columns === undefined &&
      plainOpts.at === undefined);
  if (isPlainSplitCall) {
    const tableSel = readTableSelectionInfo(ed);
    if (tableSel && tableSel.cells.length > 1) {
      const [, selTablePath] = tableSel.table;
      const mergedCells = tableSel.cells
        .filter(([c]) => getColSpan(c) > 1 || getRowSpan(c) > 1)
        .map(([, p]) => ({
          cellIndex: p[selTablePath.length + 1] ?? 0,
          rowIndex: p[selTablePath.length] ?? 0,
        }))
        .sort((a, b) => b.rowIndex - a.rowIndex || b.cellIndex - a.cellIndex);
      if (!mergedCells.length) return false;
      let didSplit = false;
      for (const target of mergedCells) {
        if (splitTx(u, selTablePath, target.rowIndex, target.cellIndex)) {
          didSplit = true;
        }
      }
      if (didSplit && tableSel.rectangular) {
        const updated = getNodeAtDoc(
          tx.getValue(),
          selTablePath,
          tableSel.root
        );
        const nextMap = isElementNode(updated) ? TableMap.get(updated) : null;
        if (nextMap?.width) {
          const { minRow, maxRow, minCol, maxCol } = tableSel.bounds;
          const paths: Path[] = [];
          nextMap.forEachCellInRect(
            {
              endCol: maxCol + 1,
              endRow: maxRow + 1,
              startCol: minCol,
              startRow: minRow,
            },
            (_, r, physCol) => paths.push([...selTablePath, r, physCol])
          );
          selectionSetNodes(tx, paths, { root: tableSel.root });
        }
      }
      return didSplit;
    }
  }

  if (cs <= 1 && rs <= 1) return false;
  const { cellType } = inferTableRowAndCellTypes(table);
  const endRow = Math.min(table.children.length, rowIndex + rs);
  nodesSet(
    tx,
    {
      ...(cs > 1 ? { colSpan: undefined } : {}),
      ...(rs > 1 ? { rowSpan: undefined } : {}),
    },
    { at: [...tablePath, rowIndex, cellIndex], root }
  );
  if (cs > 1) {
    const rowCellType = originRow.type === 'tableRow' ? 'tableCell' : cellType;
    nodesInsert(
      tx,
      Array.from({ length: cs - 1 }, () =>
        createEmptyCell(
          '',
          cell.type === 'th' ? 'th' : rowCellType,
          cell.header === true
        )
      ),
      {
        at: [
          ...tablePath,
          rowIndex,
          Math.min(cellIndex + 1, originRow.children.length),
        ],
        root,
      }
    );
  }
  for (let r = rowIndex + 1; r < endRow; r += 1) {
    const spannedRow = table.children[r];
    if (!isElementNode(spannedRow)) continue;
    let physCol = 0;
    for (
      let ord = map.rowStartOrds[r];
      ord < map.rowStartOrds[r + 1];
      ord += 1
    ) {
      if (map.cellCols[ord] < targetCol) physCol += 1;
      else break;
    }
    const rowCellType = spannedRow.type === 'tableRow' ? 'tableCell' : cellType;
    nodesInsert(
      tx,
      Array.from({ length: cs }, () => createEmptyCell('', rowCellType)),
      {
        at: [...tablePath, r, Math.min(physCol, spannedRow.children.length)],
        root,
      }
    );
  }
  return true;
}

export const clearCellsTx = (
  u: TableUpdateCtx,
  options?: Readonly<{ at?: unknown }>
): boolean =>
  clearTableCellsInTx(u.tx, u.ed, tableSelectionAt(u.ed, options?.at));
