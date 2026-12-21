import {
  type DocumentValue,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  type Path,
  pathEquals,
  pathIsAncestor,
} from '../../core';
import {
  isTableCellElement,
  isTableElement,
  isTableRowElement,
} from '../node-helpers';
import type { CollectedInlineAuthoredEntry } from '../review/inline';
import type { AuthoredGroupPart } from '../types';
import {
  effectivePropDiff,
  isContiguousNums,
  isPureColumnSizesMove,
  isPureColumnSizesSplice,
  isPureColumnSizesSplit,
  rectangularWidthOf,
  spanOfCell,
  totalCellSpans,
  writesNothing,
} from './inspect-grid-helpers';

type ClassifiedGridPart = {
  readonly memberPaths: readonly Path[];
  readonly part: Extract<AuthoredGroupPart, { kind: 'grid' }>;
  readonly root: string | undefined;
};

// The review tree contains both copies. Each settled tree contains only one.
const moveIndices = (deleted: number[], inserted: number[]) => ({
  fromIndex: deleted[0] - (inserted[0] < deleted[0] ? inserted.length : 0),
  toIndex: inserted[0] - (deleted[0] < inserted[0] ? deleted.length : 0),
});

export const classifyGridChange = (
  preDoc: DocumentValue,
  list: readonly CollectedInlineAuthoredEntry[]
): ClassifiedGridPart | null => {
  const active = list.filter((e) => !writesNothing(e));
  if (active.length === 0) return null;
  const { root } = active[0];
  if (!active.every((e) => e.root === root)) return null;

  const marksByPath = new Map<string, CollectedInlineAuthoredEntry[]>();
  for (const e of active) {
    const k = e.path.join(',');
    const bucket = marksByPath.get(k);
    if (bucket) bucket.push(e);
    else marksByPath.set(k, [e]);
  }
  const directContentMarkKindAt = (
    path: Path
  ): 'delete' | 'insert' | undefined => {
    const entries = marksByPath.get(path.join(','));
    if (!entries) return undefined;
    let found: 'delete' | 'insert' | undefined;
    for (const e of entries) {
      if (e.kind === 'insert' || e.kind === 'delete') {
        if (found && found !== e.kind) return undefined;
        found = e.kind;
      }
    }
    return found;
  };

  const firstPath = active[0].path;
  const grids: Array<{
    readonly node: ElementNode;
    readonly path: Path;
  }> = [];
  for (let depth = 1; depth <= firstPath.length; depth += 1) {
    const candidatePath = firstPath.slice(0, depth);
    const candidate = getNodeAtDoc(preDoc, candidatePath, root);
    if (candidate && isElementNode(candidate) && isTableElement(candidate)) {
      grids.push({ node: candidate, path: candidatePath });
    }
  }

  type ColumnInfo =
    | {
        readonly action: 'delete' | 'insert';
        readonly places: readonly number[];
      }
    | {
        readonly action: 'move';
        readonly count: number;
        readonly fromIndex: number;
        readonly toIndex: number;
      }
    | { readonly action: 'split'; readonly extraColumns: number }
    | null;

  const coversAll = (
    gridPath: Path,
    action: 'delete' | 'insert' | 'merge' | 'move' | 'split',
    memberPaths: readonly Path[],
    columnInfo: ColumnInfo,
    allowCellSpanFormat = false
  ): boolean => {
    const allowsBoth =
      action === 'move' || action === 'merge' || action === 'split';
    return active.every((e) => {
      if (
        columnInfo !== null &&
        (e.kind === 'format' || e.kind === 'update') &&
        pathEquals(e.path, gridPath)
      ) {
        const diff = effectivePropDiff(e);
        if (!diff) return true;
        const keys = Object.keys(diff.after);
        const widthKey = keys.length === 1 ? keys[0] : null;
        if (widthKey !== 'columnWidths' && widthKey !== 'colSizes') {
          return false;
        }
        const bv = diff.before[widthKey];
        const av = diff.after[widthKey];
        return columnInfo.action === 'move'
          ? isPureColumnSizesMove(
              bv,
              av,
              columnInfo.fromIndex,
              columnInfo.toIndex,
              columnInfo.count
            )
          : columnInfo.action === 'split'
            ? isPureColumnSizesSplit(bv, av, columnInfo.extraColumns)
            : isPureColumnSizesSplice(
                bv,
                av,
                columnInfo.action,
                columnInfo.places
              );
      }
      if (
        allowCellSpanFormat &&
        (e.kind === 'format' || e.kind === 'update') &&
        e.node &&
        isElementNode(e.node) &&
        isTableCellElement(e.node) &&
        pathIsAncestor(gridPath, e.path)
      ) {
        const diff = effectivePropDiff(e);
        if (!diff) return true;
        return Object.keys(diff.after).every(
          (k) => k === 'colSpan' || k === 'rowSpan'
        );
      }
      return (
        (allowsBoth
          ? e.kind === 'delete' || e.kind === 'insert'
          : e.kind === action) &&
        memberPaths.some(
          (mp) => pathEquals(mp, e.path) || pathIsAncestor(mp, e.path)
        )
      );
    });
  };

  for (const { node: gridNode, path: gridPath } of grids) {
    if (
      !active.every(
        (e) => pathEquals(gridPath, e.path) || pathIsAncestor(gridPath, e.path)
      )
    ) {
      continue;
    }
    const gridType = gridNode.type || 'table';
    const gridAction = directContentMarkKindAt(gridPath);
    if (gridAction) {
      if (coversAll(gridPath, gridAction, [gridPath], null)) {
        return {
          memberPaths: [gridPath],
          part: {
            action: gridAction,
            count: 1,
            kind: 'grid',
            path: gridPath,
            type: gridType,
            unit: 'grid',
          },
          root,
        };
      }
      continue;
    }

    const allRows: Array<{
      readonly node: ElementNode;
      readonly path: Path;
    }> = [];
    for (let ri = 0; ri < gridNode.children.length; ri += 1) {
      const child = gridNode.children[ri];
      if (isElementNode(child) && isTableRowElement(child)) {
        allRows.push({ node: child, path: [...gridPath, ri] });
      }
    }
    const rowMarks = allRows.map(({ path }) => directContentMarkKindAt(path));
    const deletedRowIndices: number[] = [];
    const insertedRowIndices: number[] = [];
    const deletedRowPaths: Path[] = [];
    const insertedRowPaths: Path[] = [];
    const deletedRowNodes: ElementNode[] = [];
    const insertedRowNodes: ElementNode[] = [];
    const deletedCellPaths: Path[] = [];
    const insertedCellPaths: Path[] = [];
    let deletedColsSig: string | null = null;
    let insertedColsSig: string | null = null;
    let lone = false;
    let markedCellSpanned = false;
    let crossesRowMerge = false;
    const occupied: Array<Set<number>> = Array.from(
      { length: allRows.length },
      () => new Set<number>()
    );

    for (let rowIndex = 0; rowIndex < allRows.length; rowIndex += 1) {
      const { node: row, path: rowPath } = allRows[rowIndex];
      const rowMark = rowMarks[rowIndex];
      const rowDeletedCols: number[] = [];
      const rowInsertedCols: number[] = [];
      const rowOccupied = occupied[rowIndex];
      let visualCol = 0;

      if (rowMark === 'delete') {
        deletedRowIndices.push(rowIndex);
        deletedRowPaths.push(rowPath);
        deletedRowNodes.push(row);
      } else if (rowMark === 'insert') {
        insertedRowIndices.push(rowIndex);
        insertedRowPaths.push(rowPath);
        insertedRowNodes.push(row);
      }

      for (let ci = 0; ci < row.children.length; ci += 1) {
        const cell = row.children[ci];
        if (!isElementNode(cell) || !isTableCellElement(cell)) continue;
        const cellPath = [...rowPath, ci];
        while (rowOccupied.has(visualCol)) visualCol += 1;
        const cs = spanOfCell((cell as Record<string, unknown>).colSpan);
        const rs = spanOfCell((cell as Record<string, unknown>).rowSpan);
        for (let dr = 0; dr < rs && rowIndex + dr < allRows.length; dr += 1) {
          for (let dc = 0; dc < cs; dc += 1) {
            occupied[rowIndex + dr].add(visualCol + dc);
          }
        }
        if (rs > 1) {
          const baseKind = rowMark ?? null;
          for (let k = 1; k < rs; k += 1) {
            const targetIdx = rowIndex + k;
            if (targetIdx >= allRows.length) {
              if (baseKind !== null) crossesRowMerge = true;
              break;
            }
            if ((rowMarks[targetIdx] ?? null) !== baseKind) {
              crossesRowMerge = true;
              break;
            }
          }
        }
        const cellMark = rowMark
          ? undefined
          : directContentMarkKindAt(cellPath);
        if (cellMark === 'delete') {
          if (cs > 1 || rs > 1) markedCellSpanned = true;
          rowDeletedCols.push(visualCol);
          deletedCellPaths.push(cellPath);
        } else if (cellMark === 'insert') {
          if (cs > 1 || rs > 1) markedCellSpanned = true;
          rowInsertedCols.push(visualCol);
          insertedCellPaths.push(cellPath);
        }
        visualCol += cs;
      }
      const delSig = rowDeletedCols.join(',');
      const insSig = rowInsertedCols.join(',');
      lone ||=
        (deletedColsSig !== null && deletedColsSig !== delSig) ||
        (insertedColsSig !== null && insertedColsSig !== insSig);
      deletedColsSig = delSig;
      insertedColsSig = insSig;
    }

    const deletedCols = deletedColsSig
      ? deletedColsSig.split(',').map(Number)
      : [];
    const insertedCols = insertedColsSig
      ? insertedColsSig.split(',').map(Number)
      : [];
    const totalRows = deletedRowIndices.length + insertedRowIndices.length;
    const totalCols = deletedCols.length + insertedCols.length;

    // Check in-place cell span split (cell colSpan/rowSpan format + inserted cells/rows).
    const hasCellSpanFormat = active.some((e) => {
      if (
        (e.kind !== 'format' && e.kind !== 'update') ||
        !e.node ||
        !isElementNode(e.node) ||
        !isTableCellElement(e.node)
      ) {
        return false;
      }
      const diff = effectivePropDiff(e);
      return Boolean(
        diff &&
        (Object.hasOwn(diff.after, 'colSpan') ||
          Object.hasOwn(diff.after, 'rowSpan'))
      );
    });
    if (
      hasCellSpanFormat &&
      deletedRowPaths.length === 0 &&
      deletedCellPaths.length === 0
    ) {
      const splitCoverPaths: Path[] = [];
      const splitCellKeys = new Set<string>();
      for (const rp of insertedRowPaths) {
        splitCoverPaths.push(rp);
        const rNode = getNodeAtDoc(preDoc, rp, root);
        if (rNode && isElementNode(rNode)) {
          for (let ci = 0; ci < rNode.children.length; ci += 1) {
            if (isTableCellElement(rNode.children[ci])) {
              splitCellKeys.add([...rp, ci].join(','));
            }
          }
        }
      }
      for (const cp of insertedCellPaths) {
        splitCoverPaths.push(cp);
        splitCellKeys.add(cp.join(','));
      }
      if (
        splitCellKeys.size > 0 &&
        coversAll(
          gridPath,
          'split',
          splitCoverPaths,
          insertedCellPaths.length
            ? {
                action: 'split',
                extraColumns: insertedCellPaths.length,
              }
            : null,
          true
        )
      ) {
        return {
          memberPaths: splitCoverPaths,
          part: {
            action: 'split',
            count: splitCellKeys.size,
            kind: 'grid',
            path: gridPath,
            type: gridType,
            unit: 'cell',
          },
          root,
        };
      }
    }

    if (lone) continue;
    if (totalRows === 0 && totalCols === 0) continue;

    if (totalRows > 0 && totalCols === 0) {
      if (crossesRowMerge) continue;
      if (insertedRowIndices.length === 0) {
        if (coversAll(gridPath, 'delete', deletedRowPaths, null)) {
          return {
            memberPaths: deletedRowPaths,
            part: {
              action: 'delete',
              count: deletedRowIndices.length,
              kind: 'grid',
              path: gridPath,
              type: gridType,
              unit: 'row',
            },
            root,
          };
        }
        continue;
      }
      if (deletedRowIndices.length === 0) {
        if (coversAll(gridPath, 'insert', insertedRowPaths, null)) {
          return {
            memberPaths: insertedRowPaths,
            part: {
              action: 'insert',
              count: insertedRowIndices.length,
              kind: 'grid',
              path: gridPath,
              type: gridType,
              unit: 'row',
            },
            root,
          };
        }
        continue;
      }
      if (insertedRowIndices.length < deletedRowIndices.length) {
        continue;
      }
      const delWidth = rectangularWidthOf(deletedRowNodes);
      const insWidth = rectangularWidthOf(insertedRowNodes);
      if (delWidth === null || insWidth === null) continue;
      const delStats = totalCellSpans(deletedRowNodes);
      const insStats = totalCellSpans(insertedRowNodes);
      const memberPaths = [...deletedRowPaths, ...insertedRowPaths];
      if (
        deletedRowIndices.length !== insertedRowIndices.length ||
        delWidth !== insWidth ||
        delStats.cells !== insStats.cells ||
        delStats.spanned !== insStats.spanned
      ) {
        if (
          !isContiguousNums(deletedRowIndices) ||
          !isContiguousNums(insertedRowIndices)
        ) {
          continue;
        }
        const widens = insWidth > delWidth;
        const addsRows = insertedRowIndices.length > deletedRowIndices.length;
        if (insWidth < delWidth) continue;
        if (
          widens &&
          deletedRowIndices.length + insertedRowIndices.length !==
            allRows.length
        ) {
          continue;
        }
        if ((addsRows || widens) && insStats.cells <= delStats.cells) {
          continue;
        }
        const action = insStats.cells < delStats.cells ? 'merge' : 'split';
        const colInfo: ColumnInfo =
          action === 'split' && widens
            ? { action: 'split', extraColumns: insWidth - delWidth }
            : null;
        if (coversAll(gridPath, action, memberPaths, colInfo)) {
          return {
            memberPaths,
            part: {
              action,
              count:
                Math.abs(delStats.cells - insStats.cells) ||
                deletedRowIndices.length,
              kind: 'grid',
              path: gridPath,
              type: gridType,
              unit: 'cell',
            },
            root,
          };
        }
        continue;
      }
      if (coversAll(gridPath, 'move', memberPaths, null)) {
        return {
          memberPaths,
          part: {
            action: 'move',
            count: deletedRowIndices.length,
            ...moveIndices(deletedRowIndices, insertedRowIndices),
            kind: 'grid',
            path: gridPath,
            type: gridType,
            unit: 'row',
          },
          root,
        };
      }
      continue;
    }

    if (markedCellSpanned || totalRows > 0) continue;

    if (insertedCols.length === 0 && isContiguousNums(deletedCols)) {
      const colInfo: ColumnInfo = {
        action: 'delete',
        places: deletedCols,
      };
      if (coversAll(gridPath, 'delete', deletedCellPaths, colInfo)) {
        return {
          memberPaths: deletedCellPaths,
          part: {
            action: 'delete',
            count: deletedCols.length,
            kind: 'grid',
            path: gridPath,
            type: gridType,
            unit: 'column',
          },
          root,
        };
      }
    } else if (deletedCols.length === 0 && isContiguousNums(insertedCols)) {
      const colInfo: ColumnInfo = {
        action: 'insert',
        places: insertedCols,
      };
      if (coversAll(gridPath, 'insert', insertedCellPaths, colInfo)) {
        return {
          memberPaths: insertedCellPaths,
          part: {
            action: 'insert',
            count: insertedCols.length,
            kind: 'grid',
            path: gridPath,
            type: gridType,
            unit: 'column',
          },
          root,
        };
      }
    } else if (
      deletedCols.length > 0 &&
      deletedCols.length === insertedCols.length &&
      isContiguousNums(deletedCols) &&
      isContiguousNums(insertedCols)
    ) {
      const memberPaths = [...deletedCellPaths, ...insertedCellPaths];
      const colInfo: ColumnInfo = {
        action: 'move',
        count: deletedCols.length,
        ...moveIndices(deletedCols, insertedCols),
      };
      if (coversAll(gridPath, 'move', memberPaths, colInfo)) {
        return {
          memberPaths,
          part: {
            ...colInfo,
            kind: 'grid',
            path: gridPath,
            type: gridType,
            unit: 'column',
          },
          root,
        };
      }
    }
  }

  return null;
};
