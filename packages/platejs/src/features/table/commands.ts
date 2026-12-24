import {
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  type Path,
  type Transaction,
  nodeGet,
  selectionGet,
  nodesInsert,
  nodesReplaceChildren,
  nodesSet,
} from '../../core';
import { applyDeleteColumnInTx, applyInsertColumnInTx } from './cell-ops';
import { resolveLogicalColForAstCell } from './measure';
import {
  createEmptyCell,
  createTableNode,
  getColSpan,
  getRowSpan,
  inferTableRowAndCellTypes,
  isTableRowNode,
  resolveSchemaTableTypes,
  TableMap,
} from './table-map';
import type { TableAxisCommandOptions } from './types';
import { resolvePathOrNode } from './update-context';

export function createTableCommands({ editor }: { readonly editor: Editor }) {
  const ed = editor;
  const isPathArg = (
    value: Path | TableAxisCommandOptions | undefined
  ): value is Path => Array.isArray(value);

  const resolveAxisTarget = (
    tx: Transaction | null,
    axis: 'col' | 'row',
    mode: 'delete' | 'insert',
    tablePathOrOptions?: Path | TableAxisCommandOptions,
    explicitIndex?: number
  ): {
    readonly index: number;
    readonly root?: string;
    readonly tablePath: Path;
  } => {
    const sel = tx?.selection() ?? selectionGet(ed);
    const root =
      sel && 'root' in sel && typeof sel.root === 'string'
        ? sel.root
        : undefined;
    if (isPathArg(tablePathOrOptions)) {
      return {
        index: explicitIndex ?? 0,
        root,
        tablePath: tablePathOrOptions,
      };
    }
    if (tablePathOrOptions === undefined && typeof explicitIndex === 'number') {
      return { index: explicitIndex, root, tablePath: [0] };
    }
    const opts: TableAxisCommandOptions | undefined =
      !Array.isArray(tablePathOrOptions) &&
      typeof tablePathOrOptions === 'object' &&
      tablePathOrOptions !== null
        ? tablePathOrOptions
        : undefined;
    let candidatePath: Path | null = resolvePathOrNode(ed, opts?.at, root);
    let isGridLogicalCandidate = false;
    if (!candidatePath && sel) {
      if (sel.kind === 'grid') {
        candidatePath = [
          ...sel.tablePath,
          sel.anchorCell[0],
          sel.anchorCell[1],
        ];
        isGridLogicalCandidate = true;
      } else if (
        'anchor' in sel &&
        sel.anchor &&
        Array.isArray(sel.anchor.path)
      ) {
        candidatePath = sel.anchor.path;
      } else if (
        'paths' in sel &&
        Array.isArray(sel.paths) &&
        sel.paths.length > 0
      ) {
        candidatePath = sel.paths[0];
      }
    }
    const readNode = (p: Path) =>
      tx ? getNodeAtDoc(tx.getValue(), p, root) : nodeGet(ed, p, root);
    let tablePath: Path = [0];
    let curIndex: number | null = null;
    if (candidatePath && candidatePath.length > 0) {
      for (let depth = candidatePath.length; depth >= 1; depth -= 1) {
        const prefix = candidatePath.slice(0, depth);
        const node = readNode(prefix);
        if (node && isElementNode(node) && node.type === 'table') {
          tablePath = prefix;
          const offset = axis === 'row' ? depth : depth + 1;
          if (candidatePath.length > offset) {
            curIndex =
              axis === 'col' && !isGridLogicalCandidate
                ? resolveLogicalColForAstCell(
                    node,
                    candidatePath[depth],
                    candidatePath[depth + 1]
                  )
                : candidatePath[offset];
          }
          break;
        }
      }
    }
    const index =
      typeof opts?.index === 'number'
        ? opts.index
        : mode === 'insert'
          ? curIndex !== null
            ? opts?.before
              ? curIndex
              : curIndex + 1
            : 0
          : (curIndex ?? 0);
    return { index, root, tablePath };
  };

  const deleteColumn = (
    tablePathOrOptions?: Path | TableAxisCommandOptions,
    index?: number
  ) => {
    const {
      index: colIndex,
      root,
      tablePath,
    } = resolveAxisTarget(null, 'col', 'delete', tablePathOrOptions, index);
    if (!Number.isSafeInteger(colIndex) || colIndex < 0) return false;
    const table = nodeGet(ed, tablePath, root);
    if (!table || !isElementNode(table)) return false;
    const map = TableMap.get(table);
    if (map.width <= 1 || colIndex >= map.width) return false;
    let removed = false;
    const committed = ed.tx((tx) => {
      removed = applyDeleteColumnInTx(tx, table, tablePath, colIndex, root);
    });
    return committed !== null && removed;
  };

  const deleteRow = (
    tablePathOrOptions?: Path | TableAxisCommandOptions,
    index?: number
  ) => {
    const {
      index: rowIndex,
      root,
      tablePath,
    } = resolveAxisTarget(null, 'row', 'delete', tablePathOrOptions, index);
    if (!Number.isSafeInteger(rowIndex) || rowIndex < 0) return false;
    const table = nodeGet(ed, tablePath, root);
    if (!table || !isElementNode(table)) return false;
    if (table.children.length <= 1 || rowIndex >= table.children.length) {
      return false;
    }
    const committed = ed.tx((tx) => {
      // Shrink rowSpan on any cell above rowIndex whose span covers rowIndex
      for (let r = 0; r < rowIndex; r += 1) {
        const row = table.children[r];
        if (!isElementNode(row) || !isTableRowNode(row)) continue;
        for (let c = 0; c < row.children.length; c += 1) {
          const cell = row.children[c];
          if (!isElementNode(cell)) continue;
          const rs = getRowSpan(cell);
          if (rs > 1 && r + rs > rowIndex) {
            const nextRs = rs - 1;
            nodesSet(
              tx,
              {
                rowSpan: nextRs > 1 ? nextRs : undefined,
              },
              { at: [...tablePath, r, c], root }
            );
          }
        }
      }
      nodesReplaceChildren(tx, [], {
        at: tablePath,
        count: 1,
        index: rowIndex,
        root,
      });
    });
    return committed !== null;
  };

  return {
    deleteColumn,
    deleteRow,
    insertColumn: (
      tablePathOrOptions?: Path | TableAxisCommandOptions,
      index?: number
    ) => {
      const {
        index: colIndex,
        root,
        tablePath,
      } = resolveAxisTarget(null, 'col', 'insert', tablePathOrOptions, index);
      if (!Number.isSafeInteger(colIndex) || colIndex < 0) return false;
      const table = nodeGet(ed, tablePath, root);
      if (!table || !isElementNode(table)) return false;
      const committed = ed.tx((tx) => {
        applyInsertColumnInTx(tx, table, tablePath, colIndex, root);
      });
      return committed !== null;
    },
    insertRow: (
      tablePathOrOptions?: Path | TableAxisCommandOptions,
      index?: number
    ) => {
      const {
        index: rowIndex,
        root,
        tablePath,
      } = resolveAxisTarget(null, 'row', 'insert', tablePathOrOptions, index);
      if (!Number.isSafeInteger(rowIndex) || rowIndex < 0) return false;
      const table = nodeGet(ed, tablePath, root);
      if (!table || !isElementNode(table)) return false;
      const { cellType, rowType } = inferTableRowAndCellTypes(table);
      const map = TableMap.get(table);
      const clampedRow = Math.min(rowIndex, table.children.length);
      // Count cells from earlier rows whose rowSpan crosses clampedRow
      let spanningCols = 0;
      const spannedAnchors: Array<{ c: number; r: number; rs: number }> = [];
      for (let r = 0; r < clampedRow; r += 1) {
        const row = table.children[r];
        if (!isElementNode(row) || !isTableRowNode(row)) continue;
        for (let c = 0; c < row.children.length; c += 1) {
          const cell = row.children[c];
          if (!isElementNode(cell)) continue;
          const rs = getRowSpan(cell);
          if (rs > 1 && r + rs > clampedRow) {
            spanningCols += getColSpan(cell);
            spannedAnchors.push({ c, r, rs });
          }
        }
      }
      const colsToCreate = Math.max(0, map.width - spanningCols);
      const committed = ed.tx((tx) => {
        for (const a of spannedAnchors) {
          nodesSet(
            tx,
            {
              rowSpan: a.rs + 1,
            },
            { at: [...tablePath, a.r, a.c], root }
          );
        }
        const newRow: ElementNode = {
          children: Array.from({ length: Math.max(1, colsToCreate) }, () =>
            createEmptyCell('', cellType)
          ),
          type: rowType,
        };
        nodesInsert(tx, [newRow], { at: [...tablePath, clampedRow], root });
      });
      return committed !== null;
    },
    removeColumn: deleteColumn,
    removeRow: deleteRow,
    insertTable: (index: number, rows = 2, cols = 2) => {
      if (!Number.isSafeInteger(index) || index < 0) return false;
      const types = resolveSchemaTableTypes(ed.kit?.schema);
      const committed = ed.tx((tx) => {
        nodesInsert(tx, [createTableNode(rows, cols, types)], { at: [index] });
      });
      return committed !== null;
    },
    mergeCells: (
      tablePath: Path,
      startRow: number,
      startCol: number,
      endRow: number,
      endCol: number
    ) => {
      if (
        !Number.isSafeInteger(startRow) ||
        !Number.isSafeInteger(startCol) ||
        !Number.isSafeInteger(endRow) ||
        !Number.isSafeInteger(endCol) ||
        endRow <= startRow ||
        endCol <= startCol
      ) {
        return false;
      }
      const table = nodeGet(ed, tablePath);
      if (!table || !isElementNode(table)) return false;
      const rowSpan = endRow - startRow;
      const colSpan = endCol - startCol;
      const committed = ed.tx((tx) => {
        nodesSet(
          tx,
          {
            ...(colSpan > 1 ? { colSpan } : {}),
            ...(rowSpan > 1 ? { rowSpan } : {}),
          },
          { at: [...tablePath, startRow, startCol] }
        );
        for (let r = endRow - 1; r >= startRow; r -= 1) {
          const row = table.children[r];
          if (!isElementNode(row)) continue;
          const cStart = r === startRow ? startCol + 1 : startCol;
          const cEnd = Math.min(endCol, row.children.length);
          if (cEnd > cStart) {
            nodesReplaceChildren(tx, [], {
              at: [...tablePath, r],
              count: cEnd - cStart,
              index: cStart,
            });
          }
        }
      });
      return committed !== null;
    },
    splitCell: (tablePath: Path, rowIndex: number, cellIndex: number) => {
      if (
        !Number.isSafeInteger(rowIndex) ||
        !Number.isSafeInteger(cellIndex) ||
        rowIndex < 0 ||
        cellIndex < 0
      ) {
        return false;
      }
      const table = nodeGet(ed, tablePath);
      if (!table || !isElementNode(table)) return false;
      const originRow = table.children[rowIndex];
      if (!originRow || !isElementNode(originRow)) return false;
      const cell = originRow.children[cellIndex];
      if (!cell || !isElementNode(cell)) return false;
      const cs = getColSpan(cell);
      const rs = getRowSpan(cell);

      if (cs <= 1 && rs <= 1) return false;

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

      const { cellType } = inferTableRowAndCellTypes(table);
      const endRow = Math.min(table.children.length, rowIndex + rs);
      const committed = ed.tx((tx) => {
        nodesSet(
          tx,
          {
            colSpan: undefined,
            rowSpan: undefined,
          },
          { at: [...tablePath, rowIndex, cellIndex] }
        );
        if (cs > 1) {
          const rowCellType =
            originRow.type === 'tableRow' ? 'tableCell' : cellType;
          nodesInsert(
            tx,
            Array.from({ length: cs - 1 }, () =>
              createEmptyCell('', rowCellType)
            ),
            {
              at: [
                ...tablePath,
                rowIndex,
                Math.min(cellIndex + 1, originRow.children.length),
              ],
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
          const rowCellType =
            spannedRow.type === 'tableRow' ? 'tableCell' : cellType;
          nodesInsert(
            tx,
            Array.from({ length: cs }, () => createEmptyCell('', rowCellType)),
            { at: [...tablePath, r, clampedInsertIndex] }
          );
        }
      });
      return committed !== null;
    },
  };
}
