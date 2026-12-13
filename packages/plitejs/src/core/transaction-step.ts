import type {
  AnyEditor as Editor,
  EditorDocumentValue,
  EditorTransactionChanged,
  EditorTransactionChangeHandler,
  EditorTransactionRemoved,
  EditorUpdateAnnotation,
  NodeKey,
  RootKey,
  Selection,
  SnapshotIndex,
} from '../interfaces/editor';
import type { Element } from '../interfaces/element';
import {
  type Descendant,
  type Node as PliteNode,
  NodeApi,
} from '../interfaces/node';
import type { Path } from '../interfaces/path';
import { RangeApi } from '../interfaces/range';
import { SelectionApi } from '../interfaces/selection';
import { getDefined } from '../internal/get-defined';
import { lawCheckEnabled } from '../internal/law-check';
import { readDocumentRootChildren } from '../internal/root-location';
import {
  deferNodeKeys,
  getStoredCopy,
  inheritNodeKeys,
  type ProjectionLane,
  recordStoredCopy,
} from '../utils/node-keys';
import { notifyAnchorChanges } from './anchor-state';
import { ChangeDraft, type DocumentChangeStep } from './change/builder';
import {
  classifyRootChange,
  getDocumentChangeAfterPaths,
  getDocumentChangeRemovedNodes,
  getDocumentChangeTopLevelRanges,
} from './change/classification';
import {
  bindV4DocumentChange,
  type DocumentChange,
  getDocumentChangeSplitRightBiasAt,
  getInternalDocumentChangeClassification,
  getInternalDocumentChangeEntries,
  getInternalDocumentChangeRecords,
  getInternalDocumentRootChange,
  getV4RecordSteps,
  isInternalRecordsOnlyChange,
  isUnboundV4DocumentChange,
  valueRootIndex,
} from './change/document-change';
import {
  type DocumentIndex,
  type NodeList,
  rootNodesOf,
} from './change/document-index';
import { visitRootNames } from './change/lazy-root';
import type { RootChange } from './change/root-change';
import {
  type JsonEditorValue,
  type JsonNode,
  type JsonToken,
  type OpenToken,
  PROPERTY_SECTION_LENGTH,
} from './change/tokens';
import { gridSchemaSpecOf } from './change/v4/grid';
import { isEditorDraftView } from './document-recorder';
import {
  getCurrentSelection,
  getCurrentSelectionRoot,
  nodeAtPath,
  setCurrentCaret,
  setCurrentSelection,
  syncImplicitTargetToCurrentSelection,
} from './draft-selection';
import {
  getEditorRuntimeOwner,
  getEditorSchema,
  getRuntimeActiveUpdateView,
} from './editor-runtime';
import type { InternalEditorSchemaApi } from './editor-schema';
import { transformImplicitTarget } from './implicit-target';
import {
  type ApplyDocumentChangeOptions,
  bumpMutationVersion,
  documentRecordsReplacement,
  documentReplacement,
  flushDeferredSpecBookmarks,
  getActiveDocumentChangeBuilder,
  getActiveUpdateRoot,
  getCurrentChildrenRoot,
  getTransactionSnapshot,
  getTransactionSpecContext,
  isEditorDryRun,
  markTransactionChanged,
  peekOwnerStore,
  rootsOfValue,
  rootSourceOf,
  type TransactionChangeBatch,
  type TransactionDraft,
  type TransactionSnapshot,
  isInCommandFrame,
  markSelectionPlaced,
} from './owner-store';
import { getCompiledEditorSchema, getPluginRegistry } from './plugin-registry';
import { isCoreProfilingActive, profileCoreDuration } from './profiling';
import {
  getChangeValue,
  getKnownTransactionIndex,
  getProtectedInlineSpacerNodes,
  getReadProjectionLane,
  indexedPropertyChange,
} from './projection-index';
import { MAIN_ROOT_KEY, toInternalRoot, toPublicRoot } from './public-root';
import { getValueRecords } from './record-store';
import {
  carriedHook,
  constructCanonicalDocumentChange,
} from './representation';
import { type CompiledEditorSchema, tracksPlaces } from './schema-compiler';
import { EditorNoncanonicalChangeError } from './schema-validation';
import { mapSelectionThroughChange } from './selection-protocol';
import { settleCaret, type SettledCaret, valueSite } from './set-root';
import { advanceSettlementSplit } from './settlement-split';
import {
  advancePathStableSnapshotIndex,
  assertBuiltUniqueMaps,
  EMPTY_RUNTIME_INDEX,
  indexSurelyHoldsNodeKey,
  mapSnapshotIndexThroughChange,
  promoteInheritedSnapshotIndex,
  snapshotIndexOf,
} from './snapshot-index';
import { resolveLiveCopyKey } from './state-snapshots';
import {
  assertProposeOnlyStepRoot,
  recordCoalescedChangeStep,
  runWithCoalescedDraftChange,
} from './transaction-draft';
import {
  caretBookHasRecordSelection,
  hasBookmarksIn,
  mapBookThroughStep,
  placeInDraft,
  pruneCaretBookRecords,
} from './view-carets';

/** @internal */
export const setChildren = (
  editor: Editor,
  children: Descendant[],
  _options: { invalidateRuntimeIndex?: boolean } = {}
) => {
  const root = getCurrentChildrenRoot(editor);

  if (!getTransactionSpecContext(editor)) {
    throw new Error('Editor children can only change inside editor.update.');
  }

  applyDocumentChangeStep(
    editor,
    getActiveDocumentChangeBuilder(editor).replaceRoot(root, children)
  );
};

export const getActiveTransactionDocumentChange = (editor: Editor) => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot) {
    throw new Error('Structural correction requires an active transaction.');
  }

  const { change } = snapshot.activeChange;

  return [...getInternalDocumentChangeEntries(change)].every(
    ([root]) => !!getInternalDocumentChangeClassification(change, root)
  )
    ? change
    : snapshot.builder.classify(change);
};

const SCHEMA_ORDERED_PREFIX_CACHE = new WeakMap<
  CompiledEditorSchema,
  boolean
>();

const hasOrderedPrefixRules = (compiled: CompiledEditorSchema): boolean => {
  const cached = SCHEMA_ORDERED_PREFIX_CACHE.get(compiled);

  if (cached !== undefined) return cached;

  let hasPrefix = (compiled.primaryRoot.content?.prefix?.length ?? 0) > 0;

  if (!hasPrefix) {
    for (const root of compiled.roots.values()) {
      if ((root.content?.prefix?.length ?? 0) > 0) {
        hasPrefix = true;
        break;
      }
    }
  }
  if (!hasPrefix) {
    for (const element of compiled.elements.byType.values()) {
      if ((element.content?.prefix?.length ?? 0) > 0) {
        hasPrefix = true;
        break;
      }
    }
  }

  SCHEMA_ORDERED_PREFIX_CACHE.set(compiled, hasPrefix);

  return hasPrefix;
};

export const createEditorDocumentChangeBuilder = (
  editor: Editor,
  value: JsonEditorValue,
  options: Readonly<{
    /** Replica replay may apply remote patch_record steps for undeclared non-authored sets. */
    allowUnknownRecords?: () => boolean;
    /** Configuration publication performs one explicit full-document validation. */
    validation?: 'configuration-publication' | 'incremental';
    /** A command frame's draft is a view under someone's pending change. */
    view?: boolean;
  }> = {}
) => {
  const revision = getPluginRegistry(editor);
  const schema: InternalEditorSchemaApi = getEditorSchema(editor);
  const validation = options.validation ?? 'incremental';
  const assertRevision = () => {
    if (getPluginRegistry(editor) !== revision) {
      throw new Error(
        'Document construction cannot cross an editor schema revision.'
      );
    }
  };

  const compiled = getCompiledEditorSchema(editor);

  return new ChangeDraft(value, {
    tracksPlaces: tracksPlaces(compiled),
    tracksPrefixEvents: hasOrderedPrefixRules(compiled),
    view: options.view ? () => true : () => isEditorDraftView(editor),
    adoptCanonicalBaseline: (candidate) => {
      schema.adoptDocumentBaseline(candidate as EditorDocumentValue);
    },
    assertCanonical: (candidate, change) => {
      assertRevision();
      if (
        !constructCanonicalDocumentChange(editor, candidate, change, {
          before: value,
          displacement: 'none',
          preserveInlineSpacersAdjacentTo: (root) =>
            getProtectedInlineSpacerNodes(editor, candidate, root),
        }).empty
      ) {
        throw new EditorNoncanonicalChangeError();
      }
    },
    construct: (
      {
        after,
        before,
        carried,
        change,
        indexedAfter,
        indexedBefore,
        orderedPrefixEvents,
        sinceValidated,
      },
      preparation
    ) => {
      assertRevision();

      return constructCanonicalDocumentChange(editor, after, change, {
        before,
        carried: carried && carriedHook(compiled, carried),
        fitPreparation: preparation,
        indexedAfter,
        indexedBefore,
        orderedPrefixEvents,
        preserveInlineSpacersAdjacentTo: (root) =>
          getProtectedInlineSpacerNodes(editor, after, root),
        sinceValidated,
      });
    },
    indexConstructedRoot: schema.indexConstructedRoot,
    isSetValued: (node, key, context) =>
      schema.isSetValuedProperty(node, key, context),
    preparationAuthority: revision,
    preparationRevision: () => revision,
    ...(validation === 'incremental'
      ? {
          validate: (candidate) => {
            assertRevision();
            schema.assertDocument(candidate);
          },
          validateConstructed: ({
            after,
            before,
            change,
            indexedAfter,
            indexedBefore,
          }) => {
            assertRevision();
            schema.validateDocumentChange({
              after: after as EditorDocumentValue,
              ...(options.allowUnknownRecords?.()
                ? { allowUnknownRecords: true }
                : {}),
              before: before as EditorDocumentValue,
              change,
              indexedAfter,
              indexedBefore,
            });
          },
          checkConstructed: ({ after, before, ...input }) => {
            assertRevision();
            schema.checkDocumentChange({
              ...input,
              after: after as EditorDocumentValue,
              ...(options.allowUnknownRecords?.()
                ? { allowUnknownRecords: true }
                : {}),
              before: before as EditorDocumentValue,
            });
          },
          validateRecordsOnlyChange: (change, after) => {
            assertRevision();
            schema.assertRecordChangeValid(
              after as EditorDocumentValue,
              change,
              options.allowUnknownRecords?.()
                ? { allowUnknownRecords: true }
                : undefined
            );
          },
        }
      : {}),
  });
};

export const rebindTransactionBuilderToCurrentSchema = (
  editor: Editor,
  snapshot: TransactionSnapshot
) => {
  const builder = createEditorDocumentChangeBuilder(
    editor,
    getChangeValue(snapshot.roots, snapshot.records),
    { validation: 'configuration-publication' }
  );

  builder.resume(snapshot.builder.checkpoint());
  snapshot.builder = builder;
  snapshot.builderValidation = 'configuration-publication';
};

export const applyDocumentChangeStep = (
  editor: Editor,
  step: DocumentChangeStep,
  options: ApplyDocumentChangeOptions = {}
) => {
  if (!getTransactionSpecContext(editor)) {
    throw new Error('Document changes require an active transaction draft.');
  }

  assertProposeOnlyStepRoot(editor, step.change);
  const snapshot = getTransactionSnapshot(editor);

  if (
    snapshot &&
    !step.change.empty &&
    (snapshot.textInsertIntentDepth ?? 0) === 0
  ) {
    snapshot.groupingIntent = null;
  }
  applyTransactionSpecDocumentChangeStep(editor, step, options);
};

export const applyBuiltDocumentChange = (
  editor: Editor,
  build: (builder: ChangeDraft, root: RootKey) => DocumentChangeStep,
  options: ApplyDocumentChangeOptions &
    Readonly<{
      hasKeyRebinds?: boolean;
      nodeKeyTransfers?: ReadonlyArray<
        Readonly<{
          path: Path;
          source: Descendant;
        }>
      >;
      storedCopies?: ReadonlyArray<
        Readonly<{
          path: Path;
          source: Descendant;
        }>
      >;
    }> = {}
) => {
  const root = getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY;
  const step = build(getActiveDocumentChangeBuilder(editor), root);
  const { hasKeyRebinds, nodeKeyTransfers, storedCopies, ...applyOptions } =
    options;

  if (hasKeyRebinds) {
    const activeSnapshot = getTransactionSnapshot(editor);

    if (activeSnapshot) activeSnapshot.reboundNodeKeys = 'all';
  }

  if (storedCopies?.length) {
    const beforeIndex =
      step.indexedBefore.get(root) ?? valueRootIndex(step.before, root);
    const afterIndex =
      step.indexedAfter.get(root) ?? valueRootIndex(step.after, root);
    const owner = getEditorRuntimeOwner(editor);

    for (const { path, source } of storedCopies) {
      const copy = afterIndex.find(path) as Descendant | undefined;
      const beforeNode = beforeIndex.find(path) as Descendant | undefined;
      const earlier = getStoredCopy(source, owner);

      if (
        copy &&
        copy !== beforeNode &&
        !(earlier && resolveLiveCopyKey(owner, earlier))
      ) {
        recordStoredCopy(source, owner, copy);
      }
    }
  }

  if (nodeKeyTransfers) {
    const activeSnapshot = getTransactionSnapshot(editor);
    const after = valueRootIndex(step.after, root);
    const owner = getEditorRuntimeOwner(editor);
    const lane = getReadProjectionLane(owner);
    const onTransferRebind =
      activeSnapshot && activeSnapshot.reboundNodeKeys !== 'all'
        ? (previousKey: NodeKey, nextKey: NodeKey) => {
            if (activeSnapshot.reboundNodeKeys === 'all') return;
            let bucket = activeSnapshot.reboundNodeKeys;

            if (!bucket) {
              bucket = new Set<NodeKey>();
              activeSnapshot.reboundNodeKeys = bucket;
            }

            bucket.add(previousKey);
            bucket.add(nextKey);
          }
        : undefined;

    for (const transfer of nodeKeyTransfers) {
      const targetNode = after.node(transfer.path) as Descendant;

      inheritNodeKeys(
        targetNode,
        transfer.source,
        owner,
        lane,
        onTransferRebind
      );
    }
  }

  applyDocumentChangeStep(editor, step, applyOptions);
};

const createTransactionChanged = ({
  after,
  before,
  change,
  indexedAfter,
  indexedBefore,
  keys,
}: Readonly<{
  after: EditorDocumentValue;
  before: EditorDocumentValue;
  change: DocumentChange;
  indexedAfter: ReadonlyMap<string, DocumentIndex>;
  indexedBefore: ReadonlyMap<string, DocumentIndex>;
  keys: (root: string) => StepNodeKeys;
}>): EditorTransactionChanged => {
  const classifications = new Map<
    string,
    ReturnType<typeof classifyRootChange>
  >();
  const changedPaths = new Map<string, readonly Path[]>();
  const removedNodes = new Map<string, readonly EditorTransactionRemoved[]>();
  const topLevelRanges = new Map<
    string,
    ReturnType<typeof getDocumentChangeTopLevelRanges>
  >();

  const afterIndexes = new Map(indexedAfter);
  const beforeIndexes = new Map(indexedBefore);
  const getIndex = (phase: 'after' | 'before', root: string): DocumentIndex => {
    const indexes = phase === 'after' ? afterIndexes : beforeIndexes;
    const cached = indexes.get(root);

    if (cached) return cached;

    const index = valueRootIndex(phase === 'after' ? after : before, root);

    indexes.set(root, index);

    return index;
  };
  const getClassification = (root: string) => {
    const cached = classifications.get(root);

    if (cached) return cached;

    const existing = getInternalDocumentChangeClassification(change, root);

    if (existing) {
      classifications.set(root, existing);

      return existing;
    }

    const rootChange = getInternalDocumentRootChange(change, root);

    if (!rootChange) return null;

    const classification = classifyRootChange(
      rootChange,
      getIndex('before', root),
      getIndex('after', root)
    );

    classifications.set(root, classification);

    return classification;
  };
  const getPaths = (root: string): readonly Path[] => {
    const cached = changedPaths.get(root);

    if (cached) return cached;

    const classification = getClassification(root);
    const rootChange = getInternalDocumentRootChange(change, root);
    const paths = Object.freeze(
      (classification && !classification.structure
        ? classification.paths
        : rootChange
          ? getDocumentChangeAfterPaths(rootChange, getIndex('after', root))
          : []
      ).map((path) => Object.freeze([...path]))
    );

    changedPaths.set(root, paths);

    return paths;
  };
  const getRemoved = (root: string): readonly EditorTransactionRemoved[] => {
    const cached = removedNodes.get(root);

    if (cached) return cached;

    const rootChange = getInternalDocumentRootChange(change, root);
    let removed: readonly EditorTransactionRemoved[] = Object.freeze([]);

    if (rootChange) {
      const indexes = keys(root);

      removed = getDocumentChangeRemovedNodes(
        rootChange,
        { document: getIndex('before', root), keys: indexes.before },
        change.deleteRoots.has(root)
          ? null
          : { document: getIndex('after', root), keys: indexes.after }
      ) as readonly EditorTransactionRemoved[];
    }

    removedNodes.set(root, removed);

    return removed;
  };
  const getTopLevelRanges = (root: string) => {
    const cached = topLevelRanges.get(root);

    if (cached) return cached;

    const rootChange = getInternalDocumentRootChange(change, root);
    const ranges = rootChange
      ? getDocumentChangeTopLevelRanges(
          rootChange,
          getIndex('before', root),
          getIndex('after', root)
        )
      : Object.freeze([]);

    topLevelRanges.set(root, ranges);

    return ranges;
  };

  return Object.freeze({
    has: (kind, root) => {
      const internalRoot = toInternalRoot(root);
      const classification = getClassification(internalRoot);

      return kind === 'structure'
        ? Boolean(
            classification?.structure ||
            change.createRoots.has(internalRoot) ||
            change.deleteRoots.has(internalRoot)
          )
        : (classification?.[kind] ?? false);
    },
    paths: (root) => getPaths(toInternalRoot(root)),
    removed: (root) => getRemoved(toInternalRoot(root)),
    topLevelRanges: (root) => getTopLevelRanges(toInternalRoot(root)),
  });
};

/** Observe document changes only for the duration of the active transaction. */
export const withTransactionDocumentChangeObserver = <T>(
  editor: Editor,
  listener: import('../interfaces/editor').EditorTransactionChangeHandler<Editor>,
  fn: () => T
): T => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot) {
    throw new Error(
      'Transaction document-change observers require an active transaction.'
    );
  }

  const scopedListener: typeof listener = (context) => {
    listener(context);
  };

  snapshot.transactionChangeObservers.add(scopedListener);

  try {
    return fn();
  } finally {
    snapshot.transactionChangeObservers.delete(scopedListener);
  }
};

const getDocumentRootChildren = (
  value: JsonEditorValue,
  root: RootKey
): readonly Descendant[] =>
  (readDocumentRootChildren(value, root) ?? []) as readonly Descendant[];

const getDocumentRootNodes = (
  value: JsonEditorValue,
  root: RootKey
): NodeList<Descendant> =>
  (root === MAIN_ROOT_KEY
    ? rootNodesOf<JsonNode, 'children'>(value, 'children')
    : rootNodesOf<JsonNode, string>(
        value.roots ?? {},
        root
      )) as NodeList<Descendant>;

type StepNodeKeys = Readonly<{ after: SnapshotIndex; before: SnapshotIndex }>;

const inheritDocumentChangeStepNodeKeys = (
  editor: Editor,
  snapshot: TransactionSnapshot,
  step: DocumentChangeStep,
  options: Readonly<{
    defer?: TransactionDraft['id'];
    preparedRootIndexes?: ApplyDocumentChangeOptions['preparedRootIndexes'];
  }> = {}
) => {
  const owner = getEditorRuntimeOwner(editor);
  const publishNodeKeys = getTransactionSpecContext(editor)?.kind !== 'spec';
  const indexes = new Map<string, StepNodeKeys>();
  const changedEntries = [...getInternalDocumentChangeEntries(step.change)];
  const changedByRoot = new Map(changedEntries);
  const changedRoots = new Set(changedEntries.map(([r]) => r));
  const afterNamedRoots = step.after.roots
    ? [...visitRootNames(step.after.roots)]
    : [];
  const hasMultipleRoots = afterNamedRoots.length > 0;
  let unchangedRootIndexesCache: Map<string, SnapshotIndex> | null = null;
  const inProgressRoots = new Set<string>();
  const deferredSettles = new Map<string, () => SnapshotIndex>();

  const buildRootMapper = (root: string, rootChange: RootChange) => {
    const before =
      step.indexedBefore.get(root) ?? valueRootIndex(step.before, root);
    const after =
      step.indexedAfter.get(root) ?? valueRootIndex(step.after, root);
    const currentIndex = snapshot.rootIndexes.get(root);
    const baseIndex = snapshot.baseRuntimeIndexes.get(root);
    const previousIndex =
      root === snapshot.childrenRoot ? snapshot.previousSnapshot?.index : null;
    let sourceIndex: SnapshotIndex | undefined;
    const lane: ProjectionLane = isInCommandFrame(owner)
      ? 'proposed'
      : 'stored';
    const getSourceIndex = () =>
      (sourceIndex ??=
        currentIndex ??
        baseIndex?.() ??
        previousIndex ??
        snapshotIndexOf(
          owner,
          getDocumentRootChildren(step.before, root),
          lane
        ));
    const mapIndex = () => {
      inProgressRoots.add(root);
      try {
        const source = getSourceIndex();
        const markKeyRebind = (
          previousKey: NodeKey | null,
          nextKey: NodeKey
        ) => {
          if (snapshot.reboundNodeKeys === 'all') return;
          let target = snapshot.reboundNodeKeys;

          if (!target) {
            target = new Set<NodeKey>();
            snapshot.reboundNodeKeys = target;
          }

          if (previousKey !== null) target.add(previousKey);
          target.add(nextKey);
        };
        const preparedRoot = options.preparedRootIndexes?.get(root);

        if (
          preparedRoot &&
          preparedRoot.lane === lane &&
          preparedRoot.after === after &&
          preparedRoot.before === source
        ) {
          const adopted = publishNodeKeys
            ? promoteInheritedSnapshotIndex(
                owner,
                preparedRoot.index,
                after,
                lane,
                markKeyRebind
              )
            : preparedRoot.index;

          if (adopted) return adopted;
        }
        const classification = getInternalDocumentChangeClassification(
          step.change,
          root
        );
        const property = indexedPropertyChange(
          owner,
          before,
          after,
          classification
        );
        const hasMultipleChangedRoots = changedEntries.length > 1;
        const pathStable =
          !hasMultipleChangedRoots &&
          classification &&
          !classification.structure &&
          property !== 'restamp' &&
          snapshot.discardedNodeKeys.size === 0;

        const stepCandidates = step.runtimeCandidates.get(root);

        return pathStable
          ? advancePathStableSnapshotIndex(
              before,
              after,
              rootChange,
              source,
              owner,
              stepCandidates,
              publishNodeKeys ? 'publish' : 'inherited',
              property === 'reroot',
              lane,
              (stepCandidates?.length ?? 0) > 0,
              makeIsKeyLiveInOtherRoot(root, lane),
              markKeyRebind
            )
          : mapSnapshotIndexThroughChange(
              before,
              after,
              rootChange,
              source,
              owner,
              snapshot.discardedNodeKeys,
              stepCandidates,
              publishNodeKeys ? 'publish' : 'inherited',
              lane,
              makeIsKeyLiveInOtherRoot(root, lane),
              hasMultipleChangedRoots,
              markKeyRebind
            );
      } finally {
        inProgressRoots.delete(root);
      }
    };

    return { baseIndex, currentIndex, getSourceIndex, mapIndex };
  };

  const ensureMappedChangedRoot = (root: string): StepNodeKeys | null => {
    const existing = indexes.get(root);

    if (existing) return existing;
    if (inProgressRoots.has(root)) return null;
    const rootChange = changedByRoot.get(root);

    if (!rootChange) return null;
    const { baseIndex, currentIndex, getSourceIndex, mapIndex } =
      buildRootMapper(root, rootChange);
    const mappedIndex = mapIndex();
    const resolvedSourceIndex = getSourceIndex();

    if (!currentIndex && !baseIndex) {
      snapshot.baseRuntimeIndexes.set(root, () => resolvedSourceIndex);
    }
    if (!publishNodeKeys) {
      snapshot.specRootIndexBases ??= new Map();
      if (!snapshot.specRootIndexBases.has(root)) {
        snapshot.specRootIndexBases.set(root, resolvedSourceIndex);
      }
    }

    snapshot.rootIndexes.set(
      root,
      step.change.deleteRoots.has(root) ? EMPTY_RUNTIME_INDEX : mappedIndex
    );
    const pair = Object.freeze({
      after: mappedIndex,
      before: resolvedSourceIndex,
    });

    indexes.set(root, pair);

    return pair;
  };

  const makeIsKeyLiveInOtherRoot = (
    currentRoot: string,
    lane: ProjectionLane
  ): ((key: NodeKey, changedRootsOnly?: boolean) => boolean) | undefined => {
    if (!hasMultipleRoots) return undefined;

    return (key: NodeKey, changedRootsOnly = false) => {
      for (const [mappedRoot, pair] of indexes) {
        if (
          mappedRoot !== currentRoot &&
          indexSurelyHoldsNodeKey(owner, pair.after, key)
        ) {
          return true;
        }
      }
      for (const [otherRoot] of changedEntries) {
        if (
          otherRoot === currentRoot ||
          indexes.has(otherRoot) ||
          inProgressRoots.has(otherRoot)
        ) {
          continue;
        }
        const otherIndex = options.defer
          ? deferredSettles.get(otherRoot)?.()
          : ensureMappedChangedRoot(otherRoot)?.after;

        if (otherIndex && indexSurelyHoldsNodeKey(owner, otherIndex, key)) {
          return true;
        }
      }
      if (changedRootsOnly) return false;
      if (!unchangedRootIndexesCache) {
        unchangedRootIndexesCache = new Map();
        const allAfterRoots = [MAIN_ROOT_KEY, ...afterNamedRoots];

        for (const otherRoot of allAfterRoots) {
          if (changedRoots.has(otherRoot)) continue;
          const otherIndex =
            snapshot.rootIndexes.get(otherRoot) ??
            snapshot.baseRuntimeIndexes.get(otherRoot)?.() ??
            (otherRoot === snapshot.childrenRoot
              ? snapshot.previousSnapshot?.index
              : undefined) ??
            snapshotIndexOf(
              owner,
              getDocumentRootChildren(step.after, otherRoot),
              lane
            );

          unchangedRootIndexesCache.set(otherRoot, otherIndex);
        }
      }
      for (const [otherRoot, otherIndex] of unchangedRootIndexesCache) {
        if (
          otherRoot !== currentRoot &&
          indexSurelyHoldsNodeKey(owner, otherIndex, key)
        ) {
          return true;
        }
      }

      return false;
    };
  };

  if (options.defer) {
    for (const [root, rootChange] of changedEntries) {
      const { getSourceIndex, mapIndex } = buildRootMapper(root, rootChange);
      let mappedIndex: SnapshotIndex | undefined;
      const settle = () => {
        if (!mappedIndex) {
          mappedIndex = mapIndex();
          if (!publishNodeKeys) {
            snapshot.specRootIndexBases ??= new Map();
            if (!snapshot.specRootIndexBases.has(root)) {
              snapshot.specRootIndexBases.set(root, getSourceIndex());
            }
          }
          if (snapshot.baseRuntimeIndexes.get(root) === settle) {
            snapshot.rootIndexes.set(root, mappedIndex);
          }
        }

        return mappedIndex;
      };

      deferredSettles.set(root, settle);
      snapshot.rootIndexes.delete(root);
      snapshot.baseRuntimeIndexes.set(root, settle);
      deferNodeKeys(owner, options.defer, root, settle);
    }
  } else {
    for (const [root] of changedEntries) {
      ensureMappedChangedRoot(root);
    }
  }
  for (const root of step.change.deleteRoots) {
    snapshot.deletedRoots.add(root);
    if (indexes.has(root)) continue;

    if (options.defer) {
      snapshot.rootIndexes.delete(root);
      snapshot.baseRuntimeIndexes.set(root, () => EMPTY_RUNTIME_INDEX);
      continue;
    }

    const currentIndex = snapshot.rootIndexes.get(root);
    const baseIndex = snapshot.baseRuntimeIndexes.get(root);

    if (!currentIndex && !baseIndex) {
      const previousIndex =
        root === snapshot.childrenRoot
          ? snapshot.previousSnapshot?.index
          : null;
      const beforeChildren = getDocumentRootChildren(step.before, root);
      const deleteLane: ProjectionLane = isInCommandFrame(owner)
        ? 'proposed'
        : 'stored';
      let resolvedBase: SnapshotIndex | undefined;

      snapshot.baseRuntimeIndexes.set(
        root,
        () =>
          (resolvedBase ??=
            previousIndex ?? snapshotIndexOf(owner, beforeChildren, deleteLane))
      );
    }

    snapshot.rootIndexes.set(root, EMPTY_RUNTIME_INDEX);
  }
  if (lawCheckEnabled()) {
    const roots = rootsOfValue(step.after);

    for (const root of indexes.keys()) {
      assertBuiltUniqueMaps(
        owner,
        root,
        rootSourceOf(roots, root),
        getKnownTransactionIndex(snapshot, root) ?? null
      );
    }
  }

  return indexes;
};

/**
 * The caret a step's mapping gives, unless the step took the caret's text and
 * left the element that held it with none. A draft step may do that before
 * canonical construction builds the element's text, so the mapping parks the
 * caret on a neighbor and the element is remembered; the step that gives the
 * element a text again puts the caret at that text's start.
 */
const keepStrandedCaret = (
  editor: Editor,
  specContext: TransactionDraft,
  caretBefore: SettledCaret,
  mapped: SettledCaret,
  step: DocumentChangeStep,
  root: string,
  indexes: StepNodeKeys | undefined
): SettledCaret => {
  const after = step.after as EditorDocumentValue;
  const pending =
    specContext.strandedCaret?.root === root &&
    specContext.strandedCaret.selection === caretBefore.selection
      ? specContext.strandedCaret
      : undefined;

  specContext.strandedCaret = undefined;

  const { selection } = mapped;

  if (!indexes || !selection || SelectionApi.isNode(selection)) return mapped;

  const schema = getEditorSchema(editor);
  const firstText = (node: PliteNode) => {
    const [text] = NodeApi.texts(node, {
      pass: ([child]) => NodeApi.isElement(child) && schema.isVoid(child),
    });

    return text;
  };
  const textIn = (key: NodeKey) => {
    const path = indexes.after.pathOf(key);
    const node = path
      ? nodeAtPath(getDocumentRootNodes(after, root), path)
      : undefined;

    if (!path || !node) return undefined;

    const text = firstText(node);

    return text ? [...path, ...text[1]] : null;
  };
  const removesTextAndLeavesTextless = (textPath: Path) => {
    const rootChange = getInternalDocumentRootChange(step.change, root);

    if (!rootChange) return false;

    const { from } = (
      step.indexedBefore.get(root) ?? valueRootIndex(step.before, root)
    ).nodeRange(textPath);

    if (rootChange.mapPos(from, 1, 'after') !== null) return false;

    const afterIndex =
      step.indexedAfter.get(root) ?? valueRootIndex(step.after, root);
    let leavesTextless = false;

    rootChange.iterChangedRanges(
      (_fromBefore, _toBefore, fromAfter, toAfter) => {
        leavesTextless ||= afterIndex
          .nodeRangesTouching(fromAfter, toAfter)
          .some(({ kind, path }) => {
            if (kind !== 'element') return false;

            const node = afterIndex.node(path) as Element;

            return !schema.isVoid(node) && !firstText(node);
          });
      }
    );

    return leavesTextless;
  };

  if (pending) {
    const path = textIn(pending.key);

    if (path === null) {
      specContext.strandedCaret = { ...pending, selection };
    }
    if (!path || !SelectionApi.isText(selection)) return mapped;

    const point = { ...selection.anchor, offset: 0, path };

    return settleCaret(
      valueSite(getEditorSchema(editor), () => after),
      mapped,
      { root, selection: { ...selection, anchor: point, focus: point } },
      'carry'
    );
  }

  const held = caretBefore.selection;

  if (!held || !SelectionApi.isText(held) || !RangeApi.isCollapsed(held)) {
    return mapped;
  }

  if (!removesTextAndLeavesTextless(held.anchor.path)) return mapped;

  const heldText = indexes.before.keyAt(held.anchor.path);

  if (!heldText || indexes.after.pathOf(heldText)) return mapped;

  for (let depth = held.anchor.path.length - 1; depth > 0; depth--) {
    const key = indexes.before.keyAt(held.anchor.path.slice(0, depth));
    const path = key ? textIn(key) : undefined;

    if (path === undefined) continue;
    if (path === null && key) {
      specContext.strandedCaret = { key, root, selection };
    }

    break;
  }

  return mapped;
};

export const applyTransactionSpecDocumentChangeStep = (
  editor: Editor,
  step: DocumentChangeStep,
  options: ApplyDocumentChangeOptions = {}
) => {
  const snapshot = getTransactionSnapshot(editor);

  const specContext = getTransactionSpecContext(editor);

  if (!snapshot || !specContext) {
    throw new Error('Missing transaction-spec builder state.');
  }

  if (
    !peekOwnerStore(editor)?.draft.inDocumentReplacement &&
    !step.change.empty &&
    snapshot.annotations.get(documentReplacement.key)?.value === true
  ) {
    if (
      snapshot.annotations.get(documentRecordsReplacement.key)?.value === true
    ) {
      throw new Error(
        'tx.value.replace(..., { records: "replace" }) cannot be combined with other document writes in the same update.'
      );
    }
    snapshot.annotations.set(documentReplacement.key, {
      type: documentReplacement as EditorUpdateAnnotation,
      value: false,
    });
  }

  const schema = getEditorSchema(editor);

  snapshot.settlementSplit = advanceSettlementSplit(
    snapshot,
    step,
    options.settles,
    (node, key, context) => schema.isSetValuedProperty(node, key, context),
    gridSchemaSpecOf(getCompiledEditorSchema(editor))
  );

  const before = step.before as EditorDocumentValue;
  const after = step.after as EditorDocumentValue;
  const hasRoot = (root: string) =>
    root === MAIN_ROOT_KEY || Object.hasOwn(after.roots ?? {}, root);
  const activeRoot = getCurrentChildrenRoot(editor);
  const nextRoot = hasRoot(activeRoot) ? activeRoot : MAIN_ROOT_KEY;
  const selectionBefore = getCurrentSelection(editor);
  const selectionRoot = getCurrentSelectionRoot(editor);
  const explicitSelection = options.selection;
  flushDeferredSpecBookmarks(specContext);
  // An explicit selection places before the step maps the book, so a caret it
  // takes from another view parks in the document that caret sat in.
  const placed = explicitSelection
    ? placeInDraft(
        editor,
        specContext.caret,
        {
          ...specContext.caret,
          ...settleCaret(
            valueSite(getEditorSchema(editor), () => after),
            specContext.caret,
            {
              root: explicitSelection.root,
              selection: explicitSelection.value,
            },
            'place'
          ),
        },
        () => before
      )
    : null;
  const carets = placed ?? specContext.caret;
  const changedRoots = [...getInternalDocumentChangeEntries(step.change)];
  const deferSpecBookmarks =
    specContext.kind === 'spec' &&
    !snapshot.frameSelection &&
    snapshot.builder.draftSteps.length === 1 &&
    carets.book === specContext.baseCaret.book &&
    !options.carried &&
    options.selectionMapping !== 'representation';

  const inheritOptions = {
    defer:
      specContext.kind === 'spec' &&
      explicitSelection !== undefined &&
      !changedRoots.some(([root]) => hasBookmarksIn(carets.book, root))
        ? specContext.id
        : undefined,
    ...(options.preparedRootIndexes
      ? { preparedRootIndexes: options.preparedRootIndexes }
      : {}),
  };
  const runtimeIndexes = isCoreProfilingActive()
    ? profileCoreDuration(
        specContext.kind === 'spec'
          ? 'transaction-draft-runtime-paths'
          : 'transaction-node-keys',
        () =>
          inheritDocumentChangeStepNodeKeys(
            editor,
            snapshot,
            step,
            inheritOptions
          )
      )
    : inheritDocumentChangeStepNodeKeys(editor, snapshot, step, inheritOptions);
  const selectionRuntimeIndexes = runtimeIndexes.get(selectionRoot);
  specContext.currentChildrenRoot = nextRoot;

  const mapThroughStep = (
    selection: Selection | SettledCaret,
    root: string
  ) => {
    const indexes = runtimeIndexes.get(root);

    return mapSelectionThroughChange(
      editor,
      selection,
      step.change,
      before,
      after,
      root,
      {
        ...(options.selectionAssociation
          ? { association: options.selectionAssociation }
          : {}),
        ...(options.selectionMapping === 'representation'
          ? { preferPositionMapping: true }
          : {}),
        ...(indexes ? { runtimeIndexes: indexes } : {}),
      }
    );
  };
  const stepDropsRecord = (change: DocumentChange): boolean => {
    for (const writes of getInternalDocumentChangeRecords(change).values()) {
      for (const json of writes.values()) {
        if (json === null) return true;
      }
    }
    for (const regStep of getV4RecordSteps(change)) {
      if (regStep.action === 'drop') return true;
    }

    return false;
  };
  const leavesSelection =
    !explicitSelection &&
    !options.carried &&
    isInternalRecordsOnlyChange(step.change) &&
    ((!SelectionApi.isRecord(selectionBefore) &&
      !caretBookHasRecordSelection(carets.book)) ||
      !stepDropsRecord(step.change));

  if (leavesSelection) {
    bumpMutationVersion(editor);
  } else {
    const mappedCaret =
      !explicitSelection && selectionBefore
        ? mapThroughStep(
            {
              root: specContext.caret.root,
              selection: specContext.caret.selection,
              session: specContext.caret.session,
              inSetRoot: specContext.caret.inSetRoot,
            },
            selectionRoot
          )
        : null;
    const caret =
      mappedCaret && hasRoot(mappedCaret.root)
        ? keepStrandedCaret(
            editor,
            specContext,
            carets,
            mappedCaret,
            step,
            selectionRoot,
            selectionRuntimeIndexes
          )
        : null;

    const mapSpecBook = (book: typeof carets.book) => {
      let resolvedRuntimeIndexes: typeof runtimeIndexes | null = null;

      return pruneCaretBookRecords(
        mapBookThroughStep(book, {
          ...(options.carried ? { carried: options.carried } : {}),
          before: (root) =>
            step.indexedBefore.get(root) ?? valueRootIndex(step.before, root),
          deletedRoots: step.change.deleteRoots,
          keys: (root) => {
            const existing = runtimeIndexes.get(root);

            if (existing) return existing;
            resolvedRuntimeIndexes ??= inheritDocumentChangeStepNodeKeys(
              editor,
              snapshot,
              step
            );

            return getDefined(resolvedRuntimeIndexes.get(root));
          },
          map: (selection, root) => mapThroughStep(selection, root).selection,
          roots: changedRoots,
        }),
        getValueRecords(after)
      );
    };

    specContext.caret = {
      ...carets,
      book: deferSpecBookmarks ? carets.book : mapSpecBook(carets.book),
    };
    if (deferSpecBookmarks) {
      specContext.deferredSpecAssociation = options.selectionAssociation;
      specContext.deferredSpecBookmarks = () => {
        specContext.caret = {
          ...specContext.caret,
          book: mapSpecBook(specContext.caret.book),
        };
      };
    }
    if (explicitSelection) {
      setCurrentSelection(
        editor,
        explicitSelection.value,
        explicitSelection.root
      );
    } else if (caret) {
      setCurrentCaret(editor, caret);
    } else {
      setCurrentSelection(
        editor,
        null,
        hasRoot(selectionRoot) ? selectionRoot : nextRoot
      );
    }
    if (explicitSelection) {
      markSelectionPlaced(specContext);
      syncImplicitTargetToCurrentSelection(editor);
    } else if (caret && caret !== mappedCaret) {
      syncImplicitTargetToCurrentSelection(editor);
    } else {
      transformImplicitTarget(
        editor,
        step.change,
        before,
        after,
        selectionRoot,
        {
          association: options.selectionAssociation,
          preferPositionMapping: options.selectionMapping === 'representation',
          ...(selectionRuntimeIndexes
            ? { runtimeIndexes: selectionRuntimeIndexes }
            : {}),
        }
      );
    }
  }

  if (
    !options.reconcilingSharedFields &&
    snapshot.stagedSharedFields.size > 0
  ) {
    for (const regStep of getV4RecordSteps(step.change)) {
      snapshot.stagedSharedFields.delete(regStep.id);
    }
  }
  notifyAnchorChanges(editor, step.change, step.indexedAfter, {
    replace: snapshot.reason === 'replace',
  });
  markTransactionChanged(editor);
  specContext.draftEpoch += 1;
  options.beforeListeners?.();

  if (options.notifyTransactionListeners === false) return;

  const specOrDryRun = specContext.kind === 'spec' || isEditorDryRun(editor);
  const batch: TransactionChangeBatch = {
    after,
    before,
    change: step.change,
    indexedAfter: step.indexedAfter,
    indexedBefore: step.indexedBefore,
    keys: runtimeIndexes,
    selectionBefore,
    selectionRoot,
  };

  const coalescedFrame = !specOrDryRun ? snapshot.coalescedChange : null;

  if (coalescedFrame) {
    if (snapshot.transactionChangeObservers.size > 0) {
      const deferred = coalescedFrame.deferredObservers;
      const immediate = deferred
        ? [...snapshot.transactionChangeObservers].filter(
            (observer) => !deferred.has(observer)
          )
        : undefined;

      if (!immediate || immediate.length > 0) {
        dispatchTransactionChange(
          editor,
          snapshot,
          batch,
          'observers',
          immediate
        );
      }
    }
    recordCoalescedChangeStep(coalescedFrame, batch);

    return;
  }

  dispatchTransactionChange(
    editor,
    snapshot,
    batch,
    specOrDryRun ? 'observers' : 'all'
  );
};

const dispatchTransactionChange = (
  editor: Editor,
  snapshot: TransactionSnapshot,
  batch: TransactionChangeBatch,
  target: 'all' | 'observers' | 'plugins',
  observers?: ReadonlyArray<EditorTransactionChangeHandler<Editor>>
) => {
  const activeObservers = observers ?? [...snapshot.transactionChangeObservers];
  const listeners =
    target === 'observers'
      ? activeObservers
      : target === 'plugins'
        ? [...getPluginRegistry(editor).transactionChangeListeners]
        : [
            ...getPluginRegistry(editor).transactionChangeListeners,
            ...activeObservers,
          ];

  if (listeners.length === 0) return;

  const context = {
    after: batch.after,
    before: batch.before,
    change: batch.change,
    changed: createTransactionChanged({
      ...batch,
      keys: (root) => {
        const indexes = batch.keys.get(root);

        if (!indexes) {
          throw new Error(
            `changed.removed() cannot read root "${root}" while its node keys are deferred inside a frame.`
          );
        }

        return indexes;
      },
    }),
    editor,
    selectionAfter: getCurrentSelection(editor),
    selectionAfterRoot: toPublicRoot(getCurrentSelectionRoot(editor)),
    selectionBefore: batch.selectionBefore,
    selectionBeforeRoot: toPublicRoot(batch.selectionRoot),
    tx: getRuntimeActiveUpdateView(editor),
  };

  const liveObservers = snapshot.transactionChangeObservers;

  for (const listener of listeners) {
    if (!observers && target === 'observers' && !liveObservers.has(listener)) {
      continue;
    }
    listener(context);
  }
};

export const runWithCoalescedTransactionChange = <T>(
  editor: Editor,
  fn: () => T,
  shouldFlush?: (result: T) => boolean,
  options?: Readonly<{ deferObservers?: boolean }>
): T =>
  runWithCoalescedDraftChange(
    editor,
    fn,
    {
      deferObservers: options?.deferObservers,
      dispatch: dispatchTransactionChange,
      getSelection: getCurrentSelection,
      getSelectionRoot: getCurrentSelectionRoot,
    },
    shouldFlush
  );

export const applyRecordChange = (editor: Editor, change: DocumentChange) => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot || !getTransactionSpecContext(editor)) {
    throw new Error('Document changes require an active transaction draft.');
  }

  applyTransactionSpecDocumentChangeStep(
    editor,
    snapshot.builder.applyRecordChange(change),
    {}
  );
};

const onlyElementOpens = (tokens: readonly JsonToken[]) => {
  const opens: OpenToken[] = [];

  for (const token of tokens) {
    if (token.kind !== 'open' || token.nodeKind !== 'element') return [];
    opens.push(token);
  }

  return opens;
};

export const assertChangeDoesNotMutateElementId = (
  editor: Editor,
  change: DocumentChange
) => {
  let before: JsonEditorValue | undefined;

  for (const [root, rootChange] of getInternalDocumentChangeEntries(change)) {
    let index: DocumentIndex | undefined;
    let pos = 0;

    for (let i = 0; i < rootChange.sections.length; i += 2) {
      const length = getDefined(rootChange.sections[i]);
      const inserted = getDefined(rootChange.sections[i + 1]);

      if (inserted === PROPERTY_SECTION_LENGTH && length > 0) {
        const mods = rootChange.data[i >> 1] as
          | ReadonlyArray<
              Readonly<{ key: string; type: string; value?: unknown }>
            >
          | undefined;
        const idMods = mods?.filter((mod) => mod.key === 'id');

        if (idMods && idMods.length > 0) {
          before ??= getTransactionSnapshot(editor)?.builder.value;
          if (!before) return;
          if (root !== 'main' && !Object.hasOwn(before.roots ?? {}, root)) {
            break;
          }
          index ??= valueRootIndex(before, root);
          for (const token of index.slice(pos, pos + length).tokens) {
            if (
              token.kind === 'open' &&
              token.nodeKind === 'element' &&
              Object.hasOwn(token.props, 'id')
            ) {
              const currentId = token.props.id;

              for (const mod of idMods) {
                if (mod.type !== 'set' || mod.value !== currentId) {
                  throw new Error('Element property "id" cannot be changed.');
                }
              }
            }
          }
        }
      } else if (inserted > 0 && length > 0) {
        const replacement = rootChange.data[i >> 1] as
          | Readonly<{ tokens: readonly JsonToken[] }>
          | undefined;

        if (replacement) {
          const insertedOpens = onlyElementOpens(replacement.tokens);

          if (insertedOpens.some((token) => Object.hasOwn(token.props, 'id'))) {
            before ??= getTransactionSnapshot(editor)?.builder.value;
            if (!before) return;
            if (root !== 'main' && !Object.hasOwn(before.roots ?? {}, root)) {
              break;
            }
            index ??= valueRootIndex(before, root);
            const deletedOpens = onlyElementOpens(
              index.slice(pos, pos + length).tokens
            );
            const pairs = Math.min(deletedOpens.length, insertedOpens.length);

            for (let k = 0; k < pairs; k += 1) {
              const deletedOpen = getDefined(deletedOpens[k]);
              const insertedOpen = getDefined(insertedOpens[k]);

              if (
                deletedOpen.props.type === insertedOpen.props.type &&
                Object.hasOwn(deletedOpen.props, 'id') &&
                Object.hasOwn(insertedOpen.props, 'id') &&
                insertedOpen.props.id !== deletedOpen.props.id
              ) {
                throw new Error('Element property "id" cannot be changed.');
              }
            }
          }
        }
      }
      pos += length;
    }
  }
};

export const applyDocumentChange = (
  editor: Editor,
  change: DocumentChange,
  options: ApplyDocumentChangeOptions = {}
) => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot || !getTransactionSpecContext(editor)) {
    throw new Error('Document changes require an active transaction draft.');
  }

  const splitRightBiasAt = getDocumentChangeSplitRightBiasAt(change);

  if (splitRightBiasAt) snapshot.splitRightBiasAt = splitRightBiasAt;

  const bound = isUnboundV4DocumentChange(change)
    ? bindV4DocumentChange(change, snapshot.builder.value)
    : change;
  if (!options.checkedProposeOnlyRoot) {
    assertProposeOnlyStepRoot(editor, bound);
  }
  const step = snapshot.builder.applyCanonical(bound);

  applyTransactionSpecDocumentChangeStep(editor, step, options);
};

/** @internal */
export const applyUnnamedDocumentChange = (
  editor: Editor,
  change: DocumentChange,
  _touchesNodes?: boolean
) => {
  const builder = getTransactionSnapshot(editor)?.builder;
  const bound =
    builder && isUnboundV4DocumentChange(change)
      ? bindV4DocumentChange(change, builder.value)
      : change;

  applyDocumentChange(editor, bound);
};
