import type {
  PageFlowBlock,
  PageInsertionBudget,
  PageLayoutPage,
  PageSettings,
} from './index';
import type { ResolvedPageMetrics } from './settings.internal';

export const EPSILON = 0.5;
export const EXACT_EPSILON = 1e-6;

const FLOW_PAGE_BREAK_BEFORE = 1;
export const FLOW_KEEP_WITH_NEXT = 2;
const FLOW_KEEP_LINES_TOGETHER = 4;
export const FLOW_SPLITTABLE = 8;
const FLOW_COLUMN_BREAK_BEFORE = 16;
const FLOW_COLUMN_SPAN_ALL = 32;

export type PageBreakEntry = Readonly<{
  /** Allow a negative `margin-top` when pulling column 2+ blocks back to a column band origin. */
  allowNegative?: boolean;
  /** Final CSS `margin-top` (px) written to the adopted stylesheet rule for this block. */
  appliedMarginTop: number;
  /** Positive or negative shift (px) relative to the block's natural DOM flow top. */
  extraPush: number;
  index: number;
  key: string;
  pageIndex: number;
}>;

export type PageSliceState = {
  blockBands?: number[];
  blockColumns?: number[];
  blockEndPages: number[];
  blockLefts?: number[];
  blockPages: number[];
  blockSectionIndices?: number[];
  blockTops: number[];
  blockWidths?: number[];
  breaksByKey: Map<string, PageBreakEntry>;
  collapsedMargins: number[];
  flowFlags: number[];
  geometryChanged: boolean;
  hasMultiColumn?: boolean;
  heights: number[];
  keys: string[];
  metrics: ResolvedPageMetrics;
  pageCount: number;
  pages: PageLayoutPage[];
  placedInsertionPages?: Map<string, number>;
  prevMarginBottoms?: number[];
  settings?: PageSettings;
  trailingPaddings: number[];
  work: {
    blocksVisited: number;
    breaksWritten: number;
    copiedSuffix: number;
  };
};

export type IncrementalPageBreakOptions = Readonly<{
  budget?: PageInsertionBudget;
  /**
   * When true, caller guarantees all blocks strictly before the earliest dirty
   * index kept identical keys and flow flags, avoiding an O(start) prefix scan.
   */
  trustedPrefix?: boolean;
}>;

export type TableRowCellSpan = Readonly<{
  colSpan?: number;
  rowSpan?: number;
}>;

export type TableRowBreakEntry = Readonly<{
  gapHeight: number;
  repeatHeaderCount: number;
}>;

export type TableBreakSliceInput = Readonly<{
  basePageIndex?: number;
  basePageTop?: number;
  blockTop: number;
  firstRowOffset: number;
  /** Optional per-page body bottom in document-relative px (honoring footnotes). */
  getPageBodyBottom?: (pageIndex: number) => number;
  groupStartRow: readonly number[];
  pinnedHeaderRowCount?: number;
  rowHeights: readonly number[];
  rowKeys: ReadonlyArray<string | null>;
}>;

export type TableBreakSliceResult = Readonly<{
  addedHeight: number;
  breaks: Map<string, TableRowBreakEntry>;
  effectivePinnedHeaderRows: number;
  repeatedHeaderHeight: number;
}>;

export type NormalizedPageInsertionBudget = Readonly<{
  footnoteGapPx: number;
  footnoteSeparatorHeightPx: number;
  maxFootnoteRatio: number;
  minBodyHeightPx: number;
}>;

/** Default per-page footnote insertion reservation budget constants. */
export const DEFAULT_PAGE_INSERTION_BUDGET: NormalizedPageInsertionBudget =
  Object.freeze({
    footnoteGapPx: 4,
    footnoteSeparatorHeightPx: 12,
    maxFootnoteRatio: 0.65,
    minBodyHeightPx: 72,
  });

const clampFinite = (
  value: number | undefined,
  fallback: number,
  min: number,
  max: number
): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;

  return Math.min(max, Math.max(min, value));
};

export const normalizePageInsertionBudget = (
  budget?: PageInsertionBudget
): NormalizedPageInsertionBudget => {
  if (!budget) return DEFAULT_PAGE_INSERTION_BUDGET;

  return {
    footnoteGapPx: clampFinite(
      budget.footnoteGapPx,
      DEFAULT_PAGE_INSERTION_BUDGET.footnoteGapPx,
      0,
      100
    ),
    footnoteSeparatorHeightPx: clampFinite(
      budget.footnoteSeparatorHeightPx,
      DEFAULT_PAGE_INSERTION_BUDGET.footnoteSeparatorHeightPx,
      0,
      100
    ),
    maxFootnoteRatio: clampFinite(
      budget.maxFootnoteRatio,
      DEFAULT_PAGE_INSERTION_BUDGET.maxFootnoteRatio,
      0.05,
      0.85
    ),
    minBodyHeightPx: clampFinite(
      budget.minBodyHeightPx,
      DEFAULT_PAGE_INSERTION_BUDGET.minBodyHeightPx,
      16,
      400
    ),
  };
};

export const blockFlowFlags = (
  item: Pick<
    PageFlowBlock,
    | 'columnBreakBefore'
    | 'columnSpan'
    | 'keepLinesTogether'
    | 'keepWithNext'
    | 'pageBreakBefore'
    | 'splittable'
  >
): number =>
  (item.pageBreakBefore ? FLOW_PAGE_BREAK_BEFORE : 0) |
  (item.keepWithNext ? FLOW_KEEP_WITH_NEXT : 0) |
  (item.keepLinesTogether ? FLOW_KEEP_LINES_TOGETHER : 0) |
  (item.splittable ? FLOW_SPLITTABLE : 0) |
  (item.columnBreakBefore ? FLOW_COLUMN_BREAK_BEFORE : 0) |
  (item.columnSpan === 'all' ? FLOW_COLUMN_SPAN_ALL : 0);

export const flowHintsFromFlags = (
  flags: number
): Pick<
  PageFlowBlock,
  | 'columnBreakBefore'
  | 'columnSpan'
  | 'keepLinesTogether'
  | 'keepWithNext'
  | 'pageBreakBefore'
  | 'splittable'
> => ({
  ...(flags & FLOW_PAGE_BREAK_BEFORE ? { pageBreakBefore: true } : {}),
  ...(flags & FLOW_KEEP_WITH_NEXT ? { keepWithNext: true } : {}),
  ...(flags & FLOW_KEEP_LINES_TOGETHER ? { keepLinesTogether: true } : {}),
  ...(flags & FLOW_SPLITTABLE ? { splittable: true } : {}),
  ...(flags & FLOW_COLUMN_BREAK_BEFORE ? { columnBreakBefore: true } : {}),
  ...(flags & FLOW_COLUMN_SPAN_ALL ? { columnSpan: 'all' } : {}),
});

/**
 * Exact closed-form inverse of CSS 2.1 §8.3.1 vertical margin collapsing:
 * returns `marginTop` such that `collapseVerticalMargins(prevMarginBottom, marginTop) === desiredGap`.
 */
export const solveAppliedMarginTop = (
  prevMarginBottom: number,
  desiredGap: number
): number => {
  const b = Number.isFinite(prevMarginBottom) ? prevMarginBottom : 0;

  if (b >= 0) {
    return desiredGap >= b ? desiredGap : desiredGap - b;
  }

  return desiredGap <= b ? desiredGap : desiredGap - b;
};

export const hasActiveFootnotes = (
  items: readonly PageFlowBlock[]
): boolean => {
  for (const item of items) {
    if (item.footnotes && item.footnotes.length > 0) return true;
  }

  return false;
};
