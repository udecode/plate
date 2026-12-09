import type {
  PageFloatPlacement,
  PageFlowBlock,
  PageFlowFootnote,
  PageInsertionBudget,
  PageLayoutPage,
  PageLineBreak,
  PagePlacedFloat,
  PagePlacedFootnote,
  PageRect,
} from './index';
import type { PageBreakEntry, PageSliceState } from './page-slicer.internal';

export const FLOW_EPSILON = 0.5;

export type NormalizedPageInsertionBudget = Readonly<{
  defaultOrphans: number;
  defaultWidows: number;
  floatGapPx: number;
  footnoteGapPx: number;
  footnoteSeparatorHeightPx: number;
  maxFloatRatio: number;
  maxFootnoteRatio: number;
  minBodyHeightPx: number;
}>;

/** Default per-page insertion and fragmentation budget constants. */
export const DEFAULT_PAGE_INSERTION_BUDGET: NormalizedPageInsertionBudget =
  Object.freeze({
    defaultOrphans: 2,
    defaultWidows: 2,
    floatGapPx: 12,
    footnoteGapPx: 4,
    footnoteSeparatorHeightPx: 12,
    maxFloatRatio: 0.5,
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

export const clampInt = (
  value: number | undefined,
  fallback: number,
  min: number,
  max: number
): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;

  return Math.min(max, Math.max(min, Math.floor(value)));
};

export const normalizePageInsertionBudget = (
  budget?: PageInsertionBudget
): NormalizedPageInsertionBudget => {
  if (!budget) return DEFAULT_PAGE_INSERTION_BUDGET;

  return {
    defaultOrphans: clampInt(
      budget.defaultOrphans,
      DEFAULT_PAGE_INSERTION_BUDGET.defaultOrphans,
      1,
      10
    ),
    defaultWidows: clampInt(
      budget.defaultWidows,
      DEFAULT_PAGE_INSERTION_BUDGET.defaultWidows,
      1,
      10
    ),
    floatGapPx: clampFinite(
      budget.floatGapPx,
      DEFAULT_PAGE_INSERTION_BUDGET.floatGapPx,
      0,
      200
    ),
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
    maxFloatRatio: clampFinite(
      budget.maxFloatRatio,
      DEFAULT_PAGE_INSERTION_BUDGET.maxFloatRatio,
      0.05,
      0.75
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

export const hasFlowBlockExtensions = (
  blocks: readonly PageFlowBlock[]
): boolean => {
  for (const block of blocks) {
    if (
      (block.footnotes && block.footnotes.length > 0) ||
      (block.floats && block.floats.length > 0) ||
      (block.lineBoxes && block.lineBoxes.length >= 2) ||
      block.orphans !== undefined ||
      block.widows !== undefined ||
      block.keepWithNext
    ) {
      return true;
    }
  }

  return false;
};

export type PendingFootnoteSpill = Readonly<{
  id: string;
  lineHeights?: readonly number[];
  minLines: number;
  nextLineIndex: number;
  originBlockKey: string;
  remainingHeight: number;
  splittable: boolean;
}>;

export type PendingFloat = Readonly<{
  clearancePx: number;
  height: number;
  id: string;
  originBlockKey: string;
  placement: PageFloatPlacement;
}>;

export type MutablePageInsertions = {
  bottomFloatHeight: number;
  bottomFloats: PagePlacedFloat[];
  footnoteHeight: number;
  footnotes: PagePlacedFootnote[];
  pageHasBody: boolean;
  topFloatHeight: number;
  topFloats: PagePlacedFloat[];
};

export const createEmptyPageInsertions = (): MutablePageInsertions => ({
  bottomFloatHeight: 0,
  bottomFloats: [],
  footnoteHeight: 0,
  footnotes: [],
  pageHasBody: false,
  topFloatHeight: 0,
  topFloats: [],
});

export const clonePageInsertions = (
  src: MutablePageInsertions
): MutablePageInsertions => ({
  bottomFloatHeight: src.bottomFloatHeight,
  bottomFloats: src.bottomFloats.slice(),
  footnoteHeight: src.footnoteHeight,
  footnotes: src.footnotes.slice(),
  pageHasBody: src.pageHasBody,
  topFloatHeight: src.topFloatHeight,
  topFloats: src.topFloats.slice(),
});

const minBodyForPage = (
  contentHeight: number,
  budget: NormalizedPageInsertionBudget
): number =>
  Math.min(
    budget.minBodyHeightPx,
    Math.max(1, Math.floor(contentHeight * 0.25))
  );

const maxFootnoteBudgetForPage = (
  contentHeight: number,
  budget: NormalizedPageInsertionBudget
): number => {
  const minBody = minBodyForPage(contentHeight, budget);

  return Math.min(
    Math.floor(contentHeight * budget.maxFootnoteRatio),
    Math.max(0, contentHeight - minBody)
  );
};

export const pageBodyStart = (
  page: PageLayoutPage,
  ins: MutablePageInsertions
): number => page.top + page.contentRect.top + ins.topFloatHeight;

export const pageBodyEnd = (
  page: PageLayoutPage,
  ins: MutablePageInsertions
): number =>
  page.top +
  page.contentRect.top +
  page.contentRect.height -
  ins.footnoteHeight -
  ins.bottomFloatHeight;

export const availableFloatBudgetForPage = (
  page: PageLayoutPage,
  ins: MutablePageInsertions,
  budget: NormalizedPageInsertionBudget
): number => {
  const contentHeight = page.contentRect.height;
  const minBody = minBodyForPage(contentHeight, budget);
  const ratioBudget = Math.max(
    0,
    Math.floor(contentHeight * budget.maxFloatRatio) -
      ins.topFloatHeight -
      ins.bottomFloatHeight
  );
  const remainingBody = Math.max(
    0,
    pageBodyEnd(page, ins) - pageBodyStart(page, ins) - minBody
  );

  return Math.min(ratioBudget, remainingBody);
};

export const incrementalFootnoteCost = (
  existingCount: number,
  addedHeights: readonly number[],
  budget: NormalizedPageInsertionBudget
): number => {
  let cost = 0;
  let count = existingCount;

  for (const rawHeight of addedHeights) {
    const h = Math.max(0, rawHeight ?? 0);

    cost +=
      count === 0
        ? budget.footnoteSeparatorHeightPx + h
        : budget.footnoteGapPx + h;
    count += 1;
  }

  return cost;
};

export const remainingFootnoteBudget = (
  page: PageLayoutPage,
  ins: MutablePageInsertions,
  budget: NormalizedPageInsertionBudget
): number => {
  const maxFn = maxFootnoteBudgetForPage(page.contentRect.height, budget);
  const minBody = minBodyForPage(page.contentRect.height, budget);
  const coupledMax = Math.max(
    0,
    page.contentRect.height -
      ins.topFloatHeight -
      ins.bottomFloatHeight -
      minBody
  );

  return Math.max(0, Math.min(maxFn, coupledMax) - ins.footnoteHeight);
};

const addPlacedFootnote = (
  ins: MutablePageInsertions,
  placed: PagePlacedFootnote,
  budget: NormalizedPageInsertionBudget
) => {
  const cost =
    ins.footnotes.length === 0
      ? budget.footnoteSeparatorHeightPx + placed.height
      : budget.footnoteGapPx + placed.height;

  ins.footnotes.push(placed);
  ins.footnoteHeight += cost;
};

export const addPlacedFloat = (
  page: PageLayoutPage,
  ins: MutablePageInsertions,
  fl: PendingFloat,
  budget: NormalizedPageInsertionBudget
) => {
  const gap = Math.max(0, fl.clearancePx || budget.floatGapPx);

  if (fl.placement === 'top') {
    const rect: PageRect = Object.freeze({
      height: fl.height,
      left: page.contentRect.left,
      top: page.contentRect.top + ins.topFloatHeight,
      width: page.contentRect.width,
    });

    ins.topFloats.push(
      Object.freeze({
        height: fl.height,
        id: fl.id,
        originBlockKey: fl.originBlockKey,
        placement: 'top',
        rect,
      })
    );
    ins.topFloatHeight += fl.height + gap;
  } else {
    const rectTop =
      page.contentRect.top +
      page.contentRect.height -
      ins.footnoteHeight -
      ins.bottomFloatHeight -
      fl.height;
    const rect: PageRect = Object.freeze({
      height: fl.height,
      left: page.contentRect.left,
      top: Math.max(page.contentRect.top, rectTop),
      width: page.contentRect.width,
    });

    ins.bottomFloats.push(
      Object.freeze({
        height: fl.height,
        id: fl.id,
        originBlockKey: fl.originBlockKey,
        placement: 'bottom',
        rect,
      })
    );
    ins.bottomFloatHeight += fl.height + gap;
  }
};

export const finalizePageInsertions = (
  page: PageLayoutPage,
  ins: MutablePageInsertions,
  budget: NormalizedPageInsertionBudget
): PageLayoutPage => {
  if (
    ins.footnotes.length === 0 &&
    ins.topFloats.length === 0 &&
    ins.bottomFloats.length === 0
  ) {
    return page;
  }

  const contentTop = page.contentRect.top;
  const contentBottom = contentTop + page.contentRect.height;
  const bodyTop = contentTop + ins.topFloatHeight;
  const bodyBottom = Math.max(
    bodyTop,
    contentBottom - ins.footnoteHeight - ins.bottomFloatHeight
  );
  const bodyRect: PageRect = Object.freeze({
    height: Math.max(0, bodyBottom - bodyTop),
    left: page.contentRect.left,
    top: bodyTop,
    width: page.contentRect.width,
  });

  const footnoteRect: PageRect | undefined =
    ins.footnotes.length > 0
      ? Object.freeze({
          height: ins.footnoteHeight,
          left: page.contentRect.left,
          top: Math.max(contentTop, contentBottom - ins.footnoteHeight),
          width: page.contentRect.width,
        })
      : undefined;

  let bottomCursor = contentBottom - ins.footnoteHeight;
  const finalizedBottomFloats: PagePlacedFloat[] = [];

  for (const bf of ins.bottomFloats) {
    const rectTop = Math.max(contentTop, bottomCursor - bf.height);

    finalizedBottomFloats.push(
      Object.freeze({
        ...bf,
        rect: Object.freeze({
          height: bf.height,
          left: page.contentRect.left,
          top: rectTop,
          width: page.contentRect.width,
        }),
      })
    );
    bottomCursor = rectTop - budget.floatGapPx;
  }

  const floats =
    ins.topFloats.length > 0 || finalizedBottomFloats.length > 0
      ? Object.freeze([...ins.topFloats, ...finalizedBottomFloats])
      : undefined;

  return Object.freeze({
    ...page,
    bodyRect,
    ...(floats ? { floats } : {}),
    ...(footnoteRect ? { footnoteRect } : {}),
    ...(ins.footnotes.length > 0
      ? { footnotes: Object.freeze(ins.footnotes.slice()) }
      : {}),
  });
};

export type DistributionSnapshot = Readonly<{
  blockEndPagesSnapshot: Map<number, number>;
  blockPagesSnapshot: Map<number, number>;
  blockTopsSnapshot: Map<number, number>;
  breaksSnapshot: Map<string, PageBreakEntry | undefined>;
  cursorY: number;
  deferredFloats: readonly PendingFloat[];
  domFlowBottom: number;
  footnoteSpillQueue: readonly PendingFootnoteSpill[];
  lineBreaksLength: number;
  pageIndex: number;
  pageInsertions: MutablePageInsertions;
  pagesLength: number;
  placedFootnoteIdsAdded: string[];
  placedInsertionPagesAdded: string[];
  sectionIndex: number;
  sectionPageIndex: number;
  startBlockIndex: number;
}>;

export type FlowPageSliceResult = PageSliceState & {
  blockEndPages: number[];
  lineBreaks: PageLineBreak[];
  placedInsertionPages: Map<string, number>;
};

export const isFlowPageSliceResult = (
  state: FlowPageSliceResult | PageSliceState
): state is FlowPageSliceResult => 'lineBreaks' in state;

export const expandTransitiveFootnotes = (
  directFootnotes: readonly PageFlowFootnote[] | undefined,
  definitionCitations: ReadonlyMap<string, readonly PageFlowFootnote[]>,
  alreadyPlaced: ReadonlySet<string>,
  originBlockKey: string
): PageFlowFootnote[] => {
  if (!directFootnotes || directFootnotes.length === 0) return [];

  const result: PageFlowFootnote[] = [];
  const seen = new Set<string>(alreadyPlaced);
  const queue: PageFlowFootnote[] = [];

  for (const fn of directFootnotes) {
    if (!fn || seen.has(fn.id)) continue;
    seen.add(fn.id);
    result.push(fn);
    queue.push(fn);
  }

  let head = 0;

  while (head < queue.length) {
    const current = queue[head];

    head += 1;
    const nested = definitionCitations.get(current.id);

    if (!nested) continue;
    for (const child of nested) {
      if (!child || seen.has(child.id) || child.id === originBlockKey) continue;
      seen.add(child.id);
      const inherited: PageFlowFootnote = {
        ...child,
        ...(current.originLineIndex !== undefined
          ? { originLineIndex: current.originLineIndex }
          : {}),
        ...(current.originTop !== undefined
          ? { originTop: current.originTop }
          : {}),
      };

      result.push(inherited);
      queue.push(inherited);
    }
  }

  return result;
};

export const solveAppliedMarginTop = (
  prevMarginBottom: number,
  desiredGap: number
): number => {
  if (prevMarginBottom > 0) {
    return desiredGap >= prevMarginBottom
      ? desiredGap
      : desiredGap - prevMarginBottom;
  }
  if (prevMarginBottom < 0) {
    return desiredGap <= prevMarginBottom
      ? desiredGap
      : desiredGap - prevMarginBottom;
  }

  return desiredGap;
};

export const placeSingleFootnoteOnPage = (
  page: PageLayoutPage,
  ins: MutablePageInsertions,
  fn: PageFlowFootnote,
  originBlockKey: string,
  forceProgress: boolean,
  budget: NormalizedPageInsertionBudget
): PendingFootnoteSpill | null => {
  const remBudget = remainingFootnoteBudget(page, ins, budget);
  const overhead =
    ins.footnotes.length === 0
      ? budget.footnoteSeparatorHeightPx
      : budget.footnoteGapPx;
  const h = Math.max(0, fn.height);

  if (overhead + h <= remBudget + FLOW_EPSILON) {
    addPlacedFootnote(
      ins,
      Object.freeze({
        continuedFromPrev: false,
        continuedOnNext: false,
        height: h,
        id: fn.id,
        originBlockKey,
      }),
      budget
    );

    return null;
  }

  const canSplit =
    fn.splittable !== false &&
    Array.isArray(fn.lineHeights) &&
    fn.lineHeights.length > 1;
  const minLines = clampInt(fn.minLines, 1, 1, 10);

  if (canSplit && fn.lineHeights) {
    const lines = fn.lineHeights;
    let acc = 0;
    let fitLines = 0;

    for (const rawLine of lines) {
      const lh = Math.max(0, rawLine ?? 0);

      if (overhead + acc + lh <= remBudget + FLOW_EPSILON) {
        acc += lh;
        fitLines += 1;
      } else {
        break;
      }
    }

    if (fitLines >= minLines || (forceProgress && ins.footnotes.length === 0)) {
      const take = Math.max(1, fitLines);
      let takenHeight = 0;

      for (let li = 0; li < take; li += 1) {
        takenHeight += Math.max(0, lines[li] ?? 0);
      }

      const totalLines = lines.length;
      const remainingLines = totalLines - take;

      addPlacedFootnote(
        ins,
        Object.freeze({
          continuedFromPrev: false,
          continuedOnNext: remainingLines > 0,
          height: takenHeight,
          id: fn.id,
          lineRange: Object.freeze([0, take] as const),
          originBlockKey,
        }),
        budget
      );

      if (remainingLines > 0) {
        let remH = 0;

        for (let li = take; li < totalLines; li += 1) {
          remH += Math.max(0, lines[li] ?? 0);
        }

        return {
          id: fn.id,
          lineHeights: lines,
          minLines,
          nextLineIndex: take,
          originBlockKey,
          remainingHeight: remH,
          splittable: true,
        };
      }

      return null;
    }
  }

  if (forceProgress && ins.footnotes.length === 0) {
    addPlacedFootnote(
      ins,
      Object.freeze({
        continuedFromPrev: false,
        continuedOnNext: false,
        height: h,
        id: fn.id,
        originBlockKey,
      }),
      budget
    );

    return null;
  }

  return {
    id: fn.id,
    ...(fn.lineHeights ? { lineHeights: fn.lineHeights } : {}),
    minLines,
    nextLineIndex: 0,
    originBlockKey,
    remainingHeight: h,
    splittable: fn.splittable !== false,
  };
};

export const drainPendingInsertionsOnFreshPage = (options: {
  budget: NormalizedPageInsertionBudget;
  deferredFloats: readonly PendingFloat[];
  footnoteSpillQueue: readonly PendingFootnoteSpill[];
  ins: MutablePageInsertions;
  pIdx: number;
  page: PageLayoutPage;
  placedInsertionPages: Map<string, number>;
}): {
  deferredFloats: PendingFloat[];
  footnoteSpillQueue: PendingFootnoteSpill[];
} => {
  const { budget, ins, pIdx, page, placedInsertionPages } = options;
  let nextSpills: PendingFootnoteSpill[] = [];

  if (options.footnoteSpillQueue.length > 0) {
    for (const spill of options.footnoteSpillQueue) {
      const remBudget = remainingFootnoteBudget(page, ins, budget);
      const overhead =
        ins.footnotes.length === 0
          ? budget.footnoteSeparatorHeightPx
          : budget.footnoteGapPx;

      if (overhead + spill.remainingHeight <= remBudget + FLOW_EPSILON) {
        addPlacedFootnote(
          ins,
          Object.freeze({
            continuedFromPrev: spill.nextLineIndex > 0,
            continuedOnNext: false,
            height: spill.remainingHeight,
            id: spill.id,
            ...(spill.lineHeights
              ? {
                  lineRange: Object.freeze([
                    spill.nextLineIndex,
                    spill.lineHeights.length,
                  ] as const),
                }
              : {}),
            originBlockKey: spill.originBlockKey,
          }),
          budget
        );
        if (!placedInsertionPages.has(spill.id)) {
          placedInsertionPages.set(spill.id, pIdx);
        }
        continue;
      }

      if (
        spill.splittable &&
        spill.lineHeights &&
        spill.nextLineIndex < spill.lineHeights.length
      ) {
        const lines = spill.lineHeights;
        let acc = 0;
        let fit = 0;

        for (let li = spill.nextLineIndex; li < lines.length; li += 1) {
          const lh = Math.max(0, lines[li] ?? 0);

          if (overhead + acc + lh <= remBudget + FLOW_EPSILON) {
            acc += lh;
            fit += 1;
          } else {
            break;
          }
        }

        if (fit >= spill.minLines || ins.footnotes.length === 0) {
          const take = Math.max(1, fit);
          let takenHeight = 0;

          for (
            let li = spill.nextLineIndex;
            li < spill.nextLineIndex + take;
            li += 1
          ) {
            takenHeight += Math.max(0, lines[li] ?? 0);
          }
          const nextEnd = spill.nextLineIndex + take;
          const hasMore = nextEnd < lines.length;

          addPlacedFootnote(
            ins,
            Object.freeze({
              continuedFromPrev: spill.nextLineIndex > 0,
              continuedOnNext: hasMore,
              height: takenHeight,
              id: spill.id,
              lineRange: Object.freeze([spill.nextLineIndex, nextEnd] as const),
              originBlockKey: spill.originBlockKey,
            }),
            budget
          );
          if (!placedInsertionPages.has(spill.id)) {
            placedInsertionPages.set(spill.id, pIdx);
          }

          if (hasMore) {
            let remH = 0;

            for (let li = nextEnd; li < lines.length; li += 1) {
              remH += Math.max(0, lines[li] ?? 0);
            }
            nextSpills.push({
              ...spill,
              nextLineIndex: nextEnd,
              remainingHeight: remH,
            });
          }
          continue;
        }
      }

      if (ins.footnotes.length === 0) {
        // Strict progress on an oversized unsplittable footnote on a fresh page.
        addPlacedFootnote(
          ins,
          Object.freeze({
            continuedFromPrev: spill.nextLineIndex > 0,
            continuedOnNext: false,
            height: spill.remainingHeight,
            id: spill.id,
            originBlockKey: spill.originBlockKey,
          }),
          budget
        );
        if (!placedInsertionPages.has(spill.id)) {
          placedInsertionPages.set(spill.id, pIdx);
        }
      } else {
        nextSpills.push(spill);
      }
    }
  } else {
    nextSpills = [];
  }

  const remainingFloats: PendingFloat[] = [];

  if (options.deferredFloats.length > 0) {
    for (const fl of options.deferredFloats) {
      const gap = Math.max(0, fl.clearancePx || budget.floatGapPx);
      const cost = fl.height + gap;
      const avail = availableFloatBudgetForPage(page, ins, budget);

      if (
        cost <= avail + FLOW_EPSILON ||
        (!ins.pageHasBody &&
          ins.footnotes.length === 0 &&
          ins.topFloats.length === 0 &&
          ins.bottomFloats.length === 0)
      ) {
        addPlacedFloat(page, ins, fl, budget);
      } else {
        remainingFloats.push(fl);
      }
    }
  }

  return {
    deferredFloats: remainingFloats,
    footnoteSpillQueue: nextSpills,
  };
};
