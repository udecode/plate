import type {
  AnyEditor as Editor,
  EditorCommit,
  EditorDocumentRecords,
  EditorDocumentValue,
  EditorStateField,
  RootKey,
  SnapshotIndex,
  Value,
} from '../interfaces/editor';
import { ElementApi } from '../interfaces/element';
import type { Descendant } from '../interfaces/node';
import type { Path } from '../interfaces/path';
import { getDefined } from '../internal/get-defined';
import {
  readDocumentRootChildren,
  readNamedRootChildren,
} from '../internal/root-location';
import type { ProjectionLane } from '../utils/node-keys';
import type { NodeList } from './change/document-index';
import { visitRootNames } from './change/lazy-root';
import type { JsonNode } from './change/tokens';
import { getEditorRuntimeOwner } from './editor-runtime';
import { ownedRootsOf } from './element-owned-root-index';
import { topologyHolding } from './identity-owner';
import { fingerprintEditorJson } from './json-fingerprint';
import {
  childrenOf,
  type ChildrenSource,
  getCurrentChildrenRoot,
  getDocumentState,
  getEditorDocumentRecords,
  getOwnerStore,
  getTransactionSnapshot,
  peekOwnerStore,
  rootSourceOf,
  savesStateKey,
  type TransactionSnapshot,
} from './owner-store';
import { getCompiledEditorSchema } from './plugin-registry';
import { MAIN_ROOT_KEY } from './public-root';
import {
  EMPTY_RECORD_STORE,
  getValueRecords,
  type RecordStore,
  recordStoreToJson,
  withValueRecords,
} from './record-store';
import {
  type CompiledEditorSchema,
  internedUniquePropertiesOf,
} from './schema-compiler';
import {
  inDocumentOrder,
  rootsHoldingValue,
  snapshotIndexOf,
  uniqueTopologyOf,
} from './snapshot-index';
import { getStateFieldIdentityMap } from './state-fields';
import { advanceStoredRootDirectory } from './unique-directory';

export type DocumentRevisionsHost = Readonly<{
  createEditorDocumentValue: <V extends Value>(input: {
    editor: Editor;
    fields: ReadonlyMap<
      string,
      Pick<EditorStateField, 'collab' | 'persist' | 'serialize'>
    >;
    meta: Record<string, unknown> | undefined;
    records: RecordStore;
    roots: Readonly<Record<string, readonly Descendant[]>>;
  }) => EditorDocumentValue<V>;
  getEditorDocumentRoots: (
    editor: Editor
  ) => Readonly<Record<string, readonly Descendant[]>>;
  getEditorProjectionSnapshotIndex: (
    editor: Editor,
    children: ChildrenSource | NodeList<unknown>,
    lane?: ProjectionLane,
    storedChildren?: ChildrenSource | NodeList<unknown>
  ) => SnapshotIndex;
  getRecordingFrontierValue: (
    snapshot: TransactionSnapshot
  ) => EditorDocumentValue | undefined;
  getStoredChildrenSource: (editor: Editor) => ChildrenSource;
  runtimeRootIndex: (owner: Editor, root: string) => SnapshotIndex;
  withEditorRootChildren: <T>(editor: Editor, root: string, fn: () => T) => T;
}>;

let host: DocumentRevisionsHost | undefined;

export const registerDocumentRevisionsHost = (next: DocumentRevisionsHost) => {
  host = next;
};

const getDocumentRevisionsHost = (): DocumentRevisionsHost => {
  if (!host) {
    throw new Error('document-revisions host has not been registered.');
  }
  return host;
};

type CommitDocumentValueSource = Readonly<{
  editor: Editor;
  fields: ReadonlyMap<
    string,
    Pick<EditorStateField, 'collab' | 'persist' | 'serialize'>
  >;
  meta: Record<string, unknown> | undefined;
  records: RecordStore;
  roots: Readonly<Record<string, readonly Descendant[]>>;
}>;

export const COMMIT_DOCUMENT_VALUE_SOURCES = new WeakMap<
  EditorCommit,
  CommitDocumentValueSource
>();

/** @internal */
export const getCommitDocumentValue = <V extends Value = Value>(
  commit: EditorCommit<V>
): EditorDocumentValue<V> | undefined => {
  const source = COMMIT_DOCUMENT_VALUE_SOURCES.get(commit);

  if (!source) return undefined;

  return getDocumentRevisionsHost().createEditorDocumentValue<V>(source);
};

/** @internal */
export const didCommitChangePersistedValue = (
  editor: Editor,
  commit: EditorCommit
): boolean => {
  if (commit.changed.hasAny('document')) return true;
  if (commit.dirtyStateKeys.length === 0) return false;

  const fields = getStateFieldIdentityMap(getEditorRuntimeOwner(editor));

  return commit.dirtyStateKeys.some((key) => savesStateKey(fields, key));
};

const DOCUMENT_REVISIONS = new WeakMap<object, string>();

export const fingerprintEditorDocumentValue = (
  value: Readonly<{
    children: readonly unknown[];
    meta?: Readonly<Record<string, unknown>>;
    records?: EditorDocumentRecords;
    roots?: Readonly<Record<string, readonly unknown[]>>;
  }>
): string => {
  const cached = DOCUMENT_REVISIONS.get(value);

  if (cached !== undefined) return cached;

  const records = recordStoreToJson(getValueRecords(value));
  const hasRecords = Object.keys(records).length > 0;
  const hasRoots =
    value.roots !== undefined && Object.keys(value.roots).length > 0;
  const hasMeta =
    value.meta !== undefined && Object.keys(value.meta).length > 0;
  const revision = fingerprintEditorJson({
    children: value.children,
    ...(hasMeta ? { meta: value.meta } : {}),
    ...(hasRecords ? { records } : {}),
    ...(hasRoots ? { roots: value.roots } : {}),
  });

  if (Object.isFrozen(value)) {
    DOCUMENT_REVISIONS.set(value, revision);
  }

  return revision;
};

const getNodeAtPathInRoot = (
  children: readonly JsonNode[] | undefined,
  path: Path
): JsonNode | undefined => {
  if (!children || path.length === 0) return undefined;

  let current: JsonNode | undefined = children[path[0]];

  for (let index = 1; index < path.length; index += 1) {
    if (!current || !ElementApi.isElement(current)) return undefined;

    current = (current.children as readonly JsonNode[])[path[index]];
  }

  return current;
};

const fingerprintNodeSubtree = (
  schema: CompiledEditorSchema,
  node: JsonNode,
  readRoot: (root: string) => readonly JsonNode[] | undefined
): string => {
  const visited = new Set<string>();
  const collected = new Map<string, readonly JsonNode[]>();
  const visit = (current: JsonNode) => {
    if (!ElementApi.isElement(current)) return;

    for (const childRoot of ownedRootsOf(schema, current)) {
      if (visited.has(childRoot)) continue;
      visited.add(childRoot);

      const children = readRoot(childRoot);

      if (children === undefined) continue;

      collected.set(childRoot, children);
      for (const child of children) visit(child);
    }

    for (const child of current.children as readonly JsonNode[]) {
      visit(child);
    }
  };

  visit(node);

  if (collected.size === 0) {
    return fingerprintEditorJson({ node });
  }

  const roots: Record<string, readonly JsonNode[]> = {};

  for (const key of [...collected.keys()].sort()) {
    roots[key] = getDefined(collected.get(key));
  }

  return fingerprintEditorJson({ node, roots });
};

const findUniqueIdPath = (
  owner: Editor,
  index: SnapshotIndex,
  source: ChildrenSource,
  id: string
): Path | undefined => {
  const topology = uniqueTopologyOf(owner, index, source);
  const holding = topology && topologyHolding(topology, 'id', id);

  return holding ? inDocumentOrder(holding.all())[0]?.path : undefined;
};

const findElementNodeById = (
  nodes: readonly JsonNode[] | undefined,
  id: string
): JsonNode | undefined => {
  if (!nodes) return undefined;

  for (const node of nodes) {
    if ('children' in node) {
      if ((node as { id?: unknown }).id === id) return node;

      const nested = findElementNodeById(node.children, id);

      if (nested) return nested;
    }
  }

  return undefined;
};

const readDocumentValueElementRevision = (
  owner: Editor,
  value: EditorDocumentValue,
  id: string,
  scopeRoot: RootKey
): string | null => {
  const schema = getCompiledEditorSchema(owner);
  const readRoot = (root: string): readonly JsonNode[] | undefined =>
    readDocumentRootChildren(value, root);
  let node: JsonNode | undefined;

  if (scopeRoot !== MAIN_ROOT_KEY) {
    if (Object.hasOwn(value.roots ?? {}, scopeRoot)) {
      node = findElementNodeById(readRoot(scopeRoot), id);
    }
  } else {
    node = findElementNodeById(value.children, id);
    if (!node && value.roots) {
      for (const root of Object.keys(value.roots).toSorted()) {
        node = findElementNodeById(
          readNamedRootChildren(value.roots, root) ?? [],
          id
        );
        if (node) break;
      }
    }
  }

  return node
    ? fingerprintNodeSubtree(schema, node, (root) =>
        root === MAIN_ROOT_KEY
          ? undefined
          : readNamedRootChildren(value.roots, root)
      )
    : null;
};

/** @internal */
export const readStoredDocumentRevision = (
  editor: Editor,
  document?: EditorDocumentValue
): string => {
  if (document) return fingerprintEditorDocumentValue(document);

  const owner = getEditorRuntimeOwner(editor);
  const snapshot = getTransactionSnapshot(owner);

  if (snapshot) {
    const frontier =
      getDocumentRevisionsHost().getRecordingFrontierValue(snapshot);
    const baseValue = getDocumentRevisionsHost().createEditorDocumentValue({
      editor: owner,
      fields: getStateFieldIdentityMap(owner),
      meta: snapshot.documentState,
      records: snapshot.records,
      roots: snapshot.roots,
    });

    if (!frontier) {
      return fingerprintEditorDocumentValue(baseValue);
    }

    return fingerprintEditorDocumentValue(
      withValueRecords(
        {
          children: frontier.children,
          ...(baseValue.meta ? { meta: baseValue.meta } : {}),
          ...(frontier.roots ? { roots: frontier.roots } : {}),
        },
        getValueRecords(frontier)
      )
    );
  }

  const store = peekOwnerStore(owner);
  const storedRoots = store?.roots ?? {
    [MAIN_ROOT_KEY]: childrenOf(
      getDocumentRevisionsHost().getStoredChildrenSource(owner)
    ),
  };

  return fingerprintEditorDocumentValue(
    getDocumentRevisionsHost().createEditorDocumentValue({
      editor: owner,
      fields: getStateFieldIdentityMap(owner),
      meta: store?.documentState,
      records: store?.records ?? EMPTY_RECORD_STORE,
      roots: storedRoots,
    })
  );
};

/** @internal */
export const readStoredElementRevision = (
  editor: Editor,
  id: string,
  scopeRoot: RootKey = MAIN_ROOT_KEY,
  document?: EditorDocumentValue
): string | null => {
  const owner = getEditorRuntimeOwner(editor);

  if (document) {
    return readDocumentValueElementRevision(owner, document, id, scopeRoot);
  }

  const snapshot = getTransactionSnapshot(owner);

  if (snapshot) {
    const frontier =
      getDocumentRevisionsHost().getRecordingFrontierValue(snapshot);

    if (frontier) {
      return readDocumentValueElementRevision(owner, frontier, id, scopeRoot);
    }

    const schema = getCompiledEditorSchema(owner);
    const { roots } = snapshot;
    const readRoot = (root: string): readonly JsonNode[] | undefined =>
      Object.hasOwn(roots, root)
        ? childrenOf(rootSourceOf(roots, root))
        : undefined;
    const findInRoot = (root: string): Path | undefined => {
      if (!Object.hasOwn(roots, root)) return undefined;

      const source = rootSourceOf(roots, root);
      const index =
        snapshot.baseRuntimeIndexes.get(root)?.() ??
        snapshotIndexOf(owner, source) ??
        getDocumentRevisionsHost().getEditorProjectionSnapshotIndex(
          owner,
          source
        );

      return findUniqueIdPath(owner, index, source, id);
    };

    let foundRoot: string | undefined;
    let foundPath: Path | undefined;

    if (scopeRoot !== MAIN_ROOT_KEY) {
      foundPath = findInRoot(scopeRoot);
      if (foundPath) foundRoot = scopeRoot;
    } else {
      foundPath = findInRoot(MAIN_ROOT_KEY);
      if (foundPath) {
        foundRoot = MAIN_ROOT_KEY;
      } else {
        const directory = snapshot.rootDirectory.initial();
        const candidates = directory
          ? rootsHoldingValue(directory, 'id', id).toSorted()
          : visitRootNames(roots)
              .filter((root) => root !== MAIN_ROOT_KEY)
              .toSorted();

        for (const root of candidates) {
          const path = findInRoot(root);

          if (path) {
            foundRoot = root;
            foundPath = path;
            break;
          }
        }
      }
    }

    if (!foundRoot || !foundPath) return null;

    const node = getNodeAtPathInRoot(readRoot(foundRoot), foundPath);

    return node
      ? fingerprintNodeSubtree(schema, node, (root) =>
          root === MAIN_ROOT_KEY ? undefined : readRoot(root)
        )
      : null;
  }

  const schema = getCompiledEditorSchema(owner);
  const storedRoots = peekOwnerStore(owner)?.roots;
  const getStoredSource = (root: string) => {
    if (!storedRoots) {
      return root === MAIN_ROOT_KEY
        ? getDocumentRevisionsHost().getStoredChildrenSource(owner)
        : undefined;
    }
    if (!Object.hasOwn(storedRoots, root)) return undefined;

    return root === getCurrentChildrenRoot(owner)
      ? getDocumentRevisionsHost().getStoredChildrenSource(owner)
      : rootSourceOf(storedRoots, root);
  };
  const readStoredRoot = (root: string): readonly JsonNode[] | undefined => {
    const source = getStoredSource(root);

    return source ? childrenOf(source) : undefined;
  };
  const findInStoredRoot = (root: string): Path | undefined => {
    const source = getStoredSource(root);

    if (!source) return undefined;

    return findUniqueIdPath(
      owner,
      getDocumentRevisionsHost().runtimeRootIndex(owner, root),
      source,
      id
    );
  };

  let foundRoot: string | undefined;
  let foundPath: Path | undefined;

  if (scopeRoot !== MAIN_ROOT_KEY) {
    foundPath = findInStoredRoot(scopeRoot);
    if (foundPath) foundRoot = scopeRoot;
  } else {
    foundPath = findInStoredRoot(MAIN_ROOT_KEY);
    if (foundPath) {
      foundRoot = MAIN_ROOT_KEY;
    } else {
      const store = getOwnerStore(owner);

      if (
        store.rootDirectory?.uniqueProperties !==
        internedUniquePropertiesOf(schema)
      ) {
        advanceStoredRootDirectory(owner, null);
      }

      const directory = store.rootDirectory;

      if (directory) {
        for (const root of rootsHoldingValue(directory, 'id', id).toSorted()) {
          const path = findInStoredRoot(root);

          if (path) {
            foundRoot = root;
            foundPath = path;
            break;
          }
        }
      }
    }
  }

  if (!foundRoot || !foundPath) return null;

  const node = getNodeAtPathInRoot(readStoredRoot(foundRoot), foundPath);

  return node
    ? fingerprintNodeSubtree(schema, node, (root) =>
        root === MAIN_ROOT_KEY ? undefined : readStoredRoot(root)
      )
    : null;
};

export const getEditorDocumentValue = <V extends Value>(
  editor: Editor<V>
): EditorDocumentValue<V> => {
  const owner = getEditorRuntimeOwner(editor);

  return getDocumentRevisionsHost().withEditorRootChildren(
    owner,
    MAIN_ROOT_KEY,
    () =>
      getDocumentRevisionsHost().createEditorDocumentValue({
        editor: owner,
        fields: getStateFieldIdentityMap(owner),
        meta: getDocumentState(owner),
        records: getEditorDocumentRecords(owner),
        roots: getDocumentRevisionsHost().getEditorDocumentRoots(owner),
      })
  );
};
