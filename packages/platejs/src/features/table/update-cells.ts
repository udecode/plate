import {
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  type Path,
  selectionSetNodes,
  nodesInsert,
  nodesSet,
} from '../../core';
import { clearTableCellsInTx } from './cell-ops';
import {
  buildTableSlotGrid,
  expandUncrossedTableRect,
  type TableSlotRect,
} from './grid-layout.internal';
import { applySlotMergeInTx } from './grid-ops.internal';
import { subdivisionSize } from './lock';
import {
  computeEqualTableColumnWidths,
  measureDomTableWidthsFromEditor,
  roundMeasuredTableColumnWidths,
} from './measure';
import { tableWidths } from './queries-cell';
import { readTableSelectionInfo, tableSelectionAt } from './queries-selection';
import {
  createEmptyCell,
  getColSpan,
  getRowSpan,
  inferTableRowAndCellTypes,
  isTableRowNode,
  MAX_TABLE_GRID_CELLS,
  TableMap,
} from './table-map';
import type { TableCellElement, TableElement } from './types';
import {
  getSelectionRoot,
  resolveTxGridContext,
  type TableUpdateCtx,
} from './update-context';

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
    if (!candidate || !isElementNode(candidate)) return false;
    const grid = buildTableSlotGrid(candidate);
    if (!grid) return false;
    const aId = grid.slots[startRow]?.[startCol];
    const fId = grid.slots[endRow - 1]?.[endCol - 1];
    const rect: TableSlotRect =
      aId !== undefined && aId >= 0 && fId !== undefined && fId >= 0
        ? expandUncrossedTableRect(grid, grid.cells[aId], grid.cells[fId])
        : { c0: startCol, c1: endCol, r0: startRow, r1: endRow };
    return applySlotMergeInTx(tx, candidate, tablePathOrOptions, rect, root);
  }
  const ctxInfo = resolveTxGridContext(u, tablePathOrOptions);
  if (!ctxInfo?.rect) return false;
  return applySlotMergeInTx(
    tx,
    ctxInfo.table,
    ctxInfo.tablePath,
    ctxInfo.rect,
    ctxInfo.root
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
    const opts: Readonly<Record<string, unknown>> | undefined =
      tablePathOrOptions && !Array.isArray(tablePathOrOptions)
        ? (tablePathOrOptions as Readonly<Record<string, unknown>>)
        : undefined;
    if (config.allowCellSpanEditing === false) return false;
    hasSubdivision = opts?.columns !== undefined || opts?.rows !== undefined;
    subCols = subdivisionSize(opts?.columns);
    subRows = subdivisionSize(opts?.rows);
    const context = resolveTxGridContext(u, opts);
    if (!context?.anchorCell) return false;
    if (
      hasSubdivision &&
      ((subCols === 1 && subRows === 1) ||
        context.isMultiCell ||
        context.anchorCell.cs !== 1 ||
        context.anchorCell.rs !== 1 ||
        (context.grid.w + subCols - 1) * (context.grid.h + subRows - 1) >
          MAX_TABLE_GRID_CELLS)
    ) {
      return false;
    }
    ({ tablePath, root } = context);
    rowIndex = context.anchorCell.rowIdx;
    cellIndex = context.anchorCell.cellIdx;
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
  if (!table || !isElementNode(table)) return false;
  const originRow = table.children[rowIndex];
  if (!originRow || !isElementNode(originRow)) return false;
  const cell = originRow.children[cellIndex];
  if (!cell || !isElementNode(cell)) return false;
  const cs = getColSpan(cell);
  const rs = getRowSpan(cell);
  const map = TableMap.get(table);
  let targetCol = cellIndex;
  let seenInOriginRow = 0;
  for (let ord = 0; ord < map.cellCount; ord += 1) {
    if (map.cellRows[ord] !== rowIndex) continue;
    if (seenInOriginRow === cellIndex) {
      targetCol = map.cellCols[ord];
      break;
    }
    seenInOriginRow += 1;
  }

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
      const stored = tableEl.columnWidths ?? tableEl.colSizes;
      const hasStored =
        Array.isArray(stored) &&
        stored.length >= map.width &&
        stored
          .slice(0, map.width)
          .every((w) => typeof w === 'number' && Number.isFinite(w) && w > 0);
      let baseWidths: number[] | null = null;
      if (hasStored && stored) {
        baseWidths = stored.slice(0, map.width) as number[];
      } else {
        const measured = measureDomTableWidthsFromEditor(
          ed,
          table,
          tablePath,
          map.width
        );
        if (measured) {
          baseWidths = roundMeasuredTableColumnWidths(measured, stored);
        } else if (config.defaultTableWidth) {
          baseWidths = tableWidths(
            tableEl,
            config.minColumnWidth ?? 48,
            config.defaultTableWidth
          );
        }
      }
      if (baseWidths && targetCol < baseWidths.length) {
        const splitWidths = computeEqualTableColumnWidths(
          subCols,
          baseWidths[targetCol],
          1
        );
        const nextWidths = [...baseWidths];
        nextWidths.splice(targetCol, 1, ...splitWidths);
        nodesSet(
          tx,
          {
            colSizes: nextWidths,
            columnWidths: nextWidths,
          },
          { at: tablePath, root }
        );
      }

      // Update cells in every row: split cell gets extra sibling cells;
      // other rows increment colSpan on the cell covering targetCol.
      for (let r = 0; r < table.children.length; r += 1) {
        const rowNode = table.children[r];
        if (!isElementNode(rowNode) || !isTableRowNode(rowNode)) continue;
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
        let physIdx = 0;
        for (let ord = 0; ord < map.cellCount; ord += 1) {
          if (map.cellRows[ord] !== r) continue;
          const cStart = map.cellCols[ord];
          const cSpan = map.cellColSpans[ord];
          if (cStart <= targetCol && targetCol < cStart + cSpan) {
            nodesSet(
              tx,
              { colSpan: cSpan + subCols - 1 },
              { at: [...tablePath, r, physIdx], root }
            );
            break;
          }
          physIdx += 1;
        }
      }
    }

    if (subRows > 1) {
      // Expand rowSpan on every cell covering rowIndex except the split cell itself.
      for (let r = 0; r <= rowIndex; r += 1) {
        const rowNode = table.children[r];
        if (!isElementNode(rowNode) || !isTableRowNode(rowNode)) continue;
        let physIdx = 0;
        for (let ord = 0; ord < map.cellCount; ord += 1) {
          if (map.cellRows[ord] !== r) continue;
          const rSpan = map.cellRowSpans[ord];
          const isSelf = r === rowIndex && physIdx === cellIndex;
          if (!isSelf && r <= rowIndex && rowIndex < r + rSpan) {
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
          physIdx += 1;
        }
      }
      const newRows: ElementNode[] = Array.from(
        { length: subRows - 1 },
        () => ({
          children: Array.from({ length: subCols }, makeNewCell),
          type: originRow.type,
        })
      );
      nodesInsert(tx, newRows, { at: [...tablePath, rowIndex + 1], root });
    }

    return true;
  }

  if (
    tablePathOrOptions === undefined ||
    (!Array.isArray(tablePathOrOptions) &&
      typeof tablePathOrOptions === 'object' &&
      tablePathOrOptions !== null &&
      (tablePathOrOptions as { readonly rows?: number }).rows === undefined &&
      (tablePathOrOptions as { readonly columns?: number }).columns ===
        undefined &&
      (tablePathOrOptions as { readonly at?: unknown }).at === undefined)
  ) {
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
      if (mergedCells.length === 0) return false;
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
        const grid = isElementNode(updated) && buildTableSlotGrid(updated);
        if (grid) {
          const { minRow, maxRow, minCol, maxCol } = tableSel.bounds;
          const paths = grid.cells
            .filter(
              ({ r, c }) =>
                r >= minRow && r <= maxRow && c >= minCol && c <= maxCol
            )
            .map(({ rowIdx, cellIdx }) => [...selTablePath, rowIdx, cellIdx]);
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
    if (!spannedRow || !isElementNode(spannedRow)) continue;
    let physicalColIndex = 0;
    for (let ord = 0; ord < map.cellCount; ord += 1) {
      if (map.cellRows[ord] === r && map.cellCols[ord] < targetCol) {
        physicalColIndex += 1;
      }
    }
    const clampedInsertIndex = Math.min(
      physicalColIndex,
      spannedRow.children.length
    );
    const rowCellType = spannedRow.type === 'tableRow' ? 'tableCell' : cellType;
    nodesInsert(
      tx,
      Array.from({ length: cs }, () => createEmptyCell('', rowCellType)),
      { at: [...tablePath, r, clampedInsertIndex], root }
    );
  }
  return true;
}

export function clearCellsTx(
  u: TableUpdateCtx,
  options?: Readonly<{ at?: unknown }>
): boolean {
  return clearTableCellsInTx(u.tx, u.ed, tableSelectionAt(u.ed, options?.at));
}
