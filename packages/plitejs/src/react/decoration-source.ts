import type {
  Descendant,
  Editor as EditorType,
  EditorSnapshot,
  NodeKey,
  Path,
  Decoration,
  DecorationAttributes,
  DecorationRefresh,
  DecorationSource,
  EditorCommit,
  Range,
  RootKey,
} from '..';
import { NodeApi } from '..';
import { valueRootIndex } from '../core/change/document-change';
import { childAtPathIndex, rootNodesOf } from '../core/change/document-index';
import { getEditorCommitSnapshot, getEditorCommitValue } from '../core/commit';
import { getEditorRuntime, getEditorRuntimeRoot } from '../core/editor-runtime';
import { toPublicRoot } from '../core/public-root';
import { getReaderRange } from '../internal/root-location';
import {
  getSnapshot as editorGetSnapshot,
  projectRangeInSnapshot,
  subscribeEditorViewState,
} from './editable/runtime-editor-api';

export type {
  Decoration,
  DecorationAttributes,
  DecorationRefresh,
  DecorationSource,
} from '..';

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
  wakeCount: number;
}>;

export type PliteDecorationManager<E = EditorType> = Readonly<{
  destroy: () => void;
  getMetrics: () => PliteDecorationManagerMetrics;
  getNodeSnapshot: (nodeKey: NodeKey) => readonly DecorationSlice[];
  getVersion: () => number;
  hasSources: () => boolean;
  mount: () => () => void;
  registerSource: (source: DecorationSource<E>) => () => void;
  setSources: (sources: ReadonlyArray<DecorationSource<E>>) => void;
  subscribe: (
    listener: (changedNodeKeys: readonly NodeKey[]) => void
  ) => () => void;
  subscribeNodeKey: (nodeKey: NodeKey, listener: () => void) => () => void;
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

type CompiledDecorationSourceSnapshot = {
  bucketsByOutputKey: Map<NodeKey, readonly DecorationSlice[]>;
  keysByInputKey: Map<NodeKey, readonly string[]>;
  outputKeysByInputKey: Map<NodeKey, readonly NodeKey[]>;
  partsByOutputKey: Map<NodeKey, DecorationOutputPart[]>;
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

type DecorationSourceState<E> = {
  cleanup: (() => void) | null;
  definition: DecorationSource<E>;
  faultBoundary: ReturnType<typeof createDecorationSourceFaultBoundary>;
  generation: number;
  observationGeneration: number;
  refreshedAtVersion: number;
  refreshedKeysAtVersion: Set<NodeKey> | 'all' | null;
  snapshot: CompiledDecorationSourceSnapshot;
};

const EMPTY_DECORATION_SLICES = Object.freeze([]) as readonly DecorationSlice[];

const createEmptyCompiledSourceSnapshot = (
  version = -1
): CompiledDecorationSourceSnapshot => ({
  bucketsByOutputKey: new Map(),
  keysByInputKey: new Map(),
  outputKeysByInputKey: new Map(),
  partsByOutputKey: new Map(),
  keyOwners: new Map(),
  version,
});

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
  if (immutableAttributes.has(attributes)) return attributes;
  const cloned: Record<string, unknown> = {};

  for (const name of Object.keys(attributes)) {
    const value = Reflect.get(attributes, name) as unknown;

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

const validateDecorationSources = <E>(
  sources: ReadonlyArray<DecorationSource<E>>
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

const getInputEntries = (snapshot: EditorSnapshot) =>
  snapshot.index.entries().flatMap(([nodeKey, path]) => {
    const node = getDescendantAtPath(snapshot, path);

    return node ? [{ node, nodeKey, path }] : [];
  });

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

export const createPliteDecorationManager = <E>(
  editor: E,
  initialSources: ReadonlyArray<DecorationSource<E>>
): PliteDecorationManager<E> => {
  validateDecorationSources(initialSources);

  type ExactSource = DecorationSource<E>;

  const runtimeEditor = editor as unknown as EditorType;
  const readerRoot = getEditorRuntimeRoot(runtimeEditor);
  const readerPublicRoot = toPublicRoot(readerRoot);

  const listenersByNodeKey = new Map<NodeKey, Set<() => void>>();
  const listeners = new Set<(changedNodeKeys: readonly NodeKey[]) => void>();
  const mergedByNodeKey = new Map<NodeKey, readonly DecorationSlice[]>();
  let destroyed = false;
  let mounted = false;
  let unsubscribeEditor: (() => void) | null = null;
  let unsubscribeView: (() => void) | null = null;
  let version = 0;
  let providerSources = initialSources;
  const registeredSources = new Map<symbol, ExactSource>();
  let sourceStates: Array<DecorationSourceState<E>> = [];
  let activeBatchAffectedNodeKeys: Set<NodeKey> | null = null;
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
    Decoration,
    | { slice: DecorationSlice; source: ExactSource; sourceId: string }
    | { slice: DecorationSlice }
  >();

  const compileInput = (
    source: ExactSource,
    snapshot: EditorSnapshot,
    input: Readonly<{ node: Descendant; nodeKey: NodeKey; path: Path }>,
    keyOwners: DecorationKeyOwners,
    decorations: readonly Decoration[]
  ) => {
    const keys: string[] = [];
    const slicesByOutputKey = new Map<NodeKey, DecorationSlice[]>();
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

    for (const decoration of decorations) {
      if (!decoration || typeof decoration !== 'object') {
        throw new Error(
          `Decoration source "${source.id}" returned an invalid value.`
        );
      }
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
      const cached = compiledInputs.get(decoration);
      const range =
        isDecorationRange(decoration.range) &&
        getReaderRange(decoration.range, readerRoot);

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

        keyOwners.set(decoration.key, input.nodeKey);
        keys.push(decoration.key);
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
        const attributes = cloneDecorationAttributes(decoration.attributes);
        const compiledSlice = createDecorationSlice(source.id, {
          attributes,
          end: Math.max(anchor.offset, focus.offset),
          key: decoration.key,
          start: Math.min(anchor.offset, focus.offset),
        });

        const slice =
          cached && areDecorationSlicesEqual(cached.slice, compiledSlice)
            ? cached.slice
            : compiledSlice;
        addSlice(text.key, slice);
        if (
          cached !== undefined &&
          isFrozenDataRecord(decoration, ['key', 'range', 'attributes']) &&
          isFrozenDataRecord(decoration.range, ['anchor', 'focus']) &&
          isFrozenDataRecord(anchor, ['path', 'offset']) &&
          isFrozenDataRecord(focus, ['path', 'offset']) &&
          isFrozenPath(anchor.path) &&
          isFrozenPath(focus.path) &&
          Number.isFinite(slice.start) &&
          Number.isFinite(slice.end) &&
          isFrozenDataRecord(decoration.attributes) &&
          (decoration.attributes.style === undefined ||
            isFrozenDataRecord(decoration.attributes.style))
        ) {
          immutableAttributes.add(decoration.attributes);
          compiledInputs.set(decoration, {
            slice,
            source,
            sourceId: source.id,
          });
        } else {
          compiledInputs.set(decoration, { slice });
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

      const attributes = cloneDecorationAttributes(decoration.attributes);

      keyOwners.set(decoration.key, input.nodeKey);
      keys.push(decoration.key);
      for (const segment of segments) {
        addSlice(
          segment.key,
          createDecorationSlice(source.id, {
            attributes,
            end: segment.end,
            key: decoration.key,
            start: segment.start,
          })
        );
      }
    }

    return {
      keys,
      parts: Array.from(
        slicesByOutputKey,
        ([nodeKey, slices]): CompiledDecorationInputPart => ({
          nodeKey,
          slices,
        })
      ),
    };
  };

  const addInput = (
    compiled: {
      bucketsByOutputKey: Map<NodeKey, readonly DecorationSlice[]>;
      keysByInputKey: Map<NodeKey, readonly string[]>;
      outputKeysByInputKey: Map<NodeKey, readonly NodeKey[]>;
      partsByOutputKey: Map<NodeKey, DecorationOutputPart[]>;
      keyOwners: Map<string, NodeKey>;
    },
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

    const { keys, parts: inputParts } = compileInput(
      source,
      snapshot,
      input,
      compiled.keyOwners,
      decorations
    );

    if (keys.length > 0) compiled.keysByInputKey.set(input.nodeKey, keys);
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
    state: DecorationSourceState<E>,
    snapshot: EditorSnapshot,
    inputs = getInputEntries(snapshot)
  ) => {
    const { generation } = state;
    state.faultBoundary.activate();
    const result = state.faultBoundary.run('read', () => {
      const compiled = createEmptyCompiledSourceSnapshot(snapshot.version);

      for (const input of inputs) {
        addInput(compiled, state.definition, snapshot, input);
        if (
          destroyed ||
          state.generation !== generation ||
          editorGetSnapshot(runtimeEditor).version !== snapshot.version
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

      return compiled;
    });

    if (!result.ok) {
      metrics.failureCount += 1;

      return null;
    }

    return result.value;
  };

  const refreshAll = (
    state: DecorationSourceState<E>,
    snapshot: EditorSnapshot,
    inputs?: ReturnType<typeof getInputEntries>
  ) => {
    const next = compileAll(state, snapshot, inputs);

    if (!next) {
      return {
        affected: [] as readonly NodeKey[],
        ok: false,
      };
    }

    const affected = new Set<NodeKey>([
      ...state.snapshot.bucketsByOutputKey.keys(),
      ...next.bucketsByOutputKey.keys(),
    ]);

    state.snapshot = next;

    return {
      affected: [...affected] as readonly NodeKey[],
      ok: true,
    };
  };

  const refreshInputs = (
    state: DecorationSourceState<E>,
    snapshot: EditorSnapshot,
    inputKeys: readonly NodeKey[]
  ) => {
    if (inputKeys.length === 0) {
      return {
        affectedOutputKeys: new Set<NodeKey>(),
        changes: [] as readonly DecorationSourceBucketChange[],
        ok: true,
      };
    }

    const { generation } = state;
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
      const changes: DecorationSourceBucketChange[] = [];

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
          editorGetSnapshot(runtimeEditor).version !== snapshot.version
        ) {
          return null;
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

      for (let inputIndex = 0; inputIndex < inputKeys.length; inputIndex++) {
        const inputKey = inputKeys[inputIndex];
        const nextInput = nextInputs[inputIndex];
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

      return {
        affectedOutputKeys,
        changes,
        snapshot: previous,
      };
    });

    if (!result.ok) {
      metrics.failureCount += 1;

      return {
        affectedOutputKeys: new Set<NodeKey>(),
        changes: [] as readonly DecorationSourceBucketChange[],
        ok: false,
      };
    }

    if (!result.value) {
      return {
        affectedOutputKeys: new Set<NodeKey>(),
        changes: [] as readonly DecorationSourceBucketChange[],
        ok: false,
      };
    }
    result.value.snapshot.version = snapshot.version;
    state.snapshot = result.value.snapshot;

    return {
      affectedOutputKeys: result.value.affectedOutputKeys,
      changes: result.value.changes,
      ok: true,
    };
  };

  const notifyChangedBuckets = (changed: readonly NodeKey[]) => {
    metrics.changedBucketCount += changed.length;
    if (changed.length > 0) {
      version += 1;
      listeners.forEach((listener) => listener(changed));
    }
    const nodeListenersToNotify = new Set<() => void>();

    for (const nodeKey of changed) {
      const nodeListeners = listenersByNodeKey.get(nodeKey);

      nodeListeners?.forEach((listener) => {
        nodeListenersToNotify.add(listener);
      });
    }
    metrics.wakeCount += nodeListenersToNotify.size;
    nodeListenersToNotify.forEach((listener) => listener());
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
    mappedSources: ReadonlySet<DecorationSourceState<E>>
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
    const mappedSources = new Set<DecorationSourceState<E>>();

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
    state: DecorationSourceState<E>,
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
    state: DecorationSourceState<E>,
    input: DecorationRefresh,
    snapshot = editorGetSnapshot(runtimeEditor)
  ): boolean => {
    const { generation } = state;

    if (input.nodeKeys === 'all') {
      const result = refreshAll(state, snapshot);

      if (result.ok) {
        recordSourceRefreshed(state, snapshot.version, 'all');
      } else if (state.generation === generation) {
        state.refreshedAtVersion = -1;
        state.refreshedKeysAtVersion = null;
      }
      publishMergedBuckets(result.affected);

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

    return result.ok;
  };

  let reconcileGeneration = 0;

  const startObservation = (state: DecorationSourceState<E>) => {
    const { observe } = state.definition;

    if (!observe || state.cleanup || destroyed || !mounted) return false;

    let refreshedSynchronously = false;
    const { observationGeneration } = state;
    const startReconcile = reconcileGeneration;
    state.faultBoundary.activate();
    const result = state.faultBoundary.run('resolve', () => {
      const cleanup = observe({
        editor,
        refresh: (input) => {
          const ok = flushObserverRefresh(state, input, observationGeneration);

          if (ok && input.nodeKeys === 'all') {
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

  const stopObservation = (state: DecorationSourceState<E>) => {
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
    const state: DecorationSourceState<E> = {
      cleanup: null,
      definition,
      faultBoundary: createDecorationSourceFaultBoundary({
        id: definition.id,
      }),
      generation: 0,
      observationGeneration: 0,
      refreshedAtVersion: -1,
      refreshedKeysAtVersion: null,
      snapshot: createEmptyCompiledSourceSnapshot(),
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
  if (initialMergedBuckets.size > 0) version += 1;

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
      sourceStates.forEach((state) => {
        state.snapshot.bucketsByOutputKey.forEach((_bucket, nodeKey) => {
          affected.add(nodeKey);
        });
      });
    }

    publishMergedBuckets(affected);
  };

  const reconcileAllSources = () =>
    reconcileSources([...providerSources, ...registeredSources.values()]);

  let pendingRefresh:
    | {
        sources: Map<
          DecorationSourceState<E>,
          {
            generation: number;
            inputKeys: Set<NodeKey> | null;
          }
        >;
        snapshot: EditorSnapshot;
        startedAt: number;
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
    DecorationSourceState<E>,
    Array<{ covered: Set<NodeKey> | 'all' }>
  >();

  const createObserverFrame = (): { covered: Set<NodeKey> | 'all' } => ({
    covered: new Set<NodeKey>(),
  });

  const prunePendingIn = (
    pending: typeof pendingRefresh,
    state: DecorationSourceState<E>,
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
    state: DecorationSourceState<E>,
    nodeKeys: readonly NodeKey[] | 'all'
  ) => {
    prunePendingIn(pendingRefresh, state, nodeKeys);
    prunePendingIn(activePendingFlush, state, nodeKeys);
  };

  const flushObserverRefresh = (
    state: DecorationSourceState<E>,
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

    if (ok) {
      for (const enclosing of frames) {
        if (input.nodeKeys === 'all' || enclosing.covered === 'all') {
          enclosing.covered = 'all';
        } else {
          for (const key of input.nodeKeys) enclosing.covered.add(key);
        }
      }
      if (pendingRefresh?.snapshot.version === snapshot.version) {
        prunePendingIn(pendingRefresh, state, input.nodeKeys);
      }
      if (activePendingFlush?.snapshot.version === snapshot.version) {
        prunePendingIn(activePendingFlush, state, input.nodeKeys);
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
        input.nodeKeys === 'all'
          ? undefined
          : input.nodeKeys.filter((key) => !covered.has(key));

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
    const previousBatch = activeBatchAffectedNodeKeys;
    const previousFlush = activePendingFlush;

    activeBatchAffectedNodeKeys = affectedNodeKeys;
    activePendingFlush = pending;
    try {
      while (pending.sources.size > 0) {
        if (
          destroyed ||
          !mounted ||
          pending.snapshot.version !== editorGetSnapshot(runtimeEditor).version
        ) {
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
            for (const nodeKey of refreshed.affected) {
              affectedNodeKeys.add(nodeKey);
            }
          } else {
            const result = refreshInputs(state, readSnapshot, [
              ...request.inputKeys,
            ]);

            ({ ok } = result);
            for (const change of result.changes) {
              affectedNodeKeys.add(change.nodeKey);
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
      activePendingFlush = previousFlush;
      activeBatchAffectedNodeKeys = previousBatch;
      if (!destroyed && affectedNodeKeys.size > 0) {
        publishMergedBuckets(affectedNodeKeys);
      }
    }
  };

  const queueSourceRefresh = (
    snapshot: EditorSnapshot,
    states: ReadonlyArray<DecorationSourceState<E>>,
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

  const manager: PliteDecorationManager<E> = {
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
      listenersByNodeKey.clear();
      mergedByNodeKey.clear();
      metrics.downstreamNodeSubscriptionCount = 0;
      metrics.sourceCount = 0;
    },
    getMetrics() {
      return Object.freeze({ ...metrics });
    },
    getNodeSnapshot(nodeKey) {
      metrics.bucketReadCount += 1;

      return mergedByNodeKey.get(nodeKey) ?? EMPTY_DECORATION_SLICES;
    },
    getVersion: () => version,
    hasSources: () => sourceStates.length > 0,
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

            let inputKeys = change.changed.nodeKeys(
              'decoration',
              readerPublicRoot
            );

            if (
              inputKeys &&
              (change.changed.hasAny('structure') ||
                change.changed.hasAny('properties'))
            ) {
              const expanded = new Set(inputKeys);
              const visit = (node: Descendant, path: Path) => {
                const key = snapshot.index.keyAt(path);

                if (key) expanded.add(key);
                if (NodeApi.isElement(node)) {
                  node.children.forEach((child, index) =>
                    visit(child, [...path, index])
                  );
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
              inputKeys = [...expanded];
            }
            for (const state of sourceStates) {
              if (state.refreshedAtVersion === snapshot.version) {
                const refreshedKeys = state.refreshedKeysAtVersion;
                if (refreshedKeys === 'all') continue;
                if (inputKeys !== undefined && refreshedKeys) {
                  const remaining = inputKeys.filter(
                    (key) => !refreshedKeys.has(key)
                  );
                  if (remaining.length === 0) continue;
                  queueSourceRefresh(snapshot, [state], remaining);
                  continue;
                }
              }
              queueSourceRefresh(snapshot, [state], inputKeys);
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
            flushPendingRefresh();
          }
        );
        unsubscribeView = subscribeEditorViewState(runtimeEditor, (change) => {
          if (change !== 'authored') return;
          const snapshot = editorGetSnapshot(runtimeEditor);

          lastEditorChildren = rootNodesOf(snapshot, 'children');
          queueSourceRefresh(snapshot, sourceStates, undefined);
          flushPendingRefresh();
        });
        const snapshot = editorGetSnapshot(runtimeEditor);
        const affected = new Set<NodeKey>();
        const editorChangedBeforeObservation =
          refreshOnMount ||
          snapshot.version !== lastEditorVersion ||
          rootNodesOf(snapshot, 'children') !== lastEditorChildren;
        refreshOnMount = false;
        lastEditorVersion = snapshot.version;
        lastEditorChildren = rootNodesOf(snapshot, 'children');
        let inputs: ReturnType<typeof getInputEntries> | undefined;
        const getInputs = () => (inputs ??= getInputEntries(snapshot));

        sourceStates.forEach((state) => {
          const refreshedSynchronously = startObservation(state);
          if (!state.cleanup && !editorChangedBeforeObservation) return;
          if (refreshedSynchronously && !editorChangedBeforeObservation) {
            return;
          }

          const refreshed = refreshAll(state, snapshot, getInputs());

          if (refreshed.ok) prunePendingSourceKeys(state, 'all');
          refreshed.affected.forEach((nodeKey) => {
            affected.add(nodeKey);
          });
        });
        publishMergedBuckets(affected);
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
    subscribeNodeKey(nodeKey, listener) {
      if (destroyed) return () => {};

      const nodeListeners = listenersByNodeKey.get(nodeKey) ?? new Set();

      nodeListeners.add(listener);
      listenersByNodeKey.set(nodeKey, nodeListeners);
      metrics.downstreamNodeSubscriptionCount += 1;
      let active = true;

      return () => {
        if (!active) return;

        active = false;
        nodeListeners.delete(listener);
        metrics.downstreamNodeSubscriptionCount -= 1;
        if (nodeListeners.size === 0) listenersByNodeKey.delete(nodeKey);
      };
    },
  };

  return manager;
};
