import { docxLossyContent } from '../../internal/diagnostics';
import {
  readBorders,
  type ParsedCellBorders,
  type ParsedTableBorders,
} from '../../internal/tableBorders';
import { parsePositiveTwipsPx } from '../../internal/units';
import {
  readCellPr,
  readRowPr,
  type WordColor,
  readCellSpan,
  readTblIndPx,
  readWordShading,
} from '../../internal/wordProperties';
import {
  wordValue,
  isWordElement,
  wordChild,
  xmlChildElements,
  type XmlElement,
  wordAttr,
  isToggleDisabled,
  xmlSubsetSignature,
} from '../../internal/xmlTree';
import {
  handleBookmarkElement,
  handleMoveRangeElement,
  type ReadWordStoryContext,
  registerRevision,
  currentRevisions,
  dropProperty,
} from './readWordContext.internal';
import {
  isUniformDefaultCellBorders,
  MC_NS,
  toDocxCellBorders,
  isUniformDefaultTableBorders,
} from './readWordHelpers';
import type {
  ActiveWordRevision,
  WordBlockNode,
  WordCellPropertyRevision,
  WordRowPropertyRevision,
  WordTableCell,
  WordTableRow,
  WordTablePropertyRevision,
} from './readWordTypes';

const TBL_PR_MODELED_LOCALS = new Set([
  'tblBorders',
  'tblInd',
  'tblPrChange',
  'tblW',
]);

const TR_PR_MODELED_LOCALS = new Set(['del', 'ins', 'trHeight', 'trPrChange']);

const TC_PR_MODELED_LOCALS = new Set([
  'cellDel',
  'cellIns',
  'shd',
  'tcBorders',
  'tcPrChange',
  'tcW',
  'vAlign',
]);

type MutableCellPropRev = {
  id: string;
  previousBackgroundColor?: string;
  previousExplicitBorders?: ParsedCellBorders;
  previousVerticalAlign?: 'bottom' | 'center' | 'top';
};

type MutableTableCell = {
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

type MutableTableRow = {
  cantSplit?: boolean;
  cells: MutableTableCell[];
  header: boolean;
  minHeightPx?: number;
  propertyRevision?: WordRowPropertyRevision;
  revision?: ActiveWordRevision;
};

const walkTableChildren = (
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

const validateTableRowAndCellRevisions = (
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

const resolveTableRows = (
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

const readInheritedTblBorders = (
  ctx: ReadWordStoryContext,
  propsEl: XmlElement | undefined,
  isRtlTable: boolean
): ParsedTableBorders | undefined => {
  const parsed = readBorders(
    () => dropProperty(ctx, 'border-style'),
    wordChild(propsEl, 'tblBorders'),
    isRtlTable,
    true
  );

  return parsed && !isUniformDefaultTableBorders(parsed) ? parsed : undefined;
};

const readGridWidthsPx = (
  gridEl: XmlElement | undefined
): number[] | undefined => {
  if (!gridEl) return undefined;
  const widths = xmlChildElements(gridEl)
    .filter((el) => isWordElement(el, 'gridCol'))
    .map((col) => parsePositiveTwipsPx(wordAttr(col, 'w')));

  return widths.length > 0 && widths.every((w): w is number => w !== undefined)
    ? widths
    : undefined;
};

const readDelInsRevision = (
  ctx: ReadWordStoryContext,
  propsEl: XmlElement | undefined,
  delLocal: string,
  insLocal: string,
  recordTableStructuralRevision: () => void
): Readonly<{
  revision?: ActiveWordRevision;
  skipRow?: boolean;
}> => {
  const delEl = wordChild(propsEl, delLocal);
  const insEl = wordChild(propsEl, insLocal);

  if (delEl && insEl) {
    recordTableStructuralRevision();

    return {};
  }
  if (delEl) {
    const revId = registerRevision(ctx, delEl, 'del');

    if (revId) return { revision: { id: revId, mode: 'delete' } };
    recordTableStructuralRevision();

    return { skipRow: true };
  }
  if (insEl) {
    const revId = registerRevision(ctx, insEl, 'ins');

    if (revId) return { revision: { id: revId, mode: 'insert' } };
    recordTableStructuralRevision();
  }

  return {};
};

const resolvePrChangeRevision = <D, T>(
  ctx: ReadWordStoryContext,
  cur: XmlElement | undefined,
  changeEl: XmlElement | undefined,
  prevEl: XmlElement | undefined,
  changeLocal: 'tblPrChange' | 'tcPrChange' | 'trPrChange',
  modeledLocals: ReadonlySet<string>,
  recordTableStructuralRevision: () => void,
  computeDiff: (prev: XmlElement) => D | null,
  toResult: (revId: string, diff: D) => T
): T | undefined => {
  if (!changeEl) return undefined;
  const diff =
    prevEl &&
    xmlSubsetSignature(cur, modeledLocals) ===
      xmlSubsetSignature(prevEl, modeledLocals)
      ? computeDiff(prevEl)
      : null;
  const revId = diff ? registerRevision(ctx, changeEl, changeLocal) : undefined;

  if (!diff || !revId) {
    recordTableStructuralRevision();

    return undefined;
  }

  return toResult(revId, diff);
};

const readRowPropertyRevision = (
  ctx: ReadWordStoryContext,
  trPr: XmlElement | undefined,
  trPrChangeEl: XmlElement | undefined,
  minHeightPx: number | undefined,
  recordTableStructuralRevision: () => void
): WordRowPropertyRevision | undefined =>
  resolvePrChangeRevision(
    ctx,
    trPr,
    trPrChangeEl,
    wordChild(trPrChangeEl, 'trPr'),
    'trPrChange',
    TR_PR_MODELED_LOCALS,
    recordTableStructuralRevision,
    (prevTrPr) => {
      const prevMinHeightPx = readRowPr(prevTrPr).minHeightPx;

      return prevMinHeightPx !== minHeightPx ? { prevMinHeightPx } : null;
    },
    (id, { prevMinHeightPx }) => ({
      id,
      ...(prevMinHeightPx === undefined
        ? {}
        : { previousMinHeightPx: prevMinHeightPx }),
    })
  );

const readCellPropertyRevision = (
  ctx: ReadWordStoryContext,
  tcPr: XmlElement | undefined,
  tcPrChangeEl: XmlElement | undefined,
  rowShd: WordColor,
  tblShd: WordColor,
  isRtlTable: boolean,
  current: Readonly<{
    backgroundColor?: string;
    explicitBorders?: ParsedCellBorders;
    verticalAlign?: 'bottom' | 'center' | 'top';
  }>,
  recordTableStructuralRevision: () => void
): MutableCellPropRev | undefined =>
  resolvePrChangeRevision(
    ctx,
    tcPr,
    tcPrChangeEl,
    wordChild(tcPrChangeEl, 'tcPr'),
    'tcPrChange',
    TC_PR_MODELED_LOCALS,
    recordTableStructuralRevision,
    (prevTcPr) => {
      const {
        backgroundColor: prevBackgroundColor,
        verticalAlign: prevVerticalAlign,
      } = readCellPr(prevTcPr, rowShd, tblShd);
      const prevExplicitBorders = readBorders(
        () => dropProperty(ctx, 'border-style'),
        wordChild(prevTcPr, 'tcBorders'),
        isRtlTable,
        false
      );
      const changed =
        prevBackgroundColor !== current.backgroundColor ||
        JSON.stringify(prevExplicitBorders) !==
          JSON.stringify(current.explicitBorders) ||
        prevVerticalAlign !== current.verticalAlign;

      return changed
        ? { prevBackgroundColor, prevExplicitBorders, prevVerticalAlign }
        : null;
    },
    (id, { prevBackgroundColor, prevExplicitBorders, prevVerticalAlign }) => ({
      id,
      ...(prevBackgroundColor
        ? { previousBackgroundColor: prevBackgroundColor }
        : {}),
      ...(prevExplicitBorders
        ? { previousExplicitBorders: prevExplicitBorders }
        : {}),
      ...(prevVerticalAlign
        ? { previousVerticalAlign: prevVerticalAlign }
        : {}),
    })
  );

const resolveTablePropertyRevision = (
  ctx: ReadWordStoryContext,
  params: Readonly<{
    inheritedTblBorders: ParsedTableBorders | undefined;
    marginLeftPx: number | undefined;
    prevColumnWidthsPx: number[] | undefined;
    prevInheritedTblBorders: ParsedTableBorders | undefined;
    prevMarginLeftPx: number | undefined;
    prevTblPr: XmlElement | undefined;
    recordTableStructuralRevision: () => void;
    standaloneGridResize: boolean;
    tblGridChangeEl: XmlElement | undefined;
    tblPr: XmlElement | undefined;
    tblPrChangeEl: XmlElement | undefined;
  }>
): Readonly<{
  tablePropertyRevision?: WordTablePropertyRevision;
  tblBordersRevisionId?: string;
}> => {
  const {
    inheritedTblBorders,
    marginLeftPx,
    prevColumnWidthsPx,
    prevInheritedTblBorders,
    prevMarginLeftPx,
    prevTblPr,
    recordTableStructuralRevision,
    standaloneGridResize,
    tblGridChangeEl,
    tblPr,
    tblPrChangeEl,
  } = params;

  if (tblPrChangeEl) {
    return (
      resolvePrChangeRevision(
        ctx,
        tblPr,
        tblPrChangeEl,
        prevTblPr,
        'tblPrChange',
        TBL_PR_MODELED_LOCALS,
        recordTableStructuralRevision,
        () => {
          const marginLeftChanged = prevMarginLeftPx !== marginLeftPx;
          const tblBordersChanged =
            JSON.stringify(prevInheritedTblBorders) !==
            JSON.stringify(inheritedTblBorders);

          return marginLeftChanged || tblBordersChanged || standaloneGridResize
            ? { marginLeftChanged, tblBordersChanged }
            : null;
        },
        (id, { marginLeftChanged, tblBordersChanged }) => ({
          ...(marginLeftChanged || standaloneGridResize
            ? {
                tablePropertyRevision: {
                  ...(standaloneGridResize
                    ? {
                        hasColumnWidthsChange: true,
                        previousColumnWidthsPx: prevColumnWidthsPx,
                      }
                    : {}),
                  ...(marginLeftChanged
                    ? {
                        hasMarginLeftChange: true,
                        ...(prevMarginLeftPx === undefined
                          ? {}
                          : { previousMarginLeftPx: prevMarginLeftPx }),
                      }
                    : {}),
                  id,
                },
              }
            : {}),
          ...(tblBordersChanged ? { tblBordersRevisionId: id } : {}),
        })
      ) ?? {}
    );
  }

  if (standaloneGridResize && tblGridChangeEl) {
    if (wordAttr(tblGridChangeEl, 'author')?.trim()) {
      const revId = registerRevision(ctx, tblGridChangeEl, 'tblGridChange');

      if (revId) {
        return {
          tablePropertyRevision: {
            hasColumnWidthsChange: true,
            id: revId,
            previousColumnWidthsPx: prevColumnWidthsPx,
          },
        };
      }
    }
    recordTableStructuralRevision();
  }

  return {};
};

export type BlockContainerReader = (
  ctx: ReadWordStoryContext,
  parent: XmlElement,
  suppressTocFields?: boolean
) => WordBlockNode[];

export const readTable = (
  ctx: ReadWordStoryContext,
  tbl: XmlElement,
  readBlockContainer: BlockContainerReader
): WordBlockNode => {
  const tableBindings = new Set<string>(ctx.activeBookmarks.values());

  ctx.blockBindingsStack.push(tableBindings);
  try {
    const tblPr = wordChild(tbl, 'tblPr');
    const bidiVisualEl = wordChild(tblPr, 'bidiVisual');
    const isRtlTable =
      bidiVisualEl !== undefined &&
      !isToggleDisabled(wordAttr(bidiVisualEl, 'val'));
    const tblShd = readWordShading(wordChild(tblPr, 'shd'));
    const tblStyleId = wordValue(tblPr, 'tblStyle');
    const tblLookEl = wordChild(tblPr, 'tblLook');
    const tblLookFirstRowAttr = wordAttr(tblLookEl, 'firstRow');
    const tblLookVal = wordAttr(tblLookEl, 'val');
    const tblLookFirstRow =
      tblLookFirstRowAttr !== undefined
        ? tblLookFirstRowAttr === '1' ||
          tblLookFirstRowAttr.toLowerCase() === 'true'
        : tblLookVal !== undefined &&
          (Number.parseInt(tblLookVal, 16) & 0x00_20) !== 0;
    const isPresentationHeaderFirstRow =
      ctx.styles.isPresentationTableStyle(tblStyleId) && tblLookFirstRow;

    if (ctx.styles.hasTableStyleShading(tblStyleId)) {
      dropProperty(ctx, 'background-color');
    }

    const marginLeftPx = readTblIndPx(tblPr);
    const parsedTblBorders = readBorders(
      () => dropProperty(ctx, 'border-style'),
      wordChild(tblPr, 'tblBorders'),
      isRtlTable,
      true
    );
    const inheritedTblBorders =
      parsedTblBorders && !isUniformDefaultTableBorders(parsedTblBorders)
        ? parsedTblBorders
        : undefined;
    const tblGrid = wordChild(tbl, 'tblGrid');
    const validGridWidths = readGridWidthsPx(tblGrid);

    const rowData: MutableTableRow[] = [];
    // Track active vertical merge anchor cells by grid column index.
    const activeVMerge = new Map<number, MutableTableCell>();
    let hasGridOffset = false;
    let maxGridCols = 0;
    let sawTableStructuralRevision = false;

    const recordTableStructuralRevision = () => {
      if (sawTableStructuralRevision) return;
      sawTableStructuralRevision = true;
      ctx.diagnostics.push(
        docxLossyContent({
          feature: 'tracked-revision',
          message:
            'DOCX table row or cell tracked revisions cannot be preserved losslessly.',
          part: ctx.part,
        })
      );
    };

    const tblGridChangeEl = wordChild(tblGrid, 'tblGridChange');
    const prevValidGridWidths = readGridWidthsPx(
      wordChild(tblGridChangeEl, 'tblGrid')
    );

    const tblPrChangeEl = wordChild(tblPr, 'tblPrChange');
    const prevTblPr = wordChild(tblPrChangeEl, 'tblPr');
    const prevMarginLeftPx = readTblIndPx(prevTblPr);
    const prevInheritedTblBorders = readInheritedTblBorders(
      ctx,
      prevTblPr,
      isRtlTable
    );

    let reportedTblShdUnsupported = false;

    walkTableChildren(
      ctx,
      tbl,
      'tr',
      (child) => {
        const tblPrEx = wordChild(child, 'tblPrEx');
        const rowShd = readWordShading(wordChild(tblPrEx, 'shd'));
        const trPr = wordChild(child, 'trPr');

        const rowRevResult = readDelInsRevision(
          ctx,
          trPr,
          'del',
          'ins',
          recordTableStructuralRevision
        );

        if (rowRevResult.skipRow) return;
        const rowRevision = rowRevResult.revision;
        const {
          header: rowHeader = false,
          cantSplit: rowCantSplit = false,
          minHeightPx,
          exact,
        } = readRowPr(trPr);
        const gridBefore = Number(wordValue(trPr, 'gridBefore'));
        const gridAfter = Number(wordValue(trPr, 'gridAfter'));

        if (
          (Number.isFinite(gridBefore) && gridBefore > 0) ||
          (Number.isFinite(gridAfter) && gridAfter > 0)
        ) {
          hasGridOffset = true;
        }

        if (exact) dropProperty(ctx, 'row-height');
        const rowPropertyRevision = readRowPropertyRevision(
          ctx,
          trPr,
          wordChild(trPr, 'trPrChange'),
          minHeightPx,
          recordTableStructuralRevision
        );

        const rowIndex = rowData.length;
        const cells: MutableTableCell[] = [];
        let colIndex = 0;

        walkTableChildren(
          ctx,
          child,
          'tc',
          (cellEl) => {
            const tcPr = wordChild(cellEl, 'tcPr');
            const { revision: cellRevision } = readDelInsRevision(
              ctx,
              tcPr,
              'cellDel',
              'cellIns',
              recordTableStructuralRevision
            );

            if (wordChild(tcPr, 'cellMerge')) {
              recordTableStructuralRevision();
            }
            const { backgroundColor, verticalAlign, unsupported, inherited } =
              readCellPr(tcPr, rowShd, tblShd);
            if (unsupported && (!inherited || !reportedTblShdUnsupported)) {
              if (inherited) reportedTblShdUnsupported = true;
              dropProperty(ctx, 'background-color');
            }
            const explicitBorders = readBorders(
              () => dropProperty(ctx, 'border-style'),
              wordChild(tcPr, 'tcBorders'),
              isRtlTable,
              false
            );
            const cellPropertyRevision = readCellPropertyRevision(
              ctx,
              tcPr,
              wordChild(tcPr, 'tcPrChange'),
              rowShd,
              tblShd,
              isRtlTable,
              { backgroundColor, explicitBorders, verticalAlign },
              recordTableStructuralRevision
            );
            const { colSpan = 1, merge } = readCellSpan(tcPr);
            if (merge === 'continue') {
              const anchor = activeVMerge.get(colIndex);

              if (anchor) {
                anchor.rowSpan += 1;
                if (explicitBorders?.bottom) {
                  anchor.explicitBorders = {
                    ...anchor.explicitBorders,
                    bottom: explicitBorders.bottom,
                  };
                }
                colIndex += colSpan;

                return;
              }
            }

            const previousCellBackgroundHex = ctx.currentCellBackgroundHex;

            ctx.currentCellBackgroundHex = ctx.preserveTableStyles
              ? backgroundColor?.slice(1)
              : undefined;
            ctx.inTableCellDepth += 1;
            const cellBlocks = readBlockContainer(ctx, cellEl);
            ctx.inTableCellDepth -= 1;

            ctx.currentCellBackgroundHex = previousCellBackgroundHex;
            const cell: MutableTableCell = {
              ...(backgroundColor ? { backgroundColor } : {}),
              children:
                cellBlocks.length > 0
                  ? cellBlocks
                  : [{ children: [], kind: 'paragraph', revisions: [] }],
              colIndex,
              colSpan,
              ...(explicitBorders ? { explicitBorders } : {}),
              header:
                rowHeader || (rowIndex === 0 && isPresentationHeaderFirstRow),
              ...(cellPropertyRevision
                ? { propertyRevision: cellPropertyRevision }
                : {}),
              ...(cellRevision ? { revision: cellRevision } : {}),
              rowIndex,
              rowSpan: 1,
              ...(verticalAlign ? { verticalAlign } : {}),
            };

            if (merge === 'restart') {
              for (let c = 0; c < colSpan; c += 1) {
                activeVMerge.set(colIndex + c, cell);
              }
            } else {
              for (let c = 0; c < colSpan; c += 1) {
                activeVMerge.delete(colIndex + c);
              }
            }
            cells.push(cell);
            colIndex += colSpan;
          },
          recordTableStructuralRevision
        );

        if (colIndex > maxGridCols) maxGridCols = colIndex;
        rowData.push({
          ...(rowCantSplit ? { cantSplit: true } : {}),
          cells,
          header: rowHeader,
          ...(minHeightPx === undefined ? {} : { minHeightPx }),
          ...(rowPropertyRevision
            ? { propertyRevision: rowPropertyRevision }
            : {}),
          ...(rowRevision ? { revision: rowRevision } : {}),
        });
      },
      recordTableStructuralRevision
    );

    const hasAnyCellRevision = validateTableRowAndCellRevisions(
      rowData,
      recordTableStructuralRevision
    );

    const columnWidthsPx =
      !hasGridOffset &&
      validGridWidths &&
      validGridWidths.length === maxGridCols
        ? validGridWidths
        : undefined;
    const prevColumnWidthsPx =
      !hasGridOffset &&
      prevValidGridWidths &&
      columnWidthsPx &&
      prevValidGridWidths.length === columnWidthsPx.length
        ? prevValidGridWidths
        : undefined;
    const standaloneGridResize =
      !hasAnyCellRevision &&
      tblGridChangeEl !== undefined &&
      prevColumnWidthsPx !== undefined &&
      JSON.stringify(prevColumnWidthsPx) !== JSON.stringify(columnWidthsPx);

    if (!hasAnyCellRevision && tblGridChangeEl && !standaloneGridResize) {
      recordTableStructuralRevision();
    }

    const { tablePropertyRevision, tblBordersRevisionId } =
      resolveTablePropertyRevision(ctx, {
        inheritedTblBorders,
        marginLeftPx,
        prevColumnWidthsPx,
        prevInheritedTblBorders,
        prevMarginLeftPx,
        prevTblPr,
        recordTableStructuralRevision,
        standaloneGridResize,
        tblGridChangeEl,
        tblPr,
        tblPrChangeEl,
      });

    const rows = resolveTableRows(
      rowData,
      maxGridCols,
      parsedTblBorders,
      inheritedTblBorders,
      prevInheritedTblBorders,
      tblBordersRevisionId
    );

    const bindings = tableBindings.size > 0 ? [...tableBindings] : undefined;

    return {
      ...(bindings ? { bindingIds: bindings } : {}),
      ...(columnWidthsPx ? { columnWidthsPx } : {}),
      kind: 'table',
      ...(marginLeftPx === undefined ? {} : { marginLeftPx }),
      ...(tablePropertyRevision
        ? { propertyRevision: tablePropertyRevision }
        : {}),
      revisions: currentRevisions(ctx),
      rows,
    };
  } finally {
    ctx.blockBindingsStack.pop();
  }
};
