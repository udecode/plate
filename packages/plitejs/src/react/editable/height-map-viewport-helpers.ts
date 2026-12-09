import type { NodeKey } from '../..';
import {
  batchSetHeightMapMeasured,
  createHeightMap,
  createUniformHeightMap,
  type HeightMap,
  type HeightMapEntryInput,
  type HeightMapFoldedInterval,
  type HeightMapViewportRange,
} from '../../layout/height-map';
import { parseCSSPixels } from '../scroll-root';
import type { HeightMapAnchorHost } from '../viewport-bridge';
import { createInitialViewportIndexes } from '../viewport-plan';

export type VirtualizedEditableOptions = Readonly<{
  estimatedBlockSize: number;
  heightHint?: (index: number, key: NodeKey) => number | undefined;
  onViewportRangeChange?: (range: HeightMapViewportRange) => void;
  overscan: number;
}>;

export type ScrollAlign = 'auto' | 'center' | 'end' | 'start';

export type PendingScrollToTarget = {
  align: ScrollAlign;
  attemptsRemaining: number;
  index: number;
  key: NodeKey;
};

export type HeightMapState = Readonly<{
  keys: readonly NodeKey[];
  map: HeightMap;
  margins: ReadonlyMap<NodeKey, BlockVerticalMargins>;
}>;

export type BlockVerticalMargins = Readonly<{
  marginBottom: number;
  marginTop: number;
}>;

export const TOP_LEVEL_NATIVE_SCROLLBAR_DRAG_OVERSCAN = 96;
export const MAX_SCROLL_TO_PATH_CORRECTIONS = 4;
const SCROLLBAR_POINTER_HIT_SLOP = 24;
const MAX_SCROLL_MARGIN_OBSERVED_ANCESTORS = 8;

export const getElementViewportHeight = (
  element: HTMLElement | null,
  fallback: number
) => {
  if (!element) return fallback;
  if (element.clientHeight > 0) return element.clientHeight;

  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  const height = parseCSSPixels(style?.height);

  if (height > 0) return height;

  const maxHeight = parseCSSPixels(style?.maxHeight);

  return maxHeight > 0 ? maxHeight : fallback;
};

export const isVerticalScrollbarPointer = (
  event: PointerEvent,
  element: HTMLElement
) => {
  const rect = element.getBoundingClientRect();
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  const borderLeftWidth = parseCSSPixels(style?.borderLeftWidth);
  const scrollbarWidth = Math.max(0, element.offsetWidth - element.clientWidth);
  const gutterSize = Math.max(scrollbarWidth, SCROLLBAR_POINTER_HIT_SLOP);
  const scrollbarOnLeft =
    element.clientLeft > borderLeftWidth + 1 ||
    (scrollbarWidth === 0 && style?.direction === 'rtl');
  const start = scrollbarOnLeft ? rect.left : rect.right - gutterSize;
  const end = scrollbarOnLeft ? rect.left + gutterSize : rect.right;

  return event.clientX >= start && event.clientX <= end;
};

export const readScrollMargin = (
  scrollElement: HTMLElement | null,
  rootElement: HTMLElement | null,
  useWindowScroll: boolean
) => {
  if (!rootElement) return 0;

  if (useWindowScroll) {
    const view = rootElement.ownerDocument.defaultView;
    const margin =
      rootElement.getBoundingClientRect().top + (view?.scrollY ?? 0);

    return Number.isFinite(margin) && margin > 0 ? margin : 0;
  }

  if (!scrollElement || scrollElement === rootElement) {
    return 0;
  }

  const scrollRect = scrollElement.getBoundingClientRect();
  const rootRect = rootElement.getBoundingClientRect();
  const margin =
    rootRect.top -
    (scrollRect.top + (scrollElement.clientTop || 0)) +
    scrollElement.scrollTop;

  return Number.isFinite(margin) && margin > 0 ? margin : 0;
};

export const observeScrollMarginElements = (
  observer: ResizeObserver,
  rootElement: HTMLElement,
  scrollElement: HTMLElement | null,
  useWindowScroll: boolean
) => {
  const stopElement = useWindowScroll
    ? rootElement.ownerDocument.body
    : scrollElement;

  if (!scrollElement || scrollElement === rootElement) {
    observer.observe(rootElement);
  }
  if (scrollElement && scrollElement !== rootElement) {
    observer.observe(scrollElement);
  }

  let current: HTMLElement | null = rootElement;
  let observed = 0;

  while (
    current &&
    current !== stopElement &&
    observed < MAX_SCROLL_MARGIN_OBSERVED_ANCESTORS
  ) {
    const previous = current.previousElementSibling;

    if (previous) {
      observer.observe(previous);
      observed += 1;
    }

    const parent: HTMLElement | null = current.parentElement;

    if (parent && parent !== stopElement) {
      observer.observe(parent);
      observed += 1;
    }
    current = parent;
  }
};

/**
 * Incrementally reconcile a persistent B-tree `HeightMap` with the latest
 * `topLevelNodeKeys` via common-prefix / common-suffix O(log N + K) splicing so
 * single-block edits never rebuild all N entries.
 */
export const reconcileHeightMapKeys = (
  prevMap: HeightMap,
  prevKeys: readonly NodeKey[],
  nextKeys: readonly NodeKey[],
  defaultBlockHeight: number,
  seedEntry?: (key: NodeKey, index: number) => HeightMapEntryInput
): HeightMap => {
  if (prevKeys === nextKeys) {
    return prevMap.defaultBlockHeight === defaultBlockHeight
      ? prevMap
      : prevMap.setDefaultBlockHeight(defaultBlockHeight);
  }

  let map =
    prevMap.defaultBlockHeight === defaultBlockHeight
      ? prevMap
      : prevMap.setDefaultBlockHeight(defaultBlockHeight);

  if (prevKeys.length === 0) {
    return seedEntry
      ? createHeightMap(
          nextKeys.map((key, index) => seedEntry(key, index)),
          { defaultBlockHeight }
        )
      : createUniformHeightMap(nextKeys, { defaultBlockHeight });
  }

  const prevLen = prevKeys.length;
  const nextLen = nextKeys.length;
  const minLen = Math.min(prevLen, nextLen);

  let prefix = 0;

  while (prefix < minLen && prevKeys[prefix] === nextKeys[prefix]) {
    prefix += 1;
  }

  let suffix = 0;

  while (
    suffix < minLen - prefix &&
    prevKeys[prevLen - 1 - suffix] === nextKeys[nextLen - 1 - suffix]
  ) {
    suffix += 1;
  }

  const deleteCount = prevLen - prefix - suffix;
  const insertCount = nextLen - prefix - suffix;

  if (deleteCount === 0 && insertCount === 0) {
    return map;
  }

  // Carry over measured heights for moved/reordered keys inside the changed window.
  const reusedByKey = new Map<NodeKey, HeightMapEntryInput>();

  if (deleteCount > 0 && insertCount > 0) {
    map.forEachRange(prefix, prefix + deleteCount - 1, (block) => {
      if (block.measured || block.estimatedHeight !== null) {
        reusedByKey.set(block.key, {
          blockHash: block.blockHash,
          collapsedMarginTop: block.collapsedMarginTop,
          estimatedHeight: block.estimatedHeight,
          flowFlags: block.flowFlags,
          height: block.height,
          key: block.key,
          measured: block.measured,
          pageBreakPush: block.pageBreakPush,
        });
      }
    });
  }

  const insertEntries = new Array<HeightMapEntryInput>(insertCount);

  for (let i = 0; i < insertCount; i += 1) {
    const index = prefix + i;
    const key = nextKeys[index];

    insertEntries[i] =
      reusedByKey.get(key) ?? (seedEntry ? seedEntry(key, index) : { key });
  }

  map = map.splice(prefix, deleteCount, insertEntries);

  return map;
};

export const syncObservedRowElements = (
  observer: ResizeObserver | null,
  mountedRows: Map<HTMLElement, NodeKey>,
  observedRows: Set<HTMLElement>,
  pendingMeasurements: Map<HTMLElement, number | null>
) => {
  for (const existing of mountedRows.keys()) {
    if (!existing.isConnected) {
      mountedRows.delete(existing);
      pendingMeasurements.delete(existing);
      if (observedRows.delete(existing)) {
        observer?.unobserve(existing);
      }
    }
  }

  if (!observer) return;

  for (const el of mountedRows.keys()) {
    if (el.isConnected && !observedRows.has(el)) {
      observer.observe(el, { box: 'border-box' });
      observedRows.add(el);
    }
  }
};

export const readEntryBlockSize = (
  entry: ResizeObserverEntry
): number | null => {
  const { borderBoxSize } = entry;
  const box = Array.isArray(borderBoxSize) ? borderBoxSize[0] : borderBoxSize;
  const size =
    box && typeof box === 'object' && 'blockSize' in box
      ? box.blockSize
      : undefined;

  return typeof size === 'number' && Number.isFinite(size) && size > 0
    ? size
    : null;
};

const readElementHeight = (
  el: HTMLElement,
  observedBlockSize: number | null
): number => {
  if (
    observedBlockSize !== null &&
    Number.isFinite(observedBlockSize) &&
    observedBlockSize > 0
  ) {
    return observedBlockSize;
  }

  const rectHeight = el.getBoundingClientRect().height;

  if (Number.isFinite(rectHeight) && rectHeight > 0) {
    return rectHeight;
  }

  return el.offsetHeight > 0 ? el.offsetHeight : 0;
};

const collapseVerticalMargins = (
  prevBottom: number,
  nextTop: number
): number => {
  if (prevBottom >= 0 && nextTop >= 0) {
    return Math.max(prevBottom, nextTop);
  }
  if (prevBottom <= 0 && nextTop <= 0) {
    return Math.min(prevBottom, nextTop);
  }

  return prevBottom + nextTop;
};

const readElementVerticalMargins = (el: HTMLElement): BlockVerticalMargins => {
  const style = el.ownerDocument.defaultView?.getComputedStyle(el);

  if (!style) {
    return { marginBottom: 0, marginTop: 0 };
  }

  const marginTop = Number.parseFloat(style.marginTop);
  const marginBottom = Number.parseFloat(style.marginBottom);

  return {
    marginBottom: Number.isFinite(marginBottom) ? marginBottom : 0,
    marginTop: Number.isFinite(marginTop) ? marginTop : 0,
  };
};

const resolveMeasuredCollapsedMarginTop = ({
  blockMargins,
  el,
  index,
  keys,
  margins,
  mountedByKey,
  rootElement,
}: Readonly<{
  blockMargins: ReadonlyMap<NodeKey, BlockVerticalMargins>;
  el: HTMLElement;
  index: number;
  keys: readonly NodeKey[];
  margins: BlockVerticalMargins;
  mountedByKey: ReadonlyMap<NodeKey, HTMLElement>;
  rootElement: HTMLElement | null;
}>): number => {
  if (index === 0) {
    if (rootElement && el.parentNode === rootElement) {
      const rootRect = rootElement.getBoundingClientRect();
      const curRect = el.getBoundingClientRect();

      if (rootRect.height > 0 && curRect.height > 0) {
        const rootStyle =
          rootElement.ownerDocument.defaultView?.getComputedStyle(rootElement);
        const paddingTop = parseCSSPixels(rootStyle?.paddingTop);
        const contentTop = rootRect.top + rootElement.clientTop + paddingTop;
        const gap = curRect.top - contentTop;

        if (Number.isFinite(gap) && gap > 0.05) {
          return gap;
        }
      }
    }

    return 0;
  }

  const prevKey = keys[index - 1];
  const prevMargins = prevKey ? blockMargins.get(prevKey) : undefined;
  const fallbackCollapsed = prevMargins
    ? collapseVerticalMargins(prevMargins.marginBottom, margins.marginTop)
    : margins.marginTop;
  const prevEl = prevKey ? mountedByKey.get(prevKey) : undefined;

  if (
    prevEl &&
    prevEl.isConnected &&
    prevEl.parentNode === el.parentNode &&
    prevEl.nextElementSibling === el
  ) {
    const prevRect = prevEl.getBoundingClientRect();
    const curRect = el.getBoundingClientRect();

    // Only read DOM rect gaps when the layout engine actually stacked `el` below
    // `prevEl`; unlaid-out/mocked rects at identical `top` would yield `-prevRect.height`.
    if (
      prevRect.height > 0 &&
      curRect.height > 0 &&
      curRect.top > prevRect.top + 0.05
    ) {
      const gap = curRect.top - prevRect.bottom;
      const minExpectedGap = Math.min(0, fallbackCollapsed);

      if (Number.isFinite(gap) && gap >= minExpectedGap - 0.05) {
        return Math.abs(gap) < 0.05 ? 0 : gap;
      }
    }
  }

  return fallbackCollapsed;
};

export const computeFlowSpacerHeight = ({
  blockMargins,
  endIndex,
  heightMap,
  startIndex,
  topLevelNodeKeys,
}: Readonly<{
  blockMargins: ReadonlyMap<NodeKey, BlockVerticalMargins>;
  endIndex: number;
  heightMap: HeightMap;
  startIndex: number;
  topLevelNodeKeys: readonly NodeKey[];
}>): number => {
  const count = topLevelNodeKeys.length;
  const totalHeight = heightMap.totalHeight('flow');
  const prevKey = startIndex > 0 ? topLevelNodeKeys[startIndex - 1] : undefined;
  const nextKey =
    endIndex + 1 < count ? topLevelNodeKeys[endIndex + 1] : undefined;
  const prevMarginBottom = prevKey
    ? (blockMargins.get(prevKey)?.marginBottom ?? 0)
    : 0;
  const nextMarginTop = nextKey
    ? (blockMargins.get(nextKey)?.marginTop ?? 0)
    : 0;
  const rangeStartTop =
    startIndex === 0
      ? 0
      : (heightMap.blockAtIndex(startIndex - 1)?.naturalBottom ?? 0) +
        prevMarginBottom;
  const rangeEndTop =
    endIndex + 1 < count
      ? (heightMap.blockAtIndex(endIndex + 1)?.naturalTop ?? totalHeight) -
        nextMarginTop
      : totalHeight;

  return Math.max(0, rangeEndTop - rangeStartTop);
};

export const resolveMeasuredElementIdentity = (
  el: HTMLElement,
  keys: readonly NodeKey[],
  resolveKeyIndex: (key: NodeKey) => number
): Readonly<{ index: number; key: NodeKey }> | null => {
  const attrKey = (el.getAttribute('data-editor-node-key') ??
    el.getAttribute('data-editor-virtualized-item-key')) as NodeKey | null;
  const index = Number(el.dataset.index);
  const validIndex =
    Number.isInteger(index) && index >= 0 && index < keys.length;

  if (attrKey) {
    if (validIndex && keys[index] === attrKey) {
      return { index, key: attrKey };
    }

    const mappedIndex = resolveKeyIndex(attrKey);

    if (
      mappedIndex >= 0 &&
      mappedIndex < keys.length &&
      keys[mappedIndex] === attrKey
    ) {
      return { index: mappedIndex, key: attrKey };
    }
  }

  if (validIndex) {
    return { index, key: keys[index] };
  }

  return null;
};

export const computeScrollToBlockOffset = ({
  align,
  blockBottom,
  blockHeight,
  blockTop,
  currentHeight,
  currentTop,
}: {
  align: ScrollAlign;
  blockBottom: number;
  blockHeight: number;
  blockTop: number;
  currentHeight: number;
  currentTop: number;
}): number | null => {
  const currentBottom = currentTop + currentHeight;

  if (align === 'start') {
    return Math.max(0, blockTop);
  }
  if (align === 'end') {
    return Math.max(0, blockBottom - currentHeight);
  }
  if (align === 'center') {
    return Math.max(0, blockTop - (currentHeight - blockHeight) / 2);
  }
  if (blockTop < currentTop) {
    return Math.max(0, blockTop);
  }
  if (blockBottom > currentBottom) {
    return Math.max(0, blockBottom - currentHeight);
  }

  return null;
};

export const readScrollOffset = (
  scrollElement: HTMLElement | null,
  rootElement: HTMLElement | null,
  useWindowScroll: boolean
) => {
  if (useWindowScroll) {
    return rootElement?.ownerDocument.defaultView?.scrollY ?? 0;
  }

  return scrollElement?.scrollTop ?? 0;
};

export const writeScrollOffset = (
  scrollElement: HTMLElement | null,
  rootElement: HTMLElement | null,
  useWindowScroll: boolean,
  nextScrollTop: number
) => {
  const clamped = Math.max(0, nextScrollTop);

  if (useWindowScroll) {
    const view = rootElement?.ownerDocument.defaultView;

    if (view) {
      view.scrollTo({ behavior: 'instant' as ScrollBehavior, top: clamped });
    }
    return;
  }

  if (scrollElement) {
    scrollElement.scrollTop = clamped;
  }
};

export type MeasuredBlockUpdate = Readonly<{
  collapsedMarginTop: number;
  height: number;
  index: number;
  key: NodeKey;
}>;

export const readPendingRowMeasurements = ({
  blockMargins,
  entries,
  keys,
  mountedByKey,
  resolveKeyIndex,
  rootElement,
}: Readonly<{
  blockMargins: Map<NodeKey, BlockVerticalMargins>;
  entries: ReadonlyArray<readonly [HTMLElement, number | null]>;
  keys: readonly NodeKey[];
  mountedByKey: Map<NodeKey, HTMLElement>;
  resolveKeyIndex: (key: NodeKey) => number;
  rootElement: HTMLElement | null;
}>): MeasuredBlockUpdate[] => {
  const updates: MeasuredBlockUpdate[] = [];

  for (const [el, observedBlockSize] of entries) {
    if (!el.isConnected) continue;
    const identity = resolveMeasuredElementIdentity(el, keys, resolveKeyIndex);

    if (!identity) continue;

    const measured = readElementHeight(el, observedBlockSize);

    if (measured <= 0) continue;

    const margins = readElementVerticalMargins(el);

    blockMargins.set(identity.key, margins);
    mountedByKey.set(identity.key, el);

    const collapsedMarginTop = resolveMeasuredCollapsedMarginTop({
      blockMargins,
      el,
      index: identity.index,
      keys,
      margins,
      mountedByKey,
      rootElement,
    });

    updates.push({
      collapsedMarginTop,
      height: measured,
      index: identity.index,
      key: identity.key,
    });
  }

  return updates;
};

export const applyMeasuredUpdatesToHeightMap = ({
  caretBlockIndex,
  currentScroll,
  hasActiveScroll,
  map,
  pendingScrollTo,
  scrollMargin,
  updates,
  viewportHeight,
}: Readonly<{
  caretBlockIndex: number | null;
  currentScroll: number;
  hasActiveScroll: boolean;
  map: HeightMap;
  pendingScrollTo: PendingScrollToTarget | null;
  scrollMargin: number;
  updates: readonly MeasuredBlockUpdate[];
  viewportHeight: number;
}>): Readonly<{
  clearPendingScrollTo: boolean;
  nextMap: HeightMap;
  nextScrollOffset: number | null;
}> => {
  const relativeScroll = Math.max(0, currentScroll - scrollMargin);
  let anchorDelta = 0;

  for (const update of updates) {
    const beforeBlock = map.blockAtIndex(update.index);

    if (!beforeBlock || beforeBlock.key !== update.key) continue;
    if (
      beforeBlock.measured &&
      beforeBlock.height === update.height &&
      beforeBlock.collapsedMarginTop === update.collapsedMarginTop
    ) {
      continue;
    }

    if (
      hasActiveScroll &&
      relativeScroll > 0 &&
      beforeBlock.naturalTop < relativeScroll &&
      !(
        update.index === caretBlockIndex &&
        beforeBlock.naturalBottom > relativeScroll
      )
    ) {
      anchorDelta +=
        update.height -
        beforeBlock.height +
        (update.collapsedMarginTop - beforeBlock.collapsedMarginTop);
    }
  }

  const nextMap = batchSetHeightMapMeasured(map, updates);

  if (nextMap === map) {
    let clearPendingScrollTo = false;

    if (pendingScrollTo) {
      const targetBlock = map.blockAtIndex(pendingScrollTo.index);

      if (
        !targetBlock ||
        targetBlock.key !== pendingScrollTo.key ||
        (targetBlock.measured && !targetBlock.folded)
      ) {
        clearPendingScrollTo = true;
      }
    }

    return { clearPendingScrollTo, nextMap, nextScrollOffset: null };
  }

  if (hasActiveScroll && pendingScrollTo) {
    const targetBlock = nextMap.blockAtIndex(pendingScrollTo.index);

    if (!targetBlock || targetBlock.key !== pendingScrollTo.key) {
      return { clearPendingScrollTo: true, nextMap, nextScrollOffset: null };
    }

    const corrected = computeScrollToBlockOffset({
      align: pendingScrollTo.align,
      blockBottom: scrollMargin + targetBlock.naturalBottom,
      blockHeight: targetBlock.height,
      blockTop: scrollMargin + targetBlock.naturalTop,
      currentHeight: viewportHeight,
      currentTop: currentScroll,
    });

    if (corrected !== null && Math.abs(corrected - currentScroll) > 0.5) {
      pendingScrollTo.attemptsRemaining -= 1;

      return {
        clearPendingScrollTo: pendingScrollTo.attemptsRemaining <= 0,
        nextMap,
        nextScrollOffset: corrected,
      };
    }

    return {
      clearPendingScrollTo: targetBlock.measured && !targetBlock.folded,
      nextMap,
      nextScrollOffset: null,
    };
  }

  const nextScrollOffset =
    hasActiveScroll && Math.abs(anchorDelta) > 0.5
      ? Math.max(0, currentScroll + anchorDelta)
      : null;

  return { clearPendingScrollTo: false, nextMap, nextScrollOffset };
};

export const createFlowHeightMapAnchorHost = (
  rootElement: HTMLElement,
  getHeightMap: () => HeightMap,
  listeners: Set<() => void>
): HeightMapAnchorHost => ({
  getBlockRect: (topLevelIndex) => {
    const block = getHeightMap().blockAtIndex(topLevelIndex);

    if (!block) return null;
    if (block.folded && block.height === 0) return null;
    const width =
      rootElement.clientWidth > 0
        ? rootElement.clientWidth
        : rootElement.getBoundingClientRect().width;

    return {
      estimated: !block.measured,
      height: block.height,
      left: 0,
      top: block.naturalTop,
      width,
    };
  },
  getHeightMap,
  mode: 'flow',
  subscribe: (listener) => {
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  },
});

export const computeVisibleViewportSelection = ({
  count,
  effectiveOverscan,
  enabled,
  estimatedBlockSize,
  hasActiveScroll,
  heightMap,
  retainedIndexes,
  scrollMargin,
  scrollOffset,
  viewportHeight,
}: Readonly<{
  count: number;
  effectiveOverscan: number;
  enabled: boolean;
  estimatedBlockSize: number;
  hasActiveScroll: boolean;
  heightMap: HeightMap;
  retainedIndexes: readonly number[];
  scrollMargin: number;
  scrollOffset: number;
  viewportHeight: number;
}>): Readonly<{
  visibleIndexes: number[];
  visibleTopLevelRange: Readonly<{
    endIndex: number;
    startIndex: number;
  }> | null;
}> => {
  if (!enabled || count === 0) {
    return { visibleIndexes: [], visibleTopLevelRange: null };
  }

  const folded = heightMap.foldedIntervals;

  if (!hasActiveScroll) {
    if (folded.length === 0) {
      const initialEnd = Math.min(8, count) - 1;

      return {
        visibleIndexes: createInitialViewportIndexes({
          count,
          retainedIndexes,
        }),
        visibleTopLevelRange:
          initialEnd >= 0 ? { endIndex: initialEnd, startIndex: 0 } : null,
      };
    }

    const set = new Set<number>();
    const visCount = heightMap.visibleCount;
    const limit = Math.min(8, visCount);
    let lastVisRaw = -1;

    for (let v = 0; v < limit; v += 1) {
      const rawIdx = heightMap.visibleIndexToRawIndex(v);

      if (rawIdx >= 0) {
        set.add(rawIdx);
        lastVisRaw = rawIdx;
      }
    }
    for (const iv of folded) {
      if (lastVisRaw === -1 || iv.startIndex <= lastVisRaw) {
        set.add(iv.startIndex);
      } else {
        break;
      }
    }
    for (const idx of retainedIndexes) {
      if (typeof idx !== 'number' || idx < 0 || idx >= count) continue;
      if (!heightMap.isIndexFolded(idx)) {
        set.add(idx);
      } else {
        for (const iv of folded) {
          if (idx >= iv.startIndex && idx <= iv.endIndex) {
            set.add(iv.startIndex);
            break;
          }
        }
      }
    }
    const visibleIndexes = Array.from(set).sort((a, b) => a - b);

    return {
      visibleIndexes,
      visibleTopLevelRange:
        visibleIndexes.length > 0
          ? {
              endIndex: visibleIndexes.at(-1) ?? 0,
              startIndex: visibleIndexes[0],
            }
          : null,
    };
  }

  const startY = Math.max(0, scrollOffset - scrollMargin);
  const endY = startY + Math.max(estimatedBlockSize, viewportHeight);
  const range = heightMap.visibleRange(startY, endY, effectiveOverscan, 'flow');
  const set = new Set<number>();

  if (folded.length === 0) {
    for (let i = range.startIndex; i <= range.endIndex; i += 1) {
      set.add(i);
    }
    for (const idx of retainedIndexes) {
      if (typeof idx === 'number' && idx >= 0 && idx < count) {
        set.add(idx);
      }
    }
  } else {
    // O(visible) iteration jumping over folded intervals while preserving each fold carrier `iv.startIndex`.
    let fi = 0;
    let lo = 0;
    let hi = folded.length;

    while (lo < hi) {
      const mid = (lo + hi) >>> 1;

      if (folded[mid].endIndex < range.startIndex) lo = mid + 1;
      else hi = mid;
    }
    fi = lo;

    let cursor = range.startIndex;

    while (cursor <= range.endIndex) {
      while (fi < folded.length && folded[fi].endIndex < cursor) fi += 1;
      const iv = fi < folded.length ? folded[fi] : undefined;

      if (iv && cursor >= iv.startIndex && cursor <= iv.endIndex) {
        set.add(iv.startIndex);
        cursor = iv.endIndex + 1;
        fi += 1;
        continue;
      }

      const stop =
        iv && iv.startIndex <= range.endIndex
          ? iv.startIndex - 1
          : range.endIndex;

      for (let i = cursor; i <= stop; i += 1) {
        set.add(i);
      }
      cursor = stop + 1;
    }

    for (const idx of retainedIndexes) {
      if (typeof idx !== 'number' || idx < 0 || idx >= count) continue;
      if (!heightMap.isIndexFolded(idx)) {
        set.add(idx);
        continue;
      }
      // Clamp retained index inside a fold to its carrier `iv.startIndex`.
      let rLo = 0;
      let rHi = folded.length;

      while (rLo < rHi) {
        const mid = (rLo + rHi) >>> 1;

        if (folded[mid].endIndex < idx) rLo = mid + 1;
        else rHi = mid;
      }
      if (
        rLo < folded.length &&
        idx >= folded[rLo].startIndex &&
        idx <= folded[rLo].endIndex
      ) {
        set.add(folded[rLo].startIndex);
      }
    }
  }

  return {
    visibleIndexes: Array.from(set).sort((a, b) => a - b),
    visibleTopLevelRange:
      range.endIndex >= range.startIndex
        ? { endIndex: range.endIndex, startIndex: range.startIndex }
        : null,
  };
};

export const pruneDisconnectedRowElements = ({
  mountedByKey,
  mountedRows,
  observedRows,
  observer,
  pendingMeasurements,
}: Readonly<{
  mountedByKey: Map<NodeKey, HTMLElement>;
  mountedRows: Map<HTMLElement, NodeKey>;
  observedRows: Set<HTMLElement>;
  observer: ResizeObserver | null;
  pendingMeasurements: Map<HTMLElement, number | null>;
}>) => {
  for (const [existing, key] of mountedRows) {
    if (!existing.isConnected) {
      mountedRows.delete(existing);
      if (mountedByKey.get(key) === existing) {
        mountedByKey.delete(key);
      }
      pendingMeasurements.delete(existing);
      if (observedRows.delete(existing)) {
        observer?.unobserve(existing);
      }
    }
  }
};

export const computeExcludedFoldRanges = (
  intervals: readonly HeightMapFoldedInterval[]
): Array<{ endIndex: number; startIndex: number }> | undefined => {
  if (intervals.length === 0) return undefined;
  const out: Array<{ endIndex: number; startIndex: number }> = [];

  for (const iv of intervals) {
    // Carrier `iv.startIndex` mounts `<BlockFoldHost>`; continuations `[start+1..end]` must not emit virtualization spacers.
    if (iv.endIndex > iv.startIndex) {
      out.push({ endIndex: iv.endIndex, startIndex: iv.startIndex + 1 });
    }
  }

  return out.length > 0 ? out : undefined;
};
