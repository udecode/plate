import { parseCssColorToHex } from '../../internal/colors';
import { pixelToTwip, pointToTwip } from '../../internal/units';
import { el, type XmlChild, type XmlRaw } from '../../internal/xmlWriter';
import type {
  CompiledBlock,
  CompiledTable,
  CompiledTableRow,
} from './compileAst';
import {
  buildReviewBookmarkEnds,
  buildReviewBookmarkStarts,
  mergeBlockReviewBookmarks,
} from './ooxmlBlockHelpers.internal';
import {
  mergeRunStyles,
  type OoxmlBuildContext,
  type ScopeContext,
} from './ooxmlContext.internal';
import { narrowedWidth, TABLE_CELL_MARGIN } from './ooxmlPageContext.internal';
import {
  buildCellPrChildren,
  buildTablePropertiesAndGrid,
  resolveTableColumnWidths,
} from './ooxmlTableLayout.internal';
import type { DocxRunStyle } from './styles';

type TableRowSpanState = { colSpan: number; rowSpan: number };

const buildTrPrBase = (
  row: CompiledTableRow,
  minHeightPx: number | undefined
): XmlChild[] => [
  minHeightPx !== undefined
    ? el('w:trHeight', {
        'w:hRule': 'atLeast',
        'w:val': pixelToTwip(minHeightPx),
      })
    : null,
  row.cantSplit ? el('w:cantSplit') : null,
  row.header ? el('w:tblHeader') : null,
];

export const buildTableXml = (
  ctx: OoxmlBuildContext,
  table: CompiledTable,
  scope: ScopeContext,
  buildBlocks: (
    blocks: readonly CompiledBlock[],
    blockScope: ScopeContext
  ) => XmlRaw[],
  reviewStarts?: readonly string[],
  reviewEnds?: readonly string[]
): XmlRaw => {
  const { styles } = ctx;
  const borderless = table.borders === 'none';
  const calloutVariantStyle =
    table.isCallout &&
    table.calloutVariant &&
    styles?.callout?.variants &&
    Object.hasOwn(styles.callout.variants, table.calloutVariant)
      ? styles.callout.variants[table.calloutVariant]
      : undefined;
  const calloutVariantBorderHex = parseCssColorToHex(
    calloutVariantStyle?.borderColor
  );
  const defaultBorderColor =
    parseCssColorToHex(styles?.table?.borderColor) ?? '000000';
  const cellMargin =
    typeof styles?.table?.cellPaddingPt === 'number' &&
    Number.isFinite(styles.table.cellPaddingPt) &&
    styles.table.cellPaddingPt >= 0
      ? pointToTwip(styles.table.cellPaddingPt)
      : TABLE_CELL_MARGIN;

  const { colWidthsTwips, numCols, totalTableWidth, widthScale } =
    resolveTableColumnWidths(table, scope.maximumWidth);

  const styleHeaderBgHex = table.isCallout
    ? undefined
    : parseCssColorToHex(styles?.table?.header?.backgroundColor);
  const firstRow = table.rows[0];
  const firstRowIsHeader =
    firstRow !== undefined &&
    firstRow.cells.length > 0 &&
    (firstRow.header === true ||
      firstRow.cells.every((cell) => cell.header === true));
  const tableHeaderStyleId =
    styleHeaderBgHex !== undefined &&
    firstRowIsHeader &&
    firstRow.cells.some((cell) => !parseCssColorToHex(cell.backgroundColor))
      ? ctx.wordStyles.tableHeaderStyle(styleHeaderBgHex)
      : undefined;

  const { tblGrid, tblPrChildren } = buildTablePropertiesAndGrid(
    ctx,
    table,
    scope,
    {
      borderless,
      cellMargin,
      colWidthsTwips,
      defaultBorderColor,
      numCols,
      tableHeaderStyleId,
      totalTableWidth,
      widthScale,
    }
  );

  const rowSpanMap = new Map<number, TableRowSpanState>();
  const emitEmptyCell = (
    colSpan: number,
    vMergeContinue: boolean,
    widthTwips: number | undefined
  ): XmlRaw =>
    el('w:tc', undefined, [
      el('w:tcPr', undefined, [
        widthTwips !== undefined
          ? el('w:tcW', { 'w:w': widthTwips, 'w:type': 'dxa' })
          : null,
        colSpan > 1 ? el('w:gridSpan', { 'w:val': colSpan }) : null,
        vMergeContinue ? el('w:vMerge', { 'w:val': 'continue' }) : null,
      ]),
      el('w:p'),
    ]);

  const drainRowSpans = (colIdx: { index: number }, targetCells: XmlRaw[]) => {
    let span = rowSpanMap.get(colIdx.index);

    while (span && span.rowSpan > 0) {
      const spanCols = span.colSpan > 1 ? span.colSpan : 1;
      const width = colWidthsTwips
        .slice(colIdx.index, colIdx.index + spanCols)
        .reduce((sum, w) => sum + w, 0);

      targetCells.push(emitEmptyCell(span.colSpan, true, width || undefined));
      if (span.rowSpan - 1 === 0) {
        rowSpanMap.delete(colIdx.index);
      } else {
        rowSpanMap.set(colIdx.index, {
          colSpan: span.colSpan,
          rowSpan: span.rowSpan - 1,
        });
      }
      colIdx.index += spanCols;
      span = rowSpanMap.get(colIdx.index);
    }
  };

  const firstNonEmptyRowIndex = table.rows.findIndex((r) => r.cells.length > 0);
  const lastNonEmptyRowIndex = table.rows.findLastIndex(
    (r) => r.cells.length > 0
  );

  const rowXmls: XmlRaw[] = table.rows.map(
    (row: CompiledTableRow, rowIndex) => {
      const colIdx = { index: 0 };
      const cellXmls: XmlRaw[] = [];
      const isFirstRow = rowIndex === firstNonEmptyRowIndex;
      const isLastRow = rowIndex === lastNonEmptyRowIndex;

      row.cells.forEach((cell, cellIndex) => {
        drainRowSpans(colIdx, cellXmls);
        const startCol = colIdx.index;
        const colSpan = Math.max(1, cell.colSpan ?? 1);
        const rowSpan = Math.max(1, cell.rowSpan ?? 1);

        if (rowSpan > 1) {
          rowSpanMap.set(startCol, {
            colSpan: colSpan > 1 ? colSpan : 0,
            rowSpan: rowSpan - 1,
          });
        }

        const spannedGridTwips = colWidthsTwips
          .slice(startCol, startCol + colSpan)
          .reduce((sum, w) => sum + w, 0);
        const cellWidthTwips =
          cell.widthPx !== undefined
            ? widthScale < 1 && spannedGridTwips > 0
              ? Math.min(
                  spannedGridTwips,
                  Math.max(
                    1,
                    Math.round(pixelToTwip(cell.widthPx) * widthScale)
                  )
                )
              : pixelToTwip(cell.widthPx)
            : spannedGridTwips || Math.round(scope.maximumWidth / numCols);

        const bgHex =
          parseCssColorToHex(cell.backgroundColor) ??
          (table.isCallout
            ? (parseCssColorToHex(calloutVariantStyle?.backgroundColor) ??
              parseCssColorToHex(styles?.callout?.backgroundColor))
            : cell.header && !(isFirstRow && tableHeaderStyleId)
              ? styleHeaderBgHex
              : undefined);

        const cellBorders =
          table.isCallout &&
          calloutVariantBorderHex &&
          cellIndex === 0 &&
          !cell.borders?.left
            ? {
                ...cell.borders,
                left: {
                  color: `#${calloutVariantBorderHex}`,
                  sizePt: 3,
                  style: 'single' as const,
                },
              }
            : cell.borders;

        const tcPrChildren = buildCellPrChildren({
          bgHex,
          cell,
          cellBorders,
          cellWidthTwips,
          colSpan,
          ctx,
          defaultBorderColor,
          isFirstRow,
          rowSpan,
          styleHeaderBgHex,
          tableHeaderStyleId,
        });

        const cellRunLook: DocxRunStyle | undefined = cell.isCalloutIcon
          ? {
              ...(styles?.callout?.iconFontFamily
                ? { fontFamily: styles.callout.iconFontFamily }
                : {}),
              ...(styles?.callout?.iconFontSizePt !== undefined
                ? { fontSizePt: styles.callout.iconFontSizePt }
                : {}),
            }
          : cell.header
            ? mergeRunStyles(styles?.table?.cell?.run, {
                bold: true,
                ...styles?.table?.header,
              })
            : styles?.table?.cell?.run;

        const cellScope: ScopeContext = {
          align: styles?.table?.cell?.align,
          inQuote: false,
          lineHeight: styles?.table?.cell?.lineHeight,
          maximumWidth: narrowedWidth(cellWidthTwips, 2 * cellMargin),
          relTarget: scope.relTarget,
          runLook: cellRunLook,
        };

        const attachStarts =
          isFirstRow && cellIndex === 0 && reviewStarts?.length
            ? reviewStarts
            : undefined;
        const attachEnds =
          isLastRow && cellIndex === row.cells.length - 1 && reviewEnds?.length
            ? reviewEnds
            : undefined;

        const cellBlocks =
          (attachStarts || attachEnds) && cell.children.length > 0
            ? cell.children.map((child, idx) =>
                mergeBlockReviewBookmarks(
                  child,
                  idx === 0 ? attachStarts : undefined,
                  idx === cell.children.length - 1 ? attachEnds : undefined
                )
              )
            : cell.children;

        const renderedChildren = buildBlocks(cellBlocks, cellScope);

        if (!renderedChildren.at(-1)?.xml.startsWith('<w:p')) {
          renderedChildren.push(
            el('w:p', undefined, [
              ...(cellBlocks.length === 0
                ? [
                    ...buildReviewBookmarkStarts(ctx, attachStarts),
                    ...buildReviewBookmarkEnds(ctx, attachEnds),
                  ]
                : []),
            ])
          );
        }

        cellXmls.push(
          el('w:tc', undefined, [
            el('w:tcPr', undefined, tcPrChildren),
            ...renderedChildren,
          ])
        );
        colIdx.index += colSpan;
      });

      let lastPendingCol = -1;

      for (const [col, state] of rowSpanMap) {
        if (state.rowSpan > 0 && col > lastPendingCol) lastPendingCol = col;
      }
      while (colIdx.index <= lastPendingCol) {
        const before = cellXmls.length;

        drainRowSpans(colIdx, cellXmls);
        if (cellXmls.length === before) {
          cellXmls.push(emitEmptyCell(1, false, colWidthsTwips[colIdx.index]));
          colIdx.index += 1;
        }
      }

      const trPrChildren: XmlChild[] = [
        ...buildTrPrBase(row, row.minHeightPx),
        row.rowRevision?.kind === 'ins'
          ? el('w:ins', ctx.revisionAttrs(row.rowRevision.revision))
          : null,
        row.rowRevision?.kind === 'del'
          ? el('w:del', ctx.revisionAttrs(row.rowRevision.revision))
          : null,
        row.propertyRevision
          ? el(
              'w:trPrChange',
              ctx.revisionAttrs(row.propertyRevision.revision),
              [
                el(
                  'w:trPr',
                  undefined,
                  buildTrPrBase(row, row.propertyRevision.acceptedMinHeightPx)
                ),
              ]
            )
          : null,
      ];

      return el('w:tr', undefined, [
        trPrChildren.some(Boolean)
          ? el('w:trPr', undefined, trPrChildren)
          : null,
        ...cellXmls,
      ]);
    }
  );

  return el('w:tbl', undefined, [
    el('w:tblPr', undefined, tblPrChildren),
    tblGrid,
    ...rowXmls,
  ]);
};
