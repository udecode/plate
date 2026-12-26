import { type ElementNode, isElementNode, type Path } from '../../core';
import type { BatchSpliceGroup, BatchSpliceOp } from '../../core/contracts';
import type { TableAxisMutation, TablePilotBoundary } from './contracts';
import {
  createEmptyCell,
  createEmptyRow,
  getRowSpan,
  inferTableRowAndCellTypes,
  TableMap,
  withSpans,
} from './table-map';

type TableColumnDeleteRowOp =
  | { readonly kind: 'remove'; readonly physCol: number; readonly row: number }
  | {
      readonly colSpan: number | undefined;
      readonly kind: 'setColSpan';
      readonly physCol: number;
      readonly row: number;
    };

type TableColumnInsertRowOp =
  | { readonly kind: 'insert'; readonly physCol: number; readonly row: number }
  | {
      readonly colSpan: number;
      readonly kind: 'setColSpan';
      readonly physCol: number;
      readonly row: number;
    };

export function planColumnDelete(
  map: TableMap,
  table: ElementNode,
  c0: number,
  c1: number
): { readonly ops: TableColumnDeleteRowOp[]; readonly surgical: boolean } {
  const ops: TableColumnDeleteRowOp[] = [];
  let surgical = true;
  for (let r = 0; r < map.height; r += 1) {
    const rowNode = table.children[r];
    if (!isElementNode(rowNode)) return { ops: [], surgical: false };
    let removedInRow = 0;
    for (
      let ord = map.rowStartOrds[r + 1] - 1;
      ord >= map.rowStartOrds[r];
      ord -= 1
    ) {
      const c = map.cellCols[ord];
      const cs = map.cellColSpans[ord];
      const overlap = Math.min(c + cs, c1) - Math.max(c, c0);
      if (overlap <= 0) continue;
      const physCol = map.cellPhysCols[ord];
      if (overlap === cs) {
        removedInRow += 1;
        ops.push({ kind: 'remove', physCol, row: r });
      } else {
        const nextCs = cs - overlap;
        ops.push({
          colSpan: nextCs > 1 ? nextCs : undefined,
          kind: 'setColSpan',
          physCol,
          row: r,
        });
      }
    }
    if (rowNode.children.length - removedInRow <= 0) surgical = false;
  }
  return { ops, surgical };
}

export function planColumnInsert(
  map: TableMap,
  col: number
): TableColumnInsertRowOp[] {
  const ops: TableColumnInsertRowOp[] = [];
  const {
    height,
    width,
    grid,
    cellRows,
    cellCols,
    cellColSpans,
    cellPhysCols,
    rowStartOrds,
  } = map;
  for (let r = 0; r < height; r += 1) {
    const left = col > 0 && col < width ? grid[r * width + col - 1] : -1;
    if (left >= 0 && left === grid[r * width + col]) {
      if (cellRows[left] === r) {
        ops.push({
          colSpan: cellColSpans[left] + 1,
          kind: 'setColSpan',
          physCol: cellPhysCols[left],
          row: r,
        });
      }
      continue;
    }
    let physCol = col;
    if (map.hasSpans) {
      physCol = 0;
      for (let ord = rowStartOrds[r]; ord < rowStartOrds[r + 1]; ord += 1) {
        if (cellCols[ord] < col) physCol += 1;
        else break;
      }
    }
    ops.push({ kind: 'insert', physCol, row: r });
  }
  return ops;
}

function buildTableAxisBatch(
  table: ElementNode,
  mutation: TableAxisMutation,
  tablePath: Path = [0],
  root = 'main'
): BatchSpliceGroup {
  const map = TableMap.get(table);
  const { cellType, rowType } = inferTableRowAndCellTypes(table);
  const ops: BatchSpliceOp[] = [];
  if (mutation.kind === 'delete-col') {
    const plan = planColumnDelete(
      map,
      table,
      mutation.colIndex,
      mutation.colIndex + 1
    );
    for (const op of plan.ops) {
      const parentPath = [...tablePath, op.row];
      if (op.kind === 'remove') {
        ops.push({
          deleteCount: 1,
          index: op.physCol,
          inserted: [],
          parentPath,
        });
      } else {
        const row = table.children[op.row];
        const cell = isElementNode(row) ? row.children[op.physCol] : null;
        if (isElementNode(cell)) {
          ops.push({
            deleteCount: 1,
            index: op.physCol,
            inserted: [withSpans(cell, getRowSpan(cell), op.colSpan ?? 1)],
            parentPath,
          });
        }
      }
    }
  } else if (mutation.kind === 'insert-col') {
    for (const op of planColumnInsert(map, mutation.colIndex)) {
      const parentPath = [...tablePath, op.row];
      if (op.kind === 'insert') {
        ops.push({
          deleteCount: 0,
          index: op.physCol,
          inserted: [createEmptyCell('', cellType)],
          parentPath,
        });
      } else {
        const row = table.children[op.row];
        const cell = isElementNode(row) ? row.children[op.physCol] : null;
        if (isElementNode(cell)) {
          ops.push({
            deleteCount: 1,
            index: op.physCol,
            inserted: [withSpans(cell, getRowSpan(cell), op.colSpan)],
            parentPath,
          });
        }
      }
    }
  } else if (mutation.kind === 'delete-row') {
    ops.push({
      deleteCount: 1,
      index: mutation.rowIndex,
      inserted: [],
      parentPath: tablePath,
    });
  } else if (mutation.kind === 'insert-row') {
    ops.push({
      deleteCount: 0,
      index: mutation.rowIndex,
      inserted: [createEmptyRow(map.width, { cellType, rowType })],
      parentPath: tablePath,
    });
  } else if (
    mutation.kind === 'move-col' &&
    mutation.fromCol !== mutation.toCol
  ) {
    const gap =
      mutation.toCol > mutation.fromCol ? mutation.toCol + 1 : mutation.toCol;
    const positions = new Int32Array(map.height);
    for (let ord = 0; ord < map.cellCount; ord += 1) {
      if (map.cellCols[ord] < gap && map.cellCols[ord] !== mutation.fromCol) {
        positions[map.cellRows[ord]] += 1;
      }
    }
    for (let ord = 0; ord < map.cellCount; ord += 1) {
      if (map.cellCols[ord] !== mutation.fromCol) continue;
      const r = map.cellRows[ord];
      const phys = map.cellPhysCols[ord];
      const row = table.children[r];
      if (!isElementNode(row) || positions[r] === phys) continue;
      const next = [...row.children];
      next.splice(positions[r], 0, next.splice(phys, 1)[0]);
      ops.push({
        deleteCount: row.children.length,
        index: 0,
        inserted: next,
        parentPath: [...tablePath, r],
      });
    }
  }
  return { atomic: true, ops, ownerPath: tablePath, root };
}

export const denseCowTablePilotBoundary: TablePilotBoundary =
  /*#__PURE__*/
  Object.freeze<TablePilotBoundary>({
    buildAxisBatch: (table, mutation) => buildTableAxisBatch(table, mutation),
    mapOf: (table) => TableMap.get(table),
    strategy: 'dense-cow',
  });
