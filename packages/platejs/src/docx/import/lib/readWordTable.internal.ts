import { docxLossyContent } from '../../internal/diagnostics';
import { parsePositiveTwipsPx } from '../../internal/units';
import {
  isToggleDisabled,
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  type XmlElement,
} from '../../internal/xmlTree';
import {
  currentRevisions,
  dropProperty,
  registerRevision,
  type ReadWordStoryContext,
} from './readWordContext.internal';
import { isUniformDefaultTableBorders } from './readWordHelpers';
import {
  readCellBorders,
  readTableBorders,
  readWordVAlign,
  resolveTableRows,
  TBL_PR_MODELED_LOCALS,
  TC_PR_MODELED_LOCALS,
  TR_PR_MODELED_LOCALS,
  validateTableRowAndCellRevisions,
  walkTableChildren,
  xmlSubsetSignature,
  type MutableCellPropRev,
  type MutableTableCell,
  type MutableTableRow,
} from './readWordTableHelpers.internal';
import type {
  ActiveWordRevision,
  WordBlockNode,
  WordRowPropertyRevision,
  WordTablePropertyRevision,
} from './readWordTypes';
import { readWordShading } from './wordStyles';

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

    const readTblIndPx = (propsEl: XmlElement | undefined) => {
      const ind = wordChild(propsEl, 'tblInd');
      const indType = wordAttr(ind, 'type')?.toLowerCase();

      return ind && (!indType || indType === 'dxa')
        ? parsePositiveTwipsPx(wordAttr(ind, 'w'))
        : undefined;
    };
    const readInheritedTblBorders = (propsEl: XmlElement | undefined) => {
      const parsed = readTableBorders(
        ctx,
        wordChild(propsEl, 'tblBorders'),
        isRtlTable
      );

      return parsed && !isUniformDefaultTableBorders(parsed)
        ? parsed
        : undefined;
    };
    const readGridWidthsPx = (gridEl: XmlElement | undefined) => {
      if (!gridEl) return undefined;
      const widths = xmlChildElements(gridEl)
        .filter((el) => isWordElement(el, 'gridCol'))
        .map((col) => parsePositiveTwipsPx(wordAttr(col, 'w')));

      return widths.length > 0 &&
        widths.every((w): w is number => w !== undefined)
        ? widths
        : undefined;
    };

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
    const prevInheritedTblBorders = readInheritedTblBorders(prevTblPr);

    const readDelInsRevision = (
      propsEl: XmlElement | undefined,
      delLocal: string,
      insLocal: string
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

    const readTrMinHeightPx = (
      propsEl: XmlElement | undefined,
      reportExactDrop: boolean
    ): number | undefined => {
      const el = wordChild(propsEl, 'trHeight');
      const hRule = wordAttr(el, 'hRule')?.toLowerCase();

      if (!el || hRule === 'auto') return undefined;
      const heightPx = parsePositiveTwipsPx(wordAttr(el, 'val'));

      if (reportExactDrop && heightPx !== undefined && hRule === 'exact') {
        dropProperty(ctx, 'row-height');
      }

      return heightPx;
    };

    let reportedTblShdUnsupported = false;

    walkTableChildren(
      ctx,
      tbl,
      'tr',
      (child) => {
        const tblPrEx = wordChild(child, 'tblPrEx');
        const rowShd = readWordShading(wordChild(tblPrEx, 'shd'));
        const trPr = wordChild(child, 'trPr');

        const trPrChangeEl = wordChild(trPr, 'trPrChange');
        const rowRevResult = readDelInsRevision(trPr, 'del', 'ins');

        if (rowRevResult.skipRow) return;
        const rowRevision = rowRevResult.revision;
        const rowHeader = wordChild(trPr, 'tblHeader') !== undefined;
        const cantSplitEl = wordChild(trPr, 'cantSplit');
        const cantSplitVal = wordAttr(cantSplitEl, 'val')?.trim().toLowerCase();
        const rowCantSplit =
          cantSplitEl !== undefined &&
          cantSplitVal !== '0' &&
          cantSplitVal !== 'false' &&
          cantSplitVal !== 'off';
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

        const minHeightPx = readTrMinHeightPx(trPr, true);

        let rowPropertyRevision: WordRowPropertyRevision | undefined;

        if (trPrChangeEl) {
          const prevTrPr = wordChild(trPrChangeEl, 'trPr');
          const prevMinHeightPx = readTrMinHeightPx(prevTrPr, false);
          const unmodeledRowDiff =
            xmlSubsetSignature(trPr, TR_PR_MODELED_LOCALS) !==
            xmlSubsetSignature(prevTrPr, TR_PR_MODELED_LOCALS);

          if (
            !prevTrPr ||
            unmodeledRowDiff ||
            prevMinHeightPx === minHeightPx
          ) {
            recordTableStructuralRevision();
          } else {
            const revId = registerRevision(ctx, trPrChangeEl, 'trPrChange');

            if (revId) {
              rowPropertyRevision = {
                id: revId,
                ...(prevMinHeightPx === undefined
                  ? {}
                  : { previousMinHeightPx: prevMinHeightPx }),
              };
            } else {
              recordTableStructuralRevision();
            }
          }
        }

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
              tcPr,
              'cellDel',
              'cellIns'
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
            const tcPrChangeEl = wordChild(tcPr, 'tcPrChange');
            let cellPropertyRevision: MutableCellPropRev | undefined;

            if (tcPrChangeEl) {
              const prevTcPr = wordChild(tcPrChangeEl, 'tcPr');
              const prevCellShd = readWordShading(wordChild(prevTcPr, 'shd'));
              const prevEffectiveShd =
                prevCellShd.kind !== 'unset'
                  ? prevCellShd
                  : rowShd.kind !== 'unset'
                    ? rowShd
                    : tblShd;
              const prevBackgroundColor =
                prevEffectiveShd.kind === 'value'
                  ? `#${prevEffectiveShd.hex}`
                  : undefined;
              const prevExplicitBorders = readCellBorders(
                ctx,
                wordChild(prevTcPr, 'tcBorders'),
                isRtlTable
              );
              const prevVerticalAlign = readWordVAlign(
                wordChild(prevTcPr, 'vAlign')
              );
              const unmodeledCellDiff =
                xmlSubsetSignature(tcPr, TC_PR_MODELED_LOCALS) !==
                xmlSubsetSignature(prevTcPr, TC_PR_MODELED_LOCALS);
              const modeledCellDiff =
                prevBackgroundColor !== backgroundColor ||
                JSON.stringify(prevExplicitBorders) !==
                  JSON.stringify(explicitBorders) ||
                prevVerticalAlign !== verticalAlign;

              if (!prevTcPr || unmodeledCellDiff || !modeledCellDiff) {
                recordTableStructuralRevision();
              } else {
                const revId = registerRevision(ctx, tcPrChangeEl, 'tcPrChange');

                if (revId) {
                  cellPropertyRevision = {
                    id: revId,
                    ...(prevBackgroundColor
                      ? { previousBackgroundColor: prevBackgroundColor }
                      : {}),
                    ...(prevExplicitBorders
                      ? { previousExplicitBorders: prevExplicitBorders }
                      : {}),
                    ...(prevVerticalAlign
                      ? { previousVerticalAlign: prevVerticalAlign }
                      : {}),
                  };
                } else {
                  recordTableStructuralRevision();
                }
              }
            }
            const spanRaw = Number(
              wordAttr(wordChild(tcPr, 'gridSpan'), 'val')
            );
            const colSpan =
              Number.isInteger(spanRaw) && spanRaw > 1 ? spanRaw : 1;
            const vMerge = wordChild(tcPr, 'vMerge');

            if (vMerge !== undefined) {
              const vVal = wordAttr(vMerge, 'val');

              if (vVal !== 'restart') {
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

    let tablePropertyRevision: WordTablePropertyRevision | undefined;
    let tblBordersRevisionId: string | undefined;

    if (tblPrChangeEl) {
      const unmodeledTblDiff =
        xmlSubsetSignature(tblPr, TBL_PR_MODELED_LOCALS) !==
        xmlSubsetSignature(prevTblPr, TBL_PR_MODELED_LOCALS);
      const marginLeftChanged = prevMarginLeftPx !== marginLeftPx;
      const tblBordersChanged =
        JSON.stringify(prevInheritedTblBorders) !==
        JSON.stringify(inheritedTblBorders);
      const modeledTblDiff =
        marginLeftChanged || tblBordersChanged || standaloneGridResize;

      if (!prevTblPr || unmodeledTblDiff || !modeledTblDiff) {
        recordTableStructuralRevision();
      } else {
        const revId = registerRevision(ctx, tblPrChangeEl, 'tblPrChange');

        if (revId) {
          if (marginLeftChanged || standaloneGridResize) {
            tablePropertyRevision = {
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
              id: revId,
            };
          }
          if (tblBordersChanged) {
            tblBordersRevisionId = revId;
          }
        } else {
          recordTableStructuralRevision();
        }
      }
    } else if (standaloneGridResize && tblGridChangeEl) {
      if (wordAttr(tblGridChangeEl, 'author')?.trim()) {
        const revId = registerRevision(ctx, tblGridChangeEl, 'tblGridChange');

        if (revId) {
          tablePropertyRevision = {
            hasColumnWidthsChange: true,
            id: revId,
            previousColumnWidthsPx: prevColumnWidthsPx,
          };
        } else {
          recordTableStructuralRevision();
        }
      } else {
        recordTableStructuralRevision();
      }
    }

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
