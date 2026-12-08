import type { ReactNode } from 'react';

import type {
  Decoration,
  DecorationAttributes,
  DecorationRefresh,
  DecorationSource,
  Descendant,
  EditorCommit,
  EditorSnapshot,
  Editor as EditorType,
  MarkDecoration,
  NodeDecoration,
  NodeKey,
  Path,
  Range,
  RootKey,
} from '..';
import { NodeApi } from '..';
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
  type CompiledNodeDecoration,
  type CompiledStructuralInput,
  type ContainerBlockDecorations,
  type DecorationContainerKey,
  type DecorationStructuralEngine,
  EMPTY_ARBITRATED_STRUCTURAL,
  EMPTY_CONTAINER_BLOCK_DECORATIONS,
  EMPTY_NODE_DECORATIONS,
  EMPTY_TEXT_STRUCTURAL_DECORATIONS,
  type ResolvedAtomicInterval,
  type ResolvedBlockFold,
  type ReverseDepIndex,
  type StructuralInputAccumulator,
  type StructuralSourceState,
  type TextStructuralDecorations,
  areNodeDecorationsEqual,
  areOptionalDecorationAttributesEqual,
  arePathsEqual,
  cloneDecorationAttributes,
  cloneNodeDecorationAttributes,
  comparePaths,
  compileStructuralDecoration,
  createDecorationStructuralEngine,
  createKeyedListenerRegistry,
  createReverseDepIndex,
  createStructuralSourceState,
  expandStructuralReverseDeps,
  finalizeStructuralAccumulator,
  getDescendantAtPath,
  immutableDecorationAttributes,
  isDecorationPath,
  isDecorationRange,
  makeDecorationIdentity,
  setInputStructural,
  structuralHasInputKey,
  structuralTracksInputKey,
  touchesStructuralTextKeys,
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
    makeDecorationIdentity(sourceId, slice.key)
  );

  return result;
};

export type PliteDecorationManagerMetrics = Readonly<{
  bucketReadCount: number;
  changedBucketCount: number;
  downstreamNodeSubscriptionCount: number;
  failureCount: number;
  invalidRangeDropCount: number;
  reusedRangeCount: number;
  sourceCount: number;
  sourceObserverCount: number;
  sourceReadCount: number;
  structuralEngineAllocated: boolean;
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
  setVisibleNodeKeys: (keys: ReadonlySet<NodeKey> | null) => void;
  subscribe: (
    listener: (changedNodeKeys: readonly NodeKey[]) => void
  ) => () => void;
  subscribeAllNodeDecorations?: (
    listener: (changedNodeKeys: readonly NodeKey[]) => void
  ) => () => void;
  subscribeBlockContainer: (
    containerKey: DecorationContainerKey,
    listener: () => void
  ) => () => void;
  subscribeNodeDecorations: (
    nodeKey: NodeKey,
    listener: () => void
  ) => () => void;
  subscribeNodeKey: (nodeKey: NodeKey, listener: () => void) => () => void;
  subscribeOwnerSources: (listener: () => void) => () => void;
  subscribeStructural: (listener: () => void) => () => void;
  subscribeStructuralPresence: (listener: () => void) => () => void;
  subscribeTextStructural: (
    nodeKey: NodeKey,
    listener: () => void
  ) => () => void;
}>;

type BucketInputPart<TItem> = Readonly<{
  items: readonly TItem[];
  nodeKey: NodeKey;
}>;

type BucketOutputPart<TItem> = Readonly<{
  inputKey: NodeKey;
  items: readonly TItem[];
}>;

type BucketStore<TItem> = {
  bucketsByOutputKey: Map<NodeKey, readonly TItem[]>;
  outputKeysByInputKey: Map<NodeKey, readonly NodeKey[]>;
  partsByOutputKey: Map<NodeKey, Array<BucketOutputPart<TItem>>>;
};

const createBucketStore = <TItem>(): BucketStore<TItem> => ({
  bucketsByOutputKey: new Map(),
  outputKeysByInputKey: new Map(),
  partsByOutputKey: new Map(),
});

const freezeBucketParts = <TItem>(
  parts: ReadonlyArray<BucketOutputPart<TItem>>,
  snapshot: EditorSnapshot,
  empty: readonly TItem[]
): readonly TItem[] => {
  if (parts.length === 0) return empty;
  if (parts.length === 1) return parts[0].items;

  const ordered = [...parts].sort((left, right) => {
    const leftPath = snapshot.index.pathOf(left.inputKey);
    const rightPath = snapshot.index.pathOf(right.inputKey);

    if (!leftPath) {
      return rightPath ? 1 : left.inputKey.localeCompare(right.inputKey);
    }
    if (!rightPath) return -1;

    return comparePaths(leftPath, rightPath);
  });
  const bucket: TItem[] = [];

  for (const part of ordered) {
    for (const item of part.items) {
      bucket.push(item);
    }
  }

  return bucket.length === 0 ? empty : Object.freeze(bucket);
};

const addBucketStoreInput = <TItem>(
  store: BucketStore<TItem>,
  inputKey: NodeKey,
  inputParts: ReadonlyArray<BucketInputPart<TItem>>,
  affectedOutputKeys?: Set<NodeKey>
) => {
  if (inputParts.length === 0) return;
  const outputKeys: NodeKey[] = new Array(inputParts.length);

  for (let index = 0; index < inputParts.length; index++) {
    const { items, nodeKey: outputKey } = inputParts[index];

    outputKeys[index] = outputKey;
    const parts = store.partsByOutputKey.get(outputKey);
    const entry: BucketOutputPart<TItem> = { inputKey, items };

    if (parts) parts.push(entry);
    else store.partsByOutputKey.set(outputKey, [entry]);
    affectedOutputKeys?.add(outputKey);
  }
  store.outputKeysByInputKey.set(inputKey, outputKeys);
};

const updateBucketStoreInput = <TItem>(
  store: BucketStore<TItem>,
  inputKey: NodeKey,
  nextParts: ReadonlyArray<BucketInputPart<TItem>>,
  affectedOutputKeys: Set<NodeKey>
) => {
  const previousOutputKeys = store.outputKeysByInputKey.get(inputKey);

  if (!previousOutputKeys && nextParts.length === 0) return;

  if (
    previousOutputKeys?.length === 1 &&
    nextParts.length === 1 &&
    previousOutputKeys[0] === nextParts[0].nodeKey
  ) {
    const outputKey = nextParts[0].nodeKey;
    const parts = store.partsByOutputKey.get(outputKey);
    const nextPart: BucketOutputPart<TItem> = {
      inputKey,
      items: nextParts[0].items,
    };

    if (!parts) {
      store.partsByOutputKey.set(outputKey, [nextPart]);
    } else if (parts.length === 1) {
      parts[0] = nextPart;
    } else {
      const partIndex = parts.findIndex((part) => part.inputKey === inputKey);

      if (partIndex !== -1) parts[partIndex] = nextPart;
      else parts.push(nextPart);
    }
    affectedOutputKeys.add(outputKey);

    return;
  }

  if (previousOutputKeys) {
    for (const outputKey of previousOutputKeys) {
      affectedOutputKeys.add(outputKey);
      const parts = store.partsByOutputKey.get(outputKey);

      if (!parts) continue;
      if (parts.length === 1) {
        store.partsByOutputKey.delete(outputKey);
        continue;
      }
      const partIndex = parts.findIndex((part) => part.inputKey === inputKey);

      if (partIndex !== -1) parts.splice(partIndex, 1);
    }
    store.outputKeysByInputKey.delete(inputKey);
  }

  addBucketStoreInput(store, inputKey, nextParts, affectedOutputKeys);
};

const finalizeBucketStoreAffected = <TItem>(
  store: BucketStore<TItem>,
  snapshot: EditorSnapshot,
  affectedOutputKeys: Iterable<NodeKey>,
  empty: readonly TItem[],
  equals: (left: readonly TItem[], right: readonly TItem[]) => boolean,
  changed: NodeKey[]
) => {
  for (const outputKey of affectedOutputKeys) {
    const parts = store.partsByOutputKey.get(outputKey);
    const previousBucket = store.bucketsByOutputKey.get(outputKey) ?? empty;
    const candidate = parts ? freezeBucketParts(parts, snapshot, empty) : empty;
    const nextBucket = equals(previousBucket, candidate)
      ? previousBucket
      : candidate;

    if (nextBucket.length === 0) {
      store.bucketsByOutputKey.delete(outputKey);
    } else {
      store.bucketsByOutputKey.set(outputKey, nextBucket);
    }
    if (nextBucket !== previousBucket) {
      changed.push(outputKey);
    }
  }
};

type DecorationKeyOwners = {
  has: (key: string) => boolean;
  set: (key: string, owner: NodeKey) => void;
};

type NodeDecorationSourceState = {
  reverseDeps: ReverseDepIndex<NodeKey>;
  store: BucketStore<CompiledNodeDecoration>;
};

const createNodeDecorationSourceState = (): NodeDecorationSourceState => ({
  reverseDeps: createReverseDepIndex(),
  store: createBucketStore(),
});

type CompiledDecorationSourceSnapshot<TWidget = unknown> = {
  keyOwners: Map<string, NodeKey>;
  keysByInputKey: Map<NodeKey, readonly string[]>;
  marks: BucketStore<DecorationSlice>;
  nodeDecorations: NodeDecorationSourceState | null;
  structural: StructuralSourceState<TWidget> | null;
  version: number;
};

const createEmptyCompiledSourceSnapshot = <TWidget = unknown>(
  version = -1
): CompiledDecorationSourceSnapshot<TWidget> => ({
  keyOwners: new Map(),
  keysByInputKey: new Map(),
  marks: createBucketStore(),
  nodeDecorations: null,
  structural: null,
  version,
});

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
  deferredInputKeys: Set<NodeKey> | null;
  definition: DecorationSource<E, TWidget>;
  dormant: boolean;
  evaluatedVisibleTopKeys: Set<NodeKey> | null;
  faultBoundary: DecorationSourceFaultBoundary;
  generation: number;
  needsFullScanWhenUnnarrowed: boolean;
  observationGeneration: number;
  pendingInitialCompile: boolean;
  refreshedAtVersion: number;
  refreshedKeysAtVersion: Set<NodeKey> | 'all' | null;
  snapshot: CompiledDecorationSourceSnapshot<TWidget>;
  viewportDeopted: boolean;
};

const EMPTY_DECORATION_SLICES = Object.freeze([]) as readonly DecorationSlice[];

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
  snap.marks.bucketsByOutputKey.size > 0 ||
  snap.marks.outputKeysByInputKey.size > 0 ||
  snap.structural !== null ||
  (snap.nodeDecorations !== null &&
    (snap.nodeDecorations.store.bucketsByOutputKey.size > 0 ||
      snap.nodeDecorations.store.outputKeysByInputKey.size > 0));

const stateTracksInputKey = <TWidget>(
  snap: CompiledDecorationSourceSnapshot<TWidget>,
  key: NodeKey
): boolean =>
  snap.marks.outputKeysByInputKey.has(key) ||
  (snap.nodeDecorations?.store.outputKeysByInputKey.has(key) ?? false) ||
  (snap.structural !== null && structuralTracksInputKey(snap.structural, key));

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

const areDecorationSlicesEqual = (
  left: DecorationSlice,
  right: DecorationSlice
) =>
  left === right ||
  (getDecorationSliceIdentity(left) === getDecorationSliceIdentity(right) &&
    left.start === right.start &&
    left.end === right.end &&
    areOptionalDecorationAttributesEqual(left.attributes, right.attributes));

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

const areNodeKeySetsEqual = (
  left: ReadonlySet<NodeKey> | null,
  right: ReadonlySet<NodeKey> | null
): boolean => {
  if (left === right) return true;
  if (!left || !right || left.size !== right.size) return false;
  for (const key of left) {
    if (!right.has(key)) return false;
  }

  return true;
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
  const children = rootNodesOf(snapshot, 'children');
  let lastTopIndex = -1;
  let lastTopNode: Descendant | null = null;
  const getTopNode = (index: number) => {
    if (index !== lastTopIndex) {
      lastTopIndex = index;
      lastTopNode = childAtPathIndex(children, index) ?? null;
    }

    return lastTopNode;
  };
  const result: SnapshotInputEntry[] = [];

  for (const [nodeKey, path] of rawEntries) {
    let node: Descendant | null = null;
    const len = path.length;

    if (len === 1) {
      node = getTopNode(path[0]);
    } else if (len === 2) {
      const parent = getTopNode(path[0]);

      node =
        parent && NodeApi.isElement(parent)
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

const visitSubtreeEntries = (
  snapshot: EditorSnapshot,
  rootKey: NodeKey,
  seen: Set<NodeKey>,
  entries?: SnapshotInputEntry[]
) => {
  const path = snapshot.index.pathOf(rootKey);

  if (!path) return;
  const rootNode = getDescendantAtPath(snapshot, path);

  if (!rootNode) return;

  const visit = (node: Descendant, nodeKey: NodeKey, currentPath: Path) => {
    if (seen.has(nodeKey)) return;
    seen.add(nodeKey);
    entries?.push({ node, nodeKey, path: currentPath });
    if (!NodeApi.isElement(node)) return;
    for (let index = 0; index < node.children.length; index++) {
      const childPath = [...currentPath, index];
      const childKey = snapshot.index.keyAt(childPath);

      if (childKey) visit(node.children[index], childKey, childPath);
    }
  };

  visit(rootNode, rootKey, path);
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

  const markListeners = createKeyedListenerRegistry<NodeKey>();
  const nodeDecorationListeners = createKeyedListenerRegistry<NodeKey>();
  const ownerSourcesListeners = new Set<() => void>();
  const listeners = new Set<(changedNodeKeys: readonly NodeKey[]) => void>();
  const allNodeDecorationListeners = new Set<
    (changedNodeKeys: readonly NodeKey[]) => void
  >();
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

  const mergedByNodeKey = new Map<NodeKey, readonly DecorationSlice[]>();
  const mergedNodeDecorationsByNodeKey = new Map<
    NodeKey,
    readonly CompiledNodeDecoration[]
  >();
  const structuralTextListeners = createKeyedListenerRegistry<NodeKey>();
  const structuralBlockListeners =
    createKeyedListenerRegistry<DecorationContainerKey>();
  const structuralListeners = new Set<() => void>();
  const structuralPresenceListeners = new Set<() => void>();
  let structuralEngine: DecorationStructuralEngine<TWidget> | null = null;
  const ensureStructuralEngine = (): DecorationStructuralEngine<TWidget> =>
    (structuralEngine ??= createDecorationStructuralEngine<TWidget>({
      blockListeners: structuralBlockListeners,
      structuralListeners,
      structuralPresenceListeners,
      textListeners: structuralTextListeners,
    }));
  const getArbitratedStructural = () =>
    structuralEngine?.getArbitrated() ?? EMPTY_ARBITRATED_STRUCTURAL;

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
  let visibleNodeKeys: ReadonlySet<NodeKey> | null = null;
  let cachedVisibleScope: {
    entries: readonly SnapshotInputEntry[];
    inputKeySet: ReadonlySet<NodeKey>;
    snapshot: EditorSnapshot;
    visibleKeys: ReadonlySet<NodeKey>;
  } | null = null;

  const getVisibleScope = (
    snapshot: EditorSnapshot,
    keys: ReadonlySet<NodeKey>
  ) => {
    if (
      cachedVisibleScope &&
      cachedVisibleScope.snapshot === snapshot &&
      cachedVisibleScope.visibleKeys === keys
    ) {
      return cachedVisibleScope;
    }
    const entries: SnapshotInputEntry[] = [];
    const inputKeySet = new Set<NodeKey>();

    for (const topKey of keys) {
      visitSubtreeEntries(snapshot, topKey, inputKeySet, entries);
    }
    cachedVisibleScope = {
      entries,
      inputKeySet,
      snapshot,
      visibleKeys: keys,
    };

    return cachedVisibleScope;
  };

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
    let singleMarkKey: NodeKey | null = null;
    let singleMarkSlices: DecorationSlice[] | null = null;
    let slicesByOutputKey: Map<NodeKey, DecorationSlice[]> | null = null;
    let nodeDecorationsByOutputKey:
      | Map<NodeKey, CompiledNodeDecoration[]>
      | undefined;
    let nodeReverseDepSet: Set<NodeKey> | undefined;
    let structuralAcc: StructuralInputAccumulator<TWidget> | undefined;

    const addSlice = (nodeKey: NodeKey, slice: DecorationSlice) => {
      if (slicesByOutputKey) {
        const slices = slicesByOutputKey.get(nodeKey);

        if (slices) slices.push(slice);
        else slicesByOutputKey.set(nodeKey, [slice]);
        return;
      }
      if (singleMarkKey === null || singleMarkSlices === null) {
        singleMarkKey = nodeKey;
        singleMarkSlices = [slice];
        return;
      }
      if (singleMarkKey === nodeKey) {
        singleMarkSlices.push(slice);
        return;
      }
      slicesByOutputKey = new Map<NodeKey, DecorationSlice[]>([
        [singleMarkKey, singleMarkSlices],
        [nodeKey, [slice]],
      ]);
      singleMarkKey = null;
      singleMarkSlices = null;
    };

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
      const decoration = rawDecoration;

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

      if (kind === 'mark') {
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
          const attributes = cloneDecorationAttributes(
            markDecoration.attributes
          );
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
            isFrozenDataRecord(markDecoration, [
              'key',
              'range',
              'attributes',
            ]) &&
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
            immutableDecorationAttributes.add(markDecoration.attributes);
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
        continue;
      }

      if (kind === 'node') {
        const nodeDec = decoration as NodeDecoration;

        if (
          (nodeDec.root ?? readerRoot) !== readerRoot ||
          !isDecorationPath(nodeDec.at)
        ) {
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
        if (targetKey !== input.nodeKey) {
          (nodeReverseDepSet ??= new Set()).add(targetKey);
        }
        nodeDecorationsByOutputKey ??= new Map();
        const list = nodeDecorationsByOutputKey.get(targetKey) ?? [];

        list.push(
          Object.freeze({
            attributes,
            identity: makeDecorationIdentity(source.id, nodeDec.key),
            key: nodeDec.key,
            nodeKey: targetKey,
            sourceId: source.id,
            sourceOrder: 0,
          })
        );
        nodeDecorationsByOutputKey.set(targetKey, list);
        continue;
      }

      if (kind === 'atomic' || kind === 'widget' || kind === 'replace') {
        structuralAcc ??= {};
        const accepted = compileStructuralDecoration({
          acc: structuralAcc,
          decoration,
          getTargetText,
          inputKey: input.nodeKey,
          isInlineElementNode,
          onAcceptKey: (key) => {
            keyOwners.set(key, input.nodeKey);
            keys.push(key);
          },
          readerRoot,
          snapshot,
          sourceId: source.id,
        });

        if (!accepted) metrics.invalidRangeDropCount += 1;
        continue;
      }

      throw new Error(
        `Unknown Decoration kind "${String(kind)}" in source "${source.id}".`
      );
    }

    const parts: Array<BucketInputPart<DecorationSlice>> = slicesByOutputKey
      ? Array.from(
          slicesByOutputKey,
          ([nodeKey, items]): BucketInputPart<DecorationSlice> => ({
            items,
            nodeKey,
          })
        )
      : singleMarkKey !== null && singleMarkSlices !== null
        ? [{ items: singleMarkSlices, nodeKey: singleMarkKey }]
        : [];

    const nodeParts: Array<BucketInputPart<CompiledNodeDecoration>> =
      nodeDecorationsByOutputKey
        ? Array.from(
            nodeDecorationsByOutputKey,
            ([nodeKey, list]): BucketInputPart<CompiledNodeDecoration> => ({
              items: Object.freeze(list),
              nodeKey,
            })
          )
        : [];

    return {
      keys,
      nodeParts,
      nodeReverseDeps: nodeReverseDepSet ? [...nodeReverseDepSet] : [],
      parts,
      structural: finalizeStructuralAccumulator(structuralAcc),
    };
  };

  const applyInputStructural = (
    compiled: CompiledDecorationSourceSnapshot<TWidget>,
    inputKey: NodeKey,
    structural: CompiledStructuralInput<TWidget> | null
  ) => {
    if (!structural && !compiled.structural) return;
    const state = compiled.structural ?? createStructuralSourceState<TWidget>();

    compiled.structural = state;

    if (!setInputStructural(state, inputKey, structural)) {
      compiled.structural = null;
    }
  };

  const addInput = (
    compiled: CompiledDecorationSourceSnapshot<TWidget>,
    source: ExactSource,
    snapshot: EditorSnapshot,
    input: SnapshotInputEntry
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

    const { keys, nodeParts, nodeReverseDeps, parts, structural } =
      compileInput(source, snapshot, input, compiled.keyOwners, decorations);

    if (keys.length > 0) compiled.keysByInputKey.set(input.nodeKey, keys);
    if (structural) applyInputStructural(compiled, input.nodeKey, structural);
    if (nodeReverseDeps.length > 0 || nodeParts.length > 0) {
      const nodeState =
        compiled.nodeDecorations ?? createNodeDecorationSourceState();

      compiled.nodeDecorations = nodeState;

      if (nodeReverseDeps.length > 0) {
        nodeState.reverseDeps.set(input.nodeKey, nodeReverseDeps);
      }
      addBucketStoreInput(nodeState.store, input.nodeKey, nodeParts);
    }
    addBucketStoreInput(compiled.marks, input.nodeKey, parts);
  };

  const isBlockLocalSource = (definition: ExactSource): boolean =>
    definition.locality === 'block';

  const canNarrowState = (state: DecorationSourceState<E, TWidget>): boolean =>
    visibleNodeKeys !== null &&
    isBlockLocalSource(state.definition) &&
    !state.viewportDeopted &&
    state.snapshot.structural === null;

  const shouldDeferInitialCompile = (definition: ExactSource): boolean =>
    definition.observe === undefined &&
    isBlockLocalSource(definition) &&
    !mounted &&
    visibleNodeKeys === null;

  const compileAll = (
    state: DecorationSourceState<E, TWidget>,
    snapshot: EditorSnapshot,
    inputs?: readonly SnapshotInputEntry[]
  ) => {
    const resolvedInputs =
      inputs ??
      (canNarrowState(state) && visibleNodeKeys !== null
        ? getVisibleScope(snapshot, visibleNodeKeys).entries
        : getInputEntries(snapshot));
    const { generation } = state;

    state.faultBoundary.activate();
    const result = state.faultBoundary.run('read', () =>
      withDocumentViewRead(runtimeEditor, () => {
        const compiled = createEmptyCompiledSourceSnapshot<TWidget>(
          snapshot.version
        );
        const startBaseVersion = getSnapshotVersion(runtimeEditor);
        const startViewEpoch = viewStateEpoch;

        for (const input of resolvedInputs) {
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
        for (const [outputKey, parts] of compiled.marks.partsByOutputKey) {
          compiled.marks.bucketsByOutputKey.set(
            outputKey,
            freezeBucketParts(parts, snapshot, EMPTY_DECORATION_SLICES)
          );
        }
        if (compiled.nodeDecorations) {
          for (const [outputKey, parts] of compiled.nodeDecorations.store
            .partsByOutputKey) {
            compiled.nodeDecorations.store.bucketsByOutputKey.set(
              outputKey,
              freezeBucketParts(parts, snapshot, EMPTY_NODE_DECORATIONS)
            );
          }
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

  const markFullCoverage = (
    state: DecorationSourceState<E, TWidget>,
    narrowed: boolean
  ) => {
    state.pendingInitialCompile = false;
    state.deferredInputKeys = null;
    if (narrowed && visibleNodeKeys !== null) {
      state.needsFullScanWhenUnnarrowed = true;
      state.evaluatedVisibleTopKeys = new Set(visibleNodeKeys);
    } else {
      state.needsFullScanWhenUnnarrowed = false;
      state.evaluatedVisibleTopKeys = null;
    }
  };

  const compileSourceSnapshot = (
    state: DecorationSourceState<E, TWidget>,
    snapshot: EditorSnapshot,
    explicitInputs?: readonly SnapshotInputEntry[]
  ) => {
    let narrowed = explicitInputs === undefined && canNarrowState(state);
    let compiled = compileAll(state, snapshot, explicitInputs);

    if (!compiled) return null;

    if (compiled.structural !== null && isBlockLocalSource(state.definition)) {
      state.viewportDeopted = true;
      if (narrowed) {
        compiled = compileAll(state, snapshot, getInputEntries(snapshot));
        if (!compiled) return null;
        narrowed = false;
      }
    }

    return { compiled, narrowed };
  };

  const refreshAll = (
    state: DecorationSourceState<E, TWidget>,
    snapshot: EditorSnapshot,
    explicitInputs?: readonly SnapshotInputEntry[]
  ) => {
    const hadStructural = state.snapshot.structural !== null;
    const result = compileSourceSnapshot(state, snapshot, explicitInputs);

    if (!result) {
      return {
        affected: [] as readonly NodeKey[],
        affectedNodeDecorations: [] as readonly NodeKey[],
        ok: false,
        structuralDirty: false,
      };
    }

    const { compiled: next, narrowed } = result;

    const affected = new Set<NodeKey>([
      ...state.snapshot.marks.bucketsByOutputKey.keys(),
      ...next.marks.bucketsByOutputKey.keys(),
    ]);
    const affectedNodeDecorations = new Set<NodeKey>();

    if (state.snapshot.nodeDecorations) {
      for (const key of state.snapshot.nodeDecorations.store.bucketsByOutputKey.keys()) {
        affectedNodeDecorations.add(key);
      }
    }
    if (next.nodeDecorations) {
      for (const key of next.nodeDecorations.store.bucketsByOutputKey.keys()) {
        affectedNodeDecorations.add(key);
      }
    }
    const structuralDirty = hadStructural || next.structural !== null;

    state.snapshot = next;
    markFullCoverage(state, narrowed);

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
        affectedNodeDecorationKeys: [] as readonly NodeKey[],
        changedMarkKeys: [] as readonly NodeKey[],
        ok: true,
        structuralDirty: false,
      };
    }

    const { generation } = state;
    const hadStructural = state.snapshot.structural !== null;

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
      const affectedMarkKeys = new Set<NodeKey>();
      let affectedNodeDecorationKeys: Set<NodeKey> | null = null;
      let structuralChanged = false;

      const startBaseVersion = getSnapshotVersion(runtimeEditor);
      const startViewEpoch = viewStateEpoch;
      const aborted = withDocumentViewRead(runtimeEditor, () => {
        for (let inputIndex = 0; inputIndex < inputKeys.length; inputIndex++) {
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
      });

      if (aborted) return null;

      for (let inputIndex = 0; inputIndex < inputKeys.length; inputIndex++) {
        const inputKey = inputKeys[inputIndex];
        const nextInput = nextInputs[inputIndex];
        const hadInputStructural =
          previous.structural !== null &&
          structuralHasInputKey(previous.structural, inputKey);
        const nextStructural = nextInput?.structural ?? null;

        if (hadInputStructural || nextStructural) {
          applyInputStructural(previous, inputKey, nextStructural);
          structuralChanged = true;
        }

        const nextNodeReverseDeps = nextInput?.nodeReverseDeps;
        const nextNodeParts = nextInput?.nodeParts;

        if (
          previous.nodeDecorations !== null ||
          (nextNodeReverseDeps && nextNodeReverseDeps.length > 0) ||
          (nextNodeParts && nextNodeParts.length > 0)
        ) {
          const nodeState =
            previous.nodeDecorations ?? createNodeDecorationSourceState();

          previous.nodeDecorations = nodeState;

          if (
            nodeState.reverseDeps.byInput.has(inputKey) ||
            (nextNodeReverseDeps && nextNodeReverseDeps.length > 0)
          ) {
            nodeState.reverseDeps.set(inputKey, nextNodeReverseDeps);
          }
          affectedNodeDecorationKeys ??= new Set();
          updateBucketStoreInput(
            nodeState.store,
            inputKey,
            nextNodeParts ?? [],
            affectedNodeDecorationKeys
          );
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
        } else {
          if (previousKeys) {
            for (const key of previousKeys) previous.keyOwners.delete(key);
            previous.keysByInputKey.delete(inputKey);
          }
          if (nextInput && nextInput.keys.length > 0) {
            previous.keysByInputKey.set(inputKey, nextInput.keys);
          }
        }

        updateBucketStoreInput(
          previous.marks,
          inputKey,
          nextInput?.parts ?? [],
          affectedMarkKeys
        );
      }

      for (const [key, owner] of addedKeyOwners) {
        previous.keyOwners.set(key, owner);
      }

      const changedMarkKeys: NodeKey[] = [];

      finalizeBucketStoreAffected(
        previous.marks,
        snapshot,
        affectedMarkKeys,
        EMPTY_DECORATION_SLICES,
        areDecorationBucketsEqual,
        changedMarkKeys
      );

      const changedNodeDecorationKeys: NodeKey[] = [];

      if (previous.nodeDecorations && affectedNodeDecorationKeys) {
        finalizeBucketStoreAffected(
          previous.nodeDecorations.store,
          snapshot,
          affectedNodeDecorationKeys,
          EMPTY_NODE_DECORATIONS,
          areNodeDecorationsEqual,
          changedNodeDecorationKeys
        );
        if (
          previous.nodeDecorations.store.bucketsByOutputKey.size === 0 &&
          previous.nodeDecorations.store.outputKeysByInputKey.size === 0 &&
          previous.nodeDecorations.reverseDeps.byInput.size === 0
        ) {
          previous.nodeDecorations = null;
        }
      }

      return {
        affectedNodeDecorationKeys: changedNodeDecorationKeys,
        changedMarkKeys,
        snapshot: previous,
        structuralChanged:
          structuralChanged || hadStructural !== (previous.structural !== null),
      };
    });

    if (!result.ok) {
      metrics.failureCount += 1;

      return {
        affectedNodeDecorationKeys: [] as readonly NodeKey[],
        changedMarkKeys: [] as readonly NodeKey[],
        ok: false,
        structuralDirty: false,
      };
    }

    if (!result.value) {
      return {
        affectedNodeDecorationKeys: [] as readonly NodeKey[],
        changedMarkKeys: [] as readonly NodeKey[],
        ok: false,
        structuralDirty: false,
      };
    }
    result.value.snapshot.version = snapshot.version;
    state.snapshot = result.value.snapshot;

    if (
      state.snapshot.structural !== null &&
      isBlockLocalSource(state.definition)
    ) {
      state.viewportDeopted = true;
      if (
        state.needsFullScanWhenUnnarrowed ||
        (state.deferredInputKeys !== null && state.deferredInputKeys.size > 0)
      ) {
        const full = refreshAll(state, snapshot, getInputEntries(snapshot));

        if (!full.ok) {
          return {
            affectedNodeDecorationKeys: [] as readonly NodeKey[],
            changedMarkKeys: [] as readonly NodeKey[],
            ok: false,
            structuralDirty: false,
          };
        }

        const mergedMarks = new Set<NodeKey>(result.value.changedMarkKeys);
        const mergedNodes = new Set<NodeKey>(
          result.value.affectedNodeDecorationKeys
        );

        for (const key of full.affected) mergedMarks.add(key);
        for (const key of full.affectedNodeDecorations) mergedNodes.add(key);

        return {
          affectedNodeDecorationKeys: [...mergedNodes],
          changedMarkKeys: [...mergedMarks],
          ok: true,
          structuralDirty:
            result.value.structuralChanged || full.structuralDirty,
        };
      }
    }

    return {
      affectedNodeDecorationKeys: result.value.affectedNodeDecorationKeys,
      changedMarkKeys: result.value.changedMarkKeys,
      ok: true,
      structuralDirty: result.value.structuralChanged,
    };
  };

  const targetsVisibleOutput = (
    snap: CompiledDecorationSourceSnapshot<TWidget>,
    inputKey: NodeKey,
    visibleSet: ReadonlySet<NodeKey>
  ): boolean => {
    const markOutputs = snap.marks.outputKeysByInputKey.get(inputKey);

    if (markOutputs) {
      for (const out of markOutputs) {
        if (visibleSet.has(out)) return true;
      }
    }
    const nodeOutputs =
      snap.nodeDecorations?.store.outputKeysByInputKey.get(inputKey);

    if (nodeOutputs) {
      for (const out of nodeOutputs) {
        if (visibleSet.has(out)) return true;
      }
    }

    return false;
  };

  const refreshInputsNarrowed = (
    state: DecorationSourceState<E, TWidget>,
    snapshot: EditorSnapshot,
    inputKeys: readonly NodeKey[]
  ) => {
    if (
      inputKeys.length === 0 ||
      visibleNodeKeys === null ||
      !canNarrowState(state)
    ) {
      return refreshInputs(state, snapshot, inputKeys);
    }

    const { inputKeySet } = getVisibleScope(snapshot, visibleNodeKeys);
    const immediate: NodeKey[] = [];
    let deferred: Set<NodeKey> | null = state.deferredInputKeys;

    for (const key of inputKeys) {
      if (
        inputKeySet.has(key) ||
        targetsVisibleOutput(state.snapshot, key, inputKeySet)
      ) {
        immediate.push(key);
        deferred?.delete(key);
      } else {
        deferred ??= new Set();
        deferred.add(key);
      }
    }
    state.deferredInputKeys = deferred && deferred.size > 0 ? deferred : null;

    return refreshInputs(state, snapshot, immediate);
  };

  const publishStructural = (
    snapshot = editorGetSnapshot(runtimeEditor),
    force = false
  ) => {
    if (activeBatchAffectedNodeKeys) {
      if (force || getArbitratedStructural().hasAnyStructural) {
        activeBatchStructuralDirty = true;
      }

      return;
    }
    const anySourceHasStructural = sourceStates.some(
      (state) => state.snapshot.structural !== null
    );

    if (
      !force &&
      !anySourceHasStructural &&
      !getArbitratedStructural().hasAnyStructural
    ) {
      return;
    }
    if (!anySourceHasStructural && !structuralEngine) return;

    ensureStructuralEngine().publish(
      sourceStates.map((state) => state.snapshot.structural),
      snapshot,
      readerPublicRoot,
      {
        onTextKeysChanged: (changedTextKeys) => {
          listeners.forEach((listener) => listener(changedTextKeys));
        },
        onVersionBump: () => {
          version += 1;
        },
        onWakeCount: (count) => {
          metrics.wakeCount += count;
        },
      }
    );
  };

  const publishEffects = (
    affectedMarks: Iterable<NodeKey>,
    affectedNodes: Iterable<NodeKey>,
    structuralDirty: boolean,
    snapshot: EditorSnapshot
  ) => {
    publishMergedBuckets(affectedMarks);
    publishMergedNodeDecorations(affectedNodes);
    if (structuralDirty) publishStructural(snapshot, true);
  };

  const subscribeSet = <T>(set: Set<T>, listener: T): (() => void) => {
    if (destroyed) return () => {};
    set.add(listener);

    return () => {
      set.delete(listener);
    };
  };

  const notifyChangedBuckets = (changed: readonly NodeKey[]) => {
    metrics.changedBucketCount += changed.length;
    if (changed.length === 0) return;

    version += 1;
    runWithMutationBatchers(() => {
      listeners.forEach((listener) => listener(changed));
      if (markListeners.size() === 0) return;

      const toWake = new Set<() => void>();

      markListeners.collect(changed, toWake);
      metrics.wakeCount += toWake.size;
      toWake.forEach((listener) => listener());
    });
  };

  const notifyChangedNodeDecorations = (changed: readonly NodeKey[]) => {
    if (changed.length === 0) return;

    runWithMutationBatchers(() => {
      const toWake = new Set<() => void>();

      nodeDecorationListeners.collect(changed, toWake);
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

  const publishMergedBuckets = (
    nodeKeys: Iterable<NodeKey>,
    insertionByNodeKey?: ReadonlyMap<NodeKey, NativeTextInsertion>
  ) => {
    if (activeBatchAffectedNodeKeys) {
      for (const nodeKey of nodeKeys) activeBatchAffectedNodeKeys.add(nodeKey);
      return;
    }

    const uniqueNodeKeys =
      nodeKeys instanceof Set ? nodeKeys : new Set(nodeKeys);

    if (uniqueNodeKeys.size === 0) return;

    const changed: NodeKey[] = [];

    for (const nodeKey of uniqueNodeKeys) {
      const previous = mergedByNodeKey.get(nodeKey) ?? EMPTY_DECORATION_SLICES;
      let firstBucket: readonly DecorationSlice[] | null = null;
      let merged: DecorationSlice[] | null = null;

      for (const state of sourceStates) {
        const bucket = state.snapshot.marks.bucketsByOutputKey.get(nodeKey);

        if (!bucket || bucket.length === 0) continue;
        if (firstBucket === null) {
          firstBucket = bucket;
        } else {
          if (merged === null) merged = [...firstBucket];
          for (const slice of bucket) merged.push(slice);
        }
      }
      const candidate =
        merged !== null
          ? Object.freeze(merged)
          : (firstBucket ?? EMPTY_DECORATION_SLICES);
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

  const publishMergedNodeDecorations = (nodeKeys: Iterable<NodeKey>) => {
    if (activeBatchAffectedNodeDecorationKeys) {
      for (const nodeKey of nodeKeys) {
        activeBatchAffectedNodeDecorationKeys.add(nodeKey);
      }

      return;
    }

    const uniqueNodeKeys =
      nodeKeys instanceof Set ? nodeKeys : new Set(nodeKeys);

    if (uniqueNodeKeys.size === 0) return;

    const changed: NodeKey[] = [];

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
          ].snapshot.nodeDecorations?.store.bucketsByOutputKey.get(nodeKey);

        if (!bucket) continue;
        for (const item of bucket) {
          decorations.push(
            item.sourceOrder === sourceOrder
              ? item
              : Object.freeze({ ...item, sourceOrder })
          );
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

  const publishClearedChannel = <T>(
    prevBuckets: ReadonlyMap<NodeKey, readonly T[]>,
    activeBatch: Set<NodeKey> | null,
    hasOtherActive: boolean,
    mergedMap: Map<NodeKey, readonly T[]>,
    notify: (changed: readonly NodeKey[]) => void,
    publishMerged: (keys: Iterable<NodeKey>) => void
  ) => {
    if (prevBuckets.size === 0) return;
    if (activeBatch) {
      for (const nodeKey of prevBuckets.keys()) activeBatch.add(nodeKey);
      return;
    }
    if (!hasOtherActive) {
      const changed = Array.from(prevBuckets.keys());

      mergedMap.clear();
      notify(changed);
      return;
    }
    publishMerged(prevBuckets.keys());
  };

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
        const previousParts =
          state.snapshot.marks.partsByOutputKey.get(nodeKey);

        if (!previousParts) continue;
        const nextParts = previousParts.map((part) => {
          const items = mapDecorationSlicesThroughChanges(
            part.items,
            textChanges
          );

          return items === part.items ? part : { ...part, items };
        });

        if (nextParts.every((part, index) => part === previousParts[index])) {
          continue;
        }
        const next = freezeBucketParts(
          nextParts,
          snapshot,
          EMPTY_DECORATION_SLICES
        );

        state.snapshot.marks.partsByOutputKey.set(nodeKey, nextParts);
        if (next.length === 0) {
          state.snapshot.marks.bucketsByOutputKey.delete(nodeKey);
        } else {
          state.snapshot.marks.bucketsByOutputKey.set(nodeKey, next);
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

      if (
        insertion &&
        sourceStates.every(
          (state) =>
            mappedSources.has(state) ||
            (state.snapshot.marks.bucketsByOutputKey.get(nodeKey)?.length ??
              0) === 0
        )
      ) {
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
      const prevBuckets = prevSnapshot.marks.bucketsByOutputKey;
      const prevNodeBuckets =
        prevSnapshot.nodeDecorations?.store.bucketsByOutputKey;
      const hadStructural = prevSnapshot.structural !== null;

      state.snapshot = createEmptyCompiledSourceSnapshot<TWidget>(
        snapshot.version
      );
      markFullCoverage(state, false);
      recordSourceRefreshed(state, snapshot.version, 'all');
      publishClearedChannel(
        prevBuckets,
        activeBatchAffectedNodeKeys,
        sourceStates.some(
          (other) =>
            other !== state && other.snapshot.marks.bucketsByOutputKey.size > 0
        ),
        mergedByNodeKey,
        notifyChangedBuckets,
        publishMergedBuckets
      );
      if (prevNodeBuckets) {
        publishClearedChannel(
          prevNodeBuckets,
          activeBatchAffectedNodeDecorationKeys,
          sourceStates.some(
            (other) =>
              other !== state &&
              (other.snapshot.nodeDecorations?.store.bucketsByOutputKey.size ??
                0) > 0
          ),
          mergedNodeDecorationsByNodeKey,
          notifyChangedNodeDecorations,
          publishMergedNodeDecorations
        );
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
      publishEffects(
        result.affected,
        result.affectedNodeDecorations,
        result.structuralDirty,
        snapshot
      );

      return result.ok;
    }

    const result = refreshInputsNarrowed(state, snapshot, input.nodeKeys);

    if (result.ok) {
      recordSourceRefreshed(state, snapshot.version, input.nodeKeys);
    } else if (state.generation === generation) {
      state.refreshedAtVersion = -1;
      state.refreshedKeysAtVersion = null;
    }
    publishEffects(
      result.changedMarkKeys,
      result.affectedNodeDecorationKeys,
      result.structuralDirty,
      snapshot
    );

    return result.ok;
  };

  let reconcileGeneration = 0;

  const startObservation = (state: DecorationSourceState<E, TWidget>) => {
    const { observe } = state.definition;

    if (!observe || state.cleanup || destroyed || !mounted) return false;

    let refreshedSynchronously = false;
    const initializedFromEmpty = !stateHasActiveDecorations(state.snapshot);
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
            !stateHasActiveDecorations(state.snapshot) &&
            state.deferredInputKeys === null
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
    inputs?: readonly SnapshotInputEntry[],
    compile = definition.observe === undefined &&
      !shouldDeferInitialCompile(definition)
  ) => {
    const state: DecorationSourceState<E, TWidget> = {
      cleanup: null,
      deferredInputKeys: null,
      definition,
      dormant: false,
      evaluatedVisibleTopKeys: null,
      faultBoundary: createDecorationSourceFaultBoundary({
        id: definition.id,
      }),
      generation: 0,
      needsFullScanWhenUnnarrowed: false,
      observationGeneration: 0,
      pendingInitialCompile: definition.observe === undefined && !compile,
      refreshedAtVersion: -1,
      refreshedKeysAtVersion: null,
      snapshot: createEmptyCompiledSourceSnapshot<TWidget>(),
      viewportDeopted: false,
    };

    if (compile) {
      const result = compileSourceSnapshot(state, snapshot, inputs);

      if (result) {
        state.snapshot = result.compiled;
        markFullCoverage(state, result.narrowed);
      }
    }

    return state;
  };

  const initialSnapshot = editorGetSnapshot(runtimeEditor);
  let initialInputs: readonly SnapshotInputEntry[] | undefined;

  sourceStates = initialSources.map((source) =>
    createState(
      source,
      initialSnapshot,
      source.observe || shouldDeferInitialCompile(source)
        ? undefined
        : (initialInputs ??= getInputEntries(initialSnapshot))
    )
  );
  let lastEditorVersion = initialSnapshot.version;
  let lastEditorChildren = rootNodesOf(initialSnapshot, 'children');
  const initialMergedBuckets = new Map<NodeKey, DecorationSlice[]>();

  for (const state of sourceStates) {
    for (const [nodeKey, bucket] of state.snapshot.marks.bucketsByOutputKey) {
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
    if (!state.snapshot.nodeDecorations) continue;
    for (const nodeKey of state.snapshot.nodeDecorations.store.bucketsByOutputKey.keys()) {
      initialNodeDecorationKeys.add(nodeKey);
    }
  }
  if (initialNodeDecorationKeys.size > 0) {
    publishMergedNodeDecorations(initialNodeDecorationKeys);
  }
  if (sourceStates.some((state) => state.snapshot.structural !== null)) {
    ensureStructuralEngine().recompute(
      sourceStates.map((state) => state.snapshot.structural),
      initialSnapshot,
      readerPublicRoot
    );
  }
  if (
    initialMergedBuckets.size > 0 ||
    getArbitratedStructural().hasAnyStructural
  ) {
    version += 1;
  }

  const collectSourceBucketKeys = (
    state: DecorationSourceState<E, TWidget>,
    markTarget: Set<NodeKey>,
    nodeTarget: Set<NodeKey>
  ) => {
    for (const nodeKey of state.snapshot.marks.bucketsByOutputKey.keys()) {
      markTarget.add(nodeKey);
    }
    if (state.snapshot.nodeDecorations) {
      for (const nodeKey of state.snapshot.nodeDecorations.store.bucketsByOutputKey.keys()) {
        nodeTarget.add(nodeKey);
      }
    }
  };

  const reconcileSources = (nextSources: readonly ExactSource[]) => {
    validateDecorationSources(nextSources);
    reconcileGeneration += 1;
    const currentReconcile = reconcileGeneration;

    const snapshot = editorGetSnapshot(runtimeEditor);
    let fullInputs: readonly SnapshotInputEntry[] | undefined;
    const getInputsFor = (state: DecorationSourceState<E, TWidget>) =>
      canNarrowState(state)
        ? undefined
        : (fullInputs ??= getInputEntries(snapshot));
    const previousStates = new Map(
      sourceStates.map((state) => [state.definition.id, state])
    );
    const previousOrder = sourceStates.map(({ definition }) => definition.id);
    const affected = new Set<NodeKey>();
    const affectedNodeDecorations = new Set<NodeKey>();
    const nextStates = nextSources.map((definition) => {
      const current = previousStates.get(definition.id);

      if (!current) {
        const defer = shouldDeferInitialCompile(definition);
        const canNarrowNew =
          visibleNodeKeys !== null && isBlockLocalSource(definition);
        const created = createState(
          definition,
          snapshot,
          definition.observe || defer || canNarrowNew
            ? undefined
            : (fullInputs ??= getInputEntries(snapshot)),
          definition.observe === undefined && !defer
        );

        if (mounted && definition.observe) {
          const refreshedSynchronously = startObservation(created);

          if (
            reconcileGeneration === currentReconcile &&
            created.cleanup &&
            !refreshedSynchronously
          ) {
            const refreshed = refreshAll(
              created,
              snapshot,
              getInputsFor(created)
            );

            if (refreshed.ok) prunePendingSourceKeys(created, 'all');
          }
        }

        collectSourceBucketKeys(created, affected, affectedNodeDecorations);

        return created;
      }

      previousStates.delete(definition.id);
      const readChanged = current.definition.read !== definition.read;
      const observeChanged = current.definition.observe !== definition.observe;
      const localityChanged =
        isBlockLocalSource(current.definition) !==
        isBlockLocalSource(definition);
      let refreshedSynchronously = false;

      if (observeChanged) stopObservation(current);
      if (readChanged || localityChanged) current.viewportDeopted = false;
      if (readChanged || observeChanged) {
        current.refreshedAtVersion = -1;
        current.refreshedKeysAtVersion = null;
      }
      if (readChanged) current.generation += 1;
      current.definition = definition;
      if (observeChanged && mounted) {
        refreshedSynchronously = startObservation(current);
      }
      const needsWideningRefresh =
        localityChanged &&
        !isBlockLocalSource(definition) &&
        (current.pendingInitialCompile ||
          current.needsFullScanWhenUnnarrowed ||
          current.deferredInputKeys !== null);

      if (
        reconcileGeneration === currentReconcile &&
        (readChanged || observeChanged || needsWideningRefresh) &&
        (!definition.observe || (mounted && current.cleanup)) &&
        !refreshedSynchronously
      ) {
        if (shouldDeferInitialCompile(definition)) {
          current.pendingInitialCompile = true;
        } else {
          const refreshed = refreshAll(
            current,
            snapshot,
            getInputsFor(current)
          );

          if (refreshed.ok) {
            prunePendingSourceKeys(current, 'all');
            const frames = activeObserverFrames.get(current);

            if (frames) {
              for (const enclosing of frames) enclosing.covered = 'all';
            }
          }
          refreshed.affected.forEach((nodeKey) => affected.add(nodeKey));
          refreshed.affectedNodeDecorations.forEach((nodeKey) =>
            affectedNodeDecorations.add(nodeKey)
          );
        }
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
      collectSourceBucketKeys(state, affected, affectedNodeDecorations);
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
      sourceStates.forEach((state) =>
        collectSourceBucketKeys(state, affected, affectedNodeDecorations)
      );
    }

    publishEffects(affected, affectedNodeDecorations, true, snapshot);
  };

  const reconcileAllSources = () =>
    reconcileSources([...providerSources, ...registeredSources.values()]);

  let pendingRefresh:
    | {
        snapshot: EditorSnapshot;
        sources: Map<
          DecorationSourceState<E, TWidget>,
          {
            generation: number;
            inputKeys: Set<NodeKey> | null;
          }
        >;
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
            const result = refreshInputsNarrowed(state, readSnapshot, [
              ...request.inputKeys,
            ]);

            ({ ok } = result);
            if (result.structuralDirty) activeBatchStructuralDirty = true;
            for (const nodeKey of result.changedMarkKeys) {
              affectedNodeKeys.add(nodeKey);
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
      if (!destroyed) {
        publishEffects(
          affectedNodeKeys,
          affectedNodeDecorationKeys,
          shouldPublishStructural,
          pending.snapshot
        );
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
    const { nodeDecorations, structural } = state.snapshot;

    if (!structural && !nodeDecorations) return baseKeys;
    let expanded: Set<NodeKey> | undefined;
    const addKey = (key: NodeKey) => {
      expanded ??= new Set(baseKeys);
      expanded.add(key);
    };

    if (structural) {
      expandStructuralReverseDeps(
        structural,
        change,
        snapshot,
        readerPublicRoot,
        baseKeys,
        addKey
      );
    }
    if (nodeDecorations) {
      for (const key of baseKeys) {
        const owners = nodeDecorations.reverseDeps.byDep.get(key);

        if (owners) {
          for (const owner of owners) addKey(owner);
        }
      }
      if (change.changed.hasAny('structure')) {
        for (const [depKey, owners] of nodeDecorations.reverseDeps.byDep) {
          if (!snapshot.index.pathOf(depKey)) {
            for (const owner of owners) addKey(owner);
          }
        }
      }
    }

    return expanded ? [...expanded] : baseKeys;
  };

  const flushVisibleScopeUpdate = (nextKeys: ReadonlySet<NodeKey> | null) => {
    const snapshot = editorGetSnapshot(runtimeEditor);
    const affectedMarks = new Set<NodeKey>();
    const affectedNodes = new Set<NodeKey>();
    let structuralDirty = false;

    if (nextKeys === null) {
      for (const state of sourceStates) {
        if (state.needsFullScanWhenUnnarrowed) {
          const refreshed = refreshAll(state, snapshot);

          if (refreshed.structuralDirty) structuralDirty = true;
          for (const key of refreshed.affected) affectedMarks.add(key);
          for (const key of refreshed.affectedNodeDecorations) {
            affectedNodes.add(key);
          }
        } else if (
          state.deferredInputKeys &&
          state.deferredInputKeys.size > 0
        ) {
          const deferred = [...state.deferredInputKeys];

          state.deferredInputKeys = null;
          const refreshed = refreshInputs(state, snapshot, deferred);

          if (refreshed.structuralDirty) structuralDirty = true;
          for (const key of refreshed.changedMarkKeys) affectedMarks.add(key);
          for (const key of refreshed.affectedNodeDecorationKeys) {
            affectedNodes.add(key);
          }
        }
      }
    } else {
      let visibleSet: ReadonlySet<NodeKey> | null = null;

      for (const state of sourceStates) {
        if (!canNarrowState(state)) continue;
        if (
          state.dormant &&
          !state.needsFullScanWhenUnnarrowed &&
          !state.deferredInputKeys
        ) {
          continue;
        }
        const toEvaluate = new Set<NodeKey>();

        if (state.needsFullScanWhenUnnarrowed) {
          const evaluated = state.evaluatedVisibleTopKeys ?? new Set<NodeKey>();

          state.evaluatedVisibleTopKeys = evaluated;
          for (const topKey of nextKeys) {
            if (evaluated.has(topKey)) continue;
            evaluated.add(topKey);
            visitSubtreeEntries(snapshot, topKey, toEvaluate);
          }
        }
        if (state.deferredInputKeys && state.deferredInputKeys.size > 0) {
          visibleSet ??= getVisibleScope(snapshot, nextKeys).inputKeySet;
          if (state.deferredInputKeys.size <= visibleSet.size) {
            for (const key of state.deferredInputKeys) {
              if (visibleSet.has(key)) {
                toEvaluate.add(key);
                state.deferredInputKeys.delete(key);
              }
            }
          } else {
            for (const key of visibleSet) {
              if (state.deferredInputKeys.has(key)) {
                toEvaluate.add(key);
                state.deferredInputKeys.delete(key);
              }
            }
          }
          if (state.deferredInputKeys.size === 0) {
            state.deferredInputKeys = null;
          }
        }
        if (toEvaluate.size === 0) continue;

        const refreshed = refreshInputs(state, snapshot, [...toEvaluate]);

        if (refreshed.structuralDirty) structuralDirty = true;
        for (const key of refreshed.changedMarkKeys) affectedMarks.add(key);
        for (const key of refreshed.affectedNodeDecorationKeys) {
          affectedNodes.add(key);
        }
      }
    }

    publishEffects(affectedMarks, affectedNodes, structuralDirty, snapshot);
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
      allNodeDecorationListeners.clear();
      mutationBatchers.clear();
      markListeners.clear();
      nodeDecorationListeners.clear();
      ownerSourcesListeners.clear();
      mergedByNodeKey.clear();
      mergedNodeDecorationsByNodeKey.clear();
      structuralTextListeners.clear();
      structuralBlockListeners.clear();
      structuralListeners.clear();
      structuralPresenceListeners.clear();
      structuralEngine?.clear();
      structuralEngine = null;
      visibleNodeKeys = null;
      cachedVisibleScope = null;
      metrics.downstreamNodeSubscriptionCount = 0;
      metrics.sourceCount = 0;
    },
    getAtomicIntervals: () => getArbitratedStructural().atomicIntervals,
    getBlockDecorationsSnapshot(containerKey) {
      return (
        getArbitratedStructural().blockByContainerKey.get(containerKey) ??
        EMPTY_CONTAINER_BLOCK_DECORATIONS
      );
    },
    getBlockFolds: () => getArbitratedStructural().blockFolds,
    getMetrics() {
      return Object.freeze({
        ...metrics,
        structuralEngineAllocated: structuralEngine !== null,
      });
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
    getStructuralTextKeys: () => getArbitratedStructural().structuralTextKeys,
    getTextStructuralSnapshot(nodeKey) {
      return (
        getArbitratedStructural().textByNodeKey.get(nodeKey) ??
        EMPTY_TEXT_STRUCTURAL_DECORATIONS
      );
    },
    getVersion: () => version,
    hasNonRootWidgetStructuralDecorations: (options) =>
      structuralEngine?.hasNonRootWidgetStructuralDecorations(options) ?? false,
    hasReplacedRange: (range) =>
      structuralEngine?.hasReplacedRange(range, readerRoot) ?? false,
    hasSources: () => sourceStates.length > 0,
    hasStructuralDecorations: () => getArbitratedStructural().hasAnyStructural,
    hasTextStructuralDecoration: (nodeKey) =>
      getArbitratedStructural().structuralTextKeys.has(nodeKey),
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
            if (sourceStates.length === 0) return;

            let activeStates: Array<DecorationSourceState<E, TWidget>> | null =
              null;

            for (const state of sourceStates) {
              if (
                stateHasActiveDecorations(state.snapshot) ||
                state.deferredInputKeys !== null ||
                (!state.dormant && !isIdleDecorationSource(state.definition))
              ) {
                (activeStates ??= []).push(state);
              }
            }
            if (!activeStates) return;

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
            const arbitrated = getArbitratedStructural();

            if (
              pendingRefresh &&
              arbitrated.hasAnyStructural &&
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
                (arbitrated.hasAnyStructural &&
                  textKeys.some(
                    (key) =>
                      arbitrated.structuralTextKeys.has(key) ||
                      arbitrated.foldedNodeKeys.has(key)
                  )) ||
                sourceStates.some(
                  (state) =>
                    state.snapshot.structural !== null &&
                    touchesStructuralTextKeys(
                      state.snapshot.structural,
                      textKeys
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
        let fullInputs: readonly SnapshotInputEntry[] | undefined;
        let structuralDirty = false;

        sourceStates.forEach((state) => {
          const refreshedSynchronously = startObservation(state);

          if (
            !state.cleanup &&
            !state.pendingInitialCompile &&
            !editorChangedBeforeObservation
          ) {
            return;
          }
          if (refreshedSynchronously && !editorChangedBeforeObservation) return;

          const explicitInputs = canNarrowState(state)
            ? undefined
            : (fullInputs ??= getInputEntries(snapshot));
          const refreshed = refreshAll(state, snapshot, explicitInputs);

          if (refreshed.ok) prunePendingSourceKeys(state, 'all');
          if (refreshed.structuralDirty) structuralDirty = true;
          refreshed.affected.forEach((nodeKey) => affected.add(nodeKey));
          refreshed.affectedNodeDecorations.forEach((nodeKey) =>
            affectedNodeDecorations.add(nodeKey)
          );
        });
        publishEffects(
          affected,
          affectedNodeDecorations,
          structuralDirty,
          snapshot
        );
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
    registerMutationBatcher: (batcher) =>
      subscribeSet(mutationBatchers, batcher),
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
    setVisibleNodeKeys(nextKeys) {
      if (destroyed) return;
      if (areNodeKeySetsEqual(visibleNodeKeys, nextKeys)) return;
      visibleNodeKeys = nextKeys;
      cachedVisibleScope = null;
      if (!mounted) return;
      flushVisibleScopeUpdate(nextKeys);
    },
    subscribe: (listener) => subscribeSet(listeners, listener),
    subscribeAllNodeDecorations: (listener) =>
      subscribeSet(allNodeDecorationListeners, listener),
    subscribeBlockContainer: (containerKey, listener) =>
      destroyed
        ? () => {}
        : structuralBlockListeners.subscribe(containerKey, listener),
    subscribeNodeDecorations: (nodeKey, listener) =>
      destroyed
        ? () => {}
        : nodeDecorationListeners.subscribe(nodeKey, listener),
    subscribeNodeKey: (nodeKey, listener) =>
      destroyed
        ? () => {}
        : markListeners.subscribe(nodeKey, listener, (delta) => {
            metrics.downstreamNodeSubscriptionCount += delta;
          }),
    subscribeOwnerSources: (listener) =>
      subscribeSet(ownerSourcesListeners, listener),
    subscribeStructural: (listener) =>
      subscribeSet(structuralListeners, listener),
    subscribeStructuralPresence: (listener) =>
      subscribeSet(structuralPresenceListeners, listener),
    subscribeTextStructural: (nodeKey, listener) =>
      destroyed
        ? () => {}
        : structuralTextListeners.subscribe(nodeKey, listener),
  };

  return manager;
};
