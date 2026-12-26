import { parseCssColorToHex } from '../../internal/colors';
import type { DocxBorder } from '../../internal/docxMappingTypes.internal';
import { el, type XmlChild, type XmlRaw } from '../../internal/xmlWriter';
import type {
  CompiledBlock,
  CompiledTable,
  CompiledTableRow,
} from './compileAst';
import {
  mergeRunStyles,
  type OoxmlBuildContext,
  type ScopeContext,
} from './ooxmlContext.internal';
import {
  MIN_NARROWED_WIDTH,
  narrowedWidth,
  pixelToTwip,
  pointToEighthPt,
  TABLE_CELL_MARGIN,
} from './ooxmlStaticParts';
import type { DocxRunStyle } from './styles';
import { pointToTwip } from './wordStyles';

type TableRowSpanState = {
  colSpan: number;
  rowSpan: number;
};

const buildBorderEdgeXml = (
  side: string,
  border: DocxBorder | undefined,
  fallbackColor: string,
  fallbackSizeEighths: number
): XmlRaw | null => {
  if (!border) return null;
  if (border.style === 'none' || border.sizePt === 0) {
    return el(`w:${side}`, { 'w:val': 'nil' });
  }
  const size =
    border.sizePt !== undefined
      ? Math.max(2, pointToEighthPt(border.sizePt))
      : fallbackSizeEighths;

  if (size <= 0) return el(`w:${side}`, { 'w:val': 'nil' });
  const color = parseCssColorToHex(border.color) ?? fallbackColor;
  const style = border.style ?? 'single';

  return el(`w:${side}`, {
    'w:color': color,
    'w:space': '0',
    'w:sz': size,
    'w:val': style,
  });
};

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

    const passBudget = remainingBudget;
    let newlyLockedCount = 0;

    for (let i = 0; i < count; i += 1) {
      if (locked[i]) continue;
      const share = (rawTwips[i] / unlockedRawSum) * passBudget;

      if (share <= floor) {
        result[i] = floor;
        locked[i] = true;
        newlyLockedCount += 1;
      }
    }

    if (newlyLockedCount > 0) {
      remainingBudget -= newlyLockedCount * floor;
      continue;
    }

    {
      let allocated = 0;
      let largestUnlocked = -1;

      for (let i = 0; i < count; i += 1) {
        if (locked[i]) continue;
        const exact = (rawTwips[i] / unlockedRawSum) * remainingBudget;
        const floored = Math.max(floor, Math.floor(exact));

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
        excess = result.reduce((sum, w) => sum + w, 0) - maximumWidth;
      }
      if (excess > 0) {
        for (let i = 0; i < count && excess > 0; i += 1) {
          const reducible = Math.max(0, result[i] - floor);
          const delta = Math.min(reducible, excess);

          result[i] -= delta;
          excess -= delta;
        }
      }
      break;
    }
  }

  return result;
};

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

  // Determine column count and grid widths
  let numCols = table.columnWidthsPx?.length ?? 0;

  for (const row of table.rows) {
    let rowCols = 0;

    for (const cell of row.cells) {
      rowCols += Math.max(1, cell.colSpan ?? 1);
    }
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
    const totalRaw = rawTwips.reduce((sum, w) => sum + w, 0);

    if (totalRaw > scope.maximumWidth || table.isCallout) {
      colWidthsTwips = scaleColumnWidthsTwips(rawTwips, scope.maximumWidth);
      widthScale =
        totalRaw > 0
          ? colWidthsTwips.reduce((sum, w) => sum + w, 0) / totalRaw
          : 1;
    } else {
      colWidthsTwips = rawTwips;
    }
  } else {
    const equal = Math.max(1, Math.floor(scope.maximumWidth / numCols));

    colWidthsTwips = Array.from({ length: numCols }, () => equal);
  }

  const totalTableWidth = colWidthsTwips.reduce((sum, w) => sum + w, 0);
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
  const buildTblPrBase = (
    tblWidth: number,
    marginLeftPx: number | undefined
  ): XmlChild[] => [
    tableHeaderStyleId
      ? el('w:tblStyle', { 'w:val': tableHeaderStyleId })
      : null,
    el('w:tblW', { 'w:w': tblWidth, 'w:type': 'dxa' }),
    el('w:jc', { 'w:val': 'center' }),
    el('w:tblCellSpacing', { 'w:type': 'dxa', 'w:w': '0' }),
    marginLeftPx !== undefined && marginLeftPx > 0
      ? el('w:tblInd', {
          'w:w': pixelToTwip(marginLeftPx),
          'w:type': 'dxa',
        })
      : null,
    borderless
      ? el('w:tblBorders', undefined, [
          el('w:top', {
            'w:color': 'auto',
            'w:space': '0',
            'w:sz': '0',
            'w:val': 'none',
          }),
          el('w:left', {
            'w:color': 'auto',
            'w:space': '0',
            'w:sz': '0',
            'w:val': 'none',
          }),
          el('w:bottom', {
            'w:color': 'auto',
            'w:space': '0',
            'w:sz': '0',
            'w:val': 'none',
          }),
          el('w:right', {
            'w:color': 'auto',
            'w:space': '0',
            'w:sz': '0',
            'w:val': 'none',
          }),
          el('w:insideH', {
            'w:color': 'auto',
            'w:space': '0',
            'w:sz': '0',
            'w:val': 'none',
          }),
          el('w:insideV', {
            'w:color': 'auto',
            'w:space': '0',
            'w:sz': '0',
            'w:val': 'none',
          }),
        ])
      : el('w:tblBorders', undefined, [
          el('w:top', {
            'w:color': defaultBorderColor,
            'w:space': '0',
            'w:sz': '2',
            'w:val': 'single',
          }),
          el('w:left', {
            'w:color': defaultBorderColor,
            'w:space': '0',
            'w:sz': '2',
            'w:val': 'single',
          }),
          el('w:bottom', {
            'w:color': defaultBorderColor,
            'w:space': '0',
            'w:sz': '2',
            'w:val': 'single',
          }),
          el('w:right', {
            'w:color': defaultBorderColor,
            'w:space': '0',
            'w:sz': '2',
            'w:val': 'single',
          }),
          el('w:insideH', {
            'w:color': defaultBorderColor,
            'w:space': '0',
            'w:sz': '2',
            'w:val': 'single',
          }),
          el('w:insideV', {
            'w:color': defaultBorderColor,
            'w:space': '0',
            'w:sz': '2',
            'w:val': 'single',
          }),
        ]),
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

  const firstRowCellRevisions = table.rows[0]?.cells ?? [];
  const firstColumnRevision = firstRowCellRevisions.find(
    (cell) => cell.cellRevision !== undefined
  )?.cellRevision?.revision;

  let tblPrChangeEl: XmlChild = null;

  if (table.propertyRevision) {
    let prevTotalWidth = totalTableWidth;

    if (
      table.propertyRevision.acceptedWidthsPx &&
      table.propertyRevision.acceptedWidthsPx.length > 0
    ) {
      const rawPrevTwips =
        table.propertyRevision.acceptedWidthsPx.map(pixelToTwip);
      const rawPrevTotal = rawPrevTwips.reduce((sum, w) => sum + w, 0);
      const scaledPrevTwips =
        rawPrevTotal > scope.maximumWidth || table.isCallout
          ? scaleColumnWidthsTwips(rawPrevTwips, scope.maximumWidth)
          : rawPrevTwips;

      prevTotalWidth = scaledPrevTwips.reduce((sum, w) => sum + w, 0);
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

  const tblPrChildren: XmlChild[] = [
    ...buildTblPrBase(totalTableWidth, table.marginLeftPx),
    tblPrChangeEl,
  ];

  const gridChangeRevision =
    table.gridRevision?.revision ?? firstColumnRevision;
  let tblGridChangeEl: XmlChild = null;

  if (gridChangeRevision) {
    const equalColWidth = Math.max(1, Math.floor(scope.maximumWidth / numCols));
    const acceptedColWidthsTwips =
      table.gridRevision?.acceptedWidthsPx &&
      table.gridRevision.acceptedWidthsPx.length > 0
        ? table.gridRevision.acceptedWidthsPx.map((w) =>
            Math.max(1, Math.round(pixelToTwip(w) * widthScale))
          )
        : firstColumnRevision
          ? colWidthsTwips.filter(
              (_w, idx) =>
                firstRowCellRevisions[idx]?.cellRevision?.kind !== 'ins'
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

  const tblGrid = el('w:tblGrid', undefined, [
    ...colWidthsTwips.map((w) => el('w:gridCol', { 'w:w': w })),
    tblGridChangeEl,
  ]);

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
  let lastNonEmptyRowIndex = -1;

  for (let i = table.rows.length - 1; i >= 0; i -= 1) {
    if (table.rows[i].cells.length > 0) {
      lastNonEmptyRowIndex = i;
      break;
    }
  }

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

        const borderEdges: XmlChild[] = [];

        if (cellBorders) {
          for (const side of ['top', 'left', 'bottom', 'right'] as const) {
            const edge = buildBorderEdgeXml(
              side,
              cellBorders[side],
              defaultBorderColor,
              6
            );

            if (edge) borderEdges.push(edge);
          }
        }

        const tcWNode =
          cell.widthPct !== undefined &&
          Number.isFinite(cell.widthPct) &&
          cell.widthPct > 0
            ? el('w:tcW', {
                'w:w': Math.round(cell.widthPct * 50),
                'w:type': 'pct',
              })
            : el('w:tcW', { 'w:w': cellWidthTwips, 'w:type': 'dxa' });

        let tcPrChangeEl: XmlChild = null;

        if (cell.propertyRevision) {
          const prevBorderEdges: XmlChild[] = [];

          if (cell.propertyRevision.acceptedBorders) {
            for (const side of ['top', 'left', 'bottom', 'right'] as const) {
              const edge = buildBorderEdgeXml(
                side,
                cell.propertyRevision.acceptedBorders[side],
                defaultBorderColor,
                6
              );

              if (edge) prevBorderEdges.push(edge);
            }
          }
          const prevBgHex =
            parseCssColorToHex(cell.propertyRevision.acceptedBackgroundColor) ??
            (cell.header && !(isFirstRow && tableHeaderStyleId)
              ? styleHeaderBgHex
              : undefined);

          tcPrChangeEl = el(
            'w:tcPrChange',
            ctx.revisionAttrs(cell.propertyRevision.revision),
            [
              el('w:tcPr', undefined, [
                tcWNode,
                colSpan > 1 ? el('w:gridSpan', { 'w:val': colSpan }) : null,
                rowSpan > 1 ? el('w:vMerge', { 'w:val': 'restart' }) : null,
                prevBorderEdges.length > 0
                  ? el('w:tcBorders', undefined, prevBorderEdges)
                  : null,
                prevBgHex
                  ? el('w:shd', { 'w:fill': prevBgHex, 'w:val': 'clear' })
                  : null,
                cell.propertyRevision.acceptedVerticalAlign
                  ? el('w:vAlign', {
                      'w:val': cell.propertyRevision.acceptedVerticalAlign,
                    })
                  : null,
              ]),
            ]
          );
        }

        const tcPrChildren: XmlChild[] = [
          tcWNode,
          colSpan > 1 ? el('w:gridSpan', { 'w:val': colSpan }) : null,
          rowSpan > 1 ? el('w:vMerge', { 'w:val': 'restart' }) : null,
          borderEdges.length > 0
            ? el('w:tcBorders', undefined, borderEdges)
            : null,
          bgHex ? el('w:shd', { 'w:fill': bgHex, 'w:val': 'clear' }) : null,
          cell.verticalAlign
            ? el('w:vAlign', { 'w:val': cell.verticalAlign })
            : null,
          cell.cellRevision?.kind === 'ins'
            ? el('w:cellIns', ctx.revisionAttrs(cell.cellRevision.revision))
            : null,
          cell.cellRevision?.kind === 'del'
            ? el('w:cellDel', ctx.revisionAttrs(cell.cellRevision.revision))
            : null,
          tcPrChangeEl,
        ];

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

        let cellBlocks = cell.children;

        if ((attachStarts || attachEnds) && cellBlocks.length > 0) {
          cellBlocks = cellBlocks.map((child, idx) => {
            const addStart = idx === 0 ? attachStarts : undefined;
            const addEnd =
              idx === cellBlocks.length - 1 ? attachEnds : undefined;

            if (!addStart && !addEnd) return child;

            return {
              ...child,
              ...(addStart
                ? {
                    reviewBlockStart: [
                      ...addStart,
                      ...(child.reviewBlockStart ?? []),
                    ],
                  }
                : {}),
              ...(addEnd
                ? {
                    reviewBlockEnd: [
                      ...(child.reviewBlockEnd ?? []),
                      ...addEnd,
                    ],
                  }
                : {}),
            };
          });
        }

        const renderedChildren = buildBlocks(cellBlocks, cellScope);
        const lastRenderedChild = renderedChildren.at(-1);
        const endsWithParagraph =
          lastRenderedChild !== undefined &&
          lastRenderedChild.xml.startsWith('<w:p');

        if (!endsWithParagraph) {
          renderedChildren.push(
            el('w:p', undefined, [
              ...(cellBlocks.length === 0 && attachStarts
                ? attachStarts.map((name) =>
                    el('w:bookmarkStart', {
                      'w:id': ctx.getReviewBookmarkId(name),
                      'w:name': name,
                    })
                  )
                : []),
              ...(cellBlocks.length === 0 && attachEnds
                ? attachEnds.map((name) =>
                    el('w:bookmarkEnd', {
                      'w:id': ctx.getReviewBookmarkId(name),
                    })
                  )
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

      // Emit trailing continuation cells for pending rowSpans past this row's cells.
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
        row.minHeightPx !== undefined
          ? el('w:trHeight', {
              'w:hRule': 'atLeast',
              'w:val': pixelToTwip(row.minHeightPx),
            })
          : null,
        row.cantSplit ? el('w:cantSplit') : null,
        row.header ? el('w:tblHeader') : null,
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
                el('w:trPr', undefined, [
                  row.propertyRevision.acceptedMinHeightPx !== undefined
                    ? el('w:trHeight', {
                        'w:hRule': 'atLeast',
                        'w:val': pixelToTwip(
                          row.propertyRevision.acceptedMinHeightPx
                        ),
                      })
                    : null,
                  row.cantSplit ? el('w:cantSplit') : null,
                  row.header ? el('w:tblHeader') : null,
                ]),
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
