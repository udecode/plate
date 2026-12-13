import type {
  AnyEditor as Editor,
  EditorDocumentValue,
  EditorSnapshot,
  PluginInput,
  PluginReconfigureOptions,
} from '../interfaces/editor';
import type { Descendant } from '../interfaces/node';
import type { Path } from '../interfaces/path';
import { createSpecNodeKeyOverlay } from '../utils/node-keys';
import { admitTransactionDraft } from './admit-draft';
import { enterAnchorScope, NOOP_ANCHOR_SCOPE_EXIT } from './anchor-state';
import {
  type DocumentChange,
  getInternalDocumentChangeEntries,
  getInternalDocumentRootChange,
} from './change/document-change';
import { lazyRootOf } from './change/lazy-root';
import { cloneValue } from './clone';
import { runInEditorCommandFrame } from './command-frame';
import {
  getActiveHistoryReplayOrigin,
  hasEditorDraftGuards,
  runEditorDraftGuards,
} from './document-recorder';
import {
  getCurrentCaret,
  getCurrentSelection,
  getCurrentSelectionRoot,
  getSetSite,
  publishTypedMarks,
  withEditorUpdateRootChildren,
} from './draft-selection';
import {
  getEditorRuntimeOwner,
  getEditorSchema,
  getRuntimeUpdateView,
  runRuntimeCorrectDocument,
  TX_INTEREST,
} from './editor-runtime';
import type { ActiveLensDraftScope } from './lens-runtime';
import {
  branchInternalSync,
  bumpMutationVersion,
  copyDocumentState,
  documentReplacement,
  getActiveUpdateRoot,
  getCurrentChildrenRoot,
  getEditorChildrenRoot,
  getEditorSessionRecords,
  getMutationVersion,
  getOwnerStore,
  getTransactionSnapshot,
  getTransactionSpecContext,
  isEditorDryRun,
  markTransactionChanged,
  mergeStagedPluginReconfiguration,
  NO_RESERVED_ROOTS,
  rootSourceOf,
  syncActiveSpecKeyOverlay,
  syncInternalConverge,
  type TransactionDraft,
  type TransactionSnapshot,
  withEditorUpdateRoot,
  withRoot,
} from './owner-store';
import type { PluginCompartment } from './plugin-compartment';
import {
  assertCanMutatePlugins,
  getCompiledEditorSchema,
} from './plugin-registry';
import { runPreserveRemoteGuard } from './preserve-remote-hook';
import { isCoreProfilingActive, profileCoreDuration } from './profiling';
import {
  clearSnapshotCache,
  getCachedSnapshot,
  getChangeValue,
} from './projection-index';
import { MAIN_ROOT_KEY } from './public-root';
import {
  type OwnerStore,
  runEditorRecordCommitHooks,
  runRecordConstraintCommitEnforcement,
} from './record-commit-enforcement';
import { assertProposeOnlyRecordChanges } from './record-policy';
import {
  EMPTY_RECORD_STORE,
  getValueRecords,
  recordOpsBetween,
} from './record-store';
import { runEditorDocumentRecorder } from './recorded-draft';
import { canonicalizeRootChildren } from './representation';
import type { CompiledEditorSchema } from './schema-compiler';
import { setSelectionStateCaret } from './selection-state';
import { carryCaret } from './set-root';
import {
  reconcileStagedSharedFields,
  syncDirtySharedStateKeys,
} from './state-field-runtime';
import { getStateFieldIdentityMap } from './state-fields';
import { getChildren, getEditorDocumentRoots } from './state-live-queries';
import {
  createEditorDocumentValue,
  getSnapshot,
  getTransactionBeforeRootSnapshot,
} from './state-snapshots';
import { activeProposeOnly } from './transaction-draft';
import { finalizeWithoutOrphanedRoots } from './transaction-spec';
import {
  applyTransactionSpecDocumentChangeStep,
  createEditorDocumentChangeBuilder,
  getActiveTransactionDocumentChange,
  setChildren,
} from './transaction-step';
import { getCurrentUpdateTags } from './update-context';
import { areEditorJsonValuesEqual } from './value-codec';
import {
  type CaretState,
  commitCarets,
  discardPlacement,
  getCommittedCarets,
  type Placement,
} from './view-carets';

export type TransactionAuthority = 'explicit' | 'replace' | 'update';

export const requireCommittedTransactionSnapshot = (
  snapshot: TransactionSnapshot | undefined
): TransactionSnapshot & { previousSnapshot: EditorSnapshot } => {
  if (!snapshot?.previousSnapshot) {
    throw new Error('Missing transaction snapshot for committed change.');
  }

  return snapshot as TransactionSnapshot & {
    previousSnapshot: EditorSnapshot;
  };
};

export const incrementEditorTransactionDepth = (
  editor: Editor,
  depth: number
) => {
  const owner = getEditorRuntimeOwner(editor);
  const context = getTransactionSpecContext(owner);

  if (context) {
    context.depth = depth + 1;
    return;
  }

  getOwnerStore(owner).draft.depth = depth + 1;
};

export const decrementEditorTransactionDepth = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);
  const context = getTransactionSpecContext(owner);

  if (context) {
    context.depth -= 1;
    return context.depth;
  }

  const store = getOwnerStore(owner);
  const nextDepth = store.draft.depth > 0 ? store.draft.depth - 1 : 0;

  store.draft.depth = nextDepth;

  return nextDepth;
};

const EDITOR_PLUGIN_INPUT_VALIDATORS = new WeakMap<
  Editor,
  (input: unknown) => void
>();

/**
 * Install one host-owned validator checked before staging dynamic plugin installs or compartment reconfigurations.
 *
 * @internal
 */
export const setEditorPluginInputValidator = (
  editor: Editor,
  validator: ((input: unknown) => void) | undefined
) => {
  const owner = getEditorRuntimeOwner(editor);
  const previous = EDITOR_PLUGIN_INPUT_VALIDATORS.get(owner);

  if (validator) {
    EDITOR_PLUGIN_INPUT_VALIDATORS.set(owner, validator);
  } else {
    EDITOR_PLUGIN_INPUT_VALIDATORS.delete(owner);
  }

  return () => {
    if (EDITOR_PLUGIN_INPUT_VALIDATORS.get(owner) !== validator) return;

    if (previous) {
      EDITOR_PLUGIN_INPUT_VALIDATORS.set(owner, previous);
    } else {
      EDITOR_PLUGIN_INPUT_VALIDATORS.delete(owner);
    }
  };
};

export const stagePluginCandidate = (
  editor: Editor,
  key: string,
  input: PluginInput,
  onPublished?: (uninstall: ReturnType<Editor['install']>) => void,
  pluginEditor?: Editor,
  options: PluginReconfigureOptions = {},
  compartment?: PluginCompartment
) => {
  const owner = getEditorRuntimeOwner(editor);

  if (isEditorDryRun(editor)) {
    throw new Error('Cannot reconfigure plugins inside editor.can.');
  }
  assertCanMutatePlugins(editor, 'reconfigure');
  EDITOR_PLUGIN_INPUT_VALIDATORS.get(owner)?.(input);
  const snapshot = getTransactionSnapshot(owner);

  if (!snapshot) {
    throw new Error(
      'An editor plugin candidate can only be staged during editor.update.'
    );
  }

  mergeStagedPluginReconfiguration(
    snapshot.pluginReconfigurations,
    key,
    Object.freeze({
      compartment,
      editor: pluginEditor,
      input: Array.isArray(input) ? Object.freeze(input.slice()) : input,
      migrate: options.migrate,
      onPublished,
    })
  );
  bumpMutationVersion(owner);
  markTransactionChanged(owner);
};

export const hasTransactionNetChanges = (
  editor: Editor,
  snapshot: TransactionSnapshot | undefined
): boolean => {
  if (!snapshot) {
    return true;
  }

  if (snapshot.effects.length > 0 || snapshot.annotations.size > 0) {
    return true;
  }

  if (snapshot.pluginReconfigurations.size > 0) return true;

  if (!snapshot.activeChange.change.empty) return true;

  if (snapshot.dirtyStateKeys.size > 0) return true;

  if (
    snapshot.sessionRecordsChanged &&
    recordOpsBetween(snapshot.sessionRecordsBefore, snapshot.sessionRecords)
      .size > 0
  ) {
    return true;
  }

  return (
    !areEditorJsonValuesEqual(
      getCurrentSelection(editor),
      snapshot.selection
    ) || getCurrentSelectionRoot(editor) !== snapshot.selectionRoot
  );
};

/** @internal */
export const repairEditorValue = (editor: Editor) => {
  const roots = Object.keys(getEditorDocumentRoots(editor)).sort(
    (left, right) =>
      left === MAIN_ROOT_KEY
        ? -1
        : right === MAIN_ROOT_KEY
          ? 1
          : left.localeCompare(right)
  );

  for (const root of roots) {
    withEditorUpdateRoot(editor, root, () => {
      withEditorUpdateRootChildren(editor, root, () => {
        const children = getChildren(editor);
        const canonical = canonicalizeRootChildren(
          editor,
          children,
          null,
          root
        );

        if (canonical !== children) {
          setChildren(editor, [...canonical]);
        }

        runRuntimeCorrectDocument(editor, {
          force: true,
        });
      });
    });
  }
};

const readStoredRootDirectory =
  (ownerStore: ReturnType<typeof getOwnerStore>) => () =>
    ownerStore.rootDirectory;

export const createEditorUpdateDraftContext = (
  editor: Editor,
  placement: Placement | null,
  options?: Readonly<{ dryRun?: boolean }>
): TransactionDraft => {
  const childrenRoot = getCurrentChildrenRoot(editor);
  const previousSnapshot =
    getCachedSnapshot(editor, childrenRoot) ?? getSnapshot(editor);
  const roots = getEditorDocumentRoots(editor);
  const transactionRoots =
    childrenRoot === MAIN_ROOT_KEY || Object.hasOwn(roots, childrenRoot)
      ? withRoot(
          roots,
          childrenRoot,
          lazyRootOf(previousSnapshot, 'children') ?? previousSnapshot.children
        )
      : withRoot(roots, MAIN_ROOT_KEY, rootSourceOf(roots, MAIN_ROOT_KEY));
  const ownerStore = getOwnerStore(editor);
  const { records } = ownerStore;
  const sessionRecords = getEditorSessionRecords(editor);
  const tags = new Set(getCurrentUpdateTags(editor));
  const builder = createEditorDocumentChangeBuilder(
    editor,
    getChangeValue(transactionRoots, records),
    {
      allowUnknownRecords: () =>
        tags.has('collaboration') && !tags.has('sync-admit'),
    }
  );
  const documentState = copyDocumentState(ownerStore.documentState);
  const selectionRoot = getCurrentSelectionRoot(editor);
  const current = getCurrentCaret(editor);
  const selection = previousSnapshot.selection ?? current.selection;
  const caret: CaretState = {
    ...getCommittedCarets(editor),
    ...(previousSnapshot.selection
      ? carryCaret(getSetSite(editor), current, {
          root: selectionRoot,
          selection: cloneValue(previousSnapshot.selection),
        })
      : current),
  };
  const baseSnapshots = new Map(ownerStore.snapshotCache);

  baseSnapshots.set(childrenRoot, previousSnapshot);
  const snapshot: TransactionSnapshot = {
    activeChange: {
      get change() {
        return snapshot.builder.change;
      },
    },
    afterCommitHandlers: [],
    annotations: new Map(),
    baseRuntimeIndexes: new Map(
      [...baseSnapshots].map(([root, cached]) => [root, () => cached.index])
    ),
    baseSnapshots,
    builder,
    childrenRoot,
    contentSliceRoots: new Set(),
    deletedRoots: new Set(),
    documentState,
    discardedNodeKeys: new Set(),
    dirtyStateKeys: new Set(),
    scopedAnchors: new Set(),
    effects: [],
    pluginReconfigurations: new Map(),
    implicitTarget: null,
    frameSelection: null,
    implicitTargetFrame: null,
    implicitTargetResolved: false,
    previousSnapshot,
    previousVersion: previousSnapshot.version,
    protectedInlineSpacerPaths: new Map(),
    reason: null,
    reservedRoots: NO_RESERVED_ROOTS,
    selectionInDroppedRoot: false,
    slotForks: [],
    records,
    rootDirectory: {
      initial: readStoredRootDirectory(ownerStore),
    },
    rootIndexes: new Map(),
    roots: transactionRoots,
    runtimeIndexRollbacks: new Map(),
    selection,
    selectionRoot,
    sessionRecords,
    sessionRecordsBefore: sessionRecords,
    sessionRecordsChanged: false,
    skipCorrections: false,
    stagedSharedFields: new Map(),
    tags,
    transactionChangeObservers: new Set(),
    token: { active: true },
  };
  const context: TransactionDraft = {
    ...(getEditorChildrenRoot(editor)
      ? { activeChildrenRoot: getEditorChildrenRoot(editor) }
      : {}),
    ...(getActiveUpdateRoot(editor)
      ? { activeUpdateRoot: getActiveUpdateRoot(editor) }
      : {}),
    baseDraftEpoch: 0,
    baseRevision: getMutationVersion(editor),
    changed: false,
    currentChildrenRoot: childrenRoot,
    deferValidation: false,
    depth: 0,
    documentState: copyDocumentState(documentState),
    draftEpoch: 0,
    exitAnchorScope: NOOP_ANCHOR_SCOPE_EXIT,
    id: {},
    baseCaret: caret,
    caret,
    kind: 'update',
    mutationVersion: getMutationVersion(editor),
    placement,
    selectionWritten: false,
    snapshot,
    ...(options?.dryRun
      ? { specKeyOverlay: createSpecNodeKeyOverlay(null) }
      : {}),
  };
  const { owner } = ownerStore;
  const contexts = ownerStore.draft.specContexts;

  contexts.push(context);
  syncActiveSpecKeyOverlay(owner);
  try {
    context.exitAnchorScope = enterAnchorScope(
      owner,
      createEditorDocumentValue({
        editor: owner,
        fields: getStateFieldIdentityMap(owner),
        meta: documentState,
        records,
        roots: transactionRoots,
      })
    );
  } catch (error) {
    contexts.pop();
    syncActiveSpecKeyOverlay(owner);
    throw error;
  }

  return context;
};

export const publishTransactionDraft = (
  editor: Editor,
  context: TransactionDraft,
  roots: Readonly<Record<string, readonly Descendant[]>>
) => {
  const documentState = copyDocumentState(context.documentState);

  const currentRoot = Object.hasOwn(roots, context.currentChildrenRoot)
    ? context.currentChildrenRoot
    : MAIN_ROOT_KEY;
  const store = getOwnerStore(editor);

  store.roots = roots;
  store.records = getValueRecords(context.snapshot.builder.value);
  if (context.snapshot.sessionRecordsChanged) {
    store.sessionRecords = context.snapshot.sessionRecords;
  }
  store.currentChildrenRoot = currentRoot;
  store.children = rootSourceOf(roots, currentRoot);
  setSelectionStateCaret(
    editor,
    context.caret.selection === null
      ? { ...context.caret, root: MAIN_ROOT_KEY, selection: null }
      : context.caret
  );
  commitCarets(editor, context.caret);
  store.documentState = documentState;
  store.mutationVersion = context.mutationVersion;
  clearSnapshotCache(editor);
  publishTypedMarks(editor, context);
};

export const withPluginPublicationRollback = <T>(
  publication: { rollback: () => void } | undefined,
  publish: () => T
): T => {
  try {
    return publish();
  } catch (error) {
    publication?.rollback();
    throw error;
  }
};

export const runCommitPreserveRemoteGuard = (
  editor: Editor,
  compiledSchema: CompiledEditorSchema | null,
  snapshot: TransactionSnapshot,
  beforeValue: EditorDocumentValue,
  afterValue: EditorDocumentValue,
  canonicalChanges: DocumentChange
) => {
  runPreserveRemoteGuard(compiledSchema, {
    acceptsPropertyValue: getEditorSchema(editor).acceptsPropertyValue,
    after: afterValue,
    before: beforeValue,
    change: canonicalChanges,
    internalSync:
      snapshot.annotations.get(branchInternalSync.key)?.value === true ||
      snapshot.annotations.get(syncInternalConverge.key)?.value === true,
    origin: snapshot.origin,
    replace: snapshot.reason === 'replace',
    tags: snapshot.tags,
  });
};

export const resolveCommitMainContext = (
  editor: Editor,
  snapshot: TransactionSnapshot & { previousSnapshot: EditorSnapshot },
  canonicalChanges: DocumentChange
) => ({
  beforeSnapshot:
    snapshot.childrenRoot === MAIN_ROOT_KEY
      ? snapshot.previousSnapshot
      : getTransactionBeforeRootSnapshot(editor, snapshot, MAIN_ROOT_KEY),
  mainRootChanged:
    Boolean(getInternalDocumentRootChange(canonicalChanges, MAIN_ROOT_KEY)) ||
    canonicalChanges.createRoots.has(MAIN_ROOT_KEY) ||
    canonicalChanges.deleteRoots.has(MAIN_ROOT_KEY),
});

export const rollbackRuntimeIndexes = (snapshot: TransactionSnapshot) => {
  for (const restore of snapshot.runtimeIndexRollbacks.values()) restore();
};

export const finalizeTransactionDraftCorrections = (
  editor: Editor,
  store: OwnerStore,
  snapshot: TransactionSnapshot | undefined,
  draftContext: TransactionDraft | undefined,
  skipCorrections?: boolean
) => {
  const interest = store.txInterestMask;
  const keepReplacement =
    snapshot !== undefined &&
    snapshot.annotations.size > 0 &&
    snapshot.annotations.get(documentReplacement.key)?.value === true;

  if (keepReplacement) store.draft.inDocumentReplacement = true;
  try {
    if (snapshot && snapshot.stagedSharedFields.size > 0) {
      reconcileStagedSharedFields(editor, snapshot, {
        applyStep: applyTransactionSpecDocumentChangeStep,
      });
    }
    finalizeWithoutOrphanedRoots(editor);

    const changeAfterFirstFinalize = snapshot?.activeChange.change;
    const hasDocumentChange = !(snapshot?.activeChange.change.empty ?? true);

    if (
      (interest & TX_INTEREST.RECORD_COMMIT_HOOKS) !== 0 &&
      snapshot &&
      draftContext?.changed &&
      hasDocumentChange
    ) {
      runEditorRecordCommitHooks(
        editor,
        snapshot,
        getRuntimeUpdateView(editor),
        skipCorrections
      );
    }

    if (
      (interest & TX_INTEREST.CORRECTIONS) !== 0 &&
      draftContext?.changed &&
      !(skipCorrections || snapshot?.skipCorrections) &&
      hasDocumentChange
    ) {
      runTransactionCorrections(editor);
    }

    if (snapshot && snapshot.stagedSharedFields.size > 0) {
      reconcileStagedSharedFields(editor, snapshot, {
        applyStep: applyTransactionSpecDocumentChangeStep,
      });
    }
    if (
      !snapshot ||
      snapshot.activeChange.change !== changeAfterFirstFinalize ||
      snapshot.contentSliceRoots.size > 0
    ) {
      finalizeWithoutOrphanedRoots(editor);
    }
  } finally {
    if (keepReplacement) store.draft.inDocumentReplacement = false;
  }
};

export const enforceAndVerifyBeforeCommit = (
  editor: Editor,
  store: OwnerStore,
  snapshot: TransactionSnapshot,
  draftContext: TransactionDraft | undefined,
  ignoreGuardRefusals: boolean
) => {
  const interest = store.txInterestMask;
  const keepBeforeCommit =
    snapshot.annotations.size > 0 &&
    snapshot.annotations.get(documentReplacement.key)?.value === true;

  if (keepBeforeCommit) store.draft.inDocumentReplacement = true;
  try {
    if (
      (interest & TX_INTEREST.RECORD_SETS) !== 0 ||
      snapshot.records !== EMPTY_RECORD_STORE ||
      getValueRecords(snapshot.builder.value) !== EMPTY_RECORD_STORE
    ) {
      runRecordConstraintCommitEnforcement(
        editor,
        snapshot,
        ignoreGuardRefusals
      );
      const confined = activeProposeOnly(editor);

      if (confined) {
        assertProposeOnlyRecordChanges(
          snapshot.builder.change,
          snapshot.records,
          getValueRecords(snapshot.builder.value),
          confined.authorId,
          getCompiledEditorSchema(editor)
        );
      }
    }
    runEditorDocumentRecorder(editor);
    admitTransactionDraft(editor);
    if (snapshot.stagedSharedFields.size > 0) {
      reconcileStagedSharedFields(editor, snapshot, {
        applyStep: applyTransactionSpecDocumentChangeStep,
        notifyTransactionListeners: false,
      });
    }
    syncDirtySharedStateKeys(
      snapshot,
      snapshot.records,
      getValueRecords(snapshot.builder.value)
    );
  } finally {
    if (keepBeforeCommit) store.draft.inDocumentReplacement = false;
  }

  const activeLensDraft = store.draft.activeLensDraft as
    | ActiveLensDraftScope
    | undefined;
  const hasRecordedGuards = hasEditorDraftGuards(editor, 'recorded');

  if (hasRecordedGuards || activeLensDraft) {
    store.draft.preparingCommit = true;
    try {
      if (hasRecordedGuards) {
        runEditorDraftGuards(
          editor,
          'recorded',
          snapshot.builder.value as EditorDocumentValue,
          undefined,
          {
            before: getChangeValue(
              snapshot.roots,
              snapshot.records
            ) as EditorDocumentValue,
            change: snapshot.builder.change,
            replayOrigin: getActiveHistoryReplayOrigin(editor),
          }
        );
      }

      if (activeLensDraft) {
        activeLensDraft.session.verifyCanonicalTransition(
          activeLensDraft.beforeDoc,
          snapshot.builder.value as EditorDocumentValue,
          activeLensDraft.beforeSessionRecords,
          getEditorSessionRecords(editor),
          snapshot.builder.change,
          {
            afterMeta: draftContext?.documentState,
            authorizedRecordCreates: activeLensDraft.authorizedRecordCreates,
            authorizedRecordDrops: activeLensDraft.authorizedRecordDrops,
            beforeMeta: snapshot.documentState,
            beforeSnapshot: activeLensDraft.beforeSnapshot,
          }
        );
      }
    } finally {
      store.draft.preparingCommit = false;
    }
  }
};

export const reconcileSpeculativeCaret = (
  editor: Editor,
  snapshot: TransactionSnapshot,
  draftContext: TransactionDraft,
  dryRun: boolean
) => {
  const { speculativeCaret } = draftContext;

  if (!speculativeCaret) return;

  const hasSelectionOrDocumentMutation =
    !snapshot.activeChange.change.empty ||
    draftContext.selectionWritten ||
    draftContext.caret !== speculativeCaret.writtenCaret;
  const hasRealMutation =
    hasSelectionOrDocumentMutation ||
    snapshot.effects.length > 0 ||
    snapshot.annotations.size > 0 ||
    snapshot.pluginReconfigurations.size > 0 ||
    snapshot.dirtyStateKeys.size > 0;
  const keepSpeculativeCaret = speculativeCaret.requiresDocumentChange
    ? hasSelectionOrDocumentMutation
    : hasRealMutation;

  if (!keepSpeculativeCaret) {
    draftContext.caret = speculativeCaret.caret;
    if (!hasRealMutation) {
      draftContext.changed = speculativeCaret.changed;
    }
    if (!dryRun && speculativeCaret.mintedGeneration !== undefined) {
      discardPlacement(editor, speculativeCaret.mintedGeneration);
    }
    if (speculativeCaret.hadTypedRecord) {
      draftContext.typedMarks = speculativeCaret.typedRecord;
    } else {
      draftContext.typedMarks = undefined;
    }
  } else if (
    !dryRun &&
    draftContext.mutationVersion === speculativeCaret.baseMutationVersion
  ) {
    bumpMutationVersion(editor);
  }
};

const runTransactionCorrections = (editor: Editor) => {
  const activeChange = isCoreProfilingActive()
    ? profileCoreDuration('transaction-active-change', () =>
        getActiveTransactionDocumentChange(editor)
      )
    : getActiveTransactionDocumentChange(editor);
  const changedRoots = new Set([
    ...[...getInternalDocumentChangeEntries(activeChange)].map(
      ([root]) => root
    ),
    ...activeChange.createRoots,
  ]);

  for (const root of changedRoots) {
    if (activeChange.deleteRoots.has(root)) continue;

    const runCorrect = () => {
      const framed = runInEditorCommandFrame(
        editor,
        (place) => {
          const seed = {
            change: activeChange,
            place: (path: Path) => place.location(path),
          };

          return () => {
            runRuntimeCorrectDocument(editor, { force: false, root, seed });

            return true;
          };
        },
        { ignoresSelection: true, refusesStruckTargets: false }
      );

      if (framed === null) {
        runRuntimeCorrectDocument(editor, {
          force: false,
          root,
        });
      }
    };
    const correct = isCoreProfilingActive()
      ? () => profileCoreDuration('transaction-correct', runCorrect)
      : runCorrect;

    withEditorUpdateRoot(editor, root, () => {
      withEditorUpdateRootChildren(editor, root, correct);
    });
  }
};
