import {
  type Descendant,
  type DecorationAttributes,
  type DecorationBlockTag,
  type EditorSnapshot,
  NodeApi,
  type NodeDecorationAttributes,
  type NodeKey,
  type Path,
  PathApi,
  type Point,
  PointApi,
  type RootKey,
} from '..';
import { childAtPathIndex, rootNodesOf } from '../core/change/document-index';

export const ROOT_CONTAINER_KEY = '__editor_root__' as const;
export type DecorationContainerKey = NodeKey | typeof ROOT_CONTAINER_KEY;

export const VALID_DECORATION_BLOCK_TAGS: ReadonlySet<DecorationBlockTag> =
  new Set<DecorationBlockTag>(['div', 'li', 'span', 'tr']);

export const RESERVED_DECORATION_HOST_ATTRIBUTES: ReadonlySet<string> = new Set(
  [
    'contenteditable',
    'data-editor-decoration-anchor',
    'data-editor-decoration-block',
    'data-editor-decoration-key',
    'data-editor-decoration-offset',
    'data-editor-decoration-replace',
    'data-editor-decoration-side',
    'data-editor-decoration-widget',
    'data-editor-dom-sync',
    'data-editor-leaf',
    'data-editor-leaf-end',
    'data-editor-leaf-start',
    'data-editor-length',
    'data-editor-node',
    'data-editor-node-key',
    'data-editor-path',
    'data-editor-replace-end',
    'data-editor-replace-start',
    'data-editor-root-chrome-ignore',
    'data-editor-string',
    'data-editor-text-flow',
    'data-editor-text-flow-host',
    'data-editor-zero-width',
  ]
);

export type CompiledNodeDecoration = Readonly<{
  attributes: NodeDecorationAttributes;
  identity: string;
  key: string;
  nodeKey: NodeKey;
  sourceId: string;
  sourceOrder: number;
}>;

export const EMPTY_NODE_DECORATIONS: readonly CompiledNodeDecoration[] =
  Object.freeze([]);

export type CompiledInlineWidget<TWidget = unknown> = Readonly<{
  attributes?: DecorationAttributes;
  identity: string;
  key: string;
  nodeKey: NodeKey;
  offset: number;
  render: () => TWidget;
  side: number;
  sourceId: string;
  sourceOrder: number;
  value?: unknown;
}>;

export type CompiledInlineReplaceSegment = Readonly<{
  end: number;
  nodeKey: NodeKey;
  start: number;
}>;

export type CompiledInlineReplaceRecord<TWidget = unknown> = Readonly<{
  attributes?: DecorationAttributes;
  endNodeKey: NodeKey;
  endOffset: number;
  identity: string;
  key: string;
  render?: () => TWidget;
  segments: readonly CompiledInlineReplaceSegment[];
  sourceId: string;
  sourceOrder: number;
  startNodeKey: NodeKey;
  startOffset: number;
  value?: unknown;
}>;

export type InlineReplaceSlice<TWidget = unknown> = Readonly<{
  attributes?: DecorationAttributes;
  end: number;
  identity: string;
  isContinuation: boolean;
  key: string;
  render?: () => TWidget;
  start: number;
  value?: unknown;
}>;

export type CompiledBlockWidget<TWidget = unknown> = Readonly<{
  as: DecorationBlockTag;
  attributes?: DecorationAttributes;
  containerKey: DecorationContainerKey;
  identity: string;
  key: string;
  render: () => TWidget;
  side: number;
  sourceId: string;
  sourceOrder: number;
  targetNodeKey: NodeKey;
  value?: unknown;
}>;

export type CompiledBlockReplace<TWidget = unknown> = Readonly<{
  as: DecorationBlockTag;
  attributes?: DecorationAttributes;
  containerKey: DecorationContainerKey;
  coveredNodeKeys: readonly NodeKey[];
  fromNodeKey: NodeKey;
  identity: string;
  key: string;
  render?: () => TWidget;
  sourceId: string;
  sourceOrder: number;
  toNodeKey: NodeKey;
  value?: unknown;
}>;

export type CompiledAtomicRange = Readonly<{
  coveredNodeKeys: readonly NodeKey[];
  endNodeKey: NodeKey;
  endOffset: number;
  identity: string;
  key: string;
  sourceId: string;
  sourceOrder: number;
  startNodeKey: NodeKey;
  startOffset: number;
}>;

export type ResolvedAtomicInterval = Readonly<{
  end: Point;
  identity: string;
  kind: 'atomic' | 'inline-replace';
  start: Point;
}>;

export type ResolvedBlockFold<TWidget = unknown> = Readonly<{
  as: DecorationBlockTag;
  attributes?: DecorationAttributes;
  boundaryId: string;
  containerKey: DecorationContainerKey;
  coveredNodeKeys: readonly NodeKey[];
  coveredPaths: readonly Path[];
  fromIndex: number;
  fromNodeKey: NodeKey;
  identity: string;
  key: string;
  parentPath: Path;
  render?: () => TWidget;
  toIndex: number;
  toNodeKey: NodeKey;
  value?: unknown;
}>;

export type TextStructuralDecorations<TWidget = unknown> = Readonly<{
  hasAtomic: boolean;
  replaces: ReadonlyArray<InlineReplaceSlice<TWidget>>;
  widgets: ReadonlyArray<CompiledInlineWidget<TWidget>>;
}>;

export type BlockWidgetPair<TWidget = unknown> = Readonly<{
  after: ReadonlyArray<CompiledBlockWidget<TWidget>>;
  before: ReadonlyArray<CompiledBlockWidget<TWidget>>;
}>;

export type ContainerBlockDecorations<TWidget = unknown> = Readonly<{
  folds: ReadonlyArray<ResolvedBlockFold<TWidget>>;
  widgetsByTargetKey: ReadonlyMap<NodeKey, BlockWidgetPair<TWidget>>;
}>;

export type ArbitratedStructuralDecorations<TWidget = unknown> = Readonly<{
  atomicIntervals: readonly ResolvedAtomicInterval[];
  blockByContainerKey: ReadonlyMap<
    DecorationContainerKey,
    ContainerBlockDecorations<TWidget>
  >;
  blockFolds: ReadonlyArray<ResolvedBlockFold<TWidget>>;
  foldedNodeKeys: ReadonlySet<NodeKey>;
  hasAnyStructural: boolean;
  inlineReplaceRanges: ReadonlyArray<Readonly<{ end: Point; start: Point }>>;
  structuralTextKeys: ReadonlySet<NodeKey>;
  textByNodeKey: ReadonlyMap<NodeKey, TextStructuralDecorations<TWidget>>;
}>;

export const EMPTY_TEXT_STRUCTURAL_DECORATIONS: TextStructuralDecorations<never> =
  Object.freeze({
    hasAtomic: false,
    replaces: Object.freeze([]),
    widgets: Object.freeze([]),
  });

export const EMPTY_CONTAINER_BLOCK_DECORATIONS: ContainerBlockDecorations<never> =
  Object.freeze({
    folds: Object.freeze([]),
    widgetsByTargetKey: new Map(),
  });

export const EMPTY_ARBITRATED_STRUCTURAL: ArbitratedStructuralDecorations<never> =
  Object.freeze({
    atomicIntervals: Object.freeze([]),
    blockByContainerKey: new Map(),
    blockFolds: Object.freeze([]),
    foldedNodeKeys: new Set<NodeKey>(),
    hasAnyStructural: false,
    inlineReplaceRanges: Object.freeze([]),
    structuralTextKeys: new Set<NodeKey>(),
    textByNodeKey: new Map(),
  });

const areStylesEqual = (
  left: Readonly<Record<string, unknown>> | undefined,
  right: Readonly<Record<string, unknown>> | undefined
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  const leftKeys = Object.keys(left);

  return (
    leftKeys.length === Object.keys(right).length &&
    leftKeys.every((key) => Object.is(left[key], right[key]))
  );
};

export const areOptionalDecorationAttributesEqual = (
  left: DecorationAttributes | undefined,
  right: DecorationAttributes | undefined
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  const leftKeys = Object.keys(left);

  if (leftKeys.length !== Object.keys(right).length) return false;

  return leftKeys.every((key) => {
    const leftVal = (left as Record<string, unknown>)[key];
    const rightVal = (right as Record<string, unknown>)[key];

    return key === 'style'
      ? areStylesEqual(
          leftVal as Readonly<Record<string, unknown>> | undefined,
          rightVal as Readonly<Record<string, unknown>> | undefined
        )
      : Object.is(leftVal, rightVal);
  });
};

const areRenderPayloadsEqual = (
  left: Readonly<{ render?: () => unknown; value?: unknown }>,
  right: Readonly<{ render?: () => unknown; value?: unknown }>
): boolean => {
  if (left.value !== undefined || right.value !== undefined) {
    return (
      Boolean(left.render) === Boolean(right.render) &&
      Object.is(left.value, right.value)
    );
  }

  return Object.is(left.render, right.render);
};

export const areNodeDecorationsEqual = (
  left: readonly CompiledNodeDecoration[],
  right: readonly CompiledNodeDecoration[]
): boolean =>
  left === right ||
  (left.length === right.length &&
    left.every((item, index) => {
      const other = right[index];

      return (
        item === other ||
        (!!other &&
          item.identity === other.identity &&
          item.nodeKey === other.nodeKey &&
          areOptionalDecorationAttributesEqual(
            item.attributes,
            other.attributes
          ))
      );
    }));

export const areInlineWidgetsEqual = (
  left: CompiledInlineWidget,
  right: CompiledInlineWidget
): boolean =>
  left === right ||
  (left.identity === right.identity &&
    left.nodeKey === right.nodeKey &&
    left.offset === right.offset &&
    left.side === right.side &&
    areOptionalDecorationAttributesEqual(left.attributes, right.attributes) &&
    areRenderPayloadsEqual(left, right));

export const areInlineReplaceSlicesEqual = (
  left: InlineReplaceSlice,
  right: InlineReplaceSlice
): boolean =>
  left === right ||
  (left.identity === right.identity &&
    left.start === right.start &&
    left.end === right.end &&
    left.isContinuation === right.isContinuation &&
    areOptionalDecorationAttributesEqual(left.attributes, right.attributes) &&
    areRenderPayloadsEqual(left, right));

export const areTextStructuralDecorationsEqual = (
  left: TextStructuralDecorations,
  right: TextStructuralDecorations
): boolean =>
  left === right ||
  (left.hasAtomic === right.hasAtomic &&
    left.widgets.length === right.widgets.length &&
    left.replaces.length === right.replaces.length &&
    left.widgets.every((widget, index) =>
      areInlineWidgetsEqual(widget, right.widgets[index])
    ) &&
    left.replaces.every((replace, index) =>
      areInlineReplaceSlicesEqual(replace, right.replaces[index])
    ));

const areBlockWidgetsEqual = (
  left: CompiledBlockWidget,
  right: CompiledBlockWidget
): boolean =>
  left === right ||
  (left.identity === right.identity &&
    left.as === right.as &&
    left.side === right.side &&
    left.targetNodeKey === right.targetNodeKey &&
    areOptionalDecorationAttributesEqual(left.attributes, right.attributes) &&
    areRenderPayloadsEqual(left, right));

const areBlockFoldsEqual = (
  left: ResolvedBlockFold,
  right: ResolvedBlockFold
): boolean =>
  left === right ||
  (left.identity === right.identity &&
    left.as === right.as &&
    left.fromNodeKey === right.fromNodeKey &&
    left.toNodeKey === right.toNodeKey &&
    left.fromIndex === right.fromIndex &&
    left.toIndex === right.toIndex &&
    left.coveredNodeKeys.length === right.coveredNodeKeys.length &&
    left.coveredNodeKeys.every(
      (key, index) => key === right.coveredNodeKeys[index]
    ) &&
    areOptionalDecorationAttributesEqual(left.attributes, right.attributes) &&
    areRenderPayloadsEqual(left, right));

export const areContainerBlockDecorationsEqual = (
  left: ContainerBlockDecorations,
  right: ContainerBlockDecorations
): boolean => {
  if (left === right) return true;
  if (
    left.folds.length !== right.folds.length ||
    left.widgetsByTargetKey.size !== right.widgetsByTargetKey.size
  ) {
    return false;
  }
  for (let index = 0; index < left.folds.length; index++) {
    if (!areBlockFoldsEqual(left.folds[index], right.folds[index])) {
      return false;
    }
  }
  for (const [targetKey, leftPair] of left.widgetsByTargetKey) {
    const rightPair = right.widgetsByTargetKey.get(targetKey);

    if (!rightPair) return false;
    if (
      leftPair.before.length !== rightPair.before.length ||
      leftPair.after.length !== rightPair.after.length
    ) {
      return false;
    }
    for (let i = 0; i < leftPair.before.length; i++) {
      if (!areBlockWidgetsEqual(leftPair.before[i], rightPair.before[i])) {
        return false;
      }
    }
    for (let i = 0; i < leftPair.after.length; i++) {
      if (!areBlockWidgetsEqual(leftPair.after[i], rightPair.after[i])) {
        return false;
      }
    }
  }

  return true;
};

const getDescendantAtPath = (
  snapshot: Readonly<{ children: readonly Descendant[] }>,
  path: Path
): Descendant | null => {
  if (path.length === 0) return null;
  let node =
    childAtPathIndex(rootNodesOf(snapshot, 'children'), path[0]) ?? null;

  for (let index = 1; index < path.length; index++) {
    if (!node || !NodeApi.isElement(node)) return null;
    node = node.children[path[index]] ?? null;
  }

  return node;
};

const collectSubtreeKeys = (
  snapshot: EditorSnapshot,
  node: Descendant,
  path: Path,
  allKeys: Set<NodeKey>,
  textKeys?: Set<NodeKey>
) => {
  const key = snapshot.index.keyAt(path);

  if (key) {
    allKeys.add(key);
    if (textKeys && NodeApi.isText(node)) textKeys.add(key);
  }
  if (NodeApi.isElement(node)) {
    for (let index = 0; index < node.children.length; index++) {
      collectSubtreeKeys(
        snapshot,
        node.children[index],
        [...path, index],
        allKeys,
        textKeys
      );
    }
  }
};

const countDocumentTextKeys = (
  snapshot: EditorSnapshot,
  rootChildren: Readonly<{
    forEach: (visit: (node: Descendant, index: number) => void) => void;
  }>
): number => {
  let count = 0;
  const visit = (node: Descendant, path: Path) => {
    if (NodeApi.isText(node)) {
      if (snapshot.index.keyAt(path)) count += 1;

      return;
    }
    if (NodeApi.isElement(node)) {
      for (let index = 0; index < node.children.length; index++) {
        visit(node.children[index], [...path, index]);
      }
    }
  };

  rootChildren.forEach((node, index) => {
    visit(node, [index]);
  });

  return count;
};

const withPublicRoot = (point: Point, root: RootKey): Point =>
  root === 'main' ? point : { ...point, root };

/**
 * Pure whole-range arbitration for block folds, block widgets, inline replaces,
 * inline widgets, and non-coalescing atomic intervals on one view snapshot.
 */
export const arbitrateStructuralDecorations = <TWidget = unknown>({
  atomicRanges,
  blockReplaces,
  blockWidgets,
  inlineReplaces,
  inlineWidgets,
  publicRoot = 'main',
  snapshot,
}: Readonly<{
  atomicRanges: readonly CompiledAtomicRange[];
  blockReplaces: ReadonlyArray<CompiledBlockReplace<TWidget>>;
  blockWidgets: ReadonlyArray<CompiledBlockWidget<TWidget>>;
  inlineReplaces: ReadonlyArray<CompiledInlineReplaceRecord<TWidget>>;
  inlineWidgets: ReadonlyArray<CompiledInlineWidget<TWidget>>;
  publicRoot?: RootKey;
  snapshot: EditorSnapshot;
}>): ArbitratedStructuralDecorations<TWidget> => {
  if (
    atomicRanges.length === 0 &&
    blockReplaces.length === 0 &&
    blockWidgets.length === 0 &&
    inlineReplaces.length === 0 &&
    inlineWidgets.length === 0
  ) {
    return EMPTY_ARBITRATED_STRUCTURAL;
  }

  const rootChildren = rootNodesOf(snapshot, 'children');
  const foldedNodeKeys = new Set<NodeKey>();
  const acceptedBlockFolds: Array<ResolvedBlockFold<TWidget>> = [];
  const foldsByContainer = new Map<
    DecorationContainerKey,
    Array<ResolvedBlockFold<TWidget>>
  >();

  // 1. Arbitrate block folds per container (parent-first by path depth so outer
  //    folds suppress nested folds).
  type BlockFoldCandidate = Readonly<{
    containerKey: DecorationContainerKey;
    coveredNodeKeys: readonly NodeKey[];
    coveredPaths: readonly Path[];
    fromIndex: number;
    parentPath: Path;
    record: CompiledBlockReplace<TWidget>;
    toIndex: number;
  }>;

  const blockCandidates: BlockFoldCandidate[] = [];

  for (const record of blockReplaces) {
    const fromPath = snapshot.index.pathOf(record.fromNodeKey);
    const toPath = snapshot.index.pathOf(record.toNodeKey);

    if (!fromPath || !toPath || fromPath.length === 0) continue;
    if (
      fromPath.length !== toPath.length ||
      !PathApi.equals(fromPath.slice(0, -1), toPath.slice(0, -1))
    ) {
      continue;
    }
    const fromIndex = fromPath.at(-1) as number;
    const toIndex = toPath.at(-1) as number;

    if (fromIndex > toIndex) continue;
    const parentPath = fromPath.slice(0, -1);
    const containerKey: DecorationContainerKey =
      parentPath.length === 0
        ? ROOT_CONTAINER_KEY
        : (snapshot.index.keyAt(parentPath) ?? ROOT_CONTAINER_KEY);

    if (parentPath.length > 0 && containerKey === ROOT_CONTAINER_KEY) continue;

    const coveredPaths: Path[] = [];
    const coveredNodeKeys: NodeKey[] = [];
    let valid = true;

    for (let index = fromIndex; index <= toIndex; index++) {
      const childPath = [...parentPath, index];
      const childKey = snapshot.index.keyAt(childPath);

      if (!childKey) {
        valid = false;
        break;
      }
      coveredPaths.push(childPath);
      coveredNodeKeys.push(childKey);
    }
    if (!valid || coveredNodeKeys.length === 0) continue;

    blockCandidates.push({
      containerKey,
      coveredNodeKeys,
      coveredPaths,
      fromIndex,
      parentPath,
      record,
      toIndex,
    });
  }

  blockCandidates.sort((left, right) => {
    const depthDiff = left.parentPath.length - right.parentPath.length;

    if (depthDiff !== 0) return depthDiff;
    const parentDiff = PathApi.compare(left.parentPath, right.parentPath);

    if (parentDiff !== 0) return parentDiff;
    if (left.fromIndex !== right.fromIndex) {
      return left.fromIndex - right.fromIndex;
    }
    if (left.toIndex !== right.toIndex) return right.toIndex - left.toIndex;
    if (left.record.sourceOrder !== right.record.sourceOrder) {
      return left.record.sourceOrder - right.record.sourceOrder;
    }

    return left.record.key.localeCompare(right.record.key);
  });

  const maxAcceptedToByContainer = new Map<DecorationContainerKey, number>();
  const foldedTextKeys = new Set<NodeKey>();
  const totalTextKeys =
    blockCandidates.length > 0
      ? countDocumentTextKeys(snapshot, rootChildren)
      : 0;
  let rootFoldedCount = 0;

  for (const candidate of blockCandidates) {
    // Suppress nested folds inside an already-folded ancestor block.
    if (
      candidate.containerKey !== ROOT_CONTAINER_KEY &&
      foldedNodeKeys.has(candidate.containerKey)
    ) {
      continue;
    }
    if (candidate.coveredNodeKeys.some((key) => foldedNodeKeys.has(key))) {
      continue;
    }

    const maxAcceptedTo =
      maxAcceptedToByContainer.get(candidate.containerKey) ?? -1;

    if (candidate.fromIndex <= maxAcceptedTo) continue;

    // Never allow root-level or nested folds to hide every editable text host
    // in the document.
    if (
      candidate.containerKey === ROOT_CONTAINER_KEY &&
      rootFoldedCount + candidate.coveredNodeKeys.length >= rootChildren.length
    ) {
      continue;
    }

    const candidateNodeKeys = new Set<NodeKey>();
    const candidateTextKeys = new Set<NodeKey>();

    for (const childPath of candidate.coveredPaths) {
      const childNode = getDescendantAtPath(snapshot, childPath);

      if (childNode) {
        collectSubtreeKeys(
          snapshot,
          childNode,
          childPath,
          candidateNodeKeys,
          candidateTextKeys
        );
      }
    }

    if (totalTextKeys > 0) {
      let newlyFoldedTextCount = 0;

      for (const textKey of candidateTextKeys) {
        if (!foldedTextKeys.has(textKey)) newlyFoldedTextCount += 1;
      }
      if (foldedTextKeys.size + newlyFoldedTextCount >= totalTextKeys) {
        continue;
      }
    }

    maxAcceptedToByContainer.set(candidate.containerKey, candidate.toIndex);
    if (candidate.containerKey === ROOT_CONTAINER_KEY) {
      rootFoldedCount += candidate.coveredNodeKeys.length;
    }
    for (const nodeKey of candidateNodeKeys) foldedNodeKeys.add(nodeKey);
    for (const textKey of candidateTextKeys) foldedTextKeys.add(textKey);

    const resolved: ResolvedBlockFold<TWidget> = Object.freeze({
      as: candidate.record.as,
      attributes: candidate.record.attributes,
      boundaryId: `decoration-fold:${candidate.record.identity}`,
      containerKey: candidate.containerKey,
      coveredNodeKeys: Object.freeze(candidate.coveredNodeKeys),
      coveredPaths: Object.freeze(candidate.coveredPaths),
      fromIndex: candidate.fromIndex,
      fromNodeKey: candidate.record.fromNodeKey,
      identity: candidate.record.identity,
      key: candidate.record.key,
      parentPath: candidate.parentPath,
      render: candidate.record.render,
      toIndex: candidate.toIndex,
      toNodeKey: candidate.record.toNodeKey,
      value: candidate.record.value,
    });

    acceptedBlockFolds.push(resolved);
    const list = foldsByContainer.get(candidate.containerKey) ?? [];

    list.push(resolved);
    foldsByContainer.set(candidate.containerKey, list);
  }

  // 2. Arbitrate block widgets (skip targets inside folded blocks).
  const widgetsByContainer = new Map<
    DecorationContainerKey,
    Map<
      NodeKey,
      {
        after: Array<CompiledBlockWidget<TWidget>>;
        before: Array<CompiledBlockWidget<TWidget>>;
      }
    >
  >();

  for (const widget of blockWidgets) {
    if (foldedNodeKeys.has(widget.targetNodeKey)) continue;
    const targetPath = snapshot.index.pathOf(widget.targetNodeKey);

    if (!targetPath || targetPath.length === 0) continue;
    const parentPath = targetPath.slice(0, -1);
    const containerKey: DecorationContainerKey =
      parentPath.length === 0
        ? ROOT_CONTAINER_KEY
        : (snapshot.index.keyAt(parentPath) ?? ROOT_CONTAINER_KEY);

    if (parentPath.length > 0 && containerKey === ROOT_CONTAINER_KEY) continue;
    if (
      containerKey !== ROOT_CONTAINER_KEY &&
      foldedNodeKeys.has(containerKey)
    ) {
      continue;
    }

    let byTarget = widgetsByContainer.get(containerKey);

    if (!byTarget) {
      byTarget = new Map();
      widgetsByContainer.set(containerKey, byTarget);
    }
    let pair = byTarget.get(widget.targetNodeKey);

    if (!pair) {
      pair = { after: [], before: [] };
      byTarget.set(widget.targetNodeKey, pair);
    }
    if (widget.side < 0) pair.before.push(widget);
    else pair.after.push(widget);
  }

  const sortBlockWidgets = (list: Array<CompiledBlockWidget<TWidget>>) =>
    list.sort((left, right) => {
      if (left.side !== right.side) return left.side - right.side;
      if (left.sourceOrder !== right.sourceOrder) {
        return left.sourceOrder - right.sourceOrder;
      }

      return left.key.localeCompare(right.key);
    });

  const blockByContainerKey = new Map<
    DecorationContainerKey,
    ContainerBlockDecorations<TWidget>
  >();
  const allContainerKeys = new Set<DecorationContainerKey>([
    ...foldsByContainer.keys(),
    ...widgetsByContainer.keys(),
  ]);

  for (const containerKey of allContainerKeys) {
    const folds = Object.freeze(foldsByContainer.get(containerKey) ?? []);
    const rawMap = widgetsByContainer.get(containerKey);
    const widgetsByTargetKey = new Map<NodeKey, BlockWidgetPair<TWidget>>();

    if (rawMap) {
      for (const [targetKey, pair] of rawMap) {
        widgetsByTargetKey.set(
          targetKey,
          Object.freeze({
            after: Object.freeze(sortBlockWidgets(pair.after)),
            before: Object.freeze(sortBlockWidgets(pair.before)),
          })
        );
      }
    }
    blockByContainerKey.set(
      containerKey,
      Object.freeze({
        folds,
        widgetsByTargetKey,
      })
    );
  }

  // 3. Whole-range inline replace arbitration BEFORE per-text slicing.
  type InlineReplaceCandidate = Readonly<{
    end: Point;
    record: CompiledInlineReplaceRecord<TWidget>;
    segments: ReadonlyArray<
      Readonly<{
        end: number;
        nodeKey: NodeKey;
        start: number;
      }>
    >;
    start: Point;
  }>;

  const inlineReplaceCandidates: InlineReplaceCandidate[] = [];

  for (const record of inlineReplaces) {
    if (
      foldedNodeKeys.has(record.startNodeKey) ||
      foldedNodeKeys.has(record.endNodeKey)
    ) {
      continue;
    }
    const startPath = snapshot.index.pathOf(record.startNodeKey);
    const endPath = snapshot.index.pathOf(record.endNodeKey);

    if (!startPath || !endPath) continue;
    const startNode = getDescendantAtPath(snapshot, startPath);
    const endNode = getDescendantAtPath(snapshot, endPath);

    if (!NodeApi.isText(startNode) || !NodeApi.isText(endNode)) continue;
    if (
      record.startOffset < 0 ||
      record.startOffset > startNode.text.length ||
      record.endOffset < 0 ||
      record.endOffset > endNode.text.length
    ) {
      continue;
    }
    const start = withPublicRoot(
      { offset: record.startOffset, path: startPath },
      publicRoot
    );
    const end = withPublicRoot(
      { offset: record.endOffset, path: endPath },
      publicRoot
    );

    if (PointApi.compare(start, end) >= 0) continue;

    // Re-validate every segment against the current snapshot.
    const liveSegments: Array<
      Readonly<{ end: number; nodeKey: NodeKey; start: number }>
    > = [];
    let valid = true;

    for (const seg of record.segments) {
      if (foldedNodeKeys.has(seg.nodeKey)) {
        valid = false;
        break;
      }
      const segPath = snapshot.index.pathOf(seg.nodeKey);
      const segNode = segPath && getDescendantAtPath(snapshot, segPath);

      if (
        !segNode ||
        !NodeApi.isText(segNode) ||
        seg.start < 0 ||
        seg.end > segNode.text.length ||
        seg.end <= seg.start
      ) {
        valid = false;
        break;
      }
      liveSegments.push(seg);
    }
    if (!valid || liveSegments.length === 0) continue;

    inlineReplaceCandidates.push({
      end,
      record,
      segments: liveSegments,
      start,
    });
  }

  inlineReplaceCandidates.sort((left, right) => {
    const startDiff = PointApi.compare(left.start, right.start);

    if (startDiff !== 0) return startDiff;
    const endDiff = PointApi.compare(right.end, left.end);

    if (endDiff !== 0) return endDiff;
    if (left.record.sourceOrder !== right.record.sourceOrder) {
      return left.record.sourceOrder - right.record.sourceOrder;
    }

    return left.record.key.localeCompare(right.record.key);
  });

  const acceptedInlineReplaces: InlineReplaceCandidate[] = [];
  let maxAcceptedEnd: Point | null = null;

  for (const candidate of inlineReplaceCandidates) {
    // Reject only on strict positive overlap; touching adjacent replaces are both kept.
    if (
      maxAcceptedEnd !== null &&
      PointApi.compare(candidate.start, maxAcceptedEnd) < 0
    ) {
      continue;
    }
    acceptedInlineReplaces.push(candidate);
    maxAcceptedEnd = candidate.end;
  }

  const replacesByNodeKey = new Map<
    NodeKey,
    Array<InlineReplaceSlice<TWidget>>
  >();
  const inlineReplaceRanges: Array<Readonly<{ end: Point; start: Point }>> = [];
  const atomicTextKeys = new Set<NodeKey>();
  const atomicCandidates: ResolvedAtomicInterval[] = [];

  for (const accepted of acceptedInlineReplaces) {
    inlineReplaceRanges.push(
      Object.freeze({ end: accepted.end, start: accepted.start })
    );
    atomicCandidates.push(
      Object.freeze({
        end: accepted.end,
        identity: accepted.record.identity,
        kind: 'inline-replace',
        start: accepted.start,
      })
    );
    for (let index = 0; index < accepted.segments.length; index++) {
      const seg = accepted.segments[index];
      const isContinuation = index > 0;
      const slice: InlineReplaceSlice<TWidget> = Object.freeze({
        attributes: isContinuation ? undefined : accepted.record.attributes,
        end: seg.end,
        identity: accepted.record.identity,
        isContinuation,
        key: accepted.record.key,
        render: isContinuation ? undefined : accepted.record.render,
        start: seg.start,
        value: isContinuation ? undefined : accepted.record.value,
      });
      const list = replacesByNodeKey.get(seg.nodeKey) ?? [];

      list.push(slice);
      replacesByNodeKey.set(seg.nodeKey, list);
      atomicTextKeys.add(seg.nodeKey);
    }
  }

  // 4. Inline widgets (suppress widgets strictly inside accepted inline replaces or folded blocks).
  const widgetsByNodeKey = new Map<
    NodeKey,
    Array<CompiledInlineWidget<TWidget>>
  >();

  for (const widget of inlineWidgets) {
    if (foldedNodeKeys.has(widget.nodeKey)) continue;
    const path = snapshot.index.pathOf(widget.nodeKey);
    const node = path && getDescendantAtPath(snapshot, path);

    if (!path || !node || !NodeApi.isText(node)) continue;
    if (widget.offset < 0 || widget.offset > node.text.length) continue;

    const point = withPublicRoot({ offset: widget.offset, path }, publicRoot);
    const insideReplace = acceptedInlineReplaces.some(
      (accepted) =>
        PointApi.compare(point, accepted.start) > 0 &&
        PointApi.compare(point, accepted.end) < 0
    );

    if (insideReplace) continue;

    const list = widgetsByNodeKey.get(widget.nodeKey) ?? [];

    list.push(widget);
    widgetsByNodeKey.set(widget.nodeKey, list);
  }

  // 5. Standalone atomic ranges (non-coalescing on adjacency; merge only strict overlap).
  for (const atomic of atomicRanges) {
    if (
      foldedNodeKeys.has(atomic.startNodeKey) ||
      foldedNodeKeys.has(atomic.endNodeKey)
    ) {
      continue;
    }
    const startPath = snapshot.index.pathOf(atomic.startNodeKey);
    const endPath = snapshot.index.pathOf(atomic.endNodeKey);

    if (!startPath || !endPath) continue;
    const startNode = getDescendantAtPath(snapshot, startPath);
    const endNode = getDescendantAtPath(snapshot, endPath);

    if (!NodeApi.isText(startNode) || !NodeApi.isText(endNode)) continue;
    if (
      atomic.startOffset < 0 ||
      atomic.startOffset > startNode.text.length ||
      atomic.endOffset < 0 ||
      atomic.endOffset > endNode.text.length
    ) {
      continue;
    }
    const start = withPublicRoot(
      { offset: atomic.startOffset, path: startPath },
      publicRoot
    );
    const end = withPublicRoot(
      { offset: atomic.endOffset, path: endPath },
      publicRoot
    );

    if (PointApi.compare(start, end) >= 0) continue;

    atomicCandidates.push(
      Object.freeze({
        end,
        identity: atomic.identity,
        kind: 'atomic',
        start,
      })
    );
    for (const coveredKey of atomic.coveredNodeKeys) {
      atomicTextKeys.add(coveredKey);
    }
  }

  atomicCandidates.sort((left, right) => {
    const startDiff = PointApi.compare(left.start, right.start);

    if (startDiff !== 0) return startDiff;

    return PointApi.compare(right.end, left.end);
  });

  const mergedAtomics: ResolvedAtomicInterval[] = [];

  for (const candidate of atomicCandidates) {
    const prev = mergedAtomics.at(-1);

    // Merge ONLY on strict positive overlap (prev.start < candidate.end && candidate.start < prev.end).
    // Touching intervals (candidate.start === prev.end) stay distinct so the caret can stop between them
    // and single Backspace deletes only the adjacent atom.
    if (prev && PointApi.compare(candidate.start, prev.end) < 0) {
      if (PointApi.compare(candidate.end, prev.end) > 0) {
        mergedAtomics[mergedAtomics.length - 1] = Object.freeze({
          end: candidate.end,
          identity: prev.identity,
          kind:
            prev.kind === 'inline-replace' ||
            candidate.kind === 'inline-replace'
              ? 'inline-replace'
              : 'atomic',
          start: prev.start,
        });
      }
      continue;
    }
    mergedAtomics.push(candidate);
  }

  // 6. Finalize per-text structural buckets.
  const textByNodeKey = new Map<NodeKey, TextStructuralDecorations<TWidget>>();
  const allTextKeys = new Set<NodeKey>([
    ...replacesByNodeKey.keys(),
    ...widgetsByNodeKey.keys(),
    ...atomicTextKeys,
  ]);

  for (const nodeKey of allTextKeys) {
    const replaces = replacesByNodeKey.get(nodeKey) ?? [];
    const rawWidgets = widgetsByNodeKey.get(nodeKey) ?? [];
    let widgets = rawWidgets;

    if (rawWidgets.length > 1) {
      const nonDefaultOffsets = new Set<number>();

      for (const widget of rawWidgets) {
        if (
          widget.attributes?.['data-editor-multi-range-caret'] === undefined
        ) {
          nonDefaultOffsets.add(widget.offset);
        }
      }

      if (nonDefaultOffsets.size > 0) {
        widgets = rawWidgets.filter(
          (widget) =>
            widget.attributes?.['data-editor-multi-range-caret'] ===
              undefined || !nonDefaultOffsets.has(widget.offset)
        );
      }
    }

    replaces.sort((left, right) => left.start - right.start);
    widgets.sort((left, right) => {
      if (left.offset !== right.offset) return left.offset - right.offset;
      if (left.side !== right.side) return left.side - right.side;
      if (left.sourceOrder !== right.sourceOrder) {
        return left.sourceOrder - right.sourceOrder;
      }

      return left.key.localeCompare(right.key);
    });

    textByNodeKey.set(
      nodeKey,
      Object.freeze({
        hasAtomic: atomicTextKeys.has(nodeKey),
        replaces: Object.freeze(replaces),
        widgets: Object.freeze(widgets),
      })
    );
  }

  const structuralTextKeys = new Set<NodeKey>([
    ...replacesByNodeKey.keys(),
    ...widgetsByNodeKey.keys(),
    ...atomicTextKeys,
  ]);

  return Object.freeze({
    atomicIntervals: Object.freeze(mergedAtomics),
    blockByContainerKey,
    blockFolds: Object.freeze(acceptedBlockFolds),
    foldedNodeKeys,
    hasAnyStructural:
      mergedAtomics.length > 0 ||
      blockByContainerKey.size > 0 ||
      structuralTextKeys.size > 0,
    inlineReplaceRanges: Object.freeze(inlineReplaceRanges),
    structuralTextKeys,
    textByNodeKey,
  });
};
