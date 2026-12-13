import type {
  AnyEditor as Editor,
  EditorTransactionChangeHandler,
  EditorUpdateAnnotation,
  EditorUpdateTag,
  NodeKey,
  SnapshotIndex,
} from '../interfaces/editor';
import type { SpecNodeKeyOverlay } from '../utils/node-keys';
import { withActiveScopeFrame } from './active-scope';
import {
  type AnchorDraftCheckpoint,
  checkpointAnchorDraft,
  isolateStagedAnchorHistory,
  restoreAnchorDraft,
} from './anchor-state';
import type { DraftRollbackToken } from './change/builder';
import {
  type DocumentChange,
  getInternalDocumentChangeRootKeys,
} from './change/document-change';
import { cloneValue } from './clone';
import {
  type DraftGuardsCheckpoint,
  checkpointDraftGuards,
  isolateEditorTransactionDraftGuards,
  restoreDraftGuards,
} from './document-recorder';
import { getEditorRuntimeOwner } from './editor-runtime';
import {
  type CoalescedChangeFrame,
  type MutableTransactionChangeBatch,
  type PlacementMintsCheckpoint,
  type RecordingFrontier,
  type SettlementSplit,
  type StagedPluginReconfiguration,
  type StagedSharedField,
  type TransactionChangeBatch,
  type TransactionDraft,
  type TransactionSnapshot,
  type TypedMarks,
  checkpointPlacementMints,
  copyDocumentState,
  currentPlacement,
  getOwnerStore,
  getTransactionSnapshot,
  getTransactionSpecContext,
  isEditorDryRun,
  isolatePlacementMints,
  markTransactionChanged,
  restorePlacementMints,
  syncActiveSpecKeyOverlay,
  withoutPasteLossNotes,
} from './owner-store';
import { getPluginRegistry } from './plugin-registry';
import { MAIN_ROOT_KEY } from './public-root';
import type { RecordStore } from './record-store';
import {
  type ElementIdMint,
  type ElementIdMintCheckpoint,
  checkpointElementIdMint,
  restoreElementIdMint,
  withElementIdMint,
} from './reserved-element-id';
import { getUpdateAnnotationRuntime } from './state-handles';
import {
  popUpdateTagContext,
  pushUpdateTagContext,
  withoutUpdateTagContext,
} from './update-context';
import { applyEditorUpdateTag, applyEditorUpdateTags } from './update-policy';
import type { CaretState } from './view-carets';
import {
  getProposeOnlyCapability,
  HISTORY_PROPOSE_ONLY_TAGS,
  PRIVILEGED_PROPOSE_ONLY_TAGS,
  refuseWritePolicy,
} from './view-presentation';

export const withUpdateTagContext = <T>(
  editor: Editor,
  tags: readonly EditorUpdateTag[],
  fn: () => T
): T => {
  if (tags.length === 0) {
    return fn();
  }

  pushUpdateTagContext(editor, tags);

  const snapshot = getTransactionSnapshot(editor);

  if (snapshot) {
    applyEditorUpdateTags(snapshot.tags, tags);
  }

  try {
    return fn();
  } finally {
    popUpdateTagContext(editor);
  }
};

export const activeProposeOnly = (editor: Editor) => {
  const placement = currentPlacement(editor);

  return placement && placement !== 'base'
    ? getProposeOnlyCapability(placement)
    : undefined;
};

export const assertProposeOnlyStepRoot = (
  editor: Editor,
  change: DocumentChange
) => {
  const confined = activeProposeOnly(editor);

  if (!confined || confined.root === MAIN_ROOT_KEY) return;

  for (const root of getInternalDocumentChangeRootKeys(change)) {
    if (root !== confined.root) {
      refuseWritePolicy(`cross-root write to "${root}"`);
    }
  }
};

export const setDraftAnnotation = <TValue>(
  editor: Editor,
  annotation: EditorUpdateAnnotation<TValue>,
  value: TValue
): void => {
  if (activeProposeOnly(editor)) {
    refuseWritePolicy('annotations.set');
  }

  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot) {
    throw new Error('tx.annotations.set can only run during editor.update');
  }

  const runtime = getUpdateAnnotationRuntime(annotation);
  const previous = snapshot.annotations.get(annotation.key)?.value as
    | TValue
    | undefined;

  snapshot.annotations.set(annotation.key, {
    type: annotation as EditorUpdateAnnotation,
    value:
      previous === undefined
        ? cloneValue(value)
        : cloneValue(runtime.combine(previous, value)),
  });
  markTransactionChanged(editor);
};

export const addDraftTag = (editor: Editor, tag: EditorUpdateTag): void => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot) {
    throw new Error('tx.tags.add can only run during editor.update');
  }

  if (activeProposeOnly(editor)) {
    if (PRIVILEGED_PROPOSE_ONLY_TAGS.has(tag)) {
      refuseWritePolicy(`tag "${tag}"`);
    }
    if (HISTORY_PROPOSE_ONLY_TAGS.has(tag)) {
      return;
    }
  }

  applyEditorUpdateTag(snapshot.tags, tag);
};

export type TransactionDraftCheckpoint = Readonly<{
  afterCommitHandlersLength: number;
  anchor: AnchorDraftCheckpoint;
  annotations: ReadonlyMap<
    string,
    { type: EditorUpdateAnnotation; value: unknown }
  >;
  appliedUpdateIds: ReadonlySet<object> | undefined;
  author: string | undefined;
  builderToken: DraftRollbackToken;
  caret: CaretState;
  changed: boolean;
  contentSliceRoots: ReadonlySet<string> | null;
  currentChildrenRoot: string;
  deferredSpecAssociation: TransactionDraft['deferredSpecAssociation'];
  deferredSpecBookmarks: TransactionDraft['deferredSpecBookmarks'];
  deletedRoots: ReadonlySet<string> | null;
  dirtyStateKeys: ReadonlySet<string> | null;
  discardedNodeKeys: ReadonlySet<NodeKey> | null;
  documentState: Record<string, unknown> | undefined;
  draftDocumentState: Record<string, unknown> | undefined;
  draftEpoch: number;
  draftGuards: DraftGuardsCheckpoint;
  effects: Array<TransactionSnapshot['effects'][number]>;
  elementIdMint: ElementIdMintCheckpoint;
  groupingIntent: TransactionSnapshot['groupingIntent'];
  implicitTarget: TransactionSnapshot['implicitTarget'];
  implicitTargetResolved: boolean;
  keysRead: ReadonlySet<NodeKey> | undefined;
  lastSpecLanding: TransactionDraft['lastSpecLanding'];
  mutationVersion: number;
  origin: string | undefined;
  placementMints: PlacementMintsCheckpoint;
  pluginReconfigurations: ReadonlyMap<
    string,
    StagedPluginReconfiguration
  > | null;
  reason: TransactionSnapshot['reason'];
  reboundNodeKeys: ReadonlySet<NodeKey> | 'all' | undefined;
  recordingFrontier: RecordingFrontier | undefined;
  records: RecordStore;
  rootIndexes: ReadonlyMap<string, SnapshotIndex> | null;
  runtimeIndexRollbackKeys: ReadonlySet<object> | null;
  selectionWritten: boolean;
  sessionRecords: RecordStore;
  sessionRecordsChanged: boolean;
  settlementSplit: SettlementSplit | undefined;
  slotForksLength: number;
  specKeyOverlay:
    | Readonly<{
        projected: SpecNodeKeyOverlay['projected'];
        stored: ReadonlyMap<object, NodeKey>;
      }>
    | undefined;
  speculativeCaret: TransactionDraft['speculativeCaret'];
  stagedSharedFields: ReadonlyMap<string, StagedSharedField> | null;
  stagedSpeculativeActionsLength: number;
  strandedCaret: TransactionDraft['strandedCaret'];
  tags: ReadonlySet<EditorUpdateTag>;
  typedMarks: TypedMarks | null | undefined;
}>;

/**
 * Capture a lightweight in-place rollback checkpoint for an active
 * `TransactionDraft` without composing pending document changes or copying
 * `caret.book`.
 */
export const checkpointDraft = (
  editor: Editor,
  draft: TransactionDraft
): TransactionDraftCheckpoint => {
  const owner = getEditorRuntimeOwner(editor);
  const { snapshot } = draft;
  const overlay = draft.specKeyOverlay;

  return {
    afterCommitHandlersLength: snapshot.afterCommitHandlers.length,
    anchor: checkpointAnchorDraft(owner),
    annotations: new Map(snapshot.annotations),
    appliedUpdateIds: snapshot.appliedUpdateIds
      ? new Set(snapshot.appliedUpdateIds)
      : undefined,
    author: snapshot.author,
    builderToken: snapshot.builder.captureRollback(),
    caret: draft.caret,
    changed: draft.changed,
    contentSliceRoots:
      snapshot.contentSliceRoots.size > 0
        ? new Set(snapshot.contentSliceRoots)
        : null,
    currentChildrenRoot: draft.currentChildrenRoot,
    deferredSpecAssociation: draft.deferredSpecAssociation,
    deferredSpecBookmarks: draft.deferredSpecBookmarks,
    deletedRoots:
      snapshot.deletedRoots.size > 0 ? new Set(snapshot.deletedRoots) : null,
    dirtyStateKeys:
      snapshot.dirtyStateKeys.size > 0
        ? new Set(snapshot.dirtyStateKeys)
        : null,
    discardedNodeKeys:
      snapshot.discardedNodeKeys.size > 0
        ? new Set(snapshot.discardedNodeKeys)
        : null,
    documentState:
      snapshot.dirtyStateKeys.size > 0
        ? copyDocumentState(snapshot.documentState)
        : snapshot.documentState,
    draftDocumentState: copyDocumentState(draft.documentState),
    draftEpoch: draft.draftEpoch,
    draftGuards: checkpointDraftGuards(owner),
    effects: [...snapshot.effects],
    elementIdMint: checkpointElementIdMint(),
    groupingIntent: snapshot.groupingIntent,
    implicitTarget: snapshot.implicitTarget,
    implicitTargetResolved: snapshot.implicitTargetResolved,
    keysRead: snapshot.keysRead ? new Set(snapshot.keysRead) : undefined,
    lastSpecLanding: draft.lastSpecLanding,
    mutationVersion: draft.mutationVersion,
    origin: snapshot.origin,
    placementMints: checkpointPlacementMints(owner),
    pluginReconfigurations:
      snapshot.pluginReconfigurations.size > 0
        ? new Map(snapshot.pluginReconfigurations)
        : null,
    reason: snapshot.reason,
    reboundNodeKeys:
      snapshot.reboundNodeKeys === 'all'
        ? 'all'
        : snapshot.reboundNodeKeys
          ? new Set(snapshot.reboundNodeKeys)
          : undefined,
    recordingFrontier: snapshot.recordingFrontier,
    records: snapshot.records,
    rootIndexes:
      snapshot.rootIndexes.size > 0 ? new Map(snapshot.rootIndexes) : null,
    runtimeIndexRollbackKeys:
      snapshot.runtimeIndexRollbacks.size > 0
        ? new Set(snapshot.runtimeIndexRollbacks.keys())
        : null,
    selectionWritten: draft.selectionWritten,
    sessionRecords: snapshot.sessionRecords,
    sessionRecordsChanged: snapshot.sessionRecordsChanged,
    settlementSplit: snapshot.settlementSplit,
    slotForksLength: snapshot.slotForks.length,
    specKeyOverlay: overlay
      ? {
          projected: new Map(
            [...overlay.projected].map(([node, lanes]) => [
              node,
              new Map(lanes),
            ])
          ),
          stored: new Map(overlay.stored),
        }
      : undefined,
    speculativeCaret: draft.speculativeCaret,
    stagedSharedFields:
      snapshot.stagedSharedFields.size > 0
        ? new Map(snapshot.stagedSharedFields)
        : null,
    stagedSpeculativeActionsLength:
      snapshot.stagedSpeculativeActions?.length ?? 0,
    strandedCaret: draft.strandedCaret,
    tags: new Set(snapshot.tags),
    typedMarks: draft.typedMarks,
  };
};

const restoreSet = <T>(target: Set<T>, saved: ReadonlySet<T> | null) => {
  target.clear();
  if (!saved) return;
  for (const item of saved) target.add(item);
};

const restoreMap = <K, V>(
  target: Map<K, V>,
  saved: ReadonlyMap<K, V> | null
) => {
  target.clear();
  if (!saved) return;
  for (const [key, value] of saved) target.set(key, value);
};

const restoreOverlay = (
  target: SpecNodeKeyOverlay | undefined,
  saved: TransactionDraftCheckpoint['specKeyOverlay']
) => {
  if (!target || !saved) return;
  restoreMap(target.stored, saved.stored);
  target.projected.clear();
  for (const [node, lanes] of saved.projected) {
    target.projected.set(node, new Map(lanes));
  }
};

/**
 * Roll back an active `TransactionDraft` in place to a captured checkpoint,
 * rewinding document steps, carets, runtime index bindings, staged shared
 * fields, tags, effects, typed marks, and subsystem tokens.
 */
export const rollbackDraft = (
  editor: Editor,
  draft: TransactionDraft,
  checkpoint: TransactionDraftCheckpoint
): void => {
  const owner = getEditorRuntimeOwner(editor);
  const { snapshot } = draft;

  snapshot.builder.restoreRollback(checkpoint.builderToken);
  draft.caret = checkpoint.caret;
  draft.changed = checkpoint.changed;
  draft.currentChildrenRoot = checkpoint.currentChildrenRoot;
  draft.deferredSpecAssociation = checkpoint.deferredSpecAssociation;
  draft.deferredSpecBookmarks = checkpoint.deferredSpecBookmarks;
  draft.documentState = copyDocumentState(checkpoint.draftDocumentState);
  draft.draftEpoch = Math.max(draft.draftEpoch, checkpoint.draftEpoch) + 1;
  draft.lastSpecLanding = checkpoint.lastSpecLanding;
  draft.mutationVersion =
    Math.max(draft.mutationVersion, checkpoint.mutationVersion) + 1;
  draft.selectionWritten = checkpoint.selectionWritten;
  draft.speculativeCaret = checkpoint.speculativeCaret;
  draft.strandedCaret = checkpoint.strandedCaret;
  draft.typedMarks = checkpoint.typedMarks;

  snapshot.afterCommitHandlers.length = checkpoint.afterCommitHandlersLength;
  restoreMap(snapshot.annotations, checkpoint.annotations);
  snapshot.appliedUpdateIds = checkpoint.appliedUpdateIds
    ? new Set(checkpoint.appliedUpdateIds)
    : undefined;
  snapshot.author = checkpoint.author;
  restoreSet(snapshot.contentSliceRoots, checkpoint.contentSliceRoots);
  restoreSet(snapshot.deletedRoots, checkpoint.deletedRoots);
  restoreSet(snapshot.dirtyStateKeys, checkpoint.dirtyStateKeys);
  restoreSet(snapshot.discardedNodeKeys, checkpoint.discardedNodeKeys);
  snapshot.documentState = checkpoint.documentState;
  snapshot.effects.length = 0;
  snapshot.effects.push(...checkpoint.effects);
  snapshot.groupingIntent = checkpoint.groupingIntent;
  snapshot.implicitTarget = checkpoint.implicitTarget;
  snapshot.implicitTargetResolved = checkpoint.implicitTargetResolved;
  snapshot.keysRead = checkpoint.keysRead
    ? new Set(checkpoint.keysRead)
    : undefined;
  snapshot.origin = checkpoint.origin;
  restoreMap(
    snapshot.pluginReconfigurations,
    checkpoint.pluginReconfigurations
  );
  snapshot.reason = checkpoint.reason;
  snapshot.reboundNodeKeys =
    checkpoint.reboundNodeKeys === 'all'
      ? 'all'
      : checkpoint.reboundNodeKeys
        ? new Set(checkpoint.reboundNodeKeys)
        : undefined;
  snapshot.recordingFrontier = checkpoint.recordingFrontier;
  snapshot.records = checkpoint.records;

  // Undo any runtime index / node-key bindings added after the checkpoint.
  for (const [key, restore] of [...snapshot.runtimeIndexRollbacks]) {
    if (!checkpoint.runtimeIndexRollbackKeys?.has(key)) {
      restore();
      snapshot.runtimeIndexRollbacks.delete(key);
    }
  }
  restoreMap(snapshot.rootIndexes, checkpoint.rootIndexes);

  snapshot.sessionRecords = checkpoint.sessionRecords;
  snapshot.sessionRecordsChanged = checkpoint.sessionRecordsChanged;
  snapshot.settlementSplit = checkpoint.settlementSplit;
  snapshot.slotForks.length = checkpoint.slotForksLength;
  restoreMap(snapshot.stagedSharedFields, checkpoint.stagedSharedFields);
  if (snapshot.stagedSpeculativeActions) {
    snapshot.stagedSpeculativeActions.length =
      checkpoint.stagedSpeculativeActionsLength;
  }
  restoreSet(snapshot.tags, checkpoint.tags);
  restoreOverlay(draft.specKeyOverlay, checkpoint.specKeyOverlay);
  syncActiveSpecKeyOverlay(owner);

  restoreAnchorDraft(owner, checkpoint.anchor);
  restoreDraftGuards(owner, checkpoint.draftGuards);
  restoreElementIdMint(checkpoint.elementIdMint);
  restorePlacementMints(owner, checkpoint.placementMints);
};

export const recordCoalescedChangeStep = (
  frame: CoalescedChangeFrame,
  batch: TransactionChangeBatch
): void => {
  if (!frame.batch) {
    frame.batch = {
      ...batch,
      indexedAfter: new Map(batch.indexedAfter),
      indexedBefore: new Map(batch.indexedBefore),
      keys: new Map(batch.keys),
    };
    return;
  }

  const current: MutableTransactionChangeBatch = frame.batch;

  current.after = batch.after;
  current.change = current.change.compose(batch.change, current.before);
  for (const [root, idx] of batch.indexedBefore) {
    if (!current.indexedBefore.has(root)) current.indexedBefore.set(root, idx);
  }
  for (const root of batch.change.deleteRoots) {
    current.indexedAfter.delete(root);
  }
  for (const [root, idx] of batch.indexedAfter) {
    current.indexedAfter.set(root, idx);
  }
  for (const [root, pair] of batch.keys) {
    const prev = current.keys.get(root);

    current.keys.set(
      root,
      prev ? { after: pair.after, before: prev.before } : pair
    );
  }
};

export type CoalescedChangeRunnerOptions = Readonly<{
  deferObservers?: boolean;
  dispatch: (
    editor: Editor,
    snapshot: TransactionSnapshot,
    batch: TransactionChangeBatch,
    target: 'all' | 'observers' | 'plugins',
    observers?: ReadonlyArray<EditorTransactionChangeHandler<Editor>>
  ) => void;
  getSelection: (editor: Editor) => TransactionChangeBatch['selectionBefore'];
  getSelectionRoot: (editor: Editor) => string;
}>;

export const runWithCoalescedDraftChange = <T>(
  editor: Editor,
  fn: () => T,
  options: CoalescedChangeRunnerOptions,
  shouldFlush?: (result: T) => boolean
): T => {
  const snapshot = getTransactionSnapshot(editor);
  const deferObservers = options.deferObservers === true;

  if (!snapshot || getTransactionSpecContext(editor)?.kind === 'spec') {
    return fn();
  }

  const hasPluginListeners =
    !isEditorDryRun(editor) &&
    getPluginRegistry(editor).transactionChangeListeners.size > 0;
  const deferredObservers =
    deferObservers && snapshot.transactionChangeObservers.size > 0
      ? new Set(snapshot.transactionChangeObservers)
      : null;

  if (!hasPluginListeners && !deferredObservers) {
    return fn();
  }

  // If an outer coalescing frame is already active on this draft, only open an
  // inner frame when the caller needs isolated rollback/observer deferral.
  const prevFrame = snapshot.coalescedChange ?? null;

  if (prevFrame && !deferObservers) {
    return fn();
  }

  const selectionBefore = options.getSelection(editor);
  const selectionRoot = options.getSelectionRoot(editor);
  const frame: CoalescedChangeFrame = { batch: null, deferredObservers };

  snapshot.coalescedChange = frame;

  let result: T;

  try {
    result = fn();
  } finally {
    snapshot.coalescedChange = prevFrame;
  }

  const { batch } = frame;

  if (batch && !batch.change.empty && (!shouldFlush || shouldFlush(result))) {
    batch.selectionBefore = selectionBefore;
    batch.selectionRoot = selectionRoot;
    if (prevFrame) {
      if (deferredObservers) {
        const toFlush = [...deferredObservers].filter(
          (observer) =>
            snapshot.transactionChangeObservers.has(observer) &&
            !prevFrame.deferredObservers?.has(observer)
        );

        if (toFlush.length > 0) {
          options.dispatch(editor, snapshot, batch, 'observers', toFlush);
        }
      }
      recordCoalescedChangeStep(prevFrame, batch);
    } else if (deferredObservers) {
      const toFlush = [...deferredObservers].filter((observer) =>
        snapshot.transactionChangeObservers.has(observer)
      );

      options.dispatch(
        editor,
        snapshot,
        batch,
        toFlush.length > 0 ? 'all' : 'plugins',
        toFlush
      );
    } else {
      options.dispatch(editor, snapshot, batch, 'plugins');
    }
  }

  return result;
};

let nextDryRunElementIdScope = 0;

const createDryRunElementIdMint = (): ElementIdMint => {
  nextDryRunElementIdScope += 1;
  const scope = `__dry_run_${nextDryRunElementIdScope}`;
  let counter = 0;

  return Object.freeze({
    next: () => {
      const id = `${scope}.${counter}`;

      counter += 1;

      return id;
    },
    scope,
  });
};

export type DraftIsolationOptions = Readonly<{
  root: string;
  tags?: readonly EditorUpdateTag[];
}>;

/**
 * Isolate an owner's active draft state, ambient scope, and subsystem tables
 * for a dry-run (`editor.can`) evaluation in one flat boundary.
 */
export const withDraftIsolation = <T>(
  owner: Editor,
  options: DraftIsolationOptions,
  fn: () => T
): T => {
  const store = getOwnerStore(owner);
  const savedDraft = { ...store.draft };
  const savedAfterOpenDrafts = store.commits.afterOpenDrafts;
  const savedAfterOpenDraftsLength = savedAfterOpenDrafts.length;

  Object.assign(store.draft, {
    depth: 0,
    inCommandFrame: false,
    inDocumentReplacement: false,
    movingSelection: false,
    placements: undefined,
    preparingCommit: false,
    specContexts: [],
    specDraftReadDepth: 0,
  });
  store.dryRunDepth += 1;
  syncActiveSpecKeyOverlay(owner);

  try {
    return withElementIdMint(createDryRunElementIdMint(), () =>
      isolateStagedAnchorHistory(owner, () =>
        isolateEditorTransactionDraftGuards(owner, () =>
          isolatePlacementMints(owner, () =>
            withoutPasteLossNotes(owner, () =>
              withoutUpdateTagContext(owner, () =>
                withActiveScopeFrame(
                  owner,
                  {
                    activeChildrenRoot: options.root,
                    activeReadViewWrapper: undefined,
                    activeUpdateRoot: options.root,
                    documentViewReadDepth: 0,
                    readProjection: undefined,
                    readProjectionRoot: undefined,
                    readSelection: undefined,
                    routedCallerScope: undefined,
                    viewReadRoot: undefined,
                  },
                  () => withUpdateTagContext(owner, options.tags ?? [], fn)
                )
              )
            )
          )
        )
      )
    );
  } finally {
    store.dryRunDepth -= 1;
    Object.assign(store.draft, savedDraft);
    store.commits.afterOpenDrafts = savedAfterOpenDrafts;
    savedAfterOpenDrafts.splice(savedAfterOpenDraftsLength);
    syncActiveSpecKeyOverlay(owner);
  }
};
