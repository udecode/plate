import type {
  AnyEditor as Editor,
  NodeKey,
  SnapshotIndex,
} from '../interfaces/editor';
import type { Descendant } from '../interfaces/node';
import type { Path } from '../interfaces/path';
import { failInvariant } from '../internal/fail-invariant';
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
import { jsonEqual } from './change/json';
import {
  compareRelocationPaths,
  groupRelocationCandidates,
  hasIndexedPathAncestor,
  type RelocationCandidate,
  type StructuralFingerprint,
} from './change/mapping';
import {
  isRootChangePositionReplaced,
  mapRootChangePositionBackward,
  type RootChange,
} from './change/root-change';
import {
  DOCUMENT_SLICE_DEFERRED_VIEWS,
  PreparedTokenSlice,
  getDocumentSliceNodeKeys,
  getPreparedDocumentSlice,
  getPreparedDocumentNodeKey,
  isDeferredPreparedDocumentSlice,
  type JsonNode,
} from './change/tokens';
import { registerRootSourceIdLookup } from './change/v4/lower';
import { isStructurallyImmutable } from './clone';
import {
  admitRoot,
  childrenOfNode,
  createTopologyKeyReader,
  type KeyOf,
  NO_ROOT_OWNERS,
  ROOT_LIST,
  type Topology,
  TopologyBuilder,
  topologyElements,
  topologyEntries,
  topologyHolding,
  topologyKeyAt,
  topologyMatchesUniqueValues,
  topologyPathOf,
  topologyRetained,
  reorderRootOwners,
  topologyRootKeys,
  topologyRootOwners,
  topologyUniqueDiff,
  topologyUniqueEntries,
} from './identity-owner';
import { getCompiledEditorSchema } from './plugin-registry';
import { profileCoreDuration } from './profiling';
import { MAIN_ROOT_KEY } from './public-root';
import {
  type CompiledEditorSchema,
  contentRootSlotsOf,
  internedUniquePropertiesOf,
} from './schema-compiler';
import {
  emptyUniqueHashMap,
  hashMapDelete,
  hashMapForEach,
  hashMapGet,
  hashMapSet,
  type UniqueHashMap,
  uniqueLookupKeyOf,
} from './unique-hash-map';
import { countCoreWork, withoutCountingWork } from './work';

const EMPTY_ENTRIES = Object.freeze([]) as ReadonlyArray<
  readonly [NodeKey, Path]
>;
export type InternalEditorRuntimeElementEntry = Readonly<{
  path: Path;
  nodeKey: NodeKey;
  type: string;
}>;

type ElementPathEntry = Readonly<{ path: Path; type: string }>;

const EMPTY_ELEMENT_ENTRIES = Object.freeze(
  []
) as readonly InternalEditorRuntimeElementEntry[];
const SNAPSHOT_ELEMENT_ENTRIES = new WeakMap<
  SnapshotIndex,
  (types: readonly string[]) => readonly InternalEditorRuntimeElementEntry[]
>();
const SNAPSHOT_INDEX_CACHED_PATHS = new WeakMap<
  SnapshotIndex,
  ReadonlyMap<NodeKey, Path | null>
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
  const cached = SNAPSHOT_INDEX_CACHED_PATHS.get(index)?.get(nodeKey);

  if (cached !== undefined) return cached !== null;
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

const createElementEntryQuery = (
  entriesByType: ReadonlyMap<string, readonly ElementPathEntry[]>,
  keyAt: (path: Path) => NodeKey | null
) => {
  const cache = new Map<string, readonly InternalEditorRuntimeElementEntry[]>();

  return (types: readonly string[]) => {
    const orderedTypes = [...new Set(types)].sort((left, right) =>
      left.localeCompare(right)
    );
    const key = orderedTypes.join('\u0000');
    const known = cache.get(key);

    if (known) return known;
    const entries = orderedTypes
      .flatMap((type) => entriesByType.get(type) ?? [])
      .flatMap(({ path, type }) => {
        const nodeKey = keyAt(path);

        return nodeKey
          ? [Object.freeze({ path, nodeKey, type })]
          : EMPTY_ELEMENT_ENTRIES;
      })
      .sort((left, right) => comparePaths(left.path, right.path));
    const frozen = Object.freeze(entries);

    cache.set(key, frozen);
    return frozen;
  };
};

export const pathKey = (path: Path) => {
  switch (path.length) {
    case 0: {
      return '';
    }
    case 1: {
      return String(path[0]);
    }
    case 2: {
      return `${path[0]}.${path[1]}`;
    }
    default: {
      return path.join('.');
    }
  }
};

export const buildSnapshotIndex = (
  editor: Editor,
  children: readonly Descendant[],
  parentPath: Path = [],
  lane: ProjectionLane = 'stored'
): SnapshotIndex => {
  countCoreWork('snapshotIndexes');
  const nodeKeyMark = getNodeKeyMark(editor);
  const idToPathCache = new Map<NodeKey, Path>();
  const pathToIdCache = new Map<string, NodeKey | null>();
  const elementEntriesByType = new Map<string, ElementPathEntry[]>();
  const collectElementPaths = (
    nodes: readonly Descendant[],
    pathPrefix: Path
  ) => {
    nodes.forEach((node, index) => {
      const path = Object.freeze([...pathPrefix, index]);

      if ('children' in node && Array.isArray(node.children)) {
        if (typeof node.type === 'string') {
          const entries = elementEntriesByType.get(node.type) ?? [];

          entries.push(Object.freeze({ path, type: node.type }));
          elementEntriesByType.set(node.type, entries);
        }
        collectElementPaths(node.children, path);
      }
    });
  };

  let materializedEntries: ReadonlyArray<readonly [NodeKey, Path]> | undefined;
  let activeChildren: readonly Descendant[] | null = children;
  let elementPathsCollected = false;
  const ensureElementPaths = () => {
    if (elementPathsCollected) return;

    collectElementPaths(getDefined(activeChildren), parentPath);
    elementPathsCollected = true;
  };
  const cache = (nodeKey: NodeKey, path: Path) => {
    const key = pathKey(path);
    const existingPath = idToPathCache.get(nodeKey);
    const existingNodeKey = pathToIdCache.get(key);

    if (
      (existingPath && pathKey(existingPath) !== key) ||
      (existingNodeKey && existingNodeKey !== nodeKey)
    ) {
      throw new Error(
        `Snapshot index node keys must be injective: ${nodeKey} at [${path}] conflicts with ${
          existingPath ? `[${existingPath}]` : existingNodeKey
        }.`
      );
    }

    const frozenPath = Object.freeze([...path]);

    idToPathCache.set(nodeKey, frozenPath);
    pathToIdCache.set(key, nodeKey);

    return frozenPath;
  };
  const nodeAt = (path: Path): Descendant | null => {
    if (
      path.length <= parentPath.length ||
      !parentPath.every((part, index) => path[index] === part)
    ) {
      return null;
    }

    let nodes = activeChildren;
    let node: Descendant | undefined;

    if (!nodes) return null;

    for (const index of path.slice(parentPath.length)) {
      node = nodes[index];
      if (!node) return null;
      nodes =
        'children' in node && Array.isArray(node.children) ? node.children : [];
    }

    return node ?? null;
  };
  const materialize = () => {
    if (materializedEntries) return materializedEntries;

    return profileCoreDuration('runtime-index-full-build', () => {
      ensureElementPaths();
      const entries: Array<readonly [NodeKey, Path]> = [];

      const visit = (nodes: readonly Descendant[], pathPrefix: Path) => {
        nodes.forEach((node, index) => {
          const path = [...pathPrefix, index] as Path;
          const nodeKey = getOrCreateNodeKey(node, editor, lane);
          const frozenPath = cache(nodeKey, path);

          entries.push(Object.freeze([nodeKey, frozenPath] as const));

          if ('children' in node && Array.isArray(node.children)) {
            visit(node.children, path);
          }
        });
      };

      visit(getDefined(activeChildren), parentPath);
      materializedEntries = Object.freeze(entries);
      activeChildren = null;

      return materializedEntries;
    });
  };
  const keyAt = (path: Path): NodeKey | null => {
    const key = pathKey(path);
    const cached = pathToIdCache.get(key);

    if (cached !== undefined) return cached;
    const node = nodeAt(path);

    if (!node) {
      pathToIdCache.set(key, null);
      return null;
    }

    const nodeKey = getNodeKeyForNode(node, editor, lane);

    if (!nodeKey) {
      materialize();

      return pathToIdCache.get(key) ?? null;
    }

    cache(nodeKey, path);

    return nodeKey;
  };

  const index = Object.freeze({
    entries: materialize,
    keyAt,
    pathOf: (nodeKey: NodeKey) => {
      const cached = idToPathCache.get(nodeKey);

      if (cached) return cached;

      materialize();

      return idToPathCache.get(nodeKey) ?? null;
    },
  });

  SNAPSHOT_INDEX_CACHED_PATHS.set(index, idToPathCache);
  NODE_KEY_MARKS.set(index, nodeKeyMark);

  const queryElements = createElementEntryQuery(elementEntriesByType, keyAt);

  SNAPSHOT_ELEMENT_ENTRIES.set(index, (types) => {
    if (types.length > 0) ensureElementPaths();
    return queryElements(types);
  });
  return index;
};

type MappingSegment = Readonly<{
  after: DocumentIndex;
  before: DocumentIndex;
  change: RootChange;
}>;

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

type ChildrenList =
  | DocumentIndex
  | NodeList<unknown>
  | readonly Descendant[]
  | readonly unknown[];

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

const forEachChild = (
  children: ChildrenList,
  visit: (node: Descendant, index: number) => void
) => {
  if (children instanceof DocumentIndex) {
    children.nodes.forEach((node, index) =>
      visit(node as unknown as Descendant, index)
    );
  } else {
    (children as NodeList<unknown>).forEach((node, index) =>
      visit(node as Descendant, index)
    );
  }
};

const admitList = (
  editor: Editor,
  children: ChildrenList,
  keyOf: KeyOf,
  schema = getCompiledEditorSchema(editor)
) =>
  admitRoot(
    { forEach: (visit) => forEachChild(children, visit) },
    keyOf,
    internedUniquePropertiesOf(schema),
    contentRootSlotsOf(schema)
  );

const nodeListOf = (children: ChildrenList) =>
  children instanceof DocumentIndex
    ? children.nodes
    : DocumentIndex.nodesOf(children);

const REINDEXED = new WeakMap<
  NodeList<unknown>,
  WeakMap<Topology, readonly Topology[]>
>();

const reindexesOf = (topology: Topology, children: ChildrenList) =>
  REINDEXED.get(nodeListOf(children))?.get(topology) ?? [];

const currentTopology = (
  editor: Editor,
  topology: Topology,
  children: ChildrenList,
  schema = getCompiledEditorSchema(editor)
) => {
  const properties = internedUniquePropertiesOf(schema);
  const contentRoots = contentRootSlotsOf(schema);
  const indexes = (held: Topology) =>
    held.uniqueProperties === properties &&
    held.contentRoots.signature === contentRoots.signature;

  if (indexes(topology)) return topology;
  const held = reindexesOf(topology, children);
  let reindexed = held.find(indexes);

  if (!reindexed) {
    const builder = new TopologyBuilder(topology);
    const nodes: Descendant[] = [];

    forEachChild(children, (node) => nodes.push(node));
    builder.reindex(properties, contentRoots, nodes);
    reindexed = builder.finish();
    const list = nodeListOf(children);
    const byTopology = REINDEXED.get(list) ?? new WeakMap();

    byTopology.set(topology, [...held, reindexed]);
    REINDEXED.set(list, byTopology);
  }

  return reindexed;
};

/**
 * Where the elements of one root's index name content roots, in reading
 * order. Every version that keeps its topology's placement returns the same
 * list.
 *
 * @internal
 */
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

/** @internal */
export const inDocumentOrder = <T extends Readonly<{ path: Path }>>(
  holders: T[]
) => holders.sort((left, right) => comparePaths(left.path, right.path));

const occurrence = (property: string, key: string, place: string) =>
  `${property} ${JSON.stringify(key)} at ${place}`;

const walkUniqueValues = (
  root: string,
  children: ChildrenList,
  properties: readonly string[],
  found: (property: string, key: string, path: Path) => void
) => {
  const visit = (node: Descendant, path: Path) => {
    const nodes = childrenOfNode(node);

    if (!nodes) return;
    for (const property of properties) {
      if (node[property] === undefined) continue;
      const key = uniqueLookupKeyOf(node[property]);

      if (key === null) {
        failInvariant(
          `Root ${root} stores a ${property} at [${path}] that gets no key.`
        );
      }
      found(property, key, path);
    }
    nodes.forEach((child, at) => visit(child, [...path, at]));
  };

  forEachChild(children, (node, at) => visit(node, [at]));
};

const assertMapMatchesWalk = (
  root: string,
  children: ChildrenList,
  held: Topology
) => {
  const walked = new Map<string, number>();

  walkUniqueValues(
    root,
    children,
    held.uniqueProperties,
    (property, key, path) => {
      const row = occurrence(property, key, `[${path}]`);

      walked.set(row, (walked.get(row) ?? 0) + 1);
    }
  );
  for (const { key, path, property } of topologyUniqueEntries(held)) {
    const row = occurrence(
      property,
      key,
      path ? `[${path}]` : 'a released cell'
    );
    const count = walked.get(row) ?? 0;

    if (count === 0) {
      failInvariant(
        `The map of root ${root} lists ${row}, which a walk of the root does not find.`
      );
    }
    if (count === 1) walked.delete(row);
    else walked.set(row, count - 1);
  }
  const [unlisted] = walked.keys();

  if (unlisted !== undefined) {
    failInvariant(
      `A walk of root ${root} finds ${unlisted}, which its map does not list.`
    );
  }
};

const VERIFIED_UNIQUE_MAPS = new WeakMap<Topology, WeakSet<object>>();
const VERIFIED_ROOT_DIRECTORIES = new WeakMap<
  RootDirectory,
  Readonly<{
    named: ReadonlyArray<readonly [root: string, list: object]>;
    properties: readonly string[];
  }>
>();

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
  const list = nodeListOf(children);
  const cacheable =
    children instanceof DocumentIndex || isStructurallyImmutable(list);

  withoutCountingWork(() => {
    for (const held of [topology, ...reindexesOf(topology, children)]) {
      if (!held.uniqueProperties.length) continue;
      if (cacheable && VERIFIED_UNIQUE_MAPS.get(held)?.has(list)) {
        continue;
      }
      if (!topologyMatchesUniqueValues(held, list as NodeList<Descendant>)) {
        assertMapMatchesWalk(root, children, held);
      }
      if (cacheable) {
        let verified = VERIFIED_UNIQUE_MAPS.get(held);

        if (!verified) {
          verified = new WeakSet();
          VERIFIED_UNIQUE_MAPS.set(held, verified);
        }
        verified.add(list);
      }
    }
  });
};

/** @internal */
export const uniqueTopologyOf = (
  editor: Editor,
  index: SnapshotIndex,
  children: ChildrenList,
  schema?: CompiledEditorSchema
): Topology | null => {
  const stored = TOPOLOGIES.get(index);

  return stored ? currentTopology(editor, stored, children, schema) : null;
};

type RootSet = string | UniqueHashMap<true>;

/**
 * The named roots of one document version that hold each unique value, taken
 * from their maps. The main root's values stay out of it. A committed version
 * holds each value once, but a draft can hold one value in two roots.
 *
 * @internal
 */
export type RootDirectory = Readonly<{
  /** For each unique property, the named roots that hold each value's key. */
  roots: ReadonlyArray<UniqueHashMap<RootSet>>;
  /** Each named root's key structure as the directory last took it in. */
  takenIn: UniqueHashMap<Topology>;
  uniqueProperties: readonly string[];
}>;

/** @internal */
export const emptyRootDirectory = (editor: Editor): RootDirectory => {
  const uniqueProperties = internedUniquePropertiesOf(
    getCompiledEditorSchema(editor)
  );

  return Object.freeze({
    roots: Object.freeze(
      uniqueProperties.map(() => emptyUniqueHashMap<RootSet>())
    ),
    takenIn: emptyUniqueHashMap<Topology>(),
    uniqueProperties,
  });
};

const joinRoot = (held: RootSet | undefined, root: string, edit: object) => {
  if (held === undefined) return root;
  const set =
    typeof held === 'string'
      ? hashMapSet(emptyUniqueHashMap<true>(), held, true, edit)
      : held;

  return hashMapSet(set, root, true, edit);
};

const leaveRoot = (held: RootSet, root: string, edit: object) => {
  if (typeof held === 'string') return undefined;
  const rest = hashMapDelete(held, root, edit);
  const others: string[] = [];

  hashMapForEach(rest, (other) => others.push(other));
  return others.length > 1 ? rest : others[0];
};

/**
 * Reads only the parts of the root's maps that the version in
 * `directory.takenIn` does not share, and writes only for a value the root
 * starts or stops holding.
 *
 * @internal
 */
export const advanceRootDirectory = (
  editor: Editor,
  directory: RootDirectory,
  root: string,
  children: ChildrenList | null,
  index?: SnapshotIndex
): RootDirectory => {
  if (root === MAIN_ROOT_KEY) return directory;
  const topology =
    children &&
    uniqueTopologyOf(
      editor,
      index ?? snapshotIndexOf(editor, children),
      children
    );
  const source = hashMapGet(directory.takenIn, root) ?? null;

  if (source?.holders === topology?.holders) return directory;
  if (topology && topology.uniqueProperties !== directory.uniqueProperties) {
    throw new Error(
      `Root ${root} keys other unique properties than its document's root directory.`
    );
  }
  const edit = {};
  const roots = [...directory.roots];

  topologyUniqueDiff(source, topology, (at, key, holds) => {
    countCoreWork('uniqueDirectoryWrites');
    const held = hashMapGet(roots[at], key);
    const next = holds
      ? joinRoot(held, root, edit)
      : held && leaveRoot(held, root, edit);

    roots[at] =
      next === undefined
        ? hashMapDelete(roots[at], key, edit)
        : hashMapSet(roots[at], key, next, edit);
  });

  return Object.freeze({
    roots: Object.freeze(roots),
    takenIn: topology
      ? hashMapSet(directory.takenIn, root, topology, edit)
      : hashMapDelete(directory.takenIn, root, edit),
    uniqueProperties: directory.uniqueProperties,
  });
};

/** @internal */
export const rootsHoldingValue = (
  directory: RootDirectory,
  property: string,
  value: unknown
): readonly string[] => {
  const at = directory.uniqueProperties.indexOf(property);
  const key = uniqueLookupKeyOf(value);
  const held =
    at === -1 || key === null
      ? undefined
      : hashMapGet(directory.roots[at], key);
  const roots: string[] = [];

  if (typeof held === 'string') roots.push(held);
  else if (held) hashMapForEach(held, (root) => roots.push(root));
  return roots;
};

/**
 * Throws unless `directory` names, for each unique value, exactly the named
 * roots whose walk holds it.
 *
 * @internal
 */
export const assertRootDirectory = (
  editor: Editor,
  named: ReadonlyArray<readonly [root: string, children: ChildrenList]>,
  directory: RootDirectory | undefined
) => {
  const properties = internedUniquePropertiesOf(
    getCompiledEditorSchema(editor)
  );
  const namedLists = directory
    ? named.map(([root, children]) => [root, nodeListOf(children)] as const)
    : null;
  const cacheable =
    directory !== undefined &&
    namedLists !== null &&
    named.every(
      ([, children], at) =>
        children instanceof DocumentIndex ||
        isStructurallyImmutable(namedLists[at][1])
    );

  if (cacheable && namedLists) {
    const verified = VERIFIED_ROOT_DIRECTORIES.get(directory);

    if (
      verified &&
      verified.properties === properties &&
      verified.named.length === namedLists.length &&
      verified.named.every(
        ([root, list], at) =>
          root === namedLists[at][0] && list === namedLists[at][1]
      )
    ) {
      return;
    }
  }
  const membership = (property: string, key: string, root: string) =>
    `${property} ${JSON.stringify(key)} in root ${root}`;

  withoutCountingWork(() => {
    const walked = new Set<string>();
    const name = (property: string, key: string, root: string) => {
      const row = membership(property, key, root);

      if (!walked.delete(row)) {
        failInvariant(
          `The root directory names ${row}, which a walk of that root does not find.`
        );
      }
    };

    if (properties.length > 0) {
      for (const [root, children] of named) {
        walkUniqueValues(root, children, properties, (property, key) =>
          walked.add(membership(property, key, root))
        );
      }
    }
    directory?.roots.forEach((byKey, at) => {
      const property = directory.uniqueProperties[at];

      hashMapForEach(byKey, (key, held) => {
        if (typeof held === 'string') name(property, key, held);
        else hashMapForEach(held, (root) => name(property, key, root));
      });
    });
    const [unnamed] = walked;

    if (unnamed !== undefined) {
      failInvariant(
        `A walk finds ${unnamed}, which the root directory does not name.`
      );
    }
    if (cacheable && namedLists) {
      VERIFIED_ROOT_DIRECTORIES.set(directory, {
        named: namedLists.map(([root, list]) => [root, list]),
        properties,
      });
    }
  });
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

const assertMappingLengths = (
  before: DocumentIndex,
  after: DocumentIndex,
  change: RootChange
) => {
  if (change.length !== before.length) {
    throw new Error(
      `Snapshot index change source length ${change.length} does not match document length ${before.length}.`
    );
  }
  if (change.newLength !== after.length) {
    throw new Error(
      `Snapshot index change target length ${change.newLength} does not match document length ${after.length}.`
    );
  }
};

const SEGMENT_MOVES = new WeakMap<
  MappingSegment,
  ReturnType<RootChange['movedNode']>
>();
const SEGMENT_RELOCATIONS = new WeakMap<
  MappingSegment,
  ReadonlyArray<Readonly<{ path: Path; targetPath: Path }>>
>();
let nextDraftNodeKeyOrdinal = 0;

const allocateDraftNodeKey = (): NodeKey => {
  const ordinal = nextDraftNodeKeyOrdinal;

  nextDraftNodeKeyOrdinal += 1;

  return `d${ordinal.toString(36)}` as NodeKey;
};

const getSegmentMove = (segment: MappingSegment) => {
  if (SEGMENT_MOVES.has(segment)) return SEGMENT_MOVES.get(segment) ?? null;

  const move = segment.change.movedNode(segment.before);

  SEGMENT_MOVES.set(segment, move);

  return move;
};

const SEGMENT_MAY_RELOCATE = new WeakMap<MappingSegment, boolean>();

const segmentMayRelocate = (segment: MappingSegment) => {
  let mayRelocate = SEGMENT_MAY_RELOCATE.get(segment);

  if (mayRelocate === undefined) {
    countCoreWork('relocationReads');
    mayRelocate = segment.change.data.some(
      (data) =>
        data instanceof PreparedTokenSlice &&
        !getPreparedDocumentSlice(data) &&
        !isDeferredPreparedDocumentSlice(data) &&
        data.tokens.some((token) => token.kind === 'open')
    );
    SEGMENT_MAY_RELOCATE.set(segment, mayRelocate);
  }

  return mayRelocate;
};

const keepsNodeInPlace = (
  before: DocumentIndex,
  after: DocumentIndex,
  path: readonly number[]
) => {
  const shares = (left: JsonNode, right: JsonNode): boolean => {
    if (left === right) return true;
    if (!left.children || !right.children) return false;
    const rightChildren = right.children;

    return left.children.some(
      (child, index) =>
        index < rightChildren.length && shares(child, rightChildren[index])
    );
  };
  const left = before.find(path);
  const right = after.find(path);

  return !!left && !!right && shares(left, right);
};

const getSegmentRelocations = (segment: MappingSegment) => {
  let relocations = SEGMENT_RELOCATIONS.get(segment);

  if (relocations) return relocations;
  const moved = getSegmentMove(segment);

  if (moved) {
    relocations = Object.freeze([
      Object.freeze({
        path: [...moved.path] as Path,
        targetPath: [...moved.targetPath] as Path,
      }),
    ]);
    SEGMENT_RELOCATIONS.set(segment, relocations);
    return relocations;
  }
  const beforeRanges: Array<readonly [number, number]> = [];
  const afterRanges: Array<readonly [number, number]> = [];

  segment.change.iterChangedRanges((fromA, toA, fromB, toB) => {
    beforeRanges.push([fromA, toA]);
    afterRanges.push([fromB, toB]);
  });
  type Straddler = { length: number; path: readonly number[] };
  const touching = (
    document: DocumentIndex,
    ranges: ReadonlyArray<readonly [number, number]>
  ) => {
    const inside = new Map<string, RelocationCandidate & { length: number }>();
    const straddling = new Map<string, Straddler>();

    for (const [from, to] of ranges) {
      for (const range of document.nodeRangesTouching(from, to)) {
        const key = pathKey(range.path);

        if (range.from >= from && range.to <= to) {
          if (!inside.has(key)) {
            countCoreWork('identityClaimsExamined');
            inside.set(key, {
              length: range.to - range.from,
              node: document.node(range.path),
              path: range.path,
            });
          }
        } else if (!straddling.has(key)) {
          straddling.set(key, {
            length: range.to - range.from,
            path: range.path,
          });
        }
      }
    }

    return { inside, straddling };
  };
  const emptyRelocations = () => {
    relocations = Object.freeze([]);
    SEGMENT_RELOCATIONS.set(segment, relocations);
    return relocations;
  };
  const beforeTouching = touching(segment.before, beforeRanges);

  if (
    beforeTouching.inside.size === 0 &&
    beforeTouching.straddling.size === 0
  ) {
    return emptyRelocations();
  }
  const afterTouching = touching(segment.after, afterRanges);

  if (afterTouching.inside.size === 0 && afterTouching.straddling.size === 0) {
    return emptyRelocations();
  }
  const lengthsOf = (found: ReturnType<typeof touching>) =>
    new Set(
      [...found.inside.values(), ...found.straddling.values()].map(
        ({ length }) => length
      )
    );
  const contained = (
    document: DocumentIndex,
    found: ReturnType<typeof touching>,
    otherLengths: ReadonlySet<number>
  ) => {
    const candidates: RelocationCandidate[] = [];

    for (const entry of found.inside.values()) {
      if (otherLengths.has(entry.length)) candidates.push(entry);
    }

    for (const straddler of found.straddling.values()) {
      if (!otherLengths.has(straddler.length)) continue;
      countCoreWork('identityClaimsExamined');
      candidates.push({
        node: document.node(straddler.path),
        path: straddler.path,
      });
    }

    return candidates;
  };
  const beforeCandidates = contained(
    segment.before,
    beforeTouching,
    lengthsOf(afterTouching)
  );

  if (beforeCandidates.length === 0) {
    return emptyRelocations();
  }
  const afterCandidates = contained(
    segment.after,
    afterTouching,
    lengthsOf(beforeTouching)
  );

  if (afterCandidates.length === 0) {
    return emptyRelocations();
  }
  const fingerprints = new WeakMap<object, StructuralFingerprint>();
  const beforeBuckets = groupRelocationCandidates(
    beforeCandidates,
    fingerprints
  );
  const afterBuckets = groupRelocationCandidates(afterCandidates, fingerprints);
  const candidates: Array<{ path: Path; targetPath: Path }> = [];

  for (const [key, sourceGroups] of beforeBuckets) {
    const targetGroups = afterBuckets.get(key);

    if (!targetGroups) continue;
    for (const sourceGroup of sourceGroups) {
      if (sourceGroup.candidates.length !== 1) continue;
      const targetGroup = targetGroups.find((group) =>
        jsonEqual(sourceGroup.node, group.node)
      );

      if (!targetGroup || targetGroup.candidates.length !== 1) continue;
      const source = sourceGroup.candidates[0];
      const target = targetGroup.candidates[0];

      if (pathKey(source.path) === pathKey(target.path)) {
        continue;
      }
      if (
        keepsNodeInPlace(segment.before, segment.after, source.path) ||
        keepsNodeInPlace(segment.before, segment.after, target.path)
      ) {
        continue;
      }
      candidates.push({
        path: [...source.path] as Path,
        targetPath: [...target.path] as Path,
      });
    }
  }
  candidates.sort(
    (left, right) =>
      left.path.length - right.path.length ||
      compareRelocationPaths(left.path, right.path)
  );
  const selected: Array<Readonly<{ path: Path; targetPath: Path }>> = [];
  const selectedSources = new Set<string>();
  const selectedTargets = new Set<string>();

  for (const candidate of candidates) {
    if (
      hasIndexedPathAncestor(selectedSources, candidate.path) ||
      hasIndexedPathAncestor(selectedTargets, candidate.targetPath)
    ) {
      continue;
    }
    selected.push(Object.freeze(candidate));
    selectedSources.add(pathKey(candidate.path));
    selectedTargets.add(pathKey(candidate.targetPath));
  }
  relocations = Object.freeze(selected);
  SEGMENT_RELOCATIONS.set(segment, relocations);

  return relocations;
};

const mapRelocatedPath = (
  segment: MappingSegment,
  path: Path,
  direction: 'backward' | 'forward'
): Path | null => {
  if (!segmentMayRelocate(segment)) return null;

  for (const relocation of getSegmentRelocations(segment)) {
    const source =
      direction === 'forward' ? relocation.path : relocation.targetPath;
    const target =
      direction === 'forward' ? relocation.targetPath : relocation.path;

    if (
      path.length >= source.length &&
      source.every((part, depth) => path[depth] === part)
    ) {
      return [...target, ...path.slice(source.length)] as Path;
    }
  }

  return null;
};

const mapPathForward = (segment: MappingSegment, path: Path): Path | null => {
  const moved = getSegmentMove(segment);

  if (
    moved &&
    path.length >= moved.path.length &&
    moved.path.every((part, depth) => path[depth] === part)
  ) {
    return [...moved.targetPath, ...path.slice(moved.path.length)] as Path;
  }

  let position: number;

  try {
    position = segment.before.nodeRange(path).from;
  } catch {
    return null;
  }

  if (isRootChangePositionReplaced(segment.change, position, 'before')) {
    return mapRelocatedPath(segment, path, 'forward');
  }

  const mapped = segment.change.mapPos(position, 1, 'after');

  if (mapped === null) return mapRelocatedPath(segment, path, 'forward');
  const entry = segment.after.nodeStartingAt(mapped);

  return entry?.from === mapped
    ? ([...entry.path] as Path)
    : mapRelocatedPath(segment, path, 'forward');
};

// The inverse's move and relocations are this segment's, read the other way,
// so a path maps back through the sections without inverting the change.
const mapPathBackward = (segment: MappingSegment, path: Path): Path | null => {
  const moved = getSegmentMove(segment);

  if (
    moved &&
    path.length >= moved.targetPath.length &&
    moved.targetPath.every((part, depth) => path[depth] === part)
  ) {
    return [...moved.path, ...path.slice(moved.targetPath.length)] as Path;
  }

  let position: number;

  try {
    position = segment.after.nodeRange(path).from;
  } catch {
    return null;
  }

  if (isRootChangePositionReplaced(segment.change, position, 'after')) {
    return mapRelocatedPath(segment, path, 'backward');
  }

  const mapped = mapRootChangePositionBackward(
    segment.change,
    position,
    1,
    'after'
  );

  if (mapped === null) return mapRelocatedPath(segment, path, 'backward');
  const entry = segment.before.nodeStartingAt(mapped);

  return entry?.from === mapped
    ? ([...entry.path] as Path)
    : mapRelocatedPath(segment, path, 'backward');
};

type PreparedRuntimePlacement = Readonly<{
  fromDeferredView: boolean;
  index: number;
  offset: number;
  parentPath: Path;
  rootCount: number;
  slice: PreparedTokenSlice;
}>;

const placementKeysAdopted = (
  placement: PreparedRuntimePlacement,
  editor: Editor
) => {
  const nodes = getPreparedDocumentSlice(placement.slice)?.nodes;

  return [placement.offset, placement.offset + placement.rootCount - 1].some(
    (offset) => {
      const node = nodes?.[offset];

      return (
        node !== undefined &&
        getNodeKeyForNode(node, editor) ===
          getPreparedDocumentNodeKey(placement.slice, [offset])
      );
    }
  );
};

const preparedRuntimePlacementsFromSegment = (
  segment: MappingSegment
): readonly PreparedRuntimePlacement[] => {
  const placements: PreparedRuntimePlacement[] = [];
  let position = 0;

  for (
    let sectionIndex = 0, dataIndex = 0;
    sectionIndex < segment.change.sections.length;
    dataIndex++
  ) {
    const length = segment.change.sections[sectionIndex];

    sectionIndex += 1;
    const inserted = segment.change.sections[sectionIndex];

    sectionIndex += 1;
    const data = segment.change.data[dataIndex];
    const outputLength = inserted < 0 ? length : inserted;
    const slice =
      inserted >= 0 && data instanceof PreparedTokenSlice ? data : null;
    const view = slice && DOCUMENT_SLICE_DEFERRED_VIEWS.get(slice);
    const viewSource = view ? getPreparedDocumentSlice(view.source) : undefined;

    if (slice && view && viewSource && inserted === slice.length) {
      const roots = viewSource.index;
      let first = roots.locate(view.from);

      if (first >= 0 && roots.startOf(first) < view.from) first += 1;
      let count = 0;

      if (first >= 0) {
        while (
          first + count < viewSource.nodes.length &&
          roots.startOf(first + count) +
            getDefined(roots.at(first + count)).length <=
            view.to
        ) {
          count += 1;
        }
      }
      const entry =
        count > 0
          ? segment.after.nodeStartingAt(
              position + roots.startOf(first) - view.from
            )
          : null;

      if (entry) {
        const firstPath = [...entry.path] as Path;
        const parentPath = firstPath.slice(0, -1) as Path;
        const index = getDefined(firstPath.at(-1));

        if (
          segment.after.node(firstPath) === viewSource.nodes[first] &&
          segment.after.node([...parentPath, index + count - 1] as Path) ===
            viewSource.nodes[first + count - 1]
        ) {
          placements.push(
            Object.freeze({
              fromDeferredView: true,
              index,
              offset: first,
              parentPath: Object.freeze(parentPath),
              rootCount: count,
              slice: view.source,
            })
          );
        }
      }
    }

    if (inserted >= 0 && data instanceof PreparedTokenSlice) {
      const prepared = getPreparedDocumentSlice(data);
      const boundary =
        prepared && prepared.nodes.length > 0
          ? segment.after.childBoundaryAt(position)
          : null;

      if (prepared && boundary && inserted === data.length) {
        const firstPath = [...boundary.parentPath, boundary.index] as Path;
        const lastPath = [
          ...boundary.parentPath,
          boundary.index + prepared.nodes.length - 1,
        ] as Path;

        if (
          segment.after.node(firstPath) === prepared.nodes[0] &&
          segment.after.node(lastPath) === prepared.nodes.at(-1)
        ) {
          placements.push(
            Object.freeze({
              fromDeferredView: false,
              index: boundary.index,
              offset: 0,
              parentPath: Object.freeze([...boundary.parentPath]),
              rootCount: prepared.nodes.length,
              slice: data,
            })
          );
        }
      }
    }

    position += outputLength;
  }

  return Object.freeze(placements);
};

const preparedLocalPath = (
  placement: PreparedRuntimePlacement,
  originPath: Path
): Path | null => {
  if (
    originPath.length <= placement.parentPath.length ||
    !placement.parentPath.every((part, depth) => originPath[depth] === part)
  ) {
    return null;
  }
  const rootIndex = originPath[placement.parentPath.length] - placement.index;

  if (rootIndex < 0 || rootIndex >= placement.rootCount) return null;

  return [
    rootIndex + placement.offset,
    ...originPath.slice(placement.parentPath.length + 1),
  ];
};

const indexPlacementsByParent = (
  placements: readonly PreparedRuntimePlacement[]
) => {
  const byParent = new Map<string, PreparedRuntimePlacement[]>();

  for (const placement of placements) {
    const key = pathKey(placement.parentPath);
    const list = byParent.get(key);

    if (list) list.push(placement);
    else byParent.set(key, [placement]);
  }

  return byParent;
};

const forEachMatchingPlacement = (
  byParent: ReadonlyMap<string, readonly PreparedRuntimePlacement[]>,
  originPath: Path,
  visit: (placement: PreparedRuntimePlacement, local: Path) => boolean
): boolean => {
  if (byParent.size === 0 || originPath.length === 0) return false;

  let key = '';

  for (let depth = 0; depth < originPath.length; depth++) {
    const list = byParent.get(key);

    if (list) {
      for (const placement of list) {
        const local = preparedLocalPath(placement, originPath);

        if (local && visit(placement, local)) return true;
      }
    }
    key = depth === 0 ? `${originPath[0]}` : `${key}.${originPath[depth]}`;
  }

  return false;
};

const comparePaths = (left: Path, right: Path) => {
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const difference = left[index] - right[index];

    if (difference !== 0) return difference;
  }

  return left.length - right.length;
};

const orderPaths = (paths: Iterable<Path>) => {
  const ordered = [...paths];

  for (let index = 1; index < ordered.length; index++) {
    if (comparePaths(ordered[index - 1], ordered[index]) > 0) {
      return ordered.sort(comparePaths);
    }
  }

  return ordered;
};

type KeyAvailability = (nodeKey: NodeKey, targetPath: Path) => boolean;

const mapChangedNodeKeys = (
  segment: MappingSegment,
  index: SnapshotIndex,
  editor: Editor,
  discarded: ReadonlySet<NodeKey>,
  preparedRuntimePlacements: readonly PreparedRuntimePlacement[],
  binding: NodeKeyBinding,
  available: KeyAvailability,
  runtimeCandidates?: readonly DocumentChangeRuntimeCandidate[],
  lane: ProjectionLane = 'stored',
  isKeyLiveInOtherRoot?: (key: NodeKey, changedRootsOnly?: boolean) => boolean,
  onPublishRemapNeeded?: () => void,
  onBoundNode?: (node: object, key: NodeKey) => void,
  onKeyRebind?: (previousKey: NodeKey | null, nextKey: NodeKey) => void
) => {
  const publishNodeKeys = binding !== 'inherited';
  const sourcePaths = new Map<string, Path>();
  const targetPaths = new Map<string, Path>();
  const addTouching = (
    document: DocumentIndex,
    paths: Map<string, Path>,
    from: number,
    to: number,
    boundaries = false
  ) => {
    if (!boundaries) {
      document.forEachNodeTouching(from, to, (path) => {
        const key = pathKey(path);

        if (!paths.has(key)) {
          countCoreWork('pathComponents', path.length);
          paths.set(key, [...path] as Path);
        }
      });

      return;
    }
    for (const position of from === to ? [from] : [from, to]) {
      document.forEachNodeTouching(position, position, (path) => {
        const key = pathKey(path);

        if (!paths.has(key)) {
          countCoreWork('pathComponents', path.length);
          paths.set(key, [...path] as Path);
        }
      });
    }
  };

  // A node wholly inside a section that deletes and inserts nothing is gone,
  // and only a relocation, added below, carries its key on, so such a section
  // reads only the nodes at its ends.
  for (
    let section = 0, position = 0;
    section < segment.change.sections.length;
    section += 2
  ) {
    const length = segment.change.sections[section];
    const inserted = segment.change.sections[section + 1];

    if (inserted !== -1) {
      addTouching(
        segment.before,
        sourcePaths,
        position,
        position + length,
        inserted === 0
      );
    }
    position += length;
  }
  const placedSpans = preparedRuntimePlacements
    .map(
      ({ index: first, parentPath, rootCount }) =>
        [
          segment.after.childPosition(parentPath, first),
          segment.after.childPosition(parentPath, first + rootCount),
        ] as const
    )
    .sort(([a], [b]) => a - b);
  const addUnplacedTargets = (from: number, to: number) => {
    let start = from;

    for (const [placedFrom, placedTo] of placedSpans) {
      if (placedTo <= start || placedFrom >= to) continue;
      if (placedFrom > start) {
        addTouching(segment.after, targetPaths, start, placedFrom);
      }
      start = placedTo;
    }
    if (start < to || start === from) {
      addTouching(segment.after, targetPaths, start, to);
    }
  };

  segment.change.iterChangedRanges(
    (_fromBefore, _toBefore, fromAfter, toAfter) => {
      if (!runtimeCandidates || runtimeCandidates.length === 0) {
        addUnplacedTargets(fromAfter, toAfter);
      }
    }
  );

  for (const candidate of runtimeCandidates ?? []) {
    const path = [...candidate.path] as Path;

    if (segment.after.node(path) !== candidate.node) {
      throw new Error(
        `Node key candidate at [${path}] does not belong to the published document.`
      );
    }
    targetPaths.set(pathKey(path), path);
  }

  const placementsByParent = indexPlacementsByParent(preparedRuntimePlacements);
  const hasReservedKey = (path: Path) =>
    forEachMatchingPlacement(placementsByParent, path, () => true);
  const relocations = segmentMayRelocate(segment)
    ? getSegmentRelocations(segment)
    : [];

  for (const relocation of relocations) {
    sourcePaths.set(pathKey(relocation.path), [...relocation.path]);
    targetPaths.set(pathKey(relocation.targetPath), [...relocation.targetPath]);
  }

  const orderedSources = orderPaths(sourcePaths.values());
  const orderedTargets = orderPaths(targetPaths.values());
  const usedNodeKeys = new Set<NodeKey>();
  const usedTargetPaths = new Set<string>();
  const assignments = new Map<string, NodeKey>();
  const targetNodeCache = new Map<
    string,
    ReturnType<typeof segment.after.node>
  >();
  const getTargetNode = (targetPath: Path, targetKey: string) => {
    let cached = targetNodeCache.get(targetKey);

    if (!cached) {
      cached = segment.after.node(targetPath);
      targetNodeCache.set(targetKey, cached);
    }

    return cached;
  };
  const claim = (
    nodeKey: NodeKey,
    targetPath: Path,
    targetKey = pathKey(targetPath)
  ) => {
    countCoreWork('identityClaimsExamined');

    if (
      discarded.has(nodeKey) ||
      usedNodeKeys.has(nodeKey) ||
      usedTargetPaths.has(targetKey) ||
      !available(nodeKey, targetPath)
    ) {
      return false;
    }

    const targetNode = getTargetNode(targetPath, targetKey);

    if (!bindNodeKeyOnce(targetNode, editor, nodeKey, lane)) {
      return false;
    }
    onBoundNode?.(targetNode, nodeKey);
    usedNodeKeys.add(nodeKey);
    usedTargetPaths.add(targetKey);
    assignments.set(targetKey, nodeKey);

    return true;
  };

  // Runtime identities attached to an inserted slice move with that slice
  // through compose/transform. Claim them before positional heuristics.
  let outputPosition = 0;

  for (
    let sectionIndex = 0, dataIndex = 0;
    sectionIndex < segment.change.sections.length;
    dataIndex++
  ) {
    const length = segment.change.sections[sectionIndex];

    sectionIndex += 1;
    const inserted = segment.change.sections[sectionIndex];

    sectionIndex += 1;
    const outputLength = inserted < 0 ? length : inserted;
    const data = segment.change.data[dataIndex];

    if (inserted >= 0 && data instanceof PreparedTokenSlice) {
      for (const [offset, nodeKey] of getDocumentSliceNodeKeys(data)) {
        const position = outputPosition + offset;
        const entry = segment.after.nodeStartingAt(position);

        if (entry?.from === position) {
          const targetPath = [...entry.path] as Path;
          const sourcePath = index.pathOf(nodeKey);
          const survivingPath = sourcePath
            ? mapPathForward(segment, sourcePath)
            : null;
          const survivingNode = survivingPath
            ? segment.after.node(survivingPath)
            : null;

          const collidesInSameRoot =
            survivingPath &&
            pathKey(survivingPath) !== pathKey(targetPath) &&
            survivingNode &&
            getNodeKeyForNode(survivingNode, editor, lane) === nodeKey;
          const collidesInOtherRoot =
            isKeyLiveInOtherRoot?.(nodeKey, sourcePath != null) === true;

          if (collidesInSameRoot || collidesInOtherRoot) {
            // A skipped edit can revive the deleted object (in the same root or
            // a sibling root) before its inverse insertion is replayed. The live
            // continuation owns the old key; the duplicate restored by history
            // receives a fresh identity without mutating a shared node's WeakMap.
            if (collidesInSameRoot && survivingPath) {
              claim(nodeKey, survivingPath);
            }
            if (publishNodeKeys) {
              const targetNode = segment.after.node(targetPath);

              if (getOwnNodeKeyForLane(targetNode, editor, lane) === nodeKey) {
                const freshKey = allocateNodeKey(editor);
                const targetKey = pathKey(targetPath);

                onKeyRebind?.(nodeKey, freshKey);
                usedNodeKeys.add(freshKey);
                usedTargetPaths.add(targetKey);
                assignments.set(targetKey, freshKey);
              } else {
                const previousKey = getNodeKeyForNode(targetNode, editor, lane);
                const freshKey = assignFreshNodeKey(targetNode, editor, lane);

                if (previousKey !== null && previousKey !== freshKey) {
                  onKeyRebind?.(previousKey, freshKey);
                }
                claim(freshKey, targetPath);
              }
            } else {
              onPublishRemapNeeded?.();
            }
          } else {
            claim(nodeKey, targetPath);
          }
        }
      }
    }

    outputPosition += outputLength;
  }

  // A live target's own key in this lane outranks relocations and positional
  // continuation. Non-stored lanes check only their own overlay so a stored
  // key on a shared node does not override a projection relocation.
  for (const targetPath of orderedTargets) {
    const targetKey = pathKey(targetPath);
    const nodeKey = getOwnNodeKeyForLane(
      getTargetNode(targetPath, targetKey),
      editor,
      lane
    );

    if (
      nodeKey &&
      (index.pathOf(nodeKey) != null
        ? isKeyLiveInOtherRoot?.(nodeKey, true) !== true
        : isKeyLiveInOtherRoot?.(nodeKey) !== true)
    ) {
      claim(nodeKey, targetPath, targetKey);
    }
  }

  // Exact subtree relocations own their source identities before positional
  // survivors compete for the same target paths.
  if (relocations.length > 0) {
    const relocationsByTargetKey = new Map<
      string,
      Array<
        Readonly<{ order: number; relocation: (typeof relocations)[number] }>
      >
    >();

    for (let order = 0; order < relocations.length; order += 1) {
      const relocation = relocations[order];
      const key = pathKey(relocation.targetPath);
      const bucket = relocationsByTargetKey.get(key);

      if (bucket) {
        bucket.push({ order, relocation });
      } else {
        relocationsByTargetKey.set(key, [{ order, relocation }]);
      }
    }

    for (const targetPath of orderedTargets) {
      const targetKey = pathKey(targetPath);

      if (usedTargetPaths.has(targetKey)) continue;

      let matched: Array<
        Readonly<{ order: number; relocation: (typeof relocations)[number] }>
      > | null = null;
      let prefixKey = '';

      for (let depth = 0; depth < targetPath.length; depth += 1) {
        prefixKey =
          depth === 0
            ? String(targetPath[0])
            : `${prefixKey}.${targetPath[depth]}`;
        const bucket = relocationsByTargetKey.get(prefixKey);

        if (bucket) {
          matched ??= [];
          for (const item of bucket) matched.push(item);
        }
      }

      if (!matched) continue;
      if (matched.length > 1) {
        matched.sort((left, right) => left.order - right.order);
      }
      for (const { relocation } of matched) {
        const sourcePath = [
          ...relocation.path,
          ...targetPath.slice(relocation.targetPath.length),
        ] as Path;
        const nodeKey = index.keyAt(sourcePath);

        if (
          nodeKey &&
          isKeyLiveInOtherRoot?.(nodeKey, true) !== true &&
          claim(nodeKey, targetPath, targetKey)
        ) {
          break;
        }
      }
    }
  }

  for (const sourcePath of orderedSources) {
    const targetPath = mapPathForward(segment, sourcePath);
    const nodeKey = index.keyAt(sourcePath);

    if (
      targetPath &&
      nodeKey &&
      isKeyLiveInOtherRoot?.(nodeKey, true) !== true
    ) {
      claim(nodeKey, targetPath);
    }
  }

  for (const targetPath of orderedTargets) {
    const targetKey = pathKey(targetPath);

    if (usedTargetPaths.has(targetKey)) continue;
    if (hasReservedKey(targetPath)) continue;
    const targetNode = getTargetNode(targetPath, targetKey);
    const currentNodeKey = getNodeKeyForNode(targetNode, editor, lane);

    if (
      currentNodeKey &&
      !discarded.has(currentNodeKey) &&
      !usedNodeKeys.has(currentNodeKey) &&
      isKeyLiveInOtherRoot?.(
        currentNodeKey,
        index.pathOf(currentNodeKey) != null
      ) !== true &&
      claim(currentNodeKey, targetPath, targetKey)
    ) {
      continue;
    }

    if (publishNodeKeys) {
      const liveElsewhere =
        currentNodeKey !== null &&
        (usedNodeKeys.has(currentNodeKey) ||
          isKeyLiveInOtherRoot?.(
            currentNodeKey,
            index.pathOf(currentNodeKey) != null
          ) === true);
      const freshKey = liveElsewhere
        ? allocateNodeKey(editor)
        : assignFreshNodeKey(targetNode, editor, lane);

      if (currentNodeKey !== null && currentNodeKey !== freshKey) {
        onKeyRebind?.(currentNodeKey, freshKey);
      }
      claim(freshKey, targetPath, targetKey);
    } else {
      if (getOwnNodeKeyForLane(targetNode, editor, lane) !== null) {
        onPublishRemapNeeded?.();
      }
      claim(allocateDraftNodeKey(), targetPath, targetKey);
    }
  }

  return { assignments, usedNodeKeys };
};

export type NodeKeyBinding = 'inherited' | 'publish';

type Window = Readonly<{
  hiAfter: number;
  hiBefore: number;
  loAfter: number;
  loBefore: number;
  parentAfter: Path;
  parentBefore: Path;
}>;

type Retyped = Readonly<{ after: Path; before: Path }>;

const WINDOW_PAGE = 32;

const startsWith = (path: readonly number[], prefix: readonly number[]) =>
  path.length >= prefix.length &&
  prefix.every((part, depth) => path[depth] === part);

const containerOf = (document: DocumentIndex, from: number, to: number) => {
  let deepest: readonly number[] = [];

  for (const range of document.nodeRangesTouching(from, to)) {
    if (
      range.kind === 'element' &&
      range.contentFrom <= from &&
      to <= range.contentTo &&
      range.path.length > deepest.length
    ) {
      deepest = range.path;
    }
  }

  return deepest;
};

const tokenOwnerOf = (document: DocumentIndex, from: number, to: number) => {
  if (from >= to) return null;
  for (const range of document.nodeRangesTouching(from, to)) {
    if (range.from <= from && to <= range.contentFrom) {
      return [...range.path] as Path;
    }
  }

  return null;
};

const childWindowOf = (
  document: DocumentIndex,
  from: number,
  to: number,
  parent: readonly number[],
  container: readonly number[]
): readonly [number, number] => {
  if (container.length > parent.length) {
    const index = container[parent.length];

    return [index, index];
  }
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  let boundary: number | null = null;

  const targetDepth = parent.length + 1;

  document.forEachNodeTouching(from, to, (path, nodeFrom, nodeTo) => {
    if (path.length <= parent.length) {
      return path.at(-1) === parent[path.length - 1];
    }
    if (path.length === targetDepth) {
      const index = path[parent.length];
      const overlaps =
        from === to
          ? nodeFrom < from && from < nodeTo
          : nodeFrom < to && nodeTo > from;

      if (overlaps) {
        lo = Math.min(lo, index);
        hi = Math.max(hi, index);
      } else if (nodeTo <= from) {
        boundary = Math.max(boundary ?? 0, index + 1);
      } else if (nodeFrom >= to && boundary === null) {
        boundary = index;
      }
    }

    return false;
  });
  if (lo <= hi) return [lo, hi];
  const at = boundary ?? 0;

  return [at, at - 1];
};

const childCountAt = (document: DocumentIndex, parent: Path) => {
  if (parent.length === 0) return document.nodes.length;
  const node = document.node(parent);

  return 'children' in node && Array.isArray(node.children)
    ? node.children.length
    : 0;
};

const holdsSlotOf = (
  window: Window,
  path: readonly number[],
  side: 'after' | 'before'
) => {
  const parent = side === 'before' ? window.parentBefore : window.parentAfter;
  const lo = side === 'before' ? window.loBefore : window.loAfter;
  const hi = side === 'before' ? window.hiBefore : window.hiAfter;

  return (
    path.length > parent.length &&
    startsWith(path, parent) &&
    path[parent.length] >= lo &&
    path[parent.length] <= hi
  );
};

const indexWindowsByParent = (
  windows: readonly Window[],
  side: 'after' | 'before'
) => {
  const byParent = new Map<string, Window[]>();

  for (const window of windows) {
    const key = pathKey(
      side === 'before' ? window.parentBefore : window.parentAfter
    );
    const list = byParent.get(key);

    if (list) list.push(window);
    else byParent.set(key, [window]);
  }

  return byParent;
};

const holdsAnyWindow = (
  byParent: ReadonlyMap<string, readonly Window[]>,
  path: readonly number[],
  side: 'after' | 'before'
) => {
  if (byParent.size === 0 || path.length === 0) return false;

  let key = '';

  for (let depth = 0; depth < path.length; depth++) {
    const list = byParent.get(key);

    if (list) {
      const slot = path[depth];

      for (const window of list) {
        const lo = side === 'before' ? window.loBefore : window.loAfter;
        const hi = side === 'before' ? window.hiBefore : window.hiAfter;

        if (slot >= lo && slot <= hi) return true;
      }
    }
    key = depth === 0 ? `${path[0]}` : `${key}.${path[depth]}`;
  }

  return false;
};

const changedWindowsOf = (
  segment: MappingSegment,
  countBefore: (parent: Path) => number
) => {
  const raw: Window[] = [];
  const retyped: Retyped[] = [];

  segment.change.iterChangedRanges(
    (fromBefore, toBefore, fromAfter, toAfter) => {
      const ownerBefore = tokenOwnerOf(segment.before, fromBefore, toBefore);
      const ownerAfter =
        ownerBefore && tokenOwnerOf(segment.after, fromAfter, toAfter);

      if (ownerBefore && ownerAfter?.length === ownerBefore.length) {
        retyped.push({ after: ownerAfter, before: ownerBefore });
        return;
      }
      const containerBefore = containerOf(segment.before, fromBefore, toBefore);
      const containerAfter = containerOf(segment.after, fromAfter, toAfter);
      let parentBefore: Path = [];
      let parentAfter: Path = [];

      for (let length = 1; length <= containerBefore.length; length++) {
        const prefix = containerBefore.slice(0, length) as Path;
        const mapped = mapPathForward(segment, prefix);

        if (
          !mapped ||
          mapped.length !== length ||
          !startsWith(containerAfter, mapped)
        ) {
          break;
        }
        parentBefore = prefix;
        parentAfter = mapped;
      }
      const [loBefore, hiBefore] = childWindowOf(
        segment.before,
        fromBefore,
        toBefore,
        parentBefore,
        containerBefore
      );
      const [loAfter, hiAfter] = childWindowOf(
        segment.after,
        fromAfter,
        toAfter,
        parentAfter,
        containerAfter
      );

      raw.push({
        hiAfter,
        hiBefore,
        loAfter,
        loBefore,
        parentAfter,
        parentBefore,
      });
    }
  );

  const groups = new Map<string, Window[]>();

  for (const window of raw) {
    const key = pathKey(window.parentBefore);
    const group = groups.get(key) ?? [];

    group.push(window);
    groups.set(key, group);
  }
  const merged: Window[] = [];

  for (const group of groups.values()) {
    group.sort((left, right) => left.loBefore - right.loBefore);
    const joined: Window[] = [];

    for (const window of group) {
      const last = joined.at(-1);

      if (
        last &&
        (window.loBefore <= last.hiBefore + 1 ||
          window.loAfter <= last.hiAfter + 1)
      ) {
        joined[joined.length - 1] = {
          ...last,
          hiAfter: Math.max(last.hiAfter, window.hiAfter),
          hiBefore: Math.max(last.hiBefore, window.hiBefore),
          loAfter: Math.min(last.loAfter, window.loAfter),
          loBefore: Math.min(last.loBefore, window.loBefore),
        };
      } else {
        joined.push(window);
      }
    }
    const { parentAfter, parentBefore } = joined[0];
    const oldCount = countBefore(parentBefore);
    const newCount = childCountAt(segment.after, parentAfter);
    let shift = 0;
    let aligned = true;

    for (const window of joined) {
      if (window.loAfter !== window.loBefore + shift) aligned = false;
      shift +=
        window.hiAfter - window.loAfter - (window.hiBefore - window.loBefore);
    }
    if (aligned && oldCount + shift === newCount) {
      merged.push(...joined);
      continue;
    }
    const first = joined[0];
    const last = getDefined(joined.at(-1));
    const lo = Math.min(first.loBefore, first.loAfter);
    const suffix = Math.min(
      oldCount - 1 - last.hiBefore,
      newCount - 1 - last.hiAfter
    );

    merged.push({
      hiAfter: newCount - 1 - suffix,
      hiBefore: oldCount - 1 - suffix,
      loAfter: lo,
      loBefore: lo,
      parentAfter,
      parentBefore,
    });
  }
  const covered = (path: readonly number[], except?: Window) =>
    merged.some(
      (window) => window !== except && holdsSlotOf(window, path, 'before')
    );
  const windows = merged
    .filter((window) => !covered(window.parentBefore, window))
    .map((window) => ({
      position: segment.before.childPosition(
        window.parentBefore,
        window.loBefore
      ),
      window,
    }))
    .sort((left, right) => right.position - left.position)
    .map(({ window }) => window);

  return {
    retyped: retyped.filter(({ before }) => !covered(before)),
    windows,
  };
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

  for (const [node, nodeKey] of meta.boundNodes) {
    const previousOwnKey = getOwnNodeKeyForLane(node, editor, lane);

    if (previousOwnKey !== nodeKey) {
      const previousKey =
        previousOwnKey ??
        (lane !== 'stored' ? getNodeKeyForNode(node, editor, lane) : null);

      if (previousKey !== null && previousKey !== nodeKey) {
        onKeyRebind?.(previousKey, nodeKey);
      }
      setNodeKey(node, editor, nodeKey, lane, true);
    }
  }

  return index;
};

const MAPPED = new WeakMap<
  SnapshotIndex,
  WeakMap<
    RootChange,
    WeakMap<
      DocumentIndex,
      Readonly<{
        before: WeakRef<DocumentIndex>;
        binding: NodeKeyBinding;
        lane: ProjectionLane;
        reboundKeys: readonly NodeKey[] | null;
        result: SnapshotIndex;
      }>
    >
  >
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
    discardedNodeKeys.size === 0 &&
    (runtimeCandidates?.length ?? 0) === 0;
  const known = repeatable
    ? MAPPED.get(index)?.get(change)?.get(after)
    : undefined;

  if (
    known &&
    known.before.deref() === before &&
    known.binding === binding &&
    known.lane === lane
  ) {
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
  let windows: readonly Window[] = [];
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
    byAfter.set(after, {
      before: new WeakRef(before),
      binding,
      lane,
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
