import type { ReactNode } from 'react';

import type {
  Descendant,
  Editor as EditorType,
  EditorSnapshot,
  MarkDecoration,
  NodeDecoration,
  NodeDecorationAttributes,
  NodeKey,
  Path,
  Point,
  Decoration,
  DecorationAttributes,
  DecorationRefresh,
  DecorationSource,
  EditorCommit,
  Range,
  RootKey,
} from '..';
import { NodeApi, PathApi, PointApi, RangeApi } from '..';
import { valueRootIndex } from '../core/change/document-change';
import { childAtPathIndex, rootNodesOf } from '../core/change/document-index';
import {
  getCommitDecorationContentKeys,
  getEditorCommitSnapshot,
  getEditorCommitValue,
} from '../core/commit';
import { withDocumentViewRead } from '../core/document-view-read';
import { getEditorRuntime, getEditorRuntimeRoot } from '../core/editor-runtime';
import { toPublicRoot } from '../core/public-root';
import { getSnapshotVersion } from '../core/public-state';
import { getReaderRange } from '../internal/root-location';
import {
  type ArbitratedStructuralDecorations,
  type CompiledAtomicRange,
  type CompiledBlockReplace,
  type CompiledBlockWidget,
  type CompiledInlineReplaceRecord,
  type CompiledInlineReplaceSegment,
  type CompiledInlineWidget,
  type CompiledNodeDecoration,
  type ContainerBlockDecorations,
  type DecorationContainerKey,
  EMPTY_ARBITRATED_STRUCTURAL,
  EMPTY_CONTAINER_BLOCK_DECORATIONS,
  EMPTY_NODE_DECORATIONS,
  EMPTY_TEXT_STRUCTURAL_DECORATIONS,
  RESERVED_DECORATION_HOST_ATTRIBUTES,
  ROOT_CONTAINER_KEY,
  type ResolvedAtomicInterval,
  type ResolvedBlockFold,
  type TextStructuralDecorations,
  VALID_DECORATION_BLOCK_TAGS,
  arbitrateStructuralDecorations,
  areContainerBlockDecorationsEqual,
  areNodeDecorationsEqual,
  areTextStructuralDecorationsEqual,
} from './decoration-structural';
import {
  getSnapshot as editorGetSnapshot,
  projectRangeInSnapshot,
  subscribeEditorViewState,
} from './editable/runtime-editor-api';

export type { Decoration, DecorationAttributes, DecorationSource } from '..';
export {
  EMPTY_CONTAINER_BLOCK_DECORATIONS,
  EMPTY_TEXT_STRUCTURAL_DECORATIONS,
  ROOT_CONTAINER_KEY,
  type CompiledBlockWidget,
  type CompiledInlineWidget,
  type CompiledNodeDecoration,
  type ContainerBlockDecorations,
  type DecorationContainerKey,
  type InlineReplaceSlice,
  type ResolvedAtomicInterval,
  type ResolvedBlockFold,
  type TextStructuralDecorations,
} from './decoration-structural';

/** React-specialized decoration type allowing `ReactNode` widgets and replacements. */
export type ReactDecoration = Decoration<ReactNode>;

/** React-specialized decoration source mounted on `<EditorRoot decorations>`. */
export type ReactDecorationSource<E = EditorType> = DecorationSource<
  E,
  ReactNode
>;

export type DecorationSlice = Readonly<{
  attributes: DecorationAttributes;
  end: number;
  key: string;
  start: number;
}>;

export const DECORATION_REFRESH_DEADLINE_MS = 250;

const DECORATION_SLICE_IDENTITIES = new WeakMap<DecorationSlice, string>();

export const getDecorationSliceIdentity = (slice: DecorationSlice) =>
  DECORATION_SLICE_IDENTITIES.get(slice) ?? slice.key;

const createDecorationSlice = (sourceId: string, slice: DecorationSlice) => {
  const result = Object.freeze(slice);

  DECORATION_SLICE_IDENTITIES.set(
    result,
    JSON.stringify([sourceId, slice.key])
  );

  return result;
};

type PliteDecorationManagerMetrics = Readonly<{
  bucketReadCount: number;
  changedBucketCount: number;
  downstreamNodeSubscriptionCount: number;
  failureCount: number;
  invalidRangeDropCount: number;
  reusedRangeCount: number;
  sourceCount: number;
  sourceObserverCount: number;
  sourceReadCount: number;
  wakeCount: number;
}>;

export type PliteDecorationManager<
  E = EditorType,
  TWidget = ReactNode,
> = Readonly<{
  destroy: () => void;
  getAtomicIntervals: () => readonly ResolvedAtomicInterval[];
  getBlockDecorationsSnapshot: (
    containerKey: DecorationContainerKey
  ) => ContainerBlockDecorations<TWidget>;
  getBlockFolds: () => ReadonlyArray<ResolvedBlockFold<TWidget>>;
  getMetrics: () => PliteDecorationManagerMetrics;
  getNodeDecorationsSnapshot: (
    nodeKey: NodeKey
  ) => readonly CompiledNodeDecoration[];
  getNodeSnapshot: (nodeKey: NodeKey) => readonly DecorationSlice[];
  getOwnerSources: () => ReadonlyArray<DecorationSource<E, TWidget>> | null;
  getStructuralTextKeys?: () => ReadonlySet<NodeKey>;
  getTextStructuralSnapshot: (
    nodeKey: NodeKey
  ) => TextStructuralDecorations<TWidget>;
  getVersion: () => number;
  hasNonRootWidgetStructuralDecorations?: (
    options?: Readonly<{
      allowRootBlockWidgets?: boolean;
      allowTextStructural?: boolean;
    }>
  ) => boolean;
  hasReplacedRange: (range: Range) => boolean;
  hasSources: () => boolean;
  hasStructuralDecorations: () => boolean;
  hasTextStructuralDecoration: (nodeKey: NodeKey) => boolean;
  mount: () => () => void;
  notifyOwnerSources: () => void;
  registerMutationBatcher?: (batcher: (run: () => void) => void) => () => void;
  registerSource: (source: DecorationSource<E, TWidget>) => () => void;
  setOwnerSources: (
    sources: ReadonlyArray<DecorationSource<E, TWidget>> | null
  ) => void;
  setSources: (sources: ReadonlyArray<DecorationSource<E, TWidget>>) => void;
  subscribe: (
    listener: (changedNodeKeys: readonly NodeKey[]) => void
  ) => () => void;
  subscribeAllNodeDecorations?: (
    listener: (changedNodeKeys: readonly NodeKey[]) => void
  ) => () => void;
  subscribeOwnerSources: (listener: () => void) => () => void;
  subscribeBlockContainer: (
    containerKey: DecorationContainerKey,
    listener: () => void
  ) => () => void;
  subscribeNodeDecorations: (
    nodeKey: NodeKey,
    listener: () => void
  ) => () => void;
  subscribeNodeKey: (nodeKey: NodeKey, listener: () => void) => () => void;
  subscribeStructural: (listener: () => void) => () => void;
  subscribeStructuralPresence: (listener: () => void) => () => void;
  subscribeTextStructural: (
    nodeKey: NodeKey,
    listener: () => void
  ) => () => void;
}>;

type DecorationOutputPart = Readonly<{
  inputKey: NodeKey;
  slices: readonly DecorationSlice[];
}>;

type CompiledDecorationInputPart = Readonly<{
  nodeKey: NodeKey;
  slices: readonly DecorationSlice[];
}>;

type DecorationSourceBucketChange = Readonly<{
  next: readonly DecorationSlice[];
  nodeKey: NodeKey;
  previous: readonly DecorationSlice[];
}>;

type DecorationKeyOwners = {
  has: (key: string) => boolean;
  set: (key: string, owner: NodeKey) => void;
};

type CompiledNodeDecorationInputPart = Readonly<{
  decorations: readonly CompiledNodeDecoration[];
  nodeKey: NodeKey;
}>;

type NodeDecorationOutputPart = Readonly<{
  decorations: readonly CompiledNodeDecoration[];
  inputKey: NodeKey;
}>;

type CompiledStructuralInput<TWidget = unknown> = Readonly<{
  atomicRanges: readonly CompiledAtomicRange[];
  blockReplaces: ReadonlyArray<CompiledBlockReplace<TWidget>>;
  blockWidgets: ReadonlyArray<CompiledBlockWidget<TWidget>>;
  containerDeps: readonly DecorationContainerKey[];
  inlineReplaces: ReadonlyArray<CompiledInlineReplaceRecord<TWidget>>;
  inlineWidgets: ReadonlyArray<CompiledInlineWidget<TWidget>>;
  reverseDeps: readonly NodeKey[];
}>;

type CompiledDecorationSourceSnapshot<TWidget = unknown> = {
  atomicRangesByInputKey: Map<NodeKey, readonly CompiledAtomicRange[]>;
  blockReplacesByInputKey: Map<
    NodeKey,
    ReadonlyArray<CompiledBlockReplace<TWidget>>
  >;
  blockWidgetsByInputKey: Map<
    NodeKey,
    ReadonlyArray<CompiledBlockWidget<TWidget>>
  >;
  bucketsByOutputKey: Map<NodeKey, readonly DecorationSlice[]>;
  containerDepsByInputKey: Map<NodeKey, readonly DecorationContainerKey[]>;
  containerFoldInputs: Map<DecorationContainerKey, Set<NodeKey>>;
  hasNodeDecorations: boolean;
  hasStructural: boolean;
  inlineReplacesByInputKey: Map<
    NodeKey,
    ReadonlyArray<CompiledInlineReplaceRecord<TWidget>>
  >;
  inlineWidgetsByInputKey: Map<
    NodeKey,
    ReadonlyArray<CompiledInlineWidget<TWidget>>
  >;
  keysByInputKey: Map<NodeKey, readonly string[]>;
  nodeDecorationBucketsByOutputKey: Map<
    NodeKey,
    readonly CompiledNodeDecoration[]
  >;
  nodeDecorationOutputKeysByInputKey: Map<NodeKey, readonly NodeKey[]>;
  nodeDecorationPartsByOutputKey: Map<NodeKey, NodeDecorationOutputPart[]>;
  nodeReverseDepsByInputKey: Map<NodeKey, readonly NodeKey[]>;
  nodeReverseDepsByNodeKey: Map<NodeKey, Set<NodeKey>>;
  outputKeysByInputKey: Map<NodeKey, readonly NodeKey[]>;
  partsByOutputKey: Map<NodeKey, DecorationOutputPart[]>;
  reverseDepsByInputKey: Map<NodeKey, readonly NodeKey[]>;
  reverseDepsByNodeKey: Map<NodeKey, Set<NodeKey>>;
  keyOwners: Map<string, NodeKey>;
  version: number;
};

type DecorationSourceFaultBoundary = {
  activate: () => void;
  run: <T>(
    phase: 'project' | 'read' | 'resolve',
    read: () => T
  ) => Readonly<{ ok: true; value: T }> | Readonly<{ ok: false }>;
};

const createDecorationSourceFaultBoundary = (
  options: Readonly<{ id: string }>
): DecorationSourceFaultBoundary => {
  let active = true;

  return {
    activate() {
      active = true;
    },
    run(phase, read) {
      if (!active) return { ok: false };

      try {
        return { ok: true, value: read() };
      } catch (error) {
        active = false;
        console.error(
          `Decoration source "${options.id}" failed during ${phase}.`,
          error
        );

        return { ok: false };
      }
    },
  };
};

const DECORATION_SOURCE_IDLE_CHECK = Symbol.for('editor.decoration.idleCheck');

const isIdleDecorationSource = (definition: object): boolean => {
  const check = Reflect.get(definition, DECORATION_SOURCE_IDLE_CHECK);

  return typeof check === 'function' && check() === true;
};

type DecorationSourceState<E, TWidget = ReactNode> = {
  cleanup: (() => void) | null;
  definition: DecorationSource<E, TWidget>;
  dormant: boolean;
  faultBoundary: ReturnType<typeof createDecorationSourceFaultBoundary>;
  generation: number;
  observationGeneration: number;
  refreshedAtVersion: number;
  refreshedKeysAtVersion: Set<NodeKey> | 'all' | null;
  snapshot: CompiledDecorationSourceSnapshot<TWidget>;
};

const EMPTY_DECORATION_SLICES = Object.freeze([]) as readonly DecorationSlice[];

const createEmptyCompiledSourceSnapshot = <TWidget = unknown>(
  version = -1
): CompiledDecorationSourceSnapshot<TWidget> => ({
  atomicRangesByInputKey: new Map(),
  blockReplacesByInputKey: new Map(),
  blockWidgetsByInputKey: new Map(),
  bucketsByOutputKey: new Map(),
  containerDepsByInputKey: new Map(),
  containerFoldInputs: new Map(),
  hasNodeDecorations: false,
  hasStructural: false,
  inlineReplacesByInputKey: new Map(),
  inlineWidgetsByInputKey: new Map(),
  keysByInputKey: new Map(),
  nodeDecorationBucketsByOutputKey: new Map(),
  nodeDecorationOutputKeysByInputKey: new Map(),
  nodeDecorationPartsByOutputKey: new Map(),
  nodeReverseDepsByInputKey: new Map(),
  nodeReverseDepsByNodeKey: new Map(),
  outputKeysByInputKey: new Map(),
  partsByOutputKey: new Map(),
  reverseDepsByInputKey: new Map(),
  reverseDepsByNodeKey: new Map(),
  keyOwners: new Map(),
  version,
});

const sameOwnElementProps = (left: Descendant, right: Descendant): boolean => {
  if (!NodeApi.isElement(left) || !NodeApi.isElement(right)) return false;
  if (left === right) return true;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (key === 'children') continue;
    if (
      !Object.hasOwn(right, key) ||
      !Object.is(
        (left as Record<string, unknown>)[key],
        (right as Record<string, unknown>)[key]
      )
    ) {
      return false;
    }
  }

  return true;
};

const stateHasActiveDecorations = <TWidget>(
  snap: CompiledDecorationSourceSnapshot<TWidget>
): boolean =>
  snap.bucketsByOutputKey.size > 0 ||
  snap.nodeDecorationBucketsByOutputKey.size > 0 ||
  snap.hasStructural ||
  snap.outputKeysByInputKey.size > 0 ||
  snap.nodeDecorationOutputKeysByInputKey.size > 0;

const stateTracksInputKey = <TWidget>(
  snap: CompiledDecorationSourceSnapshot<TWidget>,
  key: NodeKey
): boolean =>
  snap.outputKeysByInputKey.has(key) ||
  snap.nodeDecorationOutputKeysByInputKey.has(key) ||
  snap.inlineWidgetsByInputKey.has(key) ||
  snap.inlineReplacesByInputKey.has(key) ||
  snap.blockWidgetsByInputKey.has(key) ||
  snap.blockReplacesByInputKey.has(key) ||
  snap.atomicRangesByInputKey.has(key) ||
  snap.containerDepsByInputKey.has(key);

const getDescendantAtPath = (
  snapshot: Readonly<{ children: readonly Descendant[] }>,
  path: Path
): Descendant | null => {
  if (path.length === 0) return null;

  let node =
    childAtPathIndex(rootNodesOf(snapshot, 'children'), path[0]) ?? null;

  for (const index of path.slice(1)) {
    if (!node || !NodeApi.isElement(node)) return null;
    node = node.children[index] ?? null;
  }

  return node;
};

const comparePaths = (left: Path, right: Path) => {
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const difference = left[index] - right[index];

    if (difference !== 0) return difference;
  }

  return left.length - right.length;
};

const frozenDataRecords = new WeakSet<object>();
const isFrozenDataRecord = (
  value: object,
  required: readonly string[] = []
) => {
  if (!frozenDataRecords.has(value)) {
    const prototype = Object.getPrototypeOf(value);

    if (
      (prototype !== null && prototype !== Object.prototype) ||
      !Object.isFrozen(value) ||
      !Object.getOwnPropertyNames(value).every((name) =>
        Object.hasOwn(
          Object.getOwnPropertyDescriptor(value, name) ?? {},
          'value'
        )
      )
    ) {
      return false;
    }
    frozenDataRecords.add(value);
  }
  return required.every((name) => Object.hasOwn(value, name));
};

const frozenPaths = new WeakSet<Path>();
const isFrozenPath = (path: Path) => {
  if (frozenPaths.has(path)) return true;
  if (
    !Object.isFrozen(path) ||
    Object.getPrototypeOf(path) !== Array.prototype
  ) {
    return false;
  }
  for (let index = 0; index < path.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(path, index);

    if (
      !descriptor ||
      !('value' in descriptor) ||
      !Number.isInteger(descriptor.value) ||
      descriptor.value < 0
    ) {
      return false;
    }
  }
  frozenPaths.add(path);
  return true;
};

const immutableAttributes = new WeakSet<DecorationAttributes>();
const cloneDecorationAttributes = (
  attributes: DecorationAttributes
): DecorationAttributes => {
  if (immutableAttributes.has(attributes)) {
    return attributes;
  }
  const cloned: Record<string, unknown> = {};

  for (const name of Object.keys(attributes)) {
    const value = Reflect.get(attributes, name) as unknown;

    if (RESERVED_DECORATION_HOST_ATTRIBUTES.has(name.toLowerCase())) {
      throw new Error(
        `Decoration host attribute "${name}" is reserved by the editor.`
      );
    }
    if (name === 'className') {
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
    } else if (!name.startsWith('aria-') && !name.startsWith('data-')) {
      throw new Error(`Unsupported Decoration attribute "${name}".`);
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

    cloned[name] =
      name === 'style' && value
        ? Object.freeze({ ...(value as Record<string, unknown>) })
        : value;
  }

  return Object.freeze(cloned) as DecorationAttributes;
};

const cloneNodeDecorationAttributes = (
  attributes: NodeDecorationAttributes
): NodeDecorationAttributes => {
  if (
    !attributes ||
    typeof attributes !== 'object' ||
    Array.isArray(attributes)
  ) {
    throw new Error('Node decoration attributes must be an object.');
  }
  const cloned: Record<string, unknown> = {};

  for (const name of Object.keys(attributes)) {
    const value = Reflect.get(attributes, name) as unknown;

    if (RESERVED_DECORATION_HOST_ATTRIBUTES.has(name.toLowerCase())) {
      throw new Error(
        `Decoration host attribute "${name}" is reserved by the editor.`
      );
    }
    if (name === 'className') {
      throw new Error(
        'Node decoration does not support className; use data-*, aria-*, or style.'
      );
    }
    if (name === 'style') {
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
    }
    if (!name.startsWith('aria-') && !name.startsWith('data-')) {
      throw new Error(`Unsupported NodeDecoration attribute "${name}".`);
    }
    if (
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

  return Object.freeze(cloned) as NodeDecorationAttributes;
};

const isDecorationPath = (value: unknown): value is Path => {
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

const arePathsEqual = (left: Path, right: Path) => {
  if (left === right) return true;
  if (left.length !== right.length) return false;

  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) return false;
  }

  return true;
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

const isDecorationRange = (value: unknown): value is Range => {
  if (typeof value !== 'object' || value === null) return false;

  const range = value as Range;

  return isDecorationPoint(range.anchor) && isDecorationPoint(range.focus);
};

const areDecorationSlicesEqual = (
  left: DecorationSlice,
  right: DecorationSlice
) =>
  left === right ||
  (getDecorationSliceIdentity(left) === getDecorationSliceIdentity(right) &&
    left.start === right.start &&
    left.end === right.end &&
    areDecorationAttributesEqual(left.attributes, right.attributes));

const areDecorationStylesEqual = (
  left: Readonly<Record<string, unknown>>,
  right: Readonly<Record<string, unknown>>
) => {
  if (left === right) return true;
  const leftNames = Object.keys(left);

  return (
    leftNames.length === Object.keys(right).length &&
    leftNames.every((name) => Object.is(left[name], right[name]))
  );
};

const areDecorationAttributesEqual = (
  left: DecorationAttributes,
  right: DecorationAttributes
) => {
  if (left === right) return true;
  const leftNames = Object.keys(left);

  if (leftNames.length !== Object.keys(right).length) return false;

  return leftNames.every((name) => {
    const leftValue = (left as Record<string, unknown>)[name];
    const rightValue = (right as Record<string, unknown>)[name];

    return name === 'style' && leftValue && rightValue
      ? areDecorationStylesEqual(
          leftValue as Readonly<Record<string, unknown>>,
          rightValue as Readonly<Record<string, unknown>>
        )
      : Object.is(leftValue, rightValue);
  });
};

const areDecorationBucketsEqual = (
  left: readonly DecorationSlice[],
  right: readonly DecorationSlice[]
) =>
  left === right ||
  (left.length === right.length &&
    left.every((slice, index) =>
      areDecorationSlicesEqual(slice, right[index])
    ));

type NativeTextInsertion = Readonly<{
  length: number;
  offset: number;
}>;

const decorationBucketChanges = new WeakMap<
  readonly DecorationSlice[],
  {
    identity: object;
    insertion?: NativeTextInsertion;
    paint?: Readonly<{ start: number; end: number }>;
    previous?: object;
  }
>();

const getDecorationBucketIdentity = (bucket: readonly DecorationSlice[]) => {
  let change = decorationBucketChanges.get(bucket);

  if (!change) {
    change = { identity: {} };
    decorationBucketChanges.set(bucket, change);
  }
  return change.identity;
};

export const getNativeMappedDecorationInsertion = (
  previous: readonly DecorationSlice[],
  next: readonly DecorationSlice[]
) => {
  const mapping = decorationBucketChanges.get(next);

  return mapping?.previous === decorationBucketChanges.get(previous)?.identity
    ? (mapping?.insertion ?? null)
    : null;
};

const recordDecorationPaintChange = (
  previous: readonly DecorationSlice[],
  next: readonly DecorationSlice[],
  insertion?: NativeTextInsertion
) => {
  if (previous === next || next.length === 0) return;
  let prefix = 0;

  while (
    prefix < previous.length &&
    prefix < next.length &&
    areDecorationSlicesEqual(previous[prefix], next[prefix])
  ) {
    prefix += 1;
  }
  let previousEnd = previous.length;
  let nextEnd = next.length;

  while (
    previousEnd > prefix &&
    nextEnd > prefix &&
    areDecorationSlicesEqual(previous[previousEnd - 1], next[nextEnd - 1])
  ) {
    previousEnd -= 1;
    nextEnd -= 1;
  }
  let start = Infinity;
  let end = 0;

  for (let index = prefix; index < previousEnd; index++) {
    start = Math.min(start, previous[index].start);
    end = Math.max(end, previous[index].end);
  }
  for (let index = prefix; index < nextEnd; index++) {
    start = Math.min(start, next[index].start);
    end = Math.max(end, next[index].end);
  }
  const existing = decorationBucketChanges.get(next);

  decorationBucketChanges.set(next, {
    identity: existing?.identity ?? {},
    insertion,
    paint: start === Infinity ? undefined : { start, end },
    previous: getDecorationBucketIdentity(previous),
  });
};

export const getDecorationPaintChange = (
  previous: readonly DecorationSlice[],
  next: readonly DecorationSlice[]
) => {
  const change = decorationBucketChanges.get(next);

  return change?.previous === decorationBucketChanges.get(previous)?.identity
    ? (change?.paint ?? null)
    : null;
};

type NativeTextChange = readonly [
  fromA: number,
  toA: number,
  fromB: number,
  toB: number,
];

const mapSliceEdge = (
  changes: readonly NativeTextChange[],
  offset: number,
  edge: 'end' | 'start'
): number | 'crossed' => {
  let shift = 0;

  for (const [fromA, toA, newTextStart, newTextEnd] of changes) {
    if (offset < fromA) break;
    if (offset > fromA && offset < toA) return 'crossed';
    if (offset <= toA) return edge === 'start' ? newTextEnd : newTextStart;
    shift = newTextEnd - toA;
  }

  return offset + shift;
};

const getNativeTextInsertion = (
  changes: readonly NativeTextChange[]
): NativeTextInsertion | undefined => {
  const [change] = changes;

  return change && changes.length === 1 && change[0] === change[1]
    ? { length: change[3] - change[2], offset: change[0] }
    : undefined;
};

const mapDecorationSlicesThroughChanges = (
  slices: readonly DecorationSlice[],
  changes: readonly NativeTextChange[]
) => {
  let changed = false;
  const mapped: DecorationSlice[] = [];

  for (const slice of slices) {
    const start = mapSliceEdge(changes, slice.start, 'start');
    const end = mapSliceEdge(changes, slice.end, 'end');

    if (start === slice.start && end === slice.end) {
      mapped.push(slice);
      continue;
    }
    changed = true;
    if (start === 'crossed' || end === 'crossed' || end <= start) continue;

    const mappedSlice = Object.freeze({ ...slice, end, start });

    DECORATION_SLICE_IDENTITIES.set(
      mappedSlice,
      getDecorationSliceIdentity(slice)
    );
    mapped.push(mappedSlice);
  }

  return changed ? Object.freeze(mapped) : slices;
};

const getNativeTextChanges = (
  commit: EditorCommit,
  root: RootKey,
  textKeys: readonly NodeKey[]
) => {
  const before = getEditorCommitSnapshot(commit, root, 'before');
  const after = getEditorCommitSnapshot(commit, root);
  const beforeIndex = valueRootIndex(
    getEditorCommitValue(commit, 'before'),
    root
  );
  const afterIndex = valueRootIndex(getEditorCommitValue(commit), root);
  const ranges: NativeTextChange[] = [];
  const changesByNodeKey = new Map<NodeKey, readonly NativeTextChange[]>();

  commit.changes.iterChangedRanges((changedRoot, fromA, toA, fromB, toB) => {
    if ((changedRoot ?? 'main') === root) ranges.push([fromA, toA, fromB, toB]);
  });
  for (const nodeKey of textKeys) {
    const beforePath = before.index.pathOf(nodeKey);
    const afterPath = after.index.pathOf(nodeKey);

    if (!beforePath || !afterPath) return null;
    const beforeNode = getDescendantAtPath(before, beforePath);
    const afterNode = getDescendantAtPath(after, afterPath);

    if (!NodeApi.isText(beforeNode) || !NodeApi.isText(afterNode)) return null;
    const beforeStart = beforeIndex.positionAt({ offset: 0, path: beforePath });
    const beforeEnd = beforeStart + beforeNode.text.length;
    const afterStart = afterIndex.positionAt({ offset: 0, path: afterPath });
    const changes: NativeTextChange[] = [];

    for (const [fromA, toA, fromB, toB] of ranges) {
      if (toA < beforeStart || fromA > beforeEnd) continue;
      if (fromA < beforeStart || toA > beforeEnd) return null;
      changes.push([
        fromA - beforeStart,
        toA - beforeStart,
        fromB - afterStart,
        toB - afterStart,
      ]);
    }
    changesByNodeKey.set(nodeKey, changes);
  }

  return changesByNodeKey;
};

const validateDecorationSources = <E, TWidget = ReactNode>(
  sources: ReadonlyArray<DecorationSource<E, TWidget>>
) => {
  const ids = new Set<string>();

  for (const source of sources) {
    if (source.id.length === 0) {
      throw new Error('Decoration source ids must be non-empty.');
    }
    if (ids.has(source.id)) {
      throw new Error(`Duplicate decoration source id "${source.id}".`);
    }

    ids.add(source.id);
  }
};

type SnapshotInputEntry = Readonly<{
  node: Descendant;
  nodeKey: NodeKey;
  path: Path;
}>;

const SNAPSHOT_INPUT_ENTRIES_CACHE = new WeakMap<
  EditorSnapshot,
  readonly SnapshotInputEntry[]
>();

const getInputEntries = (
  snapshot: EditorSnapshot
): readonly SnapshotInputEntry[] => {
  const cached = SNAPSHOT_INPUT_ENTRIES_CACHE.get(snapshot);

  if (cached) return cached;

  const rawEntries = snapshot.index.entries();
  const { children } = snapshot;
  const result: SnapshotInputEntry[] = [];

  for (const [nodeKey, path] of rawEntries) {
    let node: Descendant | null = null;
    const len = path.length;

    if (len === 1) {
      node = children[path[0]] ?? null;
    } else if (len === 2) {
      const parent = children[path[0]];

      node =
        parent && 'children' in parent
          ? (parent.children[path[1]] ?? null)
          : null;
    } else {
      node = getDescendantAtPath(snapshot, path);
    }

    if (node) {
      result.push({ node, nodeKey, path });
    }
  }

  SNAPSHOT_INPUT_ENTRIES_CACHE.set(snapshot, result);

  return result;
};

const freezeSourceBucket = (
  parts: readonly DecorationOutputPart[],
  snapshot: EditorSnapshot
) => {
  if (parts.length === 1) {
    return parts[0].slices;
  }

  const ordered = [...parts].sort((left, right) => {
    const leftPath = snapshot.index.pathOf(left.inputKey);
    const rightPath = snapshot.index.pathOf(right.inputKey);

    if (!leftPath) {
      return rightPath ? 1 : left.inputKey.localeCompare(right.inputKey);
    }
    if (!rightPath) return -1;

    return comparePaths(leftPath, rightPath);
  });
  const bucket = ordered.flatMap(({ slices: partSlices }) => partSlices);

  return bucket.length === 0 ? EMPTY_DECORATION_SLICES : Object.freeze(bucket);
};

export const createPliteDecorationManager = <E, TWidget = ReactNode>(
  editor: E,
  initialSources: ReadonlyArray<DecorationSource<E, TWidget>>
): PliteDecorationManager<E, TWidget> => {
  validateDecorationSources(initialSources);

  type ExactSource = DecorationSource<E, TWidget>;

  const runtimeEditor = editor as unknown as EditorType;
  const readerRoot = getEditorRuntimeRoot(runtimeEditor);
  const readerPublicRoot = toPublicRoot(readerRoot);

  const listenersByNodeKey = new Map<NodeKey, (() => void) | Set<() => void>>();
  const nodeDecorationListenersByNodeKey = new Map<
    NodeKey,
    (() => void) | Set<() => void>
  >();
  const textStructuralListenersByNodeKey = new Map<NodeKey, Set<() => void>>();
  const blockListenersByContainerKey = new Map<
    DecorationContainerKey,
    Set<() => void>
  >();
  const structuralListeners = new Set<() => void>();
  const structuralPresenceListeners = new Set<() => void>();
  const ownerSourcesListeners = new Set<() => void>();
  const listeners = new Set<(changedNodeKeys: readonly NodeKey[]) => void>();
  const mutationBatchers = new Set<(run: () => void) => void>();
  const runWithMutationBatchers = (callback: () => void) => {
    if (mutationBatchers.size === 0) {
      callback();
      return;
    }
    let wrapped = callback;
    for (const batcher of mutationBatchers) {
      const next = wrapped;
      wrapped = () => batcher(next);
    }
    wrapped();
  };
  const allNodeDecorationListeners = new Set<
    (changedNodeKeys: readonly NodeKey[]) => void
  >();
  const mergedByNodeKey = new Map<NodeKey, readonly DecorationSlice[]>();
  const mergedNodeDecorationsByNodeKey = new Map<
    NodeKey,
    readonly CompiledNodeDecoration[]
  >();
  let arbitratedStructural: ArbitratedStructuralDecorations<TWidget> =
    EMPTY_ARBITRATED_STRUCTURAL;
  let destroyed = false;
  let mounted = false;
  let unsubscribeEditor: (() => void) | null = null;
  let unsubscribeView: (() => void) | null = null;
  let version = 0;
  let viewStateEpoch = 0;
  let ownerSources: readonly ExactSource[] | null =
    initialSources.length > 0 ? initialSources : null;
  let providerSources = initialSources;
  const registeredSources = new Map<symbol, ExactSource>();
  let sourceStates: Array<DecorationSourceState<E, TWidget>> = [];
  let activeBatchAffectedNodeKeys: Set<NodeKey> | null = null;
  let activeBatchAffectedNodeDecorationKeys: Set<NodeKey> | null = null;
  let activeBatchStructuralDirty = false;
  const metrics = {
    bucketReadCount: 0,
    changedBucketCount: 0,
    downstreamNodeSubscriptionCount: 0,
    failureCount: 0,
    invalidRangeDropCount: 0,
    reusedRangeCount: 0,
    sourceCount: initialSources.length,
    sourceObserverCount: 0,
    sourceReadCount: 0,
    wakeCount: 0,
  };

  const compiledInputs = new WeakMap<
    MarkDecoration,
    | { slice: DecorationSlice; source: ExactSource; sourceId: string }
    | { slice: DecorationSlice }
  >();

  const isInlineElementNode = (node: Descendant) =>
    NodeApi.isElement(node) &&
    runtimeEditor.read((state) => state.schema.isInline(node));

  const compileInput = (
    source: ExactSource,
    snapshot: EditorSnapshot,
    input: Readonly<{ node: Descendant; nodeKey: NodeKey; path: Path }>,
    keyOwners: DecorationKeyOwners,
    decorations: ReadonlyArray<Decoration<TWidget>>
  ) => {
    const keys: string[] = [];
    const slicesByOutputKey = new Map<NodeKey, DecorationSlice[]>();
    let nodeDecorationsByOutputKey:
      | Map<NodeKey, CompiledNodeDecoration[]>
      | undefined;
    let nodeReverseDepSet: Set<NodeKey> | undefined;
    let inlineWidgets: Array<CompiledInlineWidget<TWidget>> | undefined;
    let inlineReplaces: Array<CompiledInlineReplaceRecord<TWidget>> | undefined;
    let blockWidgets: Array<CompiledBlockWidget<TWidget>> | undefined;
    let blockReplaces: Array<CompiledBlockReplace<TWidget>> | undefined;
    let atomicRanges: CompiledAtomicRange[] | undefined;
    let reverseDepSet: Set<NodeKey> | undefined;
    let containerDepSet: Set<DecorationContainerKey> | undefined;
    const addReverseDep = (nodeKey: NodeKey) => {
      if (nodeKey === input.nodeKey) return;
      reverseDepSet ??= new Set();
      reverseDepSet.add(nodeKey);
    };
    const addNodeReverseDep = (nodeKey: NodeKey) => {
      if (nodeKey === input.nodeKey) return;
      nodeReverseDepSet ??= new Set();
      nodeReverseDepSet.add(nodeKey);
    };
    const addNodeDecoration = (
      nodeKey: NodeKey,
      decoration: CompiledNodeDecoration
    ) => {
      nodeDecorationsByOutputKey ??= new Map();
      const list = nodeDecorationsByOutputKey.get(nodeKey) ?? [];

      list.push(decoration);
      nodeDecorationsByOutputKey.set(nodeKey, list);
    };
    const addContainerDep = (containerKey: DecorationContainerKey) => {
      containerDepSet ??= new Set();
      containerDepSet.add(containerKey);
    };
    const addSlice = (nodeKey: NodeKey, slice: DecorationSlice) => {
      const slices = slicesByOutputKey.get(nodeKey) ?? [];

      slices.push(slice);
      slicesByOutputKey.set(nodeKey, slices);
    };
    // One remembered text serves a code block's syntax ranges, which all sit
    // on the block's one text.
    let targetPath: Path | null = null;
    let targetText: Readonly<{ key: NodeKey; length: number }> | null = null;
    const getTargetText = (path: Path) => {
      if (targetPath && arePathsEqual(targetPath, path)) return targetText;
      const onInput = arePathsEqual(path, input.path);
      const node = onInput ? input.node : getDescendantAtPath(snapshot, path);

      targetPath = [...path];
      targetText = null;
      if (NodeApi.isText(node)) {
        const key = onInput ? input.nodeKey : snapshot.index.keyAt(path);

        if (key) targetText = { key, length: node.text.length };
      }

      return targetText;
    };

    for (const rawDecoration of decorations) {
      if (!rawDecoration || typeof rawDecoration !== 'object') {
        throw new Error(
          `Decoration source "${source.id}" returned an invalid value.`
        );
      }
      const decoration = rawDecoration as Decoration<unknown>;

      if (typeof decoration.key !== 'string' || decoration.key.length === 0) {
        throw new Error(
          `Decoration source "${source.id}" returned an empty key.`
        );
      }
      if (keyOwners.has(decoration.key)) {
        throw new Error(
          `Duplicate Decoration key "${decoration.key}" in source "${source.id}".`
        );
      }

      const kind = decoration.kind ?? 'mark';

      if (kind === 'node') {
        const nodeDec = decoration as NodeDecoration;

        if ((nodeDec.root ?? readerRoot) !== readerRoot) {
          metrics.invalidRangeDropCount += 1;
          continue;
        }
        if (!isDecorationPath(nodeDec.at)) {
          metrics.invalidRangeDropCount += 1;
          continue;
        }
        const targetNode = getDescendantAtPath(snapshot, nodeDec.at);
        const targetKey = snapshot.index.keyAt(nodeDec.at);

        if (!targetNode || !NodeApi.isElement(targetNode) || !targetKey) {
          metrics.invalidRangeDropCount += 1;
          continue;
        }
        const attributes = cloneNodeDecorationAttributes(nodeDec.attributes);

        keyOwners.set(nodeDec.key, input.nodeKey);
        keys.push(nodeDec.key);
        addNodeReverseDep(targetKey);
        addNodeDecoration(
          targetKey,
          Object.freeze({
            attributes,
            identity: JSON.stringify([source.id, nodeDec.key]),
            key: nodeDec.key,
            nodeKey: targetKey,
            sourceId: source.id,
            sourceOrder: 0,
          })
        );
        continue;
      }

      if (kind === 'atomic') {
        const atomicDec = decoration as Extract<
          Decoration<unknown>,
          { kind: 'atomic' }
        >;
        const range =
          isDecorationRange(atomicDec.range) &&
          getReaderRange(atomicDec.range, readerRoot);

        if (!range) {
          metrics.invalidRangeDropCount += 1;
          continue;
        }
        const [start, end] = RangeApi.edges(range);

        if (PointApi.equals(start, end)) {
          metrics.invalidRangeDropCount += 1;
          continue;
        }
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
          metrics.invalidRangeDropCount += 1;
          continue;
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

            if (segments.length === 0) {
              metrics.invalidRangeDropCount += 1;
              continue;
            }
            coveredNodeKeys = segments.map((segment) => segment.key);
          } catch {
            metrics.invalidRangeDropCount += 1;
            continue;
          }
        }

        keyOwners.set(decoration.key, input.nodeKey);
        keys.push(decoration.key);
        for (const coveredKey of coveredNodeKeys) addReverseDep(coveredKey);
        atomicRanges ??= [];
        atomicRanges.push(
          Object.freeze({
            coveredNodeKeys: Object.freeze(coveredNodeKeys),
            endNodeKey: endText.key,
            endOffset: end.offset,
            identity: JSON.stringify([source.id, decoration.key]),
            key: decoration.key,
            sourceId: source.id,
            sourceOrder: 0,
            startNodeKey: startText.key,
            startOffset: start.offset,
          })
        );
        continue;
      }

      if (kind === 'widget') {
        const widgetDec = decoration as Extract<
          Decoration<TWidget>,
          { kind: 'widget' }
        >;

        if (typeof widgetDec.render !== 'function') {
          throw new Error(
            `Widget decoration "${widgetDec.key}" in source "${source.id}" must provide a render function.`
          );
        }
        const side = widgetDec.side ?? 1;

        if (typeof side !== 'number' || !Number.isFinite(side)) {
          metrics.invalidRangeDropCount += 1;
          continue;
        }
        const attributes = widgetDec.attributes
          ? cloneDecorationAttributes(widgetDec.attributes)
          : undefined;

        if (widgetDec.block === true) {
          if ((widgetDec.root ?? readerRoot) !== readerRoot) {
            metrics.invalidRangeDropCount += 1;
            continue;
          }
          const tag = widgetDec.as ?? 'div';

          if (!VALID_DECORATION_BLOCK_TAGS.has(tag)) {
            throw new Error(
              `Block widget "${widgetDec.key}" in source "${source.id}" has unsupported tag "${String(tag)}".`
            );
          }
          if (!isDecorationPath(widgetDec.at)) {
            metrics.invalidRangeDropCount += 1;
            continue;
          }
          const targetNode = getDescendantAtPath(snapshot, widgetDec.at);
          const targetKey = snapshot.index.keyAt(widgetDec.at);

          if (
            !targetNode ||
            !NodeApi.isElement(targetNode) ||
            !targetKey ||
            isInlineElementNode(targetNode)
          ) {
            metrics.invalidRangeDropCount += 1;
            continue;
          }
          const parentPath = widgetDec.at.slice(0, -1);
          const containerKey: DecorationContainerKey =
            parentPath.length === 0
              ? ROOT_CONTAINER_KEY
              : (snapshot.index.keyAt(parentPath) ?? ROOT_CONTAINER_KEY);

          if (parentPath.length > 0 && containerKey === ROOT_CONTAINER_KEY) {
            metrics.invalidRangeDropCount += 1;
            continue;
          }

          keyOwners.set(widgetDec.key, input.nodeKey);
          keys.push(widgetDec.key);
          addReverseDep(targetKey);
          blockWidgets ??= [];
          blockWidgets.push(
            Object.freeze({
              as: tag,
              attributes,
              containerKey,
              identity: JSON.stringify([source.id, widgetDec.key]),
              key: widgetDec.key,
              render: widgetDec.render,
              side,
              sourceId: source.id,
              sourceOrder: 0,
              targetNodeKey: targetKey,
              value: widgetDec.value,
            })
          );
          continue;
        }

        const point =
          isDecorationPoint(widgetDec.at) &&
          getReaderPoint(widgetDec.at, readerRoot);

        if (!point) {
          metrics.invalidRangeDropCount += 1;
          continue;
        }
        const text = getTargetText(point.path);

        if (
          !text ||
          !Number.isInteger(point.offset) ||
          point.offset < 0 ||
          point.offset > text.length
        ) {
          metrics.invalidRangeDropCount += 1;
          continue;
        }

        keyOwners.set(widgetDec.key, input.nodeKey);
        keys.push(widgetDec.key);
        addReverseDep(text.key);
        inlineWidgets ??= [];
        inlineWidgets.push(
          Object.freeze({
            attributes,
            identity: JSON.stringify([source.id, widgetDec.key]),
            key: widgetDec.key,
            nodeKey: text.key,
            offset: point.offset,
            render: widgetDec.render,
            side,
            sourceId: source.id,
            sourceOrder: 0,
            value: widgetDec.value,
          })
        );
        continue;
      }

      if (kind === 'replace') {
        const replaceDec = decoration as Extract<
          Decoration<TWidget>,
          { kind: 'replace' }
        >;

        if (
          replaceDec.render !== undefined &&
          typeof replaceDec.render !== 'function'
        ) {
          throw new Error(
            `Replace decoration "${replaceDec.key}" in source "${source.id}" render must be a function.`
          );
        }
        const attributes = replaceDec.attributes
          ? cloneDecorationAttributes(replaceDec.attributes)
          : undefined;

        if (replaceDec.block === true) {
          if ((replaceDec.root ?? readerRoot) !== readerRoot) {
            metrics.invalidRangeDropCount += 1;
            continue;
          }
          const tag = replaceDec.as ?? 'div';

          if (!VALID_DECORATION_BLOCK_TAGS.has(tag)) {
            throw new Error(
              `Block replace "${replaceDec.key}" in source "${source.id}" has unsupported tag "${String(tag)}".`
            );
          }
          const { from } = replaceDec;
          const to = replaceDec.to ?? from;

          if (
            !isDecorationPath(from) ||
            !isDecorationPath(to) ||
            from.length !== to.length ||
            !PathApi.equals(from.slice(0, -1), to.slice(0, -1))
          ) {
            metrics.invalidRangeDropCount += 1;
            continue;
          }
          const fromIndex = from.at(-1) as number;
          const toIndex = to.at(-1) as number;

          if (fromIndex > toIndex) {
            metrics.invalidRangeDropCount += 1;
            continue;
          }
          const parentPath = from.slice(0, -1);
          const containerKey: DecorationContainerKey =
            parentPath.length === 0
              ? ROOT_CONTAINER_KEY
              : (snapshot.index.keyAt(parentPath) ?? ROOT_CONTAINER_KEY);

          if (parentPath.length > 0 && containerKey === ROOT_CONTAINER_KEY) {
            metrics.invalidRangeDropCount += 1;
            continue;
          }
          const coveredNodeKeys: NodeKey[] = [];
          let validBlocks = true;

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
              validBlocks = false;
              break;
            }
            coveredNodeKeys.push(childKey);
          }
          if (!validBlocks || coveredNodeKeys.length === 0) {
            metrics.invalidRangeDropCount += 1;
            continue;
          }

          keyOwners.set(replaceDec.key, input.nodeKey);
          keys.push(replaceDec.key);
          for (const coveredKey of coveredNodeKeys) addReverseDep(coveredKey);
          addContainerDep(containerKey);
          blockReplaces ??= [];
          blockReplaces.push(
            Object.freeze({
              as: tag,
              attributes,
              containerKey,
              coveredNodeKeys: Object.freeze(coveredNodeKeys),
              fromNodeKey: coveredNodeKeys[0],
              identity: JSON.stringify([source.id, replaceDec.key]),
              key: replaceDec.key,
              render: replaceDec.render,
              sourceId: source.id,
              sourceOrder: 0,
              toNodeKey: coveredNodeKeys.at(-1) as NodeKey,
              value: replaceDec.value,
            })
          );
          continue;
        }

        // Inline replace: must be non-collapsed within a single parent element
        // covering contiguous Text siblings only (no cross-block or inline void splits).
        const range =
          isDecorationRange(replaceDec.range) &&
          getReaderRange(replaceDec.range, readerRoot);

        if (!range) {
          metrics.invalidRangeDropCount += 1;
          continue;
        }
        const [start, end] = RangeApi.edges(range);

        if (PointApi.equals(start, end)) {
          metrics.invalidRangeDropCount += 1;
          continue;
        }
        if (
          start.path.length !== end.path.length ||
          start.path.length < 2 ||
          !PathApi.equals(start.path.slice(0, -1), end.path.slice(0, -1))
        ) {
          metrics.invalidRangeDropCount += 1;
          continue;
        }
        const parentPath = start.path.slice(0, -1);
        const startChildIndex = start.path.at(-1) as number;
        const endChildIndex = end.path.at(-1) as number;
        const segments: CompiledInlineReplaceSegment[] = [];
        let validTextRun = true;

        for (
          let childIndex = startChildIndex;
          childIndex <= endChildIndex;
          childIndex++
        ) {
          const childPath = [...parentPath, childIndex];
          const childNode = getDescendantAtPath(snapshot, childPath);
          const childKey = snapshot.index.keyAt(childPath);

          if (!childNode || !NodeApi.isText(childNode) || !childKey) {
            validTextRun = false;
            break;
          }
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
            validTextRun = false;
            break;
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
        if (!validTextRun || segments.length === 0) {
          metrics.invalidRangeDropCount += 1;
          continue;
        }

        const startKey = segments[0].nodeKey;
        const endKey = segments.at(-1)?.nodeKey as NodeKey;

        keyOwners.set(replaceDec.key, input.nodeKey);
        keys.push(replaceDec.key);
        for (const seg of segments) addReverseDep(seg.nodeKey);
        inlineReplaces ??= [];
        inlineReplaces.push(
          Object.freeze({
            attributes,
            endNodeKey: endKey,
            endOffset: segments.at(-1)?.end as number,
            identity: JSON.stringify([source.id, replaceDec.key]),
            key: replaceDec.key,
            render: replaceDec.render,
            segments: Object.freeze(segments),
            sourceId: source.id,
            sourceOrder: 0,
            startNodeKey: startKey,
            startOffset: segments[0].start,
            value: replaceDec.value,
          })
        );
        continue;
      }

      if (kind !== 'mark') {
        throw new Error(
          `Unknown Decoration kind "${String(kind)}" in source "${source.id}".`
        );
      }

      const markDecoration = decoration as MarkDecoration;
      const cached = compiledInputs.get(markDecoration);
      const range =
        isDecorationRange(markDecoration.range) &&
        getReaderRange(markDecoration.range, readerRoot);

      if (!range) {
        metrics.invalidRangeDropCount += 1;
        continue;
      }
      const { anchor, focus } = range;
      if (arePathsEqual(anchor.path, focus.path)) {
        const text = getTargetText(anchor.path);

        if (
          anchor.offset === focus.offset ||
          !text ||
          anchor.offset < 0 ||
          anchor.offset > text.length ||
          focus.offset < 0 ||
          focus.offset > text.length
        ) {
          metrics.invalidRangeDropCount += 1;
          continue;
        }

        keyOwners.set(markDecoration.key, input.nodeKey);
        keys.push(markDecoration.key);
        if (
          cached &&
          'source' in cached &&
          cached.source === source &&
          cached.sourceId === source.id
        ) {
          metrics.reusedRangeCount += 1;
          addSlice(text.key, cached.slice);
          continue;
        }
        const attributes = cloneDecorationAttributes(markDecoration.attributes);
        const compiledSlice = createDecorationSlice(source.id, {
          attributes,
          end: Math.max(anchor.offset, focus.offset),
          key: markDecoration.key,
          start: Math.min(anchor.offset, focus.offset),
        });

        const slice =
          cached && areDecorationSlicesEqual(cached.slice, compiledSlice)
            ? cached.slice
            : compiledSlice;
        addSlice(text.key, slice);
        if (
          cached !== undefined &&
          isFrozenDataRecord(markDecoration, ['key', 'range', 'attributes']) &&
          isFrozenDataRecord(markDecoration.range, ['anchor', 'focus']) &&
          isFrozenDataRecord(anchor, ['path', 'offset']) &&
          isFrozenDataRecord(focus, ['path', 'offset']) &&
          isFrozenPath(anchor.path) &&
          isFrozenPath(focus.path) &&
          Number.isFinite(slice.start) &&
          Number.isFinite(slice.end) &&
          isFrozenDataRecord(markDecoration.attributes) &&
          (markDecoration.attributes.style === undefined ||
            isFrozenDataRecord(markDecoration.attributes.style))
        ) {
          immutableAttributes.add(markDecoration.attributes);
          compiledInputs.set(markDecoration, {
            slice,
            source,
            sourceId: source.id,
          });
        } else {
          compiledInputs.set(markDecoration, { slice });
        }
        continue;
      }

      let segments;

      try {
        segments = projectRangeInSnapshot(snapshot, range);
      } catch {
        metrics.invalidRangeDropCount += 1;
        continue;
      }

      const attributes = cloneDecorationAttributes(markDecoration.attributes);

      keyOwners.set(markDecoration.key, input.nodeKey);
      keys.push(markDecoration.key);
      for (const segment of segments) {
        addSlice(
          segment.key,
          createDecorationSlice(source.id, {
            attributes,
            end: segment.end,
            key: markDecoration.key,
            start: segment.start,
          })
        );
      }
    }

    const structural: CompiledStructuralInput<TWidget> | null =
      inlineWidgets ||
      inlineReplaces ||
      blockWidgets ||
      blockReplaces ||
      atomicRanges
        ? {
            atomicRanges: atomicRanges ? Object.freeze(atomicRanges) : [],
            blockReplaces: blockReplaces ? Object.freeze(blockReplaces) : [],
            blockWidgets: blockWidgets ? Object.freeze(blockWidgets) : [],
            containerDeps: containerDepSet ? [...containerDepSet] : [],
            inlineReplaces: inlineReplaces ? Object.freeze(inlineReplaces) : [],
            inlineWidgets: inlineWidgets ? Object.freeze(inlineWidgets) : [],
            reverseDeps: reverseDepSet ? [...reverseDepSet] : [],
          }
        : null;

    return {
      keys,
      nodeParts: nodeDecorationsByOutputKey
        ? Array.from(
            nodeDecorationsByOutputKey,
            ([nodeKey, list]): CompiledNodeDecorationInputPart => ({
              decorations: Object.freeze(list),
              nodeKey,
            })
          )
        : [],
      nodeReverseDeps: nodeReverseDepSet ? [...nodeReverseDepSet] : [],
      parts: Array.from(
        slicesByOutputKey,
        ([nodeKey, slices]): CompiledDecorationInputPart => ({
          nodeKey,
          slices,
        })
      ),
      structural,
    };
  };

  const freezeNodeDecorationBucket = (
    parts: readonly NodeDecorationOutputPart[],
    snapshot: EditorSnapshot
  ): readonly CompiledNodeDecoration[] => {
    if (parts.length === 0) return EMPTY_NODE_DECORATIONS;
    if (parts.length === 1) return parts[0].decorations;

    const ordered = parts
      .map((part) => ({
        part,
        path: snapshot.index.pathOf(part.inputKey),
      }))
      .sort((left, right) => {
        if (left.path && right.path) return comparePaths(left.path, right.path);
        if (left.path) return -1;
        if (right.path) return 1;

        return left.part.inputKey.localeCompare(right.part.inputKey);
      });
    const bucket: CompiledNodeDecoration[] = [];

    for (const { part } of ordered) bucket.push(...part.decorations);

    return bucket.length === 0 ? EMPTY_NODE_DECORATIONS : Object.freeze(bucket);
  };

  const setInputNodeReverseDeps = (
    compiled: CompiledDecorationSourceSnapshot<TWidget>,
    inputKey: NodeKey,
    reverseDeps: readonly NodeKey[]
  ) => {
    const previous = compiled.nodeReverseDepsByInputKey.get(inputKey);

    if (previous) {
      for (const depKey of previous) {
        const set = compiled.nodeReverseDepsByNodeKey.get(depKey);

        set?.delete(inputKey);
        if (set?.size === 0) compiled.nodeReverseDepsByNodeKey.delete(depKey);
      }
      compiled.nodeReverseDepsByInputKey.delete(inputKey);
    }

    if (reverseDeps.length > 0) {
      compiled.nodeReverseDepsByInputKey.set(inputKey, reverseDeps);
      for (const depKey of reverseDeps) {
        let set = compiled.nodeReverseDepsByNodeKey.get(depKey);

        if (!set) {
          set = new Set();
          compiled.nodeReverseDepsByNodeKey.set(depKey, set);
        }
        set.add(inputKey);
      }
    }
  };

  const setInputStructural = (
    compiled: CompiledDecorationSourceSnapshot<TWidget>,
    inputKey: NodeKey,
    structural: CompiledStructuralInput<TWidget> | null
  ) => {
    const previousReverseDeps = compiled.reverseDepsByInputKey.get(inputKey);

    if (previousReverseDeps) {
      for (const depKey of previousReverseDeps) {
        const set = compiled.reverseDepsByNodeKey.get(depKey);

        set?.delete(inputKey);
        if (set?.size === 0) compiled.reverseDepsByNodeKey.delete(depKey);
      }
      compiled.reverseDepsByInputKey.delete(inputKey);
    }

    const previousContainerDeps =
      compiled.containerDepsByInputKey.get(inputKey);

    if (previousContainerDeps) {
      for (const containerKey of previousContainerDeps) {
        const set = compiled.containerFoldInputs.get(containerKey);

        set?.delete(inputKey);
        if (set?.size === 0) compiled.containerFoldInputs.delete(containerKey);
      }
      compiled.containerDepsByInputKey.delete(inputKey);
    }

    if (!structural) {
      compiled.inlineWidgetsByInputKey.delete(inputKey);
      compiled.inlineReplacesByInputKey.delete(inputKey);
      compiled.blockWidgetsByInputKey.delete(inputKey);
      compiled.blockReplacesByInputKey.delete(inputKey);
      compiled.atomicRangesByInputKey.delete(inputKey);
    } else {
      if (structural.inlineWidgets.length > 0) {
        compiled.inlineWidgetsByInputKey.set(
          inputKey,
          structural.inlineWidgets
        );
      } else {
        compiled.inlineWidgetsByInputKey.delete(inputKey);
      }
      if (structural.inlineReplaces.length > 0) {
        compiled.inlineReplacesByInputKey.set(
          inputKey,
          structural.inlineReplaces
        );
      } else {
        compiled.inlineReplacesByInputKey.delete(inputKey);
      }
      if (structural.blockWidgets.length > 0) {
        compiled.blockWidgetsByInputKey.set(inputKey, structural.blockWidgets);
      } else {
        compiled.blockWidgetsByInputKey.delete(inputKey);
      }
      if (structural.blockReplaces.length > 0) {
        compiled.blockReplacesByInputKey.set(
          inputKey,
          structural.blockReplaces
        );
      } else {
        compiled.blockReplacesByInputKey.delete(inputKey);
      }
      if (structural.atomicRanges.length > 0) {
        compiled.atomicRangesByInputKey.set(inputKey, structural.atomicRanges);
      } else {
        compiled.atomicRangesByInputKey.delete(inputKey);
      }
      if (structural.reverseDeps.length > 0) {
        compiled.reverseDepsByInputKey.set(inputKey, structural.reverseDeps);
        for (const depKey of structural.reverseDeps) {
          let set = compiled.reverseDepsByNodeKey.get(depKey);

          if (!set) {
            set = new Set();
            compiled.reverseDepsByNodeKey.set(depKey, set);
          }
          set.add(inputKey);
        }
      }
      if (structural.containerDeps.length > 0) {
        compiled.containerDepsByInputKey.set(
          inputKey,
          structural.containerDeps
        );
        for (const containerKey of structural.containerDeps) {
          let set = compiled.containerFoldInputs.get(containerKey);

          if (!set) {
            set = new Set();
            compiled.containerFoldInputs.set(containerKey, set);
          }
          set.add(inputKey);
        }
      }
    }

    compiled.hasStructural =
      compiled.inlineWidgetsByInputKey.size > 0 ||
      compiled.inlineReplacesByInputKey.size > 0 ||
      compiled.blockWidgetsByInputKey.size > 0 ||
      compiled.blockReplacesByInputKey.size > 0 ||
      compiled.atomicRangesByInputKey.size > 0;
  };

  const addInput = (
    compiled: CompiledDecorationSourceSnapshot<TWidget>,
    source: ExactSource,
    snapshot: EditorSnapshot,
    input: Readonly<{ node: Descendant; nodeKey: NodeKey; path: Path }>
  ) => {
    metrics.sourceReadCount += 1;
    const decorations = source.read({
      editor,
      entry: [input.node, input.path],
    });

    if (!Array.isArray(decorations)) {
      throw new Error(`Decoration source "${source.id}" must return an array.`);
    }
    if (decorations.length === 0) return;

    const {
      keys,
      nodeParts,
      nodeReverseDeps,
      parts: inputParts,
      structural,
    } = compileInput(source, snapshot, input, compiled.keyOwners, decorations);

    if (keys.length > 0) compiled.keysByInputKey.set(input.nodeKey, keys);
    if (structural) setInputStructural(compiled, input.nodeKey, structural);
    if (nodeReverseDeps.length > 0) {
      setInputNodeReverseDeps(compiled, input.nodeKey, nodeReverseDeps);
    }
    if (nodeParts.length > 0) {
      compiled.hasNodeDecorations = true;
      compiled.nodeDecorationOutputKeysByInputKey.set(
        input.nodeKey,
        nodeParts.map(({ nodeKey }) => nodeKey)
      );
      for (const { decorations: list, nodeKey: outputKey } of nodeParts) {
        const existingParts =
          compiled.nodeDecorationPartsByOutputKey.get(outputKey) ?? [];

        existingParts.push({
          decorations: list,
          inputKey: input.nodeKey,
        });
        compiled.nodeDecorationPartsByOutputKey.set(outputKey, existingParts);
      }
    }
    if (inputParts.length === 0) return;

    compiled.outputKeysByInputKey.set(
      input.nodeKey,
      inputParts.map(({ nodeKey }) => nodeKey)
    );
    for (const { nodeKey: outputKey, slices } of inputParts) {
      const parts = compiled.partsByOutputKey.get(outputKey) ?? [];

      parts.push({
        inputKey: input.nodeKey,
        slices,
      });
      compiled.partsByOutputKey.set(outputKey, parts);
    }
  };

  const compileAll = (
    state: DecorationSourceState<E, TWidget>,
    snapshot: EditorSnapshot,
    inputs = getInputEntries(snapshot)
  ) => {
    const { generation } = state;
    state.faultBoundary.activate();
    const result = state.faultBoundary.run('read', () =>
      withDocumentViewRead(editor as unknown as EditorType, () => {
        const compiled = createEmptyCompiledSourceSnapshot<TWidget>(
          snapshot.version
        );
        const startBaseVersion = getSnapshotVersion(runtimeEditor);
        const startViewEpoch = viewStateEpoch;

        for (const input of inputs) {
          addInput(compiled, state.definition, snapshot, input);
          if (
            destroyed ||
            state.generation !== generation ||
            ((getSnapshotVersion(runtimeEditor) !== startBaseVersion ||
              viewStateEpoch !== startViewEpoch) &&
              editorGetSnapshot(runtimeEditor).version !== snapshot.version)
          ) {
            return null;
          }
        }
        for (const [outputKey, parts] of compiled.partsByOutputKey) {
          compiled.bucketsByOutputKey.set(
            outputKey,
            freezeSourceBucket(parts, snapshot)
          );
        }
        for (const [
          outputKey,
          parts,
        ] of compiled.nodeDecorationPartsByOutputKey) {
          compiled.nodeDecorationBucketsByOutputKey.set(
            outputKey,
            freezeNodeDecorationBucket(parts, snapshot)
          );
        }

        return compiled;
      })
    );

    if (!result.ok) {
      metrics.failureCount += 1;

      return null;
    }

    return result.value;
  };

  const refreshAll = (
    state: DecorationSourceState<E, TWidget>,
    snapshot: EditorSnapshot,
    inputs?: ReturnType<typeof getInputEntries>
  ) => {
    const hadStructural = state.snapshot.hasStructural;
    const next = compileAll(state, snapshot, inputs);

    if (!next) {
      return {
        affected: [] as readonly NodeKey[],
        affectedNodeDecorations: [] as readonly NodeKey[],
        ok: false,
        structuralDirty: false,
      };
    }

    const affected = new Set<NodeKey>([
      ...state.snapshot.bucketsByOutputKey.keys(),
      ...next.bucketsByOutputKey.keys(),
    ]);
    const affectedNodeDecorations = new Set<NodeKey>([
      ...state.snapshot.nodeDecorationBucketsByOutputKey.keys(),
      ...next.nodeDecorationBucketsByOutputKey.keys(),
    ]);
    const structuralDirty = hadStructural || next.hasStructural;

    state.snapshot = next;

    return {
      affected: [...affected] as readonly NodeKey[],
      affectedNodeDecorations: [
        ...affectedNodeDecorations,
      ] as readonly NodeKey[],
      ok: true,
      structuralDirty,
    };
  };

  const refreshInputs = (
    state: DecorationSourceState<E, TWidget>,
    snapshot: EditorSnapshot,
    inputKeys: readonly NodeKey[]
  ) => {
    if (inputKeys.length === 0) {
      return {
        affectedNodeDecorationKeys: new Set<NodeKey>(),
        affectedOutputKeys: new Set<NodeKey>(),
        changes: [] as readonly DecorationSourceBucketChange[],
        ok: true,
        structuralDirty: false,
      };
    }

    const { generation } = state;
    const hadStructural = state.snapshot.hasStructural;
    state.faultBoundary.activate();
    const result = state.faultBoundary.run('read', () => {
      const previous = state.snapshot;
      const refreshedInputKeys = new Set(inputKeys);
      const addedKeyOwners = new Map<string, NodeKey>();
      const keyOwners: DecorationKeyOwners = {
        has(key) {
          if (addedKeyOwners.has(key)) return true;

          const owner = previous.keyOwners.get(key);

          return owner !== undefined && !refreshedInputKeys.has(owner);
        },
        set(key, owner) {
          addedKeyOwners.set(key, owner);
        },
      };
      const nextInputs = new Array<ReturnType<typeof compileInput> | null>(
        inputKeys.length
      );
      const affectedOutputKeys = new Set<NodeKey>();
      const affectedNodeDecorationOutputKeys = new Set<NodeKey>();
      const changedNodeDecorationKeys = new Set<NodeKey>();
      const changes: DecorationSourceBucketChange[] = [];
      let structuralChanged = false;

      const startBaseVersion = getSnapshotVersion(runtimeEditor);
      const startViewEpoch = viewStateEpoch;
      const aborted = withDocumentViewRead(
        editor as unknown as EditorType,
        () => {
          for (
            let inputIndex = 0;
            inputIndex < inputKeys.length;
            inputIndex++
          ) {
            const inputKey = inputKeys[inputIndex];
            const path = snapshot.index.pathOf(inputKey);
            const node = path && getDescendantAtPath(snapshot, path);

            if (!path || !node) {
              nextInputs[inputIndex] = null;
              continue;
            }
            metrics.sourceReadCount += 1;
            const decorations = state.definition.read({
              editor,
              entry: [node, path],
            });

            if (
              destroyed ||
              state.generation !== generation ||
              ((getSnapshotVersion(runtimeEditor) !== startBaseVersion ||
                viewStateEpoch !== startViewEpoch) &&
                editorGetSnapshot(runtimeEditor).version !== snapshot.version)
            ) {
              return true;
            }

            if (!Array.isArray(decorations)) {
              throw new Error(
                `Decoration source "${state.definition.id}" must return an array.`
              );
            }
            nextInputs[inputIndex] =
              decorations.length === 0
                ? null
                : compileInput(
                    state.definition,
                    snapshot,
                    { node, nodeKey: inputKey, path },
                    keyOwners,
                    decorations
                  );
          }

          return false;
        }
      );

      if (aborted) return null;

      for (let inputIndex = 0; inputIndex < inputKeys.length; inputIndex++) {
        const inputKey = inputKeys[inputIndex];
        const nextInput = nextInputs[inputIndex];
        const hadInputStructural =
          previous.inlineWidgetsByInputKey.has(inputKey) ||
          previous.inlineReplacesByInputKey.has(inputKey) ||
          previous.blockWidgetsByInputKey.has(inputKey) ||
          previous.blockReplacesByInputKey.has(inputKey) ||
          previous.atomicRangesByInputKey.has(inputKey);
        const nextStructural = nextInput?.structural ?? null;

        if (hadInputStructural || nextStructural) {
          setInputStructural(previous, inputKey, nextStructural);
          structuralChanged = true;
        }
        const hadNodeReverseDeps =
          previous.nodeReverseDepsByInputKey.has(inputKey);
        const nextNodeReverseDeps = nextInput?.nodeReverseDeps ?? [];

        if (hadNodeReverseDeps || nextNodeReverseDeps.length > 0) {
          setInputNodeReverseDeps(previous, inputKey, nextNodeReverseDeps);
        }
        const previousNodeOutputKeys =
          previous.nodeDecorationOutputKeysByInputKey.get(inputKey) ?? [];
        const nextNodeParts = nextInput?.nodeParts ?? [];

        if (previousNodeOutputKeys.length > 0 || nextNodeParts.length > 0) {
          for (const outputKey of previousNodeOutputKeys) {
            affectedNodeDecorationOutputKeys.add(outputKey);
            const parts =
              previous.nodeDecorationPartsByOutputKey.get(outputKey);

            if (!parts) continue;
            if (parts.length === 1) {
              previous.nodeDecorationPartsByOutputKey.delete(outputKey);
              continue;
            }
            const partIndex = parts.findIndex(
              (part) => part.inputKey === inputKey
            );

            if (partIndex !== -1) parts.splice(partIndex, 1);
          }
          previous.nodeDecorationOutputKeysByInputKey.delete(inputKey);
          if (nextNodeParts.length > 0) {
            previous.nodeDecorationOutputKeysByInputKey.set(
              inputKey,
              nextNodeParts.map(({ nodeKey }) => nodeKey)
            );
            for (const {
              decorations: list,
              nodeKey: outputKey,
            } of nextNodeParts) {
              const parts =
                previous.nodeDecorationPartsByOutputKey.get(outputKey) ?? [];

              parts.push({ decorations: list, inputKey });
              previous.nodeDecorationPartsByOutputKey.set(outputKey, parts);
              affectedNodeDecorationOutputKeys.add(outputKey);
            }
          }
        }
        const previousKeys = previous.keysByInputKey.get(inputKey);
        let keysUnchanged = false;

        if (
          previousKeys &&
          nextInput &&
          previousKeys.length === nextInput.keys.length
        ) {
          keysUnchanged = true;
          for (let index = 0; index < previousKeys.length; index++) {
            if (previousKeys[index] !== nextInput.keys[index]) {
              keysUnchanged = false;
              break;
            }
          }
        }
        if (keysUnchanged && previousKeys) {
          for (const key of previousKeys) addedKeyOwners.delete(key);
        } else if (previousKeys) {
          for (const key of previousKeys) previous.keyOwners.delete(key);
          previous.keysByInputKey.delete(inputKey);
        }
        const previousOutputKeys =
          previous.outputKeysByInputKey.get(inputKey) ?? [];
        const nextParts = nextInput?.parts ?? [];
        const nextOutputKeys = nextParts.map(({ nodeKey }) => nodeKey);

        if (
          nextInput &&
          previousOutputKeys.length === 1 &&
          nextOutputKeys.length === 1 &&
          previousOutputKeys[0] === nextOutputKeys[0]
        ) {
          if (!keysUnchanged && nextInput.keys.length > 0) {
            previous.keysByInputKey.set(inputKey, nextInput.keys);
          }
          previous.outputKeysByInputKey.set(inputKey, nextOutputKeys);
          const outputKey = nextOutputKeys[0];
          const parts = previous.partsByOutputKey.get(outputKey);
          const nextPart = { inputKey, slices: nextParts[0].slices };

          if (!parts) {
            previous.partsByOutputKey.set(outputKey, [nextPart]);
          } else if (parts.length === 1) {
            parts[0] = nextPart;
          } else {
            const partIndex = parts.findIndex(
              (part) => part.inputKey === inputKey
            );

            if (partIndex !== -1) parts[partIndex] = nextPart;
            else parts.push(nextPart);
          }
          affectedOutputKeys.add(outputKey);

          continue;
        }

        for (const outputKey of previousOutputKeys) {
          affectedOutputKeys.add(outputKey);
          const parts = previous.partsByOutputKey.get(outputKey);

          if (!parts) continue;
          if (parts.length === 1) {
            previous.partsByOutputKey.delete(outputKey);
            continue;
          }
          const partIndex = parts.findIndex(
            (part) => part.inputKey === inputKey
          );

          if (partIndex !== -1) parts.splice(partIndex, 1);
        }
        previous.outputKeysByInputKey.delete(inputKey);

        if (!nextInput) continue;
        if (!keysUnchanged && nextInput.keys.length > 0) {
          previous.keysByInputKey.set(inputKey, nextInput.keys);
        }
        if (nextParts.length === 0) continue;
        previous.outputKeysByInputKey.set(inputKey, nextOutputKeys);
        for (const { nodeKey: outputKey, slices } of nextParts) {
          const parts = previous.partsByOutputKey.get(outputKey) ?? [];

          parts.push({ inputKey, slices });
          previous.partsByOutputKey.set(outputKey, parts);
          affectedOutputKeys.add(outputKey);
        }
      }

      for (const [key, owner] of addedKeyOwners) {
        previous.keyOwners.set(key, owner);
      }

      for (const outputKey of affectedOutputKeys) {
        const parts = previous.partsByOutputKey.get(outputKey);
        const previousBucket =
          previous.bucketsByOutputKey.get(outputKey) ?? EMPTY_DECORATION_SLICES;
        const candidate = parts
          ? freezeSourceBucket(parts, snapshot)
          : EMPTY_DECORATION_SLICES;
        const nextBucket = areDecorationBucketsEqual(previousBucket, candidate)
          ? previousBucket
          : candidate;

        if (nextBucket.length === 0) {
          previous.bucketsByOutputKey.delete(outputKey);
        } else {
          previous.bucketsByOutputKey.set(outputKey, nextBucket);
        }
        if (nextBucket !== previousBucket) {
          changes.push({
            next: nextBucket,
            nodeKey: outputKey,
            previous: previousBucket,
          });
        }
      }

      for (const outputKey of affectedNodeDecorationOutputKeys) {
        const parts = previous.nodeDecorationPartsByOutputKey.get(outputKey);
        const previousBucket =
          previous.nodeDecorationBucketsByOutputKey.get(outputKey) ??
          EMPTY_NODE_DECORATIONS;
        const candidate = parts
          ? freezeNodeDecorationBucket(parts, snapshot)
          : EMPTY_NODE_DECORATIONS;
        const nextBucket = areNodeDecorationsEqual(previousBucket, candidate)
          ? previousBucket
          : candidate;

        if (nextBucket.length === 0) {
          previous.nodeDecorationBucketsByOutputKey.delete(outputKey);
        } else {
          previous.nodeDecorationBucketsByOutputKey.set(outputKey, nextBucket);
        }
        if (nextBucket !== previousBucket) {
          changedNodeDecorationKeys.add(outputKey);
        }
      }
      previous.hasNodeDecorations =
        previous.nodeDecorationBucketsByOutputKey.size > 0;

      return {
        affectedNodeDecorationKeys: changedNodeDecorationKeys,
        affectedOutputKeys,
        changes,
        snapshot: previous,
        structuralChanged:
          structuralChanged || hadStructural !== previous.hasStructural,
      };
    });

    if (!result.ok) {
      metrics.failureCount += 1;

      return {
        affectedNodeDecorationKeys: new Set<NodeKey>(),
        affectedOutputKeys: new Set<NodeKey>(),
        changes: [] as readonly DecorationSourceBucketChange[],
        ok: false,
        structuralDirty: false,
      };
    }

    if (!result.value) {
      return {
        affectedNodeDecorationKeys: new Set<NodeKey>(),
        affectedOutputKeys: new Set<NodeKey>(),
        changes: [] as readonly DecorationSourceBucketChange[],
        ok: false,
        structuralDirty: false,
      };
    }
    result.value.snapshot.version = snapshot.version;
    state.snapshot = result.value.snapshot;

    return {
      affectedNodeDecorationKeys: result.value.affectedNodeDecorationKeys,
      affectedOutputKeys: result.value.affectedOutputKeys,
      changes: result.value.changes,
      ok: true,
      structuralDirty: result.value.structuralChanged,
    };
  };

  const recomputeArbitratedStructural = (
    snapshot: EditorSnapshot
  ): ArbitratedStructuralDecorations<TWidget> => {
    const anySourceHasStructural = sourceStates.some(
      (state) => state.snapshot.hasStructural
    );

    if (!anySourceHasStructural) {
      return EMPTY_ARBITRATED_STRUCTURAL;
    }

    const inlineWidgets: Array<CompiledInlineWidget<TWidget>> = [];
    const inlineReplaces: Array<CompiledInlineReplaceRecord<TWidget>> = [];
    const blockWidgets: Array<CompiledBlockWidget<TWidget>> = [];
    const blockReplaces: Array<CompiledBlockReplace<TWidget>> = [];
    const atomicRanges: CompiledAtomicRange[] = [];

    for (
      let sourceOrder = 0;
      sourceOrder < sourceStates.length;
      sourceOrder++
    ) {
      const snap = sourceStates[sourceOrder].snapshot;

      if (!snap.hasStructural) continue;
      for (const list of snap.inlineWidgetsByInputKey.values()) {
        for (const item of list) {
          inlineWidgets.push(
            item.sourceOrder === sourceOrder
              ? item
              : Object.freeze({ ...item, sourceOrder })
          );
        }
      }
      for (const list of snap.inlineReplacesByInputKey.values()) {
        for (const item of list) {
          inlineReplaces.push(
            item.sourceOrder === sourceOrder
              ? item
              : Object.freeze({ ...item, sourceOrder })
          );
        }
      }
      for (const list of snap.blockWidgetsByInputKey.values()) {
        for (const item of list) {
          blockWidgets.push(
            item.sourceOrder === sourceOrder
              ? item
              : Object.freeze({ ...item, sourceOrder })
          );
        }
      }
      for (const list of snap.blockReplacesByInputKey.values()) {
        for (const item of list) {
          blockReplaces.push(
            item.sourceOrder === sourceOrder
              ? item
              : Object.freeze({ ...item, sourceOrder })
          );
        }
      }
      for (const list of snap.atomicRangesByInputKey.values()) {
        for (const item of list) {
          atomicRanges.push(
            item.sourceOrder === sourceOrder
              ? item
              : Object.freeze({ ...item, sourceOrder })
          );
        }
      }
    }

    return arbitrateStructuralDecorations<TWidget>({
      atomicRanges,
      blockReplaces,
      blockWidgets,
      inlineReplaces,
      inlineWidgets,
      publicRoot: readerPublicRoot,
      snapshot,
    });
  };

  const publishStructural = (
    snapshot = editorGetSnapshot(runtimeEditor),
    force = false
  ) => {
    if (activeBatchAffectedNodeKeys) {
      if (force || arbitratedStructural.hasAnyStructural) {
        activeBatchStructuralDirty = true;
      }

      return;
    }
    const anySourceHasStructural = sourceStates.some(
      (state) => state.snapshot.hasStructural
    );

    if (
      !force &&
      !anySourceHasStructural &&
      !arbitratedStructural.hasAnyStructural
    ) {
      return;
    }

    const previous = arbitratedStructural;
    const next = recomputeArbitratedStructural(snapshot);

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

    arbitratedStructural = next;

    if (
      changedTextKeys.length === 0 &&
      changedContainers.length === 0 &&
      !presenceChanged &&
      !atomicChanged &&
      !foldsChanged
    ) {
      return;
    }

    version += 1;

    if (changedTextKeys.length > 0) {
      listeners.forEach((listener) => listener(changedTextKeys));
    }

    const toWake = new Set<() => void>();

    for (const nodeKey of changedTextKeys) {
      textStructuralListenersByNodeKey
        .get(nodeKey)
        ?.forEach((listener) => toWake.add(listener));
    }
    for (const containerKey of changedContainers) {
      blockListenersByContainerKey
        .get(containerKey)
        ?.forEach((listener) => toWake.add(listener));
    }
    if (presenceChanged) {
      structuralPresenceListeners.forEach((listener) => toWake.add(listener));
    }
    if (
      atomicChanged ||
      foldsChanged ||
      changedContainers.length > 0 ||
      changedTextKeys.length > 0
    ) {
      structuralListeners.forEach((listener) => toWake.add(listener));
    }

    metrics.wakeCount += toWake.size;
    toWake.forEach((listener) => listener());
  };

  const notifyChangedBuckets = (changed: readonly NodeKey[]) => {
    metrics.changedBucketCount += changed.length;
    if (changed.length === 0) return;

    version += 1;
    runWithMutationBatchers(() => {
      listeners.forEach((listener) => listener(changed));
      if (listenersByNodeKey.size === 0) return;

      const nodeListenersToNotify = new Set<() => void>();

      for (const nodeKey of changed) {
        const nodeListeners = listenersByNodeKey.get(nodeKey);

        if (typeof nodeListeners === 'function') {
          nodeListenersToNotify.add(nodeListeners);
        } else {
          nodeListeners?.forEach((listener) => {
            nodeListenersToNotify.add(listener);
          });
        }
      }
      metrics.wakeCount += nodeListenersToNotify.size;
      nodeListenersToNotify.forEach((listener) => listener());
    });
  };

  const notifyChangedNodeDecorations = (changed: readonly NodeKey[]) => {
    if (changed.length === 0) return;

    runWithMutationBatchers(() => {
      const toWake = new Set<() => void>();

      for (const nodeKey of changed) {
        const entry = nodeDecorationListenersByNodeKey.get(nodeKey);

        if (typeof entry === 'function') {
          toWake.add(entry);
        } else {
          entry?.forEach((listener) => toWake.add(listener));
        }
      }
      metrics.wakeCount += toWake.size;
      toWake.forEach((listener) => listener());
      if (allNodeDecorationListeners.size > 0) {
        const frozenChanged = Object.freeze(changed);

        allNodeDecorationListeners.forEach((listener) =>
          listener(frozenChanged)
        );
      }
    });
  };

  const publishClearedSourceBuckets = (
    clearedState: DecorationSourceState<E, TWidget>,
    prevBuckets: ReadonlyMap<NodeKey, readonly DecorationSlice[]>
  ) => {
    if (activeBatchAffectedNodeKeys) {
      for (const nodeKey of prevBuckets.keys()) {
        activeBatchAffectedNodeKeys.add(nodeKey);
      }

      return;
    }

    const otherActiveSources = sourceStates.filter(
      (state) =>
        state !== clearedState && state.snapshot.bucketsByOutputKey.size > 0
    );

    if (otherActiveSources.length === 0) {
      const changed = Array.from(prevBuckets.keys());

      mergedByNodeKey.clear();
      notifyChangedBuckets(changed);

      return;
    }

    const changed: NodeKey[] = [];

    for (const nodeKey of prevBuckets.keys()) {
      const previous = mergedByNodeKey.get(nodeKey) ?? EMPTY_DECORATION_SLICES;
      const slices: DecorationSlice[] = [];

      for (const state of otherActiveSources) {
        const bucket = state.snapshot.bucketsByOutputKey.get(nodeKey);

        if (bucket) slices.push(...bucket);
      }
      const candidate =
        slices.length === 0 ? EMPTY_DECORATION_SLICES : Object.freeze(slices);
      const next = areDecorationBucketsEqual(previous, candidate)
        ? previous
        : candidate;

      if (next === previous) continue;
      recordDecorationPaintChange(previous, next);
      if (next.length === 0) mergedByNodeKey.delete(nodeKey);
      else mergedByNodeKey.set(nodeKey, next);
      changed.push(nodeKey);
    }

    notifyChangedBuckets(changed);
  };

  const publishClearedSourceNodeDecorations = (
    clearedState: DecorationSourceState<E, TWidget>,
    prevNodeBuckets: ReadonlyMap<NodeKey, readonly CompiledNodeDecoration[]>
  ) => {
    if (activeBatchAffectedNodeDecorationKeys) {
      for (const nodeKey of prevNodeBuckets.keys()) {
        activeBatchAffectedNodeDecorationKeys.add(nodeKey);
      }

      return;
    }

    const hasOtherActiveNodeBuckets = sourceStates.some(
      (state) =>
        state !== clearedState &&
        state.snapshot.nodeDecorationBucketsByOutputKey.size > 0
    );

    if (!hasOtherActiveNodeBuckets) {
      const changed = Array.from(prevNodeBuckets.keys());

      mergedNodeDecorationsByNodeKey.clear();
      notifyChangedNodeDecorations(changed);

      return;
    }

    publishMergedNodeDecorations(prevNodeBuckets.keys());
  };

  const publishMergedNodeDecorations = (nodeKeys: Iterable<NodeKey>) => {
    if (activeBatchAffectedNodeDecorationKeys) {
      for (const nodeKey of nodeKeys) {
        activeBatchAffectedNodeDecorationKeys.add(nodeKey);
      }

      return;
    }

    const changed: NodeKey[] = [];
    const uniqueNodeKeys =
      nodeKeys instanceof Set ? nodeKeys : new Set(nodeKeys);

    for (const nodeKey of uniqueNodeKeys) {
      const previous =
        mergedNodeDecorationsByNodeKey.get(nodeKey) ?? EMPTY_NODE_DECORATIONS;
      const decorations: CompiledNodeDecoration[] = [];

      for (
        let sourceOrder = 0;
        sourceOrder < sourceStates.length;
        sourceOrder++
      ) {
        const bucket =
          sourceStates[
            sourceOrder
          ].snapshot.nodeDecorationBucketsByOutputKey.get(nodeKey);

        if (bucket) {
          for (const item of bucket) {
            decorations.push(
              item.sourceOrder === sourceOrder
                ? item
                : Object.freeze({ ...item, sourceOrder })
            );
          }
        }
      }

      const candidate =
        decorations.length === 0
          ? EMPTY_NODE_DECORATIONS
          : Object.freeze(decorations);
      const next = areNodeDecorationsEqual(previous, candidate)
        ? previous
        : candidate;

      if (next === previous) continue;
      if (next.length === 0) mergedNodeDecorationsByNodeKey.delete(nodeKey);
      else mergedNodeDecorationsByNodeKey.set(nodeKey, next);
      changed.push(nodeKey);
    }

    notifyChangedNodeDecorations(changed);
  };

  const publishMergedBuckets = (
    nodeKeys: Iterable<NodeKey>,
    insertionByNodeKey?: ReadonlyMap<NodeKey, NativeTextInsertion>
  ) => {
    if (activeBatchAffectedNodeKeys) {
      for (const nodeKey of nodeKeys) {
        activeBatchAffectedNodeKeys.add(nodeKey);
      }

      return;
    }

    const changed: NodeKey[] = [];
    const uniqueNodeKeys =
      nodeKeys instanceof Set ? nodeKeys : new Set(nodeKeys);

    for (const nodeKey of uniqueNodeKeys) {
      const previous = mergedByNodeKey.get(nodeKey) ?? EMPTY_DECORATION_SLICES;
      const slices: DecorationSlice[] = [];

      for (const state of sourceStates) {
        const bucket = state.snapshot.bucketsByOutputKey.get(nodeKey);

        if (bucket) slices.push(...bucket);
      }
      const candidate =
        slices.length === 0 ? EMPTY_DECORATION_SLICES : Object.freeze(slices);
      const next = areDecorationBucketsEqual(previous, candidate)
        ? previous
        : candidate;

      if (next === previous) continue;
      const candidateInsertion = insertionByNodeKey?.get(nodeKey);
      const insertion =
        candidateInsertion && previous.length === next.length
          ? candidateInsertion
          : undefined;

      recordDecorationPaintChange(previous, next, insertion);
      if (next.length === 0) mergedByNodeKey.delete(nodeKey);
      else mergedByNodeKey.set(nodeKey, next);
      changed.push(nodeKey);
    }

    notifyChangedBuckets(changed);
  };

  const areAllPopulatedSourcesMapped = (
    nodeKey: NodeKey,
    mappedSources: ReadonlySet<DecorationSourceState<E, TWidget>>
  ) =>
    sourceStates.every(
      (state) =>
        mappedSources.has(state) ||
        (state.snapshot.bucketsByOutputKey.get(nodeKey)?.length ?? 0) === 0
    );

  const mapNativeTextChanges = (
    snapshot: EditorSnapshot,
    changesByNodeKey: ReadonlyMap<NodeKey, readonly NativeTextChange[]>
  ) => {
    if (editorGetSnapshot(runtimeEditor).version !== snapshot.version) return;
    const affectedNodeKeys = new Set<NodeKey>();
    const mappedSources = new Set<DecorationSourceState<E, TWidget>>();

    for (const state of sourceStates) {
      if (!pendingRefresh?.sources.has(state)) continue;
      if (state.snapshot.version === snapshot.version) continue;
      mappedSources.add(state);

      for (const [nodeKey, textChanges] of changesByNodeKey) {
        const previousParts = state.snapshot.partsByOutputKey.get(nodeKey);

        if (!previousParts) continue;
        const nextParts = previousParts.map((part) => {
          const slices = mapDecorationSlicesThroughChanges(
            part.slices,
            textChanges
          );

          return slices === part.slices ? part : { ...part, slices };
        });

        if (nextParts.every((part, index) => part === previousParts[index])) {
          continue;
        }
        const next = freezeSourceBucket(nextParts, snapshot);

        state.snapshot.partsByOutputKey.set(nodeKey, nextParts);
        if (next.length === 0) {
          state.snapshot.bucketsByOutputKey.delete(nodeKey);
        } else {
          state.snapshot.bucketsByOutputKey.set(nodeKey, next);
        }
        affectedNodeKeys.add(nodeKey);
      }

      state.snapshot.version = snapshot.version;
    }

    if (destroyed || affectedNodeKeys.size === 0) return;

    const insertionByNodeKey = new Map<NodeKey, NativeTextInsertion>();

    for (const nodeKey of affectedNodeKeys) {
      const textChanges = changesByNodeKey.get(nodeKey);
      const insertion = textChanges
        ? getNativeTextInsertion(textChanges)
        : undefined;

      if (insertion && areAllPopulatedSourcesMapped(nodeKey, mappedSources)) {
        insertionByNodeKey.set(nodeKey, insertion);
      }
    }

    publishMergedBuckets(affectedNodeKeys, insertionByNodeKey);
  };

  const recordSourceRefreshed = (
    state: DecorationSourceState<E, TWidget>,
    snapshotVersion: number,
    nodeKeys: readonly NodeKey[] | 'all'
  ) => {
    if (state.refreshedAtVersion !== snapshotVersion) {
      state.refreshedAtVersion = snapshotVersion;
      state.refreshedKeysAtVersion =
        nodeKeys === 'all' ? 'all' : new Set(nodeKeys);
      return;
    }
    if (nodeKeys === 'all' || state.refreshedKeysAtVersion === 'all') {
      state.refreshedKeysAtVersion = 'all';
      return;
    }
    const keys = state.refreshedKeysAtVersion ?? new Set<NodeKey>();
    state.refreshedKeysAtVersion = keys;
    for (const key of nodeKeys) keys.add(key);
  };

  const refreshState = (
    state: DecorationSourceState<E, TWidget>,
    input: DecorationRefresh,
    snapshot = editorGetSnapshot(runtimeEditor)
  ): boolean => {
    const { generation } = state;

    if (input.clear) {
      const prevSnapshot = state.snapshot;
      const prevBuckets = prevSnapshot.bucketsByOutputKey;
      const prevNodeBuckets = prevSnapshot.nodeDecorationBucketsByOutputKey;
      const hadStructural = prevSnapshot.hasStructural;

      state.snapshot = createEmptyCompiledSourceSnapshot<TWidget>(
        snapshot.version
      );
      recordSourceRefreshed(state, snapshot.version, 'all');
      if (prevBuckets.size > 0) {
        publishClearedSourceBuckets(state, prevBuckets);
      }
      if (prevNodeBuckets.size > 0) {
        publishClearedSourceNodeDecorations(state, prevNodeBuckets);
      }
      if (hadStructural) publishStructural(snapshot, true);

      return true;
    }

    if (input.nodeKeys === 'all') {
      const result = refreshAll(state, snapshot);

      if (result.ok) {
        recordSourceRefreshed(state, snapshot.version, 'all');
      } else if (state.generation === generation) {
        state.refreshedAtVersion = -1;
        state.refreshedKeysAtVersion = null;
      }
      publishMergedBuckets(result.affected);
      publishMergedNodeDecorations(result.affectedNodeDecorations);
      if (result.structuralDirty) publishStructural(snapshot, true);

      return result.ok;
    }

    const result = refreshInputs(state, snapshot, input.nodeKeys);

    if (result.ok) {
      recordSourceRefreshed(state, snapshot.version, input.nodeKeys);
    } else if (state.generation === generation) {
      state.refreshedAtVersion = -1;
      state.refreshedKeysAtVersion = null;
    }
    if (result.changes.length > 0) {
      publishMergedBuckets(result.changes.map(({ nodeKey }) => nodeKey));
    }
    if (result.affectedNodeDecorationKeys.size > 0) {
      publishMergedNodeDecorations(result.affectedNodeDecorationKeys);
    }
    if (result.structuralDirty) publishStructural(snapshot, true);

    return result.ok;
  };

  let reconcileGeneration = 0;

  const startObservation = (state: DecorationSourceState<E, TWidget>) => {
    const { observe } = state.definition;

    if (!observe || state.cleanup || destroyed || !mounted) return false;

    let refreshedSynchronously = false;
    const initializedFromEmpty =
      state.snapshot.bucketsByOutputKey.size === 0 &&
      state.snapshot.nodeDecorationBucketsByOutputKey.size === 0 &&
      !state.snapshot.hasStructural;
    const { observationGeneration } = state;
    const startReconcile = reconcileGeneration;
    state.faultBoundary.activate();
    const result = state.faultBoundary.run('resolve', () => {
      const cleanup = observe({
        editor,
        refresh: (input) => {
          const isClear = input.clear === true;
          const isEmptyRefresh =
            !isClear &&
            Array.isArray(input.nodeKeys) &&
            input.nodeKeys.length === 0;

          if (!isClear && !isEmptyRefresh) {
            state.dormant = false;
          }
          const ok = flushObserverRefresh(state, input, observationGeneration);

          if (
            ok &&
            (isClear || isEmptyRefresh) &&
            !stateHasActiveDecorations(state.snapshot)
          ) {
            state.dormant = true;
          }

          if (
            ok &&
            (isClear ||
              input.nodeKeys === 'all' ||
              (initializedFromEmpty && isEmptyRefresh))
          ) {
            refreshedSynchronously = true;
          }
        },
      });

      if (typeof cleanup !== 'function') {
        throw new Error(
          `Decoration source "${state.definition.id}" observe must return a cleanup function.`
        );
      }

      return cleanup;
    });

    if (!result.ok) {
      metrics.failureCount += 1;
      return false;
    }

    if (
      destroyed ||
      !mounted ||
      state.observationGeneration !== observationGeneration ||
      (reconcileGeneration !== startReconcile && !sourceStates.includes(state))
    ) {
      try {
        result.value();
      } catch (error) {
        console.error(
          `Decoration source "${state.definition.id}" failed during cleanup.`,
          error
        );
      }

      return false;
    }

    state.cleanup = result.value;
    metrics.sourceObserverCount += 1;

    return refreshedSynchronously;
  };

  const stopObservation = (state: DecorationSourceState<E, TWidget>) => {
    const { cleanup } = state;

    state.generation += 1;
    state.observationGeneration += 1;

    if (!cleanup) return;

    state.cleanup = null;
    metrics.sourceObserverCount -= 1;
    try {
      cleanup();
    } catch (error) {
      console.error(
        `Decoration source "${state.definition.id}" failed during cleanup.`,
        error
      );
    }
  };

  const createState = (
    definition: ExactSource,
    snapshot: EditorSnapshot,
    inputs?: ReturnType<typeof getInputEntries>,
    compile = definition.observe === undefined
  ) => {
    const state: DecorationSourceState<E, TWidget> = {
      cleanup: null,
      definition,
      dormant: false,
      faultBoundary: createDecorationSourceFaultBoundary({
        id: definition.id,
      }),
      generation: 0,
      observationGeneration: 0,
      refreshedAtVersion: -1,
      refreshedKeysAtVersion: null,
      snapshot: createEmptyCompiledSourceSnapshot<TWidget>(),
    };
    const compiled = compile ? compileAll(state, snapshot, inputs) : null;

    if (compiled) state.snapshot = compiled;

    return state;
  };

  const initialSnapshot = editorGetSnapshot(runtimeEditor);
  let initialInputs: ReturnType<typeof getInputEntries> | undefined;

  sourceStates = initialSources.map((source) =>
    createState(
      source,
      initialSnapshot,
      source.observe
        ? undefined
        : (initialInputs ??= getInputEntries(initialSnapshot))
    )
  );
  let lastEditorVersion = initialSnapshot.version;
  let lastEditorChildren = rootNodesOf(initialSnapshot, 'children');
  const initialMergedBuckets = new Map<NodeKey, DecorationSlice[]>();

  for (const state of sourceStates) {
    for (const [nodeKey, bucket] of state.snapshot.bucketsByOutputKey) {
      const merged = initialMergedBuckets.get(nodeKey) ?? [];

      merged.push(...bucket);
      initialMergedBuckets.set(nodeKey, merged);
    }
  }
  for (const [nodeKey, bucket] of initialMergedBuckets) {
    mergedByNodeKey.set(nodeKey, Object.freeze(bucket));
  }
  const initialNodeDecorationKeys = new Set<NodeKey>();

  for (const state of sourceStates) {
    for (const nodeKey of state.snapshot.nodeDecorationBucketsByOutputKey.keys()) {
      initialNodeDecorationKeys.add(nodeKey);
    }
  }
  if (initialNodeDecorationKeys.size > 0) {
    publishMergedNodeDecorations(initialNodeDecorationKeys);
  }
  if (sourceStates.some((state) => state.snapshot.hasStructural)) {
    arbitratedStructural = recomputeArbitratedStructural(initialSnapshot);
  }
  if (initialMergedBuckets.size > 0 || arbitratedStructural.hasAnyStructural) {
    version += 1;
  }

  const reconcileSources = (nextSources: readonly ExactSource[]) => {
    validateDecorationSources(nextSources);
    reconcileGeneration += 1;
    const currentReconcile = reconcileGeneration;

    const snapshot = editorGetSnapshot(runtimeEditor);
    let inputs: ReturnType<typeof getInputEntries> | undefined;
    const getInputs = () => (inputs ??= getInputEntries(snapshot));
    const previousStates = new Map(
      sourceStates.map((state) => [state.definition.id, state])
    );
    const previousOrder = sourceStates.map(({ definition }) => definition.id);
    const affected = new Set<NodeKey>();
    const affectedNodeDecorations = new Set<NodeKey>();
    const nextStates = nextSources.map((definition) => {
      const current = previousStates.get(definition.id);

      if (!current) {
        const created = createState(
          definition,
          snapshot,
          definition.observe ? undefined : getInputs()
        );

        if (mounted && definition.observe) {
          const refreshedSynchronously = startObservation(created);

          if (
            reconcileGeneration === currentReconcile &&
            created.cleanup &&
            !refreshedSynchronously
          ) {
            const refreshed = refreshAll(created, snapshot, getInputs());

            if (refreshed.ok) prunePendingSourceKeys(created, 'all');
          }
        }

        created.snapshot.bucketsByOutputKey.forEach((_bucket, nodeKey) => {
          affected.add(nodeKey);
        });
        created.snapshot.nodeDecorationBucketsByOutputKey.forEach(
          (_bucket, nodeKey) => {
            affectedNodeDecorations.add(nodeKey);
          }
        );

        return created;
      }

      previousStates.delete(definition.id);
      const readChanged = current.definition.read !== definition.read;
      const observeChanged = current.definition.observe !== definition.observe;
      let refreshedSynchronously = false;

      if (observeChanged) stopObservation(current);
      if (readChanged || observeChanged) {
        current.refreshedAtVersion = -1;
        current.refreshedKeysAtVersion = null;
      }
      if (readChanged) current.generation += 1;
      current.definition = definition;
      if (observeChanged && mounted) {
        refreshedSynchronously = startObservation(current);
      }
      if (
        reconcileGeneration === currentReconcile &&
        (readChanged || observeChanged) &&
        (!definition.observe || (mounted && current.cleanup)) &&
        !refreshedSynchronously
      ) {
        const refreshed = refreshAll(current, snapshot, getInputs());

        if (refreshed.ok) {
          prunePendingSourceKeys(current, 'all');
          const frames = activeObserverFrames.get(current);

          if (frames) {
            for (const enclosing of frames) enclosing.covered = 'all';
          }
        }
        refreshed.affected.forEach((nodeKey) => {
          affected.add(nodeKey);
        });
        refreshed.affectedNodeDecorations.forEach((nodeKey) => {
          affectedNodeDecorations.add(nodeKey);
        });
      }

      return current;
    });

    if (reconcileGeneration !== currentReconcile) {
      for (const state of nextStates) {
        if (!sourceStates.includes(state)) stopObservation(state);
      }

      return;
    }

    previousStates.forEach((state) => {
      stopObservation(state);
      pendingRefresh?.sources.delete(state);
      state.snapshot.bucketsByOutputKey.forEach((_bucket, nodeKey) => {
        affected.add(nodeKey);
      });
      state.snapshot.nodeDecorationBucketsByOutputKey.forEach(
        (_bucket, nodeKey) => {
          affectedNodeDecorations.add(nodeKey);
        }
      );
    });
    sourceStates = nextStates;
    metrics.sourceCount = sourceStates.length;

    if (
      previousOrder.length !== sourceStates.length ||
      previousOrder.some(
        (id, index) => id !== sourceStates[index]?.definition.id
      )
    ) {
      mergedByNodeKey.forEach((_bucket, nodeKey) => affected.add(nodeKey));
      mergedNodeDecorationsByNodeKey.forEach((_bucket, nodeKey) =>
        affectedNodeDecorations.add(nodeKey)
      );
      sourceStates.forEach((state) => {
        state.snapshot.bucketsByOutputKey.forEach((_bucket, nodeKey) => {
          affected.add(nodeKey);
        });
        state.snapshot.nodeDecorationBucketsByOutputKey.forEach(
          (_bucket, nodeKey) => {
            affectedNodeDecorations.add(nodeKey);
          }
        );
      });
    }

    publishMergedBuckets(affected);
    publishMergedNodeDecorations(affectedNodeDecorations);
    publishStructural(snapshot, true);
  };

  const reconcileAllSources = () =>
    reconcileSources([...providerSources, ...registeredSources.values()]);

  let pendingRefresh:
    | {
        sources: Map<
          DecorationSourceState<E, TWidget>,
          {
            generation: number;
            inputKeys: Set<NodeKey> | null;
          }
        >;
        snapshot: EditorSnapshot;
        startedAt: number;
        structuralDirty?: boolean;
      }
    | undefined;
  let activePendingFlush: typeof pendingRefresh = undefined;
  let cancelPendingRefresh = () => {};
  let refreshOnMount = false;

  const clearPendingRefresh = () => {
    cancelPendingRefresh();
    cancelPendingRefresh = () => {};
    pendingRefresh = undefined;
  };

  const activeObserverFrames = new Map<
    DecorationSourceState<E, TWidget>,
    Array<{ covered: Set<NodeKey> | 'all' }>
  >();

  const createObserverFrame = (): { covered: Set<NodeKey> | 'all' } => ({
    covered: new Set<NodeKey>(),
  });

  const prunePendingIn = (
    pending: typeof pendingRefresh,
    state: DecorationSourceState<E, TWidget>,
    nodeKeys: readonly NodeKey[] | 'all'
  ) => {
    const request = pending?.sources.get(state);

    if (!pending || !request) return;
    if (nodeKeys === 'all') {
      pending.sources.delete(state);
    } else if (request.inputKeys !== null) {
      const remaining = new Set(request.inputKeys);

      for (const key of nodeKeys) remaining.delete(key);
      if (remaining.size === 0) {
        pending.sources.delete(state);
      } else {
        pending.sources.set(state, {
          generation: state.generation,
          inputKeys: remaining,
        });
      }
    }
    if (pendingRefresh === pending && pending.sources.size === 0) {
      clearPendingRefresh();
    }
  };

  const prunePendingSourceKeys = (
    state: DecorationSourceState<E, TWidget>,
    nodeKeys: readonly NodeKey[] | 'all'
  ) => {
    prunePendingIn(pendingRefresh, state, nodeKeys);
    prunePendingIn(activePendingFlush, state, nodeKeys);
  };

  const flushObserverRefresh = (
    state: DecorationSourceState<E, TWidget>,
    input: DecorationRefresh,
    observationGeneration: number
  ): boolean => {
    if (
      destroyed ||
      !mounted ||
      observationGeneration !== state.observationGeneration
    ) {
      return false;
    }

    const snapshot = editorGetSnapshot(runtimeEditor);
    const priorPending = pendingRefresh;
    const priorRequest = priorPending?.sources.get(state);
    const activeFlushRequest = activePendingFlush?.sources.get(state);
    const priorStartedAt =
      priorRequest && priorPending
        ? priorPending.startedAt
        : activeFlushRequest && activePendingFlush
          ? activePendingFlush.startedAt
          : undefined;
    state.generation += 1;
    const { generation } = state;

    // Keep prior deferred typing keys and in-flight flush entries aligned with
    // this generation so an observer push on other keys cannot drop them.
    if (priorRequest && priorPending) {
      priorPending.sources.set(state, {
        generation,
        inputKeys: priorRequest.inputKeys,
      });
    }
    if (activeFlushRequest && activePendingFlush) {
      activePendingFlush.sources.set(state, {
        generation,
        inputKeys: activeFlushRequest.inputKeys,
      });
    }

    const frame = createObserverFrame();
    const frames = activeObserverFrames.get(state) ?? [];
    frames.push(frame);
    activeObserverFrames.set(state, frames);

    let ok = false;
    try {
      ok = refreshState(state, input, snapshot);
    } finally {
      frames.pop();
      if (frames.length === 0) activeObserverFrames.delete(state);
    }

    const coveredKeys: 'all' | readonly NodeKey[] = input.clear
      ? 'all'
      : input.nodeKeys;

    if (ok) {
      for (const enclosing of frames) {
        if (coveredKeys === 'all' || enclosing.covered === 'all') {
          enclosing.covered = 'all';
        } else {
          for (const key of coveredKeys) enclosing.covered.add(key);
        }
      }
      if (pendingRefresh?.snapshot.version === snapshot.version) {
        prunePendingIn(pendingRefresh, state, coveredKeys);
      }
      if (activePendingFlush?.snapshot.version === snapshot.version) {
        prunePendingIn(activePendingFlush, state, coveredKeys);
      }

      return true;
    }

    const { covered } = frame;

    if (
      !destroyed &&
      mounted &&
      observationGeneration === state.observationGeneration &&
      state.generation !== generation &&
      editorGetSnapshot(runtimeEditor).version === snapshot.version &&
      covered !== 'all'
    ) {
      const remaining =
        coveredKeys === 'all'
          ? undefined
          : coveredKeys.filter((key) => !covered.has(key));

      if (remaining === undefined || remaining.length > 0) {
        queueSourceRefresh(snapshot, [state], remaining, priorStartedAt);
        schedulePendingRefresh();
      }
    }

    return false;
  };

  const flushPendingRefresh = () => {
    const pending = pendingRefresh;

    clearPendingRefresh();
    if (!pending || destroyed || !mounted) return;
    const affectedNodeKeys = new Set<NodeKey>();
    const affectedNodeDecorationKeys = new Set<NodeKey>();
    const previousBatch = activeBatchAffectedNodeKeys;
    const previousNodeDecorationBatch = activeBatchAffectedNodeDecorationKeys;
    const previousFlush = activePendingFlush;

    activeBatchAffectedNodeKeys = affectedNodeKeys;
    activeBatchAffectedNodeDecorationKeys = affectedNodeDecorationKeys;
    activePendingFlush = pending;
    let snapshotCurrent = true;
    try {
      while (pending.sources.size > 0) {
        if (
          destroyed ||
          !mounted ||
          pending.snapshot.version !== editorGetSnapshot(runtimeEditor).version
        ) {
          snapshotCurrent = false;
          return;
        }
        const firstEntry = pending.sources.entries().next().value;

        if (!firstEntry) break;
        const [state, request] = firstEntry;

        pending.sources.delete(state);
        if (state.generation !== request.generation) continue;

        const { generation } = state;
        const readSnapshot = pending.snapshot;
        const frame = createObserverFrame();
        const frames = activeObserverFrames.get(state) ?? [];

        frames.push(frame);
        activeObserverFrames.set(state, frames);

        let ok = false;
        try {
          if (request.inputKeys === null) {
            const refreshed = refreshAll(state, readSnapshot);

            ({ ok } = refreshed);
            if (refreshed.structuralDirty) activeBatchStructuralDirty = true;
            for (const nodeKey of refreshed.affected) {
              affectedNodeKeys.add(nodeKey);
            }
            for (const nodeKey of refreshed.affectedNodeDecorations) {
              affectedNodeDecorationKeys.add(nodeKey);
            }
          } else {
            const result = refreshInputs(state, readSnapshot, [
              ...request.inputKeys,
            ]);

            ({ ok } = result);
            if (result.structuralDirty) activeBatchStructuralDirty = true;
            for (const change of result.changes) {
              affectedNodeKeys.add(change.nodeKey);
            }
            for (const nodeKey of result.affectedNodeDecorationKeys) {
              affectedNodeDecorationKeys.add(nodeKey);
            }
          }
        } finally {
          frames.pop();
          if (frames.length === 0) activeObserverFrames.delete(state);
        }

        const { covered } = frame;

        if (
          !ok &&
          !destroyed &&
          mounted &&
          (state.generation !== generation ||
            pending.snapshot.version !== readSnapshot.version) &&
          sourceStates.includes(state) &&
          editorGetSnapshot(runtimeEditor).version ===
            pending.snapshot.version &&
          covered !== 'all'
        ) {
          const remaining =
            request.inputKeys === null
              ? undefined
              : [...request.inputKeys].filter((key) => !covered.has(key));

          if (remaining === undefined || remaining.length > 0) {
            queueSourceRefresh(
              pending.snapshot,
              [state],
              remaining,
              pending.startedAt
            );
            schedulePendingRefresh();
          }
        }
      }
    } finally {
      const shouldPublishStructural =
        snapshotCurrent &&
        (activeBatchStructuralDirty || Boolean(pending.structuralDirty));
      activePendingFlush = previousFlush;
      activeBatchAffectedNodeKeys = previousBatch;
      activeBatchAffectedNodeDecorationKeys = previousNodeDecorationBatch;
      activeBatchStructuralDirty = false;
      if (!destroyed && affectedNodeKeys.size > 0) {
        publishMergedBuckets(affectedNodeKeys);
      }
      if (!destroyed && affectedNodeDecorationKeys.size > 0) {
        publishMergedNodeDecorations(affectedNodeDecorationKeys);
      }
      if (!destroyed && shouldPublishStructural) {
        publishStructural(pending.snapshot, true);
      }
    }
  };

  const queueSourceRefresh = (
    snapshot: EditorSnapshot,
    states: ReadonlyArray<DecorationSourceState<E, TWidget>>,
    inputKeys: readonly NodeKey[] | undefined,
    startedAt?: number
  ) => {
    if (states.length === 0) return;
    pendingRefresh ??= {
      snapshot,
      sources: new Map(),
      startedAt: startedAt ?? performance.now(),
    };
    const pending = pendingRefresh;

    if (startedAt !== undefined && startedAt < pending.startedAt) {
      pending.startedAt = startedAt;
    }
    pending.snapshot = snapshot;
    for (const state of states) {
      const previous = pending.sources.get(state);
      const inFlight = activePendingFlush?.sources.get(state);

      if (inFlight && activePendingFlush) {
        if (activePendingFlush.startedAt < pending.startedAt) {
          pending.startedAt = activePendingFlush.startedAt;
        }
        activePendingFlush.sources.delete(state);
      }

      const keys =
        previous?.inputKeys === null ||
        inFlight?.inputKeys === null ||
        inputKeys === undefined
          ? null
          : new Set<NodeKey>(previous?.inputKeys);

      if (keys && inFlight?.inputKeys) {
        inFlight.inputKeys.forEach((key) => keys.add(key));
      }
      inputKeys?.forEach((key) => keys?.add(key));
      state.generation += 1;
      pending.sources.set(state, {
        generation: state.generation,
        inputKeys: keys,
      });
    }
  };

  const schedulePendingRefresh = () => {
    if (!pendingRefresh || pendingRefresh.sources.size === 0) return;
    cancelPendingRefresh();
    const quietUntil = performance.now() + 50;
    let active = true;
    let frame: number | undefined;
    let task: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      if (active) flushPendingRefresh();
    };
    const deadline = globalThis.setTimeout(
      run,
      Math.max(
        0,
        DECORATION_REFRESH_DEADLINE_MS -
          (performance.now() - pendingRefresh.startedAt)
      )
    );

    if (typeof globalThis.requestAnimationFrame === 'function') {
      frame = globalThis.requestAnimationFrame(() => {
        if (!active) return;
        frame = globalThis.requestAnimationFrame(() => {
          if (active) {
            task = globalThis.setTimeout(
              run,
              Math.max(0, quietUntil - performance.now())
            );
          }
        });
      });
    } else {
      task = globalThis.setTimeout(
        run,
        Math.max(0, quietUntil - performance.now())
      );
    }
    cancelPendingRefresh = () => {
      active = false;
      if (frame !== undefined) globalThis.cancelAnimationFrame(frame);
      if (task !== undefined) globalThis.clearTimeout(task);
      globalThis.clearTimeout(deadline);
    };
  };

  const expandReverseDependentInputs = (
    state: DecorationSourceState<E, TWidget>,
    change: EditorCommit,
    snapshot: EditorSnapshot,
    baseKeys: readonly NodeKey[]
  ): readonly NodeKey[] => {
    const snap = state.snapshot;

    if (!snap.hasStructural && !snap.hasNodeDecorations) return baseKeys;
    let expanded: Set<NodeKey> | undefined;
    const addKey = (key: NodeKey) => {
      expanded ??= new Set(baseKeys);
      expanded.add(key);
    };

    for (const key of baseKeys) {
      const reverseOwners = snap.reverseDepsByNodeKey.get(key);

      if (reverseOwners) {
        for (const owner of reverseOwners) addKey(owner);
      }
      const nodeReverseOwners = snap.nodeReverseDepsByNodeKey.get(key);

      if (nodeReverseOwners) {
        for (const owner of nodeReverseOwners) addKey(owner);
      }
    }
    if (change.changed.hasAny('structure')) {
      for (const [depKey, owners] of snap.reverseDepsByNodeKey) {
        if (!snapshot.index.pathOf(depKey)) {
          for (const owner of owners) addKey(owner);
        }
      }
      for (const [depKey, owners] of snap.nodeReverseDepsByNodeKey) {
        if (!snapshot.index.pathOf(depKey)) {
          for (const owner of owners) addKey(owner);
        }
      }
      const rootFolds = snap.containerFoldInputs.get(ROOT_CONTAINER_KEY);

      if (rootFolds) {
        for (const owner of rootFolds) addKey(owner);
      }
      for (const changedKey of change.changed.nodeKeys(
        'node',
        readerPublicRoot
      )) {
        const containerOwners = snap.containerFoldInputs.get(changedKey);

        if (containerOwners) {
          for (const owner of containerOwners) addKey(owner);
        }
        const path = snapshot.index.pathOf(changedKey);

        if (path && path.length > 1) {
          const parentKey = snapshot.index.keyAt(path.slice(0, -1));
          const parentOwners = parentKey
            ? snap.containerFoldInputs.get(parentKey)
            : undefined;

          if (parentOwners) {
            for (const owner of parentOwners) addKey(owner);
          }
        }
      }
    }

    return expanded ? [...expanded] : baseKeys;
  };

  const manager: PliteDecorationManager<E, TWidget> = {
    destroy() {
      if (destroyed) return;

      destroyed = true;
      mounted = false;
      clearPendingRefresh();
      unsubscribeEditor?.();
      unsubscribeEditor = null;
      unsubscribeView?.();
      unsubscribeView = null;
      sourceStates.forEach(stopObservation);
      sourceStates = [];
      listeners.clear();
      mutationBatchers.clear();
      listenersByNodeKey.clear();
      nodeDecorationListenersByNodeKey.clear();
      textStructuralListenersByNodeKey.clear();
      blockListenersByContainerKey.clear();
      structuralListeners.clear();
      structuralPresenceListeners.clear();
      ownerSourcesListeners.clear();
      mergedByNodeKey.clear();
      mergedNodeDecorationsByNodeKey.clear();
      arbitratedStructural = EMPTY_ARBITRATED_STRUCTURAL;
      metrics.downstreamNodeSubscriptionCount = 0;
      metrics.sourceCount = 0;
    },
    getAtomicIntervals: () => arbitratedStructural.atomicIntervals,
    getBlockDecorationsSnapshot(containerKey) {
      return (
        arbitratedStructural.blockByContainerKey.get(containerKey) ??
        EMPTY_CONTAINER_BLOCK_DECORATIONS
      );
    },
    getBlockFolds: () => arbitratedStructural.blockFolds,
    getMetrics() {
      return Object.freeze({ ...metrics });
    },
    getNodeDecorationsSnapshot(nodeKey) {
      return (
        mergedNodeDecorationsByNodeKey.get(nodeKey) ?? EMPTY_NODE_DECORATIONS
      );
    },
    getNodeSnapshot(nodeKey) {
      metrics.bucketReadCount += 1;

      return mergedByNodeKey.get(nodeKey) ?? EMPTY_DECORATION_SLICES;
    },
    getOwnerSources: () => ownerSources,
    getTextStructuralSnapshot(nodeKey) {
      return (
        arbitratedStructural.textByNodeKey.get(nodeKey) ??
        EMPTY_TEXT_STRUCTURAL_DECORATIONS
      );
    },
    getVersion: () => version,
    hasReplacedRange(range) {
      if (arbitratedStructural.inlineReplaceRanges.length === 0) {
        return false;
      }
      const readerRange = getReaderRange(range, readerRoot);

      if (!readerRange) return false;
      const [start, end] = RangeApi.edges(readerRange);

      for (const replaceRange of arbitratedStructural.inlineReplaceRanges) {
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
    getStructuralTextKeys: () => arbitratedStructural.structuralTextKeys,
    hasNonRootWidgetStructuralDecorations: (options) => {
      if (!arbitratedStructural.hasAnyStructural) return false;
      if (arbitratedStructural.blockFolds.length > 0) {
        return true;
      }
      if (
        !options?.allowTextStructural &&
        (arbitratedStructural.structuralTextKeys.size > 0 ||
          arbitratedStructural.inlineReplaceRanges.length > 0)
      ) {
        return true;
      }
      for (const [
        containerKey,
        container,
      ] of arbitratedStructural.blockByContainerKey) {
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
    hasSources: () => sourceStates.length > 0,
    hasStructuralDecorations: () => arbitratedStructural.hasAnyStructural,
    hasTextStructuralDecoration: (nodeKey) =>
      arbitratedStructural.structuralTextKeys.has(nodeKey),
    mount() {
      if (destroyed) return () => {};
      if (!mounted) {
        mounted = true;
        unsubscribeEditor = getEditorRuntime(runtimeEditor).subscribe(
          (change, snapshot) => {
            lastEditorVersion = snapshot.version;
            lastEditorChildren = rootNodesOf(snapshot, 'children');
            if (pendingRefresh) pendingRefresh.snapshot = snapshot;
            if (!change.changed.hasAny('document')) {
              if (activePendingFlush) activePendingFlush.snapshot = snapshot;
              return;
            }
            if (sourceStates.length === 0) {
              return;
            }

            let activeStates: Array<DecorationSourceState<E, TWidget>> | null =
              null;

            for (const state of sourceStates) {
              if (
                stateHasActiveDecorations(state.snapshot) ||
                (!state.dormant && !isIdleDecorationSource(state.definition))
              ) {
                (activeStates ??= []).push(state);
              }
            }
            if (!activeStates) {
              return;
            }

            let contentInputKeys = getCommitDecorationContentKeys(
              change,
              readerPublicRoot
            );

            if (
              contentInputKeys &&
              (change.changed.hasAny('structure') ||
                change.changed.hasAny('properties'))
            ) {
              const beforeSnapshot = getEditorCommitSnapshot(
                change,
                readerRoot,
                'before'
              );
              const expanded = new Set(contentInputKeys);
              const visit = (node: Descendant, path: Path) => {
                const key = snapshot.index.keyAt(path);

                if (key) expanded.add(key);
                if (!NodeApi.isElement(node)) return;

                const beforePath = key
                  ? beforeSnapshot.index.pathOf(key)
                  : null;
                const beforeNode = beforePath
                  ? getDescendantAtPath(beforeSnapshot, beforePath)
                  : null;

                if (
                  beforeNode &&
                  NodeApi.isElement(beforeNode) &&
                  sameOwnElementProps(beforeNode, node)
                ) {
                  const beforeChildrenSet = new Set<Descendant>(
                    beforeNode.children
                  );

                  for (
                    let index = 0;
                    index < node.children.length;
                    index += 1
                  ) {
                    const child = node.children[index];

                    if (!beforeChildrenSet.has(child)) {
                      visit(child, [...path, index]);
                    }
                  }

                  return;
                }

                for (let index = 0; index < node.children.length; index += 1) {
                  visit(node.children[index], [...path, index]);
                }
              };

              for (const key of change.changed.nodeKeys(
                'node',
                readerPublicRoot
              )) {
                const path = snapshot.index.pathOf(key);
                const node = path && getDescendantAtPath(snapshot, path);

                if (node && path) visit(node, path);
              }
              contentInputKeys = [...expanded];
            }

            let cachedPathKeys: readonly NodeKey[] | undefined;
            const getPathKeys = () =>
              (cachedPathKeys ??= change.changed.nodeKeys(
                'path',
                readerPublicRoot
              ));
            let cachedFullInputKeys: readonly NodeKey[] | undefined;
            const getFullInputKeys = () => {
              if (cachedFullInputKeys !== undefined) return cachedFullInputKeys;
              const pathKeys = getPathKeys();

              if (pathKeys.length === 0) {
                cachedFullInputKeys = contentInputKeys;
              } else {
                const merged = new Set(contentInputKeys);

                for (const key of pathKeys) merged.add(key);
                cachedFullInputKeys = [...merged];
              }

              return cachedFullInputKeys;
            };

            for (const state of activeStates) {
              let baseInputKeys = contentInputKeys;

              if (!state.definition.observe) {
                baseInputKeys = getFullInputKeys();
              } else if (stateHasActiveDecorations(state.snapshot)) {
                const pathKeys = getPathKeys();

                if (pathKeys.length > 0) {
                  let merged: Set<NodeKey> | null = null;

                  for (const key of pathKeys) {
                    if (stateTracksInputKey(state.snapshot, key)) {
                      merged ??= new Set(contentInputKeys);
                      merged.add(key);
                    }
                  }
                  if (merged) baseInputKeys = [...merged];
                }
              }

              const stateKeys =
                baseInputKeys !== undefined
                  ? expandReverseDependentInputs(
                      state,
                      change,
                      snapshot,
                      baseInputKeys
                    )
                  : undefined;

              if (state.refreshedAtVersion === snapshot.version) {
                const refreshedKeys = state.refreshedKeysAtVersion;
                if (refreshedKeys === 'all') continue;
                if (stateKeys !== undefined && refreshedKeys) {
                  const remaining = stateKeys.filter(
                    (key) => !refreshedKeys.has(key)
                  );
                  if (remaining.length === 0) continue;
                  queueSourceRefresh(snapshot, [state], remaining);
                  continue;
                }
              }
              queueSourceRefresh(snapshot, [state], stateKeys);
            }
            if (
              pendingRefresh &&
              arbitratedStructural.hasAnyStructural &&
              change.changed.hasAny('structure')
            ) {
              pendingRefresh.structuralDirty = true;
            }
            if (
              (change.tags.includes('native-text-input') ||
                change.tags.includes('dom-text-input')) &&
              change.changed.hasAny('text') &&
              !change.changed.hasAny('structure') &&
              !change.changed.hasAny('properties') &&
              !change.changed.hasAny('replace')
            ) {
              const textKeys = change.changed.nodeKeys(
                'text',
                readerPublicRoot
              );
              const touchesEditedStructural =
                textKeys.some(
                  (key) =>
                    arbitratedStructural.structuralTextKeys.has(key) ||
                    arbitratedStructural.foldedNodeKeys.has(key)
                ) ||
                sourceStates.some(
                  (state) =>
                    state.snapshot.hasStructural &&
                    textKeys.some(
                      (key) =>
                        state.snapshot.inlineWidgetsByInputKey.has(key) ||
                        state.snapshot.inlineReplacesByInputKey.has(key) ||
                        state.snapshot.atomicRangesByInputKey.has(key) ||
                        state.snapshot.reverseDepsByNodeKey.has(key)
                    )
                );

              if (!touchesEditedStructural) {
                const changesByNodeKey =
                  textKeys.length > 0
                    ? getNativeTextChanges(change, readerRoot, textKeys)
                    : null;

                if (changesByNodeKey) {
                  mapNativeTextChanges(snapshot, changesByNodeKey);
                }
                schedulePendingRefresh();
                return;
              }
            }
            flushPendingRefresh();
          }
        );
        unsubscribeView = subscribeEditorViewState(runtimeEditor, (change) => {
          viewStateEpoch += 1;
          if (change !== 'authored') return;
          const snapshot = editorGetSnapshot(runtimeEditor);

          lastEditorChildren = rootNodesOf(snapshot, 'children');
          queueSourceRefresh(snapshot, sourceStates, undefined);
          flushPendingRefresh();
        });
        const snapshot = editorGetSnapshot(runtimeEditor);
        const affected = new Set<NodeKey>();
        const affectedNodeDecorations = new Set<NodeKey>();
        const editorChangedBeforeObservation =
          refreshOnMount ||
          snapshot.version !== lastEditorVersion ||
          rootNodesOf(snapshot, 'children') !== lastEditorChildren;
        refreshOnMount = false;
        lastEditorVersion = snapshot.version;
        lastEditorChildren = rootNodesOf(snapshot, 'children');
        let inputs: ReturnType<typeof getInputEntries> | undefined;
        const getInputs = () => (inputs ??= getInputEntries(snapshot));
        let structuralDirty = false;

        sourceStates.forEach((state) => {
          const refreshedSynchronously = startObservation(state);
          if (!state.cleanup && !editorChangedBeforeObservation) return;
          if (refreshedSynchronously && !editorChangedBeforeObservation) {
            return;
          }

          const refreshed = refreshAll(state, snapshot, getInputs());

          if (refreshed.ok) prunePendingSourceKeys(state, 'all');
          if (refreshed.structuralDirty) structuralDirty = true;
          refreshed.affected.forEach((nodeKey) => {
            affected.add(nodeKey);
          });
          refreshed.affectedNodeDecorations.forEach((nodeKey) => {
            affectedNodeDecorations.add(nodeKey);
          });
        });
        publishMergedBuckets(affected);
        publishMergedNodeDecorations(affectedNodeDecorations);
        if (structuralDirty) publishStructural(snapshot, true);
      }

      let active = true;

      return () => {
        if (!active || destroyed) return;

        active = false;
        mounted = false;
        refreshOnMount ||= pendingRefresh !== undefined;
        clearPendingRefresh();
        unsubscribeEditor?.();
        unsubscribeEditor = null;
        unsubscribeView?.();
        unsubscribeView = null;
        sourceStates.forEach(stopObservation);
      };
    },
    notifyOwnerSources() {
      if (destroyed || ownerSourcesListeners.size === 0) return;

      for (const listener of [...ownerSourcesListeners]) {
        listener();
      }
    },
    registerMutationBatcher(batcher) {
      if (destroyed) return () => {};
      mutationBatchers.add(batcher);

      return () => {
        mutationBatchers.delete(batcher);
      };
    },
    registerSource(source) {
      if (destroyed) return () => {};

      const token = Symbol(source.id);

      registeredSources.set(token, source);
      try {
        reconcileAllSources();
      } catch (error) {
        registeredSources.delete(token);
        throw error;
      }

      let active = true;

      return () => {
        if (!active || destroyed) return;

        active = false;
        registeredSources.delete(token);
        reconcileAllSources();
      };
    },
    setOwnerSources(nextSources) {
      if (destroyed) return;
      ownerSources = nextSources;
    },
    setSources(nextSources) {
      if (destroyed) return;
      providerSources = nextSources;
      reconcileAllSources();
    },
    subscribe(listener) {
      if (destroyed) return () => {};

      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    subscribeOwnerSources(listener) {
      if (destroyed) return () => {};

      ownerSourcesListeners.add(listener);

      return () => ownerSourcesListeners.delete(listener);
    },
    subscribeBlockContainer(containerKey, listener) {
      if (destroyed) return () => {};

      const containerListeners =
        blockListenersByContainerKey.get(containerKey) ?? new Set();

      containerListeners.add(listener);
      blockListenersByContainerKey.set(containerKey, containerListeners);
      let active = true;

      return () => {
        if (!active) return;

        active = false;
        containerListeners.delete(listener);
        if (containerListeners.size === 0) {
          blockListenersByContainerKey.delete(containerKey);
        }
      };
    },
    subscribeAllNodeDecorations(listener) {
      if (destroyed) return () => {};
      allNodeDecorationListeners.add(listener);

      return () => {
        allNodeDecorationListeners.delete(listener);
      };
    },
    subscribeNodeDecorations(nodeKey, listener) {
      if (destroyed) return () => {};

      const existing = nodeDecorationListenersByNodeKey.get(nodeKey);

      if (!existing) {
        nodeDecorationListenersByNodeKey.set(nodeKey, listener);
      } else if (typeof existing === 'function') {
        if (existing !== listener) {
          nodeDecorationListenersByNodeKey.set(
            nodeKey,
            new Set([existing, listener])
          );
        }
      } else {
        existing.add(listener);
      }
      let active = true;

      return () => {
        if (!active) return;

        active = false;
        const current = nodeDecorationListenersByNodeKey.get(nodeKey);

        if (current === listener) {
          nodeDecorationListenersByNodeKey.delete(nodeKey);
        } else if (current && typeof current !== 'function') {
          current.delete(listener);
          if (current.size === 0) {
            nodeDecorationListenersByNodeKey.delete(nodeKey);
          }
        }
      };
    },
    subscribeNodeKey(nodeKey, listener) {
      if (destroyed) return () => {};

      const existing = listenersByNodeKey.get(nodeKey);

      if (!existing) {
        listenersByNodeKey.set(nodeKey, listener);
      } else if (typeof existing === 'function') {
        if (existing !== listener) {
          listenersByNodeKey.set(nodeKey, new Set([existing, listener]));
        }
      } else {
        existing.add(listener);
      }
      metrics.downstreamNodeSubscriptionCount += 1;
      let active = true;

      return () => {
        if (!active) return;

        active = false;
        metrics.downstreamNodeSubscriptionCount -= 1;
        const current = listenersByNodeKey.get(nodeKey);

        if (current === listener) {
          listenersByNodeKey.delete(nodeKey);
        } else if (current && typeof current !== 'function') {
          current.delete(listener);
          if (current.size === 0) listenersByNodeKey.delete(nodeKey);
        }
      };
    },
    subscribeStructural(listener) {
      if (destroyed) return () => {};

      structuralListeners.add(listener);

      return () => structuralListeners.delete(listener);
    },
    subscribeStructuralPresence(listener) {
      if (destroyed) return () => {};

      structuralPresenceListeners.add(listener);

      return () => structuralPresenceListeners.delete(listener);
    },
    subscribeTextStructural(nodeKey, listener) {
      if (destroyed) return () => {};

      const nodeListeners =
        textStructuralListenersByNodeKey.get(nodeKey) ?? new Set();

      nodeListeners.add(listener);
      textStructuralListenersByNodeKey.set(nodeKey, nodeListeners);
      let active = true;

      return () => {
        if (!active) return;

        active = false;
        nodeListeners.delete(listener);
        if (nodeListeners.size === 0) {
          textStructuralListenersByNodeKey.delete(nodeKey);
        }
      };
    },
  };

  return manager;
};
