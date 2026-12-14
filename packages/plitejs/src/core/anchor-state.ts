import type {
  AnyEditor as Editor,
  EditorCommit,
  EditorCommitChanged,
  EditorDocumentValue,
  NodeKey,
} from '../interfaces/editor';
import type { Path } from '../interfaces/path';
import { type Point, PointApi } from '../interfaces/point';
import type { Range } from '../interfaces/range';
import { readNamedRootChildren } from '../internal/root-location';
import type { ReadonlyAnchor } from './anchor';
import {
  type DocumentChange,
  getInternalDocumentChangeEntries,
  getV4Steps,
  mapDocumentRangeReplacement,
  valueRootIndex,
} from './change/document-change';
import { DocumentIndex } from './change/document-index';
import {
  copyFields,
  copyRoots,
  hasRootNames,
  setLazyRoot,
} from './change/lazy-root';
import { getRangeEndpointAssociations } from './change/range-association';
import { isElementNode, type JsonNode, type JsonPoint } from './change/tokens';
import {
  locateV4StreamPointInIndex,
  mapV4StreamPoint,
  resolveStreamOffsetInHost,
} from './change/v4/map-point';
import type { V4Step } from './change/v4/types';
import { setEditorTxInterestBit, TX_INTEREST } from './editor-runtime';
import { reportEditorLifecycleError } from './lifecycle-error';
import { toPublicRoot } from './public-root';
import { getValueRecords, withValueRecords } from './record-store';

const RECOVERY_RECORD_SIZE = 7;
export const RECOVERY_ID = 0;
export const RECOVERY_ROOT = 1;
export const RECOVERY_FLAGS = 2;
export const RECOVERY_BEFORE_A = 3;
export const RECOVERY_BEFORE_B = 4;
export const RECOVERY_AFTER_A = 5;
export const RECOVERY_AFTER_B = 6;
export const RECOVERY_NULL_POSITION = -1;

const RECOVERY_KIND_MASK = 0b11;
export const RECOVERY_KIND_PATH = 0;
export const RECOVERY_KIND_POINT = 1;
export const RECOVERY_KIND_RANGE = 2;
export const RECOVERY_PATH_MODE_SHIFT = 2;
const RECOVERY_PATH_MODE_MASK = 0b11 << RECOVERY_PATH_MODE_SHIFT;
export const RECOVERY_PATH_MODE_ROOT = 1;
export const RECOVERY_PATH_MODE_NODE = 2;
export const RECOVERY_PATH_MODE_BOUNDARY = 3;
export const RECOVERY_ASSOCIATION_SHIFT = 4;
const RECOVERY_ASSOCIATION_MASK = 0b11 << RECOVERY_ASSOCIATION_SHIFT;
export const RECOVERY_ASSOCIATION_BACKWARD = 0;
export const RECOVERY_ASSOCIATION_FORWARD = 1;
export const RECOVERY_ASSOCIATION_INWARD = 2;
export const RECOVERY_ASSOCIATION_OUTWARD = 3;
export const RECOVERY_INCLUDE_ROOT_A = 1 << 6;
export const RECOVERY_INCLUDE_ROOT_B = 1 << 7;
export const RECOVERY_BEFORE_A_FORWARD = 1 << 8;
export const RECOVERY_BEFORE_B_FORWARD = 1 << 9;
export const RECOVERY_AFTER_A_FORWARD = 1 << 10;
export const RECOVERY_AFTER_B_FORWARD = 1 << 11;

export type AnchorHistoryRecoveryTarget = 'after' | 'before';

export type AnchorHistoryRecovery = Readonly<{
  data: Int32Array;
  roots: readonly string[];
}>;

export type AnchorHistoryCapture = Readonly<{
  anchorCeiling: number;
  recovery: AnchorHistoryRecovery | null;
}>;

export type AnchorRestoreTag = -1 | 1 | 2 | 3;

export type ReadonlyCommitAnchor =
  | ReadonlyAnchor<Path>
  | ReadonlyAnchor<Point>
  | ReadonlyAnchor<Range>;

type AnchorHistoryListener = Readonly<{
  capture: (
    data: Int32Array,
    offset: number,
    id: number,
    rootIndex: number,
    before: DocumentIndex,
    after: DocumentIndex,
    memoize: <T>(
      phase: 'after' | 'before',
      nodeKey: NodeKey | null,
      path: readonly number[],
      pointOffset: number,
      read: () => T
    ) => T
  ) => boolean;
  restore: (
    data: Int32Array,
    offset: number,
    target: AnchorHistoryRecoveryTarget,
    value: EditorDocumentValue,
    memoize: <T>(position: number, tag: AnchorRestoreTag, read: () => T) => T
  ) => boolean;
}>;

export type AnchorStateListener = {
  begin: () => void;
  change: (context: AnchorChangeContext) => void;
  changedSinceBegin: () => boolean;
  commit: (value?: EditorDocumentValue, commit?: EditorCommit) => void;
  discard: (value: EditorDocumentValue) => void;
  fallback: () => boolean;
  handle: () => ReadonlyCommitAnchor;
  history?: AnchorHistoryListener;
  move?: AnchorMoveListener;
  nodeKeys: () => readonly NodeKey[];
  onDiscard?: () => void;
  onPromote?: (runtimeId: number, committedValue: EditorDocumentValue) => void;
  prepareCommit: () => () => void;
  root: string;
  snapshotState?: () => () => void;
};

export type AnchorPlace = Readonly<
  Record<'backward' | 'forward', readonly [position: number, assoc: -1 | 1]>
>;

type AnchorMoveListener = Readonly<{
  place: (
    ...args: [DocumentIndex, EditorDocumentValue, ...AnchorPlace[]]
  ) => boolean;
  span: (
    ...args: [DocumentIndex, EditorDocumentValue]
  ) => readonly number[] | null;
}>;

type AnchorPlacement = (
  context: AnchorChangeContext,
  place: (listener: AnchorStateListener, ...ends: AnchorPlace[]) => void
) => void;

export type AnchorChangeContext = Readonly<{
  after: EditorDocumentValue;
  before: EditorDocumentValue;
  change: DocumentChange;
  afterRoot: (root: string) => DocumentIndex;
  beforeRoot: (root: string) => DocumentIndex;
  memoize: <T>(key: string, read: () => T) => T;
  replace: boolean;
  /**
   * Whether the runtime's node key paths describe `after`. A recorder's
   * rewrite of a draft leaves them on the draft it rewrote, so anchors map
   * by position.
   */
  runtimePaths: boolean;
}>;

export type AnchorStateWork = Readonly<{
  phase: 'begin' | 'change' | 'commit' | 'discard';
  recoveryBytes?: number;
  recoveryEntries?: number;
  visitedAnchors: number;
}>;

type ActiveAnchorState = {
  activeTransaction: Set<AnchorStateListener> | null;
  fallbackListeners: Map<string, Set<AnchorStateListener>>;
  indexes: Map<string, DocumentIndex>;
  historyListeners: number;
  listenerNodeKeys: Map<AnchorStateListener, readonly NodeKey[]>;
  listeners: Set<AnchorStateListener>;
  listenersByNodeKey: Map<NodeKey, Set<AnchorStateListener>>;
  listenersByRuntimeId: Map<number, AnchorStateListener>;
  listenersByRoot: Map<string, Set<AnchorStateListener>>;
  runtimeIds: Map<AnchorStateListener, number>;
  transactionBeforeValue: EditorDocumentValue | null;
  value: EditorDocumentValue;
};

const ACTIVE_ANCHORS = new WeakMap<object, ActiveAnchorState>();
export type AnchorScope = {
  kind: 'draft' | 'prepared' | 'published';
  requestedRuntimeIds?: WeakMap<AnchorStateListener, number>;
  state: ActiveAnchorState;
};
export type AnchorScopeExit = (() => void) & {
  takeSurviving: () => AnchorScope | undefined;
};

export const NOOP_ANCHOR_SCOPE_EXIT: AnchorScopeExit = Object.assign(() => {}, {
  takeSurviving: () => undefined,
});
const ANCHOR_SCOPES = new WeakMap<object, AnchorScope[]>();
const ANCHOR_STATE_WORK_OBSERVERS = new WeakMap<
  Editor,
  (work: AnchorStateWork) => void
>();
const COHERENT_ANCHOR_WORK = new WeakMap<Editor, AnchorStateWork[]>();
const ANCHOR_RUNTIME_ID = new WeakMap<Editor, number>();
const ANCHOR_TRANSACTION_CEILING = new WeakMap<Editor, number>();
const COMMIT_ANCHOR_HISTORY = new WeakMap<EditorCommit, AnchorHistoryCapture>();
const COMMIT_WRITTEN_ANCHORS = new WeakMap<
  EditorCommitChanged,
  readonly ReadonlyCommitAnchor[]
>();
const PENDING_WRITTEN_ANCHORS = new WeakMap<
  EditorCommitChanged,
  Readonly<{
    state: ActiveAnchorState;
    written: ReadonlySet<AnchorStateListener>;
  }>
>();
const NO_ANCHORS: readonly ReadonlyCommitAnchor[] = Object.freeze([]);
const STAGED_ANCHOR_PLACEMENTS = new WeakMap<object, AnchorPlacement>();
const STAGED_ANCHOR_HISTORY = new WeakMap<
  Editor,
  Readonly<{
    recovery: AnchorHistoryRecovery | null;
    target: AnchorHistoryRecoveryTarget;
  }>
>();

/** @internal */
export const observeAnchorStateWork = (
  editor: Editor,
  observer: (work: AnchorStateWork) => void
) => {
  ANCHOR_STATE_WORK_OBSERVERS.set(editor, observer);
  setEditorTxInterestBit(editor, TX_INTEREST.ANCHORS, true);

  return () => {
    if (ANCHOR_STATE_WORK_OBSERVERS.get(editor) === observer) {
      ANCHOR_STATE_WORK_OBSERVERS.delete(editor);
      if (
        !ACTIVE_ANCHORS.has(editor) &&
        !(ANCHOR_SCOPES.get(editor)?.length ?? 0)
      ) {
        setEditorTxInterestBit(editor, TX_INTEREST.ANCHORS, false);
      }
    }
  };
};

const recordAnchorStateWork = (
  editor: Editor,
  phase: AnchorStateWork['phase'],
  visitedAnchors: number,
  recoveryEntries = 0,
  recoveryBytes = 0
) => {
  const work = {
    phase,
    recoveryBytes,
    recoveryEntries,
    visitedAnchors,
  };
  const queued = COHERENT_ANCHOR_WORK.get(editor);

  if (queued) queued.push(work);
  else ANCHOR_STATE_WORK_OBSERVERS.get(editor)?.(work);
};

const getActiveAnchorState = (editor: object) =>
  ANCHOR_SCOPES.get(editor)?.at(-1)?.state ?? ACTIVE_ANCHORS.get(editor);

const createActiveAnchorState = (
  value: EditorDocumentValue,
  indexes = new Map<string, DocumentIndex>()
): ActiveAnchorState => ({
  activeTransaction: null,
  fallbackListeners: new Map(),
  historyListeners: 0,
  indexes,
  listenerNodeKeys: new Map(),
  listeners: new Set(),
  listenersByNodeKey: new Map(),
  listenersByRuntimeId: new Map(),
  listenersByRoot: new Map(),
  runtimeIds: new Map(),
  transactionBeforeValue: null,
  value,
});

const addToIndex = <TKey>(
  index: Map<TKey, Set<AnchorStateListener>>,
  key: TKey,
  listener: AnchorStateListener
) => {
  const listeners = index.get(key) ?? new Set<AnchorStateListener>();

  listeners.add(listener);
  index.set(key, listeners);
};

const removeFromIndex = <TKey>(
  index: Map<TKey, Set<AnchorStateListener>>,
  key: TKey,
  listener: AnchorStateListener
) => {
  const listeners = index.get(key);

  listeners?.delete(listener);
  if (listeners?.size === 0) index.delete(key);
};

const unindexAnchorListener = (
  state: ActiveAnchorState,
  listener: AnchorStateListener
) => {
  for (const nodeKey of state.listenerNodeKeys.get(listener) ?? []) {
    removeFromIndex(state.listenersByNodeKey, nodeKey, listener);
  }
  state.listenerNodeKeys.delete(listener);
  removeFromIndex(state.fallbackListeners, listener.root, listener);
};

const indexAnchorListener = (
  state: ActiveAnchorState,
  listener: AnchorStateListener
) => {
  const nodeKeys = Object.freeze([...new Set(listener.nodeKeys())]);
  const previousNodeKeys = state.listenerNodeKeys.get(listener);
  const fallback = nodeKeys.length === 0 && listener.fallback();
  const previousFallback =
    state.fallbackListeners.get(listener.root)?.has(listener) ?? false;

  if (
    previousNodeKeys?.length === nodeKeys.length &&
    previousNodeKeys.every((nodeKey, index) => nodeKey === nodeKeys[index]) &&
    previousFallback === fallback
  ) {
    PREPARING_ANCHOR_STATES.get(state)?.indexes.delete(listener);
    return;
  }

  const preparing = PREPARING_ANCHOR_STATES.get(state);

  if (preparing) {
    preparing.indexes.set(listener, { fallback, nodeKeys });
    return;
  }
  applyPreparedAnchorIndex(state, listener, nodeKeys, fallback);
};

const applyPreparedAnchorIndex = (
  state: ActiveAnchorState,
  listener: AnchorStateListener,
  nodeKeys: readonly NodeKey[],
  fallback: boolean
) => {
  unindexAnchorListener(state, listener);
  state.listenerNodeKeys.set(listener, nodeKeys);
  for (const nodeKey of nodeKeys) {
    addToIndex(state.listenersByNodeKey, nodeKey, listener);
  }
  if (fallback) {
    addToIndex(state.fallbackListeners, listener.root, listener);
  }
};

const addAnchorListener = (
  state: ActiveAnchorState,
  listener: AnchorStateListener,
  runtimeId?: number,
  preparedIndex?: { fallback: boolean; nodeKeys: readonly NodeKey[] }
) => {
  state.listeners.add(listener);
  if (listener.history) state.historyListeners += 1;
  addToIndex(state.listenersByRoot, listener.root, listener);
  if (runtimeId !== undefined) {
    state.listenersByRuntimeId.set(runtimeId, listener);
    state.runtimeIds.set(listener, runtimeId);
  }
  if (preparedIndex) {
    applyPreparedAnchorIndex(
      state,
      listener,
      preparedIndex.nodeKeys,
      preparedIndex.fallback
    );
  } else indexAnchorListener(state, listener);
};

const removeAnchorListener = (
  state: ActiveAnchorState,
  listener: AnchorStateListener
) => {
  if (!state.listeners.has(listener)) return;
  state.activeTransaction?.delete(listener);
  state.listeners.delete(listener);
  if (listener.history) state.historyListeners -= 1;
  removeFromIndex(state.listenersByRoot, listener.root, listener);
  const runtimeId = state.runtimeIds.get(listener);

  if (runtimeId !== undefined) {
    state.listenersByRuntimeId.delete(runtimeId);
    state.runtimeIds.delete(listener);
  }
  unindexAnchorListener(state, listener);
};

/** Temporarily hide every draft anchor scope from an ambient editor read. */
export const suspendAnchorScopes = (editor: Editor) => {
  const scopes = ANCHOR_SCOPES.get(editor);

  if (!scopes || scopes.length === 0) return () => {};

  ANCHOR_SCOPES.delete(editor);

  return () => {
    if ((ANCHOR_SCOPES.get(editor)?.length ?? 0) > 0) {
      throw new Error(
        'Draft anchor scopes leaked from an ambient editor read.'
      );
    }

    ANCHOR_SCOPES.set(editor, scopes);
  };
};

const pushAnchorScope = (editor: Editor, scope: AnchorScope) => {
  const scopes = ANCHOR_SCOPES.get(editor) ?? [];

  scopes.push(scope);
  ANCHOR_SCOPES.set(editor, scopes);

  return () => {
    if (scopes.at(-1) !== scope) {
      throw new Error('Anchor scopes must close in stack order.');
    }

    scopes.pop();
    if (scopes.length === 0) ANCHOR_SCOPES.delete(editor);
  };
};

/** Isolate live anchors created while building a non-publishing transaction. */
export const enterAnchorScope = (
  editor: Editor,
  value: EditorDocumentValue
): AnchorScopeExit => {
  const scope: AnchorScope = {
    kind: 'draft',
    state: createActiveAnchorState(value),
  };
  const exit = pushAnchorScope(editor, scope);
  const discard = () => {
    exit();
    for (const listener of [...scope.state.listeners]) {
      listener.onDiscard?.();
    }
  };

  return Object.assign(discard, {
    takeSurviving() {
      exit();

      return scope.state.listeners.size > 0 ? scope : undefined;
    },
  });
};

export const rebuildUnderAnchors = (
  editor: Editor,
  from: EditorDocumentValue,
  rebuild: () => void
) => {
  const held = getActiveAnchorState(editor);
  const rebuilt = createActiveAnchorState(from);
  const close = pushAnchorScope(editor, { kind: 'draft', state: rebuilt });

  try {
    rebuild();
  } finally {
    close();
  }
  if (held) {
    Object.assign(held, { indexes: rebuilt.indexes, value: rebuilt.value });
  }
};

export const hasScopedAnchorListeners = (editor: object) =>
  (getActiveAnchorState(editor)?.listeners.size ?? 0) > 0;

export const getAnchorStateValue = (editor: Editor) =>
  getActiveAnchorState(editor)?.value;

export const getPublishedAnchorValue = (editor: Editor) =>
  ACTIVE_ANCHORS.get(editor)?.value;

export const readCommitAnchors = (changed: EditorCommitChanged) => {
  const frozen = COMMIT_WRITTEN_ANCHORS.get(changed);

  if (frozen) return frozen;

  const pending = PENDING_WRITTEN_ANCHORS.get(changed);

  if (!pending) return NO_ANCHORS;

  return Object.freeze(
    [...pending.written]
      .filter((listener) => pending.state.listeners.has(listener))
      .map((listener) => listener.handle())
  );
};

const indexRoot = (
  value: EditorDocumentValue,
  indexes: Map<string, DocumentIndex>,
  root: string
) => {
  let index = indexes.get(root);

  if (!index) {
    index = valueRootIndex(value, root);
    indexes.set(root, index);
  }

  return index;
};

const createAnchorChangeContext = (
  before: EditorDocumentValue,
  after: EditorDocumentValue,
  change: DocumentChange,
  beforeIndexes: Map<string, DocumentIndex>,
  afterIndexes: Map<string, DocumentIndex>,
  replace: boolean,
  runtimePaths: boolean
): AnchorChangeContext => {
  const memo = new Map<string, unknown>();

  return {
    after,
    afterRoot: (root) => indexRoot(after, afterIndexes, root),
    before,
    beforeRoot: (root) => indexRoot(before, beforeIndexes, root),
    change,
    memoize: <T>(key: string, read: () => T) => {
      if (memo.has(key)) return memo.get(key) as T;
      const value = read();

      memo.set(key, value);
      return value;
    },
    replace,
    runtimePaths,
  };
};

export const getAnchorRootIndex = (
  editor: Editor,
  value: EditorDocumentValue,
  root: string
) => {
  const state = getActiveAnchorState(editor);

  return state?.value === value
    ? indexRoot(value, state.indexes, root)
    : valueRootIndex(value, root);
};

const hasDocumentRoot = (value: EditorDocumentValue, root: string) =>
  root === 'main' || Object.hasOwn(value.roots ?? {}, root);

const recoveryKind = (flags: number) => flags & RECOVERY_KIND_MASK;

const recoveryPathMode = (flags: number) =>
  (flags & RECOVERY_PATH_MODE_MASK) >> RECOVERY_PATH_MODE_SHIFT;

const recoveryAssociation = (flags: number) =>
  (flags & RECOVERY_ASSOCIATION_MASK) >> RECOVERY_ASSOCIATION_SHIFT;

const recoverySide = (flags: number, bit: number): -1 | 1 =>
  (flags & bit) === 0 ? -1 : 1;

const withRecoverySide = (flags: number, bit: number, side: -1 | 1) =>
  side === 1 ? flags | bit : flags & ~bit;

const createAnchorHistoryRecovery = (
  roots: readonly string[],
  values: ArrayLike<number>
): AnchorHistoryRecovery | null =>
  values.length === 0
    ? null
    : Object.freeze({
        data: values instanceof Int32Array ? values : new Int32Array(values),
        roots: Object.freeze([...roots]),
      });

type TargetNodeEntry = Readonly<{
  contentFrom: number;
  from: number;
  kind: 'element' | 'text';
  path: readonly number[];
}>;

const mapPointThroughV4ForRecovery = (
  before: EditorDocumentValue,
  source: DocumentIndex,
  target: DocumentIndex,
  targetById: ReadonlyMap<string, TargetNodeEntry>,
  steps: readonly V4Step[],
  root: string,
  sourcePoint: JsonPoint,
  association: -1 | 1
): number | null => {
  const located = locateV4StreamPointInIndex(source, root, sourcePoint);

  if (!located) return null;

  const mapped = mapV4StreamPoint(
    steps,
    located,
    {
      insertAssociation: association,
      splitAssociation: association,
    },
    before
  );

  if (!mapped || (mapped.root ?? root) !== root) return null;

  const destEntry = targetById.get(mapped.id);

  if (!destEntry) return null;

  const destHost = target.node(destEntry.path);

  if (!isElementNode(destHost)) return null;

  const resolved = resolveStreamOffsetInHost(
    destHost,
    destEntry.path,
    mapped.offset
  );

  return resolved ? target.positionAt(resolved) : null;
};

const mapRecoveryPosition = (
  change: DocumentChange,
  position: number,
  association: -1 | 1,
  root: string,
  before?: EditorDocumentValue,
  source?: DocumentIndex,
  target?: DocumentIndex,
  targetNodes?: ReadonlyMap<JsonNode, TargetNodeEntry>,
  targetById?: ReadonlyMap<string, TargetNodeEntry>
) => {
  if (position === RECOVERY_NULL_POSITION) return null;
  const options = {
    association:
      association === -1 ? ('backward' as const) : ('forward' as const),
    ...(root === 'main' ? {} : { root }),
  };
  const tracked = change.mapPosition(position, {
    ...options,
    track: 'around',
  });

  if (tracked !== null) return tracked;
  const sourcePoint = source?.pointAt(position, association);
  const targetEntry =
    source && sourcePoint
      ? targetNodes?.get(source.node(sourcePoint.path))
      : undefined;

  if (sourcePoint && targetEntry?.kind === 'text') {
    return targetEntry.contentFrom + sourcePoint.offset;
  }

  if (before && source && target && sourcePoint && targetById) {
    const steps = getV4Steps(change);

    if (steps && steps.length > 0) {
      const mappedById = mapPointThroughV4ForRecovery(
        before,
        source,
        target,
        targetById,
        steps,
        root,
        sourcePoint,
        association
      );

      if (mappedById !== null) return mappedById;
    }
  }

  return change.mapPosition(position, options);
};

export const mapAnchorHistoryRecovery = (
  recovery: AnchorHistoryRecovery | null,
  target: AnchorHistoryRecoveryTarget,
  {
    after,
    before,
    change,
  }: Readonly<{
    after: EditorDocumentValue;
    before: EditorDocumentValue;
    change: DocumentChange;
  }>
): AnchorHistoryRecovery | null => {
  if (!recovery || change.empty) return recovery;

  const values = new Int32Array(recovery.data);
  const sourceDocuments = new Map<string, DocumentIndex>();
  const targetDocuments = new Map<string, DocumentIndex>();
  const targetNodes = new Map<string, Map<JsonNode, TargetNodeEntry>>();
  const targetIds = new Map<string, Map<string, TargetNodeEntry>>();
  const mappedPoints = new Map<
    string,
    Readonly<{
      backward: Map<number, number | null>;
      forward: Map<number, number | null>;
    }>
  >();
  const sourceDocument = (root: string) => {
    let document = sourceDocuments.get(root);

    if (!document) {
      document = valueRootIndex(before, root);
      sourceDocuments.set(root, document);
    }

    return document;
  };
  const targetDocument = (root: string) => {
    let document = targetDocuments.get(root);

    if (!document) {
      document = valueRootIndex(after, root);
      targetDocuments.set(root, document);
    }

    return document;
  };
  const ensureTargetIndexes = (root: string) => {
    let index = targetNodes.get(root);
    let byId = targetIds.get(root);

    if (!index || !byId) {
      const document = targetDocument(root);

      index = new Map();
      byId = new Map();
      for (const entry of document.nodeRangesTouching(0, document.length)) {
        const node = document.node(entry.path);

        index.set(node, entry);
        if (
          isElementNode(node) &&
          typeof node.id === 'string' &&
          node.id.length > 0
        ) {
          byId.set(node.id, entry);
        }
      }
      targetNodes.set(root, index);
      targetIds.set(root, byId);
    }

    return { byId, index };
  };
  const targetNodeIndex = (root: string) => ensureTargetIndexes(root).index;
  const targetIdIndex = (root: string) => ensureTargetIndexes(root).byId;
  const lookupTargetEntry = (root: string, node: JsonNode) => {
    const { byId, index } = ensureTargetIndexes(root);

    return (
      index.get(node) ??
      (isElementNode(node) && typeof node.id === 'string' && node.id.length > 0
        ? byId.get(node.id)
        : undefined)
    );
  };
  const mapPointPosition = (
    root: string,
    position: number,
    association: -1 | 1
  ) => {
    let rootPoints = mappedPoints.get(root);

    if (!rootPoints) {
      rootPoints = { backward: new Map(), forward: new Map() };
      mappedPoints.set(root, rootPoints);
    }
    const points =
      association === -1 ? rootPoints.backward : rootPoints.forward;

    if (points.has(position)) return points.get(position) ?? null;
    const mapped = mapRecoveryPosition(
      change,
      position,
      association,
      root,
      before,
      sourceDocument(root),
      targetDocument(root),
      targetNodeIndex(root),
      targetIdIndex(root)
    );

    points.set(position, mapped);

    return mapped;
  };
  const pathByIdentity = (
    root: string,
    mode: number,
    position: number,
    association: -1 | 1
  ) => {
    const source = sourceDocument(root);
    const sourceEntry =
      mode === RECOVERY_PATH_MODE_NODE ? source.nodeStartingAt(position) : null;
    const sourceBoundary =
      mode === RECOVERY_PATH_MODE_BOUNDARY
        ? source.childBoundaryAt(position)
        : null;
    const movedEntry = sourceEntry
      ? lookupTargetEntry(root, source.node(sourceEntry.path))
      : sourceBoundary && sourceBoundary.parentPath.length > 0
        ? lookupTargetEntry(root, source.node(sourceBoundary.parentPath))
        : null;
    let movedPosition =
      sourceEntry && movedEntry
        ? movedEntry.from
        : sourceBoundary && movedEntry
          ? targetDocument(root).childPosition(
              movedEntry.path,
              sourceBoundary.index
            )
          : null;

    if (
      movedPosition === null &&
      sourceEntry &&
      sourceEntry.kind === 'text' &&
      sourceEntry.path.length >= 2
    ) {
      const parentPath = sourceEntry.path.slice(0, -1);
      const leafIndex = sourceEntry.path.at(-1) ?? 0;
      const movedParent = lookupTargetEntry(root, source.node(parentPath));

      if (movedParent) {
        const destParent = targetDocument(root).node(movedParent.path);

        if (
          isElementNode(destParent) &&
          leafIndex < destParent.children.length
        ) {
          movedPosition = targetDocument(root).nodeRange([
            ...movedParent.path,
            leafIndex,
          ]).from;
        }
      }
    }

    return (
      movedPosition ?? mapRecoveryPosition(change, position, association, root)
    );
  };
  const firstPosition =
    target === 'before' ? RECOVERY_BEFORE_A : RECOVERY_AFTER_A;
  const secondPosition =
    target === 'before' ? RECOVERY_BEFORE_B : RECOVERY_AFTER_B;
  const firstSideBit =
    target === 'before' ? RECOVERY_BEFORE_A_FORWARD : RECOVERY_AFTER_A_FORWARD;
  const secondSideBit =
    target === 'before' ? RECOVERY_BEFORE_B_FORWARD : RECOVERY_AFTER_B_FORWARD;

  for (let offset = 0; offset < values.length; offset += RECOVERY_RECORD_SIZE) {
    let flags = values[offset + RECOVERY_FLAGS];
    const root = recovery.roots[values[offset + RECOVERY_ROOT]];

    if (!root) throw new Error('Invalid anchor recovery root.');

    const first = values[offset + firstPosition];
    const second = values[offset + secondPosition];
    const kind = recoveryKind(flags);

    if (kind === RECOVERY_KIND_PATH) {
      if (recoveryPathMode(flags) === RECOVERY_PATH_MODE_ROOT) {
        values[offset + firstPosition] = hasDocumentRoot(after, root)
          ? 0
          : RECOVERY_NULL_POSITION;
        continue;
      }
      if (first === RECOVERY_NULL_POSITION || !hasDocumentRoot(after, root)) {
        values[offset + firstPosition] = RECOVERY_NULL_POSITION;
        continue;
      }

      const association =
        recoveryAssociation(flags) === RECOVERY_ASSOCIATION_BACKWARD ? -1 : 1;
      const mode = recoveryPathMode(flags);
      const mapped = pathByIdentity(root, mode, first, association);
      const valid =
        mapped !== null &&
        (mode === RECOVERY_PATH_MODE_NODE
          ? targetDocument(root).nodeStartingAt(mapped) !== null
          : targetDocument(root).childBoundaryAt(mapped) !== null);

      values[offset + firstPosition] = valid ? mapped : RECOVERY_NULL_POSITION;
      continue;
    }

    if (
      first === RECOVERY_NULL_POSITION ||
      (kind === RECOVERY_KIND_RANGE && second === RECOVERY_NULL_POSITION) ||
      !hasDocumentRoot(after, root)
    ) {
      values[offset + firstPosition] = RECOVERY_NULL_POSITION;
      values[offset + secondPosition] = RECOVERY_NULL_POSITION;
      continue;
    }

    let associations: ReadonlyArray<-1 | 1>;

    if (kind === RECOVERY_KIND_POINT) {
      associations = [
        recoveryAssociation(flags) === RECOVERY_ASSOCIATION_BACKWARD ? -1 : 1,
      ];
    } else {
      const source = sourceDocument(root);
      const anchor = source.pointAt(first, recoverySide(flags, firstSideBit));
      const focus = source.pointAt(second, recoverySide(flags, secondSideBit));

      if (!anchor || !focus) {
        values[offset + firstPosition] = RECOVERY_NULL_POSITION;
        values[offset + secondPosition] = RECOVERY_NULL_POSITION;
        continue;
      }

      const direction = PointApi.equals(anchor, focus)
        ? 'collapsed'
        : PointApi.isBefore(anchor, focus)
          ? 'forward'
          : 'backward';
      const association = recoveryAssociation(flags);

      associations = getRangeEndpointAssociations(
        direction,
        association === RECOVERY_ASSOCIATION_BACKWARD
          ? 'backward'
          : association === RECOVERY_ASSOCIATION_FORWARD
            ? 'forward'
            : association === RECOVERY_ASSOCIATION_INWARD
              ? 'inward'
              : 'outward'
      );
    }

    const replacement =
      kind === RECOVERY_KIND_RANGE
        ? mapDocumentRangeReplacement(
            change,
            root,
            first,
            second,
            associations as readonly [-1 | 1, -1 | 1]
          )
        : null;
    const mappedFirst =
      replacement?.[0] ?? mapPointPosition(root, first, associations[0]);
    const mappedSecond =
      kind === RECOVERY_KIND_RANGE
        ? (replacement?.[1] ?? mapPointPosition(root, second, associations[1]))
        : null;
    const firstPoint =
      mappedFirst === null
        ? null
        : targetDocument(root).pointAt(mappedFirst, associations[0]);
    const secondPoint =
      kind === RECOVERY_KIND_RANGE && mappedSecond !== null
        ? targetDocument(root).pointAt(mappedSecond, associations[1])
        : null;

    if (
      mappedFirst === null ||
      !firstPoint ||
      (kind === RECOVERY_KIND_RANGE && (mappedSecond === null || !secondPoint))
    ) {
      values[offset + firstPosition] = RECOVERY_NULL_POSITION;
      values[offset + secondPosition] = RECOVERY_NULL_POSITION;
      continue;
    }

    values[offset + firstPosition] = mappedFirst;
    flags = withRecoverySide(flags, firstSideBit, associations[0]);
    if (kind === RECOVERY_KIND_RANGE) {
      if (mappedSecond === null) {
        throw new Error('Expected mapped range recovery endpoint.');
      }
      values[offset + secondPosition] = mappedSecond;
      flags = withRecoverySide(flags, secondSideBit, associations[1]);
    }
    values[offset + RECOVERY_FLAGS] = flags;
  }

  return Object.freeze({
    data: values,
    roots: recovery.roots,
  });
};

/** Merge the earliest before side with the latest after side by runtime ID. */
export const mergeAnchorHistoryRecovery = (
  previous: AnchorHistoryRecovery | null,
  current: AnchorHistoryRecovery | null,
  anchorCeiling: number
): AnchorHistoryRecovery | null => {
  if (!previous && !current) return null;

  const previousById = new Map<number, number>();
  const currentById = new Map<number, number>();

  for (
    let offset = 0;
    offset < (previous?.data.length ?? 0);
    offset += RECOVERY_RECORD_SIZE
  ) {
    if (!previous) break;
    previousById.set(previous.data[offset + RECOVERY_ID], offset);
  }
  for (
    let offset = 0;
    offset < (current?.data.length ?? 0);
    offset += RECOVERY_RECORD_SIZE
  ) {
    if (!current) break;
    const id = current.data[offset + RECOVERY_ID];

    if (id <= anchorCeiling || previousById.has(id)) {
      currentById.set(id, offset);
    }
  }

  const ids = [
    ...new Set([...previousById.keys(), ...currentById.keys()]),
  ].sort((left, right) => left - right);
  const roots: string[] = [];
  const rootIndexes = new Map<string, number>();
  const data: number[] = [];
  const appendRoot = (root: string) => {
    const found = rootIndexes.get(root);

    if (found !== undefined) return found;
    const index = roots.length;

    roots.push(root);
    rootIndexes.set(root, index);

    return index;
  };

  for (const id of ids) {
    const previousOffset = previousById.get(id);
    const currentOffset = currentById.get(id);
    const beforePacket = previousOffset === undefined ? current : previous;
    const afterPacket = currentOffset === undefined ? previous : current;
    const beforeOffset = previousOffset ?? currentOffset;
    const afterOffset = currentOffset ?? previousOffset;

    if (
      !beforePacket ||
      !afterPacket ||
      beforeOffset === undefined ||
      afterOffset === undefined
    ) {
      throw new Error('Cannot merge incomplete anchor recovery records.');
    }
    const beforeFlags = beforePacket.data[beforeOffset + RECOVERY_FLAGS];
    const afterFlags = afterPacket.data[afterOffset + RECOVERY_FLAGS];
    const beforeRoot =
      beforePacket.roots[beforePacket.data[beforeOffset + RECOVERY_ROOT]];
    const afterRoot =
      afterPacket.roots[afterPacket.data[afterOffset + RECOVERY_ROOT]];

    if (!beforeRoot || beforeRoot !== afterRoot) {
      throw new Error('Cannot merge incompatible anchor recovery roots.');
    }
    const staticMask = ~(
      RECOVERY_BEFORE_A_FORWARD |
      RECOVERY_BEFORE_B_FORWARD |
      RECOVERY_AFTER_A_FORWARD |
      RECOVERY_AFTER_B_FORWARD
    );

    if ((beforeFlags & staticMask) !== (afterFlags & staticMask)) {
      throw new Error('Cannot merge incompatible anchor recovery records.');
    }

    data.push(
      id,
      appendRoot(beforeRoot),
      (beforeFlags & ~(RECOVERY_AFTER_A_FORWARD | RECOVERY_AFTER_B_FORWARD)) |
        (afterFlags & (RECOVERY_AFTER_A_FORWARD | RECOVERY_AFTER_B_FORWARD)),
      beforePacket.data[beforeOffset + RECOVERY_BEFORE_A],
      beforePacket.data[beforeOffset + RECOVERY_BEFORE_B],
      afterPacket.data[afterOffset + RECOVERY_AFTER_A],
      afterPacket.data[afterOffset + RECOVERY_AFTER_B]
    );
  }

  return createAnchorHistoryRecovery(roots, data);
};

export const hasAnchorHistoryRecovery = (commit: EditorCommit) =>
  Boolean(COMMIT_ANCHOR_HISTORY.get(commit)?.recovery);

export const consumeAnchorHistoryCapture = (commit: EditorCommit) => {
  const capture = COMMIT_ANCHOR_HISTORY.get(commit);

  COMMIT_ANCHOR_HISTORY.delete(commit);

  return capture;
};

export const stageAnchorHistoryRecovery = (
  editor: Editor,
  recovery: AnchorHistoryRecovery | null,
  target: AnchorHistoryRecoveryTarget
) => {
  STAGED_ANCHOR_HISTORY.set(editor, { recovery, target });
};

const applyAnchorChange = (
  state: ActiveAnchorState,
  change: DocumentChange,
  indexedAfter?: ReadonlyMap<string, DocumentIndex>
) => {
  const before = state.value;
  const beforeIndexes = new Map(state.indexes);
  const afterIndexes = new Map(beforeIndexes);
  let main: DocumentIndex | undefined;
  let roots: Record<string, EditorDocumentValue['children']> | undefined;
  let rootsChanged = false;
  const ensureMutableRoots = () => {
    if (!rootsChanged) {
      rootsChanged = true;
      roots = before.roots
        ? (copyRoots({}, before.roots) as Record<
            string,
            EditorDocumentValue['children']
          >)
        : {};
    } else {
      roots ??= {};
    }

    return roots;
  };

  for (const [root, rootChange] of getInternalDocumentChangeEntries(change)) {
    const next =
      indexedAfter?.get(root) ??
      rootChange.apply(indexRoot(before, beforeIndexes, root));

    afterIndexes.set(root, next);

    if (root === 'main') {
      main = next;
    } else {
      setLazyRoot(ensureMutableRoots(), root, next);
    }
  }

  for (const root of change.createRoots) {
    const targetRoots = ensureMutableRoots();
    const index =
      indexedAfter?.get(root) ??
      DocumentIndex.fromValue(readNamedRootChildren(targetRoots, root) ?? []);

    targetRoots[root] = index.value as EditorDocumentValue['children'];
    afterIndexes.set(root, index);
  }

  for (const root of change.deleteRoots) {
    if (rootsChanged ? roots : before.roots) {
      delete ensureMutableRoots()[root];
    }
    afterIndexes.delete(root);
  }

  if (rootsChanged && roots && !hasRootNames(roots)) {
    roots = undefined;
  }

  const fields: Readonly<Record<string, unknown>> = before;
  const next = copyFields({}, fields, ['records', 'roots']);

  if (main) setLazyRoot(next, 'children', main);
  if (rootsChanged) {
    if (roots) next.roots = Object.freeze(roots);
  } else if (before.roots !== undefined && hasRootNames(before.roots)) {
    next.roots = Object.isFrozen(before.roots)
      ? before.roots
      : Object.freeze(copyRoots({}, before.roots));
  }

  const after = withValueRecords(
    Object.freeze(next),
    getValueRecords(before)
  ) as EditorDocumentValue;

  return { after, afterIndexes, before, beforeIndexes };
};

const allocateAnchorRuntimeId = (
  editor: Editor,
  state: ActiveAnchorState,
  reused?: number
) =>
  reused !== undefined &&
  reused <= (ANCHOR_RUNTIME_ID.get(editor) ?? 0) &&
  ![state, ACTIVE_ANCHORS.get(editor)].some((held) =>
    held?.listenersByRuntimeId.has(reused)
  )
    ? reused
    : (() => {
        const id = (ANCHOR_RUNTIME_ID.get(editor) ?? 0) + 1;

        if (id > 0x7f_ff_ff_ff) {
          throw new Error('Anchor runtime identity space is exhausted.');
        }
        ANCHOR_RUNTIME_ID.set(editor, id);

        return id;
      })();

export const promoteDraftAnchorScope = (
  editor: Editor,
  draftScope: AnchorScope,
  committedValue: EditorDocumentValue,
  committedIndexes?: Map<string, DocumentIndex>,
  targetState?: ActiveAnchorState
) => {
  if (draftScope.kind !== 'draft' || draftScope.state.listeners.size === 0) {
    return;
  }

  const publishedState =
    targetState ??
    ACTIVE_ANCHORS.get(editor) ??
    createActiveAnchorState(
      committedValue,
      committedIndexes ? new Map(committedIndexes) : new Map()
    );
  const listeners = [...draftScope.state.listeners];

  for (const listener of listeners) {
    const reused = draftScope.requestedRuntimeIds?.get(listener);
    const runtimeId = allocateAnchorRuntimeId(editor, publishedState, reused);

    listener.onPromote?.(runtimeId, publishedState.value);
    addAnchorListener(publishedState, listener, runtimeId);
  }
  draftScope.state = publishedState;
  draftScope.kind = 'published';
  if (publishedState.listeners.size > 0) {
    ACTIVE_ANCHORS.set(editor, publishedState);
    setEditorTxInterestBit(editor, TX_INTEREST.ANCHORS, true);
  }
};

export const subscribeAnchorState = (
  editor: Editor,
  listener: AnchorStateListener,
  getInitialValue: () => EditorDocumentValue,
  reused?: number
) => {
  const scoped = ANCHOR_SCOPES.get(editor)?.at(-1);
  const state =
    scoped?.state ??
    ACTIVE_ANCHORS.get(editor) ??
    createActiveAnchorState(getInitialValue());
  const runtimeId =
    scoped?.kind === 'draft'
      ? undefined
      : allocateAnchorRuntimeId(editor, state, reused);

  if (scoped?.kind === 'draft' && reused !== undefined) {
    scoped.requestedRuntimeIds ??= new WeakMap();
    scoped.requestedRuntimeIds.set(listener, reused);
  }

  addAnchorListener(state, listener, runtimeId);
  if (!scoped) ACTIVE_ANCHORS.set(editor, state);
  setEditorTxInterestBit(editor, TX_INTEREST.ANCHORS, true);
  const subscription = scoped ?? { kind: 'published' as const, state };

  return {
    runtimeId,
    isShadowed() {
      return (
        subscription.kind === 'published' &&
        (ANCHOR_SCOPES.get(editor)?.length ?? 0) > 0
      );
    },
    unsubscribe() {
      removeAnchorListener(subscription.state, listener);

      if (
        subscription.kind === 'published' &&
        subscription.state.listeners.size === 0
      ) {
        ACTIVE_ANCHORS.delete(editor);
        if (
          !(ANCHOR_SCOPES.get(editor)?.length ?? 0) &&
          !ANCHOR_STATE_WORK_OBSERVERS.has(editor)
        ) {
          setEditorTxInterestBit(editor, TX_INTEREST.ANCHORS, false);
        }
      }
    },
    value: state.value,
  };
};

const freezeCommitAnchors = (
  changed: EditorCommitChanged,
  state: ActiveAnchorState,
  written: ReadonlySet<AnchorStateListener>
) => {
  PENDING_WRITTEN_ANCHORS.delete(changed);
  COMMIT_WRITTEN_ANCHORS.set(
    changed,
    Object.freeze(
      [...written]
        .filter((listener) => state.listeners.has(listener))
        .map((listener) => listener.handle())
    )
  );
};

const addIndexedListeners = (
  target: Set<AnchorStateListener>,
  listeners: ReadonlySet<AnchorStateListener> | undefined
) => {
  for (const listener of listeners ?? []) target.add(listener);
};

const getAffectedAnchorListeners = (
  state: ActiveAnchorState,
  change: DocumentChange,
  commit: EditorCommit | undefined,
  replace: boolean
) => {
  if (!commit) return state.listeners;
  const affected = new Set<AnchorStateListener>();
  const changedRoots = new Set([
    ...[...getInternalDocumentChangeEntries(change)].map(([root]) => root),
    ...change.createRoots,
    ...change.deleteRoots,
  ]);

  for (const root of changedRoots) {
    const resetsRoot =
      replace || change.createRoots.has(root) || change.deleteRoots.has(root);

    if (resetsRoot) {
      addIndexedListeners(affected, state.listenersByRoot.get(root));
      continue;
    }

    const publicRoot = toPublicRoot(root);

    for (const nodeKey of commit.changed.nodeKeys('decoration', publicRoot)) {
      addIndexedListeners(affected, state.listenersByNodeKey.get(nodeKey));
    }
    if (commit.changed.has('structure', publicRoot)) {
      addIndexedListeners(affected, state.fallbackListeners.get(root));
    }
  }

  return affected;
};

export const beginAnchorTransaction = (editor: Editor) => {
  const state = getActiveAnchorState(editor);

  ANCHOR_TRANSACTION_CEILING.set(editor, ANCHOR_RUNTIME_ID.get(editor) ?? 0);
  if (state) {
    state.activeTransaction = new Set();
    state.transactionBeforeValue = state.value;
  }
  recordAnchorStateWork(editor, 'begin', 0);
};

export const notifyAnchorChanges = (
  editor: Editor,
  change: DocumentChange,
  indexedAfter?: ReadonlyMap<string, DocumentIndex>,
  options: Readonly<{
    commit?: EditorCommit;
    replace?: boolean;
    runtimePaths?: boolean;
  }> = {}
) => {
  const state = getActiveAnchorState(editor);

  if (!state) return;

  const { after, afterIndexes, before, beforeIndexes } = applyAnchorChange(
    state,
    change,
    indexedAfter
  );
  const context = createAnchorChangeContext(
    before,
    after,
    change,
    beforeIndexes,
    afterIndexes,
    options.replace === true,
    options.runtimePaths !== false
  );

  state.value = after;
  state.indexes = afterIndexes;

  const listeners = getAffectedAnchorListeners(
    state,
    change,
    options.commit,
    options.replace === true
  );

  recordAnchorStateWork(editor, 'change', listeners.size);
  for (const listener of listeners) {
    if (state.activeTransaction && !state.activeTransaction.has(listener)) {
      PREPARING_ANCHOR_STATES.get(state)?.pending.add(listener);
      listener.begin();
      state.activeTransaction.add(listener);
    }
    listener.change(context);
    indexAnchorListener(state, listener);
  }

  const placement = options.commit && STAGED_ANCHOR_PLACEMENTS.get(editor);

  if (!placement) return;
  STAGED_ANCHOR_PLACEMENTS.delete(editor);
  placement(context, (listener, ...ends) => {
    if (!state.listeners.has(listener)) return;
    if (state.activeTransaction && !state.activeTransaction.has(listener)) {
      PREPARING_ANCHOR_STATES.get(state)?.pending.add(listener);
      listener.begin();
      state.activeTransaction.add(listener);
    }
    if (
      listener.move?.place(context.afterRoot(listener.root), after, ...ends)
    ) {
      indexAnchorListener(state, listener);
    }
  });
};

export const placeAnchorsOnCommit = (
  editor: Editor,
  placement: AnchorPlacement
) => {
  STAGED_ANCHOR_PLACEMENTS.set(editor, placement);
};

export const getMovableAnchors = (
  editor: Editor,
  nodeKeys: readonly NodeKey[]
) =>
  new Set(
    nodeKeys.flatMap((nodeKey) =>
      [
        ...(ACTIVE_ANCHORS.get(editor)?.listenersByNodeKey.get(nodeKey) ?? []),
      ].filter((listener) => listener.move)
    )
  );

export const commitAnchorTransaction = (
  editor: Editor,
  value?: EditorDocumentValue,
  commit?: EditorCommit
) => {
  const state = getActiveAnchorState(editor);
  const staged = STAGED_ANCHOR_HISTORY.get(editor);

  clearStagedAnchorHistory(editor);

  if (value && state && value !== state.value) {
    state.value = value;
    state.indexes = new Map();
  }

  const listeners = state?.activeTransaction;
  const preparing = state && PREPARING_ANCHOR_STATES.get(state);
  const visitedAnchors = listeners?.size ?? 0;
  let recoveredAnchors = 0;
  let written: Set<AnchorStateListener> | undefined;

  if (
    state &&
    listeners &&
    staged?.recovery &&
    commit?.tags.includes('historic')
  ) {
    const { data } = staged.recovery;
    const restoreMemos = new Map<
      string,
      <T>(position: number, tag: AnchorRestoreTag, read: () => T) => T
    >();

    for (let offset = 0; offset < data.length; offset += RECOVERY_RECORD_SIZE) {
      const listener = state.listenersByRuntimeId.get(
        data[offset + RECOVERY_ID]
      );

      if (!listener?.history) continue;
      if (!listeners.has(listener)) {
        preparing?.pending.add(listener);
        listener.begin();
        listeners.add(listener);
      }
      let memoize = restoreMemos.get(listener.root);

      if (!memoize) {
        const values = new Map<number, unknown>();

        memoize = <T>(
          position: number,
          tag: AnchorRestoreTag,
          read: () => T
        ) => {
          const key = position * 4 + (tag === -1 ? 0 : tag);

          if (values.has(key)) return values.get(key) as T;
          const result = read();

          values.set(key, result);

          return result;
        };
        restoreMemos.set(listener.root, memoize);
      }
      if (
        listener.history.restore(
          data,
          offset,
          staged.target,
          state.value,
          memoize
        )
      ) {
        indexAnchorListener(state, listener);
      }
      if (preparing && listener.changedSinceBegin()) {
        (written ??= new Set()).add(listener);
      }
      commitPreparedAnchorListener(state, listener, value, commit);
      listeners.delete(listener);
      recoveredAnchors += 1;
    }
  }

  const roots: string[] = [];
  const rootIndexes = new Map<string, number>();
  const beforeDocuments = new Map<string, DocumentIndex>();
  const captureMemos = new Map<
    string,
    <T>(
      phase: 'after' | 'before',
      nodeKey: NodeKey | null,
      path: readonly number[],
      pointOffset: number,
      read: () => T
    ) => T
  >();
  const shouldCapture = commit && !commit.tags.includes('historic');
  const recoveryData = new Int32Array(
    shouldCapture && state?.historyListeners
      ? (listeners?.size ?? 0) * RECOVERY_RECORD_SIZE
      : 0
  );
  let recoveryOffset = 0;

  if (state && listeners && shouldCapture && state.transactionBeforeValue) {
    for (const listener of listeners) {
      const id = state.runtimeIds.get(listener);

      if (id === undefined || !listener.history) continue;
      let rootIndex = rootIndexes.get(listener.root);

      if (rootIndex === undefined) {
        rootIndex = roots.length;
        roots.push(listener.root);
        rootIndexes.set(listener.root, rootIndex);
      }
      let memoize = captureMemos.get(listener.root);

      if (!memoize) {
        const phases = {
          after: new Map<NodeKey | readonly number[], Map<number, unknown>>(),
          before: new Map<NodeKey | readonly number[], Map<number, unknown>>(),
        };

        memoize = <T>(
          phase: 'after' | 'before',
          nodeKey: NodeKey | null,
          path: readonly number[],
          pointOffset: number,
          read: () => T
        ) => {
          const values = phases[phase];
          const key = nodeKey ?? path;
          let offsets = values.get(key);

          if (!offsets) {
            offsets = new Map();
            values.set(key, offsets);
          }
          if (offsets.has(pointOffset)) {
            return offsets.get(pointOffset) as T;
          }
          const result = read();

          offsets.set(pointOffset, result);

          return result;
        };
        captureMemos.set(listener.root, memoize);
      }
      const captured = listener.history.capture(
        recoveryData,
        recoveryOffset,
        id,
        rootIndex,
        indexRoot(state.transactionBeforeValue, beforeDocuments, listener.root),
        indexRoot(state.value, state.indexes, listener.root),
        memoize
      );
      if (captured) recoveryOffset += RECOVERY_RECORD_SIZE;
    }
  }

  const recovery = createAnchorHistoryRecovery(
    roots,
    recoveryOffset === recoveryData.length
      ? recoveryData
      : recoveryData.slice(0, recoveryOffset)
  );
  const anchorCeiling =
    ANCHOR_TRANSACTION_CEILING.get(editor) ??
    ANCHOR_RUNTIME_ID.get(editor) ??
    0;

  ANCHOR_TRANSACTION_CEILING.delete(editor);
  if (commit && shouldCapture) {
    COMMIT_ANCHOR_HISTORY.set(
      commit,
      Object.freeze({ anchorCeiling, recovery })
    );
  }

  recordAnchorStateWork(
    editor,
    'commit',
    visitedAnchors,
    recovery ? recovery.data.length / RECOVERY_RECORD_SIZE : recoveredAnchors,
    recovery?.data.byteLength ?? staged?.recovery?.data.byteLength ?? 0
  );
  for (const listener of listeners ?? []) {
    if (preparing && commit && listener.changedSinceBegin()) {
      (written ??= new Set()).add(listener);
    }
    commitPreparedAnchorListener(state, listener, value, commit);
  }
  if (preparing) preparing.written = written;
  if (state) {
    state.activeTransaction = null;
    state.transactionBeforeValue = null;
  }
};

const discardAnchorTransaction = (
  editor: Editor,
  value: EditorDocumentValue
) => {
  const state = getActiveAnchorState(editor);

  if (state) {
    state.value = value;
    state.indexes = new Map();
    state.transactionBeforeValue = null;
  }

  ANCHOR_TRANSACTION_CEILING.delete(editor);
  clearStagedAnchorHistory(editor);

  const listeners = state?.activeTransaction ?? state?.listeners;

  recordAnchorStateWork(editor, 'discard', listeners?.size ?? 0);
  for (const listener of listeners ?? []) {
    listener.discard(value);
  }
  if (state) state.activeTransaction = null;
};

type PreparedAnchorWork = {
  before: EditorDocumentValue;
  indexes: Map<
    AnchorStateListener,
    { fallback: boolean; nodeKeys: readonly NodeKey[] }
  >;
  pending: Set<AnchorStateListener>;
  publications: Array<() => void>;
  written?: Set<AnchorStateListener>;
};

const PREPARING_ANCHOR_STATES = new WeakMap<
  ActiveAnchorState,
  PreparedAnchorWork
>();

const commitPreparedAnchorListener = (
  state: ActiveAnchorState | undefined,
  listener: AnchorStateListener,
  value?: EditorDocumentValue,
  commit?: EditorCommit
) => {
  const preparing = state && PREPARING_ANCHOR_STATES.get(state);

  if (!preparing) {
    listener.commit(value, commit);
    return;
  }
  const publish = listener.prepareCommit();

  listener.discard(preparing.before);
  preparing.pending.delete(listener);
  preparing.publications.push(publish);
};

export const clearStagedAnchorHistory = (editor: Editor) => {
  STAGED_ANCHOR_HISTORY.delete(editor);
  STAGED_ANCHOR_PLACEMENTS.delete(editor);
};

export type AnchorDraftCheckpoint = Readonly<{
  activeState: ActiveAnchorState | undefined;
  activeTransaction: ReadonlySet<AnchorStateListener> | null;
  history:
    | Readonly<{
        recovery: AnchorHistoryRecovery | null;
        target: AnchorHistoryRecoveryTarget;
      }>
    | undefined;
  indexes: ReadonlyMap<string, DocumentIndex> | null;
  listeners: ReadonlySet<AnchorStateListener> | null;
  listenerSnapshots: ReadonlyMap<AnchorStateListener, () => void> | null;
  placement: AnchorPlacement | undefined;
  transactionBeforeValue: EditorDocumentValue | null;
  value: EditorDocumentValue | undefined;
}>;

export const checkpointAnchorDraft = (
  editor: Editor
): AnchorDraftCheckpoint => {
  const activeState = getActiveAnchorState(editor);
  let listenerSnapshots: Map<AnchorStateListener, () => void> | null = null;

  if (activeState && activeState.listeners.size > 0) {
    listenerSnapshots = new Map();
    for (const listener of activeState.listeners) {
      const restore = listener.snapshotState?.();

      if (restore) listenerSnapshots.set(listener, restore);
    }
  }

  return {
    activeState,
    activeTransaction: activeState?.activeTransaction
      ? new Set(activeState.activeTransaction)
      : null,
    history: STAGED_ANCHOR_HISTORY.get(editor),
    indexes: activeState ? new Map(activeState.indexes) : null,
    listeners:
      activeState && activeState.listeners.size > 0
        ? new Set(activeState.listeners)
        : null,
    listenerSnapshots,
    placement: STAGED_ANCHOR_PLACEMENTS.get(editor),
    transactionBeforeValue: activeState?.transactionBeforeValue ?? null,
    value: activeState?.value,
  };
};

export const restoreAnchorDraft = (
  editor: Editor,
  checkpoint: AnchorDraftCheckpoint
): void => {
  if (checkpoint.history === undefined) STAGED_ANCHOR_HISTORY.delete(editor);
  else STAGED_ANCHOR_HISTORY.set(editor, checkpoint.history);
  if (checkpoint.placement === undefined) {
    STAGED_ANCHOR_PLACEMENTS.delete(editor);
  } else {
    STAGED_ANCHOR_PLACEMENTS.set(editor, checkpoint.placement);
  }

  const state = checkpoint.activeState;

  if (!state) return;

  if (checkpoint.listeners) {
    for (const listener of [...state.listeners]) {
      if (!checkpoint.listeners.has(listener)) {
        removeAnchorListener(state, listener);
        listener.onDiscard?.();
      }
    }
  } else if (state.listeners.size > 0) {
    for (const listener of [...state.listeners]) {
      removeAnchorListener(state, listener);
      listener.onDiscard?.();
    }
  }

  if (checkpoint.value !== undefined && state.value !== checkpoint.value) {
    for (const listener of [...state.listeners]) {
      const restore = checkpoint.listenerSnapshots?.get(listener);

      if (restore) {
        restore();
        indexAnchorListener(state, listener);
      }
    }
    state.value = checkpoint.value;
    state.indexes = checkpoint.indexes
      ? new Map(checkpoint.indexes)
      : new Map();
    state.transactionBeforeValue = checkpoint.transactionBeforeValue;
    state.activeTransaction = checkpoint.activeTransaction
      ? new Set(checkpoint.activeTransaction)
      : null;
  }
};

export const isolateStagedAnchorHistory = <T>(
  editor: Editor,
  fn: () => T
): T => {
  const prevHistory = STAGED_ANCHOR_HISTORY.get(editor);
  const prevPlacements = STAGED_ANCHOR_PLACEMENTS.get(editor);

  STAGED_ANCHOR_HISTORY.delete(editor);
  STAGED_ANCHOR_PLACEMENTS.delete(editor);
  try {
    return fn();
  } finally {
    if (prevHistory === undefined) {
      STAGED_ANCHOR_HISTORY.delete(editor);
    } else {
      STAGED_ANCHOR_HISTORY.set(editor, prevHistory);
    }
    if (prevPlacements === undefined) {
      STAGED_ANCHOR_PLACEMENTS.delete(editor);
    } else {
      STAGED_ANCHOR_PLACEMENTS.set(editor, prevPlacements);
    }
  }
};

export const prepareAnchorPublication = (
  editor: Editor,
  commit: EditorCommit,
  prepare: () => void
) => {
  const resumeScopes = suspendAnchorScopes(editor);
  const state = getActiveAnchorState(editor);
  const before = state && {
    activeTransaction: state.activeTransaction,
    indexes: state.indexes,
    transactionBeforeValue: state.transactionBeforeValue,
    value: state.value,
  };
  const preparing: PreparedAnchorWork = {
    before: before?.value as EditorDocumentValue,
    indexes: new Map(),
    pending: new Set(),
    publications: [],
  };
  const work: AnchorStateWork[] = [];
  let additions: AnchorScope | undefined;
  let adoptedDraft:
    | {
        committedIndexes?: Map<string, DocumentIndex>;
        committedValue: EditorDocumentValue;
        prepared: Map<AnchorStateListener, () => void>;
        scope: AnchorScope;
      }
    | undefined;
  const discardAdditions = () => {
    if (!additions || additions.kind !== 'prepared') return;
    for (const listener of additions.state.listeners) {
      listener.discard(additions.state.value);
      removeAnchorListener(additions.state, listener);
    }
    additions.kind = 'draft';
  };

  if (state) PREPARING_ANCHOR_STATES.set(state, preparing);
  COHERENT_ANCHOR_WORK.set(editor, work);
  let succeeded = false;

  try {
    prepare();
    const next = state && { indexes: state.indexes, value: state.value };
    succeeded = true;
    return {
      adoptDraft(
        scope: AnchorScope,
        committedValue: EditorDocumentValue,
        committedIndexes?: Map<string, DocumentIndex>
      ) {
        if (scope.kind !== 'draft' || scope.state.listeners.size === 0) return;

        const prepared = new Map<AnchorStateListener, () => void>();

        for (const listener of scope.state.listeners) {
          prepared.set(listener, listener.prepareCommit());
        }
        adoptedDraft = {
          committedIndexes,
          committedValue,
          prepared,
          scope,
        };
      },
      initialize(value: EditorDocumentValue, run: () => void) {
        if (additions) {
          throw new Error(
            'Anchor publication initialization cannot run twice.'
          );
        }
        // These anchors already use final coordinates, so they join live mapping
        // only after this commit and retain their history identities on adoption.
        additions = { kind: 'prepared', state: createActiveAnchorState(value) };
        const close = pushAnchorScope(editor, additions);
        try {
          run();
        } finally {
          close();
        }
      },
      freezeAnchors() {
        const { written } = preparing;

        if (state && written) {
          freezeCommitAnchors(commit.changed, state, written);
        }
      },
      notify() {
        const observer = ANCHOR_STATE_WORK_OBSERVERS.get(editor);

        if (!observer) return;
        for (const item of work) {
          try {
            observer(item);
          } catch (error) {
            reportEditorLifecycleError({
              cause: error,
              editor,
              phase: 'commit-listener',
              pluginName: '$anchor',
            });
          }
        }
      },
      publish() {
        if (state && next) {
          state.value = next.value;
          state.indexes = next.indexes;
          for (const publish of preparing.publications) publish();
          for (const [listener, patch] of preparing.indexes) {
            applyPreparedAnchorIndex(
              state,
              listener,
              patch.nodeKeys,
              patch.fallback
            );
          }
          if (preparing.written) {
            PENDING_WRITTEN_ANCHORS.set(commit.changed, {
              state,
              written: preparing.written,
            });
          }
        }
        if (additions?.kind === 'prepared') {
          if (state) {
            for (const listener of additions.state.listeners) {
              addAnchorListener(
                state,
                listener,
                additions.state.runtimeIds.get(listener),
                {
                  fallback:
                    additions.state.fallbackListeners
                      .get(listener.root)
                      ?.has(listener) ?? false,
                  nodeKeys:
                    additions.state.listenerNodeKeys.get(listener) ?? [],
                }
              );
            }
            additions.state = state;
          }
          additions.kind = 'published';
          if (additions.state.listeners.size > 0) {
            ACTIVE_ANCHORS.set(editor, additions.state);
            setEditorTxInterestBit(editor, TX_INTEREST.ANCHORS, true);
          }
        }
        if (adoptedDraft) {
          const { committedIndexes, committedValue, prepared, scope } =
            adoptedDraft;

          adoptedDraft = undefined;
          for (const [listener, publishPrepared] of prepared) {
            if (scope.state.listeners.has(listener)) publishPrepared();
          }
          promoteDraftAnchorScope(
            editor,
            scope,
            committedValue,
            committedIndexes,
            state ?? ACTIVE_ANCHORS.get(editor)
          );
        }
      },
      rollback() {
        if (adoptedDraft) {
          for (const listener of [...adoptedDraft.scope.state.listeners]) {
            listener.onDiscard?.();
          }
          adoptedDraft = undefined;
        }
        COMMIT_ANCHOR_HISTORY.delete(commit);
        discardAdditions();
      },
    };
  } finally {
    if (state && before) {
      if (preparing.pending.size > 0) {
        state.activeTransaction = preparing.pending;
        discardAnchorTransaction(editor, before.value);
      }
      Object.assign(state, before);
      PREPARING_ANCHOR_STATES.delete(state);
    }
    if (!succeeded) {
      COMMIT_ANCHOR_HISTORY.delete(commit);
      discardAdditions();
    }
    COHERENT_ANCHOR_WORK.delete(editor);
    resumeScopes();
  }
};
