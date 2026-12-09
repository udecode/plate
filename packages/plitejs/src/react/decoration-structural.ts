import {
  type BlockReplaceMaterializePayload,
  type Decoration,
  type DecorationAttributes,
  type DecorationBlockTag,
  type Descendant,
  type EditorCommit,
  type EditorSnapshot,
  NodeApi,
  type NodeDecorationAttributes,
  type NodeKey,
  type Path,
  PathApi,
  type Point,
  PointApi,
  type Range,
  RangeApi,
  type RootKey,
} from '..';
import { childAtPathIndex, rootNodesOf } from '../core/change/document-index';
import { getReaderRange } from '../internal/root-location';
import { projectRangeInSnapshot } from './editable/runtime-editor-api';

export const ROOT_CONTAINER_KEY = '__editor_root__' as const;
export type DecorationContainerKey = NodeKey | typeof ROOT_CONTAINER_KEY;

const VALID_DECORATION_BLOCK_TAGS: ReadonlySet<DecorationBlockTag> =
  new Set<DecorationBlockTag>(['div', 'li', 'span', 'tr']);

const RESERVED_DECORATION_HOST_ATTRIBUTES: ReadonlySet<string> = new Set([
  'contenteditable',
  'data-editor-decoration-anchor',
  'data-editor-decoration-block',
  'data-editor-decoration-key',
  'data-editor-decoration-offset',
  'data-editor-decoration-replace',
  'data-editor-decoration-side',
  'data-editor-decoration-widget',
  'data-editor-dom-sync',
  'data-editor-focused',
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
  'data-editor-selected',
  'data-editor-selection-mode',
  'data-editor-string',
  'data-editor-text-flow',
  'data-editor-text-flow-host',
  'data-editor-zero-width',
]);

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

type CompiledInlineReplaceSegment = Readonly<{
  end: number;
  nodeKey: NodeKey;
  start: number;
}>;

type CompiledInlineReplaceRecord<TWidget = unknown> = Readonly<{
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

type CompiledBlockReplace<TWidget = unknown> = Readonly<{
  as: DecorationBlockTag;
  attributes?: DecorationAttributes;
  containerKey: DecorationContainerKey;
  copyPolicy: 'exclude' | 'model';
  coverageReason: 'app-collapse' | 'app-hidden';
  coveredNodeKeys: readonly NodeKey[];
  fromNodeKey: NodeKey;
  identity: string;
  key: string;
  onMaterialize?: (payload: BlockReplaceMaterializePayload) => void;
  render?: () => TWidget;
  sourceId: string;
  sourceOrder: number;
  toNodeKey: NodeKey;
  value?: unknown;
}>;

type CompiledAtomicRange = Readonly<{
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
  copyPolicy: 'exclude' | 'model';
  coverageReason: 'app-collapse' | 'app-hidden';
  coveredNodeKeys: readonly NodeKey[];
  coveredPaths: readonly Path[];
  fromIndex: number;
  fromNodeKey: NodeKey;
  identity: string;
  key: string;
  onMaterialize?: (payload: BlockReplaceMaterializePayload) => void;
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

type BlockWidgetPair<TWidget = unknown> = Readonly<{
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

export const makeDecorationIdentity = (sourceId: string, key: string) =>
  `${sourceId.length}:${sourceId}:${key}`;

export type KeyedListenerRegistry<K> = Readonly<{
  clear: () => void;
  collect: (keys: Iterable<K>, target: Set<() => void>) => void;
  size: () => number;
  subscribe: (
    key: K,
    listener: () => void,
    onDelta?: (delta: 1 | -1) => void
  ) => () => void;
}>;

export const createKeyedListenerRegistry = <K>(): KeyedListenerRegistry<K> => {
  const byKey = new Map<K, (() => void) | Set<() => void>>();

  return {
    clear() {
      byKey.clear();
    },
    collect(keys, target) {
      if (byKey.size === 0) return;
      for (const key of keys) {
        const entry = byKey.get(key);

        if (typeof entry === 'function') {
          target.add(entry);
        } else if (entry) {
          for (const listener of entry) target.add(listener);
        }
      }
    },
    size: () => byKey.size,
    subscribe(key, listener, onDelta) {
      const existing = byKey.get(key);

      if (!existing) {
        byKey.set(key, listener);
      } else if (typeof existing === 'function') {
        if (existing !== listener) {
          byKey.set(key, new Set([existing, listener]));
        }
      } else {
        existing.add(listener);
      }
      onDelta?.(1);
      let active = true;

      return () => {
        if (!active) return;

        active = false;
        onDelta?.(-1);
        const current = byKey.get(key);

        if (current === listener) {
          byKey.delete(key);
        } else if (current && typeof current !== 'function') {
          current.delete(listener);
          if (current.size === 0) byKey.delete(key);
        }
      };
    },
  };
};

export type ReverseDepIndex<K> = Readonly<{
  byDep: Map<K, Set<NodeKey>>;
  byInput: Map<NodeKey, readonly K[]>;
  set: (inputKey: NodeKey, deps: readonly K[] | undefined) => void;
}>;

export const createReverseDepIndex = <K>(): ReverseDepIndex<K> => {
  const byInput = new Map<NodeKey, readonly K[]>();
  const byDep = new Map<K, Set<NodeKey>>();

  return {
    byDep,
    byInput,
    set(inputKey, deps) {
      const previous = byInput.get(inputKey);

      if (previous) {
        for (const depKey of previous) {
          const owners = byDep.get(depKey);

          owners?.delete(inputKey);
          if (owners?.size === 0) byDep.delete(depKey);
        }
        byInput.delete(inputKey);
      }
      if (!deps || deps.length === 0) return;

      byInput.set(inputKey, deps);
      for (const depKey of deps) {
        let owners = byDep.get(depKey);

        if (!owners) {
          owners = new Set();
          byDep.set(depKey, owners);
        }
        owners.add(inputKey);
      }
    },
  };
};

const isReservedHostAttribute = (name: string): boolean => {
  if (RESERVED_DECORATION_HOST_ATTRIBUTES.has(name)) return true;
  if (name.length < 15) return false;
  const c0 = name.charCodeAt(0);

  if (c0 !== 67 && c0 !== 99 && c0 !== 68 && c0 !== 100) return false;
  if (c0 === 100 && name.charCodeAt(5) !== 101 && name.charCodeAt(5) !== 69) {
    return false;
  }

  return RESERVED_DECORATION_HOST_ATTRIBUTES.has(name.toLowerCase());
};

export const immutableDecorationAttributes =
  new WeakSet<DecorationAttributes>();

const cloneValidatedAttributes = <T extends object>(
  attributes: T,
  allowClassName: boolean
): T => {
  if (
    !allowClassName &&
    (!attributes || typeof attributes !== 'object' || Array.isArray(attributes))
  ) {
    throw new Error('Node decoration attributes must be an object.');
  }
  const cloned: Record<string, unknown> = {};

  for (const name of Object.keys(attributes)) {
    const value = (attributes as Record<string, unknown>)[name];

    if (isReservedHostAttribute(name)) {
      throw new Error(
        `Decoration host attribute "${name}" is reserved by the editor.`
      );
    }
    if (name === 'className') {
      if (!allowClassName) {
        throw new Error(
          'Node decoration does not support className; use data-*, aria-*, or style.'
        );
      }
      if (value !== undefined && typeof value !== 'string') {
        throw new Error('Decoration className must be a string.');
      }
    } else if (name === 'style') {
      if (
        value !== undefined &&
        (typeof value !== 'object' || value === null || Array.isArray(value))
      ) {
        throw new Error('Decoration style must be an object.');
      }
      cloned[name] = value
        ? Object.freeze({ ...(value as Record<string, unknown>) })
        : value;
      continue;
    } else if (!name.startsWith('aria-') && !name.startsWith('data-')) {
      throw new Error(
        `Unsupported ${allowClassName ? 'Decoration' : 'NodeDecoration'} attribute "${name}".`
      );
    } else if (
      value !== undefined &&
      typeof value !== 'boolean' &&
      typeof value !== 'number' &&
      typeof value !== 'string'
    ) {
      throw new Error(
        `Decoration attribute "${name}" must be a primitive value.`
      );
    }
    cloned[name] = value;
  }

  return Object.freeze(cloned) as T;
};

export const cloneDecorationAttributes = (
  attributes: DecorationAttributes
): DecorationAttributes =>
  immutableDecorationAttributes.has(attributes)
    ? attributes
    : cloneValidatedAttributes(attributes, true);

export const cloneNodeDecorationAttributes = (
  attributes: NodeDecorationAttributes
): NodeDecorationAttributes => cloneValidatedAttributes(attributes, false);

export const isDecorationPath = (value: unknown): value is Path => {
  if (!Array.isArray(value) || value.length === 0) return false;
  for (const index of value) {
    if (!Number.isInteger(index) || index < 0) return false;
  }

  return true;
};

const getReaderPoint = (point: Point, root: string): Point | null => {
  if (point.root === undefined) return point;
  if (point.root !== root) return null;
  const { root: _root, ...rest } = point;

  return rest;
};

export const arePathsEqual = (left: Path, right: Path) => {
  if (left === right) return true;
  if (left.length !== right.length) return false;

  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) return false;
  }

  return true;
};

export const comparePaths = (left: Path, right: Path) => {
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const difference = left[index] - right[index];

    if (difference !== 0) return difference;
  }

  return left.length - right.length;
};

const isDecorationPoint = (value: unknown): value is Range['anchor'] => {
  if (typeof value !== 'object' || value === null) return false;

  const point = value as Range['anchor'];

  if (
    typeof point.offset !== 'number' ||
    (point.root !== undefined && typeof point.root !== 'string') ||
    !Array.isArray(point.path)
  ) {
    return false;
  }
  for (const index of point.path) {
    if (typeof index !== 'number') return false;
  }

  return true;
};

export const isDecorationRange = (value: unknown): value is Range => {
  if (typeof value !== 'object' || value === null) return false;

  const range = value as Range;

  return isDecorationPoint(range.anchor) && isDecorationPoint(range.focus);
};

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

const areArraysEqual = <T>(
  left: readonly T[],
  right: readonly T[],
  equals: (a: T, b: T) => boolean
): boolean =>
  left === right ||
  (left.length === right.length &&
    left.every((item, index) => equals(item, right[index])));

export const areNodeDecorationsEqual = (
  left: readonly CompiledNodeDecoration[],
  right: readonly CompiledNodeDecoration[]
): boolean =>
  areArraysEqual(
    left,
    right,
    (item, other) =>
      item === other ||
      (item.identity === other.identity &&
        item.nodeKey === other.nodeKey &&
        areOptionalDecorationAttributesEqual(item.attributes, other.attributes))
  );

const areInlineWidgetsEqual = (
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

const areInlineReplaceSlicesEqual = (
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

const areTextStructuralDecorationsEqual = (
  left: TextStructuralDecorations,
  right: TextStructuralDecorations
): boolean =>
  left === right ||
  (left.hasAtomic === right.hasAtomic &&
    areArraysEqual(left.widgets, right.widgets, areInlineWidgetsEqual) &&
    areArraysEqual(left.replaces, right.replaces, areInlineReplaceSlicesEqual));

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
    left.copyPolicy === right.copyPolicy &&
    left.coverageReason === right.coverageReason &&
    left.onMaterialize === right.onMaterialize &&
    areArraysEqual(left.coveredNodeKeys, right.coveredNodeKeys, Object.is) &&
    areOptionalDecorationAttributesEqual(left.attributes, right.attributes) &&
    areRenderPayloadsEqual(left, right));

const areContainerBlockDecorationsEqual = (
  left: ContainerBlockDecorations,
  right: ContainerBlockDecorations
): boolean => {
  if (left === right) return true;
  if (
    left.widgetsByTargetKey.size !== right.widgetsByTargetKey.size ||
    !areArraysEqual(left.folds, right.folds, areBlockFoldsEqual)
  ) {
    return false;
  }
  for (const [targetKey, leftPair] of left.widgetsByTargetKey) {
    const rightPair = right.widgetsByTargetKey.get(targetKey);

    if (
      !rightPair ||
      !areArraysEqual(
        leftPair.before,
        rightPair.before,
        areBlockWidgetsEqual
      ) ||
      !areArraysEqual(leftPair.after, rightPair.after, areBlockWidgetsEqual)
    ) {
      return false;
    }
  }

  return true;
};

const resolveContainerKey = (
  snapshot: EditorSnapshot,
  parentPath: Path
): DecorationContainerKey | null => {
  if (parentPath.length === 0) return ROOT_CONTAINER_KEY;

  return snapshot.index.keyAt(parentPath) ?? null;
};

const resolveLiveTextInterval = (
  snapshot: EditorSnapshot,
  startNodeKey: NodeKey,
  startOffset: number,
  endNodeKey: NodeKey,
  endOffset: number,
  publicRoot: RootKey
): Readonly<{ end: Point; start: Point }> | null => {
  const startPath = snapshot.index.pathOf(startNodeKey);
  const endPath = snapshot.index.pathOf(endNodeKey);

  if (!startPath || !endPath) return null;
  const startNode = getDescendantAtPath(snapshot, startPath);
  const endNode = getDescendantAtPath(snapshot, endPath);

  if (!NodeApi.isText(startNode) || !NodeApi.isText(endNode)) return null;
  if (
    startOffset < 0 ||
    startOffset > startNode.text.length ||
    endOffset < 0 ||
    endOffset > endNode.text.length
  ) {
    return null;
  }
  const start = withPublicRoot(
    { offset: startOffset, path: startPath },
    publicRoot
  );
  const end = withPublicRoot({ offset: endOffset, path: endPath }, publicRoot);

  return PointApi.compare(start, end) < 0 ? { end, start } : null;
};

export const getDescendantAtPath = (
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
const arbitrateStructuralDecorations = <TWidget = unknown>({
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
    const containerKey = resolveContainerKey(snapshot, parentPath);

    if (!containerKey) continue;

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
      copyPolicy: candidate.record.copyPolicy,
      coverageReason: candidate.record.coverageReason,
      coveredNodeKeys: Object.freeze(candidate.coveredNodeKeys),
      coveredPaths: Object.freeze(candidate.coveredPaths),
      fromIndex: candidate.fromIndex,
      fromNodeKey: candidate.record.fromNodeKey,
      identity: candidate.record.identity,
      key: candidate.record.key,
      ...(candidate.record.onMaterialize
        ? { onMaterialize: candidate.record.onMaterialize }
        : {}),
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
    const containerKey = resolveContainerKey(snapshot, parentPath);

    if (!containerKey) continue;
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
    const interval = resolveLiveTextInterval(
      snapshot,
      record.startNodeKey,
      record.startOffset,
      record.endNodeKey,
      record.endOffset,
      publicRoot
    );

    if (!interval) continue;
    const { end, start } = interval;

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

  for (const atomic of atomicRanges) {
    if (
      foldedNodeKeys.has(atomic.startNodeKey) ||
      foldedNodeKeys.has(atomic.endNodeKey)
    ) {
      continue;
    }
    const interval = resolveLiveTextInterval(
      snapshot,
      atomic.startNodeKey,
      atomic.startOffset,
      atomic.endNodeKey,
      atomic.endOffset,
      publicRoot
    );

    if (!interval) continue;

    atomicCandidates.push(
      Object.freeze({
        end: interval.end,
        identity: atomic.identity,
        kind: 'atomic',
        start: interval.start,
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

    // Merge only strict overlap; touching intervals stay distinct so the caret
    // can stop between them and Backspace deletes only the adjacent atom.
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

export type CompiledStructuralInput<TWidget = unknown> = Readonly<{
  atomicRanges: readonly CompiledAtomicRange[];
  blockReplaces: ReadonlyArray<CompiledBlockReplace<TWidget>>;
  blockWidgets: ReadonlyArray<CompiledBlockWidget<TWidget>>;
  containerDeps: readonly DecorationContainerKey[];
  inlineReplaces: ReadonlyArray<CompiledInlineReplaceRecord<TWidget>>;
  inlineWidgets: ReadonlyArray<CompiledInlineWidget<TWidget>>;
  reverseDeps: readonly NodeKey[];
}>;

export type StructuralInputAccumulator<TWidget = unknown> = {
  atomicRanges?: CompiledAtomicRange[];
  blockReplaces?: Array<CompiledBlockReplace<TWidget>>;
  blockWidgets?: Array<CompiledBlockWidget<TWidget>>;
  containerDepSet?: Set<DecorationContainerKey>;
  inlineReplaces?: Array<CompiledInlineReplaceRecord<TWidget>>;
  inlineWidgets?: Array<CompiledInlineWidget<TWidget>>;
  reverseDepSet?: Set<NodeKey>;
};

export const finalizeStructuralAccumulator = <TWidget>(
  acc: StructuralInputAccumulator<TWidget> | undefined
): CompiledStructuralInput<TWidget> | null => {
  if (
    !acc ||
    (!acc.inlineWidgets &&
      !acc.inlineReplaces &&
      !acc.blockWidgets &&
      !acc.blockReplaces &&
      !acc.atomicRanges)
  ) {
    return null;
  }

  return {
    atomicRanges: acc.atomicRanges ? Object.freeze(acc.atomicRanges) : [],
    blockReplaces: acc.blockReplaces ? Object.freeze(acc.blockReplaces) : [],
    blockWidgets: acc.blockWidgets ? Object.freeze(acc.blockWidgets) : [],
    containerDeps: acc.containerDepSet ? [...acc.containerDepSet] : [],
    inlineReplaces: acc.inlineReplaces ? Object.freeze(acc.inlineReplaces) : [],
    inlineWidgets: acc.inlineWidgets ? Object.freeze(acc.inlineWidgets) : [],
    reverseDeps: acc.reverseDepSet ? [...acc.reverseDepSet] : [],
  };
};

export const compileStructuralDecoration = <TWidget>({
  acc,
  decoration,
  getTargetText,
  inputKey,
  isInlineElementNode,
  onAcceptKey,
  readerRoot,
  snapshot,
  sourceId,
}: Readonly<{
  acc: StructuralInputAccumulator<TWidget>;
  decoration: Decoration<TWidget>;
  getTargetText: (
    path: Path
  ) => Readonly<{ key: NodeKey; length: number }> | null;
  inputKey: NodeKey;
  isInlineElementNode: (node: Descendant) => boolean;
  onAcceptKey: (key: string) => void;
  readerRoot: RootKey;
  snapshot: EditorSnapshot;
  sourceId: string;
}>): boolean => {
  const addReverseDep = (nodeKey: NodeKey) => {
    if (nodeKey === inputKey) return;
    (acc.reverseDepSet ??= new Set()).add(nodeKey);
  };
  const addContainerDep = (containerKey: DecorationContainerKey) => {
    (acc.containerDepSet ??= new Set()).add(containerKey);
  };

  if (decoration.kind === 'atomic') {
    const range =
      isDecorationRange(decoration.range) &&
      getReaderRange(decoration.range, readerRoot);

    if (!range) return false;
    const [start, end] = RangeApi.edges(range);

    if (PointApi.equals(start, end)) return false;
    const startText = getTargetText(start.path);
    const endText = getTargetText(end.path);

    if (
      !startText ||
      !endText ||
      start.offset < 0 ||
      start.offset > startText.length ||
      end.offset < 0 ||
      end.offset > endText.length
    ) {
      return false;
    }

    let coveredNodeKeys: NodeKey[];

    if (arePathsEqual(start.path, end.path)) {
      coveredNodeKeys = [startText.key];
    } else {
      try {
        const segments = projectRangeInSnapshot(snapshot, {
          anchor: start,
          focus: end,
        });

        if (segments.length === 0) return false;
        coveredNodeKeys = segments.map((segment) => segment.key);
      } catch {
        return false;
      }
    }

    onAcceptKey(decoration.key);
    for (const coveredKey of coveredNodeKeys) addReverseDep(coveredKey);
    (acc.atomicRanges ??= []).push(
      Object.freeze({
        coveredNodeKeys: Object.freeze(coveredNodeKeys),
        endNodeKey: endText.key,
        endOffset: end.offset,
        identity: makeDecorationIdentity(sourceId, decoration.key),
        key: decoration.key,
        sourceId,
        sourceOrder: 0,
        startNodeKey: startText.key,
        startOffset: start.offset,
      })
    );

    return true;
  }

  if (decoration.kind === 'widget') {
    if (typeof decoration.render !== 'function') {
      throw new Error(
        `Widget decoration "${decoration.key}" in source "${sourceId}" must provide a render function.`
      );
    }
    const side = decoration.side ?? 1;

    if (typeof side !== 'number' || !Number.isFinite(side)) return false;
    const attributes = decoration.attributes
      ? cloneDecorationAttributes(decoration.attributes)
      : undefined;

    if (decoration.block === true) {
      if ((decoration.root ?? readerRoot) !== readerRoot) return false;
      const tag = decoration.as ?? 'div';

      if (!VALID_DECORATION_BLOCK_TAGS.has(tag)) {
        throw new Error(
          `Block widget "${decoration.key}" in source "${sourceId}" has unsupported tag "${String(tag)}".`
        );
      }
      if (!isDecorationPath(decoration.at)) return false;
      const targetNode = getDescendantAtPath(snapshot, decoration.at);
      const targetKey = snapshot.index.keyAt(decoration.at);

      if (
        !targetNode ||
        !NodeApi.isElement(targetNode) ||
        !targetKey ||
        isInlineElementNode(targetNode)
      ) {
        return false;
      }
      const containerKey = resolveContainerKey(
        snapshot,
        decoration.at.slice(0, -1)
      );

      if (!containerKey) return false;

      onAcceptKey(decoration.key);
      addReverseDep(targetKey);
      (acc.blockWidgets ??= []).push(
        Object.freeze({
          as: tag,
          attributes,
          containerKey,
          identity: makeDecorationIdentity(sourceId, decoration.key),
          key: decoration.key,
          render: decoration.render,
          side,
          sourceId,
          sourceOrder: 0,
          targetNodeKey: targetKey,
          value: decoration.value,
        })
      );

      return true;
    }

    const point =
      isDecorationPoint(decoration.at) &&
      getReaderPoint(decoration.at, readerRoot);

    if (!point) return false;
    const text = getTargetText(point.path);

    if (
      !text ||
      !Number.isInteger(point.offset) ||
      point.offset < 0 ||
      point.offset > text.length
    ) {
      return false;
    }

    onAcceptKey(decoration.key);
    addReverseDep(text.key);
    (acc.inlineWidgets ??= []).push(
      Object.freeze({
        attributes,
        identity: makeDecorationIdentity(sourceId, decoration.key),
        key: decoration.key,
        nodeKey: text.key,
        offset: point.offset,
        render: decoration.render,
        side,
        sourceId,
        sourceOrder: 0,
        value: decoration.value,
      })
    );

    return true;
  }

  if (decoration.kind === 'replace') {
    if (
      decoration.render !== undefined &&
      typeof decoration.render !== 'function'
    ) {
      throw new Error(
        `Replace decoration "${decoration.key}" in source "${sourceId}" render must be a function.`
      );
    }
    const attributes = decoration.attributes
      ? cloneDecorationAttributes(decoration.attributes)
      : undefined;

    if (decoration.block === true) {
      if ((decoration.root ?? readerRoot) !== readerRoot) return false;
      const tag = decoration.as ?? 'div';

      if (!VALID_DECORATION_BLOCK_TAGS.has(tag)) {
        throw new Error(
          `Block replace "${decoration.key}" in source "${sourceId}" has unsupported tag "${String(tag)}".`
        );
      }
      const { from } = decoration;
      const to = decoration.to ?? from;

      if (
        !isDecorationPath(from) ||
        !isDecorationPath(to) ||
        from.length !== to.length ||
        !PathApi.equals(from.slice(0, -1), to.slice(0, -1))
      ) {
        return false;
      }
      const fromIndex = from.at(-1) as number;
      const toIndex = to.at(-1) as number;

      if (fromIndex > toIndex) return false;
      const parentPath = from.slice(0, -1);
      const containerKey = resolveContainerKey(snapshot, parentPath);

      if (!containerKey) return false;
      const coveredNodeKeys: NodeKey[] = [];

      for (let index = fromIndex; index <= toIndex; index++) {
        const childPath = [...parentPath, index];
        const childNode = getDescendantAtPath(snapshot, childPath);
        const childKey = snapshot.index.keyAt(childPath);

        if (
          !childNode ||
          !NodeApi.isElement(childNode) ||
          !childKey ||
          isInlineElementNode(childNode)
        ) {
          return false;
        }
        coveredNodeKeys.push(childKey);
      }
      if (coveredNodeKeys.length === 0) return false;

      onAcceptKey(decoration.key);
      for (const coveredKey of coveredNodeKeys) addReverseDep(coveredKey);
      addContainerDep(containerKey);
      (acc.blockReplaces ??= []).push(
        Object.freeze({
          as: tag,
          attributes,
          containerKey,
          copyPolicy: decoration.copyPolicy === 'exclude' ? 'exclude' : 'model',
          coverageReason:
            decoration.coverageReason === 'app-hidden'
              ? 'app-hidden'
              : 'app-collapse',
          coveredNodeKeys: Object.freeze(coveredNodeKeys),
          fromNodeKey: coveredNodeKeys[0],
          identity: makeDecorationIdentity(sourceId, decoration.key),
          key: decoration.key,
          ...(decoration.onMaterialize
            ? { onMaterialize: decoration.onMaterialize }
            : {}),
          render: decoration.render,
          sourceId,
          sourceOrder: 0,
          toNodeKey: coveredNodeKeys.at(-1) as NodeKey,
          value: decoration.value,
        })
      );

      return true;
    }

    const range =
      isDecorationRange(decoration.range) &&
      getReaderRange(decoration.range, readerRoot);

    if (!range) return false;
    const [start, end] = RangeApi.edges(range);

    if (PointApi.equals(start, end)) return false;
    if (
      start.path.length !== end.path.length ||
      start.path.length < 2 ||
      !PathApi.equals(start.path.slice(0, -1), end.path.slice(0, -1))
    ) {
      return false;
    }
    const parentPath = start.path.slice(0, -1);
    const startChildIndex = start.path.at(-1) as number;
    const endChildIndex = end.path.at(-1) as number;
    const segments: CompiledInlineReplaceSegment[] = [];

    for (
      let childIndex = startChildIndex;
      childIndex <= endChildIndex;
      childIndex++
    ) {
      const childPath = [...parentPath, childIndex];
      const childNode = getDescendantAtPath(snapshot, childPath);
      const childKey = snapshot.index.keyAt(childPath);

      if (!childNode || !NodeApi.isText(childNode) || !childKey) return false;
      const segStart = childIndex === startChildIndex ? start.offset : 0;
      const segEnd =
        childIndex === endChildIndex ? end.offset : childNode.text.length;

      if (
        !Number.isInteger(segStart) ||
        !Number.isInteger(segEnd) ||
        segStart < 0 ||
        segEnd > childNode.text.length ||
        segEnd < segStart
      ) {
        return false;
      }
      if (segEnd > segStart) {
        segments.push(
          Object.freeze({
            end: segEnd,
            nodeKey: childKey,
            start: segStart,
          })
        );
      }
    }
    if (segments.length === 0) return false;

    const startKey = segments[0].nodeKey;
    const endKey = segments.at(-1)?.nodeKey as NodeKey;

    onAcceptKey(decoration.key);
    for (const seg of segments) addReverseDep(seg.nodeKey);
    (acc.inlineReplaces ??= []).push(
      Object.freeze({
        attributes,
        endNodeKey: endKey,
        endOffset: segments.at(-1)?.end as number,
        identity: makeDecorationIdentity(sourceId, decoration.key),
        key: decoration.key,
        render: decoration.render,
        segments: Object.freeze(segments),
        sourceId,
        sourceOrder: 0,
        startNodeKey: startKey,
        startOffset: segments[0].start,
        value: decoration.value,
      })
    );

    return true;
  }

  return false;
};

export type StructuralSourceState<TWidget = unknown> = {
  atomicRangesByInputKey: Map<NodeKey, readonly CompiledAtomicRange[]>;
  blockReplacesByInputKey: Map<
    NodeKey,
    ReadonlyArray<CompiledBlockReplace<TWidget>>
  >;
  blockWidgetsByInputKey: Map<
    NodeKey,
    ReadonlyArray<CompiledBlockWidget<TWidget>>
  >;
  containerFoldDeps: ReverseDepIndex<DecorationContainerKey>;
  inlineReplacesByInputKey: Map<
    NodeKey,
    ReadonlyArray<CompiledInlineReplaceRecord<TWidget>>
  >;
  inlineWidgetsByInputKey: Map<
    NodeKey,
    ReadonlyArray<CompiledInlineWidget<TWidget>>
  >;
  reverseDeps: ReverseDepIndex<NodeKey>;
};

export const createStructuralSourceState = <
  TWidget = unknown,
>(): StructuralSourceState<TWidget> => ({
  atomicRangesByInputKey: new Map(),
  blockReplacesByInputKey: new Map(),
  blockWidgetsByInputKey: new Map(),
  containerFoldDeps: createReverseDepIndex(),
  inlineReplacesByInputKey: new Map(),
  inlineWidgetsByInputKey: new Map(),
  reverseDeps: createReverseDepIndex(),
});

const setMapList = <V>(
  map: Map<NodeKey, readonly V[]>,
  key: NodeKey,
  list: readonly V[] | undefined
) => {
  if (list && list.length > 0) map.set(key, list);
  else map.delete(key);
};

export const setInputStructural = <TWidget>(
  state: StructuralSourceState<TWidget>,
  inputKey: NodeKey,
  structural: CompiledStructuralInput<TWidget> | null
): boolean => {
  state.reverseDeps.set(inputKey, structural?.reverseDeps);
  state.containerFoldDeps.set(inputKey, structural?.containerDeps);
  setMapList(
    state.inlineWidgetsByInputKey,
    inputKey,
    structural?.inlineWidgets
  );
  setMapList(
    state.inlineReplacesByInputKey,
    inputKey,
    structural?.inlineReplaces
  );
  setMapList(state.blockWidgetsByInputKey, inputKey, structural?.blockWidgets);
  setMapList(
    state.blockReplacesByInputKey,
    inputKey,
    structural?.blockReplaces
  );
  setMapList(state.atomicRangesByInputKey, inputKey, structural?.atomicRanges);

  return (
    state.inlineWidgetsByInputKey.size > 0 ||
    state.inlineReplacesByInputKey.size > 0 ||
    state.blockWidgetsByInputKey.size > 0 ||
    state.blockReplacesByInputKey.size > 0 ||
    state.atomicRangesByInputKey.size > 0
  );
};

export const structuralTracksInputKey = <TWidget>(
  state: StructuralSourceState<TWidget>,
  key: NodeKey
): boolean =>
  state.inlineWidgetsByInputKey.has(key) ||
  state.inlineReplacesByInputKey.has(key) ||
  state.blockWidgetsByInputKey.has(key) ||
  state.blockReplacesByInputKey.has(key) ||
  state.atomicRangesByInputKey.has(key) ||
  state.containerFoldDeps.byInput.has(key);

export const structuralHasInputKey = <TWidget>(
  state: StructuralSourceState<TWidget>,
  key: NodeKey
): boolean =>
  state.inlineWidgetsByInputKey.has(key) ||
  state.inlineReplacesByInputKey.has(key) ||
  state.blockWidgetsByInputKey.has(key) ||
  state.blockReplacesByInputKey.has(key) ||
  state.atomicRangesByInputKey.has(key);

export const touchesStructuralTextKeys = <TWidget>(
  state: StructuralSourceState<TWidget>,
  textKeys: readonly NodeKey[]
): boolean =>
  textKeys.some(
    (key) =>
      state.inlineWidgetsByInputKey.has(key) ||
      state.inlineReplacesByInputKey.has(key) ||
      state.atomicRangesByInputKey.has(key) ||
      state.reverseDeps.byDep.has(key)
  );

export const expandStructuralReverseDeps = <TWidget>(
  state: StructuralSourceState<TWidget>,
  change: EditorCommit,
  snapshot: EditorSnapshot,
  readerPublicRoot: RootKey | undefined,
  baseKeys: readonly NodeKey[],
  addKey: (key: NodeKey) => void
) => {
  for (const key of baseKeys) {
    const owners = state.reverseDeps.byDep.get(key);

    if (owners) {
      for (const owner of owners) addKey(owner);
    }
  }
  if (!change.changed.hasAny('structure')) return;

  for (const [depKey, owners] of state.reverseDeps.byDep) {
    if (!snapshot.index.pathOf(depKey)) {
      for (const owner of owners) addKey(owner);
    }
  }
  const rootFolds = state.containerFoldDeps.byDep.get(ROOT_CONTAINER_KEY);

  if (rootFolds) {
    for (const owner of rootFolds) addKey(owner);
  }
  for (const changedKey of change.changed.nodeKeys('node', readerPublicRoot)) {
    const containerOwners = state.containerFoldDeps.byDep.get(changedKey);

    if (containerOwners) {
      for (const owner of containerOwners) addKey(owner);
    }
    const path = snapshot.index.pathOf(changedKey);

    if (path && path.length > 1) {
      const parentKey = snapshot.index.keyAt(path.slice(0, -1));
      const parentOwners = parentKey
        ? state.containerFoldDeps.byDep.get(parentKey)
        : undefined;

      if (parentOwners) {
        for (const owner of parentOwners) addKey(owner);
      }
    }
  }
};

const stampSourceOrder = <T extends { sourceOrder: number }>(
  target: T[],
  map: ReadonlyMap<NodeKey, readonly T[]>,
  sourceOrder: number
) => {
  for (const list of map.values()) {
    for (const item of list) {
      target.push(
        item.sourceOrder === sourceOrder
          ? item
          : Object.freeze({ ...item, sourceOrder })
      );
    }
  }
};

export type DecorationStructuralListeners = Readonly<{
  blockListeners: KeyedListenerRegistry<DecorationContainerKey>;
  structuralListeners: Set<() => void>;
  structuralPresenceListeners: Set<() => void>;
  textListeners: KeyedListenerRegistry<NodeKey>;
}>;

export type DecorationStructuralEngine<TWidget = unknown> = ReturnType<
  typeof createDecorationStructuralEngine<TWidget>
>;

export const createDecorationStructuralEngine = <TWidget = unknown>(
  listeners: DecorationStructuralListeners
) => {
  const {
    blockListeners,
    structuralListeners,
    structuralPresenceListeners,
    textListeners,
  } = listeners;
  let arbitrated: ArbitratedStructuralDecorations<TWidget> =
    EMPTY_ARBITRATED_STRUCTURAL;

  const recompute = (
    sources: ReadonlyArray<StructuralSourceState<TWidget> | null>,
    snapshot: EditorSnapshot,
    readerPublicRoot: RootKey | undefined
  ): ArbitratedStructuralDecorations<TWidget> => {
    let anyStructural = false;

    for (const state of sources) {
      if (state) {
        anyStructural = true;
        break;
      }
    }
    if (!anyStructural) {
      arbitrated = EMPTY_ARBITRATED_STRUCTURAL;

      return arbitrated;
    }

    const inlineWidgets: Array<CompiledInlineWidget<TWidget>> = [];
    const inlineReplaces: Array<CompiledInlineReplaceRecord<TWidget>> = [];
    const blockWidgets: Array<CompiledBlockWidget<TWidget>> = [];
    const blockReplaces: Array<CompiledBlockReplace<TWidget>> = [];
    const atomicRanges: CompiledAtomicRange[] = [];

    for (let sourceOrder = 0; sourceOrder < sources.length; sourceOrder++) {
      const state = sources[sourceOrder];

      if (!state) continue;
      stampSourceOrder(
        inlineWidgets,
        state.inlineWidgetsByInputKey,
        sourceOrder
      );
      stampSourceOrder(
        inlineReplaces,
        state.inlineReplacesByInputKey,
        sourceOrder
      );
      stampSourceOrder(blockWidgets, state.blockWidgetsByInputKey, sourceOrder);
      stampSourceOrder(
        blockReplaces,
        state.blockReplacesByInputKey,
        sourceOrder
      );
      stampSourceOrder(atomicRanges, state.atomicRangesByInputKey, sourceOrder);
    }

    arbitrated = arbitrateStructuralDecorations<TWidget>({
      atomicRanges,
      blockReplaces,
      blockWidgets,
      inlineReplaces,
      inlineWidgets,
      publicRoot: readerPublicRoot,
      snapshot,
    });

    return arbitrated;
  };

  return {
    clear() {
      arbitrated = EMPTY_ARBITRATED_STRUCTURAL;
    },
    getArbitrated: () => arbitrated,
    hasNonRootWidgetStructuralDecorations(
      options?: Readonly<{
        allowRootBlockWidgets?: boolean;
        allowTextStructural?: boolean;
      }>
    ) {
      if (!arbitrated.hasAnyStructural) return false;
      if (arbitrated.blockFolds.length > 0) return true;
      if (
        !options?.allowTextStructural &&
        (arbitrated.structuralTextKeys.size > 0 ||
          arbitrated.inlineReplaceRanges.length > 0)
      ) {
        return true;
      }
      for (const [containerKey, container] of arbitrated.blockByContainerKey) {
        if (container.folds.length > 0) return true;
        if (
          (options?.allowRootBlockWidgets === false ||
            containerKey !== ROOT_CONTAINER_KEY) &&
          container.widgetsByTargetKey.size > 0
        ) {
          return true;
        }
      }

      return false;
    },
    hasReplacedRange(range: Range, readerRoot: RootKey) {
      if (arbitrated.inlineReplaceRanges.length === 0) return false;
      const readerRange = getReaderRange(range, readerRoot);

      if (!readerRange) return false;
      const [start, end] = RangeApi.edges(readerRange);

      for (const replaceRange of arbitrated.inlineReplaceRanges) {
        const repStart =
          replaceRange.start.root !== undefined
            ? {
                offset: replaceRange.start.offset,
                path: replaceRange.start.path,
              }
            : replaceRange.start;
        const repEnd =
          replaceRange.end.root !== undefined
            ? { offset: replaceRange.end.offset, path: replaceRange.end.path }
            : replaceRange.end;

        if (
          PointApi.compare(start, repEnd) < 0 &&
          PointApi.compare(repStart, end) < 0
        ) {
          return true;
        }
      }

      return false;
    },
    publish(
      sources: ReadonlyArray<StructuralSourceState<TWidget> | null>,
      snapshot: EditorSnapshot,
      readerPublicRoot: RootKey | undefined,
      callbacks: Readonly<{
        onTextKeysChanged: (keys: readonly NodeKey[]) => void;
        onVersionBump: () => void;
        onWakeCount: (count: number) => void;
      }>
    ) {
      const previous = arbitrated;
      const next = recompute(sources, snapshot, readerPublicRoot);

      if (previous === next) return;

      const changedTextKeys: NodeKey[] = [];
      const allTextKeys = new Set<NodeKey>([
        ...previous.textByNodeKey.keys(),
        ...next.textByNodeKey.keys(),
      ]);

      for (const nodeKey of allTextKeys) {
        const prevBucket =
          previous.textByNodeKey.get(nodeKey) ??
          EMPTY_TEXT_STRUCTURAL_DECORATIONS;
        const nextBucket =
          next.textByNodeKey.get(nodeKey) ?? EMPTY_TEXT_STRUCTURAL_DECORATIONS;

        if (!areTextStructuralDecorationsEqual(prevBucket, nextBucket)) {
          changedTextKeys.push(nodeKey);
        }
      }

      const changedContainers: DecorationContainerKey[] = [];
      const allContainers = new Set<DecorationContainerKey>([
        ...previous.blockByContainerKey.keys(),
        ...next.blockByContainerKey.keys(),
      ]);

      for (const containerKey of allContainers) {
        const prevBucket =
          previous.blockByContainerKey.get(containerKey) ??
          EMPTY_CONTAINER_BLOCK_DECORATIONS;
        const nextBucket =
          next.blockByContainerKey.get(containerKey) ??
          EMPTY_CONTAINER_BLOCK_DECORATIONS;

        if (!areContainerBlockDecorationsEqual(prevBucket, nextBucket)) {
          changedContainers.push(containerKey);
        }
      }

      const presenceChanged =
        previous.hasAnyStructural !== next.hasAnyStructural ||
        previous.structuralTextKeys.size !== next.structuralTextKeys.size ||
        [...previous.structuralTextKeys].some(
          (key) => !next.structuralTextKeys.has(key)
        );

      const atomicChanged =
        previous.atomicIntervals.length !== next.atomicIntervals.length ||
        previous.atomicIntervals.some((interval, index) => {
          const other = next.atomicIntervals[index];

          return (
            !other ||
            interval.kind !== other.kind ||
            !PointApi.equals(interval.start, other.start) ||
            !PointApi.equals(interval.end, other.end)
          );
        });

      const foldsChanged =
        previous.blockFolds.length !== next.blockFolds.length ||
        previous.blockFolds.some((fold, index) => {
          const other = next.blockFolds[index];

          return (
            !other ||
            fold.boundaryId !== other.boundaryId ||
            fold.fromIndex !== other.fromIndex ||
            fold.toIndex !== other.toIndex ||
            !PathApi.equals(fold.parentPath, other.parentPath)
          );
        });

      if (
        changedTextKeys.length === 0 &&
        changedContainers.length === 0 &&
        !presenceChanged &&
        !atomicChanged &&
        !foldsChanged
      ) {
        return;
      }

      callbacks.onVersionBump();
      if (changedTextKeys.length > 0) {
        callbacks.onTextKeysChanged(changedTextKeys);
      }

      const toWake = new Set<() => void>();

      textListeners.collect(changedTextKeys, toWake);
      blockListeners.collect(changedContainers, toWake);
      if (presenceChanged) {
        for (const listener of structuralPresenceListeners) {
          toWake.add(listener);
        }
      }
      if (
        atomicChanged ||
        foldsChanged ||
        changedContainers.length > 0 ||
        changedTextKeys.length > 0
      ) {
        for (const listener of structuralListeners) toWake.add(listener);
      }

      callbacks.onWakeCount(toWake.size);
      for (const listener of toWake) listener();
    },
    recompute,
  };
};
