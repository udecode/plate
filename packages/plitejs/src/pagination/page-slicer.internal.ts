import type {
  PageLayoutPage,
  PageLayoutSnapshot,
  PageMargins,
  PagePreset,
  PageSettings,
} from './index';

export const DEFAULT_PAGE_GAP = 24;

export const DEFAULT_PAGE_SETTINGS: PageSettings = Object.freeze({
  margins: 72,
  preset: 'letter',
});

const PAGE_PRESET_SIZES: Record<
  PagePreset,
  Readonly<{ height: number; width: number }>
> = {
  a4: { height: 1123, width: 794 },
  letter: { height: 1056, width: 816 },
};

export type NormalizedPageMargins = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;

export type ResolvedPageMetrics = Readonly<{
  contentHeight: number;
  contentWidth: number;
  margins: NormalizedPageMargins;
  pageGap: number;
  pageHeight: number;
  pageStride: number;
  pageWidth: number;
}>;

export type SlicerBlockInput = Readonly<{
  collapsedMarginTop: number;
  height: number;
  key: string;
  /** True for tables that split row-by-row from their starting page rather than pushing whole. */
  splittable?: boolean;
}>;

export type PageBreakEntry = Readonly<{
  appliedMarginTop: number;
  extraPush: number;
  index: number;
  key: string;
  pageIndex: number;
}>;

export type PageSliceWork = Readonly<{
  blocksVisited: number;
  breaksWritten: number;
  copiedSuffix: number;
}>;

export type PageSliceState = {
  blockPages: number[];
  blockTops: number[];
  breaksByKey: Map<string, PageBreakEntry>;
  collapsedMargins: number[];
  heights: number[];
  keys: string[];
  metrics: ResolvedPageMetrics;
  pageCount: number;
  work: PageSliceWork;
};

export type TableRowCellSpan = Readonly<{
  colSpan?: number;
  rowSpan?: number;
}>;

const EPSILON = 0.5;
const EXACT_EPSILON = 1e-6;

export const normalizePageMargins = (
  margins: PageMargins
): NormalizedPageMargins =>
  typeof margins === 'number'
    ? {
        bottom: margins,
        left: margins,
        right: margins,
        top: margins,
      }
    : {
        bottom: margins.bottom,
        left: margins.left,
        right: margins.right,
        top: margins.top,
      };

export const resolvePageMetrics = (
  settings: PageSettings,
  pageGap = DEFAULT_PAGE_GAP
): ResolvedPageMetrics => {
  const baseSize = settings.size
    ? { height: settings.size.heightPx, width: settings.size.widthPx }
    : PAGE_PRESET_SIZES[settings.preset];
  const size =
    settings.orientation === 'landscape' && baseSize.height > baseSize.width
      ? { height: baseSize.width, width: baseSize.height }
      : settings.orientation === 'portrait' && baseSize.width > baseSize.height
        ? { height: baseSize.width, width: baseSize.height }
        : baseSize;
  const margins = normalizePageMargins(settings.margins);
  const safeGap =
    Number.isFinite(pageGap) && pageGap >= 0 ? pageGap : DEFAULT_PAGE_GAP;

  return {
    contentHeight: Math.max(1, size.height - margins.top - margins.bottom),
    contentWidth: Math.max(1, size.width - margins.left - margins.right),
    margins,
    pageGap: safeGap,
    pageHeight: size.height,
    pageStride: size.height + safeGap,
    pageWidth: size.width,
  };
};

export const pageTopOffset = (
  pageIndex: number,
  metrics: ResolvedPageMetrics
) => pageIndex * metrics.pageStride;

export const pageContentStart = (
  pageIndex: number,
  metrics: ResolvedPageMetrics
) => pageTopOffset(pageIndex, metrics) + metrics.margins.top;

export const pageContentEnd = (
  pageIndex: number,
  metrics: ResolvedPageMetrics
) => pageContentStart(pageIndex, metrics) + metrics.contentHeight;

export const totalPagedHeight = (
  pageCount: number,
  metrics: ResolvedPageMetrics
) => {
  const count = Math.max(1, pageCount);

  return count * metrics.pageHeight + (count - 1) * metrics.pageGap;
};

const sameBreakEntry = (
  left: PageBreakEntry | undefined,
  right: PageBreakEntry | undefined
) =>
  left !== undefined &&
  right !== undefined &&
  left.pageIndex === right.pageIndex &&
  Math.abs(left.appliedMarginTop - right.appliedMarginTop) <= EXACT_EPSILON;

const sameMetrics = (left: ResolvedPageMetrics, right: ResolvedPageMetrics) =>
  left.pageWidth === right.pageWidth &&
  left.pageHeight === right.pageHeight &&
  left.pageGap === right.pageGap &&
  left.margins.top === right.margins.top &&
  left.margins.right === right.margins.right &&
  left.margins.bottom === right.margins.bottom &&
  left.margins.left === right.margins.left;

/**
 * Compute full page assignments and inter-block breaks for a flat sequence of
 * top-level blocks. Oversized indivisible blocks remain at the start of their
 * page, advance `pageIndex` across every page they span, and force the next
 * block onto `pageContentStart` if it would otherwise land in a bottom margin,
 * inter-page gutter, or next-page header band.
 */
export const computePageBreaks = (
  items: readonly SlicerBlockInput[],
  metrics: ResolvedPageMetrics
): PageSliceState => {
  const count = items.length;
  const keys = new Array<string>(count);
  const heights = new Array<number>(count);
  const collapsedMargins = new Array<number>(count);
  const blockPages = new Array<number>(count);
  const blockTops = new Array<number>(count);
  const breaksByKey = new Map<string, PageBreakEntry>();

  let pageIndex = 0;
  let cursorY = pageContentStart(0, metrics);

  for (let i = 0; i < count; i++) {
    const item = items[i];

    if (!item) continue;
    const height = Math.max(0, item.height);
    const { collapsedMarginTop } = item;

    keys[i] = item.key;
    heights[i] = height;
    collapsedMargins[i] = collapsedMarginTop;

    const naturalTop = cursorY + collapsedMarginTop;
    const startOfPage = pageContentStart(pageIndex, metrics);
    const limit = pageContentEnd(pageIndex, metrics);

    if (i > 0 && naturalTop < startOfPage - EPSILON) {
      // Previous oversized block ended inside the bottom margin, inter-page
      // gutter, or header band; push this block cleanly to content start.
      const extraPush = startOfPage - naturalTop;

      breaksByKey.set(item.key, {
        appliedMarginTop: collapsedMarginTop + extraPush,
        extraPush,
        index: i,
        key: item.key,
        pageIndex,
      });
      blockPages[i] = pageIndex;
      blockTops[i] = startOfPage;
      cursorY = startOfPage + height;
    } else if (
      i > 0 &&
      !item.splittable &&
      naturalTop + height > limit + EPSILON &&
      naturalTop > startOfPage + EPSILON
    ) {
      pageIndex += 1;
      const targetTop = pageContentStart(pageIndex, metrics);
      const extraPush = targetTop - naturalTop;

      breaksByKey.set(item.key, {
        appliedMarginTop: collapsedMarginTop + extraPush,
        extraPush,
        index: i,
        key: item.key,
        pageIndex,
      });
      blockPages[i] = pageIndex;
      blockTops[i] = targetTop;
      cursorY = targetTop + height;
    } else {
      blockPages[i] = pageIndex;
      blockTops[i] = naturalTop;
      cursorY = naturalTop + height;
    }

    while (cursorY > pageContentEnd(pageIndex, metrics) + EPSILON) {
      pageIndex += 1;
    }
  }

  const lastBlockPage =
    count === 0 ? 0 : Math.max(pageIndex, blockPages[count - 1] ?? 0);
  // If the final block was oversized and ended cleanly inside a bottom margin
  // without a following block, keep only pages that actually contain content.
  let pageCount = Math.max(1, lastBlockPage + 1);

  if (count > 0 && cursorY <= pageTopOffset(pageCount - 1, metrics) + EPSILON) {
    pageCount = Math.max(1, pageCount - 1);
  }

  return {
    blockPages,
    blockTops,
    breaksByKey,
    collapsedMargins,
    heights,
    keys,
    metrics,
    pageCount,
    work: {
      blocksVisited: count,
      breaksWritten: breaksByKey.size,
      copiedSuffix: 0,
    },
  };
};

/**
 * Incrementally update an existing `PageSliceState` for a sorted list of dirty
 * indices. Reuses `prev` in place when lengths match (zero linear suffix copy)
 * and converges by shifted index matched on stable `NodeKey` when blocks are
 * inserted, split, merged, or deleted.
 */
export const computeIncrementalPageBreaks = (
  prev: PageSliceState | null,
  items: readonly SlicerBlockInput[],
  dirtyIndices: readonly number[],
  metrics: ResolvedPageMetrics
): PageSliceState => {
  if (
    !prev ||
    !sameMetrics(prev.metrics, metrics) ||
    dirtyIndices.length === 0
  ) {
    return computePageBreaks(items, metrics);
  }

  const nextCount = items.length;
  const prevCount = prev.keys.length;

  if (nextCount === 0) {
    return {
      blockPages: [],
      blockTops: [],
      breaksByKey: new Map(),
      collapsedMargins: [],
      heights: [],
      keys: [],
      metrics,
      pageCount: 1,
      work: {
        blocksVisited: 0,
        breaksWritten: prev.breaksByKey.size,
        copiedSuffix: 0,
      },
    };
  }

  // Normalize and clamp dirty indices in ascending order.
  const sortedDirty = Array.from(
    new Set(
      dirtyIndices.map((idx) => Math.max(0, Math.min(idx, nextCount - 1)))
    )
  ).sort((a, b) => a - b);

  const deltaLen = nextCount - prevCount;

  // O(1) unchanged fast path: same length, same keys, and both height and
  // collapsedMarginTop (at dirty index and its next sibling) match `prev`.
  if (deltaLen === 0) {
    let allUnchanged = true;
    let visited = 0;

    for (const idx of sortedDirty) {
      visited += 1;
      const item = items[idx];

      if (!item) continue;
      const nextMargin = item.collapsedMarginTop;
      const prevHeight = prev.heights[idx] ?? 0;
      const prevMargin = prev.collapsedMargins[idx] ?? 0;

      if (
        prev.keys[idx] !== item.key ||
        Math.abs(Math.max(0, item.height) - prevHeight) > EXACT_EPSILON ||
        Math.abs(nextMargin - prevMargin) > EXACT_EPSILON
      ) {
        allUnchanged = false;
        break;
      }

      if (idx + 1 < nextCount) {
        const sibling = items[idx + 1];
        const prevSiblingMargin = prev.collapsedMargins[idx + 1] ?? 0;

        if (
          !sibling ||
          prev.keys[idx + 1] !== sibling.key ||
          Math.abs(sibling.collapsedMarginTop - prevSiblingMargin) >
            EXACT_EPSILON
        ) {
          allUnchanged = false;
          break;
        }
      }
    }

    if (allUnchanged) {
      prev.work = {
        blocksVisited: visited,
        breaksWritten: 0,
        copiedSuffix: 0,
      };
      return prev;
    }
  }

  const start = sortedDirty[0] ?? 0;
  const maxDirty = sortedDirty.at(-1) ?? start;

  if (start > prevCount) {
    return computePageBreaks(items, metrics);
  }

  // Verify prefix integrity up to `start` BEFORE mutating `prev`; if keys before
  // `start` shifted, fall back to a clean full slice from 0.
  for (let i = 0; i < Math.min(start, prevCount); i++) {
    if (prev.keys[i] !== items[i]?.key) {
      return computePageBreaks(items, metrics);
    }
  }

  let breaksWritten = 0;
  let pageIndex = start === 0 ? 0 : (prev.blockPages[start - 1] ?? 0);
  let cursorY =
    start === 0
      ? pageContentStart(0, metrics)
      : (prev.blockTops[start - 1] ?? 0) + (prev.heights[start - 1] ?? 0);

  if (start > 0) {
    while (cursorY > pageContentEnd(pageIndex, metrics) + EPSILON) {
      pageIndex += 1;
    }
  }

  let blocksVisited = 0;
  let convergedAt = -1;

  // For same-length edits, mutate `prev` arrays directly in-place (zero O(N) copy).
  // For length-changing edits, collect the rewritten window then splice only on
  // convergence or grow to `nextCount`.
  const inPlace = deltaLen === 0;
  const nextKeys = inPlace ? prev.keys : new Array<string>(nextCount);
  const nextHeights = inPlace ? prev.heights : new Array<number>(nextCount);
  const nextMargins = inPlace
    ? prev.collapsedMargins
    : new Array<number>(nextCount);
  const nextPages = inPlace ? prev.blockPages : new Array<number>(nextCount);
  const nextTops = inPlace ? prev.blockTops : new Array<number>(nextCount);

  if (!inPlace) {
    for (let i = 0; i < start; i++) {
      nextKeys[i] = prev.keys[i] ?? '';
      nextHeights[i] = prev.heights[i] ?? 0;
      nextMargins[i] = prev.collapsedMargins[i] ?? 0;
      nextPages[i] = prev.blockPages[i] ?? 0;
      nextTops[i] = prev.blockTops[i] ?? 0;
    }
  }

  const overwrittenOldKeys = new Set<string>();
  const seenNewKeys = new Set<string>();

  for (let i = start; i < nextCount; i++) {
    blocksVisited += 1;
    const item = items[i];

    if (!item) continue;
    if (inPlace) {
      const oldKey = prev.keys[i];

      if (oldKey) overwrittenOldKeys.add(oldKey);
    }
    seenNewKeys.add(item.key);
    const height = Math.max(0, item.height);
    const { collapsedMarginTop } = item;
    const naturalTop = cursorY + collapsedMarginTop;
    const startOfPage = pageContentStart(pageIndex, metrics);
    const limit = pageContentEnd(pageIndex, metrics);

    let thisPage = pageIndex;
    let thisTop = naturalTop;
    let newBreak: PageBreakEntry | undefined;

    if (i > 0 && naturalTop < startOfPage - EPSILON) {
      const extraPush = startOfPage - naturalTop;

      newBreak = {
        appliedMarginTop: collapsedMarginTop + extraPush,
        extraPush,
        index: i,
        key: item.key,
        pageIndex,
      };
      thisTop = startOfPage;
      cursorY = startOfPage + height;
    } else if (
      i > 0 &&
      !item.splittable &&
      naturalTop + height > limit + EPSILON &&
      naturalTop > startOfPage + EPSILON
    ) {
      pageIndex += 1;
      const targetTop = pageContentStart(pageIndex, metrics);
      const extraPush = targetTop - naturalTop;

      newBreak = {
        appliedMarginTop: collapsedMarginTop + extraPush,
        extraPush,
        index: i,
        key: item.key,
        pageIndex,
      };
      thisPage = pageIndex;
      thisTop = targetTop;
      cursorY = targetTop + height;
    } else {
      cursorY = naturalTop + height;
    }

    while (cursorY > pageContentEnd(pageIndex, metrics) + EPSILON) {
      pageIndex += 1;
    }

    const oldBreak = prev.breaksByKey.get(item.key);

    if (newBreak) {
      if (!sameBreakEntry(oldBreak, newBreak)) {
        breaksWritten += 1;
      }
      prev.breaksByKey.set(item.key, newBreak);
    } else if (oldBreak) {
      prev.breaksByKey.delete(item.key);
      breaksWritten += 1;
    }

    // Check convergence BEFORE overwriting `prev` slots when in-place.
    const prevIdx = i - deltaLen;
    const canConverge =
      i > maxDirty &&
      prevIdx >= 0 &&
      prevIdx < prevCount &&
      prev.keys[prevIdx] === item.key &&
      thisPage === prev.blockPages[prevIdx] &&
      Math.abs(thisTop - (prev.blockTops[prevIdx] ?? 0)) <= EXACT_EPSILON &&
      Math.abs(height - (prev.heights[prevIdx] ?? 0)) <= EXACT_EPSILON &&
      Math.abs(collapsedMarginTop - (prev.collapsedMargins[prevIdx] ?? 0)) <=
        EXACT_EPSILON;

    nextKeys[i] = item.key;
    nextHeights[i] = height;
    nextMargins[i] = collapsedMarginTop;
    nextPages[i] = thisPage;
    nextTops[i] = thisTop;

    if (canConverge) {
      convergedAt = i;
      break;
    }
  }

  // Prune breaks for keys replaced, split, or deleted in the rewritten window.
  if (!inPlace) {
    const oldWindowEnd =
      convergedAt !== -1
        ? Math.min(prevCount, convergedAt - deltaLen)
        : prevCount;

    for (let k = start; k < oldWindowEnd; k++) {
      const oldKey = prev.keys[k];

      if (oldKey) overwrittenOldKeys.add(oldKey);
    }
  }
  for (const oldKey of overwrittenOldKeys) {
    if (!seenNewKeys.has(oldKey) && prev.breaksByKey.delete(oldKey)) {
      breaksWritten += 1;
    }
  }

  let copiedSuffix = 0;

  if (convergedAt !== -1) {
    if (!inPlace) {
      for (let j = convergedAt + 1; j < nextCount; j++) {
        const prevIdx = j - deltaLen;
        const carriedKey = prev.keys[prevIdx] ?? '';

        nextKeys[j] = carriedKey;
        nextHeights[j] = prev.heights[prevIdx] ?? 0;
        nextMargins[j] = prev.collapsedMargins[prevIdx] ?? 0;
        nextPages[j] = prev.blockPages[prevIdx] ?? 0;
        nextTops[j] = prev.blockTops[prevIdx] ?? 0;
        copiedSuffix += 1;

        const existingBreak = prev.breaksByKey.get(carriedKey);

        if (existingBreak && existingBreak.index !== j) {
          prev.breaksByKey.set(carriedKey, { ...existingBreak, index: j });
        }
      }
    }

    // Recompute pageCount from the final block cleanly in O(1).
    const lastIdx = nextCount - 1;
    const lastBottom = (nextTops[lastIdx] ?? 0) + (nextHeights[lastIdx] ?? 0);
    let finalPage = nextPages[lastIdx] ?? 0;

    while (lastBottom > pageContentEnd(finalPage, metrics) + EPSILON) {
      finalPage += 1;
    }
    let pageCount = Math.max(1, finalPage + 1);

    if (lastBottom <= pageTopOffset(pageCount - 1, metrics) + EPSILON) {
      pageCount = Math.max(1, pageCount - 1);
    }

    return {
      blockPages: nextPages,
      blockTops: nextTops,
      breaksByKey: prev.breaksByKey,
      collapsedMargins: nextMargins,
      heights: nextHeights,
      keys: nextKeys,
      metrics,
      pageCount,
      work: {
        blocksVisited,
        breaksWritten,
        copiedSuffix,
      },
    };
  }

  const lastBlockPage = Math.max(pageIndex, nextPages[nextCount - 1] ?? 0);
  let pageCount = Math.max(1, lastBlockPage + 1);

  if (cursorY <= pageTopOffset(pageCount - 1, metrics) + EPSILON) {
    pageCount = Math.max(1, pageCount - 1);
  }

  return {
    blockPages: nextPages,
    blockTops: nextTops,
    breaksByKey: prev.breaksByKey,
    collapsedMargins: nextMargins,
    heights: nextHeights,
    keys: nextKeys,
    metrics,
    pageCount,
    work: {
      blocksVisited,
      breaksWritten,
      copiedSuffix,
    },
  };
};

/**
 * Given a table's rows (each containing cells with optional `rowSpan` and
 * `colSpan`), return an array `groupStartRow` where `groupStartRow[r]` is the
 * earliest row index whose active `rowSpan` covers row `r`. A page break placed
 * at `groupStartRow[r]` never splits an active `rowSpan` cell across pages.
 */
export const computeTableRowSpanGroups = (
  rows: ReadonlyArray<readonly TableRowCellSpan[]>
): number[] => {
  const rowCount = rows.length;
  const groupStartRow = Array.from({ length: rowCount }, (_, i) => i);
  // Active span per physical column: `{ remaining, startRow }`.
  const activeCols: Array<{ remaining: number; startRow: number } | undefined> =
    [];

  for (let r = 0; r < rowCount; r++) {
    let earliestCovering = r;

    for (const active of activeCols) {
      if (active && active.remaining > 0) {
        earliestCovering = Math.min(earliestCovering, active.startRow);
      }
    }

    const groupStart = groupStartRow[earliestCovering] ?? earliestCovering;

    groupStartRow[r] = groupStart;

    let col = 0;

    for (const cell of rows[r] ?? []) {
      while ((activeCols[col]?.remaining ?? 0) > 0) {
        col += 1;
      }

      const colSpan = Math.max(1, cell.colSpan ?? 1);
      const rowSpan = Math.max(1, cell.rowSpan ?? 1);

      if (rowSpan > 1) {
        for (let offset = 0; offset < colSpan; offset++) {
          activeCols[col + offset] = {
            remaining: rowSpan,
            startRow: groupStart,
          };
        }
      }
      col += colSpan;
    }

    for (const active of activeCols) {
      if (active && active.remaining > 0) {
        active.remaining -= 1;
      }
    }
  }

  return groupStartRow;
};

export const buildPageLayoutSnapshot = (
  pageCount: number,
  settings: PageSettings,
  pageGap = DEFAULT_PAGE_GAP
): PageLayoutSnapshot => {
  const metrics = resolvePageMetrics(settings, pageGap);
  const safeCount = Math.max(1, pageCount);
  const pages: PageLayoutPage[] = Array.from(
    { length: safeCount },
    (_, index) =>
      Object.freeze({
        contentRect: Object.freeze({
          height: metrics.contentHeight,
          left: metrics.margins.left,
          top: metrics.margins.top,
          width: metrics.contentWidth,
        }),
        height: metrics.pageHeight,
        index,
        top: pageTopOffset(index, metrics),
        width: metrics.pageWidth,
      })
  );

  return Object.freeze({
    pageCount: safeCount,
    pageGap: metrics.pageGap,
    pages: Object.freeze(pages),
    settings: Object.freeze({
      margins:
        typeof settings.margins === 'number'
          ? settings.margins
          : Object.freeze({ ...settings.margins }),
      preset: settings.preset,
    }),
  });
};

export const samePageSettings = (
  left: PageSettings,
  right: PageSettings
): boolean => {
  if (left === right) return true;
  if (left.preset !== right.preset) return false;
  if (left.orientation !== right.orientation) return false;
  if (left.differentFirstPage !== right.differentFirstPage) return false;
  if (left.differentOddEven !== right.differentOddEven) return false;
  if (
    left.size?.widthPx !== right.size?.widthPx ||
    left.size?.heightPx !== right.size?.heightPx
  ) {
    return false;
  }
  if (
    left.columns?.count !== right.columns?.count ||
    left.columns?.spacePx !== right.columns?.spacePx ||
    left.columns?.separator !== right.columns?.separator
  ) {
    return false;
  }

  const l = normalizePageMargins(left.margins);
  const r = normalizePageMargins(right.margins);

  if (
    l.top !== r.top ||
    l.right !== r.right ||
    l.bottom !== r.bottom ||
    l.left !== r.left
  ) {
    return false;
  }

  if (
    JSON.stringify(left.headerRoots ?? null) !==
      JSON.stringify(right.headerRoots ?? null) ||
    JSON.stringify(left.footerRoots ?? null) !==
      JSON.stringify(right.footerRoots ?? null) ||
    JSON.stringify(left.sections ?? null) !==
      JSON.stringify(right.sections ?? null)
  ) {
    return false;
  }

  return true;
};

export const samePageLayoutSnapshot = (
  left: PageLayoutSnapshot | null,
  right: PageLayoutSnapshot | null
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;

  return (
    left.pageCount === right.pageCount &&
    left.pageGap === right.pageGap &&
    samePageSettings(left.settings, right.settings)
  );
};
