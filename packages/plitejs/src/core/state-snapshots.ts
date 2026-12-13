import type {
  CreateEditorOptions,
  AnyEditor as Editor,
  EditorCommit,
  EditorCoreStateView,
  EditorDocumentValue,
  EditorSnapshot,
  EditorStateField,
  NodeKey,
  RootKey,
  Selection,
  SnapshotIndex,
  Value,
} from '../interfaces/editor';
import { type Descendant, NodeApi } from '../interfaces/node';
import type { Path } from '../interfaces/path';
import {
  type EditorSelection,
  type MultiRangeSelection,
  SelectionApi,
} from '../interfaces/selection';
import { getDefined } from '../internal/get-defined';
import { readNamedRootChildren } from '../internal/root-location';
import {
  getNodeKeyForNode,
  getOrCreateNodeKey,
  getStoredCopy,
  inheritNodeKey,
  withSpecNodeKeyOverlay,
} from '../utils/node-keys';
import { withEditorViewSelectionRead } from './active-scope';
import { DocumentIndex, rootNodesOf } from './change/document-index';
import { copyRoot, visitRootNames } from './change/lazy-root';
import { registerValueIdLookup } from './change/v4/lower';
import { omitUndeclaredRecordSets } from './change/v4/record-steps';
import {
  cloneFrozen,
  freezeOwnedJsonValue,
  isStructurallyImmutable,
  rememberDocumentNode,
  rememberDocumentNodes,
} from './clone';
import type { AdmittedDocument } from './document-admission';
import { getEditorDocumentValue } from './document-revisions';
import {
  getCurrentSelection,
  getCurrentSelectionRoot,
  nodeAtPath,
  storeCaret,
  VIEW_ROOT_CHILDREN_OVERRIDE_DEPTH,
  withEditorRootChildren,
} from './draft-selection';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
  getEditorSchema,
  hasEditorRuntime,
} from './editor-runtime';
import { topologyHolding } from './identity-owner';
import { normalizeEditorValue } from './initial-value';
import { isEditorLensView } from './lens-host';
import { initializeListenerState } from './listener-state';
import {
  type ChildrenSource,
  getCurrentChildrenRoot,
  getEditorRecordsJson,
  getFrozenNamedRoots,
  getOwnerStore,
  getReadProjection,
  getTransactionSnapshot,
  getTransactionSpecContext,
  getVersion,
  isInCommandFrame,
  peekOwnerStore,
  rootsOfValue,
  rootSourceOf,
  savesMetaKey,
  setRoot,
  type TransactionSnapshot,
} from './owner-store';
import { getCompiledEditorSchema } from './plugin-registry';
import { profileCoreDuration } from './profiling';
import {
  withEditorDocumentProjection,
  clearSnapshotCache,
  getCachedSnapshot,
  getEditorProjectionSnapshotIndex,
  getKnownTransactionIndex,
  getReadProjectionLane,
  getStoredRootChildrenSource,
  initializeVersionState,
  setCachedSnapshot,
} from './projection-index';
import { MAIN_ROOT_KEY } from './public-root';
import {
  collectLiveStore,
  collectRecordStore,
  EMPTY_RECORD_STORE,
  getValueRecords,
  type RecordStore,
  showValueRecords,
  withValueRecords,
} from './record-store';
import type { CompiledEditorSchema } from './schema-compiler';
import { assertSelectionSupported } from './selection-protocol';
import {
  getSelectionStateCaret,
  setSelectionStateCaret,
} from './selection-state';
import { bootstrapCaret } from './set-root';
import {
  getSnapshotIndexElementEntries,
  indexSurelyHoldsNodeKey,
  publishSnapshotIndex,
  readRootOwnerPlaces,
  seedSnapshotIndex,
  snapshotIndexOf,
  uniqueTopologyOf,
} from './snapshot-index';
import {
  deserializeLocalAndLegacySharedMeta,
  migrateLegacySharedMetaToRecords,
} from './snapshot-meta';
import { initializeStateFieldMap } from './state-fields';
import { getStateFieldRuntime } from './state-handles';
import {
  getChildrenSource,
  getEditorDocumentRoots,
  VIEW_CHILDREN_SOURCES,
} from './state-live-queries';
import { registerDocumentValueRoots, shownRootIndex } from './unique-directory';
import {
  areEditorJsonValuesEqual,
  snapshotEditorJsonValue,
} from './value-codec';
import { setEditorMaxLength } from './view-state';
import { countCoreWork } from './work';

const DOCUMENT_VALUES = new WeakMap<
  object,
  Readonly<{
    editor: Editor;
    fields: ReadonlyMap<string, unknown>;
    meta: Record<string, unknown> | undefined;
    records: RecordStore;
    value: EditorDocumentValue;
  }>
>();

const createPersistentMeta = (
  fields: ReadonlyMap<string, EditorStateField<any>>,
  meta: Record<string, unknown> | undefined,
  keys: readonly string[]
) => {
  const result: Record<string, unknown> = {};

  for (const key of keys) {
    const field = fields.get(key);
    const item = meta?.[key];
    let encoded: unknown;
    let resolved = false;

    Object.defineProperty(result, key, {
      enumerable: true,
      get: () => {
        if (!resolved) {
          encoded = field
            ? getStateFieldRuntime(field).serialize(item)
            : cloneFrozen(item);
          resolved = true;
        }

        return encoded;
      },
    });
  }

  return freezeOwnedJsonValue(result);
};

const createValueIdLookup =
  (
    owner: Editor,
    roots: Readonly<Record<string, readonly Descendant[]>>,
    lane: ReturnType<typeof getReadProjectionLane>
  ) =>
  (id: string) => {
    const currentRoots = getEditorDocumentRoots(owner);

    for (const root of visitRootNames(roots)) {
      const source = rootSourceOf(roots, root);
      const snapshotIndex =
        snapshotIndexOf(owner, source, lane) ??
        (currentRoots === roots ? runtimeRootIndex(owner, root) : undefined);

      if (!snapshotIndex) continue;

      const topology = uniqueTopologyOf(owner, snapshotIndex, source);
      const holding = topology && topologyHolding(topology, 'id', id);
      const first = holding?.all()[0];

      if (first) {
        return { path: first.path, root };
      }
    }

    return null;
  };

export const createEditorDocumentValue = <V extends Value>({
  editor,
  fields,
  meta,
  records,
  roots,
}: {
  editor: Editor;
  fields: ReadonlyMap<string, EditorStateField<any>>;
  meta: Record<string, unknown> | undefined;
  records: RecordStore;
  roots: Readonly<Record<string, readonly Descendant[]>>;
}): EditorDocumentValue<V> => {
  const known = DOCUMENT_VALUES.get(roots);

  if (
    known?.editor === editor &&
    known.meta === meta &&
    known.records === records &&
    known.fields.size === fields.size &&
    [...fields].every(([key, field]) => known.fields.get(key) === field)
  ) {
    return known.value as EditorDocumentValue<V>;
  }

  countCoreWork('documentValues');

  const frozenNamedRoots = getFrozenNamedRoots(roots);
  const persistentMetaKeys = Object.keys(meta ?? {}).filter(
    (key) => meta?.[key] !== undefined && savesMetaKey(fields, key)
  );
  const persistentMeta =
    persistentMetaKeys.length > 0
      ? createPersistentMeta(fields, meta, persistentMetaKeys)
      : undefined;
  const value: Record<string, unknown> = {};

  if (Object.hasOwn(roots, MAIN_ROOT_KEY)) {
    copyRoot(value, 'children', roots, MAIN_ROOT_KEY);
  } else {
    value.children = Object.freeze([]);
  }
  if (persistentMeta) value.meta = persistentMeta;

  showValueRecords(value, records, (store) =>
    getEditorRecordsJson(editor, store)
  );
  if (frozenNamedRoots !== null) value.roots = frozenNamedRoots;

  const documentValue = Object.freeze(value) as EditorDocumentValue<V>;

  registerDocumentValueRoots(documentValue, roots);

  if (isStructurallyImmutable(roots)) {
    const owner = getEditorRuntimeOwner(editor);
    const lane = getReadProjectionLane(owner);

    registerValueIdLookup(
      documentValue,
      createValueIdLookup(owner, roots, lane)
    );

    DOCUMENT_VALUES.set(roots, {
      editor,
      fields,
      meta,
      records,
      value: documentValue,
    });
  }

  return documentValue;
};

export const getCurrentRuntimeIndex = (editor: Editor): SnapshotIndex => {
  if (getReadProjection(editor)) {
    return getEditorProjectionSnapshotIndex(editor, getChildrenSource(editor));
  }
  if (isEditorLensView(editor)) {
    return getEditorRuntime(editor).getSnapshot().index;
  }
  const root = getCurrentChildrenRoot(editor);
  const transactionSnapshot = getTransactionSnapshot(editor);

  if (transactionSnapshot) {
    return retainTransactionSnapshotIndex(editor, transactionSnapshot, root);
  }

  return getSnapshot(editor).index;
};

export const getNodeKey = <V extends Value>(
  editor: Editor<V>,
  path: Path
): NodeKey | null =>
  path.length === 0 ? null : getCurrentRuntimeIndex(editor).keyAt(path);

/**
 * Query runtime-backed element entries in one explicit root.
 *
 * @internal
 */
export const getEditorRuntimeElementEntries = (
  editor: Editor,
  types: readonly string[],
  root: RootKey
) =>
  withEditorRootChildren(editor, root, () =>
    getSnapshotIndexElementEntries(getCurrentRuntimeIndex(editor), types)
  );

/** @internal */
export const getEditorRootOwnerPlaces = (editor: Editor, root: RootKey) =>
  withEditorRootChildren(editor, root, () =>
    readRootOwnerPlaces(
      editor,
      getCurrentRuntimeIndex(editor),
      getChildrenSource(editor)
    )
  );

/**
 * Read current root keys without traversing document content.
 *
 * @internal
 */
export const getEditorRuntimeRootKeys = (editor: Editor): readonly RootKey[] =>
  Object.freeze(Object.keys(getEditorDocumentRoots(editor)));

export const hasEditorRuntimeRoot = (
  editor: Editor,
  root: RootKey
): boolean => {
  if (root === MAIN_ROOT_KEY) return true;
  const owner = getEditorRuntimeOwner(editor);
  const projection = getReadProjection(owner);

  if (projection) {
    return (
      projection.roots !== undefined && Object.hasOwn(projection.roots, root)
    );
  }

  const context = getTransactionSpecContext(owner);

  if (context) {
    const { roots } = context.snapshot.builder.value;

    return roots !== undefined && Object.hasOwn(roots, root);
  }

  const storedRoots = peekOwnerStore(owner)?.roots;

  return storedRoots !== undefined && Object.hasOwn(storedRoots, root);
};

const currentRootIndex = (owner: Editor, root: string): SnapshotIndex => {
  const cached = peekOwnerStore(owner)?.snapshotCache.get(root);

  return cached &&
    rootNodesOf(cached, 'children') ===
      rootNodesOf(getEditorDocumentRoots(owner), root)
    ? cached.index
    : getCurrentRootSnapshot(owner, root).index;
};

export const resolveEditorNodeKeyForNode = (
  editor: Editor,
  node: Descendant
): NodeKey | null => {
  const owner = getEditorRuntimeOwner(editor);
  const lane = getReadProjectionLane(owner);
  let nodeKey = getNodeKeyForNode(node, owner, lane);
  const index = getCurrentRuntimeIndex(owner);
  const resolvesIn = (candidate: SnapshotIndex) => {
    if (nodeKey && candidate.pathOf(nodeKey)) return true;

    candidate.entries();
    nodeKey = getNodeKeyForNode(node, owner, lane);

    return Boolean(nodeKey && candidate.pathOf(nodeKey));
  };

  if (resolvesIn(index)) return getDefined(nodeKey);
  const currentRoot = getCurrentChildrenRoot(owner);

  for (const root of getEditorRuntimeRootKeys(owner)) {
    if (root === currentRoot) continue;
    if (resolvesIn(runtimeRootIndex(owner, root))) return getDefined(nodeKey);
  }

  const copy = getStoredCopy(node, owner);

  return copy ? resolveLiveCopyKey(owner, copy) : null;
};

export const runtimeRootIndex = (
  owner: Editor,
  root: string
): SnapshotIndex => {
  if (root === getCurrentChildrenRoot(owner)) {
    return getCurrentRuntimeIndex(owner);
  }

  if (getReadProjection(owner)) {
    return shownRootIndex(owner, root);
  }

  const transactionSnapshot = getTransactionSnapshot(owner);

  return transactionSnapshot
    ? retainTransactionSnapshotIndex(owner, transactionSnapshot, root)
    : currentRootIndex(owner, root);
};

export const resolveLiveCopyKey = (owner: Editor, copy: object) => {
  const roots = getEditorDocumentRoots(owner);
  const lane = getReadProjectionLane(owner);

  for (const root of Object.keys(roots)) {
    const index = runtimeRootIndex(owner, root);
    let nodeKey = getNodeKeyForNode(copy, owner, lane);
    let path = nodeKey ? index.pathOf(nodeKey) : null;

    if (!path) {
      index.entries();
      nodeKey = getNodeKeyForNode(copy, owner, lane);
      path = nodeKey ? index.pathOf(nodeKey) : null;
    }
    const rootChildren = readNamedRootChildren(roots, root);

    if (path && rootChildren && nodeAtPath(rootChildren, path) === copy) {
      return nodeKey;
    }
  }

  return null;
};

export const getEditorNodeKeyForNode = (
  editor: Editor,
  node: Descendant
): NodeKey => {
  const nodeKey = resolveEditorNodeKeyForNode(editor, node);

  if (nodeKey) return nodeKey;

  throw new Error(
    `Node key requires a live node in this editor; received ${
      'text' in node ? 'text' : `"${node.type}" element`
    }.`
  );
};

export const getPathByNodeKey = (
  editor: Editor,
  nodeKey: NodeKey
): Path | null => {
  const path = getCurrentRuntimeIndex(editor).pathOf(nodeKey);

  return path ? ([...path] as Path) : null;
};

export const findLiveNodeKeys = (
  owner: Editor,
  nodeKeys: readonly NodeKey[]
): ReadonlySet<NodeKey> => {
  if (nodeKeys.length === 0) return new Set();

  const snapshot = getDefined(getTransactionSnapshot(owner));
  const store = peekOwnerStore(owner);
  const roots = getEditorDocumentRoots(owner);
  const committedRoots = store?.roots;
  const currentRoot = getCurrentChildrenRoot(owner);
  let committedCurrentIndex: SnapshotIndex | null | undefined;
  const heldHereAtCommit = (nodeKey: NodeKey) => {
    committedCurrentIndex ??=
      store?.snapshotCache.get(currentRoot)?.index ?? null;

    return (
      !!committedCurrentIndex &&
      indexSurelyHoldsNodeKey(owner, committedCurrentIndex, nodeKey)
    );
  };
  const pending = new Set(nodeKeys);
  const live = new Set<NodeKey>();

  for (const root of Object.keys(roots)) {
    if (pending.size === 0) break;
    const unchangedSinceCommit =
      root !== currentRoot &&
      !!committedRoots &&
      rootNodesOf(roots, root) === rootNodesOf(committedRoots, root);
    const keys = [...pending].filter(
      (nodeKey) => !(unchangedSinceCommit && heldHereAtCommit(nodeKey))
    );

    if (keys.length === 0) continue;
    const index = retainTransactionSnapshotIndex(owner, snapshot, root);

    for (const nodeKey of keys) {
      if (!index.pathOf(nodeKey)) continue;
      pending.delete(nodeKey);
      live.add(nodeKey);
    }
  }

  if (pending.size > 0 && isInCommandFrame(owner)) {
    const contexts = store?.draft.specContexts;
    const frameIndex = contexts
      ? contexts.findLastIndex((context) => context.isCommandFrame)
      : -1;
    const outer = frameIndex > 0 ? contexts?.[frameIndex - 1] : undefined;
    const storedRoots = outer
      ? rootsOfValue(outer.snapshot.builder.value)
      : committedRoots;

    if (storedRoots) {
      for (const root of Object.keys(storedRoots)) {
        if (pending.size === 0) break;
        if (
          Object.hasOwn(roots, root) &&
          rootNodesOf(storedRoots, root) === rootNodesOf(roots, root)
        ) {
          continue;
        }
        const index = outer
          ? withSpecNodeKeyOverlay(owner, outer.specKeyOverlay ?? null, () =>
              retainTransactionSnapshotIndex(owner, outer.snapshot, root)
            )
          : (store?.snapshotCache.get(root)?.index ??
            withSpecNodeKeyOverlay(owner, null, () =>
              snapshotIndexOf(owner, rootSourceOf(storedRoots, root), 'stored')
            ));

        for (const nodeKey of [...pending]) {
          if (!index.pathOf(nodeKey)) continue;
          pending.delete(nodeKey);
          live.add(nodeKey);
        }
      }
    }
  }

  return live;
};

export const getSnapshot = (editor: Editor): EditorSnapshot => {
  const projection = getReadProjection(editor);
  if (projection) {
    const root = getCurrentChildrenRoot(editor);
    const owner = getEditorRuntimeOwner(editor);
    const lane = getReadProjectionLane(owner);
    const store = getOwnerStore(owner);
    let projections = store.projectionSnapshots;

    if (!projections) {
      projections = new WeakMap();
      store.projectionSnapshots = projections;
    }
    let snapshots = projections.get(projection);
    if (!snapshots) {
      snapshots = new Map();
      projections.set(projection, snapshots);
    }
    const cacheKey = `${lane}:${root}`;
    const previous = snapshots.get(cacheKey);
    const selection = getRootScopedSelection(
      getCurrentSelection(editor),
      getCurrentSelectionRoot(editor),
      root
    );
    const version = getVersion(editor);
    if (
      previous?.version === version &&
      SelectionApi.equals(previous.selection, selection)
    ) {
      return previous;
    }
    const children = getChildrenSource(editor);
    const storedChildren =
      lane === 'accepted' || lane === 'proposed'
        ? getStoredRootChildrenSource(owner, root)
        : undefined;
    let index: SnapshotIndex | undefined;
    const snapshot: Record<string, unknown> = { selection, version };

    setRoot(snapshot, 'children', children);
    Object.defineProperty(snapshot, 'index', {
      enumerable: true,
      get: () =>
        (index ??= getEditorProjectionSnapshotIndex(
          owner,
          children,
          lane,
          storedChildren
        )),
    });

    const frozen = Object.freeze(snapshot) as unknown as EditorSnapshot;

    snapshots.set(cacheKey, frozen);
    return frozen;
  }
  const owner = getEditorRuntimeOwner(editor);
  const usesViewChildrenSource =
    editor !== owner &&
    (VIEW_ROOT_CHILDREN_OVERRIDE_DEPTH.get(editor) ?? 0) === 0 &&
    hasEditorRuntime(editor) &&
    VIEW_CHILDREN_SOURCES.has(getEditorRuntime(editor));

  if (!usesViewChildrenSource) {
    const cached = getCachedSnapshot(editor);

    if (cached) {
      return cached;
    }
  }

  const live = getChildrenSource(editor);
  const children =
    live instanceof DocumentIndex || isStructurallyImmutable(live)
      ? live
      : rememberDocumentNodes(cloneFrozen(live));
  const selection = getRootScopedSelection(
    getCurrentSelection(editor),
    getCurrentSelectionRoot(editor),
    getCurrentChildrenRoot(editor)
  );
  let index: SnapshotIndex | undefined;
  const snapshot: Record<string, unknown> = {};

  setRoot(snapshot, 'children', children);
  snapshot.selection = selection;
  snapshot.version = getVersion(editor);
  Object.defineProperty(snapshot, 'index', {
    enumerable: true,
    get: () => (index ??= snapshotIndexOf(owner, children)),
  });

  const frozen = Object.freeze(snapshot) as unknown as EditorSnapshot;

  if (!usesViewChildrenSource) {
    setCachedSnapshot(editor, frozen);
  }

  return frozen;
};

const getSnapshotNode = (
  children: readonly Descendant[],
  path: Path
): Descendant | undefined => {
  let nodes = children;
  let node: Descendant | undefined;

  for (const index of path) {
    node = nodes[index];

    if (!node) return undefined;

    nodes = NodeApi.isElement(node) ? node.children : [];
  }

  return node;
};

const shareSnapshotNode = (
  editor: Editor,
  node: Descendant,
  path: Path,
  previousSnapshot: EditorSnapshot
): Descendant => {
  const nodeKey = getOrCreateNodeKey(node, editor);
  const previousPath = previousSnapshot.index.pathOf(nodeKey);
  const previousNode = previousPath
    ? getSnapshotNode(previousSnapshot.children, previousPath)
    : undefined;

  if (previousNode && areEditorJsonValuesEqual(previousNode, node)) {
    return previousNode;
  }

  const props = Object.fromEntries(
    Object.entries(node)
      .filter(([key]) => key !== 'children')
      .map(([key, value]) => [key, cloneFrozen(value)])
  );
  const nextNode = rememberDocumentNode(
    NodeApi.isElement(node)
      ? Object.freeze({
          ...props,
          children: Object.freeze(
            node.children.map((child, index) =>
              shareSnapshotNode(
                editor,
                child,
                [...path, index] as Path,
                previousSnapshot
              )
            )
          ),
        })
      : Object.freeze(props)
  );

  inheritNodeKey(nextNode, node, editor);

  return nextNode as Descendant;
};

const snapshotChildren = (
  owner: Editor,
  liveChildren: readonly Descendant[],
  previousSnapshot: EditorSnapshot | undefined
) =>
  previousSnapshot
    ? shareSnapshotChildren(owner, liveChildren, previousSnapshot)
    : rememberDocumentNodes(cloneFrozen(liveChildren));

const shareSnapshotChildren = (
  editor: Editor,
  children: readonly Descendant[],
  previousSnapshot: EditorSnapshot
): readonly Descendant[] =>
  Object.freeze(
    children.map((node, index) =>
      shareSnapshotNode(editor, node, [index], previousSnapshot)
    )
  );

export const getSelectionOnlySnapshot = (
  editor: Editor,
  previousSnapshot: EditorSnapshot,
  version = getVersion(editor)
): EditorSnapshot => {
  const snapshot: Record<string, unknown> = {
    selection: getRootScopedSelection(
      getCurrentSelection(editor),
      getCurrentSelectionRoot(editor),
      MAIN_ROOT_KEY
    ),
    version,
  };

  copyRoot(snapshot, 'children', previousSnapshot, 'children');

  // Share the lazy index without retaining a getter chain through every selection.
  Object.defineProperty(
    snapshot,
    'index',
    getDefined(Object.getOwnPropertyDescriptor(previousSnapshot, 'index'))
  );

  return Object.freeze(snapshot) as unknown as EditorSnapshot;
};

const getRootScopedSelection = (
  selection: Selection,
  selectionRoot: string,
  root: string
): Selection =>
  selectionRoot === root
    ? snapshotEditorJsonValue(selection, 'Editor value')
    : null;

export function retainTransactionSnapshotIndex(
  editor: Editor,
  transactionSnapshot: TransactionSnapshot,
  root: string
): SnapshotIndex {
  const existingIndex = getKnownTransactionIndex(transactionSnapshot, root);

  if (existingIndex) {
    return existingIndex;
  }

  const index = snapshotIndexOf(
    getEditorRuntimeOwner(editor),
    readNamedRootChildren(transactionSnapshot.roots, root) ?? []
  );

  transactionSnapshot.rootIndexes.set(root, index);
  transactionSnapshot.baseRuntimeIndexes.set(root, () => index);

  return index;
}

export const getTransactionBeforeRootSnapshot = (
  editor: Editor,
  transactionSnapshot: TransactionSnapshot,
  root: string
): EditorSnapshot => {
  const children = readNamedRootChildren(transactionSnapshot.roots, root) ?? [];
  const index =
    transactionSnapshot.baseRuntimeIndexes.get(root)?.() ??
    retainTransactionSnapshotIndex(editor, transactionSnapshot, root);

  return Object.freeze({
    children: isStructurallyImmutable(children)
      ? children
      : rememberDocumentNodes(cloneFrozen(children)),
    index,
    selection: getRootScopedSelection(
      transactionSnapshot.selection,
      transactionSnapshot.selectionRoot,
      root
    ),
    version: transactionSnapshot.previousVersion,
  }) as unknown as EditorSnapshot;
};

export const getCurrentRootSnapshot = (
  editor: Editor,
  root: string,
  previousSnapshot?: EditorSnapshot,
  knownIndex?: SnapshotIndex,
  version = getVersion(editor)
): EditorSnapshot => {
  countCoreWork('rootSnapshots');
  const owner = getEditorRuntimeOwner(editor);
  const live = rootSourceOf(getEditorDocumentRoots(editor), root);
  const selectionRoot = getCurrentSelectionRoot(editor);
  const children =
    live instanceof DocumentIndex || isStructurallyImmutable(live)
      ? live
      : profileCoreDuration(
          'snapshot-clone-children',
          snapshotChildren.bind(undefined, owner, live, previousSnapshot)
        );
  const snapshot: Record<string, unknown> = {};

  setRoot(snapshot, 'children', children);
  snapshot.selection = getRootScopedSelection(
    getCurrentSelection(editor),
    selectionRoot,
    root
  );
  snapshot.version = version;
  if (!(children instanceof DocumentIndex)) {
    DocumentIndex.fromLazyValue(children);
  }
  if (knownIndex) publishSnapshotIndex(owner, children, knownIndex);
  Object.defineProperty(snapshot, 'index', {
    enumerable: true,
    get: snapshotIndexReader(owner, () => children, knownIndex),
  });

  return Object.freeze(snapshot) as unknown as EditorSnapshot;
};

const snapshotIndexReader = (
  owner: Editor,
  children: () => ChildrenSource,
  known: SnapshotIndex | undefined
) => {
  let index = known;

  return () => {
    index ??= snapshotIndexOf(owner, children());

    return index;
  };
};

export const getListenerSnapshot = (
  editor: Editor,
  change?: EditorCommit
): EditorSnapshot =>
  change?.after ??
  withEditorRootChildren(editor, MAIN_ROOT_KEY, () => getSnapshot(editor));

const CORE_STATE_VIEWS = new WeakMap<object, EditorCoreStateView<any>>();

/**
 * Remove transaction and plugin groups from a public state view.
 *
 * @internal
 */
export const toEditorCoreStateView = <V extends Value>(
  state: EditorCoreStateView<V>
): EditorCoreStateView<V> => {
  const cached = CORE_STATE_VIEWS.get(state);

  if (cached) return cached as EditorCoreStateView<V>;

  const core = Object.freeze({
    children: state.children,
    fragment: state.fragment,
    getField: state.getField,
    index: state.index,
    key: state.key,
    lastCommit: state.lastCommit,
    marks: state.marks,
    nodes: state.nodes,
    persisted: state.persisted,
    points: state.points,
    ranges: state.ranges,
    records: state.records,
    revision: state.revision,
    root: state.root,
    roots: state.roots,
    runtime: state.runtime,
    schema: state.schema,
    selection: state.selection,
    slice: state.slice,
    text: state.text,
    unique: state.unique,
    value: state.value,
    view: state.view,
  }) satisfies EditorCoreStateView<V>;

  CORE_STATE_VIEWS.set(state, core);

  return core;
};

export const initializePublicState = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>,
  options: CreateEditorOptions<V, TPlugins> = {}
) => {
  const initialValue = normalizeEditorValue(options.initialValue);
  const initialChildren = initialValue.children;
  const initialRoots = initialValue.roots;

  if (!NodeApi.isNodeList(initialChildren)) {
    throw new Error('initialValue is invalid! Expected a list of elements.');
  }

  for (const [key, children] of Object.entries(initialRoots)) {
    if (!NodeApi.isNodeList(children)) {
      throw new Error(
        `initialValue.roots.${key} is invalid! Expected a list of elements.`
      );
    }
  }

  const store = getOwnerStore(editor);

  store.children = initialChildren;
  store.roots = initialRoots;
  store.records = EMPTY_RECORD_STORE;
  if (initialValue.savedRecordStore !== undefined) {
    store.unloadedRecordStore = initialValue.savedRecordStore;
    store.unloadedRecords = undefined;
    store.hasUnloadedRecords = false;
  } else if (initialValue.savedRecords !== undefined) {
    store.unloadedRecordStore = undefined;
    store.unloadedRecords = initialValue.savedRecords;
    store.hasUnloadedRecords = true;
  } else {
    store.unloadedRecordStore = undefined;
    store.unloadedRecords = undefined;
    store.hasUnloadedRecords = false;
  }
  store.currentChildrenRoot = MAIN_ROOT_KEY;
  store.documentState = initialValue.meta;
  store.baseComposing = false;
  store.baseFocused = false;
  setEditorMaxLength(editor, options.maxLength);
  store.modelReadOnly = options.readOnly ?? false;
  const initialEditorSelection =
    options.initialSelection !== undefined &&
    options.initialSelection !== null &&
    options.initialSelection !== 'start' &&
    options.initialSelection !== 'end'
      ? options.initialSelection
      : null;
  if (
    initialEditorSelection !== null &&
    !SelectionApi.isSelection(initialEditorSelection)
  ) {
    assertSelectionSupported(editor, initialEditorSelection);
  }
  const initialSelectionRoot =
    initialEditorSelection !== null
      ? (SelectionApi.root(initialEditorSelection) ?? MAIN_ROOT_KEY)
      : MAIN_ROOT_KEY;
  setSelectionStateCaret(
    editor,
    bootstrapCaret(initialSelectionRoot, initialEditorSelection)
  );
  initializeListenerState(editor);
  store.lastCommit = null;
  initializeStateFieldMap(editor);
  initializeVersionState(editor);
  clearSnapshotCache(editor);

  return Object.freeze({ explicit: initialValue.explicit });
};

/** @internal */
export const loadOpenedRecords = (
  editor: Editor,
  schema: CompiledEditorSchema | undefined,
  unknownRecords?: 'omit' | 'reject'
) => {
  const store = peekOwnerStore(editor);

  if (!store) return;
  const savedStore = store.unloadedRecordStore;

  if (savedStore !== undefined) {
    store.unloadedRecordStore = undefined;
    const loaded = collectLiveStore(
      savedStore,
      schema?.recordSets ?? new Map()
    );

    store.records =
      unknownRecords === 'omit'
        ? omitUndeclaredRecordSets(loaded, schema?.recordSets)
        : loaded;
    clearSnapshotCache(editor);
    return;
  }
  if (!store.hasUnloadedRecords) return;

  const json = store.unloadedRecords;

  store.unloadedRecords = undefined;
  store.hasUnloadedRecords = false;
  const loaded = collectRecordStore(json, schema?.recordSets ?? new Map());

  store.records =
    unknownRecords === 'omit'
      ? omitUndeclaredRecordSets(loaded, schema?.recordSets)
      : loaded;
  clearSnapshotCache(editor);
};

export const initializeEditorSchemaDocument = (
  editor: Editor,
  value: AdmittedDocument,
  schema: CompiledEditorSchema,
  preserveState = false
) => {
  adoptEditorSchemaDocument(editor, value, schema, preserveState);
};

export const saveEditorSchemaDocument = (editor: Editor) => {
  const document = getEditorDocumentValue(editor);

  return () => {
    adoptEditorSchemaDocument(
      editor,
      document,
      getCompiledEditorSchema(editor)
    );
  };
};

export const saveEditorSchemaSelection = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);
  const caret = getSelectionStateCaret(owner);

  return () => {
    storeCaret(owner, caret);
    clearSnapshotCache(owner);
  };
};

const adoptEditorSchemaDocument = (
  editor: Editor,
  value: EditorDocumentValue,
  schema: CompiledEditorSchema,
  preserveState = false
) => {
  const records = getValueRecords(value);
  const document = withValueRecords(
    snapshotEditorJsonValue(value, 'Editor value'),
    records
  );

  getEditorSchema(editor).adoptDocumentBaseline(document);

  const roots = Object.freeze({
    [MAIN_ROOT_KEY]: document.children,
    ...document.roots,
  });

  const store = getOwnerStore(editor);

  store.children = getDefined(readNamedRootChildren(roots, MAIN_ROOT_KEY));
  store.roots = roots;
  store.currentChildrenRoot = MAIN_ROOT_KEY;
  if (!preserveState) {
    const { legacySharedMeta, localMeta } = deserializeLocalAndLegacySharedMeta(
      editor,
      document.meta,
      { markHydrated: true }
    );
    const adoptedRecords = migrateLegacySharedMetaToRecords(
      editor,
      records,
      legacySharedMeta
    );

    store.documentState =
      Object.keys(localMeta).length === 0 ? undefined : localMeta;
    store.records = adoptedRecords;
  } else {
    store.records = records;
  }
  const { owner } = store;

  store.rootDirectory = undefined;
  for (const children of Object.values(roots)) {
    seedSnapshotIndex(owner, children, schema);
  }
  clearSnapshotCache(editor);
};

export const buildPersistedSelection = (
  owner: Editor
): EditorSelection | null =>
  withEditorDocumentProjection(owner, undefined, () =>
    withEditorViewSelectionRead(owner, undefined, () => {
      const current = getCurrentSelection(owner);

      if (!current) return null;

      const root = getCurrentSelectionRoot(owner);

      if (root === MAIN_ROOT_KEY) return current;
      switch (current.kind) {
        case 'node': {
          return SelectionApi.nodes(current.paths, {
            anchorPath: current.anchorPath,
            focusPath: current.focusPath,
            mode: current.mode,
            root,
          });
        }

        case 'grid': {
          return SelectionApi.grid({
            anchorCellPath: current.anchorCellPath,
            focusCellPath: current.focusCellPath,
            root,
          });
        }

        case 'multi-range': {
          return Object.freeze({
            ...current,
            ranges: Object.freeze(
              current.ranges.map((range) =>
                Object.freeze({
                  anchor: { ...range.anchor, root },
                  focus: { ...range.focus, root },
                })
              )
            ) as MultiRangeSelection['ranges'],
          });
        }

        case 'record': {
          return current;
        }

        case 'text': {
          return SelectionApi.text(
            {
              anchor: { ...current.anchor, root },
              focus: { ...current.focus, root },
            },
            {
              ...(current.affinity === undefined
                ? {}
                : { affinity: current.affinity }),
              ...(current.marks === undefined ? {} : { marks: current.marks }),
            }
          );
        }

        default: {
          const _exhaustive: never = current;

          return _exhaustive;
        }
      }
    })
  );
