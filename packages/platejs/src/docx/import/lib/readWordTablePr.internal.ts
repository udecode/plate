import { parsePositiveTwipsPx } from '../../internal/units';
import {
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  type XmlElement,
} from '../../internal/xmlTree';
import {
  dropProperty,
  registerRevision,
  type ReadWordStoryContext,
} from './readWordContext.internal';
import {
  isUniformDefaultTableBorders,
  type ParsedCellBorders,
  type ParsedTableBorders,
} from './readWordHelpers';
import {
  readCellBorders,
  readTableBorders,
  readWordVAlign,
  xmlSubsetSignature,
} from './readWordTableBorders.internal';
import {
  TBL_PR_MODELED_LOCALS,
  TC_PR_MODELED_LOCALS,
  TR_PR_MODELED_LOCALS,
  type MutableCellPropRev,
} from './readWordTableHelpers.internal';
import type {
  ActiveWordRevision,
  WordRowPropertyRevision,
  WordTablePropertyRevision,
} from './readWordTypes';
import { readWordShading, type WordColor } from './wordStyleClassify.internal';

export const readTblIndPx = (
  propsEl: XmlElement | undefined
): number | undefined => {
  const ind = wordChild(propsEl, 'tblInd');
  const indType = wordAttr(ind, 'type')?.toLowerCase();

  return ind && (!indType || indType === 'dxa')
    ? parsePositiveTwipsPx(wordAttr(ind, 'w'))
    : undefined;
};

export const readInheritedTblBorders = (
  ctx: ReadWordStoryContext,
  propsEl: XmlElement | undefined,
  isRtlTable: boolean
): ParsedTableBorders | undefined => {
  const parsed = readTableBorders(
    ctx,
    wordChild(propsEl, 'tblBorders'),
    isRtlTable
  );

  return parsed && !isUniformDefaultTableBorders(parsed) ? parsed : undefined;
};

export const readGridWidthsPx = (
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

export const readDelInsRevision = (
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

export const readTrMinHeightPx = (
  ctx: ReadWordStoryContext,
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

export const readRowPropertyRevision = (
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
      const prevMinHeightPx = readTrMinHeightPx(ctx, prevTrPr, false);

      return prevMinHeightPx !== minHeightPx ? { prevMinHeightPx } : null;
    },
    (id, { prevMinHeightPx }) => ({
      id,
      ...(prevMinHeightPx === undefined
        ? {}
        : { previousMinHeightPx: prevMinHeightPx }),
    })
  );

export const readCellPropertyRevision = (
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
      const prevVerticalAlign = readWordVAlign(wordChild(prevTcPr, 'vAlign'));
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

export const resolveTablePropertyRevision = (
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
