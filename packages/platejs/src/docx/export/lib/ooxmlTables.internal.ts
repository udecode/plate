import { parseCssColorToHex } from '../../internal/colors';
import {
  TABLE_BORDER_SIDES,
  writeCellBorders,
} from '../../internal/tableBorders';
import { pixelToTwip, pointToTwip } from '../../internal/units';
import {
  writeCellPr,
  writeCellSpan,
  writeTableIndent,
  writeRowPr,
} from '../../internal/wordProperties';
import {
  wordVal,
  el,
  type XmlChild,
  type XmlRaw,
} from '../../internal/xmlTree';
import type {
  CompiledTable,
  CompiledBlock,
  CompiledTableRow,
} from './compileAst';
import {
  buildReviewBookmarkEnds,
  buildReviewBookmarkStarts,
  mergeBlockReviewBookmarks,
} from './ooxmlBlocks.internal';
import {
  type OoxmlBuildContext,
  type ScopeContext,
  mergeRunStyles,
} from './ooxmlContext.internal';
import {
  MIN_NARROWED_WIDTH,
  narrowedWidth,
  TABLE_CELL_MARGIN,
} from './ooxmlPageContext.internal';
import type { DocxRunStyle } from './styles';

const sumTwips = (values: readonly number[]) =>
  values.reduce((sum, w) => sum + w, 0);

const scaleColumnWidthsTwips = (
  rawTwips: readonly number[],
  maximumWidth: number
): number[] => {
  const count = rawTwips.length;

  if (count === 0) return [];
  const floor = Math.min(
    MIN_NARROWED_WIDTH,
    Math.max(1, Math.floor(maximumWidth / count))
  );
  const result = new Array<number>(count).fill(0);
  const locked = new Array<boolean>(count).fill(false);
  let remainingBudget = maximumWidth;

  while (true) {
    let unlockedRawSum = 0;

    for (let i = 0; i < count; i += 1) {
      if (!locked[i]) unlockedRawSum += rawTwips[i];
    }
    if (unlockedRawSum <= 0) break;

    let newlyLockedCount = 0;

    for (let i = 0; i < count; i += 1) {
      if (locked[i]) continue;
      if ((rawTwips[i] / unlockedRawSum) * remainingBudget <= floor) {
        result[i] = floor;
        locked[i] = true;
        newlyLockedCount += 1;
      }
    }
    if (newlyLockedCount > 0) {
      remainingBudget -= newlyLockedCount * floor;
      continue;
    }

    let allocated = 0;
    let largestUnlocked = -1;

    for (let i = 0; i < count; i += 1) {
      if (locked[i]) continue;
      const floored = Math.max(
        floor,
        Math.floor((rawTwips[i] / unlockedRawSum) * remainingBudget)
      );

      result[i] = floored;
      allocated += floored;
      if (largestUnlocked === -1 || rawTwips[i] > rawTwips[largestUnlocked]) {
        largestUnlocked = i;
      }
    }
    let excess = allocated - remainingBudget;

    if (excess > 0 && largestUnlocked >= 0) {
      result[largestUnlocked] = Math.max(
        floor,
        result[largestUnlocked] - excess
      );
      excess = sumTwips(result) - maximumWidth;
    }
    for (let i = 0; i < count && excess > 0; i += 1) {
      const delta = Math.min(Math.max(0, result[i] - floor), excess);

      result[i] -= delta;
      excess -= delta;
    }
    break;
  }

  return result;
};

const resolveTableColumnWidths = (
  table: CompiledTable,
  maximumWidth: number
): Readonly<{
  colWidthsTwips: number[];
  numCols: number;
  totalTableWidth: number;
  widthScale: number;
}> => {
  let numCols = table.columnWidthsPx?.length ?? 0;

  for (const row of table.rows) {
    let rowCols = 0;

    for (const cell of row.cells) rowCols += Math.max(1, cell.colSpan ?? 1);
    if (rowCols > numCols) numCols = rowCols;
  }
  numCols = Math.max(1, numCols);

  let colWidthsTwips: number[];
  let widthScale = 1;

  if (
    table.columnWidthsPx &&
    table.columnWidthsPx.length === numCols &&
    table.columnWidthsPx.every((w) => Number.isFinite(w) && w > 0)
  ) {
    const rawTwips = table.columnWidthsPx.map(pixelToTwip);
    const totalRaw = sumTwips(rawTwips);

    if (totalRaw > maximumWidth || table.isCallout) {
      colWidthsTwips = scaleColumnWidthsTwips(rawTwips, maximumWidth);
      widthScale = totalRaw > 0 ? sumTwips(colWidthsTwips) / totalRaw : 1;
    } else {
      colWidthsTwips = rawTwips;
    }
  } else {
    const equal = Math.max(1, Math.floor(maximumWidth / numCols));

    colWidthsTwips = Array.from({ length: numCols }, () => equal);
  }

  return {
    colWidthsTwips,
    numCols,
    totalTableWidth: sumTwips(colWidthsTwips),
    widthScale,
  };
};

const buildTablePropertiesAndGrid = (
  ctx: OoxmlBuildContext,
  table: CompiledTable,
  scope: ScopeContext,
  layout: Readonly<{
    borderless: boolean;
    cellMargin: number;
    colWidthsTwips: readonly number[];
    defaultBorderColor: string;
    numCols: number;
    tableHeaderStyleId: string | undefined;
    totalTableWidth: number;
    widthScale: number;
  }>
): Readonly<{ tblGrid: XmlRaw; tblPrChildren: XmlChild[] }> => {
  const {
    borderless,
    cellMargin,
    colWidthsTwips,
    defaultBorderColor,
    numCols,
    tableHeaderStyleId,
    totalTableWidth,
    widthScale,
  } = layout;

  const borderAttrs = borderless
    ? { 'w:color': 'auto', 'w:space': '0', 'w:sz': '0', 'w:val': 'none' }
    : {
        'w:color': defaultBorderColor,
        'w:space': '0',
        'w:sz': '2',
        'w:val': 'single',
      };

  const buildTblPrBase = (
    tblWidth: number,
    marginLeftPx: number | undefined
  ): XmlChild[] => [
    tableHeaderStyleId ? wordVal('tblStyle', tableHeaderStyleId) : null,
    el('w:tblW', { 'w:w': tblWidth, 'w:type': 'dxa' }),
    wordVal('jc', 'center'),
    el('w:tblCellSpacing', { 'w:type': 'dxa', 'w:w': '0' }),
    ...writeTableIndent(marginLeftPx),
    el(
      'w:tblBorders',
      undefined,
      TABLE_BORDER_SIDES.map((side) => el(`w:${side}`, borderAttrs))
    ),
    el('w:tblCellMar', undefined, [
      el('w:top', { 'w:type': 'dxa', 'w:w': Math.round(cellMargin / 2) }),
      el('w:left', { 'w:type': 'dxa', 'w:w': cellMargin }),
      el('w:bottom', { 'w:type': 'dxa', 'w:w': Math.round(cellMargin / 2) }),
      el('w:right', { 'w:type': 'dxa', 'w:w': cellMargin }),
    ]),
    tableHeaderStyleId
      ? el('w:tblLook', {
          'w:firstColumn': '0',
          'w:firstRow': '1',
          'w:lastColumn': '0',
          'w:lastRow': '0',
          'w:noHBand': '1',
          'w:noVBand': '1',
        })
      : null,
  ];

  const firstRowCells = table.rows[0]?.cells ?? [];
  const firstColumnRevision = firstRowCells.find(
    (cell) => cell.cellRevision !== undefined
  )?.cellRevision?.revision;

  let tblPrChangeEl: XmlChild = null;

  if (table.propertyRevision) {
    let prevTotalWidth = totalTableWidth;

    if (table.propertyRevision.acceptedWidthsPx?.length) {
      const rawPrevTwips =
        table.propertyRevision.acceptedWidthsPx.map(pixelToTwip);
      const rawPrevTotal = sumTwips(rawPrevTwips);
      const scaledPrevTwips =
        rawPrevTotal > scope.maximumWidth || table.isCallout
          ? scaleColumnWidthsTwips(rawPrevTwips, scope.maximumWidth)
          : rawPrevTwips;

      prevTotalWidth = sumTwips(scaledPrevTwips);
    } else if (table.gridRevision && !firstColumnRevision) {
      prevTotalWidth =
        Math.max(1, Math.floor(scope.maximumWidth / numCols)) * numCols;
    }
    tblPrChangeEl = el(
      'w:tblPrChange',
      ctx.revisionAttrs(table.propertyRevision.revision),
      [
        el(
          'w:tblPr',
          undefined,
          buildTblPrBase(
            prevTotalWidth,
            table.propertyRevision.acceptedMarginLeftPx
          )
        ),
      ]
    );
  }

  const gridChangeRevision =
    table.gridRevision?.revision ?? firstColumnRevision;
  let tblGridChangeEl: XmlChild = null;

  if (gridChangeRevision) {
    const equalColWidth = Math.max(1, Math.floor(scope.maximumWidth / numCols));
    const acceptedColWidthsTwips = table.gridRevision?.acceptedWidthsPx?.length
      ? table.gridRevision.acceptedWidthsPx.map((w) =>
          Math.max(1, Math.round(pixelToTwip(w) * widthScale))
        )
      : firstColumnRevision
        ? colWidthsTwips.filter(
            (_w, idx) => firstRowCells[idx]?.cellRevision?.kind !== 'ins'
          )
        : Array.from({ length: numCols }, () => equalColWidth);

    if (acceptedColWidthsTwips.length > 0) {
      // ECMA-376 CT_TblGridChange extends CT_Markup (only w:id, no w:author/w:date).
      tblGridChangeEl = el(
        'w:tblGridChange',
        { 'w:id': gridChangeRevision.id + ctx.revisionIdOffset },
        [
          el(
            'w:tblGrid',
            undefined,
            acceptedColWidthsTwips.map((w) => el('w:gridCol', { 'w:w': w }))
          ),
        ]
      );
    }
  }

  return {
    tblGrid: el('w:tblGrid', undefined, [
      ...colWidthsTwips.map((w) => el('w:gridCol', { 'w:w': w })),
      tblGridChangeEl,
    ]),
    tblPrChildren: [
      ...buildTblPrBase(totalTableWidth, table.marginLeftPx),
      tblPrChangeEl,
    ],
  };
};

type CompiledTableCell = CompiledTable['rows'][number]['cells'][number];

const buildCellPrChildren = ({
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
}: Readonly<{
  bgHex: string | undefined;
  cell: CompiledTableCell;
  cellBorders: CompiledTableCell['borders'];
  cellWidthTwips: number;
  colSpan: number;
  ctx: OoxmlBuildContext;
  defaultBorderColor: string;
  isFirstRow: boolean;
  rowSpan: number;
  styleHeaderBgHex: string | undefined;
  tableHeaderStyleId: string | undefined;
}>): XmlChild[] => {
  const tcWNode =
    cell.widthPct !== undefined &&
    Number.isFinite(cell.widthPct) &&
    cell.widthPct > 0
      ? el('w:tcW', { 'w:w': Math.round(cell.widthPct * 50), 'w:type': 'pct' })
      : el('w:tcW', { 'w:w': cellWidthTwips, 'w:type': 'dxa' });

  const buildTcPrBase = (
    borders: CompiledTableCell['borders'],
    fillHex: string | undefined,
    vAlign: CompiledTableCell['verticalAlign']
  ): XmlChild[] => [
    tcWNode,
    ...writeCellSpan(colSpan, rowSpan > 1 ? 'restart' : undefined),
    writeCellBorders(borders, defaultBorderColor),
    ...writeCellPr(fillHex, vAlign),
  ];

  let tcPrChangeEl: XmlChild = null;

  if (cell.propertyRevision) {
    const prevBgHex =
      parseCssColorToHex(cell.propertyRevision.acceptedBackgroundColor) ??
      (cell.header && !(isFirstRow && tableHeaderStyleId)
        ? styleHeaderBgHex
        : undefined);

    tcPrChangeEl = el(
      'w:tcPrChange',
      ctx.revisionAttrs(cell.propertyRevision.revision),
      [
        el(
          'w:tcPr',
          undefined,
          buildTcPrBase(
            cell.propertyRevision.acceptedBorders,
            prevBgHex,
            cell.propertyRevision.acceptedVerticalAlign
          )
        ),
      ]
    );
  }

  return [
    ...buildTcPrBase(cellBorders, bgHex, cell.verticalAlign),
    cell.cellRevision?.kind === 'ins'
      ? el('w:cellIns', ctx.revisionAttrs(cell.cellRevision.revision))
      : null,
    cell.cellRevision?.kind === 'del'
      ? el('w:cellDel', ctx.revisionAttrs(cell.cellRevision.revision))
      : null,
    tcPrChangeEl,
  ];
};

type TableRowSpanState = { colSpan: number; rowSpan: number };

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
        ...writeCellSpan(colSpan, vMergeContinue ? 'continue' : undefined),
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
        ...writeRowPr(row, row.minHeightPx),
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
                  writeRowPr(row, row.propertyRevision.acceptedMinHeightPx)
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
