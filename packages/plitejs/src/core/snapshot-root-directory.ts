import type { AnyEditor as Editor } from '../interfaces/editor';
import type { Descendant } from '../interfaces/node';
import type { Path } from '../interfaces/path';
import { failInvariant } from '../internal/fail-invariant';
import { DocumentIndex, type NodeList } from './change/document-index';
import { isStructurallyImmutable } from './clone';
import {
  admitRoot,
  childrenOfNode,
  type KeyOf,
  type Topology,
  TopologyBuilder,
  topologyMatchesUniqueValues,
  topologyUniqueDiff,
  topologyUniqueEntries,
} from './identity-owner';
import { getCompiledEditorSchema } from './plugin-registry';
import { MAIN_ROOT_KEY } from './public-root';
import {
  type CompiledEditorSchema,
  contentRootSlotsOf,
  internedUniquePropertiesOf,
} from './schema-compiler';
import { comparePaths } from './snapshot-change-mapping';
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

export type ChildrenList =
  | DocumentIndex
  | NodeList<unknown>
  | readonly Descendant[]
  | readonly unknown[];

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

export const admitList = (
  editor: Editor,
  children: ChildrenList,
  keyOf: KeyOf,
  schema: CompiledEditorSchema = getCompiledEditorSchema(editor)
): Topology =>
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

export const currentTopology = (
  editor: Editor,
  topology: Topology,
  children: ChildrenList,
  schema: CompiledEditorSchema = getCompiledEditorSchema(editor)
): Topology => {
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
export const assertBuiltUniqueMapsForTopology = (
  root: string,
  children: ChildrenList,
  topology: Topology
) => {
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
export const advanceRootDirectoryForTopology = (
  directory: RootDirectory,
  root: string,
  topology: Topology | null
): RootDirectory => {
  if (root === MAIN_ROOT_KEY) return directory;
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
