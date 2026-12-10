import {
  addPlacedFootnote,
  clonePageInsertions,
  createEmptyPageInsertions,
  type MutablePageInsertions,
  type PendingFootnoteDeferral,
  remainingFootnoteBudget,
} from './column-placement.internal';
import type {
  PageFlowBlock,
  PageFlowFootnote,
  PageLayoutPage,
  PageRect,
} from './index';
import type { ResolvedPageMetrics } from './metrics.internal';
import {
  blockFlowFlags,
  EPSILON,
  type NormalizedPageInsertionBudget,
  type PageBreakEntry,
  type PageSliceState,
  solveAppliedMarginTop,
} from './slice-types.internal';

export type DistributionSnapshot = Readonly<{
  blockEndPagesSnapshot: Map<number, number>;
  blockPagesSnapshot: Map<number, number>;
  blockTopsSnapshot: Map<number, number>;
  breaksSnapshot: Map<string, PageBreakEntry | undefined>;
  cursorY: number;
  domFlowBottom: number;
  footnoteDeferralQueue: readonly PendingFootnoteDeferral[];
  pageIndex: number;
  pageInsertions: MutablePageInsertions;
  pageSectionIndex: number;
  pagesLength: number;
  placedInsertionPagesAdded: string[];
  reservedFootnoteIdsAdded: string[];
  sectionIndex: number;
  sectionPageIndex: number;
  startBlockIndex: number;
}>;

export type MultiColumnResumeConfig = Readonly<{
  deltaLen: number;
  maxDirty: number;
  prev: PageSliceState;
  startIndex: number;
  startPage: number;
}>;

export type PlacementBuffers = Readonly<{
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
  heights: number[];
  keys: string[];
  pageInsertions: MutablePageInsertions[];
  pages: PageLayoutPage[];
  prevMarginBottoms?: number[];
  trailingPaddings: number[];
}>;

export const createPlacementBuffers = (
  count: number,
  hasMultiColumn: boolean,
  hasSections: boolean
): PlacementBuffers => ({
  blockBands: hasMultiColumn ? new Array<number>(count) : undefined,
  blockColumns: hasMultiColumn ? new Array<number>(count) : undefined,
  blockEndPages: new Array<number>(count),
  blockLefts: hasMultiColumn ? new Array<number>(count) : undefined,
  blockPages: new Array<number>(count),
  blockSectionIndices:
    hasSections || hasMultiColumn ? new Array<number>(count) : undefined,
  blockTops: new Array<number>(count),
  blockWidths: hasMultiColumn ? new Array<number>(count) : undefined,
  breaksByKey: new Map<string, PageBreakEntry>(),
  collapsedMargins: new Array<number>(count),
  flowFlags: new Array<number>(count),
  heights: new Array<number>(count),
  keys: new Array<string>(count),
  pageInsertions: [],
  pages: [],
  prevMarginBottoms: hasMultiColumn ? new Array<number>(count) : undefined,
  trailingPaddings: new Array<number>(count),
});

export const buildDefinitionCitations = (
  items: readonly PageFlowBlock[]
): Map<string, readonly PageFlowFootnote[]> => {
  const definitionCitations = new Map<string, readonly PageFlowFootnote[]>();

  for (const item of items) {
    if (item.footnotes && item.footnotes.length > 0) {
      definitionCitations.set(item.key, item.footnotes);
    }
  }

  return definitionCitations;
};

export const drainDeferredFootnotesOnPage = (
  queue: readonly PendingFootnoteDeferral[],
  page: PageLayoutPage,
  ins: MutablePageInsertions,
  pIdx: number,
  budget: NormalizedPageInsertionBudget,
  markFootnotePlaced: (id: string, pageIndex: number) => void
): PendingFootnoteDeferral[] => {
  if (queue.length === 0) return [];

  const remaining: PendingFootnoteDeferral[] = [];

  for (const deferred of queue) {
    const remBudget = remainingFootnoteBudget(page, ins, budget);
    const overhead =
      ins.footnotes.length === 0
        ? budget.footnoteSeparatorHeightPx
        : budget.footnoteGapPx;

    if (
      overhead + deferred.height <= remBudget + EPSILON ||
      ins.footnotes.length === 0
    ) {
      addPlacedFootnote(
        ins,
        Object.freeze({
          height: deferred.height,
          id: deferred.id,
          originBlockKey: deferred.originBlockKey,
        }),
        budget
      );
      markFootnotePlaced(deferred.id, pIdx);
    } else {
      remaining.push(deferred);
    }
  }

  if (
    ins.footnoteHeight >
    page.contentRect.height -
      Math.min(
        budget.minBodyHeightPx,
        Math.max(1, Math.floor(page.contentRect.height * 0.25))
      ) +
      EPSILON
  ) {
    ins.pageHasBody = true;
  }

  return remaining;
};

export const restoreDistributionSnapshot = (
  snap: DistributionSnapshot,
  buf: PlacementBuffers,
  reservedFootnoteIds: Set<string>,
  placedInsertionPages: Map<string, number>
): void => {
  buf.pages.length = snap.pagesLength;
  buf.pageInsertions.length = snap.pagesLength;
  const restoredPage = buf.pages[snap.pageIndex];

  if (restoredPage && restoredPage.sectionIndex !== snap.pageSectionIndex) {
    buf.pages[snap.pageIndex] = Object.freeze({
      ...restoredPage,
      sectionIndex: snap.pageSectionIndex,
    });
  }
  buf.pageInsertions[snap.pageIndex] = clonePageInsertions(snap.pageInsertions);

  for (const id of snap.reservedFootnoteIdsAdded) {
    reservedFootnoteIds.delete(id);
  }
  for (const id of snap.placedInsertionPagesAdded) {
    placedInsertionPages.delete(id);
  }
  for (const [k, prevEntry] of snap.breaksSnapshot) {
    if (prevEntry === undefined) {
      buf.breaksByKey.delete(k);
    } else {
      buf.breaksByKey.set(k, prevEntry);
    }
  }
  for (const [idx, prevP] of snap.blockPagesSnapshot) {
    buf.blockPages[idx] = prevP;
    buf.blockEndPages[idx] = snap.blockEndPagesSnapshot.get(idx) ?? prevP;
    buf.blockTops[idx] = snap.blockTopsSnapshot.get(idx) ?? 0;
  }
};

export const finalizePageInsertions = (
  page: PageLayoutPage,
  ins: MutablePageInsertions
): PageLayoutPage => {
  if (ins.footnotes.length === 0) return page;

  const contentTop = page.contentRect.top;
  const contentHeight = page.contentRect.height;
  const contentBottom = contentTop + contentHeight;
  const clampedFootnoteHeight = Math.min(contentHeight, ins.footnoteHeight);
  const footnoteTop = Math.max(
    contentTop,
    contentBottom - clampedFootnoteHeight
  );
  const bodyRect: PageRect = Object.freeze({
    height: Math.max(0, footnoteTop - contentTop),
    left: page.contentRect.left,
    top: contentTop,
    width: page.contentRect.width,
  });
  const footnoteRect: PageRect = Object.freeze({
    height: clampedFootnoteHeight,
    left: page.contentRect.left,
    top: footnoteTop,
    width: page.contentRect.width,
  });

  return Object.freeze({
    ...page,
    bodyRect,
    footnoteRect,
    footnotes: Object.freeze(ins.footnotes.slice()),
  });
};

export const copyResumedPrefix = (
  resume: MultiColumnResumeConfig,
  buf: PlacementBuffers
): void => {
  const { prev, startIndex, startPage } = resume;

  for (let p = 0; p < startPage; p += 1) {
    buf.pages.push(prev.pages[p]);
    const ins = createEmptyPageInsertions();

    ins.pageHasBody = true;
    buf.pageInsertions.push(ins);
  }

  for (let i = 0; i < startIndex; i += 1) {
    buf.keys[i] = prev.keys[i];
    buf.heights[i] = prev.heights[i];
    buf.collapsedMargins[i] = prev.collapsedMargins[i];
    buf.flowFlags[i] = prev.flowFlags[i];
    buf.trailingPaddings[i] = prev.trailingPaddings?.[i] ?? 0;
    buf.blockPages[i] = prev.blockPages[i];
    buf.blockEndPages[i] = prev.blockEndPages?.[i] ?? prev.blockPages[i];
    buf.blockTops[i] = prev.blockTops[i];
    if (buf.blockLefts && prev.blockLefts) {
      buf.blockLefts[i] = prev.blockLefts[i];
    }
    if (buf.blockWidths && prev.blockWidths) {
      buf.blockWidths[i] = prev.blockWidths[i];
    }
    if (buf.blockColumns && prev.blockColumns) {
      buf.blockColumns[i] = prev.blockColumns[i];
    }
    if (buf.blockBands && prev.blockBands) {
      buf.blockBands[i] = prev.blockBands[i];
    }
    if (buf.blockSectionIndices && prev.blockSectionIndices) {
      buf.blockSectionIndices[i] = prev.blockSectionIndices[i];
    }
    if (buf.prevMarginBottoms && prev.prevMarginBottoms) {
      buf.prevMarginBottoms[i] = prev.prevMarginBottoms[i];
    }
    const existingBreak = prev.breaksByKey.get(prev.keys[i]);

    if (existingBreak) {
      buf.breaksByKey.set(prev.keys[i], existingBreak);
    }
  }
};

export const tryConvergeResumedSuffix = (
  i: number,
  items: readonly PageFlowBlock[],
  resume: MultiColumnResumeConfig,
  metrics: ResolvedPageMetrics,
  currentPageIndex: number,
  domFlowBottom: number,
  buf: PlacementBuffers
): Readonly<{ copied: number; cursorY: number; pageIndex: number }> | null => {
  const { prev } = resume;
  const prevIdx = i - resume.deltaLen;
  const prevCount = prev.keys.length;

  if (
    prevIdx <= 0 ||
    prevIdx >= prevCount ||
    prev.keys[prevIdx] !== items[i].key ||
    prev.flowFlags[prevIdx] !== blockFlowFlags(items[i]) ||
    prev.blockPages[prevIdx] <=
      (prev.blockEndPages?.[prevIdx - 1] ?? prev.blockPages[prevIdx - 1])
  ) {
    return null;
  }

  const prevStartPage = prev.blockPages[prevIdx];
  const deltaPages = currentPageIndex - prevStartPage;
  const deltaY = deltaPages * metrics.pageStride;

  buf.pages.length = currentPageIndex;
  buf.pageInsertions.length = currentPageIndex;
  for (let p = prevStartPage; p < prev.pages.length; p += 1) {
    const oldP = prev.pages[p];
    const nextIdx = p + deltaPages;

    buf.pages.push(
      Object.freeze({
        ...oldP,
        index: nextIdx,
        sectionPageIndex: nextIdx,
        top: oldP.top + deltaY,
      })
    );
    const ins = createEmptyPageInsertions();

    ins.pageHasBody = true;
    buf.pageInsertions.push(ins);
  }

  const boundaryItem = items[i];
  const boundaryTop = prev.blockTops[prevIdx] + deltaY;
  const boundaryExtra =
    boundaryTop - (domFlowBottom + boundaryItem.collapsedMarginTop);

  if (Math.abs(boundaryExtra) > EPSILON) {
    const appliedMarginTop = solveAppliedMarginTop(
      boundaryItem.prevMarginBottom ?? 0,
      boundaryTop - domFlowBottom
    );

    buf.breaksByKey.set(boundaryItem.key, {
      ...(appliedMarginTop < 0 ? { allowNegative: true } : {}),
      appliedMarginTop,
      extraPush: boundaryExtra,
      index: i,
      key: boundaryItem.key,
      pageIndex: currentPageIndex,
    });
  } else {
    buf.breaksByKey.delete(boundaryItem.key);
  }

  const count = items.length;
  let copied = 0;

  for (let j = i; j < count; j += 1) {
    const pIdx = j - resume.deltaLen;
    const carriedKey = prev.keys[pIdx];

    buf.keys[j] = carriedKey;
    buf.heights[j] = prev.heights[pIdx];
    buf.collapsedMargins[j] = prev.collapsedMargins[pIdx];
    buf.flowFlags[j] = prev.flowFlags[pIdx];
    buf.trailingPaddings[j] = prev.trailingPaddings?.[pIdx] ?? 0;
    buf.blockPages[j] = prev.blockPages[pIdx] + deltaPages;
    buf.blockEndPages[j] =
      (prev.blockEndPages?.[pIdx] ?? prev.blockPages[pIdx]) + deltaPages;
    buf.blockTops[j] = prev.blockTops[pIdx] + deltaY;
    if (buf.blockLefts && prev.blockLefts) {
      buf.blockLefts[j] = prev.blockLefts[pIdx];
    }
    if (buf.blockWidths && prev.blockWidths) {
      buf.blockWidths[j] = prev.blockWidths[pIdx];
    }
    if (buf.blockColumns && prev.blockColumns) {
      buf.blockColumns[j] = prev.blockColumns[pIdx];
    }
    if (buf.blockBands && prev.blockBands) {
      buf.blockBands[j] = prev.blockBands[pIdx];
    }
    if (buf.blockSectionIndices && prev.blockSectionIndices) {
      buf.blockSectionIndices[j] = prev.blockSectionIndices[pIdx];
    }
    if (buf.prevMarginBottoms && prev.prevMarginBottoms) {
      buf.prevMarginBottoms[j] = prev.prevMarginBottoms[pIdx];
    }
    if (j > i) {
      const oldBreak = prev.breaksByKey.get(carriedKey);

      if (oldBreak) {
        buf.breaksByKey.set(carriedKey, {
          ...oldBreak,
          index: j,
          pageIndex: oldBreak.pageIndex + deltaPages,
        });
      }
    }
    copied += 1;
  }

  return {
    copied,
    cursorY: (buf.blockTops[count - 1] ?? 0) + (buf.heights[count - 1] ?? 0),
    pageIndex: buf.pages.length - 1,
  };
};
