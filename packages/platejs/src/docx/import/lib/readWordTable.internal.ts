import { docxLossyContent } from '../../internal/diagnostics';
import {
  type ParsedCellBorders,
  type ParsedTableBorders,
  readBorders,
} from '../../internal/tableBorders';
import { parsePositiveTwipsPx } from '../../internal/units';
import {
  readCellPr,
  readCellSpan,
  readRowPr,
  readTblIndPx,
  readWordShading,
} from '../../internal/wordProperties';
import {
  isToggleDisabled,
  isWordElement,
  wordAttr,
  wordChild,
  wordValue,
  xmlChildElements,
  type XmlElement,
  xmlSubsetSignature,
} from '../../internal/xmlTree';
import {
  type ActiveWordRevision,
  currentRevisions,
  dropProperty,
  handleBookmarkElement,
  handleMoveRangeElement,
  isUniformDefaultCellBorders,
  isUniformDefaultTableBorders,
  MC_NS,
  type ReadWordStoryContext,
  registerRevision,
  toDocxCellBorders,
  type WordBlockNode,
  type WordCellPropertyRevision,
  type WordRowPropertyRevision,
  type WordTableCell,
  type WordTablePropertyRevision,
} from './readWordDocument';

const TBL_PR_LOCALS = new Set(['tblBorders', 'tblInd', 'tblPrChange', 'tblW']);
const TR_PR_LOCALS = new Set(['del', 'ins', 'trHeight', 'trPrChange']);
const TC_PR_LOCALS = new Set([
  'cellDel',
  'cellIns',
  'shd',
  'tcBorders',
  'tcPrChange',
  'tcW',
  'vAlign',
]);

type MutCellPropRev = {
  id: string;
  previousBackgroundColor?: string;
  previousExplicitBorders?: ParsedCellBorders;
  previousVerticalAlign?: 'bottom' | 'center' | 'top';
};
type MutCell = {
  backgroundColor?: string;
  children: readonly WordBlockNode[];
  colIndex: number;
  colSpan: number;
  explicitBorders?: ParsedCellBorders;
  header: boolean;
  propertyRevision?: MutCellPropRev;
  revision?: ActiveWordRevision;
  rowIndex: number;
  rowSpan: number;
  verticalAlign?: 'bottom' | 'center' | 'top';
};
type MutRow = {
  cantSplit?: boolean;
  cells: MutCell[];
  header: boolean;
  minHeightPx?: number;
  propertyRevision?: WordRowPropertyRevision;
  revision?: ActiveWordRevision;
};

const walkTableChildren = (
  ctx: ReadWordStoryContext,
  parent: XmlElement,
  target: 'tc' | 'tr',
  onItem: (item: XmlElement) => void,
  recordLoss: () => void
) => {
  const rec = (n: XmlElement | undefined) =>
    n && walkTableChildren(ctx, n, target, onItem, recordLoss);
  for (const child of xmlChildElements(parent)) {
    if (
      isWordElement(child, 'bookmarkStart') ||
      isWordElement(child, 'bookmarkEnd')
    ) {
      handleBookmarkElement(ctx, child);
    } else if (handleMoveRangeElement(ctx, child)) continue;
    else if (isWordElement(child, target)) onItem(child);
    else if (isWordElement(child, 'sdt')) rec(wordChild(child, 'sdtContent'));
    else if (
      isWordElement(child, 'customXml') ||
      isWordElement(child, 'smartTag')
    ) {
      rec(child);
    } else if (isWordElement(child, 'ins') || isWordElement(child, 'moveTo')) {
      recordLoss();
      rec(child);
    } else if (
      isWordElement(child, 'del') ||
      isWordElement(child, 'moveFrom')
    ) {
      recordLoss();
    } else if (child.uri === MC_NS && child.local === 'AlternateContent') {
      const kids = xmlChildElements(child);
      rec(
        kids.find((n) => n.uri === MC_NS && n.local === 'Fallback') ??
          kids.find((n) => n.uri === MC_NS && n.local === 'Choice')
      );
    }
  }
};

const readGridWidths = (gridEl: XmlElement | undefined) => {
  if (!gridEl) return undefined;
  const w = xmlChildElements(gridEl)
    .filter((e) => isWordElement(e, 'gridCol'))
    .map((c) => parsePositiveTwipsPx(wordAttr(c, 'w')));
  return w.length > 0 && w.every((n): n is number => n !== undefined)
    ? w
    : undefined;
};

const readDelIns = (
  ctx: ReadWordStoryContext,
  props: XmlElement | undefined,
  delLocal: string,
  insLocal: string,
  recordLoss: () => void
): Readonly<{ revision?: ActiveWordRevision; skipRow?: boolean }> => {
  const d = wordChild(props, delLocal);
  const i = wordChild(props, insLocal);
  if (d && i) {
    recordLoss();
    return {};
  }
  if (d) {
    const id = registerRevision(ctx, d, 'del');
    if (id) return { revision: { id, mode: 'delete' } };
    recordLoss();
    return { skipRow: true };
  }
  if (i) {
    const id = registerRevision(ctx, i, 'ins');
    if (id) return { revision: { id, mode: 'insert' } };
    recordLoss();
  }
  return {};
};

const resolvePrChange = <D, T>(
  ctx: ReadWordStoryContext,
  cur: XmlElement | undefined,
  changeEl: XmlElement | undefined,
  prevEl: XmlElement | undefined,
  local: 'tblPrChange' | 'tcPrChange' | 'trPrChange',
  modeled: ReadonlySet<string>,
  recordLoss: () => void,
  diffFn: (prev: XmlElement) => D | null,
  toRes: (id: string, diff: D) => T
): T | undefined => {
  if (!changeEl) return undefined;
  const diff =
    prevEl &&
    xmlSubsetSignature(cur, modeled) === xmlSubsetSignature(prevEl, modeled)
      ? diffFn(prevEl)
      : null;
  const id = diff ? registerRevision(ctx, changeEl, local) : undefined;
  if (!diff || !id) {
    recordLoss();
    return undefined;
  }
  return toRes(id, diff);
};

export const readTable = (
  ctx: ReadWordStoryContext,
  tbl: XmlElement,
  readBlockContainer: (
    ctx: ReadWordStoryContext,
    parent: XmlElement,
    suppressToc?: boolean
  ) => WordBlockNode[]
): WordBlockNode => {
  const tableBindings = new Set<string>(ctx.activeBookmarks.values());
  ctx.blockBindingsStack.push(tableBindings);

  try {
    const tblPr = wordChild(tbl, 'tblPr');
    const bidi = wordChild(tblPr, 'bidiVisual');
    const isRtl =
      bidi !== undefined && !isToggleDisabled(wordAttr(bidi, 'val'));
    const tblShd = readWordShading(wordChild(tblPr, 'shd'));
    const tblStyleId = wordValue(tblPr, 'tblStyle');
    const tblLook = wordChild(tblPr, 'tblLook');
    const lookFirst = wordAttr(tblLook, 'firstRow');
    const lookVal = wordAttr(tblLook, 'val');
    const isPresHeaderFirstRow =
      ctx.styles.isPresentationTableStyle(tblStyleId) &&
      (lookFirst !== undefined
        ? lookFirst === '1' || lookFirst.toLowerCase() === 'true'
        : lookVal !== undefined &&
          (Number.parseInt(lookVal, 16) & 0x00_20) !== 0);

    if (ctx.styles.hasTableStyleShading(tblStyleId)) {
      dropProperty(ctx, 'background-color');
    }

    const marginLeftPx = readTblIndPx(tblPr);
    const parsedTblBorders = readBorders(
      () => dropProperty(ctx, 'border-style'),
      wordChild(tblPr, 'tblBorders'),
      isRtl,
      true
    );
    const inheritedTblBorders =
      parsedTblBorders && !isUniformDefaultTableBorders(parsedTblBorders)
        ? parsedTblBorders
        : undefined;
    const tblGrid = wordChild(tbl, 'tblGrid');
    const validGridWidths = readGridWidths(tblGrid);

    const rowData: MutRow[] = [];
    const activeVMerge = new Map<number, MutCell>();
    let hasGridOffset = false;
    let maxGridCols = 0;
    let sawLoss = false;
    const recordLoss = () => {
      if (sawLoss) return;
      sawLoss = true;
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
    const prevValidGridWidths = readGridWidths(
      wordChild(tblGridChangeEl, 'tblGrid')
    );
    const tblPrChangeEl = wordChild(tblPr, 'tblPrChange');
    const prevTblPr = wordChild(tblPrChangeEl, 'tblPr');
    const prevMarginLeftPx = readTblIndPx(prevTblPr);
    const prevParsedTblBorders = readBorders(
      () => dropProperty(ctx, 'border-style'),
      wordChild(prevTblPr, 'tblBorders'),
      isRtl,
      true
    );
    const prevInheritedTblBorders =
      prevParsedTblBorders &&
      !isUniformDefaultTableBorders(prevParsedTblBorders)
        ? prevParsedTblBorders
        : undefined;
    let reportedTblShdUnsup = false;

    walkTableChildren(
      ctx,
      tbl,
      'tr',
      (trEl) => {
        const rowShd = readWordShading(
          wordChild(wordChild(trEl, 'tblPrEx'), 'shd')
        );
        const trPr = wordChild(trEl, 'trPr');
        const rowRev = readDelIns(ctx, trPr, 'del', 'ins', recordLoss);
        if (rowRev.skipRow) return;

        const {
          cantSplit = false,
          exact,
          header = false,
          minHeightPx,
        } = readRowPr(trPr);
        const gb = Number(wordValue(trPr, 'gridBefore'));
        const ga = Number(wordValue(trPr, 'gridAfter'));
        if (
          (Number.isFinite(gb) && gb > 0) ||
          (Number.isFinite(ga) && ga > 0)
        ) {
          hasGridOffset = true;
        }
        if (exact) dropProperty(ctx, 'row-height');

        const trPrChange = wordChild(trPr, 'trPrChange');
        const rowPropRev = resolvePrChange(
          ctx,
          trPr,
          trPrChange,
          wordChild(trPrChange, 'trPr'),
          'trPrChange',
          TR_PR_LOCALS,
          recordLoss,
          (prev) => {
            const pm = readRowPr(prev).minHeightPx;
            return pm !== minHeightPx ? { pm } : null;
          },
          (id, { pm }) => ({
            id,
            ...(pm === undefined ? {} : { previousMinHeightPx: pm }),
          })
        );

        const rowIndex = rowData.length;
        const cells: MutCell[] = [];
        let colIndex = 0;

        walkTableChildren(
          ctx,
          trEl,
          'tc',
          (tcEl) => {
            const tcPr = wordChild(tcEl, 'tcPr');
            const { revision: cellRev } = readDelIns(
              ctx,
              tcPr,
              'cellDel',
              'cellIns',
              recordLoss
            );
            if (wordChild(tcPr, 'cellMerge')) recordLoss();
            const { backgroundColor, inherited, unsupported, verticalAlign } =
              readCellPr(tcPr, rowShd, tblShd);
            if (unsupported && (!inherited || !reportedTblShdUnsup)) {
              if (inherited) reportedTblShdUnsup = true;
              dropProperty(ctx, 'background-color');
            }
            const explicitBorders = readBorders(
              () => dropProperty(ctx, 'border-style'),
              wordChild(tcPr, 'tcBorders'),
              isRtl,
              false
            );
            const tcPrChange = wordChild(tcPr, 'tcPrChange');
            const cellPropRev = resolvePrChange(
              ctx,
              tcPr,
              tcPrChange,
              wordChild(tcPrChange, 'tcPr'),
              'tcPrChange',
              TC_PR_LOCALS,
              recordLoss,
              (prev) => {
                const p = readCellPr(prev, rowShd, tblShd);
                const pb = readBorders(
                  () => dropProperty(ctx, 'border-style'),
                  wordChild(prev, 'tcBorders'),
                  isRtl,
                  false
                );
                return p.backgroundColor !== backgroundColor ||
                  JSON.stringify(pb) !== JSON.stringify(explicitBorders) ||
                  p.verticalAlign !== verticalAlign
                  ? {
                      bg: p.backgroundColor,
                      borders: pb,
                      vAlign: p.verticalAlign,
                    }
                  : null;
              },
              (id, d): MutCellPropRev => ({
                id,
                ...(d.bg ? { previousBackgroundColor: d.bg } : {}),
                ...(d.borders ? { previousExplicitBorders: d.borders } : {}),
                ...(d.vAlign ? { previousVerticalAlign: d.vAlign } : {}),
              })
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

            const prevBg = ctx.currentCellBackgroundHex;
            ctx.currentCellBackgroundHex = ctx.preserveTableStyles
              ? backgroundColor?.slice(1)
              : undefined;
            ctx.inTableCellDepth += 1;
            const cellBlocks = readBlockContainer(ctx, tcEl);
            ctx.inTableCellDepth -= 1;
            ctx.currentCellBackgroundHex = prevBg;

            const cell: MutCell = {
              ...(backgroundColor ? { backgroundColor } : {}),
              children:
                cellBlocks.length > 0
                  ? cellBlocks
                  : [{ children: [], kind: 'paragraph', revisions: [] }],
              colIndex,
              colSpan,
              ...(explicitBorders ? { explicitBorders } : {}),
              header: header || (rowIndex === 0 && isPresHeaderFirstRow),
              ...(cellPropRev ? { propertyRevision: cellPropRev } : {}),
              ...(cellRev ? { revision: cellRev } : {}),
              rowIndex,
              rowSpan: 1,
              ...(verticalAlign ? { verticalAlign } : {}),
            };
            for (let c = 0; c < colSpan; c += 1) {
              if (merge === 'restart') activeVMerge.set(colIndex + c, cell);
              else activeVMerge.delete(colIndex + c);
            }
            cells.push(cell);
            colIndex += colSpan;
          },
          recordLoss
        );

        if (colIndex > maxGridCols) maxGridCols = colIndex;
        rowData.push({
          ...(cantSplit ? { cantSplit: true } : {}),
          cells,
          header,
          ...(minHeightPx === undefined ? {} : { minHeightPx }),
          ...(rowPropRev ? { propertyRevision: rowPropRev } : {}),
          ...(rowRev.revision ? { revision: rowRev.revision } : {}),
        });
      },
      recordLoss
    );

    if (rowData.some((r) => r.revision !== undefined)) {
      const allDel =
        rowData.length > 0 &&
        rowData.every((r) => r.revision?.mode === 'delete');
      const spansRevised = rowData.some((r, ri) =>
        r.cells.some((c) => {
          for (let k = 1; k < c.rowSpan; k += 1) {
            const tr = rowData[ri + k];
            if (
              !tr ||
              tr.revision?.id !== r.revision?.id ||
              tr.revision?.mode !== r.revision?.mode
            ) {
              return true;
            }
          }
          return false;
        })
      );
      if (allDel || spansRevised) recordLoss();
    }

    const hasCellRev = rowData.some((r) =>
      r.cells.some((c) => c.revision !== undefined)
    );
    if (hasCellRev) {
      const hasMerge = rowData.some((r) =>
        r.cells.some((c) => c.colSpan > 1 || c.rowSpan > 1)
      );
      const byRev = new Map<string, Map<number, number[]>>();
      rowData.forEach((r, ri) =>
        r.cells.forEach((c, ci) => {
          if (!c.revision) return;
          const k = `${c.revision.mode}:${c.revision.id}`;
          const m = byRev.get(k) ?? new Map<number, number[]>();
          byRev.set(k, m);
          const l = m.get(ri) ?? [];
          l.push(ci);
          m.set(ri, l);
        })
      );
      const firstLen = rowData[0]?.cells.length ?? 0;
      let validCols =
        !hasMerge &&
        rowData.length > 0 &&
        rowData.every((r) => r.cells.length === firstLen) &&
        !(
          firstLen > 0 &&
          rowData[0].cells.every((c) => c.revision?.mode === 'delete')
        );
      if (validCols) {
        for (const byRow of byRev.values()) {
          if (byRow.size !== rowData.length) {
            validCols = false;
            break;
          }
          let exp: string | null = null;
          for (let r = 0; r < rowData.length; r += 1) {
            const idx = byRow.get(r);
            if (!idx?.length || !idx.every((v, p) => v === idx[0] + p)) {
              validCols = false;
              break;
            }
            const sig = idx.join(',');
            if (exp === null) exp = sig;
            else if (exp !== sig) {
              validCols = false;
              break;
            }
          }
          if (!validCols) break;
        }
      }
      if (!validCols) {
        recordLoss();
        for (const r of rowData) {
          for (const c of r.cells) c.revision = undefined;
        }
      }
    }

    const columnWidthsPx =
      !hasGridOffset && validGridWidths?.length === maxGridCols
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
      !hasCellRev &&
      tblGridChangeEl !== undefined &&
      prevColumnWidthsPx !== undefined &&
      JSON.stringify(prevColumnWidthsPx) !== JSON.stringify(columnWidthsPx);
    if (!hasCellRev && tblGridChangeEl && !standaloneGridResize) recordLoss();

    let tablePropertyRevision: WordTablePropertyRevision | undefined;
    let tblBordersRevisionId: string | undefined;
    if (tblPrChangeEl) {
      const res = resolvePrChange(
        ctx,
        tblPr,
        tblPrChangeEl,
        prevTblPr,
        'tblPrChange',
        TBL_PR_LOCALS,
        recordLoss,
        () => {
          const ml = prevMarginLeftPx !== marginLeftPx;
          const br =
            JSON.stringify(prevInheritedTblBorders) !==
            JSON.stringify(inheritedTblBorders);
          return ml || br || standaloneGridResize ? { br, ml } : null;
        },
        (id, { br, ml }) => ({
          ...(ml || standaloneGridResize
            ? {
                tablePropertyRevision: {
                  ...(standaloneGridResize
                    ? {
                        hasColumnWidthsChange: true,
                        previousColumnWidthsPx: prevColumnWidthsPx,
                      }
                    : {}),
                  ...(ml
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
          ...(br ? { tblBordersRevisionId: id } : {}),
        })
      );
      tablePropertyRevision = res?.tablePropertyRevision;
      tblBordersRevisionId = res?.tblBordersRevisionId;
    } else if (standaloneGridResize && tblGridChangeEl) {
      const revId = wordAttr(tblGridChangeEl, 'author')?.trim()
        ? registerRevision(ctx, tblGridChangeEl, 'tblGridChange')
        : null;
      if (revId) {
        tablePropertyRevision = {
          hasColumnWidthsChange: true,
          id: revId,
          previousColumnWidthsPx: prevColumnWidthsPx,
        };
      } else recordLoss();
    }

    const rowCount = rowData.length;
    const resolveBorders = (
      explicit: ParsedCellBorders | undefined,
      cell: MutCell,
      tb: ParsedTableBorders | undefined
    ): ParsedCellBorders | undefined => {
      if (!tb) return explicit;
      const top = explicit?.top ?? (cell.rowIndex === 0 ? tb.top : tb.insideH);
      const bottom =
        explicit?.bottom ??
        (cell.rowIndex + cell.rowSpan >= rowCount ? tb.bottom : tb.insideH);
      const left =
        explicit?.left ?? (cell.colIndex === 0 ? tb.left : tb.insideV);
      const right =
        explicit?.right ??
        (cell.colIndex + cell.colSpan >= maxGridCols ? tb.right : tb.insideV);
      return top || bottom || left || right
        ? {
            ...(bottom ? { bottom } : {}),
            ...(left ? { left } : {}),
            ...(right ? { right } : {}),
            ...(top ? { top } : {}),
          }
        : explicit;
    };

    const bordersMatrix = rowData.map((r) =>
      r.cells.map((c) =>
        resolveBorders(c.explicitBorders, c, inheritedTblBorders)
      )
    );
    const suppressUniform =
      !parsedTblBorders &&
      isUniformDefaultCellBorders(
        bordersMatrix.flatMap((r) => r.map((borders) => ({ borders })))
      );

    const buildPropRev = (
      id: string,
      bg: string | undefined,
      br: ParsedCellBorders | undefined,
      va: 'bottom' | 'center' | 'top' | undefined
    ): WordCellPropertyRevision => {
      const db = toDocxCellBorders(br);
      return {
        id,
        ...(bg ? { previousBackgroundColor: bg } : {}),
        ...(db ? { previousBorders: db } : {}),
        ...(va ? { previousVerticalAlign: va } : {}),
      };
    };

    const rows = rowData.map((r, ri) => ({
      cells: r.cells.map((c, ci): WordTableCell => {
        const borders = bordersMatrix[ri][ci];
        let propRev: WordCellPropertyRevision | undefined;
        if (c.propertyRevision) {
          propRev = buildPropRev(
            c.propertyRevision.id,
            c.propertyRevision.previousBackgroundColor,
            resolveBorders(
              c.propertyRevision.previousExplicitBorders,
              c,
              tblBordersRevisionId
                ? prevInheritedTblBorders
                : inheritedTblBorders
            ),
            c.propertyRevision.previousVerticalAlign
          );
        } else if (tblBordersRevisionId) {
          const prevB = resolveBorders(
            c.explicitBorders,
            c,
            prevInheritedTblBorders
          );
          if (JSON.stringify(prevB) !== JSON.stringify(borders)) {
            propRev = buildPropRev(
              tblBordersRevisionId,
              c.backgroundColor,
              prevB,
              c.verticalAlign
            );
          }
        }
        const db = suppressUniform ? undefined : toDocxCellBorders(borders);
        return {
          ...(c.backgroundColor ? { backgroundColor: c.backgroundColor } : {}),
          ...(db ? { borders: db } : {}),
          children: c.children,
          ...(c.colSpan > 1 ? { colSpan: c.colSpan } : {}),
          ...(c.header ? { header: true } : {}),
          ...(propRev ? { propertyRevision: propRev } : {}),
          ...(c.revision ? { revision: c.revision } : {}),
          ...(c.rowSpan > 1 ? { rowSpan: c.rowSpan } : {}),
          ...(c.verticalAlign ? { verticalAlign: c.verticalAlign } : {}),
        };
      }),
      ...(r.cantSplit ? { cantSplit: true } : {}),
      ...(r.header ? { header: true } : {}),
      ...(r.minHeightPx === undefined ? {} : { minHeightPx: r.minHeightPx }),
      ...(r.propertyRevision ? { propertyRevision: r.propertyRevision } : {}),
      ...(r.revision ? { revision: r.revision } : {}),
    }));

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
