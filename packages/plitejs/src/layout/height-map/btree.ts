import {
  assertPositiveFinite,
  buildBlockRecord,
  combineSummary,
  EMPTY_FOLDED_INTERVALS,
  EMPTY_SUMMARY,
  type FoldIntervalsHandler,
  type HeightMap,
  type HeightMapBlock,
  type HeightMapCoordinateMode,
  type HeightMapEntry,
  type HeightMapNode,
  type HeightMapSummary,
  type HeightMapViewportRange,
  type InternalNode,
  type LeafNode,
  MAX_DEGREE,
  MIN_DEGREE,
  normalizeEntry,
  normalizeFinite,
  normalizeNonNegative,
  summarizeEntry,
  summarySpan,
} from './types';

const makeLeaf = (entries: readonly HeightMapEntry[]): LeafNode => {
  let summary = EMPTY_SUMMARY;

  for (let i = 0; i < entries.length; i += 1) {
    const itemSummary = summarizeEntry(entries[i]);

    summary = i === 0 ? itemSummary : combineSummary(summary, itemSummary);
  }

  return Object.freeze({
    entries: Object.freeze(entries),
    height: 0 as const,
    kind: 'leaf' as const,
    summary,
  });
};

const makeInternal = (children: readonly HeightMapNode[]): InternalNode => {
  let summary = EMPTY_SUMMARY;

  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];

    summary = i === 0 ? child.summary : combineSummary(summary, child.summary);
  }

  return Object.freeze({
    children: Object.freeze(children),
    height: children[0].height + 1,
    kind: 'internal' as const,
    summary,
  });
};

export const buildTreeFromEntries = (
  entries: readonly HeightMapEntry[]
): HeightMapNode | null => {
  if (entries.length === 0) return null;

  let level: HeightMapNode[] = [];

  for (let offset = 0; offset < entries.length; offset += MAX_DEGREE) {
    const remaining = entries.length - offset;

    if (remaining > MAX_DEGREE && remaining < MAX_DEGREE + MIN_DEGREE) {
      const split = Math.ceil(remaining / 2);

      level.push(makeLeaf(entries.slice(offset, offset + split)));
      level.push(makeLeaf(entries.slice(offset + split)));
      break;
    }

    level.push(
      makeLeaf(
        entries.slice(offset, Math.min(entries.length, offset + MAX_DEGREE))
      )
    );
  }

  while (level.length > 1) {
    const nextLevel: HeightMapNode[] = [];

    for (let offset = 0; offset < level.length; offset += MAX_DEGREE) {
      const remaining = level.length - offset;

      if (remaining > MAX_DEGREE && remaining < MAX_DEGREE + MIN_DEGREE) {
        const split = Math.ceil(remaining / 2);

        nextLevel.push(makeInternal(level.slice(offset, offset + split)));
        nextLevel.push(makeInternal(level.slice(offset + split)));
        break;
      }

      nextLevel.push(
        makeInternal(
          level.slice(offset, Math.min(level.length, offset + MAX_DEGREE))
        )
      );
    }

    level = nextLevel;
  }

  return level[0] ?? null;
};

const mergeLeaves = (
  left: LeafNode,
  right: LeafNode
): readonly [LeafNode] | readonly [LeafNode, LeafNode] => {
  const combined = [...left.entries, ...right.entries];

  if (combined.length <= MAX_DEGREE) {
    return [makeLeaf(combined)];
  }

  const mid = Math.floor(combined.length / 2);

  return [makeLeaf(combined.slice(0, mid)), makeLeaf(combined.slice(mid))];
};

const mergeInternals = (
  left: InternalNode,
  right: InternalNode
): readonly [InternalNode] | readonly [InternalNode, InternalNode] => {
  const combined = [...left.children, ...right.children];

  if (combined.length <= MAX_DEGREE) {
    return [makeInternal(combined)];
  }

  const mid = Math.floor(combined.length / 2);

  return [
    makeInternal(combined.slice(0, mid)),
    makeInternal(combined.slice(mid)),
  ];
};

const mergeSameHeight = (
  left: HeightMapNode,
  right: HeightMapNode
): readonly [HeightMapNode] | readonly [HeightMapNode, HeightMapNode] => {
  if (left.kind === 'leaf' && right.kind === 'leaf') {
    return mergeLeaves(left, right);
  }

  return mergeInternals(left as InternalNode, right as InternalNode);
};

const concatIntoLeft = (
  left: InternalNode,
  right: HeightMapNode
): readonly [HeightMapNode] | readonly [HeightMapNode, HeightMapNode] => {
  const lastIndex = left.children.length - 1;
  const lastChild = left.children[lastIndex];
  const merged =
    lastChild.height === right.height
      ? mergeSameHeight(lastChild, right)
      : concatIntoLeft(lastChild as InternalNode, right);
  const nextChildren = [...left.children.slice(0, lastIndex), ...merged];

  if (nextChildren.length <= MAX_DEGREE) {
    return [makeInternal(nextChildren)];
  }

  const mid = Math.floor(nextChildren.length / 2);

  return [
    makeInternal(nextChildren.slice(0, mid)),
    makeInternal(nextChildren.slice(mid)),
  ];
};

const concatIntoRight = (
  left: HeightMapNode,
  right: InternalNode
): readonly [HeightMapNode] | readonly [HeightMapNode, HeightMapNode] => {
  const firstChild = right.children[0];
  const merged =
    left.height === firstChild.height
      ? mergeSameHeight(left, firstChild)
      : concatIntoRight(left, firstChild as InternalNode);
  const nextChildren = [...merged, ...right.children.slice(1)];

  if (nextChildren.length <= MAX_DEGREE) {
    return [makeInternal(nextChildren)];
  }

  const mid = Math.floor(nextChildren.length / 2);

  return [
    makeInternal(nextChildren.slice(0, mid)),
    makeInternal(nextChildren.slice(mid)),
  ];
};

const concatNodes = (
  left: HeightMapNode | null,
  right: HeightMapNode | null
): HeightMapNode | null => {
  if (!left) return right;
  if (!right) return left;

  if (left.height === right.height) {
    const merged = mergeSameHeight(left, right);

    return merged.length === 1 ? merged[0] : makeInternal(merged);
  }

  if (left.height > right.height) {
    const merged = concatIntoLeft(left as InternalNode, right);

    return merged.length === 1 ? merged[0] : makeInternal(merged);
  }

  const merged = concatIntoRight(left, right as InternalNode);

  return merged.length === 1 ? merged[0] : makeInternal(merged);
};

const wrapChildren = (
  children: readonly HeightMapNode[]
): HeightMapNode | null => {
  if (children.length === 0) return null;
  if (children.length === 1) return children[0];

  return makeInternal(children);
};

const splitNodeAt = (
  node: HeightMapNode | null,
  index: number
): readonly [HeightMapNode | null, HeightMapNode | null] => {
  if (!node || index <= 0) return [null, node];
  if (index >= node.summary.count) return [node, null];

  if (node.kind === 'leaf') {
    return [
      makeLeaf(node.entries.slice(0, index)),
      makeLeaf(node.entries.slice(index)),
    ];
  }

  let seen = 0;

  for (let i = 0; i < node.children.length; i += 1) {
    const child = node.children[i];
    const nextSeen = seen + child.summary.count;

    if (index <= nextSeen) {
      const leftPrefix = wrapChildren(node.children.slice(0, i));
      const rightSuffix = wrapChildren(node.children.slice(i + 1));

      if (index === nextSeen) {
        return [concatNodes(leftPrefix, child), rightSuffix];
      }

      const [midLeft, midRight] = splitNodeAt(child, index - seen);

      return [
        concatNodes(leftPrefix, midLeft),
        concatNodes(midRight, rightSuffix),
      ];
    }

    seen = nextSeen;
  }

  return [node, null];
};

const updateNodeAtIndex = (
  node: HeightMapNode,
  index: number,
  updater: (entry: HeightMapEntry) => HeightMapEntry
): HeightMapNode => {
  if (node.kind === 'leaf') {
    const current = node.entries[index];

    if (!current) return node;
    const next = updater(current);

    if (Object.is(next, current)) return node;
    const nextEntries = node.entries.slice();

    nextEntries[index] = next;

    return makeLeaf(nextEntries);
  }

  let remaining = index;

  for (let i = 0; i < node.children.length; i += 1) {
    const child = node.children[i];

    if (remaining < child.summary.count) {
      const nextChild = updateNodeAtIndex(child, remaining, updater);

      if (Object.is(nextChild, child)) return node;
      const nextChildren = node.children.slice();

      nextChildren[i] = nextChild;

      return makeInternal(nextChildren);
    }

    remaining -= child.summary.count;
  }

  return node;
};

const readBlockAtIndex = (
  root: HeightMapNode | null,
  index: number,
  defaultBlockHeight: number
): HeightMapBlock | null => {
  if (
    !root ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= root.summary.count
  ) {
    return null;
  }

  let current: HeightMapNode = root;
  let remaining = index;
  let prefix = EMPTY_SUMMARY;

  while (current.kind === 'internal') {
    for (const child of current.children) {
      if (remaining < child.summary.count) {
        current = child;
        break;
      }

      prefix = combineSummary(prefix, child.summary);
      remaining -= child.summary.count;
    }
  }

  for (let i = 0; i < remaining; i += 1) {
    prefix = combineSummary(prefix, summarizeEntry(current.entries[i]));
  }

  return buildBlockRecord(
    current.entries[remaining],
    index,
    prefix,
    defaultBlockHeight
  );
};

const findBlockAtYMonotone = (
  root: HeightMapNode,
  targetY: number,
  defaultBlockHeight: number,
  mode: HeightMapCoordinateMode
): HeightMapBlock => {
  let current: HeightMapNode = root;
  let indexOffset = 0;
  let prefix = EMPTY_SUMMARY;

  while (current.kind === 'internal') {
    let picked = current.children.length - 1;

    for (let i = 0; i < current.children.length; i += 1) {
      const child = current.children[i];
      const nextPrefix = combineSummary(prefix, child.summary);
      const childEnd = summarySpan(nextPrefix, defaultBlockHeight, mode);

      if (targetY < childEnd || i === current.children.length - 1) {
        picked = i;
        break;
      }

      prefix = nextPrefix;
      indexOffset += child.summary.count;
    }

    current = current.children[picked];
  }

  for (let i = 0; i < current.entries.length; i += 1) {
    const entry = current.entries[i];
    const nextPrefix = combineSummary(prefix, summarizeEntry(entry));
    const entryEnd = summarySpan(nextPrefix, defaultBlockHeight, mode);

    if (targetY < entryEnd || i === current.entries.length - 1) {
      return buildBlockRecord(
        entry,
        indexOffset + i,
        prefix,
        defaultBlockHeight
      );
    }

    prefix = nextPrefix;
  }

  const lastIndex = current.entries.length - 1;

  return buildBlockRecord(
    current.entries[lastIndex],
    indexOffset + lastIndex,
    prefix,
    defaultBlockHeight
  );
};

const forEachNodeRange = (
  node: HeightMapNode,
  nodeStartIndex: number,
  startIndex: number,
  endIndex: number,
  prefixBeforeNode: HeightMapSummary,
  defaultBlockHeight: number,
  visitor: (block: HeightMapBlock) => void
) => {
  const nodeEndIndex = nodeStartIndex + node.summary.count - 1;

  if (nodeEndIndex < startIndex || nodeStartIndex > endIndex) return;

  if (node.kind === 'leaf') {
    let prefix = prefixBeforeNode;

    for (let i = 0; i < node.entries.length; i += 1) {
      const globalIndex = nodeStartIndex + i;
      const entry = node.entries[i];

      if (globalIndex >= startIndex && globalIndex <= endIndex) {
        visitor(
          buildBlockRecord(entry, globalIndex, prefix, defaultBlockHeight)
        );
      }

      prefix = combineSummary(prefix, summarizeEntry(entry));
      if (globalIndex >= endIndex) return;
    }

    return;
  }

  let childStart = nodeStartIndex;
  let prefix = prefixBeforeNode;

  for (const child of node.children) {
    const childEnd = childStart + child.summary.count - 1;

    if (childEnd >= startIndex && childStart <= endIndex) {
      forEachNodeRange(
        child,
        childStart,
        startIndex,
        endIndex,
        prefix,
        defaultBlockHeight,
        visitor
      );
    }

    prefix = combineSummary(prefix, child.summary);
    childStart += child.summary.count;
    if (childStart > endIndex) return;
  }
};

export const prefixSummaryOfCount = (
  root: HeightMapNode | null,
  count: number
): HeightMapSummary => {
  if (!root || count <= 0) return EMPTY_SUMMARY;
  if (count >= root.summary.count) return root.summary;

  let current: HeightMapNode = root;
  let remaining = count;
  let prefix = EMPTY_SUMMARY;

  while (current.kind === 'internal') {
    for (const child of current.children) {
      if (remaining < child.summary.count) {
        current = child;
        break;
      }
      prefix = combineSummary(prefix, child.summary);
      remaining -= child.summary.count;
      if (remaining === 0) return prefix;
    }
  }

  for (let i = 0; i < remaining; i += 1) {
    prefix = combineSummary(prefix, summarizeEntry(current.entries[i]));
  }

  return prefix;
};

export const findBlockAtYSigned = (
  root: HeightMapNode,
  targetY: number,
  defaultBlockHeight: number,
  mode: HeightMapCoordinateMode,
  minIndex = 0,
  maxIndex = Number.POSITIVE_INFINITY
): HeightMapBlock | null => {
  let match: HeightMapBlock | null = null;

  const visit = (
    node: HeightMapNode,
    nodeStartIndex: number,
    prefix: HeightMapSummary
  ): void => {
    if (
      nodeStartIndex > maxIndex ||
      nodeStartIndex + node.summary.count - 1 < minIndex
    ) {
      return;
    }

    const startY = summarySpan(prefix, defaultBlockHeight, mode);
    const span = summarySpan(node.summary, defaultBlockHeight, mode);
    const neg = node.summary.negativeMarginSum;
    const minPossible = startY + neg;
    const maxPossible = startY + (span - neg);

    if (targetY < minPossible || targetY > maxPossible) return;

    if (node.kind === 'leaf') {
      let currentPrefix = prefix;

      for (let i = 0; i < node.entries.length; i += 1) {
        const entry = node.entries[i];
        const idx = nodeStartIndex + i;

        if (idx >= minIndex && idx <= maxIndex) {
          const block = buildBlockRecord(
            entry,
            idx,
            currentPrefix,
            defaultBlockHeight
          );
          const top = mode === 'paged' ? block.top : block.naturalTop;
          const bottom = mode === 'paged' ? block.bottom : block.naturalBottom;

          if (targetY >= top && targetY < bottom) {
            match = block;
          }
        }
        currentPrefix = combineSummary(currentPrefix, summarizeEntry(entry));
      }

      return;
    }

    let childPrefix = prefix;
    let childStart = nodeStartIndex;

    for (const child of node.children) {
      visit(child, childStart, childPrefix);
      childPrefix = combineSummary(childPrefix, child.summary);
      childStart += child.summary.count;
    }
  };

  visit(root, 0, EMPTY_SUMMARY);

  return match;
};

type BTreeHeightMapState = Readonly<{
  defaultBlockHeight: number;
  root: HeightMapNode | null;
}>;

export const BTREE_HEIGHT_MAP_STATE = new WeakMap<
  HeightMap,
  BTreeHeightMapState
>();

export const createHeightMapInstance = (
  root: HeightMapNode | null,
  defaultBlockHeight: number,
  onSetFoldedIntervals: FoldIntervalsHandler
): HeightMap => {
  const summary = root?.summary ?? EMPTY_SUMMARY;

  const totalHeight = (mode: HeightMapCoordinateMode = 'flow') =>
    Math.max(0, summarySpan(summary, defaultBlockHeight, mode));

  const blockAtIndex = (index: number) =>
    readBlockAtIndex(root, index, defaultBlockHeight);

  const blockAtY = (
    y: number,
    mode: HeightMapCoordinateMode = 'flow'
  ): HeightMapBlock | null => {
    if (!root) return null;
    if (!Number.isFinite(y) || y <= 0) {
      return readBlockAtIndex(root, 0, defaultBlockHeight);
    }

    const total = totalHeight(mode);

    if (y >= total) {
      return readBlockAtIndex(root, root.summary.count - 1, defaultBlockHeight);
    }

    if (summary.minSignedGap >= 0) {
      return findBlockAtYMonotone(root, y, defaultBlockHeight, mode);
    }

    const exact = findBlockAtYSigned(root, y, defaultBlockHeight, mode);

    if (exact) return exact;

    return findBlockAtYMonotone(root, y, defaultBlockHeight, mode);
  };

  const rangeSpan = (
    startIndex: number,
    endIndex: number,
    mode: HeightMapCoordinateMode = 'flow'
  ): number => {
    if (!root || endIndex < startIndex || startIndex >= root.summary.count) {
      return 0;
    }

    const clampedStart = Math.max(0, startIndex);
    const clampedEnd = Math.min(root.summary.count - 1, endIndex);
    const startPrevBottom =
      clampedStart === 0
        ? 0
        : (() => {
            const prev = blockAtIndex(clampedStart - 1);

            if (!prev) return 0;

            return mode === 'paged' ? prev.bottom : prev.naturalBottom;
          })();
    const endBlock = blockAtIndex(clampedEnd);

    if (!endBlock) return 0;

    const endBottom =
      mode === 'paged' ? endBlock.bottom : endBlock.naturalBottom;

    return Math.max(0, endBottom - startPrevBottom);
  };

  const visibleRange = (
    startY: number,
    endY: number,
    overscanBlocks = 0,
    mode: HeightMapCoordinateMode = 'flow'
  ): HeightMapViewportRange => {
    if (!root || root.summary.count === 0) {
      return Object.freeze({
        bottomSpacerHeight: 0,
        endIndex: -1,
        startIndex: 0,
        topSpacerHeight: 0,
      });
    }

    const safeOverscan =
      Number.isInteger(overscanBlocks) && overscanBlocks > 0
        ? overscanBlocks
        : 0;
    const firstVisible = blockAtY(Math.max(0, startY), mode);
    const lastVisible = blockAtY(Math.max(startY, endY), mode);
    const startIndex = Math.max(0, (firstVisible?.index ?? 0) - safeOverscan);
    const endIndex = Math.min(
      root.summary.count - 1,
      (lastVisible?.index ?? root.summary.count - 1) + safeOverscan
    );
    const topSpacerHeight =
      startIndex === 0 ? 0 : rangeSpan(0, startIndex - 1, mode);
    const bottomSpacerHeight =
      endIndex >= root.summary.count - 1
        ? 0
        : rangeSpan(endIndex + 1, root.summary.count - 1, mode);

    return Object.freeze({
      bottomSpacerHeight,
      endIndex,
      startIndex,
      topSpacerHeight,
    });
  };

  const heightMap: HeightMap = Object.freeze({
    applyPageBreakPushes: (updates) => {
      if (!root || updates.length === 0) return heightMap;

      let nextRoot = root;

      for (const update of updates) {
        if (
          !Number.isInteger(update.index) ||
          update.index < 0 ||
          update.index >= nextRoot.summary.count
        ) {
          continue;
        }

        const nextPush = normalizeNonNegative(update.pageBreakPush, 0);

        nextRoot = updateNodeAtIndex(nextRoot, update.index, (entry) => {
          if (entry.key !== update.key || entry.pageBreakPush === nextPush) {
            return entry;
          }

          return Object.freeze({ ...entry, pageBreakPush: nextPush });
        });
      }

      return nextRoot === root
        ? heightMap
        : createHeightMapInstance(
            nextRoot,
            defaultBlockHeight,
            onSetFoldedIntervals
          );
    },
    blockAtIndex,
    blockAtY,
    count: summary.count,
    defaultBlockHeight,
    foldedIntervals: EMPTY_FOLDED_INTERVALS,
    forEachRange: (startIndex, endIndex, visitor) => {
      if (!root || endIndex < startIndex || startIndex >= root.summary.count) {
        return;
      }

      forEachNodeRange(
        root,
        0,
        Math.max(0, startIndex),
        Math.min(root.summary.count - 1, endIndex),
        EMPTY_SUMMARY,
        defaultBlockHeight,
        visitor
      );
    },
    isIndexFolded: () => false,
    meanMeasuredHeight: () =>
      summary.measuredCount > 0
        ? summary.measuredHeightSum / summary.measuredCount
        : defaultBlockHeight,
    measuredCount: summary.measuredCount,
    rangeSpan,
    rawIndexToVisibleIndex: (rawIndex) =>
      Number.isInteger(rawIndex) && rawIndex >= 0 && rawIndex < summary.count
        ? rawIndex
        : -1,
    setDefaultBlockHeight: (nextHeight) => {
      assertPositiveFinite(nextHeight, 'defaultBlockHeight');

      return nextHeight === defaultBlockHeight
        ? heightMap
        : createHeightMapInstance(root, nextHeight, onSetFoldedIntervals);
    },
    setFoldedIntervals: (intervals) =>
      onSetFoldedIntervals(heightMap, intervals),
    setMeasured: (index, expectedKey, measurement) => {
      if (
        !root ||
        !Number.isInteger(index) ||
        index < 0 ||
        index >= root.summary.count
      ) {
        return heightMap;
      }

      const nextHeight = normalizeNonNegative(measurement.height, 0);
      const nextRoot = updateNodeAtIndex(root, index, (entry) => {
        if (entry.key !== expectedKey) return entry;

        const nextMargin =
          measurement.collapsedMarginTop === undefined
            ? entry.collapsedMarginTop
            : normalizeFinite(
                measurement.collapsedMarginTop,
                entry.collapsedMarginTop
              );
        const nextFlags =
          measurement.flowFlags === undefined
            ? entry.flowFlags
            : measurement.flowFlags;

        if (
          entry.measured &&
          entry.height === nextHeight &&
          entry.collapsedMarginTop === nextMargin &&
          entry.flowFlags === nextFlags
        ) {
          return entry;
        }

        return Object.freeze({
          ...entry,
          collapsedMarginTop: nextMargin,
          estimatedHeight: null,
          flowFlags: nextFlags,
          height: nextHeight,
          measured: true,
        });
      });

      return nextRoot === root
        ? heightMap
        : createHeightMapInstance(
            nextRoot,
            defaultBlockHeight,
            onSetFoldedIntervals
          );
    },
    splice: (startIndex, deleteCount, insertEntries = []) => {
      const clampedStart = Math.max(0, Math.min(summary.count, startIndex));
      const clampedDelete = Math.max(
        0,
        Math.min(summary.count - clampedStart, deleteCount)
      );

      if (clampedDelete === 0 && insertEntries.length === 0) {
        return heightMap;
      }

      const [left, rest] = splitNodeAt(root, clampedStart);
      const [, right] = splitNodeAt(rest, clampedDelete);
      const middle = buildTreeFromEntries(insertEntries.map(normalizeEntry));
      const nextRoot = concatNodes(concatNodes(left, middle), right);

      return createHeightMapInstance(
        nextRoot,
        defaultBlockHeight,
        onSetFoldedIntervals
      );
    },
    totalHeight,
    updateMeta: (index, expectedKey, patch) => {
      if (
        !root ||
        !Number.isInteger(index) ||
        index < 0 ||
        index >= root.summary.count
      ) {
        return heightMap;
      }

      const nextRoot = updateNodeAtIndex(root, index, (entry) => {
        if (entry.key !== expectedKey) return entry;

        const nextBlockHash = patch.blockHash ?? entry.blockHash;
        const nextMargin =
          patch.collapsedMarginTop === undefined
            ? entry.collapsedMarginTop
            : normalizeFinite(
                patch.collapsedMarginTop,
                entry.collapsedMarginTop
              );
        const nextFlowFlags = patch.flowFlags ?? entry.flowFlags;
        const nextPageBreakPush =
          patch.pageBreakPush === undefined
            ? entry.pageBreakPush
            : normalizeNonNegative(patch.pageBreakPush, entry.pageBreakPush);
        const nextMeasured = patch.measured ?? entry.measured;
        const nextEstimated =
          patch.estimatedHeight === undefined
            ? nextMeasured
              ? null
              : entry.estimatedHeight
            : patch.estimatedHeight === null
              ? null
              : normalizeNonNegative(patch.estimatedHeight, 0);
        const nextHeight = nextMeasured ? entry.height : 0;

        if (
          entry.blockHash === nextBlockHash &&
          entry.collapsedMarginTop === nextMargin &&
          entry.flowFlags === nextFlowFlags &&
          entry.pageBreakPush === nextPageBreakPush &&
          entry.measured === nextMeasured &&
          entry.estimatedHeight === nextEstimated &&
          entry.height === nextHeight
        ) {
          return entry;
        }

        return Object.freeze({
          ...entry,
          blockHash: nextBlockHash,
          collapsedMarginTop: nextMargin,
          estimatedHeight: nextEstimated,
          flowFlags: nextFlowFlags,
          height: nextHeight,
          measured: nextMeasured,
          pageBreakPush: nextPageBreakPush,
        });
      });

      return nextRoot === root
        ? heightMap
        : createHeightMapInstance(
            nextRoot,
            defaultBlockHeight,
            onSetFoldedIntervals
          );
    },
    visibleCount: summary.count,
    visibleIndexToRawIndex: (visibleIndex) =>
      Number.isInteger(visibleIndex) &&
      visibleIndex >= 0 &&
      visibleIndex < summary.count
        ? visibleIndex
        : -1,
    visibleRange,
  });

  BTREE_HEIGHT_MAP_STATE.set(heightMap, {
    defaultBlockHeight,
    root,
  });

  return heightMap;
};
