import type {
  AnyEditor as Editor,
  EditorDocumentValue,
  EditorUniqueHolder,
  NodeKey,
  RootKey,
  Selection,
  SnapshotIndex,
} from '../interfaces/editor';
import type { Descendant } from '../interfaces/node';
import type { Path } from '../interfaces/path';
import { getDefined } from '../internal/get-defined';
import type { ProjectionLane } from '../utils/node-keys';
import { getActiveScopeFrame } from './active-scope';
import type { DocumentChangeStep } from './change/builder';
import {
  DocumentChange,
  documentChangeWritesOnlyElementProperties,
  getInternalDocumentChangeClassification,
  getInternalDocumentChangeEntries,
  getInternalDocumentRootChange,
  valueRootNodes,
} from './change/document-change';
import type { NodeList } from './change/document-index';
import { visitRootNames } from './change/lazy-root';
import type { JsonEditorValue } from './change/tokens';
import {
  admissionBound,
  DOCUMENT_SETTLED_TAG,
  documentAdmissionPoint,
  onlyDocumentAdmission,
  withoutRepairOrphans,
} from './document-admission';
import { getEditorRuntimeOwner } from './editor-runtime';
import {
  type Topology,
  topologyChangedHolders,
  topologyHolding,
} from './identity-owner';
import { reportEditorLifecycleError } from './lifecycle-error';
import {
  type ApplyDocumentChangeOptions,
  type ChildrenSource,
  documentReplacement,
  getActiveEditorUpdateTags,
  getOwnerStore,
  getReadProjection,
  getTransactionSnapshot,
  getTransactionSpecContext,
  peekOwnerStore,
  rootSourceOf,
  type StateRootDirectory,
  type TransactionSnapshot,
  withContextsBelow,
} from './owner-store';
import {
  getCompiledEditorSchema,
  getPluginContributions,
} from './plugin-registry';
import { MAIN_ROOT_KEY } from './public-root';
import type { RecordStore } from './record-store';
import {
  internedUniquePropertiesOf,
  uniquePropertiesOf,
} from './schema-compiler';
import {
  advanceRootDirectory,
  emptyRootDirectory,
  indexUniqueValues,
  inDocumentOrder,
  readUniqueHolders,
  type RootDirectory,
  rootsHoldingValue,
  snapshotIndexOf,
  uniqueTopologyOf,
} from './snapshot-index';
import { getUniqueDirectoryHost } from './state-hosts';
import { keptUniqueHolder, repairUniqueHolders } from './unique-values';
import { applyEditorUpdateTag } from './update-policy';
import { countCoreWork } from './work';

export type UniqueDirectoryHost = Readonly<{
  applyTransactionSpecDocumentChangeStep: (
    editor: Editor,
    step: DocumentChangeStep,
    options?: ApplyDocumentChangeOptions
  ) => void;
  getChangeValue: (
    roots: Readonly<Record<string, readonly Descendant[]>>,
    records: RecordStore
  ) => JsonEditorValue;
  getChildrenSource: (editor: Editor) => ChildrenSource;
  getEditorDocumentRoots: (
    editor: Editor
  ) => Readonly<Record<string, readonly Descendant[]>>;
  getEditorProjectionSnapshotIndex: (
    editor: Editor,
    children: ChildrenSource | NodeList<unknown>,
    lane?: ProjectionLane,
    storedChildren?: ChildrenSource | NodeList<unknown>
  ) => SnapshotIndex;
  getEditorRuntimeRootKeys: (editor: Editor) => readonly RootKey[];
  noteKeyRead: (editor: Editor, key: NodeKey) => void;
  retainTransactionSnapshotIndex: (
    editor: Editor,
    transactionSnapshot: TransactionSnapshot,
    root: string
  ) => SnapshotIndex;
  runtimeRootIndex: (owner: Editor, root: string) => SnapshotIndex;
  withEditorDocumentProjection: <T>(
    editor: Editor,
    value: EditorDocumentValue | undefined,
    read: () => T,
    selection?: Readonly<{ root: string; selection: () => Selection }>,
    lane?: ProjectionLane
  ) => T;
  withEditorRootChildren: <T>(editor: Editor, root: string, fn: () => T) => T;
}>;

export const rootsThatCanMoveHolders = (
  change: DocumentChange,
  replace: boolean,
  after: EditorDocumentValue,
  beforeRoots: Readonly<Record<string, unknown>> | undefined
) => {
  if (replace) {
    return new Set([
      MAIN_ROOT_KEY,
      ...visitRootNames(after.roots),
      ...visitRootNames(beforeRoots),
    ]);
  }

  return new Set([
    ...change.createRoots,
    ...change.deleteRoots,
    ...[...getInternalDocumentChangeEntries(change)]
      .map(([root]) => root)
      .filter((root) => {
        const classification = getInternalDocumentChangeClassification(
          change,
          root
        );

        return (
          !classification ||
          classification.structure ||
          classification.properties
        );
      }),
  ]);
};

const onlyRemovesHolders = (change: DocumentChange, root: string) =>
  !change.createRoots.has(root) &&
  !change.deleteRoots.has(root) &&
  getInternalDocumentRootChange(change, root)?.sections.every(
    (inserted, index) => index % 2 === 0 || inserted === -1 || inserted === 0
  ) === true;

type DocumentRoots = Readonly<Record<string, readonly Descendant[]>>;

let nextRootsId = 1;
const ROOTS_IDS = new WeakMap<DocumentRoots, number>();

const rootsIdOf = (roots: DocumentRoots): number => {
  const existing = ROOTS_IDS.get(roots);

  if (existing !== undefined) return existing;

  const id = nextRootsId;

  nextRootsId += 1;
  ROOTS_IDS.set(roots, id);

  return id;
};

const OWNER_DIRECTORY_ROOTS = new WeakMap<
  Editor,
  Readonly<{
    directory: RootDirectory;
    rootsId: number;
  }>
>();

export const advanceStoredRootDirectory = (
  owner: Editor,
  changed: (() => Iterable<string>) | null,
  drafted?: Readonly<{ change: DocumentChange; directory: StateRootDirectory }>
) => {
  const store = getOwnerStore(owner);
  const roots = getUniqueDirectoryHost().getEditorDocumentRoots(owner);
  const properties = internedUniquePropertiesOf(getCompiledEditorSchema(owner));
  const stored = store.rootDirectory;
  const advanced = drafted?.directory.advanced;
  const known =
    advanced && advanced.change === drafted?.change
      ? advanced.directory
      : stored;
  const rebuild = !changed || !known || known.uniqueProperties !== properties;

  if (!rebuild && properties.length === 0) {
    if (known) {
      OWNER_DIRECTORY_ROOTS.set(owner, {
        directory: known,
        rootsId: rootsIdOf(roots),
      });
    }

    return;
  }
  let directory = rebuild ? emptyRootDirectory(owner) : known;

  if (properties.length > 0) {
    for (const root of rebuild ? Object.keys(roots) : changed()) {
      directory = advanceRootDirectory(
        owner,
        directory,
        root,
        Object.hasOwn(roots, root) ? rootSourceOf(roots, root) : null
      );
    }
  }
  store.rootDirectory = directory;
  OWNER_DIRECTORY_ROOTS.set(owner, { directory, rootsId: rootsIdOf(roots) });
};

export const seedUniqueMaps = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);
  const roots = getUniqueDirectoryHost().getEditorDocumentRoots(editor);

  for (const root of Object.keys(roots)) {
    indexUniqueValues(owner, rootSourceOf(roots, root));
  }
  advanceStoredRootDirectory(owner, null);
};

// Reads the index without `getSnapshot`, whose selection read an authored
// preview works out over every root.
export const shownRootIndex = (owner: Editor, root: string) =>
  getUniqueDirectoryHost().withEditorRootChildren(owner, root, () =>
    getUniqueDirectoryHost().getEditorProjectionSnapshotIndex(
      owner,
      getUniqueDirectoryHost().getChildrenSource(owner)
    )
  );

// Store a numeric roots id rather than the `roots` object so values held in
// history do not pin `roots` (and via `DOCUMENT_VALUES`, materialized records).
const DOCUMENT_VALUE_ROOTS = new WeakMap<
  EditorDocumentValue | JsonEditorValue,
  number
>();

export const registerDocumentValueRoots = (
  value: EditorDocumentValue | JsonEditorValue,
  roots: DocumentRoots
) => {
  DOCUMENT_VALUE_ROOTS.set(value, rootsIdOf(roots));
};

type ProjectedRootDelta = Readonly<{
  changed: ReadonlySet<string>;
  stored: EditorDocumentValue | JsonEditorValue;
}>;

const PROJECTED_ROOT_DELTAS = new WeakMap<
  EditorDocumentValue | JsonEditorValue,
  ProjectedRootDelta
>();

export const setProjectedChangedRoots = (
  projection: EditorDocumentValue | JsonEditorValue,
  stored: EditorDocumentValue | JsonEditorValue,
  changed: ReadonlySet<string>
) => {
  PROJECTED_ROOT_DELTAS.set(projection, { changed, stored });
};

// Like a transaction's, a view's directory can still name a root the view
// drops.
export const projectedRootDirectory = (
  owner: Editor,
  projection: EditorDocumentValue
): RootDirectory => {
  const store = getOwnerStore(owner);
  const properties = internedUniquePropertiesOf(getCompiledEditorSchema(owner));
  let directories = store.projectedRootDirectories;

  if (!directories) {
    directories = new WeakMap();
    store.projectedRootDirectories = directories;
  }
  const known = directories.get(projection);

  if (known?.uniqueProperties === properties) return known;
  const stored = store.rootDirectory;
  const hasStored = stored?.uniqueProperties === properties;
  const delta = hasStored ? PROJECTED_ROOT_DELTAS.get(projection) : undefined;
  const directorySource = hasStored
    ? OWNER_DIRECTORY_ROOTS.get(owner)
    : undefined;
  const matchesStored =
    delta !== undefined &&
    directorySource !== undefined &&
    directorySource.directory === stored &&
    DOCUMENT_VALUE_ROOTS.get(delta.stored) === directorySource.rootsId;

  if (matchesStored && delta.changed.size === 0) {
    directories.set(projection, stored);

    return stored;
  }

  let directory =
    matchesStored && hasStored ? stored : emptyRootDirectory(owner);

  if (matchesStored) {
    for (const root of delta.changed) {
      const present =
        projection.roots !== undefined && Object.hasOwn(projection.roots, root);

      directory = advanceRootDirectory(
        owner,
        directory,
        root,
        present ? valueRootNodes(projection, root) : null,
        present ? shownRootIndex(owner, root) : undefined
      );
    }
  } else {
    for (const root of visitRootNames(projection.roots)) {
      directory = advanceRootDirectory(
        owner,
        directory,
        root,
        valueRootNodes(projection, root),
        shownRootIndex(owner, root)
      );
    }
  }
  directories.set(projection, directory);

  return directory;
};

// A state's directory advances from its start over every root the change
// creates, deletes or edits. It can still name a root whose edit a command
// frame's projection hides or that a later step took back, so lookups check
// each root's own map.
export const transactionRootDirectory = (
  owner: Editor,
  snapshot: TransactionSnapshot
): RootDirectory => {
  const { change, value } = snapshot.builder;
  const { advanced, initial } = snapshot.rootDirectory;

  if (advanced?.change === change) return advanced.directory;
  const properties = internedUniquePropertiesOf(getCompiledEditorSchema(owner));
  const start = advanced?.directory ?? initial();
  const current = start?.uniqueProperties === properties ? start : undefined;
  const named = value.roots ?? {};
  const roots = current
    ? new Set([
        ...change.createRoots,
        ...change.deleteRoots,
        ...[...getInternalDocumentChangeEntries(change)].map(([root]) => root),
      ])
    : visitRootNames(named);
  let directory = current ?? emptyRootDirectory(owner);

  for (const root of roots) {
    const children =
      root !== MAIN_ROOT_KEY && Object.hasOwn(named, root)
        ? valueRootNodes(value, root)
        : null;

    directory = advanceRootDirectory(
      owner,
      directory,
      root,
      children,
      children
        ? getUniqueDirectoryHost().retainTransactionSnapshotIndex(
            owner,
            snapshot,
            root
          )
        : undefined
    );
  }
  snapshot.rootDirectory.advanced = { change, directory };

  return directory;
};

export const readUniqueHolder = (
  editor: Editor,
  property: string,
  value: unknown
) => {
  const schema = getCompiledEditorSchema(editor);

  if (!uniquePropertiesOf(schema).has(property)) {
    throw new Error(
      `Property "${property}" is not unique in this editor's schema.`
    );
  }
  if (property === 'id') {
    throw new Error(
      'This editor stores element ids: find an element by its id with nodes.byId(id).'
    );
  }

  countCoreWork('uniqueHolderQueries');

  return stateUniqueHolder(getEditorRuntimeOwner(editor), property, value);
};

/** @internal */
export const lookupElementId = (editor: Editor, id: string) => {
  countCoreWork('uniqueHolderQueries');

  return stateUniqueHolder(getEditorRuntimeOwner(editor), 'id', id);
};

// While a command runs, `getReadProjection` gives no projection, so a view or
// a preview reads the command's state, not the document it shows.
const stateUniqueHolder = (
  owner: Editor,
  property: string,
  value: unknown
): EditorUniqueHolder | null => {
  const activeLens = getActiveScopeFrame(owner).lensProjection;
  const update =
    activeLens || getReadProjection(owner)
      ? undefined
      : peekOwnerStore(owner)?.draft.specContexts[0];

  if (!update) return stateUniqueHolders(owner, property, value)[0] ?? null;
  const holder = draftUniqueHolder(owner, property, value);

  // A command frame's commit carries only the keys read while it ran, so the
  // key named here keeps naming the element the commit leaves the value on.
  if (holder) getUniqueDirectoryHost().noteKeyRead(owner, holder.key);

  return holder ?? null;
};

const draftHolding = (owner: Editor, property: string, value: unknown) => {
  const { snapshot } = getDefined(getTransactionSpecContext(owner));
  const shown = snapshot.builder.value as EditorDocumentValue;

  return [
    MAIN_ROOT_KEY,
    ...rootsHoldingValue(
      transactionRootDirectory(owner, snapshot),
      property,
      value
    ).toSorted(),
  ].flatMap((root) => {
    if (root !== MAIN_ROOT_KEY && !Object.hasOwn(shown.roots ?? {}, root)) {
      return [];
    }
    const topology = uniqueTopologyOf(
      owner,
      getUniqueDirectoryHost().runtimeRootIndex(owner, root),
      valueRootNodes(shown, root)
    );
    const holding = topology && topologyHolding(topology, property, value);

    return holding ? [{ holding, root }] : [];
  });
};

const draftHolders = (held: ReturnType<typeof draftHolding>) =>
  held.flatMap(({ holding, root }) =>
    holdersAt(root, inDocumentOrder(holding.all()))
  );

const draftUniqueHolder = (
  owner: Editor,
  property: string,
  value: unknown
): EditorUniqueHolder | undefined => {
  const held = draftHolding(owner, property, value);
  const [first] = held;

  if (!first) return undefined;
  if (held.length === 1 && !first.holding.several) {
    return holdersAt(first.root, first.holding.all())[0];
  }

  return keptUniqueHolder(
    {
      all: () => draftHolders(held),
      keyed: (key) =>
        held.flatMap(({ holding, root }) => {
          const kept = holding.keyed(key);

          return kept ? [Object.freeze({ key, path: kept.path, root })] : [];
        })[0],
    },
    updateIncumbent(owner, property, value)
  );
};

const updateIncumbent = (owner: Editor, property: string, value: unknown) => {
  const update = peekOwnerStore(owner)?.draft.specContexts[0];

  if (
    !update ||
    (update.kind === 'update'
      ? getActiveEditorUpdateTags(owner).includes('collaboration')
      : update.snapshot.tags.has('collaboration')) ||
    update.snapshot.annotations.get(documentReplacement.key)?.value === true
  ) {
    return null;
  }
  const stored = withContextsBelow(owner, update, () =>
    getUniqueDirectoryHost().withEditorDocumentProjection(
      owner,
      update.baseViewDocument,
      () => stateUniqueHolders(owner, property, value)[0],
      undefined,
      update.baseViewProjectionLane
    )
  );

  return stored
    ? {
        key: stored.key,
        left: () =>
          getUniqueDirectoryHost()
            .getEditorRuntimeRootKeys(owner)
            .every(
              (root) =>
                !getUniqueDirectoryHost()
                  .runtimeRootIndex(owner, root)
                  .pathOf(stored.key)
            ),
        root: stored.root,
      }
    : null;
};

const holdersAt = (
  root: string,
  holders: ReadonlyArray<Readonly<{ key: NodeKey | null; path: Path }>>
) =>
  holders.flatMap(({ key, path }) =>
    key ? [Object.freeze({ key, path, root })] : []
  );

// Holders come in document order: main, then the named roots by name.
const stateUniqueHolders = (
  owner: Editor,
  property: string,
  value: unknown
): readonly EditorUniqueHolder[] => {
  const activeLens = getActiveScopeFrame(owner).lensProjection;
  const projection = activeLens?.document ?? getReadProjection(owner);

  if (!projection && getTransactionSpecContext(owner)) {
    return draftHolders(draftHolding(owner, property, value));
  }
  const stored = projection
    ? undefined
    : getUniqueDirectoryHost().getEditorDocumentRoots(owner);
  const named = projection?.roots ?? stored ?? {};
  const holdersIn = (root: string) => {
    if (root !== MAIN_ROOT_KEY && !Object.hasOwn(named, root)) return [];
    const children = projection
      ? valueRootNodes(projection, root)
      : rootSourceOf(getDefined(stored), root);
    const index = activeLens
      ? snapshotIndexOf(owner, children, 'stored')
      : projection
        ? shownRootIndex(owner, root)
        : getUniqueDirectoryHost().runtimeRootIndex(owner, root);

    return holdersAt(
      root,
      readUniqueHolders(owner, index, children, property, value)
    );
  };
  const main = holdersIn(MAIN_ROOT_KEY);
  const directory = () => {
    if (projection) return projectedRootDirectory(owner, projection);
    const store = getOwnerStore(owner);

    if (
      store.rootDirectory?.uniqueProperties !==
      internedUniquePropertiesOf(getCompiledEditorSchema(owner))
    ) {
      advanceStoredRootDirectory(owner, null);
    }

    return getDefined(store.rootDirectory);
  };

  if (main.length > 0) return main;

  return rootsHoldingValue(directory(), property, value)
    .toSorted()
    .flatMap(holdersIn);
};

export const admitTransactionDraft = (editor: Editor) => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot || snapshot.activeChange.change.empty) return;

  const admission = onlyDocumentAdmission(
    getPluginContributions(editor, documentAdmissionPoint)
  );
  const schema = getCompiledEditorSchema(editor);
  const unique = uniquePropertiesOf(schema).size > 0;

  if (!admission && !unique) return;
  const replace = snapshot.reason === 'replace';
  const rootsThatCanRepeat = () => {
    const { change } = snapshot.builder;
    const roots = rootsThatCanMoveHolders(
      change,
      replace,
      snapshot.builder.value as EditorDocumentValue,
      snapshot.roots
    );

    return replace
      ? roots
      : new Set([...roots].filter((root) => !onlyRemovesHolders(change, root)));
  };

  const unadmittedRoots = admission ? null : rootsThatCanRepeat();

  if (unadmittedRoots?.size === 0) return;

  const stored = getUniqueDirectoryHost().getChangeValue(
    snapshot.roots,
    snapshot.records
  ) as EditorDocumentValue;
  const collaboration =
    getActiveEditorUpdateTags(editor).includes('collaboration');
  const replaces =
    snapshot.annotations.get(documentReplacement.key)?.value === true;
  const loads = replaces && !collaboration;
  const owner = getEditorRuntimeOwner(editor);
  const write = admissionBound('commit');
  let rootsToCheck: Set<string> | null = null;
  let takeBack: {
    admitted: EditorDocumentValue;
    change: DocumentChange | null;
  } | null = null;
  const applyRepair = (
    after: EditorDocumentValue,
    repaired: DocumentChange,
    options: Readonly<{ renames?: boolean; settles?: 'all' | undefined }> = {}
  ) => {
    const repair = withoutRepairOrphans(schema, after, {
      change: repaired,
      value: repaired.apply(after),
    }).change;

    getUniqueDirectoryHost().applyTransactionSpecDocumentChangeStep(
      editor,
      options.renames
        ? snapshot.builder.applyPropertyWrites(repair)
        : snapshot.builder.apply(repair),
      {
        notifyTransactionListeners: false,
        selectionMapping: 'representation',
        settles: options.settles,
      }
    );

    // A settling repair's canonical merge settles too, so the take-back
    // never lands inside the text the merge joined.
    const constructed = snapshot.builder.finalize();

    if (constructed) {
      getUniqueDirectoryHost().applyTransactionSpecDocumentChangeStep(
        editor,
        constructed,
        {
          notifyTransactionListeners: false,
          selectionMapping: 'representation',
          settles: options.settles,
        }
      );
    }
    const change = constructed ? repair.compose(constructed.change) : repair;

    snapshot.admissionBase ??= after;
    snapshot.admissionRepair =
      snapshot.admissionRepair?.compose(change) ?? change;
    if (!options.renames) {
      rootsToCheck ??= new Set();
      for (const root of rootsThatCanMoveHolders(
        change,
        false,
        after,
        undefined
      )) {
        rootsToCheck.add(root);
      }
    }
    if (takeBack) takeBack.change = takeBack.change?.compose(change) ?? change;

    return change;
  };
  const admit = (from: EditorDocumentValue, by: DocumentChange) => {
    if (!admission) return;
    let before = from;
    let change = by;

    for (;;) {
      const after = snapshot.builder.value as EditorDocumentValue;
      const repaired = admission.commit({
        after,
        before,
        change,
        editor,
        indexOf: (root) => snapshot.builder.getIndex(root),
        loads,
      });

      if (!repaired) return;
      write();
      change = DocumentChange.isDocumentChange(repaired)
        ? applyRepair(after, repaired)
        : (repaired.reduce<DocumentChange | null>((applied, part) => {
            const next = applyRepair(
              snapshot.builder.value as EditorDocumentValue,
              part.change,
              part.settles ? { settles: 'all' } : {}
            );

            return applied ? applied.compose(next) : next;
          }, null) ?? DocumentChange.empty);
      before = after;
    }
  };
  const checkedTopology = new Map<string, Topology>();
  const repeatsIn = (roots: ReadonlySet<string>) => {
    const after = snapshot.builder.value as EditorDocumentValue;
    const held: Array<readonly [property: string, value: unknown]> = [];

    rootsToCheck = null;
    for (const root of roots) {
      if (root !== MAIN_ROOT_KEY && !Object.hasOwn(after.roots ?? {}, root)) {
        continue;
      }
      const before = Object.hasOwn(snapshot.roots, root)
        ? rootSourceOf(snapshot.roots, root)
        : null;
      const index = snapshot.builder.getIndex(root);
      const topology = getDefined(
        uniqueTopologyOf(
          owner,
          getUniqueDirectoryHost().retainTransactionSnapshotIndex(
            owner,
            snapshot,
            root
          ),
          valueRootNodes(after, root)
        )
      );

      topologyChangedHolders(
        checkedTopology.get(root) ??
          (before &&
            uniqueTopologyOf(
              owner,
              snapshot.baseRuntimeIndexes.get(root)?.() ??
                snapshotIndexOf(owner, before),
              before
            )),
        topology,
        (property, path) => held.push([property, index.node(path)[property]])
      );
      checkedTopology.set(root, topology);
    }

    return repairUniqueHolders({
      held,
      holdersOf: (key, value) => stateUniqueHolders(owner, key, value),
      incumbentOf: (key, value) => updateIncumbent(owner, key, value),
      indexOf: (root) => snapshot.builder.getIndex(root),
      schema,
    });
  };

  admit(stored, snapshot.activeChange.change);
  rootsToCheck = unadmittedRoots ?? rootsThatCanRepeat();
  let settledAt: DocumentChange | null = null;

  for (;;) {
    const after = snapshot.builder.value as EditorDocumentValue;
    const renamed = unique && rootsToCheck ? repeatsIn(rootsToCheck) : null;

    if (renamed) {
      write();
      const rename = applyRepair(after, renamed, { renames: true });

      admit(after, rename);
      continue;
    }
    if (!admission?.settle || settledAt === snapshot.builder.change) break;
    const settled = admission.settle(after, schema, {
      before: stored,
      change: snapshot.builder.change,
      editor,
      indexOf: (root) => snapshot.builder.getIndex(root),
    });

    if (!settled) break;
    write();
    applyEditorUpdateTag(snapshot.tags, DOCUMENT_SETTLED_TAG);
    takeBack ??= { admitted: after, change: null };

    const settlement = applyRepair(after, settled, {
      settles: snapshot.settlementSplit?.kind === 'carried' ? 'all' : undefined,
    });

    settledAt = snapshot.builder.change;
    admit(after, settlement);
  }
  if (!takeBack?.change) return;
  const { admitted, change } = takeBack;

  if (!documentChangeWritesOnlyElementProperties(change, admitted)) {
    reportEditorLifecycleError({
      cause: new Error(
        'The settle stage wrote more than element properties, so history replays it.'
      ),
      editor,
      phase: 'after-commit',
      pluginName: '$editor',
    });
    return;
  }
  snapshot.settlement = { admitted, change };
};
