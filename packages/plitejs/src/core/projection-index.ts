import type {
  AnyEditor as Editor,
  EditorCommit,
  EditorDocumentValue,
  EditorSnapshot,
  NodeKey,
  Selection,
  SnapshotIndex,
} from '../interfaces/editor';
import {
  type Descendant,
  type Node as PliteNode,
  NodeApi,
} from '../interfaces/node';
import type { Path } from '../interfaces/path';
import { readDocumentRootChildren } from '../internal/root-location';
import {
  deferProjectionNodeKeys,
  type ProjectionLane,
} from '../utils/node-keys';
import { withActiveScopeFrame } from './active-scope';
import {
  classifyRootChangeWithRuntimeCandidates,
  type DocumentChangeRootClassification,
} from './change/classification';
import {
  type DocumentChange,
  getInternalDocumentChangeClassification,
  getInternalDocumentChangeEntries,
  getInternalDocumentRootChange,
  valueRootIndex,
  valueRootNodes,
} from './change/document-change';
import {
  DocumentIndex,
  type NodeList,
  rootNodesOf,
} from './change/document-index';
import { copyRoot, visitRootNames } from './change/lazy-root';
import type { RootChange } from './change/root-change';
import type { JsonEditorValue } from './change/tokens';
import { getCommitReboundNodeKeys } from './commit';
import { getEditorRuntimeOwner, getEditorSchema } from './editor-runtime';
import { sameNamedRoots } from './identity-owner';
import {
  type ChildrenSource,
  EMPTY_CHILDREN,
  getCurrentChildrenRoot,
  getFrozenNamedRoots,
  getOwnerStore,
  getReadProjectionFrame,
  getTransactionSnapshot,
  getTransactionSpecContext,
  peekOwnerStore,
  rootsOfValue,
  rootSourceOf,
  type TransactionSnapshot,
  isInCommandFrame,
} from './owner-store';
import { getCompiledEditorSchema } from './plugin-registry';
import { MAIN_ROOT_KEY } from './public-root';
import { type RecordStore, withValueRecords } from './record-store';
import {
  contentRootSlotsOf,
  internedUniquePropertiesOf,
} from './schema-compiler';
import {
  advancePathStableSnapshotIndex,
  hasRegisteredSnapshotIndex,
  mapSnapshotIndexThroughChange,
  type NodeKeyBinding,
  publishSnapshotIndex,
  snapshotIndexOf,
} from './snapshot-index';
import { getStoredChildrenSource } from './state-live-queries';
import { countCoreWork } from './work';

const projectedLists = (owner: Editor, lane: ProjectionLane = 'stored') => {
  const store = getOwnerStore(owner);
  let byLane = store.previewListsToCarry;

  if (!byLane) {
    byLane = new Map();
    store.previewListsToCarry = byLane;
  }
  let lists = byLane.get(lane);
  if (!lists) {
    lists = new WeakSet();
    byLane.set(lane, lists);
  }
  return lists;
};

export const getStoredRootChildrenSource = (
  owner: Editor,
  root: string
): ChildrenSource | undefined => {
  const store = peekOwnerStore(owner);
  const storedRoots = store?.roots;

  if (!storedRoots) {
    return root === MAIN_ROOT_KEY ? getStoredChildrenSource(owner) : undefined;
  }
  if (!Object.hasOwn(storedRoots, root)) return undefined;

  return root === (store.currentChildrenRoot ?? MAIN_ROOT_KEY)
    ? getStoredChildrenSource(owner)
    : rootSourceOf(storedRoots, root);
};

export const getEditorProjectionSnapshotIndex = (
  editor: Editor,
  children: ChildrenSource | NodeList<unknown>,
  lane: ProjectionLane = getReadProjectionLane(editor),
  storedChildren?: ChildrenSource | NodeList<unknown>
): SnapshotIndex => {
  const owner = getEditorRuntimeOwner(editor);

  if (
    (lane === 'accepted' || lane === 'proposed') &&
    !hasRegisteredSnapshotIndex(owner, children, lane)
  ) {
    const stored =
      storedChildren ??
      getStoredRootChildrenSource(owner, getCurrentChildrenRoot(owner));

    if (stored && !hasRegisteredSnapshotIndex(owner, stored, 'stored')) {
      snapshotIndexOf(owner, stored, 'stored');
    }
  }

  projectedLists(owner, lane).add(
    children instanceof DocumentIndex
      ? children.nodes
      : DocumentIndex.nodesOf(children)
  );
  return snapshotIndexOf(owner, children, lane);
};

export const hasEditorProjectionSnapshotIndex = (
  editor: Editor,
  nodes: NodeList<unknown>,
  lane: ProjectionLane = 'stored'
) => projectedLists(getEditorRuntimeOwner(editor), lane).has(nodes);

export const indexedPropertyChange = (
  owner: Editor,
  before: DocumentIndex,
  after: DocumentIndex,
  classification: DocumentChangeRootClassification | null | undefined,
  propertyTargetCandidates?: ReadonlyArray<
    Readonly<{ node: ReturnType<DocumentIndex['node']>; path: Path }>
  >,
  nonSectionProperties = true
): 'reroot' | 'restamp' | null => {
  if (!classification?.properties) return null;
  const schema = getCompiledEditorSchema(owner);
  const unique = internedUniquePropertiesOf(schema);
  const contentRoots = contentRootSlotsOf(schema).byType;
  let change: 'reroot' | null = null;

  if (!nonSectionProperties && propertyTargetCandidates) {
    for (const { node: afterNode, path } of propertyTargetCandidates) {
      if (!('children' in afterNode)) continue;

      let beforeNode: ReturnType<DocumentIndex['node']>;

      try {
        beforeNode = before.node(path);
      } catch {
        continue;
      }
      if (
        ('children' in beforeNode ? beforeNode.type : undefined) !==
          afterNode.type ||
        ('children' in beforeNode &&
          unique.some((key) => beforeNode[key] !== afterNode[key]))
      ) {
        return 'restamp';
      }
      const slots =
        'children' in beforeNode && typeof beforeNode.type === 'string'
          ? contentRoots.get(beforeNode.type)
          : undefined;

      if (
        slots &&
        !sameNamedRoots(beforeNode.childRoots, afterNode.childRoots, slots)
      ) {
        change = 'reroot';
      }
    }

    return change;
  }

  for (const path of classification.paths) {
    let beforeNode: ReturnType<DocumentIndex['node']>;
    let afterNode: ReturnType<DocumentIndex['node']>;

    try {
      beforeNode = before.node(path);
      afterNode = after.node(path);
    } catch {
      continue;
    }
    if (
      ('children' in beforeNode ? beforeNode.type : undefined) !==
        ('children' in afterNode ? afterNode.type : undefined) ||
      ('children' in beforeNode &&
        unique.some((key) => beforeNode[key] !== afterNode[key]))
    ) {
      return 'restamp';
    }
    const slots =
      'children' in beforeNode && typeof beforeNode.type === 'string'
        ? contentRoots.get(beforeNode.type)
        : undefined;

    if (
      slots &&
      !sameNamedRoots(beforeNode.childRoots, afterNode.childRoots, slots)
    ) {
      change = 'reroot';
    }
  }
  return change;
};

export const advanceSnapshotIndex = (
  owner: Editor,
  beforeDocument: DocumentIndex,
  afterDocument: DocumentIndex,
  rootChange: RootChange,
  index: SnapshotIndex,
  options: Readonly<{
    binding: NodeKeyBinding;
    classification?: DocumentChangeRootClassification;
    discardedNodeKeys?: ReadonlySet<NodeKey>;
    lane?: ProjectionLane;
    onKeyRebind?: (previousKey: NodeKey | null, nextKey: NodeKey) => void;
  }>
) => {
  const discardedNodeKeys = options.discardedNodeKeys ?? new Set<NodeKey>();
  const lane = options.lane ?? 'stored';
  const classified = classifyRootChangeWithRuntimeCandidates(
    rootChange,
    beforeDocument,
    afterDocument
  );
  const classification = options.classification ?? classified.classification;
  const property = indexedPropertyChange(
    owner,
    beforeDocument,
    afterDocument,
    classification,
    classified.propertyTargetCandidates,
    classified.nonSectionProperties
  );

  return !classification.structure &&
    property !== 'restamp' &&
    discardedNodeKeys.size === 0
    ? advancePathStableSnapshotIndex(
        beforeDocument,
        afterDocument,
        rootChange,
        index,
        owner,
        classified.runtimeCandidates,
        options.binding,
        property === 'reroot',
        lane,
        true,
        undefined,
        options.onKeyRebind
      )
    : mapSnapshotIndexThroughChange(
        beforeDocument,
        afterDocument,
        rootChange,
        index,
        owner,
        discardedNodeKeys,
        undefined,
        options.binding,
        lane,
        undefined,
        false,
        options.onKeyRebind
      );
};

const inheritEditorProjectionIndexes = (
  editor: Editor,
  before: EditorDocumentValue,
  after: EditorDocumentValue,
  change: DocumentChange,
  discardedNodeKeys: ReadonlySet<NodeKey> = new Set(),
  lane: ProjectionLane = getReadProjectionLane(editor),
  storedAfter?: EditorDocumentValue,
  onKeyRebind?: (previousKey: NodeKey | null, nextKey: NodeKey) => void
) => {
  const owner = getEditorRuntimeOwner(editor);
  const projected = projectedLists(owner, lane);
  for (const [root, rootChange] of getInternalDocumentChangeEntries(change)) {
    const previous = valueRootNodes(before, root);
    const next = valueRootNodes(after, root);
    if (previous === next || !projected.has(previous)) continue;
    projected.add(next);
    if (lane !== 'stored') {
      const storedSource = storedAfter
        ? valueRootNodes(storedAfter, root)
        : getStoredRootChildrenSource(owner, root);
      const storedNodes =
        storedSource instanceof DocumentIndex
          ? storedSource.nodes
          : storedSource
            ? DocumentIndex.nodesOf(storedSource)
            : undefined;
      if (
        next === storedNodes ||
        hasRegisteredSnapshotIndex(owner, next, 'stored')
      ) {
        continue;
      }
    }
    if (hasRegisteredSnapshotIndex(owner, next, lane)) continue;
    const beforeIndex = valueRootIndex(before, root);
    const afterIndex = valueRootIndex(after, root);

    publishSnapshotIndex(
      owner,
      afterIndex,
      advanceSnapshotIndex(
        owner,
        beforeIndex,
        afterIndex,
        rootChange,
        snapshotIndexOf(owner, previous, lane),
        {
          binding: 'publish',
          classification: getInternalDocumentChangeClassification(change, root),
          discardedNodeKeys,
          lane,
          onKeyRebind,
        }
      ),
      lane
    );
  }
};

/**
 * Inherit projection snapshot indexes and reconcile both rekeyed roots and
 * merged rebound node keys for a projected view commit in one core owner.
 *
 * @internal
 */
export const reconcileProjectedCommitKeys = (
  editor: Editor,
  sourceCommit: EditorCommit,
  before: EditorDocumentValue,
  after: EditorDocumentValue,
  changes: DocumentChange,
  lane: ProjectionLane,
  storedAfter?: EditorDocumentValue
): Readonly<{
  reboundNodeKeys: ReadonlySet<NodeKey> | 'all' | null;
  rekeyedRoots: ReadonlySet<string>;
}> => {
  let projectedReboundKeys: Set<NodeKey> | null = null;
  const noteProjectedKeyRebind = (
    previousKey: NodeKey | null,
    nextKey: NodeKey
  ) => {
    projectedReboundKeys ??= new Set<NodeKey>();
    if (previousKey !== null) projectedReboundKeys.add(previousKey);
    projectedReboundKeys.add(nextKey);
  };

  if (!changes.empty) {
    inheritEditorProjectionIndexes(
      editor,
      before,
      after,
      changes,
      undefined,
      lane,
      storedAfter,
      noteProjectedKeyRebind
    );
  }

  const rekeyedRoots = new Set<string>();
  const checkRekeyedRoot = (root: string) => {
    if (
      !getInternalDocumentRootChange(changes, root) &&
      !changes.createRoots.has(root) &&
      !changes.deleteRoots.has(root) &&
      valueRootNodes(before, root) !== valueRootNodes(after, root)
    ) {
      rekeyedRoots.add(root);
    }
  };

  checkRekeyedRoot('main');
  if (before.roots) {
    for (const root of Object.keys(before.roots)) checkRekeyedRoot(root);
  }
  if (after.roots) {
    for (const root of Object.keys(after.roots)) checkRekeyedRoot(root);
  }

  const storedRebounds = getCommitReboundNodeKeys(sourceCommit);
  let reboundNodeKeys: ReadonlySet<NodeKey> | 'all' | null;

  if (rekeyedRoots.size > 0 || storedRebounds === 'all') {
    reboundNodeKeys = 'all';
  } else if (storedRebounds && projectedReboundKeys) {
    reboundNodeKeys = new Set<NodeKey>([
      ...storedRebounds,
      ...projectedReboundKeys,
    ]);
  } else {
    reboundNodeKeys = projectedReboundKeys ?? storedRebounds;
  }

  return { reboundNodeKeys, rekeyedRoots };
};

/**
 * Register a projected or standalone document so inserting one of its unkeyed
 * nodes binds its projection keys lazily before classification.
 *
 * @internal
 */
export const registerDeferredProjectionDocument = (
  editor: Editor,
  document: EditorDocumentValue,
  lane: ProjectionLane
) => {
  if (lane === 'stored') return;

  const owner = getEditorRuntimeOwner(editor);

  deferProjectionNodeKeys(owner, document, lane, (doc) => {
    const roots = rootsOfValue(doc as EditorDocumentValue);

    for (const root of Object.keys(roots)) {
      const rootChildren = rootSourceOf(roots, root);
      const storedSource = getStoredRootChildrenSource(owner, root);
      const rootNodes =
        rootChildren instanceof DocumentIndex
          ? rootChildren.nodes
          : DocumentIndex.nodesOf(rootChildren);
      const storedNodes =
        storedSource instanceof DocumentIndex
          ? storedSource.nodes
          : storedSource
            ? DocumentIndex.nodesOf(storedSource)
            : undefined;

      if (
        rootNodes === storedNodes ||
        hasRegisteredSnapshotIndex(owner, rootChildren, 'stored') ||
        hasRegisteredSnapshotIndex(owner, rootChildren, lane)
      ) {
        continue;
      }

      getEditorProjectionSnapshotIndex(owner, rootChildren, lane, storedSource);
    }
  });
};

export const withEditorDocumentProjection = <T>(
  editor: Editor,
  value: EditorDocumentValue | undefined,
  read: () => T,
  selection?: Readonly<{ root: string; selection: () => Selection }>,
  lane: ProjectionLane = 'document'
): T => {
  const owner = getEditorRuntimeOwner(editor);
  if (value) {
    registerDeferredProjectionDocument(owner, value, lane);
  }

  return withActiveScopeFrame(
    owner,
    {
      readProjection: value ? { lane, value } : undefined,
      readProjectionRoot: undefined,
      readSelection: selection,
    },
    read
  );
};

export const getReadProjectionLane = (editor: Editor): ProjectionLane => {
  const frame = getReadProjectionFrame(editor);

  if (frame) return frame.lane;

  return isInCommandFrame(editor) ? 'proposed' : 'stored';
};

const setSnapshotVersion = (editor: Editor, version: number) => {
  getOwnerStore(editor).snapshotVersion = version;
};

export const initializeVersionState = (editor: Editor) => {
  const store = getOwnerStore(editor);

  store.mutationVersion = 0;
  store.snapshotVersion = 0;
};

export const getCachedSnapshot = (
  editor: Editor,
  root = getCurrentChildrenRoot(editor)
) =>
  getTransactionSpecContext(editor)
    ? undefined
    : peekOwnerStore(editor)?.snapshotCache.get(root);

export const setCachedSnapshot = (
  editor: Editor,
  snapshot: EditorSnapshot,
  root = getCurrentChildrenRoot(editor)
) => {
  if (getTransactionSpecContext(editor)) return;

  getOwnerStore(editor).snapshotCache.set(root, snapshot);
};

export const clearSnapshotCache = (editor: Editor) => {
  if (getTransactionSpecContext(editor)) return;

  peekOwnerStore(editor)?.snapshotCache.clear();
};

export const setVersion = (editor: Editor, version: number) => {
  setSnapshotVersion(editor, version);
  clearSnapshotCache(editor);
};

export const getKnownTransactionIndex = (
  transactionSnapshot: TransactionSnapshot,
  root: string
) =>
  transactionSnapshot.rootIndexes.get(root) ??
  transactionSnapshot.baseRuntimeIndexes.get(root)?.() ??
  (root === transactionSnapshot.childrenRoot
    ? transactionSnapshot.previousSnapshot?.index
    : null);

type RootEntries = ReadonlyArray<readonly [string, NodeList<Descendant>]>;

const CHANGE_VALUES = new WeakMap<
  ChildrenSource,
  Array<
    Readonly<{
      records: RecordStore;
      roots: RootEntries;
      value: JsonEditorValue;
    }>
  >
>();

const CHANGE_VALUES_PER_MAIN = 8;

const ROOT_ENTRIES = new WeakMap<object, RootEntries>();

export const getChangeValue = (
  roots: Readonly<Record<string, readonly Descendant[]>>,
  records: RecordStore
): JsonEditorValue => {
  const main = rootSourceOf(roots, MAIN_ROOT_KEY);
  let rootEntries = ROOT_ENTRIES.get(roots);

  if (!rootEntries) {
    rootEntries = visitRootNames(roots)
      .filter((root) => root !== MAIN_ROOT_KEY)
      .sort((left, right) => left.localeCompare(right))
      .map((root) => [root, rootNodesOf(roots, root)] as const);
    ROOT_ENTRIES.set(roots, rootEntries);
  }
  const entries = CHANGE_VALUES.get(main) ?? [];

  countCoreWork('changeValueReads', entries.length);
  const cached = entries.findLast(
    (entry) =>
      entry.records === records &&
      entry.roots.length === rootEntries.length &&
      entry.roots.every(
        ([root, value], index) =>
          root === rootEntries[index][0] && value === rootEntries[index][1]
      )
  );

  if (cached) return cached.value;
  const fields: Record<string, unknown> = {};

  if (Object.hasOwn(roots, MAIN_ROOT_KEY)) {
    copyRoot(fields, 'children', roots, MAIN_ROOT_KEY);
  } else {
    fields.children = EMPTY_CHILDREN;
  }
  if (rootEntries.length > 0) {
    const frozenNamed = getFrozenNamedRoots(roots);

    if (frozenNamed !== null) {
      fields.roots = frozenNamed;
    }
  }
  const value = withValueRecords(
    Object.freeze(fields) as JsonEditorValue,
    records
  );
  if (entries.length >= CHANGE_VALUES_PER_MAIN) entries.shift();
  entries.push(
    Object.freeze({
      records,
      roots: Object.freeze(
        rootEntries.map(([root, rootChildren]) =>
          Object.freeze([root, rootChildren] as const)
        )
      ),
      value,
    })
  );
  CHANGE_VALUES.set(main, entries);

  return value;
};

export const getProtectedInlineSpacerNodes = (
  editor: Editor,
  value: JsonEditorValue,
  root: string
) => {
  const paths =
    getTransactionSnapshot(editor)?.protectedInlineSpacerPaths.get(root);

  if (!paths?.length) return undefined;
  const children = readDocumentRootChildren(value, root) ?? [];
  const rootNode = { children } as PliteNode;
  const nodes = new Set<Descendant>();

  for (const path of paths) {
    const node = NodeApi.getIf(rootNode, path);

    if (
      node &&
      NodeApi.isElement(node) &&
      getEditorSchema(editor).isInline(node)
    ) {
      nodes.add(node);
    }
  }

  return nodes;
};
