import type {
  AnyEditor as Editor,
  NodeKey,
  SnapshotIndex,
} from '../interfaces/editor';
import type { Descendant } from '../interfaces/node';
import type { Path } from '../interfaces/path';
import { getDefined } from '../internal/get-defined';
import { getEditorKernel } from '../kernel/editor-kernel';
import {
  allocateNodeKey,
  assignFreshNodeKey,
  bindNodeKeyOnce,
  getNodeKeyForNode,
  getNodeKeyMark,
  getOrCreateNodeKey,
  getOwnNodeKeyForLane,
  hasActiveSpecNodeKeyOverlay,
  hasOverlayNodeKey,
  type ProjectionLane,
  setNodeKey,
  wasNodeKeyMintedSince,
  withStoredNodeKeyBatch,
} from '../utils/node-keys';
import type { DocumentChangeRuntimeCandidate } from './change/classification';
import { DocumentIndex, type NodeList } from './change/document-index';
import type { RootChange } from './change/root-change';
import { getPreparedDocumentNodeKey } from './change/tokens';
import { registerRootSourceIdLookup } from './change/v4/lower';
import {
  childrenOfNode,
  createTopologyKeyReader,
  type KeyOf,
  NO_ROOT_OWNERS,
  ROOT_LIST,
  reorderRootOwners,
  type Topology,
  TopologyBuilder,
  topologyElements,
  topologyEntries,
  topologyHolding,
  topologyKeyAt,
  topologyPathOf,
  topologyRetained,
  topologyRootKeys,
  topologyRootOwners,
  topologyUniqueEntries,
} from './identity-owner';
import type { CompiledEditorSchema } from './schema-compiler';
import {
  allocateDraftNodeKey,
  assertMappingLengths,
  changedWindowsOf,
  forEachMatchingPlacement,
  getSegmentMove,
  holdsAnyWindow,
  indexPlacementsByParent,
  indexWindowsByParent,
  type KeyAvailability,
  mapChangedNodeKeys,
  mapPathBackward,
  mapPathForward,
  type MappingSegment,
  type NodeKeyBinding,
  pathKey,
  placementKeysAdopted,
  preparedRuntimePlacementsFromSegment,
  type Window as ChangeWindow,
  WINDOW_PAGE,
} from './snapshot-change-mapping';
import {
  admitList,
  advanceRootDirectoryForTopology,
  assertBuiltUniqueMapsForTopology,
  assertRootDirectory,
  type ChildrenList,
  currentTopology,
  emptyRootDirectory,
  inDocumentOrder,
  type RootDirectory,
  rootsHoldingValue,
} from './snapshot-root-directory';
import { countCoreWork } from './work';

export {
  assertRootDirectory,
  emptyRootDirectory,
  inDocumentOrder,
  pathKey,
  rootsHoldingValue,
  type NodeKeyBinding,
  type RootDirectory,
};

const EMPTY_ENTRIES = Object.freeze([]) as ReadonlyArray<
  readonly [NodeKey, Path]
>;
export type InternalEditorRuntimeElementEntry = Readonly<{
  path: Path;
  nodeKey: NodeKey;
  type: string;
}>;

const EMPTY_ELEMENT_ENTRIES = Object.freeze(
  []
) as readonly InternalEditorRuntimeElementEntry[];
const SNAPSHOT_ELEMENT_ENTRIES = new WeakMap<
  SnapshotIndex,
  (types: readonly string[]) => readonly InternalEditorRuntimeElementEntry[]
>();
const SNAPSHOT_INDEX_ROOT_KEYS = new WeakMap<
  SnapshotIndex,
  readonly NodeKey[]
>();
const NODE_KEY_MARKS = new WeakMap<SnapshotIndex, number>();

export const indexSurelyHoldsNodeKey = (
  editor: Editor,
  index: SnapshotIndex,
  nodeKey: NodeKey
) => {
  const mark = NODE_KEY_MARKS.get(index);

  return (
    (mark === undefined || !wasNodeKeyMintedSince(editor, nodeKey, mark)) &&
    !!index.pathOf(nodeKey)
  );
};

export const readSnapshotRootNodeKeys = (
  index: SnapshotIndex
): readonly NodeKey[] | null => {
  const cached = SNAPSHOT_INDEX_ROOT_KEYS.get(index);

  if (cached) return cached;
  const topology = TOPOLOGIES.get(index);

  if (!topology) return null;
  const keys = topologyRootKeys(topology);

  SNAPSHOT_INDEX_ROOT_KEYS.set(index, keys);
  return keys;
};

export const EMPTY_RUNTIME_INDEX: SnapshotIndex = Object.freeze({
  entries: () => EMPTY_ENTRIES,
  keyAt: () => null,
  pathOf: () => null,
});

SNAPSHOT_ELEMENT_ENTRIES.set(EMPTY_RUNTIME_INDEX, () => EMPTY_ELEMENT_ENTRIES);

/**
 * Query element types through the snapshot index lifecycle.
 *
 * @internal
 */
export const getSnapshotIndexElementEntries = (
  index: SnapshotIndex,
  types: readonly string[]
): readonly InternalEditorRuntimeElementEntry[] =>
  SNAPSHOT_ELEMENT_ENTRIES.get(index)?.(types) ?? EMPTY_ELEMENT_ENTRIES;

const TOPOLOGIES = new WeakMap<SnapshotIndex, Topology>();
const VERSION_ENTRIES = new WeakMap<
  Topology,
  ReadonlyArray<readonly [NodeKey, Path]>
>();
const REGISTERED = new WeakMap<
  Editor,
  Map<ProjectionLane, WeakMap<object, SnapshotIndex>>
>();

const VERSION_DOCUMENTS = new WeakMap<
  SnapshotIndex,
  Readonly<{
    document: WeakRef<DocumentIndex>;
    length: number;
    movedFrom: WeakSet<DocumentIndex> | null;
  }>
>();

const sequenceOf = (index: SnapshotIndex, before: DocumentIndex) => {
  const known = VERSION_DOCUMENTS.get(index);

  if (
    !known ||
    known.document.deref() === before ||
    (known.length === 0 && before.length === 0)
  ) {
    return 'next';
  }
  if (known.movedFrom?.has(before)) return 'fork';
  throw new Error(
    `Snapshot index mappings are not sequential: previous target length ${known.length}, next source length ${before.length}.`
  );
};

const versionOf = (
  topology: Topology,
  editor: Editor,
  document?: DocumentIndex
): SnapshotIndex => {
  const keyAt = (path: Path) => topologyKeyAt(topology, path);
  const pathOf = (nodeKey: NodeKey) => topologyPathOf(topology, nodeKey);
  const index: SnapshotIndex = Object.freeze({
    entries: () => {
      let entries = VERSION_ENTRIES.get(topology);

      if (!entries) {
        entries = topologyEntries(topology);
        VERSION_ENTRIES.set(topology, entries);
      }

      return entries;
    },
    keyAt,
    pathOf,
  });

  TOPOLOGIES.set(index, topology);
  if (document) {
    VERSION_DOCUMENTS.set(index, {
      document: new WeakRef(document),
      length: document.length,
      movedFrom: null,
    });
  }
  NODE_KEY_MARKS.set(index, getNodeKeyMark(editor));
  SNAPSHOT_ELEMENT_ENTRIES.set(index, (types) =>
    Object.freeze(
      topologyElements(topology, types).map((entry) => Object.freeze(entry))
    )
  );

  return index;
};

/** @internal */
export const readIdentityRetained = (index: SnapshotIndex) => {
  const topology = TOPOLOGIES.get(index);

  return topology ? topologyRetained(topology) : null;
};

const registryOf = (editor: Editor, lane: ProjectionLane = 'stored') => {
  let byLane = REGISTERED.get(editor);

  if (!byLane) {
    byLane = new Map();
    REGISTERED.set(editor, byLane);
  }

  let registry = byLane.get(lane);

  if (!registry) {
    registry = new WeakMap();
    byLane.set(lane, registry);
  }

  return registry;
};

const registryKeysOf = (children: ChildrenList): object[] => {
  if (children instanceof DocumentIndex) {
    return [
      children.nodes,
      ...(children.builtValue ? [children.builtValue] : []),
    ];
  }

  const nodes = DocumentIndex.nodesOf(children);

  return nodes === children ? [children] : [children, nodes];
};

const registeredOwnVersion = (
  editor: Editor,
  children: ChildrenList,
  lane: ProjectionLane = 'stored'
) => {
  const registry = registryOf(editor, lane);

  for (const key of registryKeysOf(children)) {
    const known = registry.get(key);

    if (known) return known;
  }

  return undefined;
};

const registeredVersion = (
  editor: Editor,
  children: ChildrenList,
  lane: ProjectionLane = 'stored'
) => {
  const own = registeredOwnVersion(editor, children, lane);

  if (own) return own;
  if (lane !== 'stored') {
    return registeredOwnVersion(editor, children, 'stored');
  }

  return undefined;
};

const register = (
  editor: Editor,
  children: ChildrenList,
  index: SnapshotIndex,
  lane: ProjectionLane = 'stored'
) => {
  const registry = registryOf(editor, lane);

  for (const key of registryKeysOf(children)) registry.set(key, index);
  if (lane === 'stored' && children instanceof DocumentIndex) {
    registerRootSourceIdLookup(children, (id) => {
      const topology = uniqueTopologyOf(editor, index, children);
      const first = topology && topologyHolding(topology, 'id', id)?.all()[0];

      return first ? first.path : null;
    });
  }
};

/** @internal */
export const hasRegisteredSnapshotIndex = (
  editor: Editor,
  children: ChildrenList,
  lane: ProjectionLane = 'stored'
) => !!registeredOwnVersion(editor, children, lane);

export const readRootOwnerPlaces = (
  editor: Editor,
  index: SnapshotIndex,
  children: ChildrenList,
  schema?: CompiledEditorSchema
) => {
  const known = uniqueTopologyOf(editor, index, children, schema);

  return known
    ? topologyRootOwners(known, (at) =>
        getDefined(
          (children instanceof DocumentIndex
            ? children.nodes
            : (children as NodeList<unknown>)
          ).at(at) as Descendant | undefined
        )
      )
    : NO_ROOT_OWNERS;
};

/** @internal */
export const indexUniqueValues = (editor: Editor, children: ChildrenList) => {
  const topology = TOPOLOGIES.get(snapshotIndexOf(editor, children));

  if (topology) currentTopology(editor, topology, children);
};

/** @internal */
export const readUniqueEntries = (
  editor: Editor,
  index: SnapshotIndex,
  children: ChildrenList
) => {
  const topology = TOPOLOGIES.get(index);

  return (
    topology &&
    topologyUniqueEntries(currentTopology(editor, topology, children))
  );
};

/** @internal */
export const readUniqueHolders = (
  editor: Editor,
  index: SnapshotIndex,
  children: ChildrenList,
  property: string,
  value: unknown
) => {
  const topology = TOPOLOGIES.get(index);

  return inDocumentOrder(
    topology
      ? (topologyHolding(
          currentTopology(editor, topology, children),
          property,
          value
        )?.all() ?? [])
      : []
  );
};

/**
 * Throws unless each key structure already built for this version of a root
 * maps exactly the unique values that a walk of its children finds.
 *
 * @internal
 */
export const assertBuiltUniqueMaps = (
  editor: Editor,
  root: string,
  children: ChildrenList,
  index: SnapshotIndex | null = registeredVersion(editor, children) ?? null
) => {
  const topology = index && TOPOLOGIES.get(index);

  if (!topology) return;
  assertBuiltUniqueMapsForTopology(root, children, topology);
};

export const uniqueTopologyOf = (
  editor: Editor,
  index: SnapshotIndex,
  children: ChildrenList,
  schema?: CompiledEditorSchema
): Topology | null => {
  const stored = TOPOLOGIES.get(index);

  return stored ? currentTopology(editor, stored, children, schema) : null;
};

/** @internal */
export const advanceRootDirectory = (
  editor: Editor,
  directory: RootDirectory,
  root: string,
  children: ChildrenList | null,
  index?: SnapshotIndex
): RootDirectory => {
  const topology = children
    ? uniqueTopologyOf(
        editor,
        index ?? snapshotIndexOf(editor, children),
        children
      )
    : null;

  return advanceRootDirectoryForTopology(directory, root, topology);
};

const applyPendingHydrateKeys = (
  editor: Editor,
  children: readonly Descendant[]
): void => {
  const pending = getEditorKernel(editor)?.pendingHydrateKeys;

  if (!pending || pending.size === 0) return;
  const bind = (list: readonly Descendant[], prefix: string): void => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      const pendingKey = prefix ? `${prefix},${i}` : `${i}`;
      const preKey = pending.get(pendingKey);

      if (preKey !== undefined) {
        setNodeKey(node, editor, preKey, 'stored', true);
      }
      if ('children' in node && Array.isArray(node.children)) {
        bind(node.children as readonly Descendant[], pendingKey);
      }
    }
  };

  bind(children, '');
};

/** @internal */
export const snapshotIndexOf = (
  editor: Editor,
  children: ChildrenList,
  lane: ProjectionLane = 'stored'
): SnapshotIndex => {
  const known = registeredVersion(editor, children, lane);

  if (known) return known;
  if (lane === 'stored' && Array.isArray(children)) {
    applyPendingHydrateKeys(editor, children);
  }
  countCoreWork('snapshotIndexes');
  const used = lane === 'stored' ? null : new Set<NodeKey>();
  const overlayActive = hasActiveSpecNodeKeyOverlay(editor);
  let usesOverlayKeys = false;
  const index = versionOf(
    lane === 'stored' && !overlayActive
      ? withStoredNodeKeyBatch(editor, (resolveKey) =>
          admitList(editor, children, resolveKey)
        )
      : admitList(editor, children, (node) => {
          const candidate = getOrCreateNodeKey(node, editor, lane);

          if (overlayActive && hasOverlayNodeKey(node, editor, lane)) {
            usesOverlayKeys = true;
          }

          if (!used) return candidate;
          if (!used.has(candidate)) {
            used.add(candidate);
            return candidate;
          }

          const fresh = allocateNodeKey(editor);

          if (overlayActive) usesOverlayKeys = true;
          used.add(fresh);
          return fresh;
        }),
    editor
  );

  if (!usesOverlayKeys) register(editor, children, index, lane);
  return index;
};

/** @internal */
export const seedSnapshotIndex = (
  editor: Editor,
  children: readonly Descendant[],
  schema: CompiledEditorSchema
) => {
  applyPendingHydrateKeys(editor, children);
  const index = versionOf(
    withStoredNodeKeyBatch(editor, (resolveKey) =>
      admitList(editor, children, resolveKey, schema)
    ),
    editor
  );

  register(editor, children, index);
  return index;
};

const topologyOf = (
  index: SnapshotIndex,
  document: DocumentIndex,
  editor: Editor
) => {
  const known = TOPOLOGIES.get(index);

  if (known) return currentTopology(editor, known, document);
  if (index === EMPTY_RUNTIME_INDEX) {
    return admitList(editor, document, () => null);
  }

  return admitList(editor, document, (_node, path) => index.keyAt(path));
};

type InheritedIndexMeta = Readonly<{
  boundNodes: ReadonlyMap<object, NodeKey>;
  lane: ProjectionLane;
  needsPublishRemap: boolean;
  reboundKeys: readonly NodeKey[] | null;
}>;

const INHERITED_INDEX_META = new WeakMap<SnapshotIndex, InheritedIndexMeta>();

export const canPromoteInheritedSnapshotIndex = (
  index: SnapshotIndex,
  after: DocumentIndex,
  lane: ProjectionLane = 'stored'
): boolean => {
  const meta = INHERITED_INDEX_META.get(index);

  return (
    !!meta &&
    meta.lane === lane &&
    !meta.needsPublishRemap &&
    VERSION_DOCUMENTS.get(index)?.document.deref() === after
  );
};

export const promoteInheritedSnapshotIndex = (
  editor: Editor,
  index: SnapshotIndex,
  after: DocumentIndex,
  lane: ProjectionLane = 'stored',
  onKeyRebind?: (previousKey: NodeKey | null, nextKey: NodeKey) => void
): SnapshotIndex | null => {
  const meta = INHERITED_INDEX_META.get(index);

  if (
    !meta ||
    meta.lane !== lane ||
    meta.needsPublishRemap ||
    VERSION_DOCUMENTS.get(index)?.document.deref() !== after
  ) {
    return null;
  }

  const notified = onKeyRebind && meta.reboundKeys ? new Set<NodeKey>() : null;

  for (const [node, nodeKey] of meta.boundNodes) {
    const previousOwnKey = getOwnNodeKeyForLane(node, editor, lane);

    if (previousOwnKey !== nodeKey) {
      const previousKey =
        previousOwnKey ??
        (lane !== 'stored' ? getNodeKeyForNode(node, editor, lane) : null);

      if (previousKey !== null && previousKey !== nodeKey) {
        onKeyRebind?.(previousKey, nodeKey);
        notified?.add(previousKey);
        notified?.add(nodeKey);
      }
      setNodeKey(node, editor, nodeKey, lane, true);
    }
  }

  if (meta.reboundKeys && onKeyRebind) {
    for (const key of meta.reboundKeys) {
      if (!notified?.has(key)) {
        onKeyRebind(null, key);
      }
    }
  }

  return index;
};

type MappedSnapshotEntry = Readonly<{
  before: WeakRef<DocumentIndex>;
  reboundKeys: readonly NodeKey[] | null;
  result: SnapshotIndex;
}>;

const MAPPED = new WeakMap<
  SnapshotIndex,
  WeakMap<RootChange, WeakMap<DocumentIndex, Map<string, MappedSnapshotEntry>>>
>();

const EMPTY_NODE_KEY_SET: ReadonlySet<NodeKey> = new Set();

export const mapSnapshotIndexThroughChange = (
  before: DocumentIndex,
  after: DocumentIndex,
  change: RootChange,
  index: SnapshotIndex,
  editor: Editor,
  discardedNodeKeys: ReadonlySet<NodeKey> = EMPTY_NODE_KEY_SET,
  runtimeCandidates?: readonly DocumentChangeRuntimeCandidate[],
  binding: NodeKeyBinding = 'publish',
  lane: ProjectionLane = 'stored',
  isKeyLiveInOtherRoot?: (key: NodeKey, changedRootsOnly?: boolean) => boolean,
  hasMultipleChangedRoots = false,
  onKeyRebind?: (previousKey: NodeKey | null, nextKey: NodeKey) => void
): SnapshotIndex => {
  assertMappingLengths(before, after, change);
  let crossRootCollided = false;
  const checkOtherRoot = isKeyLiveInOtherRoot
    ? (key: NodeKey, changedRootsOnly?: boolean) => {
        const hit = isKeyLiveInOtherRoot(key, changedRootsOnly);

        if (hit) crossRootCollided = true;

        return hit;
      }
    : undefined;
  const repeatable =
    !hasMultipleChangedRoots &&
    !hasActiveSpecNodeKeyOverlay(editor) &&
    discardedNodeKeys.size === 0 &&
    (runtimeCandidates?.length ?? 0) === 0;
  const mappedKey = `${binding}:${lane}`;
  const known = repeatable
    ? MAPPED.get(index)?.get(change)?.get(after)?.get(mappedKey)
    : undefined;

  if (known && known.before.deref() === before) {
    if (known.reboundKeys) {
      for (const key of known.reboundKeys) onKeyRebind?.(null, key);
    }

    return known.result;
  }
  sequenceOf(index, before);
  countCoreWork('identityTransitions');
  const publishNodeKeys = binding !== 'inherited';
  const prevInheritedMeta = publishNodeKeys
    ? undefined
    : INHERITED_INDEX_META.get(index);
  const boundNodes = publishNodeKeys
    ? null
    : new Map<object, NodeKey>(prevInheritedMeta?.boundNodes);
  let needsPublishRemap = Boolean(prevInheritedMeta?.needsPublishRemap);
  let reboundKeys: Set<NodeKey> | null = prevInheritedMeta?.reboundKeys
    ? new Set<NodeKey>(prevInheritedMeta.reboundKeys)
    : null;
  const noteKeyRebind = (previousKey: NodeKey | null, nextKey: NodeKey) => {
    reboundKeys ??= new Set<NodeKey>();
    if (previousKey !== null) reboundKeys.add(previousKey);
    reboundKeys.add(nextKey);
    onKeyRebind?.(previousKey, nextKey);
  };
  const bindNodeKey = (node: object, owner: Editor, nodeKey: NodeKey) => {
    const previousKey = getNodeKeyForNode(node, owner, lane);

    if (previousKey !== null && previousKey !== nodeKey) {
      noteKeyRebind(previousKey, nodeKey);
    }
    if (publishNodeKeys) {
      setNodeKey(node, owner, nodeKey, lane);
      return;
    }
    if (!bindNodeKeyOnce(node, owner, nodeKey, lane)) {
      needsPublishRemap = true;
      return;
    }
    boundNodes?.set(node, nodeKey);
  };
  const sourceTopology = topologyOf(index, before, editor);
  const source =
    TOPOLOGIES.get(index) === sourceTopology
      ? index
      : versionOf(sourceTopology, editor);
  const segment: MappingSegment = { after, before, change };
  const builder = new TopologyBuilder(sourceTopology);
  const ownerAt = (parent: Path) => {
    if (parent.length === 0) return ROOT_LIST;
    const cell = builder.cellAt(parent);

    if (cell === undefined) {
      throw new Error(`Identity owner holds no node at [${parent}].`);
    }
    return cell;
  };
  const ancestors = new Map<string, Path>();
  const retyped = new Map<string, Path>();
  const keepAbove = (path: readonly number[]) => {
    for (let length = 1; length < path.length; length++) {
      const prefix = path.slice(0, length) as Path;

      ancestors.set(pathKey(prefix), prefix);
    }
  };
  const moved = getSegmentMove(segment);
  const movedCell = moved && builder.cellAt(moved.path);
  const movesWhole =
    !!moved &&
    movedCell !== undefined &&
    discardedNodeKeys.size === 0 &&
    (runtimeCandidates?.length ?? 0) === 0 &&
    after.node(moved.targetPath) === before.node(moved.path) &&
    preparedRuntimePlacementsFromSegment(segment).length === 0 &&
    !change
      .propertyChanges()
      .some(({ modifications }) =>
        modifications.some(
          ({ key }) => key === 'type' || builder.uniqueProperties.includes(key)
        )
      );
  let windows: readonly ChangeWindow[] = [];
  const assignments = new Map<string, NodeKey>();

  if (moved && movesWhole) {
    const sourceParent = moved.path.slice(0, -1) as Path;
    const targetParent = moved.targetPath.slice(0, -1) as Path;
    const mappedSourceParent =
      sourceParent.length === 0 ? [] : mapPathForward(segment, sourceParent);

    builder.deleteAt(ownerAt(sourceParent), getDefined(moved.path.at(-1)));
    builder.insertAt(
      ownerAt(targetParent),
      getDefined(moved.targetPath.at(-1)),
      getDefined(movedCell)
    );
    if (mappedSourceParent) keepAbove([...mappedSourceParent, 0]);
    keepAbove(moved.targetPath);
  } else {
    const found = changedWindowsOf(segment, (parent) =>
      builder.childCountOf(ownerAt(parent))
    );

    ({ windows } = found);
    for (const window of windows) keepAbove([...window.parentAfter, 0]);
    for (const { after: path } of found.retyped) {
      keepAbove(path);
      retyped.set(pathKey(path), path);
    }
  }
  const beforeWindows = indexWindowsByParent(windows, 'before');
  const afterWindows = indexWindowsByParent(windows, 'after');
  const inBefore = (path: readonly number[]) =>
    holdsAnyWindow(beforeWindows, path, 'before');
  const inAfter = (path: readonly number[]) =>
    holdsAnyWindow(afterWindows, path, 'after');
  const available: KeyAvailability = (nodeKey, targetPath) => {
    const held = source.pathOf(nodeKey);

    if (!held || inBefore(held)) return true;
    if (inAfter(targetPath)) return false;
    const target = mapPathForward(segment, held);

    if (!target || target.length !== targetPath.length) return !target;
    for (let i = 0; i < target.length; i += 1) {
      if (target[i] !== targetPath[i]) return false;
    }

    return true;
  };

  if (!movesWhole) {
    const placements = preparedRuntimePlacementsFromSegment(segment);
    const retainedPlacements = publishNodeKeys
      ? placements.filter(
          (placement) =>
            !placement.fromDeferredView ||
            placementKeysAdopted(placement, editor)
        )
      : placements;
    const retainedByParent = indexPlacementsByParent(retainedPlacements);
    const claimed = mapChangedNodeKeys(
      segment,
      source,
      editor,
      discardedNodeKeys,
      placements,
      binding,
      available,
      runtimeCandidates,
      lane,
      checkOtherRoot,
      publishNodeKeys
        ? undefined
        : () => {
            needsPublishRemap = true;
          },
      boundNodes
        ? (node, key) => {
            boundNodes.set(node, key);
          }
        : undefined,
      noteKeyRebind
    );
    const { usedNodeKeys } = claimed;

    for (const [path, nodeKey] of claimed.assignments) {
      assignments.set(path, nodeKey);
    }
    const claimedInside = new Set<string>();

    for (const targetKey of assignments.keys()) {
      const path = targetKey === '' ? [] : targetKey.split('.');

      for (let length = 1; length < path.length; length++) {
        claimedInside.add(path.slice(0, length).join('.'));
      }
    }
    const claimedInFlight = new Set<NodeKey>();
    const isFree = (nodeKey: NodeKey) =>
      !claimedInFlight.has(nodeKey) && builder.cellOfKey(nodeKey) === undefined;
    const usable = (nodeKey: NodeKey | null | undefined): nodeKey is NodeKey =>
      !!nodeKey &&
      !discardedNodeKeys.has(nodeKey) &&
      checkOtherRoot?.(nodeKey, source.pathOf(nodeKey) != null) !== true &&
      isFree(nodeKey);
    const keyOf: KeyOf = (node, path) => {
      countCoreWork('identityClaimsExamined');
      const claim = assignments.get(pathKey(path));
      let nodeKey: NodeKey | null = null;

      if (claim && isFree(claim)) {
        nodeKey = claim;
      } else {
        const own = getNodeKeyForNode(node, editor, lane);

        if (usable(own) && !(usedNodeKeys.has(own) && own !== claim)) {
          nodeKey = own;
        }
        if (!nodeKey && retainedByParent.size > 0) {
          forEachMatchingPlacement(
            retainedByParent,
            path,
            (placement, local) => {
              const prepared = getPreparedDocumentNodeKey(
                placement.slice,
                local
              );

              if (prepared && usable(prepared) && !usedNodeKeys.has(prepared)) {
                nodeKey = prepared;
                return true;
              }
              return false;
            }
          );
        }
        if (!nodeKey) {
          const sourcePath = mapPathBackward(segment, path);
          const inherited = sourcePath ? source.keyAt(sourcePath) : null;

          if (usable(inherited) && !usedNodeKeys.has(inherited)) {
            nodeKey = inherited;
          }
        }
        const existingKey = getNodeKeyForNode(node, editor, lane);
        const existingLiveElsewhere =
          existingKey !== null &&
          (usedNodeKeys.has(existingKey) ||
            claimedInFlight.has(existingKey) ||
            isKeyLiveInOtherRoot?.(existingKey) === true);

        if (!nodeKey) {
          if (publishNodeKeys) {
            if (existingLiveElsewhere) {
              nodeKey = allocateNodeKey(editor);
            } else {
              nodeKey = assignFreshNodeKey(node, editor, lane);
              if (existingKey !== null && existingKey !== nodeKey) {
                noteKeyRebind(existingKey, nodeKey);
              }
            }
          } else {
            nodeKey = allocateDraftNodeKey();
          }
        }
      }
      const existingKeyAfter = getNodeKeyForNode(node, editor, lane);
      const existingLiveElsewhereAfter =
        existingKeyAfter !== null &&
        existingKeyAfter !== nodeKey &&
        (usedNodeKeys.has(existingKeyAfter) ||
          claimedInFlight.has(existingKeyAfter) ||
          isKeyLiveInOtherRoot?.(existingKeyAfter) === true);

      claimedInFlight.add(nodeKey);
      if (existingKeyAfter !== nodeKey) {
        if (!existingLiveElsewhereAfter) {
          bindNodeKey(node, editor, nodeKey);
        } else if (existingKeyAfter !== null) {
          noteKeyRebind(existingKeyAfter, nodeKey);
        }
      }

      return nodeKey;
    };

    const parents = windows.map((window) =>
      window.parentBefore.length === 0
        ? ROOT_LIST
        : getDefined(builder.cellAt(window.parentBefore))
    );
    const hasPotentialSurvivor = windows.some((window) => {
      for (let i = window.loAfter; i <= window.hiAfter; i += 1) {
        if (
          getNodeKeyForNode(
            after.node([...window.parentAfter, i]),
            editor,
            lane
          ) !== null
        ) {
          return true;
        }
      }

      return false;
    });

    const removedCells: number[] = [];
    const survivors = hasPotentialSurvivor ? new Map<object, number>() : null;

    windows.forEach((window, at) => {
      const oldSpan = window.hiBefore - window.loBefore + 1;
      const newSpan = window.hiAfter - window.loAfter + 1;
      const shared = Math.min(oldSpan, newSpan);
      const owner = getDefined(parents[at]);

      if (oldSpan > WINDOW_PAGE && newSpan > WINDOW_PAGE) {
        countCoreWork('wholeListPasses');
      }

      if (oldSpan > shared) {
        const extracted = builder.extractRange(
          owner,
          window.loBefore + shared,
          oldSpan - shared
        );

        for (let i = 0; i < extracted.length; i += 1) {
          const cell = getDefined(extracted[i]);

          removedCells.push(cell);
          if (survivors) {
            survivors.set(
              before.node([
                ...window.parentBefore,
                window.loBefore + shared + i,
              ]),
              cell
            );
          }
        }
      }

      for (let offset = 0; offset < shared; offset += 1) {
        const cell = getDefined(
          builder.childAt(owner, window.loBefore + offset)
        );

        removedCells.push(cell);
        if (survivors) {
          survivors.set(
            before.node([...window.parentBefore, window.loBefore + offset]),
            cell
          );
        }
      }
    });

    const reused = windows.map(() => new Map<number, number>());
    const reusedCells = new Set<number>();

    if (survivors && survivors.size > 0) {
      const canReuseDescendants = (
        parentCell: number,
        parentNode: Descendant
      ): boolean => {
        const children = childrenOfNode(parentNode);

        if (!children) return true;

        for (let i = 0; i < children.length; i += 1) {
          const childCell = builder.childAt(parentCell, i);

          if (childCell === undefined) return false;
          const childNode = getDefined(children[i]);
          const childKey = builder.cell(childCell).key;

          if (
            !childKey ||
            discardedNodeKeys.has(childKey) ||
            checkOtherRoot?.(childKey, true) === true ||
            usedNodeKeys.has(childKey) ||
            getNodeKeyForNode(childNode, editor, lane) !== childKey ||
            !canReuseDescendants(childCell, childNode)
          ) {
            return false;
          }
        }

        return true;
      };
      const markReusedDescendants = (
        parentCell: number,
        parentNode: Descendant
      ) => {
        const children = childrenOfNode(parentNode);

        if (!children) return;

        for (let i = 0; i < children.length; i += 1) {
          const childCell = builder.childAt(parentCell, i);

          if (childCell === undefined) continue;
          const childKey = builder.cell(childCell).key;

          if (childKey) usedNodeKeys.add(childKey);
          markReusedDescendants(childCell, getDefined(children[i]));
        }
      };

      windows.forEach((window, at) => {
        const newSpan = window.hiAfter - window.loAfter + 1;

        for (let offset = 0; offset < newSpan; offset++) {
          const path = [...window.parentAfter, window.loAfter + offset] as Path;
          const node = after.node(path) as unknown as Descendant;
          const cell = survivors.get(node);

          if (cell === undefined) continue;
          const nodeKey = builder.cell(cell).key;
          const claim = assignments.get(pathKey(path));

          if (
            nodeKey &&
            !discardedNodeKeys.has(nodeKey) &&
            checkOtherRoot?.(nodeKey, true) !== true &&
            getNodeKeyForNode(node, editor, lane) === nodeKey &&
            (claim === undefined
              ? !usedNodeKeys.has(nodeKey)
              : claim === nodeKey) &&
            !claimedInside.has(pathKey(path)) &&
            canReuseDescendants(cell, node)
          ) {
            getDefined(reused[at]).set(offset, cell);
            reusedCells.add(cell);
            usedNodeKeys.add(nodeKey);
            markReusedDescendants(cell, node);
            survivors.delete(node);
          }
        }
      });
    }

    for (const cell of removedCells) {
      if (!reusedCells.has(cell)) builder.release(cell, reusedCells);
    }

    for (let at = windows.length - 1; at >= 0; at--) {
      const window = getDefined(windows[at]);
      const oldSpan = window.hiBefore - window.loBefore + 1;
      const newSpan = window.hiAfter - window.loAfter + 1;
      const shared = Math.min(oldSpan, newSpan);
      const owner = getDefined(parents[at]);
      const reusedAt = getDefined(reused[at]);

      for (let offset = 0; offset < shared; offset += 1) {
        const path = [...window.parentAfter, window.loAfter + offset] as Path;
        const cell =
          reusedAt.get(offset) ??
          builder.admit(after.node(path) as unknown as Descendant, path, keyOf);

        builder.replaceAt(owner, window.loAfter + offset, cell);
      }

      if (newSpan > shared) {
        const toInsert: number[] = [];

        for (let offset = shared; offset < newSpan; offset += 1) {
          const path = [...window.parentAfter, window.loAfter + offset] as Path;
          const cell =
            reusedAt.get(offset) ??
            builder.admit(
              after.node(path) as unknown as Descendant,
              path,
              keyOf
            );

          toInsert.push(cell);
        }
        builder.insertRange(owner, window.loAfter + shared, toInsert);
      }
    }
  }

  for (const [targetKey, nodeKey] of assignments) {
    if (targetKey === '' || ancestors.has(targetKey)) continue;
    const path = targetKey.split('.').map(Number);

    if (inAfter(path)) continue;
    const cell = builder.cellAt(path);

    if (
      cell !== undefined &&
      builder.cell(cell).key !== nodeKey &&
      builder.cellOfKey(nodeKey) === undefined
    ) {
      const previousCellKey = builder.cell(cell).key ?? null;

      builder.rekey(cell, nodeKey);
      noteKeyRebind(previousCellKey, nodeKey);
    }
  }
  const stampPath = (path: Path) => {
    const cell = getDefined(builder.cellAt(path));
    const node = after.node(path) as unknown as Descendant;
    const own = getNodeKeyForNode(node, editor, lane);

    builder.stamp(cell, node);
    const nodeKey = builder.cell(cell).key;

    if (nodeKey && own !== nodeKey) bindNodeKey(node, editor, nodeKey);
  };
  for (const path of ancestors.values()) stampPath(path);
  for (const path of retyped.values()) stampPath(path);

  const mapped = versionOf(builder.finish(), editor, after);

  if (boundNodes) {
    INHERITED_INDEX_META.set(mapped, {
      boundNodes,
      lane,
      needsPublishRemap: needsPublishRemap || crossRootCollided,
      reboundKeys: reboundKeys ? [...reboundKeys] : null,
    });
  }

  if (repeatable && !crossRootCollided) {
    let byChange = MAPPED.get(index);

    if (!byChange) {
      byChange = new WeakMap();
      MAPPED.set(index, byChange);
    }
    let byAfter = byChange.get(change);

    if (!byAfter) {
      byAfter = new WeakMap();
      byChange.set(change, byAfter);
    }
    let byVariant = byAfter.get(after);

    if (!byVariant) {
      byVariant = new Map();
      byAfter.set(after, byVariant);
    }
    byVariant.set(mappedKey, {
      before: new WeakRef(before),
      reboundKeys: reboundKeys ? [...reboundKeys] : null,
      result: mapped,
    });
  }

  return mapped;
};

/** @internal */
export const publishSnapshotIndex = (
  editor: Editor,
  children: ChildrenList,
  index: SnapshotIndex,
  lane: ProjectionLane = 'stored'
) => {
  if (registeredOwnVersion(editor, children, lane) !== index) {
    register(editor, children, index, lane);
  }
};

export const advancePathStableSnapshotIndex = (
  before: DocumentIndex,
  after: DocumentIndex,
  change: RootChange,
  index: SnapshotIndex,
  editor: Editor,
  runtimeCandidates?: readonly DocumentChangeRuntimeCandidate[],
  binding: NodeKeyBinding = 'publish',
  rerooted = false,
  lane: ProjectionLane = 'stored',
  candidatesComplete = false,
  isKeyLiveInOtherRoot?: (key: NodeKey, structural?: boolean) => boolean,
  onKeyRebind?: (previousKey: NodeKey | null, nextKey: NodeKey) => void
): SnapshotIndex => {
  assertMappingLengths(before, after, change);
  const forks = sequenceOf(index, before) === 'fork';
  const topology = topologyOf(index, before, editor);
  const source =
    TOPOLOGIES.get(index) === topology && !forks
      ? index
      : versionOf(topology, editor);
  const readKey = createTopologyKeyReader(topology);
  const fallback = () =>
    mapSnapshotIndexThroughChange(
      before,
      after,
      change,
      source,
      editor,
      EMPTY_NODE_KEY_SET,
      runtimeCandidates,
      binding,
      lane,
      isKeyLiveInOtherRoot,
      false,
      onKeyRebind
    );

  let keyed: Array<{ node: Descendant; nodeKey: NodeKey | null }> | null = null;

  if (runtimeCandidates && runtimeCandidates.length > 0) {
    keyed = new Array(runtimeCandidates.length);
    for (let i = 0; i < runtimeCandidates.length; i += 1) {
      const candidate = runtimeCandidates[i];
      const { path } = candidate;

      if (!candidatesComplete && after.node(path) !== candidate.node) {
        throw new Error(
          `Node key candidate at [${path}] does not belong to the published document.`
        );
      }
      const nodeKey = readKey(path);
      const currentNodeKey = getNodeKeyForNode(candidate.node, editor, lane);

      if (
        (nodeKey && isKeyLiveInOtherRoot?.(nodeKey)) ||
        (currentNodeKey !== null && currentNodeKey !== nodeKey)
      ) {
        return fallback();
      }
      keyed[i] = { node: candidate.node as unknown as Descendant, nodeKey };
    }
  }
  const prevInheritedMeta =
    binding === 'inherited' ? INHERITED_INDEX_META.get(index) : undefined;
  const boundNodes =
    binding === 'inherited'
      ? new Map<object, NodeKey>(prevInheritedMeta?.boundNodes)
      : null;
  let needsPublishRemap = Boolean(prevInheritedMeta?.needsPublishRemap);
  let inheritedReboundKeys: Set<NodeKey> | null = prevInheritedMeta?.reboundKeys
    ? new Set<NodeKey>(prevInheritedMeta.reboundKeys)
    : null;
  const bindNodeKey = (node: object, owner: Editor, nodeKey: NodeKey) => {
    const previousKey = getNodeKeyForNode(node, owner, lane);

    if (previousKey !== null && previousKey !== nodeKey) {
      if (binding === 'inherited') {
        inheritedReboundKeys ??= new Set<NodeKey>();
        inheritedReboundKeys.add(previousKey);
        inheritedReboundKeys.add(nodeKey);
      }
      onKeyRebind?.(previousKey, nodeKey);
    }
    if (binding !== 'inherited') {
      setNodeKey(node, owner, nodeKey, lane);
      return;
    }
    if (!bindNodeKeyOnce(node, owner, nodeKey, lane)) {
      needsPublishRemap = true;
      return;
    }
    boundNodes?.set(node, nodeKey);
  };

  if (!candidatesComplete) {
    const sealed = new Set<string>();
    const pendingBinds: Array<readonly [Descendant, NodeKey]> = [];
    let crossRootConflict = false;

    change.iterChangedRanges((_fromBefore, _toBefore, fromAfter, toAfter) => {
      if (crossRootConflict) return;
      for (const { path } of after.nodeRangesTouching(fromAfter, toAfter)) {
        for (let length = 1; length <= path.length; length++) {
          const prefix = path.slice(0, length) as Path;
          const key = pathKey(prefix);

          if (sealed.has(key)) continue;
          sealed.add(key);
          countCoreWork('identityClaimsExamined');
          const node = after.node(prefix) as unknown as Descendant;
          const nodeKey = readKey(prefix);
          const currentNodeKey = getNodeKeyForNode(node, editor, lane);

          if (
            (nodeKey && isKeyLiveInOtherRoot?.(nodeKey)) ||
            (currentNodeKey !== null && currentNodeKey !== nodeKey)
          ) {
            crossRootConflict = true;
            return;
          }
          if (nodeKey && currentNodeKey === null) {
            pendingBinds.push([node, nodeKey]);
          }
        }
      }
    });
    if (crossRootConflict) return fallback();
    for (const [node, nodeKey] of pendingBinds) {
      bindNodeKey(node, editor, nodeKey);
    }
  }
  if (keyed) {
    for (const { node, nodeKey } of keyed) {
      if (candidatesComplete) countCoreWork('identityClaimsExamined');
      if (nodeKey) bindNodeKey(node, editor, nodeKey);
    }
  }

  const advanced = rerooted
    ? versionOf(reorderRootOwners(topology), editor)
    : binding === 'inherited'
      ? versionOf(topology, editor)
      : source;
  const movedFrom =
    (advanced === index ? VERSION_DOCUMENTS.get(index)?.movedFrom : null) ??
    new WeakSet<DocumentIndex>();

  movedFrom.add(before);
  VERSION_DOCUMENTS.set(advanced, {
    document: new WeakRef(after),
    length: after.length,
    movedFrom,
  });
  if (boundNodes) {
    INHERITED_INDEX_META.set(advanced, {
      boundNodes,
      lane,
      needsPublishRemap,
      reboundKeys: inheritedReboundKeys ? [...inheritedReboundKeys] : null,
    });
  }
  return advanced;
};
