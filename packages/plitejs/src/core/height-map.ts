import type { NodeKey } from '../interfaces/editor';

/**
 * Pure, immutable persistent B-tree height map (`HeightMap`) indexing top-level
 * document blocks in document order with O(log N) index/Y queries, O(log N + K)
 * splices, O(K log N) page-break push updates, and O(1) default-height oracle
 * updates.
 */

export type HeightMapCoordinateMode = 'flow' | 'paged';

type HeightMapEntry = Readonly<{
  blockHash: string;
  collapsedMarginTop: number;
  estimatedHeight: number | null;
  flowFlags: number;
  height: number;
  key: NodeKey;
  measured: boolean;
  pageBreakPush: number;
}>;

export type HeightMapEntryInput = Readonly<{
  blockHash?: string;
  collapsedMarginTop?: number;
  estimatedHeight?: number | null;
  flowFlags?: number;
  height?: number;
  key: NodeKey;
  measured?: boolean;
  pageBreakPush?: number;
}>;

type HeightMapBlock = Readonly<{
  blockHash: string;
  bottom: number;
  collapsedMarginTop: number;
  estimatedHeight: number | null;
  flowFlags: number;
  height: number;
  index: number;
  key: NodeKey;
  measured: boolean;
  naturalBottom: number;
  naturalTop: number;
  pageBreakPush: number;
  top: number;
}>;

/** Visible top-level block index range and leading/trailing spacer heights reported by a virtualized viewport. */
export type HeightMapViewportRange = Readonly<{
  bottomSpacerHeight: number;
  endIndex: number;
  startIndex: number;
  topSpacerHeight: number;
}>;

type HeightMapPageBreakPushUpdate = Readonly<{
  index: number;
  key: NodeKey;
  pageBreakPush: number;
}>;

type HeightMapMeasurementUpdate = Readonly<{
  collapsedMarginTop?: number;
  flowFlags?: number;
  height: number;
}>;

type HeightMapMetaPatch = Readonly<{
  blockHash?: string;
  collapsedMarginTop?: number;
  estimatedHeight?: number | null;
  flowFlags?: number;
  measured?: boolean;
  pageBreakPush?: number;
}>;

export type HeightMap = Readonly<{
  applyPageBreakPushes: (
    updates: readonly HeightMapPageBreakPushUpdate[]
  ) => HeightMap;
  blockAtIndex: (index: number) => HeightMapBlock | null;
  blockAtY: (
    y: number,
    mode?: HeightMapCoordinateMode
  ) => HeightMapBlock | null;
  readonly count: number;
  readonly defaultBlockHeight: number;
  forEachRange: (
    startIndex: number,
    endIndex: number,
    visitor: (block: HeightMapBlock) => void
  ) => void;
  meanMeasuredHeight: () => number;
  readonly measuredCount: number;
  rangeSpan: (
    startIndex: number,
    endIndex: number,
    mode?: HeightMapCoordinateMode
  ) => number;
  setDefaultBlockHeight: (height: number) => HeightMap;
  setMeasured: (
    index: number,
    expectedKey: NodeKey,
    measurement: HeightMapMeasurementUpdate
  ) => HeightMap;
  splice: (
    startIndex: number,
    deleteCount: number,
    insertEntries?: readonly HeightMapEntryInput[]
  ) => HeightMap;
  totalHeight: (mode?: HeightMapCoordinateMode) => number;
  updateMeta: (
    index: number,
    expectedKey: NodeKey,
    patch: HeightMapMetaPatch
  ) => HeightMap;
  visibleRange: (
    startY: number,
    endY: number,
    overscanBlocks?: number,
    mode?: HeightMapCoordinateMode
  ) => HeightMapViewportRange;
}>;

const MIN_DEGREE = 4;
const MAX_DEGREE = 8;
const DEFAULT_BLOCK_HEIGHT = 32;

type HeightMapSummary = Readonly<{
  collapsedMarginSum: number;
  count: number;
  defaultEstimatedCount: number;
  explicitHeightSum: number;
  measuredCount: number;
  measuredHeightSum: number;
  minSignedGap: number;
  pageBreakPushSum: number;
}>;

const EMPTY_SUMMARY: HeightMapSummary = Object.freeze({
  collapsedMarginSum: 0,
  count: 0,
  defaultEstimatedCount: 0,
  explicitHeightSum: 0,
  measuredCount: 0,
  measuredHeightSum: 0,
  minSignedGap: 0,
  pageBreakPushSum: 0,
});

type LeafNode = Readonly<{
  entries: readonly HeightMapEntry[];
  height: 0;
  kind: 'leaf';
  summary: HeightMapSummary;
}>;

type InternalNode = Readonly<{
  children: readonly HeightMapNode[];
  height: number;
  kind: 'internal';
  summary: HeightMapSummary;
}>;

type HeightMapNode = InternalNode | LeafNode;

const assertPositiveFinite = (value: number, label: string) => {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive finite number.`);
  }
};

const normalizeNonNegative = (value: number | undefined, fallback = 0) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : fallback;

const normalizeFinite = (value: number | undefined, fallback = 0) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

const normalizeEntry = (input: HeightMapEntryInput): HeightMapEntry => {
  const measured = input.measured === true;
  const height = measured ? normalizeNonNegative(input.height, 0) : 0;
  const estimatedHeight =
    input.estimatedHeight === undefined || input.estimatedHeight === null
      ? !measured &&
        typeof input.height === 'number' &&
        Number.isFinite(input.height) &&
        input.height > 0
        ? input.height
        : null
      : normalizeNonNegative(input.estimatedHeight, 0);

  return Object.freeze({
    blockHash: input.blockHash ?? '',
    collapsedMarginTop: normalizeFinite(input.collapsedMarginTop, 0),
    estimatedHeight: measured ? null : estimatedHeight,
    flowFlags: input.flowFlags ?? 0,
    height,
    key: input.key,
    measured,
    pageBreakPush: normalizeNonNegative(input.pageBreakPush, 0),
  });
};

const effectiveEntryHeight = (
  entry: HeightMapEntry,
  defaultBlockHeight: number
) =>
  entry.measured ? entry.height : (entry.estimatedHeight ?? defaultBlockHeight);

const summarizeEntry = (entry: HeightMapEntry): HeightMapSummary => {
  const hasExplicit = entry.measured || entry.estimatedHeight !== null;
  const explicitHeight = entry.measured
    ? entry.height
    : (entry.estimatedHeight ?? 0);

  return Object.freeze({
    collapsedMarginSum: entry.collapsedMarginTop,
    count: 1,
    defaultEstimatedCount: hasExplicit ? 0 : 1,
    explicitHeightSum: explicitHeight,
    measuredCount: entry.measured ? 1 : 0,
    measuredHeightSum: entry.measured ? entry.height : 0,
    minSignedGap: entry.collapsedMarginTop,
    pageBreakPushSum: entry.pageBreakPush,
  });
};

const combineSummary = (
  left: HeightMapSummary,
  right: HeightMapSummary
): HeightMapSummary => {
  if (left.count === 0) return right;
  if (right.count === 0) return left;

  return Object.freeze({
    collapsedMarginSum: left.collapsedMarginSum + right.collapsedMarginSum,
    count: left.count + right.count,
    defaultEstimatedCount:
      left.defaultEstimatedCount + right.defaultEstimatedCount,
    explicitHeightSum: left.explicitHeightSum + right.explicitHeightSum,
    measuredCount: left.measuredCount + right.measuredCount,
    measuredHeightSum: left.measuredHeightSum + right.measuredHeightSum,
    minSignedGap: Math.min(left.minSignedGap, right.minSignedGap),
    pageBreakPushSum: left.pageBreakPushSum + right.pageBreakPushSum,
  });
};

const summarySpan = (
  summary: HeightMapSummary,
  defaultBlockHeight: number,
  mode: HeightMapCoordinateMode
) =>
  summary.explicitHeightSum +
  summary.defaultEstimatedCount * defaultBlockHeight +
  summary.collapsedMarginSum +
  (mode === 'paged' ? summary.pageBreakPushSum : 0);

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

const buildTreeFromEntries = (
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

const buildBlockRecord = (
  entry: HeightMapEntry,
  index: number,
  prefixSummary: HeightMapSummary,
  defaultBlockHeight: number
): HeightMapBlock => {
  const height = effectiveEntryHeight(entry, defaultBlockHeight);
  const naturalPrefix = summarySpan(prefixSummary, defaultBlockHeight, 'flow');
  const pagedPrefix = summarySpan(prefixSummary, defaultBlockHeight, 'paged');
  const naturalTop = naturalPrefix + entry.collapsedMarginTop;
  const top = pagedPrefix + entry.collapsedMarginTop + entry.pageBreakPush;

  return Object.freeze({
    blockHash: entry.blockHash,
    bottom: top + height,
    collapsedMarginTop: entry.collapsedMarginTop,
    estimatedHeight: entry.estimatedHeight,
    flowFlags: entry.flowFlags,
    height,
    index,
    key: entry.key,
    measured: entry.measured,
    naturalBottom: naturalTop + height,
    naturalTop,
    pageBreakPush: entry.pageBreakPush,
    top,
  });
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

const createHeightMapInstance = (
  root: HeightMapNode | null,
  defaultBlockHeight: number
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

    const candidate = findBlockAtYMonotone(root, y, defaultBlockHeight, mode);

    if (summary.minSignedGap >= 0) {
      return candidate;
    }

    // Overlap-aware fallback when negative CSS margins make cumulative ends non-monotone.
    const candidateTop =
      mode === 'paged' ? candidate.top : candidate.naturalTop;
    const candidateBottom =
      mode === 'paged' ? candidate.bottom : candidate.naturalBottom;

    if (y >= candidateTop && y <= candidateBottom) {
      return candidate;
    }

    const searchStart = Math.max(0, candidate.index - 8);
    const searchEnd = Math.min(root.summary.count - 1, candidate.index + 8);
    let best = candidate;

    forEachNodeRange(
      root,
      0,
      searchStart,
      searchEnd,
      EMPTY_SUMMARY,
      defaultBlockHeight,
      (block) => {
        const top = mode === 'paged' ? block.top : block.naturalTop;
        const bottom = mode === 'paged' ? block.bottom : block.naturalBottom;

        if (y >= top && y < bottom) {
          best = block;
        }
      }
    );

    return best;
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
        : createHeightMapInstance(nextRoot, defaultBlockHeight);
    },
    blockAtIndex,
    blockAtY,
    count: summary.count,
    defaultBlockHeight,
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
    meanMeasuredHeight: () =>
      summary.measuredCount > 0
        ? summary.measuredHeightSum / summary.measuredCount
        : defaultBlockHeight,
    measuredCount: summary.measuredCount,
    rangeSpan,
    setDefaultBlockHeight: (nextHeight) => {
      assertPositiveFinite(nextHeight, 'defaultBlockHeight');

      return nextHeight === defaultBlockHeight
        ? heightMap
        : createHeightMapInstance(root, nextHeight);
    },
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
        : createHeightMapInstance(nextRoot, defaultBlockHeight);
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

      return createHeightMapInstance(nextRoot, defaultBlockHeight);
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
        : createHeightMapInstance(nextRoot, defaultBlockHeight);
    },
    visibleRange,
  });

  return heightMap;
};

const SPARSE_OVERRIDE_LIMIT = 4096;

type SparseHeightMapState = Readonly<{
  defaultBlockHeight: number;
  fromOverrides: (
    nextKeys: readonly NodeKey[],
    nextDefault: number,
    nextIndices: number[],
    nextEntries: HeightMapEntry[]
  ) => HeightMap;
  keys: readonly NodeKey[];
  overrideEntries: readonly HeightMapEntry[];
  overrideIndices: readonly number[];
}>;

const SPARSE_HEIGHT_MAP_STATE = new WeakMap<HeightMap, SparseHeightMapState>();

const lowerBoundNumber = (arr: readonly number[], target: number): number => {
  let lo = 0;
  let hi = arr.length;

  while (lo < hi) {
    const mid = (lo + hi) >>> 1;

    if (arr[mid] < target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  return lo;
};

const isDefaultHeightMapEntry = (entry: HeightMapEntry): boolean =>
  !entry.measured &&
  entry.estimatedHeight === null &&
  entry.collapsedMarginTop === 0 &&
  entry.pageBreakPush === 0 &&
  entry.flowFlags === 0 &&
  entry.blockHash === '';

const isPlainDefaultEntryInput = (input: HeightMapEntryInput): boolean =>
  input.measured !== true &&
  (input.estimatedHeight === undefined || input.estimatedHeight === null) &&
  (input.height === undefined ||
    !Number.isFinite(input.height) ||
    input.height <= 0) &&
  (input.collapsedMarginTop === undefined || input.collapsedMarginTop === 0) &&
  (input.pageBreakPush === undefined || input.pageBreakPush === 0) &&
  (input.flowFlags === undefined || input.flowFlags === 0) &&
  (input.blockHash === undefined || input.blockHash === '');

const createDefaultEntry = (key: NodeKey): HeightMapEntry =>
  Object.freeze({
    blockHash: '',
    collapsedMarginTop: 0,
    estimatedHeight: null,
    flowFlags: 0,
    height: 0,
    key,
    measured: false,
    pageBreakPush: 0,
  });

const createSparseUniformHeightMap = (
  keys: readonly NodeKey[],
  defaultBlockHeight: number,
  overrideIndices: readonly number[],
  overrideEntries: readonly HeightMapEntry[]
): HeightMap => {
  const count = keys.length;
  const kCount = overrideIndices.length;
  const prefixFlowDelta = new Float64Array(kCount + 1);
  const prefixPagedDelta = new Float64Array(kCount + 1);
  let measuredCount = 0;
  let measuredHeightSum = 0;
  let minSignedGap = 0;

  for (let j = 0; j < kCount; j += 1) {
    const entry = overrideEntries[j];
    const h = effectiveEntryHeight(entry, defaultBlockHeight);
    const flowDelta = h + entry.collapsedMarginTop - defaultBlockHeight;

    prefixFlowDelta[j + 1] = prefixFlowDelta[j] + flowDelta;
    prefixPagedDelta[j + 1] =
      prefixPagedDelta[j] + flowDelta + entry.pageBreakPush;
    if (entry.measured) {
      measuredCount += 1;
      measuredHeightSum += entry.height;
    }
    if (entry.collapsedMarginTop < minSignedGap) {
      minSignedGap = entry.collapsedMarginTop;
    }
  }

  let materialized: HeightMap | null = null;
  const materialize = (): HeightMap => {
    if (materialized) return materialized;
    const entries = new Array<HeightMapEntry>(count);
    let ov = 0;

    for (let i = 0; i < count; i += 1) {
      if (ov < kCount && overrideIndices[ov] === i) {
        entries[i] = overrideEntries[ov];
        ov += 1;
      } else {
        entries[i] = createDefaultEntry(keys[i]);
      }
    }
    materialized = createHeightMapInstance(
      buildTreeFromEntries(entries),
      defaultBlockHeight
    );
    return materialized;
  };

  const fromOverrides = (
    nextKeys: readonly NodeKey[],
    nextDefault: number,
    nextIndices: number[],
    nextEntries: HeightMapEntry[]
  ): HeightMap => {
    if (nextIndices.length > SPARSE_OVERRIDE_LIMIT) {
      const entries = new Array<HeightMapEntry>(nextKeys.length);
      let ov = 0;

      for (let i = 0; i < nextKeys.length; i += 1) {
        if (ov < nextIndices.length && nextIndices[ov] === i) {
          entries[i] = nextEntries[ov];
          ov += 1;
        } else {
          entries[i] = createDefaultEntry(nextKeys[i]);
        }
      }
      return createHeightMapInstance(
        buildTreeFromEntries(entries),
        nextDefault
      );
    }

    return createSparseUniformHeightMap(
      nextKeys,
      nextDefault,
      nextIndices,
      nextEntries
    );
  };

  const totalHeight = (mode: HeightMapCoordinateMode = 'flow') => {
    if (count === 0) return 0;
    const delta =
      mode === 'paged' ? prefixPagedDelta[kCount] : prefixFlowDelta[kCount];

    return Math.max(0, count * defaultBlockHeight + delta);
  };

  const blockAtIndex = (index: number): HeightMapBlock | null => {
    if (!Number.isInteger(index) || index < 0 || index >= count) return null;

    const j = kCount === 0 ? 0 : lowerBoundNumber(overrideIndices, index);
    const naturalPrefix = index * defaultBlockHeight + prefixFlowDelta[j];
    const pagedPrefix = index * defaultBlockHeight + prefixPagedDelta[j];

    if (j < kCount && overrideIndices[j] === index) {
      const entry = overrideEntries[j];
      const height = effectiveEntryHeight(entry, defaultBlockHeight);
      const naturalTop = naturalPrefix + entry.collapsedMarginTop;
      const top = pagedPrefix + entry.collapsedMarginTop + entry.pageBreakPush;

      return Object.freeze({
        blockHash: entry.blockHash,
        bottom: top + height,
        collapsedMarginTop: entry.collapsedMarginTop,
        estimatedHeight: entry.estimatedHeight,
        flowFlags: entry.flowFlags,
        height,
        index,
        key: entry.key,
        measured: entry.measured,
        naturalBottom: naturalTop + height,
        naturalTop,
        pageBreakPush: entry.pageBreakPush,
        top,
      });
    }

    return Object.freeze({
      blockHash: '',
      bottom: pagedPrefix + defaultBlockHeight,
      collapsedMarginTop: 0,
      estimatedHeight: null,
      flowFlags: 0,
      height: defaultBlockHeight,
      index,
      key: keys[index],
      measured: false,
      naturalBottom: naturalPrefix + defaultBlockHeight,
      naturalTop: naturalPrefix,
      pageBreakPush: 0,
      top: pagedPrefix,
    });
  };

  const blockAtY = (
    y: number,
    mode: HeightMapCoordinateMode = 'flow'
  ): HeightMapBlock | null => {
    if (count === 0) return null;
    if (!Number.isFinite(y) || y <= 0) return blockAtIndex(0);

    const total = totalHeight(mode);

    if (y >= total) return blockAtIndex(count - 1);
    if (kCount === 0) {
      return blockAtIndex(
        Math.min(count - 1, Math.max(0, Math.floor(y / defaultBlockHeight)))
      );
    }
    if (minSignedGap < 0) {
      return materialize().blockAtY(y, mode);
    }

    const deltas = mode === 'paged' ? prefixPagedDelta : prefixFlowDelta;
    let lo = 0;
    let hi = kCount;

    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const endY =
        (overrideIndices[mid] + 1) * defaultBlockHeight + deltas[mid + 1];

      if (endY <= y) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    if (lo < kCount) {
      const ovIdx = overrideIndices[lo];
      const ovPrefix = ovIdx * defaultBlockHeight + deltas[lo];

      if (y >= ovPrefix) {
        return blockAtIndex(ovIdx);
      }
    }

    const runStart = lo === 0 ? 0 : overrideIndices[lo - 1] + 1;
    const runEnd = lo < kCount ? overrideIndices[lo] - 1 : count - 1;
    const runStartY = runStart * defaultBlockHeight + deltas[lo];
    const idx =
      runStart + Math.floor(Math.max(0, y - runStartY) / defaultBlockHeight);

    return blockAtIndex(Math.min(runEnd, Math.max(runStart, idx)));
  };

  const rangeSpan = (
    startIndex: number,
    endIndex: number,
    mode: HeightMapCoordinateMode = 'flow'
  ): number => {
    if (count === 0 || endIndex < startIndex || startIndex >= count) return 0;
    const clampedStart = Math.max(0, startIndex);
    const clampedEnd = Math.min(count - 1, endIndex);
    const startPrevBottom =
      clampedStart === 0
        ? 0
        : (() => {
            const prev = blockAtIndex(clampedStart - 1);

            return prev
              ? mode === 'paged'
                ? prev.bottom
                : prev.naturalBottom
              : 0;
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
    if (count === 0) {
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
      count - 1,
      (lastVisible?.index ?? count - 1) + safeOverscan
    );
    const topSpacerHeight =
      startIndex === 0 ? 0 : rangeSpan(0, startIndex - 1, mode);
    const bottomSpacerHeight =
      endIndex >= count - 1 ? 0 : rangeSpan(endIndex + 1, count - 1, mode);

    return Object.freeze({
      bottomSpacerHeight,
      endIndex,
      startIndex,
      topSpacerHeight,
    });
  };

  const updateAtIndex = (
    index: number,
    expectedKey: NodeKey,
    updater: (entry: HeightMapEntry) => HeightMapEntry
  ): HeightMap => {
    if (!Number.isInteger(index) || index < 0 || index >= count) {
      return heightMap;
    }
    if (keys[index] !== expectedKey) return heightMap;

    const pos = kCount === 0 ? 0 : lowerBoundNumber(overrideIndices, index);
    const hasExisting = pos < kCount && overrideIndices[pos] === index;
    const current = hasExisting
      ? overrideEntries[pos]
      : createDefaultEntry(expectedKey);
    const next = updater(current);

    if (next === current) return heightMap;

    const nextIsDefault = isDefaultHeightMapEntry(next);

    if (hasExisting) {
      if (nextIsDefault) {
        const nextIndices = overrideIndices.slice();
        const nextEntries = overrideEntries.slice();

        nextIndices.splice(pos, 1);
        nextEntries.splice(pos, 1);
        return fromOverrides(
          keys,
          defaultBlockHeight,
          nextIndices,
          nextEntries
        );
      }

      const nextEntries = overrideEntries.slice();

      nextEntries[pos] = next;
      return fromOverrides(
        keys,
        defaultBlockHeight,
        overrideIndices.slice(),
        nextEntries
      );
    }

    if (nextIsDefault) return heightMap;

    const nextIndices = overrideIndices.slice();
    const nextEntries = overrideEntries.slice();

    nextIndices.splice(pos, 0, index);
    nextEntries.splice(pos, 0, next);
    return fromOverrides(keys, defaultBlockHeight, nextIndices, nextEntries);
  };

  const heightMap: HeightMap = Object.freeze({
    applyPageBreakPushes: (updates) => {
      if (count === 0 || updates.length === 0) return heightMap;

      let nextMap: HeightMap = heightMap;

      for (const update of updates) {
        if (
          !Number.isInteger(update.index) ||
          update.index < 0 ||
          update.index >= count ||
          keys[update.index] !== update.key
        ) {
          continue;
        }
        const nextPush = normalizeNonNegative(update.pageBreakPush, 0);

        nextMap = nextMap.updateMeta(update.index, update.key, {
          pageBreakPush: nextPush,
        });
      }

      return nextMap;
    },
    blockAtIndex,
    blockAtY,
    count,
    defaultBlockHeight,
    forEachRange: (startIndex, endIndex, visitor) => {
      if (count === 0 || endIndex < startIndex || startIndex >= count) return;
      const from = Math.max(0, startIndex);
      const to = Math.min(count - 1, endIndex);

      for (let i = from; i <= to; i += 1) {
        const block = blockAtIndex(i);

        if (block) visitor(block);
      }
    },
    meanMeasuredHeight: () =>
      measuredCount > 0
        ? measuredHeightSum / measuredCount
        : defaultBlockHeight,
    measuredCount,
    rangeSpan,
    setDefaultBlockHeight: (nextHeight) => {
      assertPositiveFinite(nextHeight, 'defaultBlockHeight');

      return nextHeight === defaultBlockHeight
        ? heightMap
        : createSparseUniformHeightMap(
            keys,
            nextHeight,
            overrideIndices,
            overrideEntries
          );
    },
    setMeasured: (index, expectedKey, measurement) => {
      const nextHeight = normalizeNonNegative(measurement.height, 0);

      return updateAtIndex(index, expectedKey, (entry) => {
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
    },
    splice: (startIndex, deleteCount, insertEntries = []) => {
      const clampedStart = Math.max(0, Math.min(count, startIndex));
      const clampedDelete = Math.max(
        0,
        Math.min(count - clampedStart, deleteCount)
      );

      if (clampedDelete === 0 && insertEntries.length === 0) {
        return heightMap;
      }

      const insertLen = insertEntries.length;
      const delta = insertLen - clampedDelete;
      const nextKeys = new Array<NodeKey>(count + delta);

      for (let i = 0; i < clampedStart; i += 1) {
        nextKeys[i] = keys[i];
      }
      for (let i = 0; i < insertLen; i += 1) {
        nextKeys[clampedStart + i] = insertEntries[i].key;
      }
      const tailStart = clampedStart + clampedDelete;

      for (let i = tailStart; i < count; i += 1) {
        nextKeys[i + delta] = keys[i];
      }

      const nextIndices: number[] = [];
      const nextEntries: HeightMapEntry[] = [];
      let j = 0;

      while (j < kCount && overrideIndices[j] < clampedStart) {
        nextIndices.push(overrideIndices[j]);
        nextEntries.push(overrideEntries[j]);
        j += 1;
      }
      while (j < kCount && overrideIndices[j] < tailStart) {
        j += 1;
      }
      for (let i = 0; i < insertLen; i += 1) {
        const input = insertEntries[i];

        if (!isPlainDefaultEntryInput(input)) {
          const normalized = normalizeEntry(input);

          if (!isDefaultHeightMapEntry(normalized)) {
            nextIndices.push(clampedStart + i);
            nextEntries.push(normalized);
          }
        }
      }
      while (j < kCount) {
        nextIndices.push(overrideIndices[j] + delta);
        nextEntries.push(overrideEntries[j]);
        j += 1;
      }

      return fromOverrides(
        nextKeys,
        defaultBlockHeight,
        nextIndices,
        nextEntries
      );
    },
    totalHeight,
    updateMeta: (index, expectedKey, patch) =>
      updateAtIndex(index, expectedKey, (entry) => {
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
      }),
    visibleRange,
  });

  SPARSE_HEIGHT_MAP_STATE.set(heightMap, {
    defaultBlockHeight,
    fromOverrides,
    keys,
    overrideEntries,
    overrideIndices,
  });

  return heightMap;
};

export const batchSetHeightMapMeasured = (
  map: HeightMap,
  updates: ReadonlyArray<{
    collapsedMarginTop?: number;
    height: number;
    index: number;
    key: NodeKey;
  }>
): HeightMap => {
  const uLen = updates.length;

  if (uLen === 0) return map;

  const sparse = SPARSE_HEIGHT_MAP_STATE.get(map);

  if (!sparse || uLen === 1) {
    let nextMap = map;

    for (const u of updates) {
      nextMap = nextMap.setMeasured(u.index, u.key, {
        ...(u.collapsedMarginTop !== undefined
          ? { collapsedMarginTop: u.collapsedMarginTop }
          : {}),
        height: u.height,
      });
    }

    return nextMap;
  }

  const {
    defaultBlockHeight,
    fromOverrides,
    keys,
    overrideEntries,
    overrideIndices,
  } = sparse;
  const count = keys.length;
  const kCount = overrideIndices.length;

  // Deduplicate and sort valid updates by index (last write wins for duplicate indexes).
  const byIndex = new Map<
    number,
    { collapsedMarginTop?: number; height: number }
  >();

  for (const u of updates) {
    const idx = u.index;

    if (!Number.isInteger(idx) || idx < 0 || idx >= count) continue;
    if (keys[idx] !== u.key) continue;
    byIndex.set(idx, {
      collapsedMarginTop:
        u.collapsedMarginTop !== undefined
          ? normalizeFinite(u.collapsedMarginTop, 0)
          : undefined,
      height: normalizeNonNegative(u.height, 0),
    });
  }

  if (byIndex.size === 0) return map;

  const sortedIndexes = Array.from(byIndex.keys()).sort((a, b) => a - b);
  const sLen = sortedIndexes.length;

  // Fast check: if every target override already has measured === true and identical geometry, bail out.
  let anyChanged = false;

  for (const idx of sortedIndexes) {
    const next = byIndex.get(idx);

    if (!next) continue;
    const pos = kCount === 0 ? 0 : lowerBoundNumber(overrideIndices, idx);

    if (pos < kCount && overrideIndices[pos] === idx) {
      const existing = overrideEntries[pos];
      const nextMargin =
        next.collapsedMarginTop === undefined
          ? existing.collapsedMarginTop
          : next.collapsedMarginTop;

      if (
        !existing.measured ||
        existing.height !== next.height ||
        existing.collapsedMarginTop !== nextMargin
      ) {
        anyChanged = true;
        break;
      }
    } else {
      anyChanged = true;
      break;
    }
  }

  if (!anyChanged) return map;

  const nextIndices: number[] = [];
  const nextEntries: HeightMapEntry[] = [];
  let oi = 0;
  let si = 0;

  while (oi < kCount && si < sLen) {
    const oIdx = overrideIndices[oi];
    const sIdx = sortedIndexes[si];

    if (oIdx < sIdx) {
      nextIndices.push(oIdx);
      nextEntries.push(overrideEntries[oi]);
      oi += 1;
    } else if (oIdx === sIdx) {
      const existing = overrideEntries[oi];
      const next = byIndex.get(sIdx);
      const nextHeight = next?.height ?? 0;
      const nextMargin =
        next?.collapsedMarginTop === undefined
          ? existing.collapsedMarginTop
          : next.collapsedMarginTop;

      nextIndices.push(oIdx);
      nextEntries.push(
        existing.measured &&
          existing.height === nextHeight &&
          existing.collapsedMarginTop === nextMargin
          ? existing
          : Object.freeze({
              ...existing,
              collapsedMarginTop: nextMargin,
              estimatedHeight: null,
              height: nextHeight,
              measured: true,
            })
      );
      oi += 1;
      si += 1;
    } else {
      const next = byIndex.get(sIdx);
      const nextHeight = next?.height ?? 0;
      const nextMargin = next?.collapsedMarginTop ?? 0;

      nextIndices.push(sIdx);
      nextEntries.push(
        Object.freeze({
          blockHash: '',
          collapsedMarginTop: nextMargin,
          estimatedHeight: null,
          flowFlags: 0,
          height: nextHeight,
          key: keys[sIdx],
          measured: true,
          pageBreakPush: 0,
        })
      );
      si += 1;
    }
  }

  while (oi < kCount) {
    nextIndices.push(overrideIndices[oi]);
    nextEntries.push(overrideEntries[oi]);
    oi += 1;
  }

  while (si < sLen) {
    const sIdx = sortedIndexes[si];
    const next = byIndex.get(sIdx);
    const nextHeight = next?.height ?? 0;
    const nextMargin = next?.collapsedMarginTop ?? 0;

    nextIndices.push(sIdx);
    nextEntries.push(
      Object.freeze({
        blockHash: '',
        collapsedMarginTop: nextMargin,
        estimatedHeight: null,
        flowFlags: 0,
        height: nextHeight,
        key: keys[sIdx],
        measured: true,
        pageBreakPush: 0,
      })
    );
    si += 1;
  }

  return fromOverrides(keys, defaultBlockHeight, nextIndices, nextEntries);
};

const EMPTY_OVERRIDE_INDICES: readonly number[] = Object.freeze([]);
const EMPTY_OVERRIDE_ENTRIES: readonly HeightMapEntry[] = Object.freeze([]);

export const createUniformHeightMap = (
  keys: readonly NodeKey[],
  options?: Readonly<{ defaultBlockHeight?: number }>
): HeightMap => {
  const defaultBlockHeight =
    options?.defaultBlockHeight ?? DEFAULT_BLOCK_HEIGHT;

  assertPositiveFinite(defaultBlockHeight, 'defaultBlockHeight');

  return createSparseUniformHeightMap(
    keys,
    defaultBlockHeight,
    EMPTY_OVERRIDE_INDICES,
    EMPTY_OVERRIDE_ENTRIES
  );
};

export const createHeightMap = (
  entries: readonly HeightMapEntryInput[],
  options?: Readonly<{ defaultBlockHeight?: number }>
): HeightMap => {
  const defaultBlockHeight =
    options?.defaultBlockHeight ?? DEFAULT_BLOCK_HEIGHT;

  assertPositiveFinite(defaultBlockHeight, 'defaultBlockHeight');

  if (entries.length >= 64) {
    let allPlain = true;

    for (const entry of entries) {
      if (!isPlainDefaultEntryInput(entry)) {
        allPlain = false;
        break;
      }
    }
    if (allPlain) {
      const keys = new Array<NodeKey>(entries.length);

      for (let i = 0; i < entries.length; i += 1) {
        keys[i] = entries[i].key;
      }
      return createSparseUniformHeightMap(
        keys,
        defaultBlockHeight,
        EMPTY_OVERRIDE_INDICES,
        EMPTY_OVERRIDE_ENTRIES
      );
    }
  }

  return createHeightMapInstance(
    buildTreeFromEntries(entries.map(normalizeEntry)),
    defaultBlockHeight
  );
};

/** Internal diagnostic inspector for B-tree balance proofs (not exported publicly). */
export const inspectHeightMapBalance = (
  entries: readonly HeightMapEntryInput[],
  defaultBlockHeight = DEFAULT_BLOCK_HEIGHT
) => {
  const root = buildTreeFromEntries(entries.map(normalizeEntry));
  const check = (
    node: HeightMapNode | null,
    isRoot: boolean
  ): {
    depth: number;
    maxDegree: number;
    minNonRootDegree: number;
    nodeCount: number;
  } => {
    if (!node) {
      return {
        depth: 0,
        maxDegree: 0,
        minNonRootDegree: MIN_DEGREE,
        nodeCount: 0,
      };
    }
    if (node.kind === 'leaf') {
      const len = node.entries.length;

      if (len > MAX_DEGREE) {
        throw new Error(`Leaf exceeded MAX_DEGREE (${len} > ${MAX_DEGREE}).`);
      }
      if (!isRoot && len < MIN_DEGREE) {
        throw new Error(
          `Non-root leaf below MIN_DEGREE (${len} < ${MIN_DEGREE}).`
        );
      }

      return {
        depth: 1,
        maxDegree: len,
        minNonRootDegree: isRoot ? MIN_DEGREE : len,
        nodeCount: 1,
      };
    }

    const len = node.children.length;

    if (len > MAX_DEGREE) {
      throw new Error(
        `Internal node exceeded MAX_DEGREE (${len} > ${MAX_DEGREE}).`
      );
    }
    if (!isRoot && len < MIN_DEGREE) {
      throw new Error(
        `Non-root internal node below MIN_DEGREE (${len} < ${MIN_DEGREE}).`
      );
    }
    if (isRoot && len < 2) {
      throw new Error(`Root internal node has fewer than 2 children (${len}).`);
    }

    let expectedDepth: number | null = null;
    let maxDegree = len;
    let minNonRootDegree = isRoot ? MIN_DEGREE : len;
    let nodeCount = 1;

    for (const child of node.children) {
      const stats = check(child, false);

      if (expectedDepth === null) {
        expectedDepth = stats.depth;
      } else if (stats.depth !== expectedDepth) {
        throw new Error(
          `Unbalanced leaf depths (${stats.depth} vs ${expectedDepth}).`
        );
      }
      maxDegree = Math.max(maxDegree, stats.maxDegree);
      minNonRootDegree = Math.min(minNonRootDegree, stats.minNonRootDegree);
      nodeCount += stats.nodeCount;
    }

    return {
      depth: (expectedDepth ?? 0) + 1,
      maxDegree,
      minNonRootDegree,
      nodeCount,
    };
  };

  assertPositiveFinite(defaultBlockHeight, 'defaultBlockHeight');

  return check(root, true);
};
