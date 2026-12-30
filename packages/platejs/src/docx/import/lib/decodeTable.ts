import {
  type ElementNode,
  isElementNode,
  type Json,
  type NodeJSON,
} from '../../../core';
import {
  type DocxBorder,
  type DocxBorderSet,
  type DocxTarget,
  hasPropOrPlugin,
  hasTypeOrPlugin,
  nodeWidth,
} from '../../internal/docxCodec';
import { fromDocxCellBorders, readBorders } from '../../internal/tableBorders';
import { defined, parsePositiveTwipsPx } from '../../internal/units';
import { readWordShading } from '../../internal/wordProperties';
import type { WordStyleIndex } from '../../internal/wordStyles';
import {
  isWordElement,
  wordAttr,
  wordChild,
  wordValue,
  xmlChildElements,
  type XmlElement,
} from '../../internal/xmlTree';
import type { RawReviewEvent } from './reviewImport';
import { parseWordRevisionDate } from './reviewImport';

export type StoryCommentEndpoint = Readonly<{
  end?: number;
  ref?: number;
  start?: number;
}>;

type DecodedCellStory = Readonly<{
  commentEndpoints: ReadonlyMap<string, StoryCommentEndpoint>;
  nodes: readonly NodeJSON[];
  reviewEvents: readonly RawReviewEvent[];
}>;

export type TableDecodeContext = Readonly<{
  decodeCellChildren: (
    tc: XmlElement,
    containerBgHex?: string
  ) => Promise<DecodedCellStory>;
  emitLossy: (feature: string, message: string) => void;
  rootName: string;
  styles: WordStyleIndex;
  target: DocxTarget;
}>;

export type DecodedTableResult = Readonly<{
  commentEndpoints: ReadonlyMap<string, StoryCommentEndpoint>;
  nodes: readonly NodeJSON[];
  reviewEvents: readonly RawReviewEvent[];
}>;

export const shiftReviewEvent = (
  ev: RawReviewEvent,
  delta: number
): RawReviewEvent => {
  if (delta === 0) return ev;
  const { op } = ev;
  if (op.kind === 'insert' || op.kind === 'format') {
    return { ...ev, op: { ...op, from: op.from + delta, to: op.to + delta } };
  }
  return { ...ev, op: { ...op, at: op.at + delta } };
};

type GridEntry = {
  background?: string;
  borders?: DocxBorderSet;
  cellMeta?: DecodedCellStory;
  children: readonly NodeJSON[];
  colSpan: number;
  header: boolean;
  isMergedContinuation: boolean;
  rowSpan: number;
  verticalAlign?: 'bottom' | 'middle' | 'top';
  widthPx?: number;
};

const readCellBorders = (
  tcBorders: XmlElement | undefined
): DocxBorderSet | undefined => {
  if (!tcBorders) return undefined;
  const parsed = readBorders(() => {}, tcBorders, false, false);
  if (!parsed) return undefined;
  const out: { -readonly [K in keyof DocxBorderSet]?: DocxBorder } = {};
  for (const side of ['top', 'bottom', 'left', 'right'] as const) {
    const edge = parsed[side];
    if (!edge) continue;
    out[side] = defined({
      color: edge.border.color,
      sizePt: edge.border.sizePt,
      style: edge.border.style,
    });
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

const readCellWidthPx = (tcPr: XmlElement | undefined): number | undefined => {
  const tcW = wordChild(tcPr, 'tcW');
  if (!tcW) return undefined;
  const type = wordAttr(tcW, 'type')?.toLowerCase();
  if (type === 'dxa' || !type) {
    return parsePositiveTwipsPx(wordAttr(tcW, 'w'));
  }
  return undefined;
};

const readRowHeightPx = (trPr: XmlElement | undefined): number | undefined => {
  const h = wordChild(trPr, 'trHeight');
  return h ? parsePositiveTwipsPx(wordAttr(h, 'val')) : undefined;
};

const readVAlign = (
  tcPr: XmlElement | undefined
): 'bottom' | 'middle' | 'top' | undefined => {
  const v = wordValue(tcPr, 'vAlign')?.toLowerCase();
  if (v === 'top' || v === 'bottom') return v;
  if (v === 'center') return 'middle';
  return undefined;
};

const readShadingHex = (pr: XmlElement | undefined): string | undefined => {
  const shd = readWordShading(wordChild(pr, 'shd'));
  return shd.kind === 'value' ? shd.hex : undefined;
};

/** Single-pass OOXML `<w:tbl>` -> Plate table (or callout / flattened paragraphs) with table-relative metadata. */
export const decodeWordTable = async (
  tbl: XmlElement,
  ctx: TableDecodeContext
): Promise<DecodedTableResult> => {
  const { decodeCellChildren, emitLossy, rootName, styles, target } = ctx;
  const tableType = hasTypeOrPlugin(target, 'table');
  const rowType =
    hasTypeOrPlugin(target, 'tableRow', 'table-row', 'tr') ?? 'tableRow';
  const cellType =
    hasTypeOrPlugin(target, 'tableCell', 'table-cell', 'td') ?? 'tableCell';
  const headerCellType = hasTypeOrPlugin(target, 'th') ?? cellType;
  const calloutType = hasTypeOrPlugin(target, 'callout');

  const reviewEvents: RawReviewEvent[] = [];
  const commentEndpoints = new Map<
    string,
    { end?: number; ref?: number; start?: number }
  >();
  const mergeCellMeta = (
    meta: DecodedCellStory | undefined,
    baseOffset: number
  ) => {
    if (!meta) return;
    for (const ev of meta.reviewEvents) {
      reviewEvents.push(shiftReviewEvent(ev, baseOffset));
    }
    for (const [id, ep] of meta.commentEndpoints) {
      let dest = commentEndpoints.get(id);
      if (!dest) {
        dest = {};
        commentEndpoints.set(id, dest);
      }
      if (ep.start !== undefined) dest.start = ep.start + baseOffset;
      if (ep.end !== undefined) dest.end = ep.end + baseOffset;
      if (ep.ref !== undefined) dest.ref = ep.ref + baseOffset;
    }
  };

  const tblPr = wordChild(tbl, 'tblPr');
  const tblStyleId = wordValue(tblPr, 'tblStyle');
  const isPresentationTable = styles.isPresentationTableStyle(tblStyleId);

  const tblGrid = wordChild(tbl, 'tblGrid');
  const colWidthsPx: number[] = [];
  let gridChangePrevWidths: number[] | null = null;
  if (tblGrid) {
    for (const c of xmlChildElements(tblGrid)) {
      if (!isWordElement(c, 'gridCol')) continue;
      const w = parsePositiveTwipsPx(wordAttr(c, 'w'));
      if (w !== undefined) colWidthsPx.push(w);
    }
    const gridChange = wordChild(tblGrid, 'tblGridChange');
    if (gridChange && target.hasReview) {
      const prevGrid = wordChild(gridChange, 'tblGrid');
      const prevWidths: number[] = [];
      if (prevGrid) {
        for (const c of xmlChildElements(prevGrid)) {
          if (!isWordElement(c, 'gridCol')) continue;
          const w = parsePositiveTwipsPx(wordAttr(c, 'w'));
          if (w !== undefined) prevWidths.push(w);
        }
      }
      gridChangePrevWidths = prevWidths;
      reviewEvents.push({
        author: wordAttr(gridChange, 'author') ?? 'Unknown',
        createdAt: parseWordRevisionDate(wordAttr(gridChange, 'date')),
        id: wordAttr(gridChange, 'id') ?? 'tblGrid',
        op: {
          at: 0,
          change: 'grid',
          kind: 'table',
          ...(prevWidths.length > 0
            ? { previous: { columnWidthsPx: prevWidths } }
            : {}),
          ...(rootName !== 'main' ? { root: rootName } : {}),
        },
      });
    }
  }

  const tblInd = wordChild(tblPr, 'tblInd');
  const marginLeftPx =
    tblInd && (wordAttr(tblInd, 'type') ?? 'dxa').toLowerCase() === 'dxa'
      ? parsePositiveTwipsPx(wordAttr(tblInd, 'w'))
      : undefined;

  const tblPrChange = wordChild(tblPr, 'tblPrChange');
  if (tblPrChange && target.hasReview) {
    const prevPr = wordChild(tblPrChange, 'tblPr');
    const prevInd = wordChild(prevPr, 'tblInd');
    const prevMargin = prevInd
      ? parsePositiveTwipsPx(wordAttr(prevInd, 'w'))
      : undefined;
    const prevTblW = wordChild(prevPr, 'tblW');
    if (
      prevMargin === undefined &&
      marginLeftPx === undefined &&
      prevTblW === undefined
    ) {
      emitLossy(
        'tracked-revision',
        'DOCX table property tracked revision cannot be preserved losslessly.'
      );
    }
    reviewEvents.push({
      author: wordAttr(tblPrChange, 'author') ?? 'Unknown',
      createdAt: parseWordRevisionDate(wordAttr(tblPrChange, 'date')),
      id: wordAttr(tblPrChange, 'id') ?? 'tblPr',
      op: {
        at: 0,
        change: 'table-props',
        kind: 'table',
        ...(prevMargin !== undefined
          ? { previous: { marginLeftPx: prevMargin } }
          : {}),
        ...(rootName !== 'main' ? { root: rootName } : {}),
      },
    });
  }

  const rawRows = xmlChildElements(tbl).filter((c) => isWordElement(c, 'tr'));
  if (rawRows.length === 0) {
    return { commentEndpoints, nodes: [], reviewEvents };
  }

  // Fallback when table plugin is not installed: flatten cell paragraphs
  if (!tableType) {
    const flat: NodeJSON[] = [];
    let flatOffset = 0;
    for (const tr of rawRows) {
      for (const tc of xmlChildElements(tr)) {
        if (!isWordElement(tc, 'tc')) continue;
        const cellMeta = await decodeCellChildren(tc);
        mergeCellMeta(cellMeta, flatOffset);
        for (const n of cellMeta.nodes) {
          flat.push(n);
          flatOffset += nodeWidth(target.schema, n);
        }
      }
    }
    emitLossy(
      'table',
      'DOCX table was flattened because TablePlugin is not installed.'
    );
    return { commentEndpoints, nodes: flat, reviewEvents };
  }

  // Parse all rows & cells, resolving vMerge vertical spans
  const grid: Array<{
    cantSplit: boolean;
    cells: GridEntry[];
    header: boolean;
    minHeightPx?: number;
    rowIndex: number;
  }> = [];

  const activeVMerge = new Map<number, GridEntry>();

  for (let rIdx = 0; rIdx < rawRows.length; rIdx += 1) {
    const tr = rawRows[rIdx];
    const trPr = wordChild(tr, 'trPr');
    const isHeaderRow = wordChild(trPr, 'tblHeader') !== undefined;
    const cantSplit = wordChild(trPr, 'cantSplit') !== undefined;
    const minHeightPx = readRowHeightPx(trPr);

    const rowIns = wordChild(trPr, 'ins');
    const rowDel = wordChild(trPr, 'del');
    const rowRevEl = rowIns ?? rowDel;
    if (rowRevEl && target.hasReview) {
      reviewEvents.push({
        author: wordAttr(rowRevEl, 'author') ?? 'Unknown',
        createdAt: parseWordRevisionDate(wordAttr(rowRevEl, 'date')),
        id: wordAttr(rowRevEl, 'id') ?? `tr-${rIdx}`,
        op: {
          at: 0,
          change: rowIns ? 'row-ins' : 'row-del',
          kind: 'table',
          ...(rootName !== 'main' ? { root: rootName } : {}),
          rowIndex: rIdx,
        },
      });
    }
    const trPrChange = wordChild(trPr, 'trPrChange');
    if (trPrChange && target.hasReview) {
      const prevH = readRowHeightPx(wordChild(trPrChange, 'trPr'));
      reviewEvents.push({
        author: wordAttr(trPrChange, 'author') ?? 'Unknown',
        createdAt: parseWordRevisionDate(wordAttr(trPrChange, 'date')),
        id: wordAttr(trPrChange, 'id') ?? `trPr-${rIdx}`,
        op: {
          at: 0,
          change: 'row-props',
          kind: 'table',
          ...(prevH !== undefined ? { previous: { minHeightPx: prevH } } : {}),
          ...(rootName !== 'main' ? { root: rootName } : {}),
          rowIndex: rIdx,
        },
      });
    }

    const rowCells: GridEntry[] = [];
    let logicalCol = 0;
    const tcs = xmlChildElements(tr).filter((c) => isWordElement(c, 'tc'));
    for (let cIdx = 0; cIdx < tcs.length; cIdx += 1) {
      const tc = tcs[cIdx];
      const tcPr = wordChild(tc, 'tcPr');
      const rawSpan = Number.parseInt(wordValue(tcPr, 'gridSpan') ?? '1', 10);
      const colSpan =
        Number.isSafeInteger(rawSpan) && rawSpan >= 1 ? rawSpan : 1;
      const vMergeEl = wordChild(tcPr, 'vMerge');
      const vMergeVal = vMergeEl
        ? (wordAttr(vMergeEl, 'val') ?? 'continue')
        : undefined;
      const bgHex = readShadingHex(tcPr);
      const borders = readCellBorders(wordChild(tcPr, 'tcBorders'));
      const verticalAlign = readVAlign(tcPr);
      const widthPx = readCellWidthPx(tcPr);

      const cellIns = wordChild(tcPr, 'cellIns');
      const cellDel = wordChild(tcPr, 'cellDel');
      const cellRevEl = cellIns ?? cellDel;
      if (cellRevEl && target.hasReview) {
        reviewEvents.push({
          author: wordAttr(cellRevEl, 'author') ?? 'Unknown',
          createdAt: parseWordRevisionDate(wordAttr(cellRevEl, 'date')),
          id: wordAttr(cellRevEl, 'id') ?? `tc-${rIdx}-${cIdx}`,
          op: {
            at: 0,
            cellIndex: cIdx,
            change: cellIns ? 'cell-ins' : 'cell-del',
            kind: 'table',
            ...(rootName !== 'main' ? { root: rootName } : {}),
            rowIndex: rIdx,
          },
        });
      }
      const tcPrChange = wordChild(tcPr, 'tcPrChange');
      if (tcPrChange && target.hasReview) {
        const prevTcPr = wordChild(tcPrChange, 'tcPr');
        const prevBg = readShadingHex(prevTcPr);
        const prevBorders = readCellBorders(wordChild(prevTcPr, 'tcBorders'));
        const prevVA = readVAlign(prevTcPr);
        const prev: Record<string, Json> = {};
        if (prevBg) prev.backgroundColor = `#${prevBg}`;
        if (prevBorders) {
          const platePrevBorders = fromDocxCellBorders(prevBorders);
          if (platePrevBorders) prev.borders = platePrevBorders as Json;
        }
        if (prevVA) prev.verticalAlign = prevVA;
        reviewEvents.push({
          author: wordAttr(tcPrChange, 'author') ?? 'Unknown',
          createdAt: parseWordRevisionDate(wordAttr(tcPrChange, 'date')),
          id: wordAttr(tcPrChange, 'id') ?? `tcPr-${rIdx}-${cIdx}`,
          op: {
            at: 0,
            cellIndex: cIdx,
            change: 'cell-props',
            kind: 'table',
            ...(Object.keys(prev).length > 0 ? { previous: prev } : {}),
            ...(rootName !== 'main' ? { root: rootName } : {}),
            rowIndex: rIdx,
          },
        });
      }

      if (vMergeEl && vMergeVal !== 'restart') {
        const anchor = activeVMerge.get(logicalCol);
        if (anchor) {
          anchor.rowSpan += 1;
          rowCells.push({
            children: [],
            colSpan,
            header: isHeaderRow,
            isMergedContinuation: true,
            rowSpan: 1,
          });
          logicalCol += colSpan;
          continue;
        }
      }

      const cellMeta = await decodeCellChildren(tc, bgHex);
      const entry: GridEntry = {
        background:
          bgHex && !(isPresentationTable && isHeaderRow)
            ? `#${bgHex}`
            : undefined,
        borders,
        cellMeta,
        children:
          cellMeta.nodes.length > 0
            ? cellMeta.nodes
            : [{ children: [{ text: '' }], type: target.defaultBlockType }],
        colSpan,
        header: isHeaderRow,
        isMergedContinuation: false,
        rowSpan: 1,
        verticalAlign,
        widthPx,
      };
      if (vMergeVal === 'restart') {
        for (let k = 0; k < colSpan; k += 1) {
          activeVMerge.set(logicalCol + k, entry);
        }
      } else {
        for (let k = 0; k < colSpan; k += 1) {
          activeVMerge.delete(logicalCol + k);
        }
      }
      rowCells.push(entry);
      logicalCol += colSpan;
    }

    grid.push({
      cantSplit,
      cells: rowCells,
      header: isHeaderRow,
      minHeightPx,
      rowIndex: rIdx,
    });
  }

  // Validate structural consistency of table cell and grid revisions.
  const cellInsCols = new Map<number, number>();
  const cellDelCols = new Map<number, number>();
  for (const ev of reviewEvents) {
    if (ev.op.kind !== 'table') continue;
    if (ev.op.change === 'cell-ins' && ev.op.cellIndex !== undefined) {
      cellInsCols.set(
        ev.op.cellIndex,
        (cellInsCols.get(ev.op.cellIndex) ?? 0) + 1
      );
    } else if (ev.op.change === 'cell-del' && ev.op.cellIndex !== undefined) {
      cellDelCols.set(
        ev.op.cellIndex,
        (cellDelCols.get(ev.op.cellIndex) ?? 0) + 1
      );
    }
  }
  const hasCellRev = cellInsCols.size > 0 || cellDelCols.size > 0;
  if (hasCellRev) {
    const maxCols = Math.max(
      colWidthsPx.length,
      ...grid.map((r) => r.cells.length)
    );
    const fullInsCols = [...cellInsCols.values()].filter(
      (n) => n === grid.length
    ).length;
    const fullDelCols = [...cellDelCols.values()].filter(
      (n) => n === grid.length
    ).length;
    const partialCol =
      fullInsCols !== cellInsCols.size || fullDelCols !== cellDelCols.size;
    if (
      partialCol ||
      maxCols - fullDelCols < 1 ||
      (gridChangePrevWidths === null && maxCols <= 1)
    ) {
      emitLossy(
        'tracked-revision',
        'DOCX table cell tracked revision cannot be preserved losslessly.'
      );
    }
  }
  if (
    gridChangePrevWidths !== null &&
    gridChangePrevWidths.length !== colWidthsPx.length
  ) {
    const fullInsCols = [...cellInsCols.values()].filter(
      (n) => n === grid.length
    ).length;
    const fullDelCols = [...cellDelCols.values()].filter(
      (n) => n === grid.length
    ).length;
    if (
      colWidthsPx.length - fullInsCols + fullDelCols !==
      gridChangePrevWidths.length
    ) {
      emitLossy(
        'tracked-revision',
        'DOCX table grid tracked revision column count mismatch cannot be preserved losslessly.'
      );
    }
  }

  // Detect single-row callout table when callout plugin is installed
  if (
    calloutType &&
    grid.length === 1 &&
    !grid[0].header &&
    grid[0].cells.length <= 2 &&
    grid[0].cells.some((c) => c.background !== undefined)
  ) {
    const tblBorders = readBorders(
      () => {},
      wordChild(tblPr, 'tblBorders'),
      false,
      true
    );
    const noBorders =
      tblBorders?.top?.border.style === 'none' &&
      tblBorders?.bottom?.border.style === 'none' &&
      tblBorders?.right?.border.style === 'none';
    if (noBorders) {
      const { cells } = grid[0];
      const bodyCell = cells.length === 2 ? cells[1] : cells[0];
      const firstCellChild = cells[0]?.children[0];
      const iconText =
        cells.length === 2 &&
        cells[0].children.length === 1 &&
        firstCellChild &&
        isElementNode(firstCellChild)
          ? firstCellChild.children
              .map((n) => (typeof n.text === 'string' ? n.text : ''))
              .join('')
              .trim()
          : undefined;
      mergeCellMeta(bodyCell.cellMeta, 1);
      return {
        commentEndpoints,
        nodes: [
          defined({
            backgroundColor: bodyCell.background,
            children: bodyCell.children,
            icon: iconText && iconText.length <= 4 ? iconText : undefined,
            type: calloutType,
          }),
        ],
        reviewEvents,
      };
    }
  }

  // Build Plate table node and rebase all cell metadata to exact table-relative offsets
  const rows: ElementNode[] = [];
  let rowCursor = 1;
  for (const row of grid) {
    const cells: ElementNode[] = [];
    let cellCursor = rowCursor + 1;
    for (const c of row.cells) {
      if (c.isMergedContinuation) continue;
      const plateBorders = c.borders
        ? fromDocxCellBorders(c.borders)
        : undefined;
      const cellNode: ElementNode = defined({
        backgroundColor: c.background,
        borders: plateBorders,
        children: c.children,
        colSpan: c.colSpan > 1 ? c.colSpan : undefined,
        header: c.header && headerCellType === cellType ? true : undefined,
        rowSpan: c.rowSpan > 1 ? c.rowSpan : undefined,
        type: c.header ? headerCellType : cellType,
        verticalAlign: c.verticalAlign,
      });
      mergeCellMeta(c.cellMeta, cellCursor + 1);
      cells.push(cellNode);
      cellCursor += nodeWidth(target.schema, cellNode);
    }
    const rowCantSplit = row.cantSplit
      ? hasPropOrPlugin(target, 'keepLinesTogether', 'pageFlow')
        ? { keepLinesTogether: true }
        : target.schema.nodes.get(rowType)?.properties?.cantSplit
          ? { cantSplit: true }
          : {}
      : {};
    const rowSpec = target.schema.nodes.get(rowType);
    const headerProps = target.schema.properties.get('header') ?? [];
    const rowAllowsHeader =
      Boolean(rowSpec?.properties?.header) ||
      headerProps.some(
        (prop) => !prop.targets || prop.targets.includes(rowType)
      );
    const rowNode: ElementNode = defined({
      ...rowCantSplit,
      children: cells,
      header: row.header && rowAllowsHeader ? true : undefined,
      height: row.minHeightPx,
      type: rowType,
    });
    rows.push(rowNode);
    rowCursor += nodeWidth(target.schema, rowNode);
  }

  return {
    commentEndpoints,
    nodes: [
      defined({
        children: rows,
        columnWidths: colWidthsPx.length > 0 ? colWidthsPx : undefined,
        marginLeft: marginLeftPx,
        type: tableType,
      }),
    ],
    reviewEvents,
  };
};
