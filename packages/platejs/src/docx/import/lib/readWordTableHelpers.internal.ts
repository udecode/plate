import {
  isWordElement,
  wordChild,
  xmlChildElements,
  type XmlElement,
} from '../../internal/xmlTree';
import {
  handleBookmarkElement,
  handleMoveRangeElement,
  type ReadWordStoryContext,
} from './readWordContext.internal';
import {
  isUniformDefaultCellBorders,
  MC_NS,
  toDocxCellBorders,
  type ParsedCellBorders,
  type ParsedTableBorders,
} from './readWordHelpers';
import type {
  ActiveWordRevision,
  WordBlockNode,
  WordCellPropertyRevision,
  WordRowPropertyRevision,
  WordTableCell,
  WordTableRow,
} from './readWordTypes';

export const TBL_PR_MODELED_LOCALS = new Set([
  'tblBorders',
  'tblInd',
  'tblPrChange',
  'tblW',
]);

export const TR_PR_MODELED_LOCALS = new Set([
  'del',
  'ins',
  'trHeight',
  'trPrChange',
]);

export const TC_PR_MODELED_LOCALS = new Set([
  'cellDel',
  'cellIns',
  'shd',
  'tcBorders',
  'tcPrChange',
  'tcW',
  'vAlign',
]);

export type MutableCellPropRev = {
  id: string;
  previousBackgroundColor?: string;
  previousExplicitBorders?: ParsedCellBorders;
  previousVerticalAlign?: 'bottom' | 'center' | 'top';
};

export type MutableTableCell = {
  backgroundColor?: string;
  children: readonly WordBlockNode[];
  colIndex: number;
  colSpan: number;
  explicitBorders?: ParsedCellBorders;
  header: boolean;
  propertyRevision?: MutableCellPropRev;
  revision?: ActiveWordRevision;
  rowIndex: number;
  rowSpan: number;
  verticalAlign?: 'bottom' | 'center' | 'top';
};

export type MutableTableRow = {
  cantSplit?: boolean;
  cells: MutableTableCell[];
  header: boolean;
  minHeightPx?: number;
  propertyRevision?: WordRowPropertyRevision;
  revision?: ActiveWordRevision;
};

export const walkTableChildren = (
  ctx: ReadWordStoryContext,
  parent: XmlElement,
  targetLocal: 'tc' | 'tr',
  onItem: (item: XmlElement) => void,
  recordTableStructuralRevision: () => void
) => {
  const recurse = (next: XmlElement | undefined) => {
    if (next) {
      walkTableChildren(
        ctx,
        next,
        targetLocal,
        onItem,
        recordTableStructuralRevision
      );
    }
  };

  for (const child of xmlChildElements(parent)) {
    if (
      isWordElement(child, 'bookmarkStart') ||
      isWordElement(child, 'bookmarkEnd')
    ) {
      handleBookmarkElement(ctx, child);
      continue;
    }
    if (handleMoveRangeElement(ctx, child)) continue;
    if (isWordElement(child, targetLocal)) {
      onItem(child);
      continue;
    }
    if (isWordElement(child, 'sdt')) {
      recurse(wordChild(child, 'sdtContent'));
      continue;
    }
    if (isWordElement(child, 'customXml') || isWordElement(child, 'smartTag')) {
      recurse(child);
      continue;
    }
    if (isWordElement(child, 'ins') || isWordElement(child, 'moveTo')) {
      recordTableStructuralRevision();
      recurse(child);
      continue;
    }
    if (isWordElement(child, 'del') || isWordElement(child, 'moveFrom')) {
      recordTableStructuralRevision();
      continue;
    }
    if (child.uri === MC_NS && child.local === 'AlternateContent') {
      const children = xmlChildElements(child);

      recurse(
        children.find((n) => n.uri === MC_NS && n.local === 'Fallback') ??
          children.find((n) => n.uri === MC_NS && n.local === 'Choice')
      );
    }
  }
};

export const validateTableRowAndCellRevisions = (
  rowData: readonly MutableTableRow[],
  recordTableStructuralRevision: () => void
): boolean => {
  if (rowData.some((row) => row.revision !== undefined)) {
    const allRowsDeleted =
      rowData.length > 0 &&
      rowData.every((row) => row.revision?.mode === 'delete');
    const spansAcrossRevisedRow = rowData.some((row, rIdx) =>
      row.cells.some((cell) => {
        if (cell.rowSpan <= 1) return false;
        const baseRev = row.revision;

        for (let k = 1; k < cell.rowSpan; k += 1) {
          const targetRow = rowData[rIdx + k];

          if (
            !targetRow ||
            targetRow.revision?.id !== baseRev?.id ||
            targetRow.revision?.mode !== baseRev?.mode
          ) {
            return true;
          }
        }

        return false;
      })
    );

    if (allRowsDeleted || spansAcrossRevisedRow) {
      recordTableStructuralRevision();
    }
  }

  const hasAnyCellRevision = rowData.some((row) =>
    row.cells.some((cell) => cell.revision !== undefined)
  );

  if (hasAnyCellRevision) {
    const tableHasMerge = rowData.some((row) =>
      row.cells.some((cell) => cell.colSpan > 1 || cell.rowSpan > 1)
    );
    const byRevisionKey = new Map<string, Map<number, number[]>>();

    rowData.forEach((row, rIdx) => {
      row.cells.forEach((cell, cIdx) => {
        if (!cell.revision) return;
        const key = `${cell.revision.mode}:${cell.revision.id}`;
        let byRow = byRevisionKey.get(key);

        if (!byRow) {
          byRow = new Map();
          byRevisionKey.set(key, byRow);
        }
        const list = byRow.get(rIdx) ?? [];

        list.push(cIdx);
        byRow.set(rIdx, list);
      });
    });

    const firstRowLen = rowData[0]?.cells.length ?? 0;
    let validWholeColumns =
      !tableHasMerge &&
      rowData.length > 0 &&
      rowData.every((row) => row.cells.length === firstRowLen) &&
      !(
        firstRowLen > 0 &&
        rowData[0].cells.every((cell) => cell.revision?.mode === 'delete')
      );

    if (validWholeColumns) {
      for (const byRow of byRevisionKey.values()) {
        if (byRow.size !== rowData.length) {
          validWholeColumns = false;
          break;
        }
        let expected: string | null = null;

        for (let r = 0; r < rowData.length; r += 1) {
          const indices = byRow.get(r);

          if (
            !indices ||
            indices.length === 0 ||
            !indices.every((idx, pos) => idx === indices[0] + pos)
          ) {
            validWholeColumns = false;
            break;
          }
          const sig = indices.join(',');

          if (expected === null) expected = sig;
          else if (expected !== sig) {
            validWholeColumns = false;
            break;
          }
        }
        if (!validWholeColumns) break;
      }
    }

    if (!validWholeColumns) {
      recordTableStructuralRevision();
      for (const row of rowData) {
        for (const cell of row.cells) cell.revision = undefined;
      }
    }
  }

  return hasAnyCellRevision;
};

const buildCellPropRev = (
  id: string,
  prevBg: string | undefined,
  prevBorders: ParsedCellBorders | undefined,
  prevVAlign: 'bottom' | 'center' | 'top' | undefined
): WordCellPropertyRevision => {
  const prevDocxBorders = toDocxCellBorders(prevBorders);

  return {
    id,
    ...(prevBg ? { previousBackgroundColor: prevBg } : {}),
    ...(prevDocxBorders ? { previousBorders: prevDocxBorders } : {}),
    ...(prevVAlign ? { previousVerticalAlign: prevVAlign } : {}),
  };
};

export const resolveTableRows = (
  rowData: readonly MutableTableRow[],
  maxGridCols: number,
  parsedTblBorders: ParsedTableBorders | undefined,
  inheritedTblBorders: ParsedTableBorders | undefined,
  prevInheritedTblBorders: ParsedTableBorders | undefined,
  tblBordersRevisionId: string | undefined
): WordTableRow[] => {
  const rowCount = rowData.length;
  const resolveCellBordersWithTable = (
    explicit: ParsedCellBorders | undefined,
    cell: MutableTableCell,
    tableBorders: ParsedTableBorders | undefined
  ): ParsedCellBorders | undefined => {
    if (!tableBorders) return explicit;
    const top =
      explicit?.top ??
      (cell.rowIndex === 0 ? tableBorders.top : tableBorders.insideH);
    const bottom =
      explicit?.bottom ??
      (cell.rowIndex + cell.rowSpan >= rowCount
        ? tableBorders.bottom
        : tableBorders.insideH);
    const left =
      explicit?.left ??
      (cell.colIndex === 0 ? tableBorders.left : tableBorders.insideV);
    const right =
      explicit?.right ??
      (cell.colIndex + cell.colSpan >= maxGridCols
        ? tableBorders.right
        : tableBorders.insideV);

    return top || bottom || left || right
      ? {
          ...(bottom ? { bottom } : {}),
          ...(left ? { left } : {}),
          ...(right ? { right } : {}),
          ...(top ? { top } : {}),
        }
      : explicit;
  };

  const cellBordersMatrix = rowData.map((row) =>
    row.cells.map((cell) =>
      resolveCellBordersWithTable(
        cell.explicitBorders,
        cell,
        inheritedTblBorders
      )
    )
  );
  // Suppress identical uniform thin default borders stamped on every cell (Google Docs / LibreOffice).
  const suppressUniformCellBorders =
    !parsedTblBorders &&
    isUniformDefaultCellBorders(
      cellBordersMatrix.flatMap((row) => row.map((borders) => ({ borders })))
    );

  return rowData.map((row, rIdx) => ({
    cells: row.cells.map((cell, cIdx): WordTableCell => {
      const borders = cellBordersMatrix[rIdx][cIdx];
      let resolvedPropRev: WordCellPropertyRevision | undefined;

      if (cell.propertyRevision) {
        resolvedPropRev = buildCellPropRev(
          cell.propertyRevision.id,
          cell.propertyRevision.previousBackgroundColor,
          resolveCellBordersWithTable(
            cell.propertyRevision.previousExplicitBorders,
            cell,
            tblBordersRevisionId ? prevInheritedTblBorders : inheritedTblBorders
          ),
          cell.propertyRevision.previousVerticalAlign
        );
      } else if (tblBordersRevisionId) {
        const prevBorders = resolveCellBordersWithTable(
          cell.explicitBorders,
          cell,
          prevInheritedTblBorders
        );

        if (JSON.stringify(prevBorders) !== JSON.stringify(borders)) {
          resolvedPropRev = buildCellPropRev(
            tblBordersRevisionId,
            cell.backgroundColor,
            prevBorders,
            cell.verticalAlign
          );
        }
      }

      const docxBorders = suppressUniformCellBorders
        ? undefined
        : toDocxCellBorders(borders);

      return {
        ...(cell.backgroundColor
          ? { backgroundColor: cell.backgroundColor }
          : {}),
        ...(docxBorders ? { borders: docxBorders } : {}),
        children: cell.children,
        ...(cell.colSpan > 1 ? { colSpan: cell.colSpan } : {}),
        ...(cell.header ? { header: true } : {}),
        ...(resolvedPropRev ? { propertyRevision: resolvedPropRev } : {}),
        ...(cell.revision ? { revision: cell.revision } : {}),
        ...(cell.rowSpan > 1 ? { rowSpan: cell.rowSpan } : {}),
        ...(cell.verticalAlign ? { verticalAlign: cell.verticalAlign } : {}),
      };
    }),
    ...(row.cantSplit ? { cantSplit: true } : {}),
    ...(row.header ? { header: true } : {}),
    ...(row.minHeightPx === undefined ? {} : { minHeightPx: row.minHeightPx }),
    ...(row.propertyRevision ? { propertyRevision: row.propertyRevision } : {}),
    ...(row.revision ? { revision: row.revision } : {}),
  }));
};
