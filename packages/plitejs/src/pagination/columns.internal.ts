import type {
  PageColumnFill,
  PageColumns,
  PageLayoutColumn,
  PageLayoutColumnSeparator,
} from './index';

const DEFAULT_PAGE_COLUMN_SPACE_PX = 36;

export type ColumnBalanceBlock = Readonly<{
  collapsedMarginTop?: number;
  columnBreakBefore?: boolean;
  columnSpan?: 'all' | 'none';
  height: number;
  keepWithNext?: boolean;
  key: string;
  splittable?: boolean;
}>;

type ColumnBalanceAssignment = Readonly<{
  bandIndex: number;
  blockIndex: number;
  columnIndex: number;
  key: string;
  left: number;
  top: number;
  width: number;
}>;

export type ColumnBalanceResult = Readonly<{
  assignments: readonly ColumnBalanceAssignment[];
  bandHeight: number;
  columns: readonly PageLayoutColumn[];
  /** Number of input blocks consumed inside `maxColumnHeight` (equals `blocks.length` when all fit). */
  consumedCount: number;
  separatorLines: readonly PageLayoutColumnSeparator[];
}>;

export type ResolvedColumnGeometry = Readonly<{
  columnCount: number;
  columnWidth: number;
  fill: PageColumnFill;
  separator: boolean;
  spacePx: number;
}>;

const EPSILON = 0.5;
const EXACT_EPSILON = 1e-6;

export const resolveColumnGeometry = (
  columns: PageColumns | undefined,
  contentWidth: number
): ResolvedColumnGeometry => {
  const count =
    columns && Number.isSafeInteger(columns.count) && columns.count > 1
      ? Math.min(12, columns.count)
      : 1;
  const spacePx =
    count > 1 &&
    columns?.spacePx !== undefined &&
    Number.isFinite(columns.spacePx) &&
    columns.spacePx >= 0
      ? columns.spacePx
      : count > 1
        ? DEFAULT_PAGE_COLUMN_SPACE_PX
        : 0;
  const safeContentWidth = Math.max(1, contentWidth);
  const effectiveSpace =
    count > 1
      ? Math.min(spacePx, Math.max(0, (safeContentWidth - count) / (count - 1)))
      : 0;
  const columnWidth =
    count > 1
      ? Math.max(1, (safeContentWidth - (count - 1) * effectiveSpace) / count)
      : safeContentWidth;

  return Object.freeze({
    columnCount: count,
    columnWidth,
    fill: columns?.fill ?? 'balance',
    separator: Boolean(columns?.separator),
    spacePx: effectiveSpace,
  });
};

type AtomicGroup = Readonly<{
  breakBefore: boolean;
  endIndex: number;
  height: number;
  leadingMargin: number;
  startIndex: number;
}>;

const groupBandBlocks = (
  blocks: readonly ColumnBalanceBlock[],
  startOffset: number,
  endOffset: number,
  maxGroupHeight?: number
): AtomicGroup[] => {
  const groups: AtomicGroup[] = [];
  let i = startOffset;

  while (i < endOffset) {
    const startIndex = i;
    const first = blocks[i];
    const breakBefore = Boolean(first.columnBreakBefore);
    const leadingMargin = first.collapsedMarginTop ?? 0;
    let curHeight = Math.max(0, first.height);
    let maxBottom = curHeight;
    let endIndex = i;

    while (
      blocks[endIndex]?.keepWithNext &&
      endIndex + 1 < endOffset &&
      !blocks[endIndex + 1]?.columnBreakBefore
    ) {
      const next = blocks[endIndex + 1];
      const nextCur =
        curHeight + (next.collapsedMarginTop ?? 0) + Math.max(0, next.height);
      const nextMaxBottom = Math.max(maxBottom, nextCur);

      if (
        maxGroupHeight !== undefined &&
        nextMaxBottom > maxGroupHeight + EPSILON
      ) {
        break;
      }

      endIndex += 1;
      curHeight = nextCur;
      maxBottom = nextMaxBottom;
    }

    groups.push(
      Object.freeze({
        breakBefore,
        endIndex,
        height: Math.max(0, maxBottom),
        leadingMargin,
        startIndex,
      })
    );
    i = endIndex + 1;
  }

  return groups;
};

/**
 * Pack atomic groups into columns sequentially (`fill: 'auto'`) up to `budget`.
 * Returns the column index assigned to each group, or `null` if more than
 * `columnCount` columns are required (unless `allowOverflow` is true).
 */
const packGroupsWithBudget = (
  groups: readonly AtomicGroup[],
  columnCount: number,
  budget: number,
  allowOverflow: boolean,
  allowFirstOverflow = false
): Readonly<{
  colHeights: number[];
  consumedGroups: number;
  groupCols: number[];
}> | null => {
  const groupCols: number[] = [];
  const colHeights = new Array<number>(columnCount).fill(0);
  let col = 0;
  let colHasContent = false;

  for (let g = 0; g < groups.length; g += 1) {
    const group = groups[g];

    if (group.breakBefore && colHasContent) {
      col += 1;
      colHasContent = false;
      if (col >= columnCount) {
        if (allowOverflow) {
          return { colHeights, consumedGroups: g, groupCols };
        }

        return null;
      }
    }

    const added = colHasContent
      ? group.leadingMargin + group.height
      : group.height;

    if (colHasContent && colHeights[col] + added > budget + EXACT_EPSILON) {
      col += 1;
      colHasContent = false;
      if (col >= columnCount) {
        if (allowOverflow) {
          return { colHeights, consumedGroups: g, groupCols };
        }

        return null;
      }
    }

    const nextAdded = colHasContent
      ? group.leadingMargin + group.height
      : group.height;

    if (!colHasContent && nextAdded > budget + EXACT_EPSILON) {
      if (!allowOverflow) {
        return null;
      }
      if (!(g === 0 && allowFirstOverflow)) {
        return { colHeights, consumedGroups: g, groupCols };
      }
    }

    colHeights[col] = Math.max(0, colHeights[col] + nextAdded);
    colHasContent = true;
    groupCols.push(col);
  }

  return { colHeights, consumedGroups: groups.length, groupCols };
};

/**
 * Exact O(G^2 * C) DP minimax partition for bands containing negative margins
 * (where greedy binary search monotonicity could be violated) or small bands.
 * Tie-breaks strictly left-heavy (maximizing earlier columns first).
 */
const balanceGroupsExactDP = (
  groups: readonly AtomicGroup[],
  columnCount: number
): Readonly<{ colHeights: number[]; groupCols: number[] }> => {
  const n = groups.length;

  if (n === 0) {
    return {
      colHeights: new Array<number>(columnCount).fill(0),
      groupCols: [],
    };
  }

  // Precompute cost of placing groups [i..j] (inclusive) in a single column in O(G^2).
  // Tracks running max bottom so negative margins never shrink a column below an earlier block.
  const segCostMatrix: number[][] = Array.from({ length: n }, () =>
    new Array<number>(n).fill(Number.POSITIVE_INFINITY)
  );

  for (let i = 0; i < n; i += 1) {
    let cur = groups[i].height;
    let maxBottom = cur;

    segCostMatrix[i][i] = maxBottom;
    for (let j = i + 1; j < n; j += 1) {
      if (groups[j].breakBefore) break;
      cur = Math.max(0, cur + groups[j].leadingMargin + groups[j].height);
      if (cur > maxBottom) maxBottom = cur;
      segCostMatrix[i][j] = maxBottom;
    }
  }

  // dp[c][i] = min possible max-column-height to partition groups [0..i-1] into at most c columns.
  const dp: number[][] = Array.from({ length: columnCount + 1 }, () =>
    new Array<number>(n + 1).fill(Number.POSITIVE_INFINITY)
  );
  const splitPrev: number[][] = Array.from({ length: columnCount + 1 }, () =>
    new Array<number>(n + 1).fill(-1)
  );

  for (let c = 0; c <= columnCount; c += 1) {
    dp[c][0] = 0;
  }

  for (let c = 1; c <= columnCount; c += 1) {
    for (let i = 1; i <= n; i += 1) {
      let best = dp[c - 1][i];
      let bestSplit = i;

      for (let j = 0; j < i; j += 1) {
        const prevCost = dp[c - 1][j];

        if (!Number.isFinite(prevCost)) continue;
        const segCost = segCostMatrix[j][i - 1];

        if (!Number.isFinite(segCost)) continue;
        const candidate = Math.max(prevCost, segCost);

        if (
          candidate < best - EXACT_EPSILON ||
          (Math.abs(candidate - best) <= EXACT_EPSILON && j > bestSplit)
        ) {
          best = candidate;
          bestSplit = j;
        }
      }

      dp[c][i] = best;
      splitPrev[c][i] = bestSplit;
    }
  }

  // If forced breaks exceed columnCount, fall back to clamping overflow into last column.
  if (!Number.isFinite(dp[columnCount][n])) {
    const fallback = packGroupsWithBudget(
      groups,
      columnCount,
      Number.POSITIVE_INFINITY,
      false
    );

    if (fallback) {
      return { colHeights: fallback.colHeights, groupCols: fallback.groupCols };
    }

    const groupCols = new Array<number>(n).fill(0);
    const colHeights = new Array<number>(columnCount).fill(0);
    let col = 0;

    for (let g = 0; g < n; g += 1) {
      if (groups[g].breakBefore && g > 0 && col < columnCount - 1) {
        col += 1;
      }
      groupCols[g] = col;
      colHeights[col] = Math.max(
        0,
        colHeights[col] +
          (colHeights[col] > 0 ? groups[g].leadingMargin : 0) +
          groups[g].height
      );
    }

    return { colHeights, groupCols };
  }

  // Canonical left-heavy tie-break using the exact minimax optimal height H*.
  const optimalHeight = dp[columnCount][n];
  let hasNegativeMargin = false;

  for (const g of groups) {
    if (g.leadingMargin < 0) {
      hasNegativeMargin = true;
      break;
    }
  }

  if (!hasNegativeMargin) {
    const greedyAtOpt = packGroupsWithBudget(
      groups,
      columnCount,
      optimalHeight,
      false
    );

    if (greedyAtOpt) {
      return {
        colHeights: greedyAtOpt.colHeights,
        groupCols: greedyAtOpt.groupCols,
      };
    }
  }

  // Reconstruct splits from DP table (for negative margins).
  const ranges: Array<[number, number]> = [];
  let cur = n;

  for (let c = columnCount; c >= 1; c -= 1) {
    const prev = splitPrev[c][cur];

    if (prev < cur) {
      ranges.push([prev, cur - 1]);
    }
    cur = prev;
    if (cur <= 0) break;
  }
  ranges.reverse();

  const groupCols = new Array<number>(n).fill(0);
  const colHeights = new Array<number>(columnCount).fill(0);

  for (let c = 0; c < ranges.length; c += 1) {
    const [start, end] = ranges[c];
    let h = 0;

    for (let g = start; g <= end; g += 1) {
      groupCols[g] = c;
      h = Math.max(
        0,
        h + (g === start ? 0 : groups[g].leadingMargin) + groups[g].height
      );
    }
    colHeights[c] = h;
  }

  return { colHeights, groupCols };
};

/**
 * Minimax-optimal balancer for a single contiguous multi-column band.
 * Uses exact O(G log(sum)) binary search over monotone prefix sums (with left-heavy
 * canonical greedy packing at H*), falling back to exact DP when negative margins exist.
 */
const balanceContiguousGroups = (
  groups: readonly AtomicGroup[],
  columnCount: number,
  maxColumnHeight: number | undefined,
  allowFirstOverflow: boolean
): Readonly<{
  colHeights: number[];
  consumedGroups: number;
  groupCols: number[];
}> => {
  if (groups.length === 0) {
    return {
      colHeights: new Array<number>(columnCount).fill(0),
      consumedGroups: 0,
      groupCols: [],
    };
  }

  // First check whether all groups fit within `maxColumnHeight` (when bounded).
  if (maxColumnHeight !== undefined && Number.isFinite(maxColumnHeight)) {
    const capCheck = packGroupsWithBudget(
      groups,
      columnCount,
      maxColumnHeight + EPSILON,
      true,
      allowFirstOverflow
    );

    if (capCheck && capCheck.consumedGroups < groups.length) {
      // Band overflows this page: fill columns sequentially (`auto`) up to maxColumnHeight.
      // Return 0 when starting mid-page so the caller can defer to a fresh page;
      // guarantee forward progress only at a fresh page top (`allowFirstOverflow`).
      if (capCheck.consumedGroups === 0) {
        if (!allowFirstOverflow) {
          return capCheck;
        }

        return {
          colHeights: [
            groups[0].height,
            ...new Array<number>(Math.max(0, columnCount - 1)).fill(0),
          ],
          consumedGroups: 1,
          groupCols: [0],
        };
      }

      return capCheck;
    }
  }

  let hasNegativeMargin = false;
  let maxSingle = 0;
  let totalSum = 0;

  for (let g = 0; g < groups.length; g += 1) {
    const group = groups[g];

    if (group.leadingMargin < 0) hasNegativeMargin = true;
    if (group.height > maxSingle) maxSingle = group.height;
    totalSum += (g === 0 ? 0 : Math.max(0, group.leadingMargin)) + group.height;
  }

  if (hasNegativeMargin && groups.length <= 256) {
    const exact = balanceGroupsExactDP(groups, columnCount);

    return {
      colHeights: exact.colHeights,
      consumedGroups: groups.length,
      groupCols: exact.groupCols,
    };
  }

  // Check if forced columnBreakBefore exceeds columnCount.
  let forcedBreaks = 0;

  for (let g = 1; g < groups.length; g += 1) {
    if (groups[g].breakBefore) forcedBreaks += 1;
  }
  if (forcedBreaks >= columnCount) {
    const overflowPack = packGroupsWithBudget(
      groups,
      columnCount,
      maxColumnHeight !== undefined ? maxColumnHeight + EPSILON : totalSum + 1,
      true,
      allowFirstOverflow
    );

    if (
      overflowPack &&
      (overflowPack.consumedGroups > 0 || !allowFirstOverflow)
    ) {
      return overflowPack;
    }
  }

  // Binary search on minimax target column height H* in [maxSingle, totalSum].
  let lo = maxSingle;
  let hi = Math.max(maxSingle, totalSum);

  for (let iter = 0; iter < 48 && hi - lo > 1e-4; iter += 1) {
    const mid = (lo + hi) * 0.5;
    const trial = packGroupsWithBudget(groups, columnCount, mid, false);

    if (trial !== null) {
      hi = mid;
    } else {
      lo = mid;
    }
  }

  const optimal =
    packGroupsWithBudget(groups, columnCount, hi + 1e-4, false) ??
    packGroupsWithBudget(groups, columnCount, totalSum + 1, false);

  if (optimal) {
    return optimal;
  }

  const exact = balanceGroupsExactDP(groups, columnCount);

  return {
    colHeights: exact.colHeights,
    consumedGroups: groups.length,
    groupCols: exact.groupCols,
  };
};

/**
 * Compute deterministic multi-column assignments, column rectangles, and
 * vertical separator lines for a contiguous band of blocks (optionally
 * interrupted by `columnSpan: 'all'` blocks and bounded by `maxColumnHeight`).
 */
export const balancePageColumns = (
  blocks: readonly ColumnBalanceBlock[],
  options: Readonly<{
    columns: PageColumns;
    contentWidth: number;
    maxColumnHeight?: number;
    originLeft?: number;
    originTop?: number;
    pageContentHeight?: number;
    pageHasContent?: boolean;
  }>
): ColumnBalanceResult => {
  const geom = resolveColumnGeometry(options.columns, options.contentWidth);
  const originLeft = options.originLeft ?? 0;
  const originTop = options.originTop ?? 0;
  const maxHeight = options.maxColumnHeight;

  const assignments: ColumnBalanceAssignment[] = [];
  const layoutColumns: PageLayoutColumn[] = [];
  const separatorLines: PageLayoutColumnSeparator[] = [];

  let cursorTop = originTop;
  let hasPageContent = Boolean(options.pageHasContent);
  let bandIndex = 0;
  let i = 0;

  while (i < blocks.length) {
    const block = blocks[i];

    // Full-width spanning block (`columnSpan: 'all'`) forms its own single-column band.
    if (block.columnSpan === 'all' || geom.columnCount <= 1) {
      const margin = !hasPageContent ? 0 : (block.collapsedMarginTop ?? 0);
      const blockHeight = Math.max(0, block.height);
      const blockTop = cursorTop + margin;
      const nextBottom = blockTop + blockHeight;
      const overflowsPage =
        maxHeight !== undefined && nextBottom - originTop > maxHeight + EPSILON;

      if (overflowsPage && hasPageContent && !block.splittable) {
        break;
      }

      assignments.push(
        Object.freeze({
          bandIndex,
          blockIndex: i,
          columnIndex: 0,
          key: block.key,
          left: originLeft,
          top: blockTop,
          width: Math.max(1, options.contentWidth),
        })
      );
      cursorTop = Math.max(cursorTop, nextBottom);
      hasPageContent = true;
      bandIndex += 1;
      i += 1;
      if (overflowsPage) {
        break;
      }
      continue;
    }

    // Collect maximal contiguous run of non-spanning blocks.
    let runEnd = i;

    while (runEnd < blocks.length && blocks[runEnd].columnSpan !== 'all') {
      runEnd += 1;
    }

    const remainingHeight =
      maxHeight !== undefined
        ? Math.max(0, maxHeight - (cursorTop - originTop))
        : undefined;

    if (
      remainingHeight !== undefined &&
      hasPageContent &&
      remainingHeight <= EPSILON
    ) {
      break;
    }

    const allowFirstOverflow = !hasPageContent;
    const groups = groupBandBlocks(
      blocks,
      i,
      runEnd,
      options.pageContentHeight ?? maxHeight
    );
    const bandOriginTop = cursorTop;
    const packed =
      geom.fill === 'auto'
        ? (packGroupsWithBudget(
            groups,
            geom.columnCount,
            remainingHeight !== undefined
              ? remainingHeight + EPSILON
              : Number.POSITIVE_INFINITY,
            true,
            allowFirstOverflow
          ) ?? {
            colHeights: new Array<number>(geom.columnCount).fill(0),
            consumedGroups: 0,
            groupCols: [],
          })
        : balanceContiguousGroups(
            groups,
            geom.columnCount,
            remainingHeight,
            allowFirstOverflow
          );

    const effectiveConsumedGroups =
      packed.consumedGroups === 0 && allowFirstOverflow && groups.length > 0
        ? 1
        : packed.consumedGroups;

    if (effectiveConsumedGroups === 0) {
      break;
    }

    const colY = new Array<number>(geom.columnCount).fill(bandOriginTop);
    const colMaxBottom = new Array<number>(geom.columnCount).fill(
      bandOriginTop
    );
    const colHas = new Array<boolean>(geom.columnCount).fill(false);

    let lastConsumedBlock = i - 1;

    for (let g = 0; g < effectiveConsumedGroups; g += 1) {
      const group = groups[g];
      const colIdx = packed.groupCols[g] ?? 0;
      const colLeft = originLeft + colIdx * (geom.columnWidth + geom.spacePx);

      for (let b = group.startIndex; b <= group.endIndex; b += 1) {
        const curBlock = blocks[b];
        const margin = colHas[colIdx] ? (curBlock.collapsedMarginTop ?? 0) : 0;
        const top = colY[colIdx] + margin;
        const height = Math.max(0, curBlock.height);
        const bottom = top + height;

        assignments.push(
          Object.freeze({
            bandIndex,
            blockIndex: b,
            columnIndex: colIdx,
            key: curBlock.key,
            left: colLeft,
            top,
            width: geom.columnWidth,
          })
        );
        colY[colIdx] = bottom;
        if (bottom > colMaxBottom[colIdx]) {
          colMaxBottom[colIdx] = bottom;
        }
        colHas[colIdx] = true;
        lastConsumedBlock = b;
      }
    }

    let maxBandHeight = 0;

    for (let c = 0; c < geom.columnCount; c += 1) {
      const h = Math.max(0, colMaxBottom[c] - bandOriginTop);

      if (h > maxBandHeight) maxBandHeight = h;
      layoutColumns.push(
        Object.freeze({
          bandIndex,
          columnIndex: c,
          rect: Object.freeze({
            height: h,
            left: originLeft + c * (geom.columnWidth + geom.spacePx),
            top: bandOriginTop,
            width: geom.columnWidth,
          }),
        })
      );
    }

    if (geom.separator && maxBandHeight > 0) {
      for (let c = 0; c < geom.columnCount - 1; c += 1) {
        const x =
          originLeft +
          (c + 1) * geom.columnWidth +
          c * geom.spacePx +
          geom.spacePx * 0.5;

        separatorLines.push(
          Object.freeze({
            bandIndex,
            height: maxBandHeight,
            top: bandOriginTop,
            x,
          })
        );
      }
    }

    cursorTop = bandOriginTop + maxBandHeight;
    hasPageContent = true;
    bandIndex += 1;
    i = lastConsumedBlock + 1;

    // If this band overflowed maxHeight mid-run, stop consuming further blocks on this page.
    if (effectiveConsumedGroups < groups.length) {
      break;
    }
  }

  return Object.freeze({
    assignments: Object.freeze(assignments),
    bandHeight: Math.max(0, cursorTop - originTop),
    columns: Object.freeze(layoutColumns),
    consumedCount: i,
    separatorLines: Object.freeze(separatorLines),
  });
};
