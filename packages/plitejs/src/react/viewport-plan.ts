import type { NodeKey, Path, Range } from '..';
import type { MountedTopLevelRange } from './viewport-commands';

type EditableViewportItem = {
  index: number;
  nodeKey: NodeKey;
  size: number;
  start: number;
};

type EditableViewportMissingRange = {
  anchorNodeKey: NodeKey | null;
  boundaryId: string;
  endIndex: number;
  focusNodeKey: NodeKey | null;
  spacerHeight?: number;
  startIndex: number;
};

export type EditableViewportVisibleRange = Readonly<{
  endIndex: number;
  startIndex: number;
}>;

export type EditableViewportPlan = {
  coordinateSpace: 'canvas' | 'flow' | 'paged';
  missingRanges: readonly EditableViewportMissingRange[];
  mountedTopLevelNodeKeys: ReadonlySet<NodeKey>;
  mountedTopLevelRanges: readonly MountedTopLevelRange[];
  scrollToPath: (
    path: Path,
    align?: 'auto' | 'center' | 'end' | 'start'
  ) => boolean;
  totalSize: number;
  items: readonly EditableViewportItem[];
  measureElement?: (element: HTMLElement | null) => void;
  requestMount?: (index: number) => void;
  revealMounted?: (path: Path, align: 'auto') => boolean | void;
  revealRange?: (range: Range) => boolean;
  shownTopLevelNodeKeys?: ReadonlySet<NodeKey>;
  visibleTopLevelRange?: EditableViewportVisibleRange | null;
};

const coalesceIndexes = (
  indexes: readonly number[]
): readonly MountedTopLevelRange[] => {
  const ranges: MountedTopLevelRange[] = [];
  let start: number | null = null;
  let end: number | null = null;

  for (const index of indexes) {
    if (start == null || end == null) {
      start = index;
      end = index;
      continue;
    }

    if (index === end + 1) {
      end = index;
      continue;
    }

    ranges.push({ endIndex: end, startIndex: start });
    start = index;
    end = index;
  }

  if (start != null && end != null) {
    ranges.push({ endIndex: end, startIndex: start });
  }

  return ranges;
};

const createMissingRanges = ({
  excludedRanges,
  mountedRanges,
  spacerHeightForRange,
  topLevelNodeKeys,
}: {
  excludedRanges?: readonly MountedTopLevelRange[];
  mountedRanges: readonly MountedTopLevelRange[];
  spacerHeightForRange?: (startIndex: number, endIndex: number) => number;
  topLevelNodeKeys: readonly NodeKey[];
}): readonly EditableViewportMissingRange[] => {
  const ranges: EditableViewportMissingRange[] = [];
  let nextIndex = 0;
  const pushRaw = (startIndex: number, endIndex: number) => {
    if (startIndex > endIndex) return;

    const spacerHeight = spacerHeightForRange?.(startIndex, endIndex);

    ranges.push({
      anchorNodeKey: topLevelNodeKeys[startIndex] ?? null,
      boundaryId: `viewport:${startIndex}-${endIndex}`,
      endIndex,
      focusNodeKey: topLevelNodeKeys[endIndex] ?? null,
      ...(spacerHeight !== undefined ? { spacerHeight } : {}),
      startIndex,
    });
  };
  const push = (startIndex: number, endIndex: number) => {
    if (startIndex > endIndex) return;
    if (!excludedRanges || excludedRanges.length === 0) {
      pushRaw(startIndex, endIndex);
      return;
    }

    let cursor = startIndex;

    for (const ex of excludedRanges) {
      if (ex.endIndex < cursor) continue;
      if (ex.startIndex > endIndex) break;
      if (ex.startIndex > cursor) {
        pushRaw(cursor, ex.startIndex - 1);
      }
      cursor = Math.max(cursor, ex.endIndex + 1);
      if (cursor > endIndex) return;
    }
    if (cursor <= endIndex) {
      pushRaw(cursor, endIndex);
    }
  };

  mountedRanges.forEach((range) => {
    push(nextIndex, range.startIndex - 1);
    nextIndex = range.endIndex + 1;
  });
  push(nextIndex, topLevelNodeKeys.length - 1);

  return ranges;
};

export const createEditableViewportPlan = ({
  coordinateSpace,
  excludedRanges,
  indexes,
  measureElement,
  metricsAtIndex,
  requestMount,
  revealRange,
  scrollToPath,
  sizeAtIndex,
  spacerHeightForRange,
  startAtIndex,
  topLevelNodeKeys,
  totalSize,
  visibleTopLevelRange,
}: {
  coordinateSpace: EditableViewportPlan['coordinateSpace'];
  excludedRanges?: readonly MountedTopLevelRange[];
  indexes: Iterable<number>;
  metricsAtIndex?: (index: number) => { size: number; start: number };
  revealRange?: (range: Range) => boolean;
  scrollToPath?: EditableViewportPlan['scrollToPath'];
  sizeAtIndex?: (index: number) => number;
  spacerHeightForRange?: (startIndex: number, endIndex: number) => number;
  startAtIndex?: (index: number) => number;
  topLevelNodeKeys: readonly NodeKey[];
  totalSize: number;
  measureElement?: EditableViewportPlan['measureElement'];
  requestMount?: EditableViewportPlan['requestMount'];
  visibleTopLevelRange?: EditableViewportVisibleRange | null;
}): EditableViewportPlan => {
  const mountedIndexes = [...new Set(indexes)]
    .filter((index) => index >= 0 && index < topLevelNodeKeys.length)
    .sort((left, right) => left - right);
  const items: EditableViewportItem[] = [];

  for (const index of mountedIndexes) {
    const nodeKey = topLevelNodeKeys[index];

    if (!nodeKey) continue;
    if (metricsAtIndex) {
      const metrics = metricsAtIndex(index);

      items.push({
        index,
        nodeKey,
        size: metrics.size,
        start: metrics.start,
      });
    } else {
      items.push({
        index,
        nodeKey,
        size: sizeAtIndex ? sizeAtIndex(index) : 0,
        start: startAtIndex ? startAtIndex(index) : 0,
      });
    }
  }
  const mountedTopLevelRanges = coalesceIndexes(
    items.map((item) => item.index)
  );

  return {
    coordinateSpace,
    items,
    measureElement,
    missingRanges: createMissingRanges({
      excludedRanges,
      mountedRanges: mountedTopLevelRanges,
      spacerHeightForRange,
      topLevelNodeKeys,
    }),
    mountedTopLevelNodeKeys: new Set(items.map((item) => item.nodeKey)),
    mountedTopLevelRanges,
    requestMount,
    ...(revealRange ? { revealRange } : {}),
    scrollToPath: scrollToPath ?? (() => false),
    totalSize,
    ...(visibleTopLevelRange !== undefined ? { visibleTopLevelRange } : {}),
  };
};

export const createInitialViewportIndexes = ({
  count,
  retainedIndexes,
}: {
  count: number;
  retainedIndexes: ReadonlyArray<number | null>;
}) =>
  [
    ...new Set([
      ...Array.from({ length: Math.min(8, count) }, (_, index) => index),
      ...retainedIndexes.filter(
        (index): index is number =>
          typeof index === 'number' && index >= 0 && index < count
      ),
    ]),
  ].sort((left, right) => left - right);
