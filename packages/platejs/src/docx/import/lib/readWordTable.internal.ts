import { docxLossyContent } from '../../internal/diagnostics';
import {
  isToggleDisabled,
  wordAttr,
  wordChild,
  type XmlElement,
} from '../../internal/xmlTree';
import {
  currentRevisions,
  dropProperty,
  type ReadWordStoryContext,
} from './readWordContext.internal';
import { isUniformDefaultTableBorders } from './readWordHelpers';
import {
  readCellBorders,
  readTableBorders,
  readWordVAlign,
} from './readWordTableBorders.internal';
import {
  resolveTableRows,
  validateTableRowAndCellRevisions,
  walkTableChildren,
  type MutableTableCell,
  type MutableTableRow,
} from './readWordTableHelpers.internal';
import {
  readCellPropertyRevision,
  readDelInsRevision,
  readGridWidthsPx,
  readInheritedTblBorders,
  readRowPropertyRevision,
  readTblIndPx,
  readTrMinHeightPx,
  resolveTablePropertyRevision,
} from './readWordTablePr.internal';
import type { WordBlockNode } from './readWordTypes';
import { readWordShading } from './wordStyleClassify.internal';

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
    const tblStyleId = wordAttr(wordChild(tblPr, 'tblStyle'), 'val');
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
    const parsedTblBorders = readTableBorders(
      ctx,
      wordChild(tblPr, 'tblBorders'),
      isRtlTable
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
        const rowHeader = wordChild(trPr, 'tblHeader') !== undefined;
        const cantSplitEl = wordChild(trPr, 'cantSplit');
        const rowCantSplit =
          cantSplitEl !== undefined &&
          !isToggleDisabled(wordAttr(cantSplitEl, 'val'));
        const gridBefore = Number(
          wordAttr(wordChild(trPr, 'gridBefore'), 'val')
        );
        const gridAfter = Number(wordAttr(wordChild(trPr, 'gridAfter'), 'val'));

        if (
          (Number.isFinite(gridBefore) && gridBefore > 0) ||
          (Number.isFinite(gridAfter) && gridAfter > 0)
        ) {
          hasGridOffset = true;
        }

        const minHeightPx = readTrMinHeightPx(ctx, trPr, true);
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
            const cellShd = readWordShading(wordChild(tcPr, 'shd'));
            const effectiveShd =
              cellShd.kind !== 'unset'
                ? cellShd
                : rowShd.kind !== 'unset'
                  ? rowShd
                  : tblShd;

            let backgroundColor: string | undefined;

            if (effectiveShd.kind === 'value') {
              backgroundColor = `#${effectiveShd.hex}`;
            } else if (effectiveShd.kind === 'unsupported') {
              if (
                cellShd.kind === 'unsupported' ||
                rowShd.kind === 'unsupported'
              ) {
                dropProperty(ctx, 'background-color');
              } else if (!reportedTblShdUnsupported) {
                reportedTblShdUnsupported = true;
                dropProperty(ctx, 'background-color');
              }
            }

            const explicitBorders = readCellBorders(
              ctx,
              wordChild(tcPr, 'tcBorders'),
              isRtlTable
            );
            const verticalAlign = readWordVAlign(wordChild(tcPr, 'vAlign'));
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
            const spanRaw = Number(
              wordAttr(wordChild(tcPr, 'gridSpan'), 'val')
            );
            const colSpan =
              Number.isInteger(spanRaw) && spanRaw > 1 ? spanRaw : 1;
            const vMerge = wordChild(tcPr, 'vMerge');

            if (vMerge !== undefined && wordAttr(vMerge, 'val') !== 'restart') {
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

            ctx.currentCellBackgroundHex =
              ctx.preserveTableStyles && effectiveShd.kind === 'value'
                ? effectiveShd.hex
                : undefined;
            const cellBlocks = readBlockContainer(ctx, cellEl);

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

            if (vMerge !== undefined && wordAttr(vMerge, 'val') === 'restart') {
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
