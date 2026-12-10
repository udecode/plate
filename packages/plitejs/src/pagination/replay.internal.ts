import {
  getActiveTelemetrySink,
  runTelemetrySyncSpanWithWork,
  TELEMETRY_WORK_COUNTER_INDEX,
} from '../telemetry/internal';
import { TelemetryOp } from '../telemetry/types';
import type { PageFlowBlock, PageSettings } from './index';
import {
  pageContentEnd,
  pageContentStart,
  sameBreakEntry,
  sameMetrics,
  trimUniformTrailingPageCount,
  updateUniformPages,
} from './page-transitions.internal';
import { computePageBreaksInner } from './placement.internal';
import {
  type ResolvedPageMetrics,
  samePageSettings,
  settingsHasMultiColumn,
} from './settings.internal';
import {
  blockFlowFlags,
  EPSILON,
  EXACT_EPSILON,
  FLOW_KEEP_WITH_NEXT,
  hasActiveFootnotes,
  type IncrementalPageBreakOptions,
  type PageBreakEntry,
  type PageSliceState,
} from './slice-types.internal';

type UniformStickyCheckpoint = {
  blockEndPagesSnapshot: Map<number, number>;
  blockPagesSnapshot: Map<number, number>;
  blockTopsSnapshot: Map<number, number>;
  breaksSnapshot: Map<string, PageBreakEntry | undefined>;
  cursorY: number;
  domFlowBottom: number;
  pageHasBody: boolean;
  pageIndex: number;
  startBlockIndex: number;
};

const computeUniformIncremental = (
  prev: PageSliceState,
  items: readonly PageFlowBlock[],
  dirtyIndices: readonly number[],
  metrics: ResolvedPageMetrics,
  settings: PageSettings | undefined,
  options: IncrementalPageBreakOptions | undefined
): PageSliceState => {
  const prevCount = prev.keys.length;
  const nextCount = items.length;
  const deltaLen = nextCount - prevCount;

  let minDirty = nextCount;
  let maxDirty = -1;

  for (const idx of dirtyIndices) {
    if (idx < minDirty) minDirty = idx;
    if (idx > maxDirty) maxDirty = idx;
  }

  if (minDirty >= nextCount) {
    minDirty = Math.max(0, nextCount - 1);
  }
  if (maxDirty < minDirty) {
    maxDirty = minDirty;
  }
  if (deltaLen !== 0) {
    maxDirty = Math.min(nextCount - 1, Math.max(maxDirty, minDirty));
  }

  let start = Math.max(0, Math.min(minDirty, prevCount));

  // Rewind past any keepWithNext sticky-chain head so rollback starts identically
  // to a clean full pass.
  while (start > 0 && (prev.flowFlags[start - 1] & FLOW_KEEP_WITH_NEXT) !== 0) {
    start -= 1;
  }

  if (!options?.trustedPrefix) {
    for (let i = 0; i < start; i += 1) {
      const item = items[i];

      if (
        prev.keys[i] !== item.key ||
        prev.flowFlags[i] !== blockFlowFlags(item) ||
        Math.abs(prev.heights[i] - Math.max(0, item.height)) > EXACT_EPSILON ||
        Math.abs(prev.collapsedMargins[i] - item.collapsedMarginTop) >
          EXACT_EPSILON
      ) {
        start = i;
        while (
          start > 0 &&
          (prev.flowFlags[start - 1] & FLOW_KEEP_WITH_NEXT) !== 0
        ) {
          start -= 1;
        }
        break;
      }
    }
  }

  const inPlace = deltaLen === 0;
  const nextKeys = inPlace ? prev.keys : new Array<string>(nextCount);
  const nextHeights = inPlace ? prev.heights : new Array<number>(nextCount);
  const nextMargins = inPlace
    ? prev.collapsedMargins
    : new Array<number>(nextCount);
  const nextFlowFlags = inPlace ? prev.flowFlags : new Array<number>(nextCount);
  const nextTrailingPaddings =
    inPlace && prev.trailingPaddings
      ? prev.trailingPaddings
      : new Array<number>(nextCount);
  const nextPages = inPlace ? prev.blockPages : new Array<number>(nextCount);
  const nextEndPages =
    inPlace && prev.blockEndPages
      ? prev.blockEndPages
      : new Array<number>(nextCount);
  const nextTops = inPlace ? prev.blockTops : new Array<number>(nextCount);

  if (!inPlace) {
    for (let i = 0; i < start; i += 1) {
      nextKeys[i] = prev.keys[i];
      nextHeights[i] = prev.heights[i];
      nextMargins[i] = prev.collapsedMargins[i];
      nextFlowFlags[i] = prev.flowFlags[i];
      nextTrailingPaddings[i] = prev.trailingPaddings?.[i] ?? 0;
      nextPages[i] = prev.blockPages[i];
      nextEndPages[i] = prev.blockEndPages?.[i] ?? prev.blockPages[i];
      nextTops[i] = prev.blockTops[i];
    }
  }

  let pageIndex = 0;
  let cursorY = pageContentStart(0, metrics);
  let domFlowBottom = cursorY;
  let pageHasBody = false;

  if (start > 0) {
    const prevLast = start - 1;
    const prevTop = prev.blockTops[prevLast] ?? pageContentStart(0, metrics);
    const prevHeight = prev.heights[prevLast] ?? 0;
    const prevTrailing = prev.trailingPaddings?.[prevLast] ?? 0;

    cursorY = prevTop + prevHeight;
    domFlowBottom = cursorY;
    pageIndex = prev.blockPages[prevLast] ?? 0;
    const prevVisualBottom = Math.max(prevTop, cursorY - prevTrailing);

    while (prevVisualBottom > pageContentEnd(pageIndex, metrics) + EPSILON) {
      pageIndex += 1;
    }
    pageHasBody = true;
  }

  const seenNewKeys = new Set<string>();
  const overwrittenOldKeys = new Set<string>();

  let blocksVisited = 0;
  let breaksWritten = 0;
  let geometryChanged = !inPlace;
  let convergedAt = -1;
  let convergedDeltaPages = 0;
  let activeSticky: UniformStickyCheckpoint | null = null;
  let stickyChainBroken = false;

  const allowConstantPageShift = !settings?.differentOddEven;

  const setBreak = (key: string, entry: PageBreakEntry | undefined) => {
    const oldBreak = prev.breaksByKey.get(key);

    if (activeSticky && !activeSticky.breaksSnapshot.has(key)) {
      activeSticky.breaksSnapshot.set(key, oldBreak);
    }
    if (entry) {
      if (!sameBreakEntry(oldBreak, entry)) {
        breaksWritten += 1;
      }
      prev.breaksByKey.set(key, entry);
    } else if (oldBreak) {
      prev.breaksByKey.delete(key);
      breaksWritten += 1;
    }
  };

  for (let i = start; i < nextCount; i += 1) {
    const item = items[i];
    const height = Math.max(0, item.height);
    const { collapsedMarginTop } = item;
    const itemFlags = blockFlowFlags(item);
    const nextTrailing = Math.max(0, item.trailingPadding ?? 0);

    blocksVisited += 1;
    seenNewKeys.add(item.key);
    if (inPlace) {
      const oldKeyAtI = prev.keys[i];

      if (oldKeyAtI && oldKeyAtI !== item.key) {
        overwrittenOldKeys.add(oldKeyAtI);
      }
    }

    if (activeSticky && !activeSticky.blockPagesSnapshot.has(i)) {
      activeSticky.blockPagesSnapshot.set(i, nextPages[i] ?? 0);
      activeSticky.blockEndPagesSnapshot.set(i, nextEndPages[i] ?? 0);
      activeSticky.blockTopsSnapshot.set(i, nextTops[i] ?? 0);
    }

    if (i > 0 && item.pageBreakBefore && pageHasBody) {
      activeSticky = null;
      stickyChainBroken = false;
      pageIndex += 1;
      cursorY = pageContentStart(pageIndex, metrics);
      pageHasBody = false;
    }

    const startOfPage = pageContentStart(pageIndex, metrics);
    const limit = pageContentEnd(pageIndex, metrics);
    const naturalTop =
      i === 0
        ? startOfPage + collapsedMarginTop
        : pageHasBody
          ? cursorY + collapsedMarginTop
          : startOfPage;
    const flowBaseBottom = i === 0 ? startOfPage : domFlowBottom;
    const flowNaturalTop = flowBaseBottom + collapsedMarginTop;

    if (
      item.keepWithNext &&
      !activeSticky &&
      !stickyChainBroken &&
      pageHasBody
    ) {
      activeSticky = {
        blockEndPagesSnapshot: new Map([[i, nextEndPages[i] ?? 0]]),
        blockPagesSnapshot: new Map([[i, nextPages[i] ?? 0]]),
        blockTopsSnapshot: new Map([[i, nextTops[i] ?? 0]]),
        breaksSnapshot: new Map(),
        cursorY,
        domFlowBottom,
        pageHasBody,
        pageIndex,
        startBlockIndex: i,
      };
    }

    const isSplittable = Boolean(item.splittable) && !item.keepLinesTogether;
    const blockOverflows =
      !isSplittable && naturalTop + height > limit + EPSILON;

    if (blockOverflows && pageHasBody) {
      if (activeSticky) {
        const singleOversizedFollower =
          activeSticky.startBlockIndex === i - 1 &&
          (nextHeights[i - 1] ?? 0) + collapsedMarginTop + height >
            metrics.contentHeight + EPSILON;

        if (!singleOversizedFollower) {
          const snap = activeSticky;

          activeSticky = null;
          stickyChainBroken = true;
          for (const [k, oldEntry] of snap.breaksSnapshot) {
            if (oldEntry === undefined) {
              prev.breaksByKey.delete(k);
            } else {
              prev.breaksByKey.set(k, oldEntry);
            }
          }
          for (const [idx, prevP] of snap.blockPagesSnapshot) {
            nextPages[idx] = prevP;
            nextEndPages[idx] = snap.blockEndPagesSnapshot.get(idx) ?? prevP;
            nextTops[idx] = snap.blockTopsSnapshot.get(idx) ?? 0;
          }
          ({ domFlowBottom } = snap);
          pageIndex = snap.pageIndex + 1;
          cursorY = pageContentStart(pageIndex, metrics);
          pageHasBody = false;
          geometryChanged = true;
          i = snap.startBlockIndex - 1;
          continue;
        }
        activeSticky = null;
        stickyChainBroken = false;
      }

      pageIndex += 1;
      const targetTop = pageContentStart(pageIndex, metrics);
      const extraPush = targetTop - flowNaturalTop;

      setBreak(item.key, {
        appliedMarginTop: collapsedMarginTop + extraPush,
        extraPush,
        index: i,
        key: item.key,
        pageIndex,
      });

      const thisPage = pageIndex;
      const thisTop = targetTop;

      cursorY = targetTop + height;
      domFlowBottom = cursorY;
      pageHasBody = true;
      const visualBottom = Math.max(thisTop, cursorY - nextTrailing);

      while (visualBottom > pageContentEnd(pageIndex, metrics) + EPSILON) {
        pageIndex += 1;
      }
      const thisEndPage = Math.max(thisPage, pageIndex);

      if (
        !geometryChanged &&
        (prev.keys[i] !== item.key ||
          Math.abs((prev.heights[i] ?? 0) - height) > 0.25 ||
          Math.abs((prev.blockTops[i] ?? 0) - thisTop) > 0.25 ||
          Math.abs((prev.collapsedMargins[i] ?? 0) - collapsedMarginTop) >
            0.25 ||
          (prev.flowFlags[i] ?? 0) !== itemFlags ||
          (prev.blockPages[i] ?? 0) !== thisPage ||
          (prev.blockEndPages?.[i] ?? thisPage) !== thisEndPage ||
          Math.abs((prev.trailingPaddings?.[i] ?? 0) - nextTrailing) > 0.25)
      ) {
        geometryChanged = true;
      }

      const prevIdx = i - deltaLen;
      const prevPage =
        prevIdx >= 0 && prevIdx < prevCount
          ? (prev.blockPages[prevIdx] ?? 0)
          : -1;
      const deltaPages = thisPage - prevPage;
      const prevOffsetOnPage =
        prevPage >= 0
          ? (prev.blockTops[prevIdx] ?? 0) - pageContentStart(prevPage, metrics)
          : Number.NaN;
      const thisOffsetOnPage = thisTop - pageContentStart(thisPage, metrics);
      const sameFirstPageRegime =
        !settings?.differentFirstPage || (thisPage > 0 && prevPage > 0);
      const pageShiftMatches =
        deltaPages === 0
          ? Math.abs(thisTop - (prev.blockTops[prevIdx] ?? 0)) <= EXACT_EPSILON
          : allowConstantPageShift &&
            sameFirstPageRegime &&
            Math.abs(thisOffsetOnPage - prevOffsetOnPage) <= EXACT_EPSILON;
      const canConverge =
        !activeSticky &&
        !stickyChainBroken &&
        i > maxDirty &&
        prevIdx >= 0 &&
        prevIdx < prevCount &&
        !item.keepWithNext &&
        prev.keys[prevIdx] === item.key &&
        (prev.flowFlags[prevIdx] ?? 0) === itemFlags &&
        pageShiftMatches &&
        Math.abs(height - (prev.heights[prevIdx] ?? 0)) <= EXACT_EPSILON &&
        Math.abs(collapsedMarginTop - (prev.collapsedMargins[prevIdx] ?? 0)) <=
          EXACT_EPSILON &&
        Math.abs(nextTrailing - (prev.trailingPaddings?.[prevIdx] ?? 0)) <=
          EXACT_EPSILON;

      nextKeys[i] = item.key;
      nextHeights[i] = height;
      nextMargins[i] = collapsedMarginTop;
      nextFlowFlags[i] = itemFlags;
      nextTrailingPaddings[i] = nextTrailing;
      nextPages[i] = thisPage;
      nextEndPages[i] = thisEndPage;
      nextTops[i] = thisTop;

      if (!item.keepWithNext) {
        activeSticky = null;
        stickyChainBroken = false;
      }

      if (canConverge) {
        convergedAt = i;
        convergedDeltaPages = deltaPages;
        break;
      }
      continue;
    }

    const assignedTop =
      i === 0
        ? naturalTop
        : !pageHasBody || naturalTop < startOfPage - EPSILON
          ? startOfPage
          : naturalTop;

    if (i > 0 && Math.abs(assignedTop - flowNaturalTop) > EPSILON) {
      const extraPush = assignedTop - flowNaturalTop;

      setBreak(item.key, {
        appliedMarginTop: collapsedMarginTop + extraPush,
        extraPush,
        index: i,
        key: item.key,
        pageIndex,
      });
    } else {
      setBreak(item.key, undefined);
    }

    const thisPage = pageIndex;
    const thisTop = assignedTop;

    cursorY = assignedTop + height;
    domFlowBottom = cursorY;
    pageHasBody = true;
    const visualBottom = Math.max(thisTop, cursorY - nextTrailing);

    while (visualBottom > pageContentEnd(pageIndex, metrics) + EPSILON) {
      pageIndex += 1;
    }
    const thisEndPage = Math.max(thisPage, pageIndex);

    const prevIdx = i - deltaLen;
    const prevPage =
      prevIdx >= 0 && prevIdx < prevCount
        ? (prev.blockPages[prevIdx] ?? 0)
        : -1;
    const deltaPages = thisPage - prevPage;
    const prevOffsetOnPage =
      prevPage >= 0
        ? (prev.blockTops[prevIdx] ?? 0) - pageContentStart(prevPage, metrics)
        : Number.NaN;
    const thisOffsetOnPage = thisTop - pageContentStart(thisPage, metrics);
    const sameFirstPageRegime =
      !settings?.differentFirstPage || (thisPage > 0 && prevPage > 0);
    const pageShiftMatches =
      deltaPages === 0
        ? Math.abs(thisTop - (prev.blockTops[prevIdx] ?? 0)) <= EXACT_EPSILON
        : allowConstantPageShift &&
          sameFirstPageRegime &&
          Math.abs(thisOffsetOnPage - prevOffsetOnPage) <= EXACT_EPSILON;
    const canConverge =
      !activeSticky &&
      !stickyChainBroken &&
      i > maxDirty &&
      prevIdx >= 0 &&
      prevIdx < prevCount &&
      !item.keepWithNext &&
      prev.keys[prevIdx] === item.key &&
      (prev.flowFlags[prevIdx] ?? 0) === itemFlags &&
      pageShiftMatches &&
      Math.abs(height - (prev.heights[prevIdx] ?? 0)) <= EXACT_EPSILON &&
      Math.abs(collapsedMarginTop - (prev.collapsedMargins[prevIdx] ?? 0)) <=
        EXACT_EPSILON &&
      Math.abs(nextTrailing - (prev.trailingPaddings?.[prevIdx] ?? 0)) <=
        EXACT_EPSILON;

    if (
      !geometryChanged &&
      (prev.keys[i] !== item.key ||
        Math.abs((prev.heights[i] ?? 0) - height) > 0.25 ||
        Math.abs((prev.blockTops[i] ?? 0) - thisTop) > 0.25 ||
        Math.abs((prev.collapsedMargins[i] ?? 0) - collapsedMarginTop) > 0.25 ||
        (prev.flowFlags[i] ?? 0) !== itemFlags ||
        (prev.blockPages[i] ?? 0) !== thisPage ||
        (prev.blockEndPages?.[i] ?? thisPage) !== thisEndPage ||
        Math.abs((prev.trailingPaddings?.[i] ?? 0) - nextTrailing) > 0.25)
    ) {
      geometryChanged = true;
    }

    nextKeys[i] = item.key;
    nextHeights[i] = height;
    nextMargins[i] = collapsedMarginTop;
    nextFlowFlags[i] = itemFlags;
    nextTrailingPaddings[i] = nextTrailing;
    nextPages[i] = thisPage;
    nextEndPages[i] = thisEndPage;
    nextTops[i] = thisTop;

    if (!item.keepWithNext) {
      activeSticky = null;
      stickyChainBroken = false;
    }

    if (canConverge) {
      convergedAt = i;
      convergedDeltaPages = deltaPages;
      break;
    }
  }

  if (!inPlace) {
    const oldWindowEnd =
      convergedAt !== -1
        ? Math.min(prevCount, convergedAt - deltaLen)
        : prevCount;

    for (let k = start; k < oldWindowEnd; k += 1) {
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
    const deltaY = convergedDeltaPages * metrics.pageStride;

    if (!inPlace || convergedDeltaPages !== 0) {
      for (let j = convergedAt + 1; j < nextCount; j += 1) {
        const prevIdx = j - deltaLen;
        const carriedKey = prev.keys[prevIdx] ?? '';

        if (!inPlace) {
          nextKeys[j] = carriedKey;
          nextHeights[j] = prev.heights[prevIdx] ?? 0;
          nextMargins[j] = prev.collapsedMargins[prevIdx] ?? 0;
          nextFlowFlags[j] = prev.flowFlags[prevIdx] ?? 0;
          nextTrailingPaddings[j] = prev.trailingPaddings?.[prevIdx] ?? 0;
        } else if (!prev.trailingPaddings) {
          nextTrailingPaddings[j] = 0;
        }
        nextPages[j] = (prev.blockPages[prevIdx] ?? 0) + convergedDeltaPages;
        nextEndPages[j] =
          (prev.blockEndPages?.[prevIdx] ?? prev.blockPages[prevIdx] ?? 0) +
          convergedDeltaPages;
        nextTops[j] = (prev.blockTops[prevIdx] ?? 0) + deltaY;
        copiedSuffix += 1;

        const existingBreak = prev.breaksByKey.get(carriedKey);

        if (
          existingBreak &&
          (existingBreak.index !== j || convergedDeltaPages !== 0)
        ) {
          prev.breaksByKey.set(carriedKey, {
            ...existingBreak,
            index: j,
            pageIndex: existingBreak.pageIndex + convergedDeltaPages,
          });
        }
      }
    }

    const lastIdx = nextCount - 1;
    const lastTop = nextTops[lastIdx] ?? 0;
    const lastBottom = lastTop + (nextHeights[lastIdx] ?? 0);
    const lastAssignedPage = nextPages[lastIdx] ?? 0;
    const lastEndPage = nextEndPages[lastIdx] ?? lastAssignedPage;
    const pageCount = trimUniformTrailingPageCount(
      Math.max(1, lastEndPage + 1),
      lastAssignedPage,
      lastTop,
      lastBottom,
      nextTrailingPaddings[lastIdx] ?? 0,
      nextFlowFlags[lastIdx] ?? 0,
      metrics
    );

    return {
      blockEndPages: nextEndPages,
      blockPages: nextPages,
      blockTops: nextTops,
      breaksByKey: prev.breaksByKey,
      collapsedMargins: nextMargins,
      flowFlags: nextFlowFlags,
      geometryChanged:
        geometryChanged ||
        breaksWritten > 0 ||
        convergedDeltaPages !== 0 ||
        pageCount !== prev.pageCount,
      heights: nextHeights,
      keys: nextKeys,
      metrics,
      pageCount,
      pages: updateUniformPages(prev.pages, pageCount, metrics),
      ...(settings !== undefined ? { settings } : {}),
      trailingPaddings: nextTrailingPaddings,
      work: {
        blocksVisited,
        breaksWritten,
        copiedSuffix,
      },
    };
  }

  const lastIdx = nextCount - 1;
  const lastAssignedPage = nextPages[lastIdx] ?? 0;
  const lastEndPage = Math.max(
    pageIndex,
    nextEndPages[lastIdx] ?? lastAssignedPage
  );
  const pageCount = trimUniformTrailingPageCount(
    Math.max(1, lastEndPage + 1),
    lastAssignedPage,
    nextTops[lastIdx] ?? 0,
    cursorY,
    nextTrailingPaddings[lastIdx] ?? 0,
    nextFlowFlags[lastIdx] ?? 0,
    metrics
  );

  return {
    blockEndPages: nextEndPages,
    blockPages: nextPages,
    blockTops: nextTops,
    breaksByKey: prev.breaksByKey,
    collapsedMargins: nextMargins,
    flowFlags: nextFlowFlags,
    geometryChanged:
      geometryChanged || breaksWritten > 0 || pageCount !== prev.pageCount,
    heights: nextHeights,
    keys: nextKeys,
    metrics,
    pageCount,
    pages: updateUniformPages(prev.pages, pageCount, metrics),
    ...(settings !== undefined ? { settings } : {}),
    trailingPaddings: nextTrailingPaddings,
    work: {
      blocksVisited,
      breaksWritten,
      copiedSuffix,
    },
  };
};

const computeIncrementalPageBreaksInner = (
  prev: PageSliceState | null,
  items: readonly PageFlowBlock[],
  dirtyIndices: readonly number[],
  metrics: ResolvedPageMetrics,
  settings?: PageSettings,
  options?: IncrementalPageBreakOptions
): PageSliceState => {
  const prevCount = prev?.keys.length ?? 0;
  const nextCount = items.length;
  const settingsChanged =
    prev !== null &&
    settings !== undefined &&
    prev.settings !== undefined &&
    !samePageSettings(prev.settings, settings);

  if (
    !prev ||
    prevCount === 0 ||
    nextCount === 0 ||
    !sameMetrics(prev.metrics, metrics) ||
    settingsChanged ||
    dirtyIndices.length === 0
  ) {
    return computePageBreaksInner(items, metrics, settings, options?.budget);
  }

  const hasFootnotes =
    Boolean(prev.placedInsertionPages && prev.placedInsertionPages.size > 0) ||
    hasActiveFootnotes(items);

  // Fast O(dirty) unchanged check (works for all uniform / multi-column / multi-section docs without footnotes).
  if (!hasFootnotes && nextCount === prevCount) {
    let anyDirtyChanged = false;

    for (const idx of dirtyIndices) {
      if (idx < 0 || idx >= nextCount) {
        anyDirtyChanged = true;
        break;
      }
      const item = items[idx];
      const nextH = Math.max(0, item.height);
      const nextFlags = blockFlowFlags(item);
      const nextTrailing = Math.max(0, item.trailingPadding ?? 0);

      if (
        prev.keys[idx] !== item.key ||
        Math.abs((prev.heights[idx] ?? 0) - nextH) > EXACT_EPSILON ||
        Math.abs((prev.collapsedMargins[idx] ?? 0) - item.collapsedMarginTop) >
          EXACT_EPSILON ||
        (prev.flowFlags[idx] ?? 0) !== nextFlags ||
        Math.abs((prev.trailingPaddings?.[idx] ?? 0) - nextTrailing) >
          EXACT_EPSILON ||
        (prev.prevMarginBottoms !== undefined &&
          Math.abs(
            (prev.prevMarginBottoms[idx] ?? 0) - (item.prevMarginBottom ?? 0)
          ) > EXACT_EPSILON)
      ) {
        anyDirtyChanged = true;
        break;
      }
    }

    if (!anyDirtyChanged) {
      prev.geometryChanged = false;
      prev.work = {
        blocksVisited: dirtyIndices.length,
        breaksWritten: 0,
        copiedSuffix: 0,
      };

      return prev;
    }
  }

  const hasSections = Boolean(
    settings?.sections && settings.sections.length > 0
  );
  const isMultiColumn =
    settingsHasMultiColumn(settings) || Boolean(prev.hasMultiColumn);

  // Explicit sections or active footnotes re-run the unified engine directly.
  if (hasSections || hasFootnotes) {
    return computePageBreaksInner(items, metrics, settings, options?.budget);
  }

  if (isMultiColumn) {
    if (!prev.blockColumns || settings?.differentOddEven) {
      return computePageBreaksInner(items, metrics, settings, options?.budget);
    }

    const deltaLen = nextCount - prevCount;
    let minDirty = nextCount;
    let maxDirty = -1;

    for (const idx of dirtyIndices) {
      if (idx < minDirty) minDirty = idx;
      if (idx > maxDirty) maxDirty = idx;
    }
    if (minDirty >= nextCount) minDirty = Math.max(0, nextCount - 1);
    if (maxDirty < minDirty) maxDirty = minDirty;

    let startIndex = Math.max(0, Math.min(minDirty, prevCount - 1));
    let startPage = prev.blockPages[startIndex] ?? 0;

    // Rewind to the first block on `startPage` (and past any straddling block
    // whose end page reaches `startPage`).
    if (startPage > 0) {
      startPage -= 1;
    }
    while (
      startIndex > 0 &&
      (prev.blockEndPages?.[startIndex - 1] ??
        prev.blockPages[startIndex - 1] ??
        0) >= startPage
    ) {
      startIndex -= 1;
      startPage = Math.min(startPage, prev.blockPages[startIndex] ?? 0);
    }

    if (!options?.trustedPrefix) {
      for (let i = 0; i < startIndex; i += 1) {
        const item = items[i];

        if (
          prev.keys[i] !== item.key ||
          prev.flowFlags[i] !== blockFlowFlags(item) ||
          Math.abs(prev.heights[i] - Math.max(0, item.height)) >
            EXACT_EPSILON ||
          Math.abs(prev.collapsedMargins[i] - item.collapsedMarginTop) >
            EXACT_EPSILON
        ) {
          startIndex = i;
          startPage = Math.max(0, (prev.blockPages[i] ?? 0) - 1);
          while (
            startIndex > 0 &&
            (prev.blockEndPages?.[startIndex - 1] ??
              prev.blockPages[startIndex - 1] ??
              0) >= startPage
          ) {
            startIndex -= 1;
            startPage = Math.min(startPage, prev.blockPages[startIndex] ?? 0);
          }
          break;
        }
      }
    }

    return computePageBreaksInner(items, metrics, settings, options?.budget, {
      deltaLen,
      maxDirty,
      prev,
      startIndex,
      startPage,
    });
  }

  return computeUniformIncremental(
    prev,
    items,
    dirtyIndices,
    metrics,
    settings,
    options
  );
};

/**
 * Incrementally recompute page breaks from `prev` starting at the earliest
 * dirty index. Guaranteed identical to `computePageBreaksInner(items, ...)` while
 * keeping single-keystroke unchanged/local edits O(dirty) on 1,000+ page docs.
 */
export const computeIncrementalPageBreaks = (
  prev: PageSliceState | null,
  items: readonly PageFlowBlock[],
  dirtyIndices: readonly number[],
  metrics: ResolvedPageMetrics,
  settings?: PageSettings,
  options?: IncrementalPageBreakOptions
): PageSliceState => {
  const sink = getActiveTelemetrySink();

  if (sink === null) {
    return computeIncrementalPageBreaksInner(
      prev,
      items,
      dirtyIndices,
      metrics,
      settings,
      options
    );
  }

  return runTelemetrySyncSpanWithWork(
    sink,
    TelemetryOp.PaginationIncremental,
    () => {
      const state = computeIncrementalPageBreaksInner(
        prev,
        items,
        dirtyIndices,
        metrics,
        settings,
        options
      );

      sink.countWorkByIndex(
        TELEMETRY_WORK_COUNTER_INDEX.paginationBlocksSliced,
        state.work.blocksVisited
      );

      return state;
    },
    (state) => state.work.blocksVisited
  );
};
