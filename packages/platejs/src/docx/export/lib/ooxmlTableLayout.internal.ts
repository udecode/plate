import { parseCssColorToHex } from '../../internal/colors';
import type { DocxBorder } from '../../internal/docxMappingTypes.internal';
import { pixelToTwip, pointToEighthPt } from '../../internal/units';
import { el, type XmlChild, type XmlRaw } from '../../internal/xmlWriter';
import type { CompiledTable } from './compileAst';
import type { OoxmlBuildContext, ScopeContext } from './ooxmlContext.internal';
import { MIN_NARROWED_WIDTH } from './ooxmlPageContext.internal';

const TABLE_BORDER_SIDES = [
  'top',
  'left',
  'bottom',
  'right',
  'insideH',
  'insideV',
] as const;

const CELL_BORDER_SIDES = ['top', 'left', 'bottom', 'right'] as const;

const sumTwips = (values: readonly number[]) =>
  values.reduce((sum, w) => sum + w, 0);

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

  return el(`w:${side}`, {
    'w:color': parseCssColorToHex(border.color) ?? fallbackColor,
    'w:space': '0',
    'w:sz': size,
    'w:val': border.style ?? 'single',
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

export const resolveTableColumnWidths = (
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

export const buildTablePropertiesAndGrid = (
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
    tableHeaderStyleId
      ? el('w:tblStyle', { 'w:val': tableHeaderStyleId })
      : null,
    el('w:tblW', { 'w:w': tblWidth, 'w:type': 'dxa' }),
    el('w:jc', { 'w:val': 'center' }),
    el('w:tblCellSpacing', { 'w:type': 'dxa', 'w:w': '0' }),
    marginLeftPx !== undefined && marginLeftPx > 0
      ? el('w:tblInd', { 'w:w': pixelToTwip(marginLeftPx), 'w:type': 'dxa' })
      : null,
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

export const buildCellPrChildren = ({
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
  ): XmlChild[] => {
    const edges = borders
      ? CELL_BORDER_SIDES.map((side) =>
          buildBorderEdgeXml(side, borders[side], defaultBorderColor, 6)
        ).filter((edge): edge is XmlRaw => edge !== null)
      : [];

    return [
      tcWNode,
      colSpan > 1 ? el('w:gridSpan', { 'w:val': colSpan }) : null,
      rowSpan > 1 ? el('w:vMerge', { 'w:val': 'restart' }) : null,
      edges.length > 0 ? el('w:tcBorders', undefined, edges) : null,
      fillHex ? el('w:shd', { 'w:fill': fillHex, 'w:val': 'clear' }) : null,
      vAlign ? el('w:vAlign', { 'w:val': vAlign }) : null,
    ];
  };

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
