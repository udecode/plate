import { parseCssColorToHex } from '../../internal/colors';
import { MIN_NARROWED_WIDTH } from '../../internal/pageLayout';
import {
  TABLE_BORDER_SIDES,
  writeCellBorders,
} from '../../internal/tableBorders';
import { pixelToTwip, pointToTwip } from '../../internal/units';
import {
  writeCellPr,
  writeCellSpan,
  writeRowPr,
  writeTableIndent,
} from '../../internal/wordProperties';
import { el, raw, type XmlRaw } from '../../internal/xmlTree';
import type {
  CompiledBlock,
  CompiledTable,
  CompiledTableRow,
} from './compileAst';
import {
  mergeRunStyles,
  narrowedWidth,
  type OoxmlBuildContext,
  type ScopeContext,
  TABLE_CELL_MARGIN,
} from './ooxmlBuilder';
import {
  buildReviewBookmarkEnds,
  buildReviewBookmarkStarts,
  mergeBlockReviewBookmarks,
} from './ooxmlStory.internal';
import type { DocxRunStyle } from './wordStyles';

const sumTwips = (values: readonly number[]) =>
  values.reduce((s, w) => s + w, 0);
const joinXml = (items: ReadonlyArray<XmlRaw | null | undefined>) =>
  items.map((x) => x?.xml ?? '').join('');

const scaleColumnWidthsTwips = (
  rawTwips: readonly number[],
  maxWidth: number
): number[] => {
  const count = rawTwips.length;
  if (count === 0) return [];
  const floor = Math.min(
    MIN_NARROWED_WIDTH,
    Math.max(1, Math.floor(maxWidth / count))
  );
  const result = new Array<number>(count).fill(0);
  const locked = new Array<boolean>(count).fill(false);
  let remaining = maxWidth;

  while (true) {
    let unlockedSum = 0;
    for (let i = 0; i < count; i += 1) {
      if (!locked[i]) unlockedSum += rawTwips[i];
    }
    if (unlockedSum <= 0) break;
    let newlyLocked = 0;
    for (let i = 0; i < count; i += 1) {
      if (!locked[i] && (rawTwips[i] / unlockedSum) * remaining <= floor) {
        result[i] = floor;
        locked[i] = true;
        newlyLocked += 1;
      }
    }
    if (newlyLocked > 0) {
      remaining -= newlyLocked * floor;
      continue;
    }
    let allocated = 0;
    let largest = -1;
    for (let i = 0; i < count; i += 1) {
      if (locked[i]) continue;
      result[i] = Math.max(
        floor,
        Math.floor((rawTwips[i] / unlockedSum) * remaining)
      );
      allocated += result[i];
      if (largest === -1 || rawTwips[i] > rawTwips[largest]) largest = i;
    }
    let excess = allocated - remaining;
    if (excess > 0 && largest >= 0) {
      result[largest] = Math.max(floor, result[largest] - excess);
      excess = sumTwips(result) - maxWidth;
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

const resolveTableColumnWidths = (table: CompiledTable, maxWidth: number) => {
  let numCols = table.columnWidthsPx?.length ?? 0;
  for (const row of table.rows) {
    let cols = 0;
    for (const c of row.cells) cols += Math.max(1, c.colSpan ?? 1);
    if (cols > numCols) numCols = cols;
  }
  numCols = Math.max(1, numCols);
  let colWidthsTwips: number[];
  let widthScale = 1;
  if (
    table.columnWidthsPx?.length === numCols &&
    table.columnWidthsPx.every((w) => Number.isFinite(w) && w > 0)
  ) {
    const rawW = table.columnWidthsPx.map(pixelToTwip);
    const totalRaw = sumTwips(rawW);
    if (totalRaw > maxWidth || table.isCallout) {
      colWidthsTwips = scaleColumnWidthsTwips(rawW, maxWidth);
      widthScale = totalRaw > 0 ? sumTwips(colWidthsTwips) / totalRaw : 1;
    } else colWidthsTwips = rawW;
  } else {
    const equal = Math.max(1, Math.floor(maxWidth / numCols));
    colWidthsTwips = Array.from({ length: numCols }, () => equal);
  }
  return {
    colWidthsTwips,
    numCols,
    totalTableWidth: sumTwips(colWidthsTwips),
    widthScale,
  };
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
  const calloutVariant =
    table.isCallout &&
    table.calloutVariant &&
    styles?.callout?.variants &&
    Object.hasOwn(styles.callout.variants, table.calloutVariant)
      ? styles.callout.variants[table.calloutVariant]
      : undefined;
  const calloutBorderHex = parseCssColorToHex(calloutVariant?.borderColor);
  const defaultBorder =
    parseCssColorToHex(styles?.table?.borderColor) ?? '000000';
  const cellMargin =
    typeof styles?.table?.cellPaddingPt === 'number' &&
    Number.isFinite(styles.table.cellPaddingPt) &&
    styles.table.cellPaddingPt >= 0
      ? pointToTwip(styles.table.cellPaddingPt)
      : TABLE_CELL_MARGIN;

  const { colWidthsTwips, numCols, totalTableWidth, widthScale } =
    resolveTableColumnWidths(table, scope.maximumWidth);
  const styleHeaderBg = table.isCallout
    ? undefined
    : parseCssColorToHex(styles?.table?.header?.backgroundColor);
  const firstRow = table.rows[0];
  const firstRowIsHeader = Boolean(
    firstRow?.cells.length &&
    (firstRow.header === true || firstRow.cells.every((c) => c.header === true))
  );
  const headerStyleId =
    styleHeaderBg !== undefined &&
    firstRowIsHeader &&
    firstRow.cells.some((c) => !parseCssColorToHex(c.backgroundColor))
      ? ctx.wordStyles.tableHeaderStyle(styleHeaderBg)
      : undefined;

  const bAttr =
    table.borders === 'none'
      ? 'w:color="auto" w:space="0" w:sz="0" w:val="none"'
      : `w:color="${defaultBorder}" w:space="0" w:sz="2" w:val="single"`;
  const bordersXml = `<w:tblBorders>${TABLE_BORDER_SIDES.map((s) => `<w:${s} ${bAttr}/>`).join('')}</w:tblBorders>`;
  const halfMargin = Math.round(cellMargin / 2);
  const cellMarXml =
    `<w:tblCellMar><w:top w:type="dxa" w:w="${halfMargin}"/><w:left w:type="dxa" w:w="${cellMargin}"/>` +
    `<w:bottom w:type="dxa" w:w="${halfMargin}"/><w:right w:type="dxa" w:w="${cellMargin}"/></w:tblCellMar>`;
  const tblLookXml = headerStyleId
    ? '<w:tblLook w:firstColumn="0" w:firstRow="1" w:lastColumn="0" w:lastRow="0" w:noHBand="1" w:noVBand="1"/>'
    : '';

  const tblPrBase = (w: number, marginLeftPx: number | undefined) =>
    `${headerStyleId ? `<w:tblStyle w:val="${headerStyleId}"/>` : ''}<w:tblW w:w="${w}" w:type="dxa"/><w:jc w:val="center"/>` +
    `<w:tblCellSpacing w:type="dxa" w:w="0"/>${joinXml(writeTableIndent(marginLeftPx))}${bordersXml}${cellMarXml}${tblLookXml}`;

  const firstRowCells = table.rows[0]?.cells ?? [];
  const firstColRev = firstRowCells.find((c) => c.cellRevision !== undefined)
    ?.cellRevision?.revision;

  let tblPrChange = '';
  if (table.propertyRevision) {
    let prevTotal = totalTableWidth;
    if (table.propertyRevision.acceptedWidthsPx?.length) {
      const rp = table.propertyRevision.acceptedWidthsPx.map(pixelToTwip);
      prevTotal = sumTwips(
        sumTwips(rp) > scope.maximumWidth || table.isCallout
          ? scaleColumnWidthsTwips(rp, scope.maximumWidth)
          : rp
      );
    } else if (table.gridRevision && !firstColRev) {
      prevTotal =
        Math.max(1, Math.floor(scope.maximumWidth / numCols)) * numCols;
    }
    tblPrChange = el(
      'w:tblPrChange',
      ctx.revisionAttrs(table.propertyRevision.revision),
      [
        raw(
          `<w:tblPr>${tblPrBase(prevTotal, table.propertyRevision.acceptedMarginLeftPx)}</w:tblPr>`
        ),
      ]
    ).xml;
  }

  const gridRev = table.gridRevision?.revision ?? firstColRev;
  let tblGridChange = '';
  if (gridRev) {
    const eq = Math.max(1, Math.floor(scope.maximumWidth / numCols));
    const acc = table.gridRevision?.acceptedWidthsPx?.length
      ? table.gridRevision.acceptedWidthsPx.map((w) =>
          Math.max(1, Math.round(pixelToTwip(w) * widthScale))
        )
      : firstColRev
        ? colWidthsTwips.filter(
            (_w, i) => firstRowCells[i]?.cellRevision?.kind !== 'ins'
          )
        : Array.from({ length: numCols }, () => eq);
    if (acc.length > 0) {
      tblGridChange = `<w:tblGridChange w:id="${gridRev.id + ctx.revisionIdOffset}"><w:tblGrid>${acc.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid></w:tblGridChange>`;
    }
  }

  const rowSpanMap = new Map<number, { colSpan: number; rowSpan: number }>();
  const emptyCell = (colSpan: number, vCont: boolean, w: number | undefined) =>
    `<w:tc><w:tcPr>${w !== undefined ? `<w:tcW w:w="${w}" w:type="dxa"/>` : ''}${joinXml(writeCellSpan(colSpan, vCont ? 'continue' : undefined))}</w:tcPr><w:p/></w:tc>`;

  const drainSpans = (colIdx: { index: number }, cells: string[]) => {
    let span = rowSpanMap.get(colIdx.index);
    while (span && span.rowSpan > 0) {
      const sc = span.colSpan > 1 ? span.colSpan : 1;
      const w = sumTwips(colWidthsTwips.slice(colIdx.index, colIdx.index + sc));
      cells.push(emptyCell(span.colSpan, true, w || undefined));
      if (span.rowSpan - 1 === 0) rowSpanMap.delete(colIdx.index);
      else {
        rowSpanMap.set(colIdx.index, {
          colSpan: span.colSpan,
          rowSpan: span.rowSpan - 1,
        });
      }
      colIdx.index += sc;
      span = rowSpanMap.get(colIdx.index);
    }
  };

  const firstNonEmpty = table.rows.findIndex((r) => r.cells.length > 0);
  const lastNonEmpty = table.rows.findLastIndex((r) => r.cells.length > 0);

  const rowsXml = table.rows
    .map((row: CompiledTableRow, rowIndex) => {
      const colIdx = { index: 0 };
      const cellsXml: string[] = [];
      const isF = rowIndex === firstNonEmpty;
      const isL = rowIndex === lastNonEmpty;

      row.cells.forEach((cell, cellIndex) => {
        drainSpans(colIdx, cellsXml);
        const startCol = colIdx.index;
        const colSpan = Math.max(1, cell.colSpan ?? 1);
        const rowSpan = Math.max(1, cell.rowSpan ?? 1);
        if (rowSpan > 1) {
          rowSpanMap.set(startCol, {
            colSpan: colSpan > 1 ? colSpan : 0,
            rowSpan: rowSpan - 1,
          });
        }

        const spanned = sumTwips(
          colWidthsTwips.slice(startCol, startCol + colSpan)
        );
        const cellW =
          cell.widthPx !== undefined
            ? widthScale < 1 && spanned > 0
              ? Math.min(
                  spanned,
                  Math.max(
                    1,
                    Math.round(pixelToTwip(cell.widthPx) * widthScale)
                  )
                )
              : pixelToTwip(cell.widthPx)
            : spanned || Math.round(scope.maximumWidth / numCols);

        const bgHex =
          parseCssColorToHex(cell.backgroundColor) ??
          (table.isCallout
            ? (parseCssColorToHex(calloutVariant?.backgroundColor) ??
              parseCssColorToHex(styles?.callout?.backgroundColor))
            : cell.header && !(isF && headerStyleId)
              ? styleHeaderBg
              : undefined);

        const cellBorders =
          table.isCallout &&
          calloutBorderHex &&
          cellIndex === 0 &&
          !cell.borders?.left
            ? {
                ...cell.borders,
                left: {
                  color: `#${calloutBorderHex}`,
                  sizePt: 3,
                  style: 'single' as const,
                },
              }
            : cell.borders;

        const tcW =
          cell.widthPct !== undefined &&
          Number.isFinite(cell.widthPct) &&
          cell.widthPct > 0
            ? `<w:tcW w:w="${Math.round(cell.widthPct * 50)}" w:type="pct"/>`
            : `<w:tcW w:w="${cellW}" w:type="dxa"/>`;

        const tcPr = (
          borders: typeof cellBorders,
          fill: string | undefined,
          vAlign: typeof cell.verticalAlign
        ) =>
          tcW +
          joinXml(writeCellSpan(colSpan, rowSpan > 1 ? 'restart' : undefined)) +
          (writeCellBorders(borders, defaultBorder)?.xml ?? '') +
          joinXml(writeCellPr(fill, vAlign));

        let tcPrChange = '';
        if (cell.propertyRevision) {
          const prevBg =
            parseCssColorToHex(cell.propertyRevision.acceptedBackgroundColor) ??
            (cell.header && !(isF && headerStyleId)
              ? styleHeaderBg
              : undefined);
          tcPrChange = el(
            'w:tcPrChange',
            ctx.revisionAttrs(cell.propertyRevision.revision),
            [
              raw(
                `<w:tcPr>${tcPr(cell.propertyRevision.acceptedBorders, prevBg, cell.propertyRevision.acceptedVerticalAlign)}</w:tcPr>`
              ),
            ]
          ).xml;
        }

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

        const aStarts =
          isF && cellIndex === 0 && reviewStarts?.length
            ? reviewStarts
            : undefined;
        const aEnds =
          isL && cellIndex === row.cells.length - 1 && reviewEnds?.length
            ? reviewEnds
            : undefined;
        const cellBlocks =
          (aStarts || aEnds) && cell.children.length > 0
            ? cell.children.map((c, i) =>
                mergeBlockReviewBookmarks(
                  c,
                  i === 0 ? aStarts : undefined,
                  i === cell.children.length - 1 ? aEnds : undefined
                )
              )
            : cell.children;

        const rendered = buildBlocks(cellBlocks, {
          align: styles?.table?.cell?.align,
          inQuote: false,
          lineHeight: styles?.table?.cell?.lineHeight,
          maximumWidth: narrowedWidth(cellW, 2 * cellMargin),
          relTarget: scope.relTarget,
          runLook: cellRunLook,
        });
        if (!rendered.at(-1)?.xml.startsWith('<w:p')) {
          const bm =
            cellBlocks.length === 0
              ? joinXml([
                  ...buildReviewBookmarkStarts(ctx, aStarts),
                  ...buildReviewBookmarkEnds(ctx, aEnds),
                ])
              : '';
          rendered.push(raw(bm ? `<w:p>${bm}</w:p>` : '<w:p/>'));
        }

        const cellRevXml =
          cell.cellRevision?.kind === 'ins'
            ? el('w:cellIns', ctx.revisionAttrs(cell.cellRevision.revision)).xml
            : cell.cellRevision?.kind === 'del'
              ? el('w:cellDel', ctx.revisionAttrs(cell.cellRevision.revision))
                  .xml
              : '';
        cellsXml.push(
          `<w:tc><w:tcPr>${tcPr(cellBorders, bgHex, cell.verticalAlign)}${cellRevXml}${tcPrChange}</w:tcPr>${joinXml(rendered)}</w:tc>`
        );
        colIdx.index += colSpan;
      });

      let lastPending = -1;
      for (const [col, st] of rowSpanMap) {
        if (st.rowSpan > 0 && col > lastPending) lastPending = col;
      }
      while (colIdx.index <= lastPending) {
        const before = cellsXml.length;
        drainSpans(colIdx, cellsXml);
        if (cellsXml.length === before) {
          cellsXml.push(emptyCell(1, false, colWidthsTwips[colIdx.index]));
          colIdx.index += 1;
        }
      }

      const trPr =
        joinXml(writeRowPr(row, row.minHeightPx)) +
        (row.rowRevision?.kind === 'ins'
          ? el('w:ins', ctx.revisionAttrs(row.rowRevision.revision)).xml
          : row.rowRevision?.kind === 'del'
            ? el('w:del', ctx.revisionAttrs(row.rowRevision.revision)).xml
            : '') +
        (row.propertyRevision
          ? el(
              'w:trPrChange',
              ctx.revisionAttrs(row.propertyRevision.revision),
              [
                raw(
                  `<w:trPr>${joinXml(writeRowPr(row, row.propertyRevision.acceptedMinHeightPx))}</w:trPr>`
                ),
              ]
            ).xml
          : '');
      return `<w:tr>${trPr ? `<w:trPr>${trPr}</w:trPr>` : ''}${cellsXml.join('')}</w:tr>`;
    })
    .join('');

  return raw(
    `<w:tbl><w:tblPr>${tblPrBase(totalTableWidth, table.marginLeftPx)}${tblPrChange}</w:tblPr>` +
      `<w:tblGrid>${colWidthsTwips.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}${tblGridChange}</w:tblGrid>${rowsXml}</w:tbl>`
  );
};
