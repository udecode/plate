import type { DocxBorder } from '../../internal/docxMappingTypes.internal';
import {
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  type XmlElement,
} from '../../internal/xmlTree';
import {
  dropProperty,
  handleBookmarkElement,
  handleMoveRangeElement,
  type ReadWordStoryContext,
} from './readWordContext.internal';
import {
  isUniformDefaultCellBorders,
  MC_NS,
  toDocxCellBorders,
  type ParsedBorderEdge,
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
import { readWordColor } from './wordStyles';

export const TBL_PR_MODELED_LOCALS = new Set([
  'tblBorders',
  'tblInd',
  'tblPrChange',
  'tblW',
]);

export const TR_PR_MODELED_LOCALS = new Set([
  'cantSplit',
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

const readWordBorderEdge = (
  ctx: ReadWordStoryContext,
  element: XmlElement | undefined
): ParsedBorderEdge | undefined => {
  if (!element) return undefined;
  const rawVal = wordAttr(element, 'val')?.trim().toLowerCase();

  if (!rawVal) return undefined;
  if (rawVal === 'none' || rawVal === 'nil') {
    return {
      border: { sizePt: 0, style: 'none' },
      isNativeSingle: false,
    };
  }
  let style: DocxBorder['style'];
  const isNativeSingle = rawVal === 'single';

  switch (rawVal) {
    case 'dashed':
    case 'dotted':
    case 'double':
    case 'single': {
      style = rawVal;
      break;
    }
    default: {
      dropProperty(ctx, 'border-style');
      style = 'single';
    }
  }

  const szRaw = Number(wordAttr(element, 'sz'));
  const sizePt = Number.isFinite(szRaw) && szRaw > 0 ? szRaw / 8 : undefined;
  const colorRead = readWordColor(element, 'color');
  const color = colorRead.kind === 'value' ? `#${colorRead.hex}` : undefined;

  return {
    border: {
      ...(color ? { color } : {}),
      ...(sizePt === undefined ? {} : { sizePt }),
      style,
    },
    isNativeSingle,
  };
};

export const readTableBorders = (
  ctx: ReadWordStoryContext,
  bordersEl: XmlElement | undefined,
  isRtl: boolean
): ParsedTableBorders | undefined => {
  if (!bordersEl) return undefined;
  const top = readWordBorderEdge(ctx, wordChild(bordersEl, 'top'));
  const bottom = readWordBorderEdge(ctx, wordChild(bordersEl, 'bottom'));
  const left = readWordBorderEdge(
    ctx,
    wordChild(bordersEl, 'left') ??
      wordChild(bordersEl, isRtl ? 'end' : 'start')
  );
  const right = readWordBorderEdge(
    ctx,
    wordChild(bordersEl, 'right') ??
      wordChild(bordersEl, isRtl ? 'start' : 'end')
  );
  const insideH = readWordBorderEdge(ctx, wordChild(bordersEl, 'insideH'));
  const insideV = readWordBorderEdge(ctx, wordChild(bordersEl, 'insideV'));

  if (!(top || bottom || left || right || insideH || insideV)) {
    return undefined;
  }

  return {
    ...(bottom ? { bottom } : {}),
    ...(insideH ? { insideH } : {}),
    ...(insideV ? { insideV } : {}),
    ...(left ? { left } : {}),
    ...(right ? { right } : {}),
    ...(top ? { top } : {}),
  };
};

export const readCellBorders = (
  ctx: ReadWordStoryContext,
  bordersEl: XmlElement | undefined,
  isRtl: boolean
): ParsedCellBorders | undefined => {
  if (!bordersEl) return undefined;
  const top = readWordBorderEdge(ctx, wordChild(bordersEl, 'top'));
  const bottom = readWordBorderEdge(ctx, wordChild(bordersEl, 'bottom'));
  const left = readWordBorderEdge(
    ctx,
    wordChild(bordersEl, 'left') ??
      wordChild(bordersEl, isRtl ? 'end' : 'start')
  );
  const right = readWordBorderEdge(
    ctx,
    wordChild(bordersEl, 'right') ??
      wordChild(bordersEl, isRtl ? 'start' : 'end')
  );

  if (!(top || bottom || left || right)) return undefined;

  return {
    ...(bottom ? { bottom } : {}),
    ...(left ? { left } : {}),
    ...(right ? { right } : {}),
    ...(top ? { top } : {}),
  };
};

export const readWordVAlign = (
  vAlignEl: XmlElement | undefined
): 'bottom' | 'center' | 'top' | undefined => {
  const val = wordAttr(vAlignEl, 'val')?.trim().toLowerCase();

  if (val === 'top' || val === 'center' || val === 'bottom') {
    return val;
  }

  return undefined;
};

const serializeXmlElementCanonical = (element: XmlElement): string => {
  const attrs = element.attributes
    .filter((attr) => attr.prefix !== 'xmlns' && attr.name !== 'xmlns')
    .map((attr) => `${attr.uri}:${attr.local}=${attr.value}`)
    .sort()
    .join(',');
  const children = xmlChildElements(element)
    .map(serializeXmlElementCanonical)
    .join('');

  return `<${element.uri}:${element.local}[${attrs}]>${children}</>`;
};

export const xmlSubsetSignature = (
  parent: XmlElement | undefined,
  excludedLocals: ReadonlySet<string>
): string => {
  if (!parent) return '';

  return xmlChildElements(parent)
    .filter((child) => !excludedLocals.has(child.local))
    .map(serializeXmlElementCanonical)
    .join('');
};

export const walkTableChildren = (
  ctx: ReadWordStoryContext,
  parent: XmlElement,
  targetLocal: 'tc' | 'tr',
  onItem: (item: XmlElement) => void,
  recordTableStructuralRevision: () => void
) => {
  for (const child of xmlChildElements(parent)) {
    if (
      isWordElement(child, 'bookmarkStart') ||
      isWordElement(child, 'bookmarkEnd')
    ) {
      handleBookmarkElement(ctx, child);
      continue;
    }
    if (handleMoveRangeElement(ctx, child)) {
      continue;
    }
    if (isWordElement(child, targetLocal)) {
      onItem(child);
      continue;
    }
    if (isWordElement(child, 'sdt')) {
      const sdtContent = wordChild(child, 'sdtContent');

      if (sdtContent) {
        walkTableChildren(
          ctx,
          sdtContent,
          targetLocal,
          onItem,
          recordTableStructuralRevision
        );
      }
      continue;
    }
    if (isWordElement(child, 'customXml') || isWordElement(child, 'smartTag')) {
      walkTableChildren(
        ctx,
        child,
        targetLocal,
        onItem,
        recordTableStructuralRevision
      );
      continue;
    }

    if (isWordElement(child, 'ins') || isWordElement(child, 'moveTo')) {
      recordTableStructuralRevision();
      walkTableChildren(
        ctx,
        child,
        targetLocal,
        onItem,
        recordTableStructuralRevision
      );
      continue;
    }
    if (isWordElement(child, 'del') || isWordElement(child, 'moveFrom')) {
      recordTableStructuralRevision();
      continue;
    }
    if (child.uri === MC_NS && child.local === 'AlternateContent') {
      const branch =
        xmlChildElements(child).find(
          (n) => n.uri === MC_NS && n.local === 'Fallback'
        ) ??
        xmlChildElements(child).find(
          (n) => n.uri === MC_NS && n.local === 'Choice'
        );

      if (branch) {
        walkTableChildren(
          ctx,
          branch,
          targetLocal,
          onItem,
          recordTableStructuralRevision
        );
      }
    }
  }
};

export const validateTableRowAndCellRevisions = (
  rowData: readonly MutableTableRow[],
  recordTableStructuralRevision: () => void
): boolean => {
  const hasAnyRowRevision = rowData.some((row) => row.revision !== undefined);

  if (hasAnyRowRevision) {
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

    let validWholeColumns = !tableHasMerge && rowData.length > 0;
    const firstRowLen = rowData[0]?.cells.length ?? 0;

    if (
      validWholeColumns &&
      rowData.some((row) => row.cells.length !== firstRowLen)
    ) {
      validWholeColumns = false;
    }
    if (validWholeColumns) {
      const allColsDeleted =
        firstRowLen > 0 &&
        rowData[0].cells.every((cell) => cell.revision?.mode === 'delete');

      if (allColsDeleted) validWholeColumns = false;
    }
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
        for (const cell of row.cells) {
          cell.revision = undefined;
        }
      }
    }
  }

  return hasAnyCellRevision;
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

    if (!(top || bottom || left || right)) return explicit;

    return {
      ...(bottom ? { bottom } : {}),
      ...(left ? { left } : {}),
      ...(right ? { right } : {}),
      ...(top ? { top } : {}),
    };
  };

  const resolvedRows = rowData.map((row) => ({
    cells: row.cells.map((cell) => {
      const borders = resolveCellBordersWithTable(
        cell.explicitBorders,
        cell,
        inheritedTblBorders
      );
      let resolvedPropRev: WordCellPropertyRevision | undefined;

      if (cell.propertyRevision) {
        const prevBorders = resolveCellBordersWithTable(
          cell.propertyRevision.previousExplicitBorders,
          cell,
          tblBordersRevisionId ? prevInheritedTblBorders : inheritedTblBorders
        );
        const prevDocxBorders = toDocxCellBorders(prevBorders);

        resolvedPropRev = {
          id: cell.propertyRevision.id,
          ...(cell.propertyRevision.previousBackgroundColor
            ? {
                previousBackgroundColor:
                  cell.propertyRevision.previousBackgroundColor,
              }
            : {}),
          ...(prevDocxBorders ? { previousBorders: prevDocxBorders } : {}),
          ...(cell.propertyRevision.previousVerticalAlign
            ? {
                previousVerticalAlign:
                  cell.propertyRevision.previousVerticalAlign,
              }
            : {}),
        };
      } else if (tblBordersRevisionId) {
        const prevBorders = resolveCellBordersWithTable(
          cell.explicitBorders,
          cell,
          prevInheritedTblBorders
        );

        if (JSON.stringify(prevBorders) !== JSON.stringify(borders)) {
          const prevDocxBorders = toDocxCellBorders(prevBorders);

          resolvedPropRev = {
            id: tblBordersRevisionId,
            ...(cell.backgroundColor
              ? { previousBackgroundColor: cell.backgroundColor }
              : {}),
            ...(prevDocxBorders ? { previousBorders: prevDocxBorders } : {}),
            ...(cell.verticalAlign
              ? { previousVerticalAlign: cell.verticalAlign }
              : {}),
          };
        }
      }

      return {
        ...(cell.backgroundColor
          ? { backgroundColor: cell.backgroundColor }
          : {}),
        ...(borders ? { borders } : {}),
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

  // Suppress identical uniform thin default borders stamped on every cell (Google Docs / LibreOffice).
  const allResolvedCells = resolvedRows.flatMap((row) => row.cells);
  const suppressUniformCellBorders =
    !parsedTblBorders && isUniformDefaultCellBorders(allResolvedCells);

  return resolvedRows.map((row) => ({
    cells: row.cells.map((cell): WordTableCell => {
      const { borders, ...rest } = cell;

      if (suppressUniformCellBorders) return rest;

      const docxBorders = toDocxCellBorders(borders);

      return docxBorders ? { ...rest, borders: docxBorders } : rest;
    }),
    ...(row.cantSplit ? { cantSplit: true } : {}),
    ...(row.header ? { header: true } : {}),
    ...(row.minHeightPx === undefined ? {} : { minHeightPx: row.minHeightPx }),
    ...(row.propertyRevision ? { propertyRevision: row.propertyRevision } : {}),
    ...(row.revision ? { revision: row.revision } : {}),
  }));
};
