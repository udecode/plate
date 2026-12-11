import { correctDocument } from '../editor/correct-document';
import { node as getNode } from '../editor/node';
import type {
  AnyEditor as Editor,
  EditorCanTransaction,
  EditorCommit,
  EditorCommitContext,
  EditorCommitHandler,
  EditorDocumentValue,
  EditorEffect,
  EditorMarks,
  EditorSnapshot,
  EditorStateField,
  EditorStateView,
  EditorTransaction,
  EditorTransactionChanged,
  EditorTransactionRemoved,
  EditorUpdateAnnotation,
  EditorUpdateContext,
  EditorUpdateTag,
  EditorUpdateTransaction,
  HistoryMissingParentPolicy,
  HistoryOutcome,
  HistoryReplayOptions,
  HistoryResult,
  HistoryRevertTarget,
  HistoryScopeFilter,
  NodeKey,
  PersistedDocument,
  PersistedSelection,
  PluginInput,
  PluginReconfigureOptions,
  RootKey,
  Selection,
  SnapshotIndex,
  SnapshotInput,
  TransactionSpec,
  Value,
  ValueReplaceOptions,
} from '../interfaces/editor';
import { type Element, ElementApi } from '../interfaces/element';
import { EditorLensError } from '../interfaces/lens';
import type { Location } from '../interfaces/location';
import {
  type Descendant,
  NodeApi,
  type Node as PliteNode,
} from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { type Point, PointApi } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import type { EditorSchemaIdentity } from '../interfaces/schema';
import { type EditorSelection, SelectionApi } from '../interfaces/selection';
import { TextApi } from '../interfaces/text';
import { getDefined } from '../internal/get-defined';
import { lawCheckEnabled } from '../internal/law-check';
import {
  readDocumentRootChildren,
  readNamedRootChildren,
  stripLocationRoots,
} from '../internal/root-location';
import {
  getAttachedTelemetrySink,
  isTelemetryActive,
  runTelemetrySyncSpan,
  runWithTelemetryHostScope,
} from '../telemetry/internal';
import { TelemetryOp } from '../telemetry/types';
import {
  createSpecNodeKeyOverlay,
  deferNodeKeys,
  deferProjectionNodeKeys,
  getNodeKeyForNode,
  getStoredCopy,
  inheritNodeKeys,
  type ProjectionLane,
  promoteSpecNodeKeyOverlay,
  recordStoredCopy,
  setActiveSpecNodeKeyOverlay,
  setNodeKey,
  type SpecNodeKeyOverlay,
  withSpecNodeKeyOverlay,
} from '../utils/node-keys';
import {
  getActiveScopeFrame,
  pushActiveScopeFrame,
  withActiveScopeFrame,
} from './active-scope';
import {
  beginAnchorTransaction,
  clearStagedAnchorHistory,
  isolateStagedAnchorHistory,
  commitAnchorTransaction,
  enterAnchorScope,
  getAnchorStateValue,
  hasScopedAnchorListeners,
  NOOP_ANCHOR_SCOPE_EXIT,
  notifyAnchorChanges,
  prepareAnchorPublication,
  promoteDraftAnchorScope,
  rebuildUnderAnchors,
  suspendAnchorScopes,
} from './anchor-state';
import {
  getAuthoredUpdateView,
  notifyAuthoredCommit,
  withAuthoredViewRead,
} from './authored-runtime';
import { notifyEditorChangeListeners } from './change-events';
import {
  ChangeDraft,
  type DocumentChangeStep,
  type DraftCheckpoint,
  type DraftStep,
  type DraftStepMove,
  type DraftStepSource,
  reconcileRootChangeWithoutIdMutation,
} from './change/builder';
import {
  classifyDocumentChangeRoot,
  classifyRootChangeWithRuntimeCandidates,
  type DocumentChangeRootClassification,
  getDocumentChangeAfterPaths,
  getDocumentChangeRemovedNodes,
  getDocumentChangeTopLevelRanges,
} from './change/classification';
import {
  assertDocumentRootKey,
  bindV4DocumentChange,
  createInternalDocumentChange,
  createRegisterDocumentChange,
  DocumentChange,
  getInternalDocumentChangeClassification,
  getInternalDocumentChangeEntries,
  getInternalDocumentChangeRecords,
  getInternalDocumentChangeRootKeys,
  getInternalDocumentRootChange,
  getV4RecordSteps,
  isInternalRecordsOnlyChange,
  isUnboundV4DocumentChange,
  valueRoot,
  valueRootIndex,
  valueRootNodes,
  withDocumentChangeRecords,
  withoutRetainedRecordSets,
} from './change/document-change';
import {
  childAtPathIndex,
  DocumentIndex,
  type NodeList,
  rootNodesOf,
} from './change/document-index';
import { cloneJson, isRecord, jsonEqual } from './change/json';
import { copyRoot, lazyRootOf, visitRootNames } from './change/lazy-root';
import {
  type ChangeFacts,
  historyFollowsAllFacts,
  UNKNOWN_FACTS,
} from './change/record';
import {
  getInternalDocumentChangeStepFirstAt,
  withInternalDocumentChangeStepFirstAt,
} from './change/replay-step-order';
import type { RootChange } from './change/root-change';
import {
  type JsonEditorValue,
  type JsonNode,
  type JsonToken,
  type OpenToken,
  PROPERTY_SECTION_LENGTH,
} from './change/tokens';
import {
  assertRecordMetaSet,
  parseRecordMetaKey,
  readRecordMeta,
  recordMetaKey,
} from './change/v4/record-steps';
import { V4_REGISTER_SET } from './change/v4/types';
import { cloneFrozen, cloneValue } from './clone';
import type { ImplicitTargetCrossingPolicy } from './command-definition';
import { unplacedIn } from './command-document';
import { isInCommandFrame, runInEditorCommandFrame } from './command-frame';
import {
  createEditorCommit,
  getEditorCommitSnapshot,
  historyReplayClaim,
} from './commit';
import { ContentSlice } from './content-slice';
import {
  admitEditorDocument,
  type AdmittedDocument,
  editorDocumentAdmission,
} from './document-admission';
import {
  type EditorDocumentRecorder,
  endEditorTransactionDraftGuards,
  isolateEditorTransactionDraftGuards,
  getActiveHistoryReplayOrigin,
  getEditorDocumentRecorder,
  ignoreEditorDraftGuardRefusals,
  isEditorDraftView,
  type PositionMap,
  recordedCarriedRuns,
  runEditorDraftGuards,
} from './document-recorder';
import {
  COMMIT_DOCUMENT_VALUE_SOURCES,
  getEditorDocumentValue,
} from './document-revisions';
import {
  EDITOR_DOCUMENT_FIELDS,
  EDITOR_SNAPSHOT_FIELDS,
  type EditorDocumentShapeIssue,
  getEditorDocumentShapeIssueMessage,
  isEnvelopeInput,
  readDocumentRecord,
  readPersistedEnvelope,
  rejectEditorRecord,
} from './document-shape';
import { assertNoDocumentViewRead, isDocumentView } from './document-view-read';
import {
  type DraftSpan,
  mapSpans,
  moveDraftTracks,
  trackDraftSpans,
} from './draft-track';
import { assertEditorNotDestroyed, getEditorLifetime } from './editor-lifetime';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
  getEditorRuntimeRoot,
  getEditorSchema,
  type InternalEditorCanOptions,
  type InternalEditorRuntime,
  type InternalPluginPublicationEntry,
} from './editor-runtime';
import type { InternalEditorSchemaApi } from './editor-schema';
import { keepElementIds, loadElementIds } from './element-id';
import { shouldSkipHistoryForOnlyProperties } from './history-skip';
import { sameNamedRoots } from './identity-owner';
import { withRenewalOff } from './landed-names';
import { TransferRefusalError } from './landing';
import { getViewLensSession } from './lens-host';
import type { ActiveLensDraftScope } from './lens-runtime';
import {
  notifyObservers,
  reportEditorLifecycleError,
  runEditorObserver,
} from './lifecycle-error';
import {
  getCommitListeners,
  getFenceListeners,
  getRuntimeListeners,
} from './listener-state';
import {
  type ApplyDocumentChangeOptions,
  assertSynchronousTransactionAuthorResult,
  bumpMutationVersion,
  type ChildrenSource,
  copyDocumentState,
  documentRecordsReplacement,
  documentReplacement,
  type EditorAdmissionCheck,
  type EditorHistoryHeadRoots,
  type EditorHistoryReplayReceipt,
  type EditorHistoryRuntime,
  type EditorHistoryUndoStepSummary,
  branchInternalSync,
  resolveEditorCommitDefaultAuthor,
  syncInternalConverge,
  type EditorRecordCommitHook,
  type EditorTransactionGuard,
  EMPTY_CHILDREN,
  getActiveDocumentChangeBuilder,
  getActiveEditorUpdateTags,
  getActiveUpdateRoot,
  getCurrentChildrenRoot,
  getDocumentState,
  getEditorChildrenRoot,
  flushDeferredSpecBookmarks,
  getEditorDocumentRecords,
  getEditorSessionRecords,
  getEditorTransactionDepth,
  getFrozenNamedRoots,
  getMutationVersion,
  getOwnerStore,
  getReadProjectionFrame,
  getTransactionSnapshot,
  getTransactionSpecContext,
  getUpdateStartSnapshot,
  isInTransaction,
  markTransactionChanged,
  mergeStagedPluginReconfiguration,
  NO_RESERVED_ROOTS,
  peekOwnerStore,
  isEditorDryRun,
  recordBranchParentCommit,
  rootsOfValue,
  rootSourceOf,
  setDocumentState,
  type SettlementSplit,
  stateFieldValuesEqual,
  syncActiveSpecKeyOverlay,
  type TransactionAfterCommitHandler,
  type TransactionSnapshot,
  type TransactionSpecContext,
  type TypedMarks,
  withContextsBelow,
  withEditorUpdateRoot,
  withRoot,
} from './owner-store';
import {
  assertCompatiblePostFitAdmission,
  assertNoDroppedInputRecords,
  type CompatibleSchemaMismatch,
} from './persisted-compat';
import {
  assertSharedStateRecordSet,
  decodeMetaEntries,
  liftLegacySharedMetaRecord,
  parseSharedStateRegisterEntry,
} from './persisted-document';
import type { PluginCompartment } from './plugin-compartment';
import {
  assertCanMutatePlugins,
  assertPluginPublicationInactive,
  getCompiledEditorSchema,
  getPluginRegistry,
  hasChangeListeners as hasPluginChangeListeners,
} from './plugin-registry';
import { runPreserveRemoteGuard } from './preserve-remote-hook';
import { profileCoreDuration } from './profiling';
import { MAIN_ROOT_KEY, toInternalRoot, toPublicRoot } from './public-root';
import {
  EditorRecordConstraintError,
  enforceRecordConstraintsAtCommit,
  isRecordConstraintReplayExemptScope,
} from './record-constraints';
import { assertProposeOnlyRecordChanges } from './record-policy';
import { withOmittedRequiredRecordFields } from './record-schema';
import {
  applyRecordOps,
  collectValueRecords,
  deriveValue,
  EMPTY_RECORD_STORE,
  getRecordSetVersion,
  getValueRecords,
  hasRecord,
  hasValueRecords,
  NO_RECORD_OPS,
  readRecord,
  recordDrop,
  recordOpsBetween,
  recordSetIds,
  type RecordStore,
  withValueRecords,
} from './record-store';
import {
  EditorReadOnlyError,
  EditorRefusalError,
  publishEditorRefusal,
} from './refusal';
import {
  canonicalizeRootChildren,
  carriedHook,
  constructCanonicalDocumentChange,
  getProtectedInlineSpacerEntries,
} from './representation';
import { type ElementIdMint, withElementIdMint } from './reserved-element-id';
import { recordCommitSlotForks } from './root-target';
import {
  areEditorSchemaIdentitiesEqual,
  createSchemaMismatchError,
  type CompiledEditorSchema,
  contentRootSlotsOf,
  hasIncompatiblePersistedRepair,
  internedUniquePropertiesOf,
  isPersistedSchemaCompatible,
  tracksPlaces,
} from './schema-compiler';
import {
  EditorNoncanonicalChangeError,
  EditorSchemaValidationError,
} from './schema-validation';
import {
  filterRecordSelectionIds,
  normalizeSelectionRoot,
} from './selection-helpers';
import {
  assertSelectionSupported,
  getSelectionRange,
  isModelOnlySelection,
  isValidEditorSelection,
  mapSelectionThroughChange,
} from './selection-protocol';
import {
  getSelectionStateCaret,
  setSelectionStateCaret,
} from './selection-state';
import {
  carryCaret,
  crossesMembers,
  NO_CARET,
  refuseCrossing,
  type SetSite,
  settleCaret,
  type SettledCaret,
  type SettledSelection,
  settleShown,
  valueSite,
} from './set-root';
import { transformRegisteredSettlementChange } from './settlement-transform-host';
import { isBoundToSharedRoom } from './shared-room';
import { withoutPasteLossNotes } from './slice-landing';
import {
  advancePathStableSnapshotIndex,
  assertBuiltUniqueMaps,
  assertRootDirectory,
  EMPTY_RUNTIME_INDEX,
  hasRegisteredSnapshotIndex,
  indexSurelyHoldsNodeKey,
  mapSnapshotIndexThroughChange,
  type NodeKeyBinding,
  promoteInheritedSnapshotIndex,
  publishSnapshotIndex,
  snapshotIndexOf,
} from './snapshot-index';
import {
  getOwnStateValue,
  readSharedFieldFromRecords,
  reconcileStagedSharedFields,
  setStateValueByKey,
  stageSharedFieldWrite,
  syncDirtySharedStateKeys,
} from './state-field-runtime';
import {
  getStateFieldIdentityMap,
  getStateFieldMap,
  markStateFieldHydrated,
  resolveStateFieldInitial,
} from './state-fields';
import { getEffectTypeRuntime, getStateFieldRuntime } from './state-handles';
import { getTransactionRunnerHost } from './state-hosts';
import {
  getTargetRuntime,
  resolveTargetRuntimeImplicitTarget,
} from './target-runtime';
import {
  applyTransactionSpec,
  createTransactionSpec,
  disposeTransactionSpecContext,
  drainAfterOpenDrafts,
  dropOrphanedRoots,
  finalizeWithoutOrphanedRoots,
  markSelectionPlaced,
  placeSelection,
} from './transaction-spec';
import {
  admitTransactionDraft,
  advanceStoredRootDirectory,
  registerDocumentValueRoots,
  rootsThatCanMoveHolders,
  seedUniqueMaps,
} from './unique-directory';
import {
  getCurrentUpdateTags,
  popUpdateTagContext,
  pushUpdateTagContext,
  withoutUpdateTagContext,
} from './update-context';
import {
  type AdmittedRepair,
  applyEditorUpdateTags,
  type InternalEditorUpdateOptions,
  type SpeculativeUpdate,
  type UpdateOutcome,
} from './update-policy';
import {
  areEditorJsonValuesEqual,
  snapshotEditorJsonValue,
} from './value-codec';
import {
  type CaretState,
  type CarriedCarets,
  carryCarets,
  commitCarets,
  currentPlacement,
  discardPlacement,
  getCommittedCarets,
  hasBookmarksIn,
  isolatePlacementMints,
  landCarets,
  mapBookThroughStep,
  placeInDraft,
  type Placement,
  recordCommitCarets,
  withPlacement,
  caretBookHasRecordSelection,
  pruneCaretBookRecords,
} from './view-carets';
import {
  getProposeOnlyCapability,
  refuseWritePolicy,
  type ViewPresentation,
} from './view-presentation';
import {
  getEditorViewState,
  publishActiveCaretRoot,
  publishCaretTarget,
  selectionPositionEquals,
} from './view-state';
import { countCoreWork } from './work';

export type TransactionRunnerHost = Readonly<{
  createEditorDocumentValue: <V extends Value>(input: {
    editor: Editor;
    fields: ReadonlyMap<string, EditorStateField<any>>;
    meta: Record<string, unknown> | undefined;
    records: RecordStore;
    roots: Readonly<Record<string, readonly Descendant[]>>;
  }) => EditorDocumentValue<V>;
  getActiveUpdateView: <
    V extends Value,
    TPlugins extends readonly unknown[] = readonly [],
  >(
    editor: Editor<V, TPlugins>
  ) => EditorUpdateTransaction<V, TPlugins>;
  getChildren: <V extends Value>(editor: Editor<V>) => V;
  getCurrentRootSnapshot: (
    editor: Editor,
    root: string,
    previousSnapshot?: EditorSnapshot,
    knownIndex?: SnapshotIndex,
    version?: number
  ) => EditorSnapshot;
  getEditorDocumentRoots: (
    editor: Editor
  ) => Readonly<Record<string, readonly Descendant[]>>;
  getEditorRootChildren: (
    editor: Editor,
    root: string
  ) => readonly unknown[] | undefined;
  getListenerSnapshot: (
    editor: Editor,
    change?: EditorCommit
  ) => EditorSnapshot;
  getSelectionMarks: <V extends Value>(
    editor: Editor<V>
  ) => EditorMarks<V> | null;
  getSelectionOnlySnapshot: (
    editor: Editor,
    previousSnapshot: EditorSnapshot,
    version?: number
  ) => EditorSnapshot;
  getSnapshot: (editor: Editor) => EditorSnapshot;
  getStateView: <
    V extends Value,
    TPlugins extends readonly unknown[] = readonly [],
  >(
    editor: Editor<V, TPlugins>
  ) => EditorStateView<V, TPlugins>;
  getStoredChildrenSource: (editor: Editor) => ChildrenSource;
  getTransactionBeforeRootSnapshot: (
    editor: Editor,
    transactionSnapshot: TransactionSnapshot,
    root: string
  ) => EditorSnapshot;
  getTransactionView: (editor: Editor) => EditorTransaction;
  getUpdateContext: <
    V extends Value,
    TPlugins extends readonly unknown[] = readonly [],
  >(
    editor: Editor<V, TPlugins>
  ) => EditorUpdateContext<Editor<V, TPlugins>>;
  getUpdateView: <
    V extends Value,
    TPlugins extends readonly unknown[] = readonly [],
  >(
    editor: Editor<V, TPlugins>
  ) => EditorUpdateTransaction<V, TPlugins>;
  initializeEditorSchemaDocument: (
    editor: Editor,
    value: AdmittedDocument,
    schema: CompiledEditorSchema,
    preserveState?: boolean
  ) => void;
  readPointEdge: (
    editor: Editor,
    at: Location,
    edge: 'start' | 'end'
  ) => Point | undefined;
  resolveLiveCopyKey: (owner: Editor, copy: object) => NodeKey | null;
  retainTransactionSnapshotIndex: (
    editor: Editor,
    transactionSnapshot: TransactionSnapshot,
    root: string
  ) => SnapshotIndex;
  withActiveReadViewScope: <T>(
    editor: Editor,
    wrap: (<R>(fn: () => R) => R) | undefined,
    read: () => T
  ) => T;
}>;

export type TransactionAuthority = 'explicit' | 'replace' | 'update';

const requireCommittedTransactionSnapshot = (
  snapshot: TransactionSnapshot | undefined
): TransactionSnapshot & { previousSnapshot: EditorSnapshot } => {
  if (!snapshot?.previousSnapshot) {
    throw new Error('Missing transaction snapshot for committed change.');
  }

  return snapshot as TransactionSnapshot & {
    previousSnapshot: EditorSnapshot;
  };
};

type MaterializedAfterCommitHandler = {
  context: EditorCommitContext<Editor>;
  handler: EditorCommitHandler<Editor>;
};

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
    return root === MAIN_ROOT_KEY
      ? getTransactionRunnerHost().getStoredChildrenSource(owner)
      : undefined;
  }
  if (!Object.hasOwn(storedRoots, root)) return undefined;

  return root === (store.currentChildrenRoot ?? MAIN_ROOT_KEY)
    ? getTransactionRunnerHost().getStoredChildrenSource(owner)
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

const indexedPropertyChange = (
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

export const inheritEditorProjectionIndexes = (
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

export const isEditorPublishingCommit = (editor: Editor) => {
  const commits = peekOwnerStore(editor)?.commits;

  return (
    (commits?.publishingCommits ?? 0) > 0 ||
    (commits?.drainingFailedPublish ?? 0) > 0
  );
};

const EDITOR_HISTORY_REPLAY_RECEIPTS = new WeakMap<
  object,
  EditorHistoryReplayReceipt
>();

/** Register the private history identity bridge used by mounted editor views. */
export const registerEditorHistoryRuntime = (
  editor: Editor,
  runtime: EditorHistoryRuntime
) => {
  const store = getOwnerStore(editor);
  const previous = store.historyRuntime;

  store.historyRuntime = runtime;

  return () => {
    if (store.historyRuntime !== runtime) return;
    store.historyRuntime = previous;
  };
};

export const readEditorCommitHistoryEntry = (
  editor: Editor,
  commit: EditorCommit
) => peekOwnerStore(editor)?.historyRuntime?.entryOf(commit) ?? null;

/** @internal */
export const readEditorCommitChangesHistoryTopStep = (
  editor: Editor,
  before: EditorDocumentValue,
  commit: EditorCommit,
  effects: readonly EditorEffect[]
): boolean => {
  const runtime = peekOwnerStore(editor)?.historyRuntime;

  if (runtime) return runtime.changesTopStep(before, commit, effects);

  return (
    commit.tags.includes('historic') ||
    commit.annotations[documentReplacement.key] === true ||
    (!commit.tags.includes('history-skip') &&
      !shouldSkipHistoryForOnlyProperties(editor, before, commit, effects) &&
      (!withoutRetainedRecordSets(
        commit.changes,
        getCompiledEditorSchema(editor).recordSets
      ).empty ||
        effects.some(
          ({ type: effect }) => getEffectTypeRuntime(effect).history !== 'skip'
        )))
  );
};

export const readEditorHistoryHeadRoots = (
  editor: Editor,
  direction: 'redo' | 'undo',
  filter?: HistoryScopeFilter,
  onMissingParent?: HistoryMissingParentPolicy
): EditorHistoryHeadRoots =>
  peekOwnerStore(editor)?.historyRuntime?.headRoots(
    direction,
    filter,
    onMissingParent
  ) ?? null;

export const readEditorHistoryRevertRoots = (
  editor: Editor,
  target: HistoryRevertTarget,
  onMissingParent?: HistoryMissingParentPolicy
): EditorHistoryHeadRoots =>
  peekOwnerStore(editor)?.historyRuntime?.revertRoots(
    target,
    onMissingParent
  ) ?? null;

export const findEditorUndoStepIds = (
  editor: Editor,
  predicate: (entry: EditorHistoryUndoStepSummary) => boolean
): readonly string[] =>
  peekOwnerStore(editor)?.historyRuntime?.findUndoStepIds(predicate) ?? [];

export const undoEditorHistoryStepById = (
  editor: Editor,
  stepId: string,
  onMissingParent?: HistoryMissingParentPolicy
): HistoryResult => {
  const runtime = peekOwnerStore(editor)?.historyRuntime;

  if (!runtime) {
    return Object.freeze({
      reason: 'history-not-installed',
      status: 'blocked',
    });
  }

  return runtime.undoStepById(editor, stepId, onMissingParent);
};

export const hasEditorHistoryRuntime = (editor: Editor): boolean =>
  peekOwnerStore(editor)?.historyRuntime !== undefined;

export const hasEditorPendingHistoryReplay = (editor: Editor): boolean =>
  peekOwnerStore(editor)?.historyRuntime?.hasPendingReplay() ?? false;

export const hasEditorHistorySessionFlushOwners = (editor: Editor): boolean =>
  peekOwnerStore(editor)?.historyRuntime?.hasSessionFlushOwners(editor) ??
  false;

export const withPreFlushedEditorHistorySession = <T>(
  editor: Editor,
  direction: 'redo' | 'undo',
  fn: () => T
): T => {
  const runtime = peekOwnerStore(editor)?.historyRuntime;

  return runtime ? runtime.withPreFlushedSession(editor, direction, fn) : fn();
};

export const readEditorCommitHistoryStep = (
  editor: Editor,
  commit: EditorCommit
) => peekOwnerStore(editor)?.historyRuntime?.stepOf(commit) ?? null;

export const mintEditorCommitHistoryStep = (
  editor: Editor,
  commit: EditorCommit
) => peekOwnerStore(editor)?.historyRuntime?.mintStepOf(commit) ?? null;

export const isEditorHistoryRestore = (editor: Editor, commit: EditorCommit) =>
  peekOwnerStore(editor)?.historyRuntime?.restores(commit) ?? false;

export const replaceEditorUndoStep = (
  editor: Editor,
  step: string,
  change: DocumentChange,
  matches: (base: EditorDocumentValue) => boolean
) =>
  peekOwnerStore(editor)?.historyRuntime?.replaceUndoStep(
    step,
    change,
    matches
  ) ?? false;

export const forgetEditorHistoryStep = (editor: Editor, step: string) =>
  peekOwnerStore(editor)?.historyRuntime?.forgetStep(step) ?? false;

/** Attach private mounted-view metadata to an applied replay result. */
export const recordEditorHistoryReplayReceipt = (
  result: object,
  receipt: EditorHistoryReplayReceipt
) => {
  EDITOR_HISTORY_REPLAY_RECEIPTS.set(result, receipt);
};

/** Read private mounted-view metadata from an applied replay result. */
export const readEditorHistoryReplayReceipt = (result: object) =>
  EDITOR_HISTORY_REPLAY_RECEIPTS.get(result);

type CoordinatorHistoryFocusPolicy = 'none' | 'preserve' | 'restore-root';

type CoordinatorHistoryReplayOrigin = 'control' | 'view';

type CoordinatorHistoryReplayContext = Readonly<{
  focusPolicy: CoordinatorHistoryFocusPolicy;
  origin: CoordinatorHistoryReplayOrigin;
}>;

export type MountedEditorHistoryOutcome =
  | HistoryOutcome
  | Readonly<{
      cascade?: false;
      reason?: string;
      status: 'skipped' | 'unavailable';
    }>;

type MountedEditorHistoryBridge = Readonly<{
  dispatch: (
    editor: Editor,
    direction: 'redo' | 'undo',
    options: Readonly<{
      focusPolicy: CoordinatorHistoryFocusPolicy;
      onStarted?: (started: boolean) => void;
      origin: CoordinatorHistoryReplayOrigin;
      replayOptions?: HistoryReplayOptions;
      singleStep?: boolean;
    }>
  ) => Promise<MountedEditorHistoryOutcome> | null;
  settleInput: (editor: Editor) => boolean;
}>;

type EditorHistoryCoordinatorBinding = Readonly<{
  canRun: (
    direction: 'redo' | 'undo',
    replayOptions?: HistoryReplayOptions
  ) => 'action' | 'editor' | 'retained' | false;
  dispatchControl: (
    direction: 'redo' | 'undo',
    options: Readonly<{
      focusPolicy: CoordinatorHistoryFocusPolicy;
      repeat?: boolean;
      replayOptions?: HistoryReplayOptions;
    }>
  ) => boolean;
  dispatchFromEditable: (
    direction: 'redo' | 'undo',
    options: Readonly<{
      editorId?: string;
      focusPolicy: CoordinatorHistoryFocusPolicy;
      origin: CoordinatorHistoryReplayOrigin;
      repeat?: boolean;
    }>
  ) => boolean;
  isBusy: () => boolean;
  subscribe: (listener: () => void) => () => void;
}>;

type HistoryTargetShortcutBridge = Readonly<{
  runShortcut: (
    direction: 'redo' | 'undo',
    options: Readonly<{
      editorId?: string;
      filter?: HistoryScopeFilter;
      focusPolicy: CoordinatorHistoryFocusPolicy;
      repeat?: boolean;
    }>
  ) => boolean;
}>;

const SINGLE_STEP_HISTORY_REPLAYS = new WeakMap<object, number>();
const EDITOR_COORDINATOR_BINDINGS = new WeakMap<
  object,
  EditorHistoryCoordinatorBinding
>();
const EDITOR_COORDINATOR_LISTENERS = new WeakMap<object, Set<() => void>>();
const HISTORY_TARGET_SHORTCUT_BRIDGES = new WeakMap<
  object,
  HistoryTargetShortcutBridge
>();
const COORDINATOR_REPLAY_CONTEXTS: CoordinatorHistoryReplayContext[] = [];
let mountedEditorHistoryBridge: MountedEditorHistoryBridge | null = null;

export const withSingleStepHistoryReplay = <T>(
  editor: Editor,
  fn: () => T
): T => {
  const owner = getEditorRuntimeOwner(editor);
  const prev = SINGLE_STEP_HISTORY_REPLAYS.get(owner) ?? 0;

  SINGLE_STEP_HISTORY_REPLAYS.set(owner, prev + 1);
  try {
    return fn();
  } finally {
    if (prev === 0) SINGLE_STEP_HISTORY_REPLAYS.delete(owner);
    else SINGLE_STEP_HISTORY_REPLAYS.set(owner, prev);
  }
};

export const isSingleStepHistoryReplay = (editor: Editor): boolean =>
  (SINGLE_STEP_HISTORY_REPLAYS.get(getEditorRuntimeOwner(editor)) ?? 0) > 0;

export const registerMountedEditorHistoryBridge = (
  bridge: MountedEditorHistoryBridge
): void => {
  mountedEditorHistoryBridge = bridge;
};

export const dispatchMountedEditorHistory = (
  editor: Editor,
  direction: 'redo' | 'undo',
  options: Parameters<MountedEditorHistoryBridge['dispatch']>[2]
): Promise<MountedEditorHistoryOutcome> | null =>
  mountedEditorHistoryBridge?.dispatch(editor, direction, options) ?? null;

export const settleMountedEditorHistoryInput = (editor: Editor): boolean =>
  mountedEditorHistoryBridge?.settleInput(editor) ?? false;

const notifyEditorHistoryCoordinatorListeners = (owner: object) => {
  const listeners = EDITOR_COORDINATOR_LISTENERS.get(owner);

  if (!listeners) return;
  for (const listener of [...listeners]) {
    listener();
  }
};

export const registerEditorHistoryCoordinator = (
  editor: Editor,
  binding: EditorHistoryCoordinatorBinding
): (() => void) => {
  const owner = getEditorRuntimeOwner(editor);

  EDITOR_COORDINATOR_BINDINGS.set(owner, binding);
  notifyEditorHistoryCoordinatorListeners(owner);

  return () => {
    if (EDITOR_COORDINATOR_BINDINGS.get(owner) === binding) {
      EDITOR_COORDINATOR_BINDINGS.delete(owner);
      notifyEditorHistoryCoordinatorListeners(owner);
    }
  };
};

export const getEditorHistoryCoordinator = (
  editor: Editor
): EditorHistoryCoordinatorBinding | null =>
  EDITOR_COORDINATOR_BINDINGS.get(getEditorRuntimeOwner(editor)) ?? null;

export const subscribeEditorHistoryCoordinator = (
  editor: Editor,
  listener: () => void
): (() => void) => {
  const owner = getEditorRuntimeOwner(editor);
  let listeners = EDITOR_COORDINATOR_LISTENERS.get(owner);

  if (!listeners) {
    listeners = new Set();
    EDITOR_COORDINATOR_LISTENERS.set(owner, listeners);
  }
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      EDITOR_COORDINATOR_LISTENERS.delete(owner);
    }
  };
};

export const registerHistoryTargetShortcutBridge = (
  target: object,
  bridge: HistoryTargetShortcutBridge
): void => {
  HISTORY_TARGET_SHORTCUT_BRIDGES.set(target, bridge);
};

export const getHistoryTargetShortcutBridge = (
  target: object
): HistoryTargetShortcutBridge | null =>
  HISTORY_TARGET_SHORTCUT_BRIDGES.get(target) ?? null;

export const withCoordinatorHistoryReplayContext = <T>(
  context: CoordinatorHistoryReplayContext,
  fn: () => T
): T => {
  COORDINATOR_REPLAY_CONTEXTS.push(context);
  try {
    return fn();
  } finally {
    COORDINATOR_REPLAY_CONTEXTS.pop();
  }
};

export const readCoordinatorHistoryReplayContext =
  (): CoordinatorHistoryReplayContext | null =>
    COORDINATOR_REPLAY_CONTEXTS.at(-1) ?? null;

export const getReadProjectionLane = (editor: Editor): ProjectionLane => {
  const frame = getReadProjectionFrame(editor);

  if (frame) return frame.lane;

  return isInCommandFrame(editor) ? 'proposed' : 'stored';
};

/**
 * Allow one internal state read to observe the active command-spec draft.
 *
 * @internal
 */
export const withTransactionSpecDraftRead = <T>(
  editor: Editor,
  fn: () => T
): T => {
  const store = getOwnerStore(editor);

  store.draft.specDraftReadDepth += 1;

  try {
    return fn();
  } finally {
    store.draft.specDraftReadDepth -= 1;
  }
};

const suspendTransactionSpecDraft = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);
  const store = peekOwnerStore(owner);

  if (!store || store.draft.specContexts.length === 0) return () => {};

  const contexts = store.draft.specContexts;

  store.draft.specContexts = [];
  setActiveSpecNodeKeyOverlay(owner, null);
  const restoreAnchorScopes = suspendAnchorScopes(owner);

  return () => {
    if (store.draft.specContexts.length > 0) {
      throw new Error(
        'Transaction spec contexts leaked from an ambient editor read.'
      );
    }

    restoreAnchorScopes();
    store.draft.specContexts = contexts;
    syncActiveSpecKeyOverlay(owner);
  };
};

export const getUpdateStartValue = (
  editor: Editor
): EditorDocumentValue | undefined => {
  const snapshot = getUpdateStartSnapshot(editor);

  return (
    snapshot &&
    (getChangeValue(snapshot.roots, snapshot.records) as EditorDocumentValue)
  );
};

export const snapshotInitialDocumentState = (editor: Editor) => {
  const state = getDocumentState(editor);

  if (state) {
    setDocumentState(
      editor,
      snapshotEditorJsonValue(state, 'initialValue.meta')
    );
  }
};

export const getLastStartedCommit = (editor: Editor): EditorCommit | null =>
  peekOwnerStore(getEditorRuntimeOwner(editor))?.commits
    .lastCommitListenersStarted ?? null;

export const getLastDeliveredCommitVersion = (editor: Editor) =>
  peekOwnerStore(getEditorRuntimeOwner(editor))?.commits.lastDeliveredVersion ??
  0;

const reserveCommitObserver = (
  store: ReturnType<typeof getOwnerStore>,
  version: number
) => {
  const entry = {
    cancelled: false,
    ready: false,
    run: null as (() => void) | null,
    version,
  };
  const { observerQueue } = store.commits;
  let insertAt = observerQueue.length;

  while (insertAt > 0 && observerQueue[insertAt - 1].version > version) {
    insertAt -= 1;
  }

  observerQueue.splice(insertAt, 0, entry);

  return entry;
};

const enqueueReadyCommitObserver = (
  store: ReturnType<typeof getOwnerStore>,
  run: () => void
) => {
  const version =
    store.commits.observerQueue.at(-1)?.version ?? store.snapshotVersion;

  store.commits.observerQueue.push({
    cancelled: false,
    ready: true,
    run,
    version,
  });
};

const drainCommitObservers = (owner: Editor) => {
  const store = peekOwnerStore(owner);

  if (
    !store ||
    store.commits.publishingCommits > 0 ||
    store.commits.drainingObservers
  ) {
    return;
  }

  store.commits.drainingObservers = true;
  let firstError: Readonly<{ value: unknown }> | null = null;

  try {
    while (store.commits.observerQueue.length > 0) {
      if (getEditorLifetime(owner) === 'destroyed') {
        store.commits.observerQueue.length = 0;
        break;
      }

      const head = store.commits.observerQueue[0];

      if (head.cancelled) {
        store.commits.observerQueue.shift();
        continue;
      }
      if (!head.ready || !head.run) {
        break;
      }

      store.commits.observerQueue.shift();

      try {
        head.run();
      } catch (error) {
        if (!firstError) {
          firstError = { value: error };
        } else {
          reportEditorLifecycleError(
            Object.freeze({
              cause: error,
              editor: owner,
              phase: 'after-commit',
              pluginName: '$editor',
            })
          );
        }
      }
    }
  } finally {
    store.commits.drainingObservers = false;
  }

  if (firstError) {
    throw firstError.value;
  }
};

export const runWithObserverDrainGuard = (editor: Editor, fn: () => void) => {
  const owner = getEditorRuntimeOwner(editor);
  const store = getOwnerStore(owner);

  if (store.commits.drainingObservers || store.commits.publishingCommits > 0) {
    fn();
    return;
  }

  store.commits.drainingObservers = true;
  let fnThrew = false;
  let pendingDrainError: Readonly<{ value: unknown }> | null = null;

  try {
    fn();
  } catch (error) {
    fnThrew = true;
    throw error;
  } finally {
    store.commits.drainingObservers = false;
    try {
      drainCommitObservers(owner);
    } catch (drainError) {
      if (fnThrew) {
        reportEditorLifecycleError(
          Object.freeze({
            cause: drainError,
            editor: owner,
            phase: 'after-commit',
            pluginName: '$editor',
          })
        );
      } else {
        pendingDrainError = { value: drainError };
      }
    }
  }

  if (pendingDrainError) {
    throw pendingDrainError.value;
  }
};

/**
 * Defers commit-observer drains across a cohort of editors until `fn` finishes
 * installing every editor's commit, then drains all queued observers together.
 * Prevents any single editor's listener from observing torn multi-document state
 * or mutating/evicting a sibling editor mid-commit.
 */
export const runWithCohortObserverGuard = <T>(
  editors: readonly Editor[],
  fn: (cancelPending: () => void) => T
): T => {
  const uniqueOwners: Editor[] = [];
  const seen = new Set<Editor>();

  for (const editor of editors) {
    const owner = getEditorRuntimeOwner(editor);

    if (!seen.has(owner)) {
      seen.add(owner);
      uniqueOwners.push(owner);
    }
  }

  const entered: Editor[] = [];
  const queueStartLengths: number[] = [];

  for (const owner of uniqueOwners) {
    const store = getOwnerStore(owner);

    if (
      !store.commits.drainingObservers &&
      store.commits.publishingCommits === 0
    ) {
      store.commits.drainingObservers = true;
      entered.push(owner);
      queueStartLengths.push(store.commits.observerQueue.length);
    }
  }

  const cancelPending = () => {
    for (let i = 0; i < entered.length; i += 1) {
      const store = getOwnerStore(entered[i]);
      const startLen = queueStartLengths[i];

      for (let j = startLen; j < store.commits.observerQueue.length; j += 1) {
        store.commits.observerQueue[j].cancelled = true;
      }
    }
  };

  let fnThrew = false;
  let pendingDrainError: Readonly<{ value: unknown }> | null = null;
  let result: T;

  try {
    result = fn(cancelPending);
  } catch (error) {
    fnThrew = true;
    throw error;
  } finally {
    for (const owner of entered) {
      getOwnerStore(owner).commits.drainingObservers = false;
    }

    for (const owner of entered) {
      try {
        drainCommitObservers(owner);
      } catch (drainError) {
        if (fnThrew || pendingDrainError !== null) {
          reportEditorLifecycleError(
            Object.freeze({
              cause: drainError,
              editor: owner,
              phase: 'after-commit',
              pluginName: '$editor',
            })
          );
        } else {
          pendingDrainError = { value: drainError };
        }
      }
    }
  }

  if (pendingDrainError) {
    throw pendingDrainError.value;
  }

  return result;
};

export const scheduleAfterCommitNotification = (
  editor: Editor,
  callback: () => void
) => {
  const store = getOwnerStore(editor);

  if (store.commits.commitNotificationDepth === 0) {
    callback();
    return;
  }

  store.commits.postCommitNotificationQueue.push(callback);
};

const flushPostCommitNotificationQueue = (editor: Editor) => {
  const store = peekOwnerStore(editor);

  if (!store || store.commits.postCommitNotificationQueue.length === 0) return;

  const queue = store.commits.postCommitNotificationQueue;

  store.commits.postCommitNotificationQueue = [];

  let firstError: Readonly<{ value: unknown }> | null = null;

  for (const callback of queue) {
    try {
      callback();
    } catch (error) {
      if (!firstError) {
        firstError = { value: error };
      } else {
        reportEditorLifecycleError(
          Object.freeze({
            cause: error,
            editor,
            phase: 'after-commit',
            pluginName: '$editor',
          })
        );
      }
    }
  }

  if (firstError) {
    throw firstError.value;
  }
};

export const getEditorReadDepth = (editor: Editor) =>
  peekOwnerStore(editor)?.readDepth ?? 0;

/**
 * Register a pure admission check that runs before a draft publishes and
 * during side-effect-free `editor.can` dry runs.
 */
export const registerEditorAdmissionCheck = (
  editor: Editor,
  check: EditorAdmissionCheck
) => {
  const store = getOwnerStore(editor);
  let { admissionChecks } = store;

  if (!admissionChecks) {
    admissionChecks = new Set();
    store.admissionChecks = admissionChecks;
  }

  admissionChecks.add(check);
  let active = true;

  return () => {
    if (!active) return;

    active = false;
    admissionChecks.delete(check);
    if (admissionChecks.size === 0) store.admissionChecks = undefined;
  };
};

/** Register an internal acceptance guard that runs before a draft publishes. */
export const registerEditorTransactionGuard = (
  editor: Editor,
  guard: EditorTransactionGuard
) => {
  const store = getOwnerStore(editor);
  let { guards } = store;

  if (!guards) {
    guards = new Set();
    store.guards = guards;
  }

  guards.add(guard);
  let active = true;

  return () => {
    if (!active) return;

    active = false;
    guards.delete(guard);
    if (guards.size === 0) store.guards = undefined;
  };
};

/**
 * Register an internal pre-commit record-lifecycle hook that runs once at the
 * end of each local transaction (excluding collaboration, history replay,
 * branch sync/merge, and document replacement) with the coalesced record diff.
 *
 * @internal
 */
export const registerEditorRecordCommitHook = (
  editor: Editor,
  hook: EditorRecordCommitHook
): (() => void) => {
  const store = getOwnerStore(editor);
  let { recordCommitHooks } = store;

  if (!recordCommitHooks) {
    recordCommitHooks = new Set();
    store.recordCommitHooks = recordCommitHooks;
  }

  recordCommitHooks.add(hook);
  let active = true;

  return () => {
    if (!active) return;

    active = false;
    recordCommitHooks.delete(hook);
    if (recordCommitHooks.size === 0) store.recordCommitHooks = undefined;
  };
};

const buildCommonCommitFields = (
  editor: Editor,
  snapshot: TransactionSnapshot,
  draftContext: TransactionSpecContext,
  before: EditorSnapshot,
  after: EditorSnapshot,
  beforeValue: EditorDocumentValue,
  afterValue: EditorDocumentValue,
  changes: DocumentChange
) => {
  const selectionBefore = cloneValue(snapshot.selection);
  const selectionAfter = cloneValue(draftContext.caret.selection);
  const beforeIndexAt = (root: string) =>
    root === MAIN_ROOT_KEY
      ? before.index
      : Object.hasOwn(beforeValue.roots ?? {}, root)
        ? (snapshot.baseRuntimeIndexes.get(root)?.() ??
          snapshot.baseSnapshots.get(root)?.index)
        : undefined;
  const recreatedRoots =
    snapshot.deletedRoots.size > 0
      ? new Set(
          [...snapshot.deletedRoots].filter((root) =>
            Object.hasOwn(afterValue.roots ?? {}, root)
          )
        )
      : undefined;

  return {
    after,
    afterIndexAt: (root: string) =>
      Object.hasOwn(afterValue.roots ?? {}, root)
        ? (snapshot.rootIndexes.get(root) ??
          snapshot.baseRuntimeIndexes.get(root)?.())
        : undefined,
    afterValue,
    annotations: Object.fromEntries(
      [...snapshot.annotations].map(([key, entry]) => [key, entry.value])
    ),
    ...(snapshot.author !== undefined ? { author: snapshot.author } : {}),
    before,
    beforeIndexAt,
    beforeValue,
    changes,
    dirtyStateKeys: [...snapshot.dirtyStateKeys],
    editor,
    effects: [...snapshot.effects],
    reboundNodeKeys:
      snapshot.reboundNodeKeys === 'all'
        ? ('all' as const)
        : snapshot.reboundNodeKeys && snapshot.reboundNodeKeys.size > 0
          ? new Set(snapshot.reboundNodeKeys)
          : undefined,
    ...(snapshot.origin !== undefined ? { origin: snapshot.origin } : {}),
    recreatedRoots:
      recreatedRoots && recreatedRoots.size > 0 ? recreatedRoots : undefined,
    replace: snapshot.reason === 'replace',
    selectionAfter,
    selectionAfterRoot: draftContext.caret.root,
    selectionBefore,
    selectionBeforeRoot: snapshot.selectionRoot,
    selectionChanged:
      !selectionPositionEquals(selectionBefore, selectionAfter) ||
      snapshot.selectionRoot !== draftContext.caret.root,
    sessionRecordsAfter: snapshot.sessionRecords,
    sessionRecordsBefore: snapshot.sessionRecordsBefore,
    tags: [...snapshot.tags],
  };
};

const isLocalAuthorSnapshot = (snapshot: TransactionSnapshot): boolean =>
  !snapshot.tags.has('collaboration') &&
  !snapshot.tags.has('historic') &&
  !snapshot.tags.has('history-restore') &&
  !snapshot.tags.has('history-skip') &&
  snapshot.annotations.get(branchInternalSync.key)?.value !== true &&
  snapshot.annotations.get(syncInternalConverge.key)?.value !== true &&
  !snapshot.annotations.has(historyReplayClaim.key) &&
  !snapshot.annotations.has('history.record');

const isLocalAuthorRecordTransaction = (
  snapshot: TransactionSnapshot,
  skipCorrections?: boolean
): boolean =>
  !skipCorrections &&
  !snapshot.skipCorrections &&
  isLocalAuthorSnapshot(snapshot) &&
  snapshot.annotations.get(documentReplacement.key)?.value !== true;

const MAX_RECORD_COMMIT_HOOK_ROUNDS = 64;

const runEditorRecordCommitHooks = (
  editor: Editor,
  snapshot: TransactionSnapshot,
  tx: EditorUpdateTransaction,
  skipCorrections?: boolean
) => {
  const store = getOwnerStore(editor);
  const hooks = store.recordCommitHooks;

  if (!hooks || hooks.size === 0) return;
  if (!isLocalAuthorRecordTransaction(snapshot, skipCorrections)) return;

  const committedRecords = snapshot.records;
  let roundBefore = committedRecords;
  let currentDraft = getValueRecords(snapshot.builder.value);

  if (roundBefore === currentDraft) return;

  for (let round = 0; round < MAX_RECORD_COMMIT_HOOK_ROUNDS; round += 1) {
    const roundStartDraft = currentDraft;

    for (const hook of [...hooks]) {
      hook({
        beforeRecords: roundBefore,
        committedRecords,
        draftRecords: roundStartDraft,
        editor,
        round,
        tx,
      });
    }

    const nextDraft = getValueRecords(snapshot.builder.value);

    if (nextDraft === roundStartDraft) return;
    roundBefore = roundStartDraft;
    currentDraft = nextDraft;
  }

  // Final cycle check pass so any still-oscillating hook raises its cycle error,
  // even when a plugin configured `maxIterations > MAX_RECORD_COMMIT_HOOK_ROUNDS`.
  for (const hook of [...hooks]) {
    hook({
      beforeRecords: roundBefore,
      committedRecords,
      draftRecords: currentDraft,
      editor,
      round: Number.POSITIVE_INFINITY,
      tx,
    });
  }

  if (getValueRecords(snapshot.builder.value) !== currentDraft) {
    throw new Error(
      `Record commit hooks failed to converge within ${MAX_RECORD_COMMIT_HOOK_ROUNDS} rounds (possible hook cycle).`
    );
  }
};

/** @internal */
export const withDraftMove = <T>(
  editor: Editor,
  move: DraftStepMove,
  run: () => T
): T => {
  const snapshot = getTransactionSnapshot(editor);
  const moved = () => withRenewalOff(editor, run);

  return snapshot ? snapshot.builder.withMove(move, moved) : moved();
};

/** @internal */
export const withDraftSource = <T>(
  editor: Editor,
  source: DraftStepSource,
  run: () => T
): T => {
  const snapshot = getTransactionSnapshot(editor);

  return snapshot ? snapshot.builder.withSource(source, run) : run();
};

type RecordingFrontier = Readonly<{
  selection: Selection;
  selectionRoot: string;
  checkpoint: DraftCheckpoint;
  value: EditorDocumentValue;
}>;

export const RECORDING_FRONTIERS = new WeakMap<
  TransactionSnapshot,
  RecordingFrontier
>();

export type RecordedDraft = NonNullable<ReturnType<EditorDocumentRecorder>>;

/** The draft commands wrote: `change` maps `before` to the builder's value. */
type PlainDraft = Readonly<{
  before: EditorDocumentValue;
  change: DocumentChange;
}>;

const nodeKind = (node: object) =>
  'children' in node ? (node as { type?: unknown }).type : null;

const KEYS_READ = new WeakMap<TransactionSnapshot, Set<NodeKey>>();

export const noteKeyRead = (editor: Editor, key: NodeKey) => {
  for (const { snapshot } of peekOwnerStore(editor)?.draft.specContexts ?? []) {
    const read = KEYS_READ.get(snapshot);

    if (read) read.add(key);
    else KEYS_READ.set(snapshot, new Set([key]));
  }
};

export const keysReadIn = (snapshot: TransactionSnapshot) =>
  KEYS_READ.get(snapshot) ?? new Set<NodeKey>();

/**
 * Binds each node the plain draft inserted to its draft key in the recorded
 * draft, where the recorder kept that node's open token, so a key read while
 * commands ran names the same node after the recorder rewrites the draft. A key
 * the draft took over from a node it removed stays with the stored node, which
 * the recorder may keep, struck.
 */
export const carryDraftNodeKeys = (
  editor: Editor,
  snapshot: TransactionSnapshot,
  recorded: RecordedDraft,
  plain: PlainDraft,
  only?: ReadonlySet<NodeKey>,
  targetOverlay?: SpecNodeKeyOverlay | null
) => {
  const { indexedAfter, mapPosition } = recorded;

  if (!indexedAfter || !mapPosition || only?.size === 0) return;
  const written = snapshot.builder.value as EditorDocumentValue;
  const carried: Array<
    Readonly<{ key: NodeKey; node: object; position: number; root: string }>
  > = [];
  const removed: Array<Readonly<{ from: number; root: string; to: number }>> =
    [];

  for (const [root, rootChange] of getInternalDocumentChangeEntries(
    plain.change
  )) {
    const after = valueRootIndex(written, root);
    let draft: SnapshotIndex | null = null;

    rootChange.iterChangedRanges((fromA, toA, from, to) => {
      if (fromA < toA) removed.push({ from: fromA, root, to: toA });
      for (const entry of after.nodeRangesTouching(from, to)) {
        if (entry.from < from || entry.from >= to) continue;
        draft ??= getTransactionRunnerHost().retainTransactionSnapshotIndex(
          editor,
          snapshot,
          root
        );
        const key = draft.keyAt(entry.path);

        if (key && (!only || only.has(key))) {
          carried.push({
            key,
            node: after.node(entry.path),
            position: entry.from,
            root,
          });
        }
      }
    });
  }
  if (carried.length === 0) return;

  const stored = new Set<NodeKey>();
  const removedLane = getReadProjectionLane(editor);

  for (const { from, root, to } of removed) {
    const before = valueRootIndex(plain.before, root);

    for (const entry of before.nodeRangesTouching(from, to)) {
      const key =
        entry.from >= from && entry.from < to
          ? getNodeKeyForNode(before.node(entry.path), editor, removedLane)
          : null;

      if (key) stored.add(key);
    }
  }

  const bindCarried = () => {
    for (const { key, node, position, root } of carried) {
      if (stored.has(key)) continue;
      const target = indexedAfter.get(root);
      const at = mapPosition(root, position, 1);

      if (!target || mapPosition(root, position + 1, -1) !== at + 1) continue;
      const entry = target.nodeStartingAt(at);
      const recordedNode = entry?.from === at ? target.node(entry.path) : null;

      if (
        recordedNode &&
        nodeKind(recordedNode) === nodeKind(node) &&
        !getNodeKeyForNode(recordedNode, editor)
      ) {
        setNodeKey(recordedNode, editor, key);
      }
    }
  };

  if (targetOverlay !== undefined) {
    withSpecNodeKeyOverlay(
      getEditorRuntimeOwner(editor),
      targetOverlay,
      bindCarried
    );
  } else {
    bindCarried();
  }
};

const settleBeforeRecordingFrontier = (
  editor: Editor,
  snapshot: TransactionSnapshot
) => {
  const constructed = snapshot.builder.finalize();

  if (constructed) {
    applyTransactionSpecDocumentChangeStep(editor, constructed, {
      notifyTransactionListeners: false,
      selectionMapping: 'representation',
    });
  }
  dropOrphanedRoots(editor, { notifyTransactionListeners: false });
};

export const commitRecordedDraft = (
  editor: Editor,
  context: TransactionSpecContext,
  recorded: RecordedDraft,
  selectionRoot: string,
  {
    carried,
    writtenLanding,
    plain,
    plainSteps,
    storedToWritten,
    typed,
  }: Readonly<{
    /** The draft's placements, with its bookmarks in recorded coordinates. */
    carried?: CarriedCarets | null;
    writtenLanding?: Readonly<{
      root: string;
      spans: readonly DraftSpan[];
    }> | null;
    plain?: PlainDraft;
    plainSteps?: Readonly<{
      steps: readonly DraftStep[];
      toStored?: PositionMap;
    }>;
    storedToWritten?: PositionMap;
    typed: EditorMarks | null;
  }>
) => {
  const { snapshot } = context;
  const frontier = RECORDING_FRONTIERS.get(snapshot);
  const { mapPosition } = recorded;
  const plainBuilder = snapshot.builder;
  const { change } = recorded;
  const plainToRecorded: PositionMap | null = mapPosition
    ? (root, position, assoc) => {
        const written = storedToWritten
          ? storedToWritten(root, position, assoc)
          : position;

        return written === null ? null : mapPosition(root, written, assoc);
      }
    : null;
  const recordedRuns =
    mapPosition && plainSteps
      ? recordedCarriedRuns(plainSteps.steps, mapPosition, plainSteps.toStored)
      : [];

  if (plain) carryDraftNodeKeys(editor, snapshot, recorded, plain);

  const base = getChangeValue(
    snapshot.roots,
    snapshot.records
  ) as EditorDocumentValue;
  const inFrame = storedToWritten !== undefined;
  const hasScopedListeners = hasScopedAnchorListeners(editor);
  const anchorChange =
    inFrame || !hasScopedListeners ? undefined : recorded.anchorChange;
  const preserveScopeForRewrite = !anchorChange && hasScopedListeners;
  const preservedBeforeDraft = preserveScopeForRewrite
    ? getAnchorStateValue(editor)
    : undefined;
  const draftAtBase = snapshot.builder.change.empty && !frontier;
  const preservedAtBase =
    preserveScopeForRewrite && (preservedBeforeDraft === base || draftAtBase);

  if (anchorChange) {
    const written = snapshot.builder.value;

    notifyAnchorChanges(
      editor,
      anchorChange((root) =>
        DocumentIndex.fromLazyValue(
          readDocumentRootChildren(written, root) ?? []
        )
      ),
      recorded.indexedAfter,
      { runtimePaths: false }
    );
  } else if (!preserveScopeForRewrite) {
    context.exitAnchorScope();
    context.exitAnchorScope = enterAnchorScope(editor, base);
  }
  for (const restore of snapshot.runtimeIndexRollbacks.values()) restore();
  snapshot.runtimeIndexRollbacks.clear();
  snapshot.rootIndexes = new Map();
  snapshot.deletedRoots.clear();
  snapshot.discardedNodeKeys.clear();
  const previousBuilder = snapshot.builder;

  snapshot.builder = createEditorDocumentChangeBuilder(
    editor,
    getChangeValue(snapshot.roots, snapshot.records),
    {
      allowUnknownRecords: () =>
        snapshot.tags.has('collaboration') && !snapshot.tags.has('sync-admit'),
      ...(snapshot.builderValidation
        ? { validation: snapshot.builderValidation }
        : {}),
    }
  );
  context.caret = {
    ...context.baseCaret,
    root: snapshot.selectionRoot,
    selection: null,
  };
  const checkpoint = frontier?.checkpoint;
  const resumes = checkpoint !== undefined && checkpoint.steps.length > 0;

  if (!resumes && change.empty) {
    if (checkpoint !== undefined) {
      snapshot.builder.restoreChangeRevision(checkpoint.changeRevision);
    } else if (previousBuilder.change.empty) {
      snapshot.builder.restoreChangeRevision(previousBuilder.changeRevision);
    }
  }
  if (plainSteps && plainSteps.steps.length > 0 && !recorded.facts) {
    snapshot.publishesUnknownFacts = true;
  }
  const applyRecorded = () => {
    const resumed = resumes ? snapshot.builder.resume(checkpoint) : null;

    if (resumed) {
      applyTransactionSpecDocumentChangeStep(editor, resumed, {
        notifyTransactionListeners: false,
      });
    }
    if (change.empty) return;
    applyTransactionSpecDocumentChangeStep(
      editor,
      snapshot.builder.apply(change, {
        ...(recorded.facts ? { facts: recorded.facts } : {}),
        ...(recorded.indexedAfter
          ? { indexedAfter: recorded.indexedAfter }
          : {}),
        ...(recordedRuns.length > 0 ? { carried: recordedRuns } : {}),
      }),
      { notifyTransactionListeners: false }
    );
  };

  if (anchorChange) {
    rebuildUnderAnchors(editor, base, applyRecorded);
  } else if (preserveScopeForRewrite && !preservedAtBase) {
    const exitScratch = enterAnchorScope(editor, base);

    try {
      applyRecorded();
    } finally {
      exitScratch();
    }
    if (
      preservedBeforeDraft &&
      preservedBeforeDraft !== snapshot.builder.value
    ) {
      const fallbackChange = DocumentChange.between(
        preservedBeforeDraft,
        snapshot.builder.value
      );

      if (!fallbackChange.empty) {
        notifyAnchorChanges(editor, fallbackChange, undefined, {
          runtimePaths: false,
        });
      }
    }
  } else {
    applyRecorded();
  }
  snapshot.builder.beginSpan();
  moveDraftTracks(snapshot, plainBuilder, snapshot.builder, plainToRecorded);
  const landedSpans =
    writtenLanding &&
    mapPosition &&
    mapSpans(writtenLanding.root, writtenLanding.spans, mapPosition);

  if (writtenLanding && landedSpans) {
    context.lastSpecLanding = trackDraftSpans(
      snapshot,
      snapshot.builder,
      writtenLanding.root,
      landedSpans
    );
  }
  context.caret = {
    ...context.caret,
    ...carryCaret(getSetSite(editor), context.caret, {
      root: selectionRoot,
      selection: cloneValue(recorded.selection),
    }),
  };
  if (carried) context.caret = landCarets(editor, context.caret, carried);
  if (snapshot.implicitTargetResolved) {
    snapshot.implicitTarget = cloneValue(recorded.selection);
  }
  if (resumes || !change.empty) settleBeforeRecordingFrontier(editor, snapshot);
  if (!frontier && recorded.deleteGrouping) {
    snapshot.groupingIntent = Object.freeze({
      ...recorded.deleteGrouping,
      kind: 'recorded-delete',
    });
  } else if (snapshot.groupingIntent?.kind === 'recorded-delete') {
    snapshot.groupingIntent = undefined;
  }
  RECORDING_FRONTIERS.set(snapshot, {
    selection: context.caret.selection,
    selectionRoot: context.caret.root,
    checkpoint: snapshot.builder.checkpoint(),
    value: snapshot.builder.value as EditorDocumentValue,
  });
  setTypedMarks(editor, typed);
};

export const advanceRecordingFrontier = (editor: Editor) => {
  const context = getTransactionSpecContext(editor);
  const snapshot = context?.snapshot;

  if (!context || !snapshot) return undefined;

  const checkpoint = snapshot.builder.checkpoint();

  RECORDING_FRONTIERS.set(snapshot, {
    checkpoint,
    selection: context.caret.selection,
    selectionRoot: context.caret.root,
    value: snapshot.builder.value as EditorDocumentValue,
  });

  return checkpoint;
};

export const currentRecordingFrontierCheckpoint = (editor: Editor) => {
  const snapshot = getTransactionSnapshot(editor);

  return snapshot ? RECORDING_FRONTIERS.get(snapshot)?.checkpoint : undefined;
};

export const getActiveDraftChange = (editor: Editor): DocumentChange | null =>
  getTransactionSnapshot(editor)?.builder.change ?? null;

export const hasEditorAdmissionChecks = (editor: Editor): boolean =>
  (peekOwnerStore(getEditorRuntimeOwner(editor))?.admissionChecks?.size ?? 0) >
  0;

export const hasPriorDraftActivity = (editor: Editor): boolean => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot) return false;

  return (
    RECORDING_FRONTIERS.has(snapshot) ||
    snapshot.builder.stepsSince(undefined).length > 0 ||
    !snapshot.activeChange.change.empty
  );
};

export const hasUnrecordedDraftSteps = (editor: Editor): boolean => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot) return false;

  const frontier = RECORDING_FRONTIERS.get(snapshot);

  return snapshot.builder.stepsSince(frontier?.checkpoint).length > 0;
};

export const recorderBookmarks = (carried: CarriedCarets | null) =>
  (carried?.moved ?? []).map(({ root, selection }) => ({ root, selection }));

export const recordedCarets = (
  carried: CarriedCarets | null,
  recorded: RecordedDraft
): CarriedCarets | null => {
  const converted = recorded.bookmarks;

  if (!carried || !converted) return carried;

  return {
    ...carried,
    moved: carried.moved.map((moved, index) => ({
      ...moved,
      selection: converted[index] ?? null,
    })),
  };
};

const composeDraftSteps = (
  steps: readonly DraftStep[],
  from: JsonEditorValue
) =>
  steps.reduce<DocumentChange>(
    (change, step) => change.compose(step.change, from),
    DocumentChange.empty
  );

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

export const runEditorDocumentRecorder = (editor: Editor) => {
  const context = getTransactionSpecContext(editor);
  const snapshot = context?.snapshot;

  if (!context || !snapshot) return;

  const frontier = RECORDING_FRONTIERS.get(snapshot);
  const steps = snapshot.builder.stepsSince(frontier?.checkpoint);

  if (frontier && steps.length === 0) return;
  runEditorDraftGuards(
    editor,
    'plain',
    snapshot.builder.value as EditorDocumentValue
  );

  const recorder = getEditorDocumentRecorder(editor);

  if (!recorder) {
    if (activeProposeOnly(editor) && !snapshot.activeChange.change.empty) {
      refuseWritePolicy('authored-recorder');
    }
    return;
  }
  if (snapshot.activeChange.change.empty) {
    if (steps.length > 0) snapshot.publishesUnknownFacts = true;
    return;
  }

  const selectionRoot = context.caret.root;
  const carried = carryCarets(editor, context.baseCaret, context.caret);
  const plain: PlainDraft = {
    before:
      frontier?.value ??
      (getChangeValue(snapshot.roots, snapshot.records) as EditorDocumentValue),
    change: frontier
      ? composeDraftSteps(steps, frontier.value)
      : snapshot.activeChange.change,
  };
  const recorded = recorder({
    after: snapshot.builder.value as EditorDocumentValue,
    before: plain.before,
    bookmarks: recorderBookmarks(carried),
    change: plain.change,
    selection: context.caret.selection,
    selectionBefore: frontier ? frontier.selection : snapshot.selection,
    selectionBeforeRoot: frontier?.selectionRoot ?? snapshot.selectionRoot,
    selectionRoot,
    steps,
    tags: getActiveEditorUpdateTags(editor),
    update: context.id,
  });

  if (!recorded) return;
  commitRecordedDraft(editor, context, recorded, selectionRoot, {
    carried: recordedCarets(carried, recorded),
    plain,
    plainSteps: { steps },
    typed: getTypedMarks(editor),
  });
};

const runEditorCommitChecks = (
  checks: readonly EditorAdmissionCheck[],
  guards: readonly EditorTransactionGuard[],
  payload: Readonly<{
    after: EditorDocumentValue;
    before: EditorDocumentValue;
    change: DocumentChange;
    commit: EditorCommit;
    effects: readonly EditorEffect[];
    replace: boolean;
    schema: EditorSchemaIdentity;
  }>,
  ignoreRefusals: boolean
) => {
  const publications: Array<() => void> = [];
  const run = (
    fn: (arg: typeof payload) => (() => void) | void,
    collect: boolean
  ) => {
    try {
      const publish = fn(payload);
      if (collect && publish) publications.push(publish);
    } catch (error) {
      if (!ignoreRefusals || !(error instanceof EditorRefusalError)) {
        throw error;
      }
    }
  };

  for (const check of checks) run(check, false);
  for (const guard of guards) run(guard, true);
  return publications;
};

export const enterEditorRead = (editor: Editor) => {
  const store = getOwnerStore(editor);
  const depth = store.readDepth;

  store.readDepth = depth + 1;

  return () => {
    store.readDepth = depth;
    if (depth === 0) {
      drainAfterOpenDrafts(store.owner);
    }
  };
};

const incrementEditorTransactionDepth = (editor: Editor, depth: number) => {
  const owner = getEditorRuntimeOwner(editor);
  const context = getTransactionSpecContext(owner);

  if (context) {
    context.depth = depth + 1;
    return;
  }

  getOwnerStore(owner).draft.depth = depth + 1;
};

const decrementEditorTransactionDepth = (editor: Editor) => {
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

const assertCanStartEditorWrite = (
  editor: Editor,
  authority?: TransactionAuthority
) => {
  const owner = getEditorRuntimeOwner(editor);

  assertEditorNotDestroyed(owner);
  assertPluginPublicationInactive(owner);

  if (isInTransaction(owner)) {
    return;
  }

  if (getEditorReadDepth(owner) > 0) {
    throw new Error('editor writes cannot be started inside editor.read');
  }
  assertNoDocumentViewRead(owner);
  if (getActiveScopeFrame(owner).readProjection !== undefined) {
    throw new Error(
      'editor writes cannot be started while an editor view projection is active'
    );
  }

  if (!authority) {
    throw new Error('editor writes must run inside editor.update');
  }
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

const setVersion = (editor: Editor, version: number) => {
  setSnapshotVersion(editor, version);
  clearSnapshotCache(editor);
};

export const withUpdateTagContext = <T>(
  editor: Editor,
  tags: readonly EditorUpdateTag[],
  fn: () => T
) => {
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

const hasTransactionNetChanges = (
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
export const assertRootPlaced = (
  editor: Editor,
  { reservedRoots, roots }: TransactionSnapshot,
  root: string
) => {
  if (reservedRoots.has(root) && !Object.hasOwn(roots, root)) {
    throw unplacedIn(editor, `root "${root}"`);
  }
};

export const VIEW_ROOT_CHILDREN_OVERRIDE_DEPTH = new WeakMap<Editor, number>();

export const nodeAtPath = (
  children: NodeList<Descendant> | undefined,
  path: Path
): Descendant | undefined => {
  let node: Descendant | undefined;
  let nodes = children;

  for (const index of path) {
    node = nodes && childAtPathIndex(nodes, index);
    nodes = node && ElementApi.isElement(node) ? node.children : undefined;
  }

  return node;
};

export const readEditorStored = <T>(editor: Editor, fn: () => T): T => {
  const owner = getEditorRuntimeOwner(editor);
  const exitRead = enterEditorRead(owner);
  const restoreDraft =
    (peekOwnerStore(owner)?.draft.specDraftReadDepth ?? 0) === 0
      ? suspendTransactionSpecDraft(owner)
      : () => {};

  try {
    return fn();
  } finally {
    restoreDraft();
    exitRead();
  }
};

export const readEditor = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
  T = unknown,
>(
  editor: Editor<V, TPlugins>,
  fn: (state: EditorStateView<V, TPlugins>) => T
): T => {
  const owner = getEditorRuntimeOwner(editor);
  const exitRead = enterEditorRead(owner);
  const restoreDraft =
    (peekOwnerStore(owner)?.draft.specDraftReadDepth ?? 0) === 0
      ? suspendTransactionSpecDraft(owner)
      : () => {};

  try {
    const run = () =>
      getTransactionRunnerHost().withActiveReadViewScope(
        editor,
        undefined,
        () =>
          withEditorDocumentProjection(editor, undefined, () =>
            withAuthoredViewRead(editor, editor, () =>
              fn(getTransactionRunnerHost().getStateView(editor))
            )
          )
      );

    return isTelemetryActive() ? runWithTelemetryHostScope(owner, run) : run();
  } finally {
    restoreDraft();
    exitRead();
  }
};

export const updateEditor = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
  R = void,
>(
  editor: Editor<V, TPlugins>,
  fn: (
    transaction: EditorUpdateTransaction<V, TPlugins>,
    context: EditorUpdateContext<Editor<V, TPlugins>>
  ) => R,
  options: InternalEditorUpdateOptions = {}
): R | undefined => {
  const owner = getEditorRuntimeOwner(editor);

  assertEditorNotDestroyed(owner);
  if (isInTransaction(owner)) {
    throw new Error('editor.update cannot be nested inside another update');
  }
  assertPluginPublicationInactive(owner);
  if ((peekOwnerStore(owner)?.draft.specContexts.length ?? 0) > 0) {
    throw new Error('editor.update cannot be nested inside another update');
  }

  if (getEditorReadDepth(owner) > 0) {
    throw new Error(
      'editor.update cannot be started inside editor.read outside an active update'
    );
  }
  assertNoDocumentViewRead(owner);
  if (getActiveScopeFrame(owner).readProjection !== undefined) {
    throw new Error(
      'editor.update cannot be started while an editor view projection is active'
    );
  }

  const tags = options.tags ?? [];
  const root = getActiveUpdateRoot(editor);
  const run = () =>
    runEditorTransaction(
      editor,
      () =>
        fn(
          getTransactionRunnerHost().getUpdateView(editor),
          getTransactionRunnerHost().getUpdateContext(editor)
        ),
      {
        author: options.author,
        authority: 'update',
        ignoreGuardRefusals: options.ignoreGuardRefusals,
        onAdmission: options.onAdmission,
        onRefusal: options.onRefusal,
        origin: options.origin,
        outcome: options.outcome,
        placement: options.placement,
        skipCorrections: options.skipCorrections,
        speculative: options.speculative,
      }
    );

  return withUpdateTagContext(editor, tags, () =>
    root
      ? withEditorUpdateRoot(editor, root, () =>
          withEditorUpdateRootChildren(editor, root, run)
        )
      : run()
  );
};

/** @internal */
export const runTrustedUpdate = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>,
  fn: (
    transaction: EditorUpdateTransaction<V, TPlugins>,
    context: EditorUpdateContext<Editor<V, TPlugins>>
  ) => void,
  options: Pick<InternalEditorUpdateOptions, 'onAdmission' | 'tags'> = {}
): Readonly<{ admission: AdmittedRepair | null }> => {
  const owner = getEditorRuntimeOwner(editor) as Editor<V, TPlugins>;
  const snapshot = getTransactionSnapshot(owner);

  if (snapshot) {
    snapshot.skipCorrections = true;
    applyEditorUpdateTags(snapshot.tags, options.tags ?? []);
    fn(
      getTransactionRunnerHost().getUpdateView(owner),
      getTransactionRunnerHost().getUpdateContext(owner)
    );
    return { admission: null };
  }

  let admission: AdmittedRepair | null = null;

  getEditorRuntime(owner).update(
    (transaction, context) => {
      fn(transaction as EditorUpdateTransaction<V, TPlugins>, context);
    },
    {
      ...options,
      onAdmission: (admitted) => {
        admission = admitted;
        options.onAdmission?.(admitted);
      },
      skipCorrections: true,
    }
  );

  return { admission };
};

export const withEditorRootChildren = <T>(
  editor: Editor,
  root: string,
  fn: () => T
): T => {
  const restoreRootChildren = enterEditorRootChildren(editor, root);

  if (!restoreRootChildren) {
    return fn();
  }

  try {
    return fn();
  } finally {
    restoreRootChildren();
  }
};

export const withEditorRootChildrenGenerator = <T>(
  editor: Editor,
  root: string | null | undefined,
  create: () => Iterable<T>
): Generator<T, void, undefined> =>
  (function* editorRootChildrenGenerator() {
    const createIterator = () => {
      const restoreRootChildren = enterEditorRootChildren(editor, root);

      try {
        return create()[Symbol.iterator]();
      } finally {
        restoreRootChildren?.();
      }
    };
    const iterator = createIterator();
    let done = false;

    try {
      while (true) {
        const restoreRootChildren = enterEditorRootChildren(editor, root);
        let result: IteratorResult<T>;

        try {
          result = iterator.next();
        } finally {
          restoreRootChildren?.();
        }

        if (result.done) {
          done = true;
          return;
        }

        yield result.value;
      }
    } finally {
      if (!done) {
        const restoreRootChildren = enterEditorRootChildren(editor, root);

        try {
          iterator.return?.();
        } finally {
          restoreRootChildren?.();
        }
      }
    }
  })();

const enterEditorRootChildren = (
  editor: Editor,
  root: string | null | undefined
): (() => void) | undefined => {
  const targetRoot = root ?? MAIN_ROOT_KEY;
  const context = getTransactionSpecContext(editor);

  if (context) {
    if (
      context.currentChildrenRoot === targetRoot &&
      (context.activeChildrenRoot === undefined ||
        context.activeChildrenRoot === targetRoot)
    ) {
      return undefined;
    }

    const previousRoot = context.currentChildrenRoot;
    const previousActiveRoot = context.activeChildrenRoot;

    context.currentChildrenRoot = targetRoot;
    context.activeChildrenRoot = targetRoot;

    return () => {
      context.currentChildrenRoot = previousRoot;
      context.activeChildrenRoot = previousActiveRoot;
    };
  }

  const owner = getEditorRuntimeOwner(editor);

  if (getActiveScopeFrame(owner).readProjection !== undefined) {
    return pushActiveScopeFrame(owner, { readProjectionRoot: targetRoot });
  }

  const previousRoot = getCurrentChildrenRoot(owner);
  const previousChildren =
    getTransactionRunnerHost().getStoredChildrenSource(owner);
  const previousRoots =
    getTransactionRunnerHost().getEditorDocumentRoots(owner);
  const enterViewOverride = () => {
    if (editor === owner) return () => {};
    const depth = VIEW_ROOT_CHILDREN_OVERRIDE_DEPTH.get(editor) ?? 0;

    VIEW_ROOT_CHILDREN_OVERRIDE_DEPTH.set(editor, depth + 1);

    return () => {
      if (depth === 0) VIEW_ROOT_CHILDREN_OVERRIDE_DEPTH.delete(editor);
      else VIEW_ROOT_CHILDREN_OVERRIDE_DEPTH.set(editor, depth);
    };
  };

  if (
    previousRoot === targetRoot &&
    Object.hasOwn(previousRoots, previousRoot) &&
    rootSourceOf(previousRoots, previousRoot) === previousChildren
  ) {
    if (editor === owner) return undefined;

    const restoreViewOverride = enterViewOverride();
    const restoreScope =
      getActiveScopeFrame(owner).activeChildrenRoot !== targetRoot
        ? pushActiveScopeFrame(owner, { activeChildrenRoot: targetRoot })
        : undefined;

    return () => {
      restoreScope?.();
      restoreViewOverride();
    };
  }

  const hadTargetRoot = Object.hasOwn(previousRoots, targetRoot);
  const store = getOwnerStore(owner);

  store.roots = previousRoots;
  store.children = rootSourceOf(previousRoots, targetRoot);
  store.currentChildrenRoot = targetRoot;
  const restoreViewOverride = enterViewOverride();
  const restoreScope = pushActiveScopeFrame(owner, {
    activeChildrenRoot: targetRoot,
  });

  return () => {
    const currentRoots = store.roots ?? previousRoots;
    const nextRoots =
      hadTargetRoot || Object.hasOwn(currentRoots, targetRoot)
        ? getTransactionRunnerHost().getEditorDocumentRoots(owner)
        : previousRoots;
    store.children = rootSourceOf(nextRoots, previousRoot);
    store.roots = nextRoots;
    store.currentChildrenRoot = previousRoot;
    restoreScope();
    restoreViewOverride();
  };
};

export const withEditorUpdateRootChildren = <T>(
  editor: Editor,
  root: string | null | undefined,
  fn: () => T
): T => {
  const restoreRootChildren = enterEditorRootChildren(editor, root);

  if (!restoreRootChildren) {
    return fn();
  }

  try {
    return fn();
  } finally {
    restoreRootChildren();
  }
};

export const withEditorUpdateRootScope = <T>(
  editor: Editor,
  root: string | null | undefined,
  fn: () => T
): T => {
  const targetRoot = root ?? MAIN_ROOT_KEY;

  return withEditorUpdateRoot(editor, targetRoot, () =>
    withEditorUpdateRootChildren(editor, targetRoot, fn)
  );
};

/** @internal */
export const repairEditorValue = (editor: Editor) => {
  const roots = Object.keys(
    getTransactionRunnerHost().getEditorDocumentRoots(editor)
  ).sort((left, right) =>
    left === MAIN_ROOT_KEY
      ? -1
      : right === MAIN_ROOT_KEY
        ? 1
        : left.localeCompare(right)
  );

  for (const root of roots) {
    withEditorUpdateRoot(editor, root, () => {
      withEditorUpdateRootChildren(editor, root, () => {
        const children = getTransactionRunnerHost().getChildren(editor);
        const canonical = canonicalizeRootChildren(
          editor,
          children,
          null,
          root
        );

        if (canonical !== children) {
          setChildren(editor, [...canonical]);
        }

        correctDocument(editor, {
          force: true,
        });
      });
    });
  }
};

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

/**
 * Reads the owner's document, because a view's own document outside an update
 * holds only its root, where no set's owner is found.
 *
 * @internal
 */
export const getSetSite = (editor: Editor): SetSite => {
  const owner = getEditorRuntimeOwner(editor);

  return {
    rootChildren: (root) =>
      getTransactionRunnerHost().getEditorRootChildren(owner, root),
    get schema() {
      return getEditorSchema(owner);
    },
    value: () => getEditorDocumentValue(owner),
  };
};

/** @internal */
export const carryCurrentCaret = (
  editor: Editor,
  previous: SettledCaret,
  write: Readonly<{ root: string; selection: Selection }>
): SettledCaret => carryCaret(getSetSite(editor), previous, write);

const DRAFT_TYPED_MARKS = new WeakMap<
  TransactionSpecContext,
  TypedMarks | null
>();

const SPEC_TYPED_MARKS = new WeakMap<TransactionSpec, TypedMarks | null>();

/**
 * Runs keyboard motion: each selection write inside `run` keeps the member
 * of a set root that the previous selection held, so an arrow, a word move,
 * Home or End never carries a caret into the next member.
 */
export const asSelectionMotion = <T>(editor: Editor, run: () => T): T => {
  const store = getOwnerStore(editor);

  if (store.draft.movingSelection) return run();
  store.draft.movingSelection = true;
  try {
    return run();
  } finally {
    store.draft.movingSelection = false;
  }
};

const normalizeDraftCaretSelection = (
  selection: SettledCaret['selection'],
  root: string
): SettledCaret['selection'] =>
  selection && !SelectionApi.isText(selection)
    ? normalizeSelectionRoot(selection, root)
    : selection;

export const storeCaret = (editor: Editor, caret: SettledCaret) => {
  const context = getTransactionSpecContext(editor);
  const { root, session, inSetRoot } = caret;
  const selection = normalizeDraftCaretSelection(caret.selection, root);

  if (context) {
    context.caret = { ...context.caret, root, selection, session, inSetRoot };
  } else {
    setSelectionStateCaret(editor, { root, selection, session, inSetRoot });
  }
};

const setEditorSelection = (
  editor: Editor,
  selection: Selection,
  root: string
) => {
  const owner = getEditorRuntimeOwner(editor);
  const context = getTransactionSpecContext(editor);
  const typed = readTypedRecord(owner);

  if (
    typed &&
    !(
      SelectionApi.isText(selection) &&
      RangeApi.isCollapsed(selection) &&
      root === typed.root &&
      samePlace(selection.anchor, typed)
    )
  ) {
    writeTypedRecord(owner, null);
  }

  storeCaret(
    editor,
    settleCaret(
      getSetSite(editor),
      context ? context.caret : getSelectionStateCaret(owner),
      { root, selection: cloneValue(selection) },
      peekOwnerStore(owner)?.draft.movingSelection ? 'move' : 'place'
    )
  );
};

export const getCurrentMarks = (editor: Editor): EditorMarks | null => {
  const selection = getCurrentSelection(editor);

  return SelectionApi.isText(selection) && RangeApi.isCollapsed(selection)
    ? (cloneValue(selection.marks) ?? null)
    : null;
};

export const setCurrentMarks = (editor: Editor, marks: EditorMarks | null) => {
  const owner = getEditorRuntimeOwner(editor);
  const selection = getCurrentSelection(owner);

  if (!SelectionApi.isText(selection) || !RangeApi.isCollapsed(selection)) {
    if (marks === null) return;

    throw new Error(
      'Pending insertion marks require a collapsed text selection.'
    );
  }

  const { marks: _marks, ...selectionWithoutMarks } = selection;
  const nextSelection = marks
    ? { ...selectionWithoutMarks, marks: cloneValue(marks) }
    : selectionWithoutMarks;

  if (SelectionApi.equals(selection, nextSelection)) return;

  const context = getTransactionSpecContext(owner);

  // Marks belong to the caret where it is, so changing them places nothing.
  if (context) context.selectionWritten = true;
  setCurrentSelection(owner, nextSelection, getCurrentSelectionRoot(owner));
  syncImplicitTargetToCurrentSelection(owner);
};

const readTypedRecord = (owner: Editor) => {
  const store = peekOwnerStore(owner);
  const draft = store?.draft.specContexts.findLast((context) =>
    DRAFT_TYPED_MARKS.has(context)
  );

  return draft ? DRAFT_TYPED_MARKS.get(draft) : store?.typedMarks;
};

const writeTypedRecord = (owner: Editor, typed: TypedMarks | null) => {
  const context = getTransactionSpecContext(owner);

  if (context) DRAFT_TYPED_MARKS.set(context, typed);
  else if (typed) getOwnerStore(owner).typedMarks = typed;
  else {
    const store = peekOwnerStore(owner);

    if (store) store.typedMarks = undefined;
  }
};

export const samePlace = (
  point: Pick<Point, 'offset' | 'path'>,
  another: Pick<Point, 'offset' | 'path'>
) =>
  point.offset === another.offset && PathApi.equals(point.path, another.path);

const readCaretText = (editor: Editor, root: string, path: Path) => {
  const owner = getEditorRuntimeOwner(editor);

  return withEditorRootChildren(owner, root, () =>
    NodeApi.has(owner, path) ? NodeApi.get(owner, path) : null
  );
};

const sameText = (text: PliteNode | null, another: PliteNode | null) =>
  TextApi.isText(text) &&
  TextApi.isText(another) &&
  TextApi.equals(text, another);

export const setTypedMarks = (editor: Editor, marks: EditorMarks | null) => {
  const owner = getEditorRuntimeOwner(editor);
  const selection = getCurrentSelection(editor);

  if (
    !marks ||
    !SelectionApi.isText(selection) ||
    !RangeApi.isCollapsed(selection)
  ) {
    writeTypedRecord(owner, null);
    return;
  }

  const root = SelectionApi.root(selection) ?? getCurrentSelectionRoot(editor);
  const { offset, path } = selection.anchor;

  writeTypedRecord(owner, {
    marks: cloneValue(marks),
    offset,
    path,
    root,
    text: readCaretText(editor, root, path),
  });
};

export const getTypedMarks = (editor: Editor): EditorMarks | null => {
  const typed = readTypedRecord(getEditorRuntimeOwner(editor));

  if (!typed) return null;

  const selection = getCurrentSelection(editor);

  return SelectionApi.isText(selection) &&
    RangeApi.isCollapsed(selection) &&
    (SelectionApi.root(selection) ?? getCurrentSelectionRoot(editor)) ===
      typed.root &&
    samePlace(selection.anchor, typed) &&
    sameText(readCaretText(editor, typed.root, typed.path), typed.text)
    ? cloneValue(typed.marks)
    : null;
};

export const getRestorableMarks = (editor: Editor): EditorMarks | null => {
  const owner = getEditorRuntimeOwner(editor);

  return (
    getCurrentMarks(owner) ??
    (getTypedMarks(owner)
      ? null
      : getTransactionRunnerHost().getSelectionMarks(owner))
  );
};

export const keepSpecTypedMarks = (
  context: TransactionSpecContext,
  spec: TransactionSpec
) => {
  const typed = DRAFT_TYPED_MARKS.get(context);

  if (typed !== undefined) SPEC_TYPED_MARKS.set(spec, typed);
};

export const landSpecTypedMarks = (editor: Editor, spec: TransactionSpec) => {
  const typed = SPEC_TYPED_MARKS.get(spec);

  if (typed !== undefined) {
    writeTypedRecord(getEditorRuntimeOwner(editor), typed);
  }
};

const publishTypedMarks = (editor: Editor, context: TransactionSpecContext) => {
  const owner = getEditorRuntimeOwner(editor);
  const typed = DRAFT_TYPED_MARKS.get(context);

  if (typed !== undefined) writeTypedRecord(owner, typed);
  const store = peekOwnerStore(owner);

  if (
    store?.typedMarks !== undefined &&
    !getTransactionSpecContext(owner) &&
    !getTypedMarks(owner)
  ) {
    store.typedMarks = undefined;
  }
};

const readCurrentSelection = (editor: Editor): SettledSelection => {
  const owner = getEditorRuntimeOwner(editor);
  const context = getTransactionSpecContext(owner);
  const scope = getActiveScopeFrame(owner);

  const readRoot = scope.viewReadRoot;
  if (readRoot !== undefined && readRoot !== getCurrentSelectionRoot(owner)) {
    return null;
  }
  const frame = scope.readSelection;

  // A lens frame maps the draft caret into the lens's own paths, which its
  // node reads use, so it wins over the canonical draft caret.
  if (context && !(scope.lensProjection && frame)) {
    return context.caret.selection;
  }

  return frame
    ? settleShown(getSetSite(owner), frame.root, frame.selection())
    : getSelectionStateCaret(owner).selection;
};

export const withActiveSchemaReadScope = <T>(
  editor: Editor,
  fn: () => T
): T => {
  const owner = getEditorRuntimeOwner(editor);
  const activeReadView = getTransactionSpecContext(owner)
    ? undefined
    : getActiveScopeFrame(owner).activeReadViewWrapper;

  return activeReadView ? activeReadView(fn) : fn();
};

export const getActiveSchemaDefaultRoot = (editor: Editor): RootKey => {
  const owner = getEditorRuntimeOwner(editor);

  return (
    getEditorChildrenRoot(owner) ?? getActiveUpdateRoot(owner) ?? MAIN_ROOT_KEY
  );
};

export const getCurrentSelection = (editor: Editor): SettledSelection =>
  cloneValue(readCurrentSelection(editor));

export const getCurrentSelectionRoot = (editor: Editor): string => {
  const owner = getEditorRuntimeOwner(editor);
  const scope = getActiveScopeFrame(owner);
  const lensRoot = scope.lensProjection ? scope.readSelection?.root : undefined;

  return (
    lensRoot ??
    getTransactionSpecContext(owner)?.caret.root ??
    scope.readSelection?.root ??
    getSelectionStateCaret(owner).root
  );
};

export const getCurrentCaret = (editor: Editor): SettledCaret => {
  const owner = getEditorRuntimeOwner(editor);
  const context = getTransactionSpecContext(owner);

  if (context) return context.caret;

  return carryCaret(getSetSite(owner), getSelectionStateCaret(owner), {
    root: getCurrentSelectionRoot(editor),
    selection: getCurrentSelection(editor),
  });
};

export const getSelectionRoot = (
  editor: Editor,
  selection: NonNullable<Selection> | Range
): string => SelectionApi.root(selection) ?? getCurrentSelectionRoot(editor);

export const getBaseCallRoot = (editor: Editor): string =>
  readCurrentSelection(editor) ||
  getTransactionSnapshot(editor)?.selectionInDroppedRoot
    ? getCurrentSelectionRoot(editor)
    : MAIN_ROOT_KEY;

export const getPublicSelection = (editor: Editor): Range | null => {
  const owner = getEditorRuntimeOwner(editor);
  const selection = readCurrentSelection(owner);

  if (selection === undefined || selection === null) return null;
  if (!SelectionApi.isText(selection)) {
    return getSelectionRange(
      owner,
      selection,
      getEditorDocumentValue(owner),
      getCurrentSelectionRoot(owner)
    );
  }

  return getSelectionRange(owner, selection);
};

export const setCurrentSelection = (
  editor: Editor,
  selection: Selection,
  root?: string
) => {
  const owner = getEditorRuntimeOwner(editor);
  const explicitRoot = selection ? SelectionApi.root(selection) : undefined;
  const targetRoot =
    explicitRoot ??
    root ??
    getActiveUpdateRoot(owner) ??
    getCurrentSelectionRoot(owner);
  const snapshot = getTransactionSnapshot(owner);

  if (snapshot && selection) {
    assertRootPlaced(owner, snapshot, targetRoot);
  }
  assertSelectionSupported(
    owner,
    selection,
    getEditorDocumentValue(owner),
    targetRoot
  );
  setEditorSelection(owner, selection, targetRoot);
  bumpMutationVersion(owner);
  clearSnapshotCache(owner);
  markTransactionChanged(owner);
};

/**
 * Stores a caret a change carried or landed, as `setCurrentSelection` stores
 * a written one, without settling it again or starting an edit session.
 */
export const setCurrentCaret = (editor: Editor, caret: SettledCaret) => {
  const owner = getEditorRuntimeOwner(editor);
  const snapshot = getTransactionSnapshot(owner);

  if (snapshot && caret.selection) {
    assertRootPlaced(
      owner,
      snapshot,
      SelectionApi.root(caret.selection) ?? caret.root
    );
  }
  assertSelectionSupported(
    owner,
    caret.selection,
    getEditorDocumentValue(owner),
    caret.root
  );
  storeCaret(owner, caret);
  bumpMutationVersion(owner);
  clearSnapshotCache(owner);
  markTransactionChanged(owner);
};

/**
 * Replace bootstrap selection without creating mutation authority.
 *
 * @internal
 */
export const initializeEditorSchemaSelection = (
  editor: Editor,
  selection: Selection,
  root?: string
) => {
  const owner = getEditorRuntimeOwner(editor);
  const targetRoot =
    (selection ? SelectionApi.root(selection) : undefined) ??
    root ??
    getCurrentSelectionRoot(editor);

  assertSelectionSupported(
    owner,
    selection,
    getEditorDocumentValue(owner),
    targetRoot
  );
  storeCaret(
    owner,
    settleCaret(
      getSetSite(owner),
      { ...NO_CARET, session: getSelectionStateCaret(owner).session },
      { root: targetRoot, selection: cloneValue(selection) },
      'place'
    )
  );
  clearSnapshotCache(owner);
};

/**
 * Invalidate detached specs after one successful bootstrap.
 *
 * @internal
 */
export const invalidateEditorTransactionSpecs = (editor: Editor) => {
  getOwnerStore(editor).mutationVersion += 1;
};

export const syncImplicitTargetToCurrentSelection = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);
  const snapshot = getTransactionSnapshot(owner);

  if (!snapshot) {
    return;
  }

  snapshot.implicitTarget = cloneValue(getCurrentSelection(owner));
  snapshot.implicitTargetResolved = true;
};

const transformImplicitTarget = (
  editor: Editor,
  change: DocumentChange,
  before: EditorDocumentValue,
  after: EditorDocumentValue,
  root: RootKey,
  options: Readonly<{
    association?: 'backward' | 'forward' | 'inward' | 'outward';
    preferPositionMapping?: boolean;
    runtimeIndexes?: Readonly<{
      after: SnapshotIndex;
      before: SnapshotIndex;
    }>;
  }> = {}
) => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot?.implicitTargetResolved || !snapshot.implicitTarget) {
    return;
  }

  snapshot.implicitTarget = mapSelectionThroughChange(
    editor,
    snapshot.implicitTarget,
    change,
    before,
    after,
    root,
    options
  ).selection;
};

const getImplicitTargetContext = (editor: Editor, owner: Editor) => {
  const viewRoot =
    editor !== owner
      ? getEditorRuntimeRoot(editor)
      : getActiveUpdateRoot(owner);
  const storedRoot = getCurrentSelectionRoot(owner);
  const storedSelection = getCurrentSelection(owner);
  const crossRootFallback = viewRoot !== undefined && storedRoot !== viewRoot;
  const fallback = crossRootFallback ? null : storedSelection;
  const fallbackRoot = viewRoot ?? storedRoot;
  const fallbackKey = fallback === null ? `null:${fallbackRoot}` : storedRoot;

  return {
    crossRootFallback,
    fallback,
    fallbackKey,
    fallbackRoot,
    storedRoot,
    storedSelection,
    viewRoot,
  };
};

export const peekImplicitTarget = (editor: Editor): Selection => {
  const owner = getEditorRuntimeOwner(editor);
  const snapshot = getTransactionSnapshot(owner);

  if (snapshot?.implicitTargetResolved) {
    return cloneValue(snapshot.implicitTarget);
  }

  const targetContext = getImplicitTargetContext(editor, owner);

  if (isModelOnlySelection(targetContext.fallback)) {
    return targetContext.fallback;
  }

  const moved = askImplicitTargetOnce(editor, {
    fallback: targetContext.fallback,
    fallbackKey: targetContext.fallbackKey,
  });

  return moved ? cloneValue(moved.target) : targetContext.fallback;
};

const resolveImplicitTargetRuntimeEditor = (
  editor: Editor,
  owner: Editor
): Editor | null => {
  if (getTargetRuntime(editor)) return editor;

  return getEditorRuntimeRoot(editor) === getEditorRuntimeRoot(owner) &&
    getTargetRuntime(owner)
    ? owner
    : null;
};

export const hasCommandTargetRuntime = (editor: Editor): boolean =>
  resolveImplicitTargetRuntimeEditor(editor, getEditorRuntimeOwner(editor)) !==
  null;

const TARGET_ANSWERS = new WeakMap<
  object,
  Readonly<{
    fallbackKey: string;
    moved: Readonly<{ target: Selection }> | null;
    runtime: ReturnType<typeof getTargetRuntime>;
    runtimeEditor: Editor;
    selection: Selection;
    value: unknown;
  }>
>();

export const askImplicitTargetOnce = (
  editor: Editor,
  options?: Readonly<{
    fallback?: Selection;
    fallbackKey?: string;
    runtimeEditor?: Editor;
  }>
) => {
  const owner = getEditorRuntimeOwner(editor);
  const snapshot = getTransactionSnapshot(owner);
  const runtimeEditor =
    options?.runtimeEditor ?? resolveImplicitTargetRuntimeEditor(editor, owner);

  if (!runtimeEditor) return null;
  const runtime = getTargetRuntime(runtimeEditor);
  const selection = readCurrentSelection(owner);
  const value = snapshot?.builder.value;
  const currentRoot = getCurrentSelectionRoot(owner);
  const fallbackKey =
    options?.fallbackKey ??
    (selection === null ? `null:${currentRoot}` : currentRoot);
  const answered = snapshot && TARGET_ANSWERS.get(snapshot);

  if (
    answered &&
    answered.runtimeEditor === runtimeEditor &&
    answered.runtime === runtime &&
    answered.fallbackKey === fallbackKey &&
    answered.selection === selection &&
    answered.value === value
  ) {
    return answered.moved;
  }

  const moved = moveImplicitTarget(
    owner,
    runtimeEditor,
    options && 'fallback' in options ? options.fallback : undefined
  );

  if (snapshot) {
    TARGET_ANSWERS.set(snapshot, {
      fallbackKey,
      moved,
      runtime,
      runtimeEditor,
      selection,
      value,
    });
  }

  return moved;
};

const moveImplicitTarget = (
  editor: Editor,
  runtimeEditor: Editor = editor,
  explicitFallback?: Selection
): Readonly<{ target: Selection }> | null => {
  const frame = getTransactionSnapshot(editor)?.implicitTargetFrame;
  const hasFallback = explicitFallback !== undefined;

  if (!frame) {
    return resolveTargetRuntimeImplicitTarget(
      runtimeEditor,
      hasFallback ? explicitFallback : getCurrentSelection(editor)
    );
  }
  const moved = withContextsBelow(editor, frame.context, () =>
    resolveTargetRuntimeImplicitTarget(
      runtimeEditor,
      hasFallback ? explicitFallback : frame.storedSelection
    )
  );

  return moved ? { target: frame.toFrame(moved.target) } : null;
};

const withSelectionRoot = (
  selection: Exclude<Selection, null>,
  root: string
): Exclude<Selection, null> => {
  if (root === MAIN_ROOT_KEY || SelectionApi.root(selection) !== undefined) {
    return selection;
  }
  switch (selection.kind) {
    case 'node': {
      return SelectionApi.nodes(selection.paths, {
        anchorPath: selection.anchorPath,
        focusPath: selection.focusPath,
        mode: selection.mode,
        root,
      });
    }

    case 'grid': {
      return SelectionApi.grid({
        anchorCellPath: selection.anchorCellPath,
        focusCellPath: selection.focusCellPath,
        root,
      });
    }

    case 'multi-range': {
      return Object.freeze({
        ...selection,
        ranges: Object.freeze(
          selection.ranges.map((range) =>
            Object.freeze({
              anchor: { ...range.anchor, root },
              focus: { ...range.focus, root },
            })
          )
        ) as typeof selection.ranges,
      });
    }

    case 'record': {
      return selection;
    }

    case 'text': {
      return {
        ...selection,
        anchor: { ...selection.anchor, root },
        focus: { ...selection.focus, root },
      };
    }

    default: {
      const _exhaustive: never = selection;

      return _exhaustive;
    }
  }
};

const sameTargetPlacement = (
  left: Selection,
  leftRoot: string,
  right: Selection,
  rightRoot: string
): boolean => {
  if (left === null || right === null) return left === right;
  if (leftRoot !== rightRoot) return false;
  if (!SelectionApi.isText(left) || !SelectionApi.isText(right)) {
    return SelectionApi.equals(left, right);
  }

  return (
    PointApi.equals(
      { offset: left.anchor.offset, path: left.anchor.path },
      { offset: right.anchor.offset, path: right.anchor.path }
    ) &&
    PointApi.equals(
      { offset: left.focus.offset, path: left.focus.path },
      { offset: right.focus.offset, path: right.focus.path }
    )
  );
};

export type ImplicitTargetResolution = 'cancel' | (() => void) | null;

export const resolveCommandImplicitTarget = (
  editor: Editor,
  options?: Readonly<{ crossingPolicy?: ImplicitTargetCrossingPolicy }>
): ImplicitTargetResolution => {
  const owner = getEditorRuntimeOwner(editor);
  const context = getTransactionSpecContext(owner);
  const snapshot = context?.snapshot;

  if (!context || !snapshot || snapshot.implicitTargetResolved) return null;

  const runtimeEditor = resolveImplicitTargetRuntimeEditor(editor, owner);

  if (!runtimeEditor) return null;

  const { crossRootFallback, fallback, fallbackKey, fallbackRoot, viewRoot } =
    getImplicitTargetContext(editor, owner);

  if (isModelOnlySelection(fallback)) {
    snapshot.implicitTarget = cloneValue(fallback);
    snapshot.implicitTargetResolved = true;

    return null;
  }

  const latchScoped = (target: Selection): (() => void) | null => {
    const previousTarget = snapshot.implicitTarget;
    const previousResolved = snapshot.implicitTargetResolved;
    const beforeCaret = context.caret;
    const beforeSelectionWritten = context.selectionWritten;

    snapshot.implicitTarget = target;
    snapshot.implicitTargetResolved = true;

    if (!crossRootFallback) return null;

    return () => {
      if (
        context.caret === beforeCaret &&
        context.selectionWritten === beforeSelectionWritten &&
        snapshot.implicitTarget === target
      ) {
        snapshot.implicitTarget = previousTarget;
        snapshot.implicitTargetResolved = previousResolved;
      }
    };
  };

  const moved = askImplicitTargetOnce(editor, {
    fallback,
    fallbackKey,
    runtimeEditor,
  });

  if (!moved?.target || !SelectionApi.isSelection(moved.target)) {
    return latchScoped(cloneValue(fallback));
  }

  let explicitTargetRoot: string | undefined;

  try {
    explicitTargetRoot = SelectionApi.root(moved.target);
  } catch {
    return latchScoped(cloneValue(fallback));
  }

  if (
    viewRoot !== undefined &&
    explicitTargetRoot !== undefined &&
    explicitTargetRoot !== viewRoot
  ) {
    return latchScoped(cloneValue(fallback));
  }

  const targetRoot = explicitTargetRoot ?? viewRoot ?? MAIN_ROOT_KEY;
  const normalizedTarget = withSelectionRoot(
    cloneValue(moved.target),
    targetRoot
  );

  if (
    sameTargetPlacement(fallback, fallbackRoot, normalizedTarget, targetRoot)
  ) {
    return latchScoped(cloneValue(fallback));
  }

  const documentValue = getEditorDocumentValue(owner);

  if (
    (snapshot.reservedRoots.has(targetRoot) &&
      !Object.hasOwn(snapshot.roots, targetRoot)) ||
    !isValidEditorSelection(owner, normalizedTarget, documentValue, targetRoot)
  ) {
    return latchScoped(cloneValue(fallback));
  }

  if (
    RangeApi.isRange(normalizedTarget) &&
    crossesMembers(getSetSite(owner), normalizedTarget, targetRoot)
  ) {
    if (options?.crossingPolicy === 'refuse') {
      refuseCrossing(getSetSite(owner), normalizedTarget, targetRoot);
    }
    if (options?.crossingPolicy === 'cancel') {
      return 'cancel';
    }
  }

  applySpeculativeCaretSelection(
    owner,
    context,
    snapshot,
    normalizedTarget,
    targetRoot,
    documentValue
  );

  return null;
};

const applySpeculativeCaretSelection = (
  owner: Editor,
  context: TransactionSpecContext,
  snapshot: TransactionSnapshot,
  normalizedTarget: EditorSelection,
  targetRoot: string,
  documentValue: EditorDocumentValue,
  requiresDocumentChange?: boolean
) => {
  flushDeferredSpecBookmarks(context);
  const beforeCaret = context.caret;
  const beforeChanged = context.changed;
  const baseMutationVersion = context.mutationVersion;
  const hadTypedRecord = DRAFT_TYPED_MARKS.has(context);
  const typedRecord = DRAFT_TYPED_MARKS.get(context) ?? null;

  setEditorSelection(owner, normalizedTarget, targetRoot);

  const placed = placeInDraft(
    owner,
    beforeCaret,
    context.caret,
    () => documentValue
  );

  if (placed) context.caret = placed;

  clearSnapshotCache(owner);
  markTransactionChanged(owner);

  if (!context.speculativeCaret) {
    context.speculativeCaret = {
      baseMutationVersion,
      caret: beforeCaret,
      changed: beforeChanged,
      hadTypedRecord,
      mintedGeneration: placed?.generation,
      ...(requiresDocumentChange ? { requiresDocumentChange: true } : {}),
      typedRecord,
      writtenCaret: context.caret,
    };
  }

  snapshot.implicitTarget = cloneValue(getCurrentSelection(owner));
  snapshot.implicitTargetResolved = true;
};

/** @internal */
export const hasActiveTransactionDocumentChange = (editor: Editor): boolean =>
  !(
    getTransactionSnapshot(getEditorRuntimeOwner(editor))?.activeChange.change
      .empty ?? true
  );

/** @internal */
export const setSpeculativeTransactionSelection = (
  editor: Editor,
  selection: Range | EditorSelection,
  options?: Readonly<{ requiresDocumentChange?: boolean }>
): boolean => {
  const owner = getEditorRuntimeOwner(editor);
  const context = getTransactionSpecContext(owner);
  const snapshot = context?.snapshot;

  if (!context || !snapshot) return false;

  let selectionValue: EditorSelection;
  let explicitRoot: ReturnType<typeof SelectionApi.root>;

  try {
    selectionValue = SelectionApi.isSelection(selection)
      ? selection
      : SelectionApi.text(selection);
    explicitRoot = SelectionApi.root(selectionValue);
  } catch {
    return false;
  }

  const targetRoot =
    explicitRoot === undefined
      ? getCurrentChildrenRoot(editor)
      : toInternalRoot(explicitRoot);
  const lensSession = getViewLensSession(editor);
  const effectiveSelection = lensSession
    ? lensSession.liftSelectionTarget(
        selectionValue,
        targetRoot,
        lensSession.projectCurrent('stored')
      )
    : selectionValue;

  if (!effectiveSelection) return false;

  const normalizedTarget = withSelectionRoot(
    cloneValue(effectiveSelection),
    targetRoot
  );
  const documentValue = getEditorDocumentValue(owner);

  if (
    (snapshot.reservedRoots.has(targetRoot) &&
      !Object.hasOwn(snapshot.roots, targetRoot)) ||
    !isValidEditorSelection(owner, normalizedTarget, documentValue, targetRoot)
  ) {
    return false;
  }

  if (
    sameTargetPlacement(
      context.caret.selection,
      context.caret.root,
      normalizedTarget,
      targetRoot
    )
  ) {
    snapshot.implicitTarget = cloneValue(normalizedTarget);
    snapshot.implicitTargetResolved = true;

    return true;
  }

  applySpeculativeCaretSelection(
    owner,
    context,
    snapshot,
    normalizedTarget,
    targetRoot,
    documentValue,
    options?.requiresDocumentChange
  );

  return true;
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

const getProtectedInlineSpacerNodes = (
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
            profileCoreDuration('schema-validation-incremental', () => {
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

const rebindTransactionBuilderToCurrentSchema = (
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
  const step = profileCoreDuration('document-change-build', () =>
    build(getActiveDocumentChangeBuilder(editor), root)
  );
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
        !(
          earlier &&
          getTransactionRunnerHost().resolveLiveCopyKey(owner, earlier)
        )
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
    ReturnType<typeof classifyDocumentChangeRoot>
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

    const classification = classifyDocumentChangeRoot(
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
    defer?: TransactionSpecContext['id'];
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
      (sourceIndex ??= profileCoreDuration(
        'transaction-runtime-source-index',
        () =>
          currentIndex ??
          baseIndex?.() ??
          previousIndex ??
          snapshotIndexOf(
            owner,
            getDocumentRootChildren(step.before, root),
            lane
          )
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

        return profileCoreDuration('transaction-runtime-map-index', () =>
          pathStable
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
              )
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

const DROPPED_SPLIT: SettlementSplit = Object.freeze({ kind: 'dropped' });

const touchesRootLifecycle = (change: DocumentChange, edit: DocumentChange) =>
  [...edit.createRoots, ...edit.deleteRoots].some(
    (root) =>
      change.createRoots.has(root) ||
      change.deleteRoots.has(root) ||
      !!getInternalDocumentRootChange(change, root)
  );

type ChangeReach = Readonly<{
  covered: ReadonlyArray<readonly [number, number]>;
  points: readonly number[];
}>;

/**
 * Where a root change acts in its input: the token ranges it removes or
 * writes, a write covering the whole node it writes, and the points it
 * inserts at.
 */
const reachOf = (change: RootChange, document: DocumentIndex): ChangeReach => {
  const covered: Array<readonly [number, number]> = [];
  const points: number[] = [];
  let position = 0;

  for (let section = 0; section < change.sections.length; section += 2) {
    const length = change.sections[section];
    const inserted = change.sections[section + 1];

    if (inserted === PROPERTY_SECTION_LENGTH) {
      covered.push([
        position,
        document.nodeStartingAt(position)?.to ?? position + length,
      ]);
    } else if (inserted >= 0) {
      if (length > 0) covered.push([position, position + length]);
      if (inserted > 0) points.push(position);
    }
    position += length;
  }

  return { covered, points };
};

const reachesInto = (from: ChangeReach, into: ChangeReach) =>
  from.covered.some(([start, end]) =>
    into.covered.some(
      ([intoStart, intoEnd]) => start < intoEnd && intoStart < end
    )
  ) ||
  from.points.some((point) =>
    into.covered.some(([start, end]) => start < point && point < end)
  );

/**
 * Whether `edit` and the take-back act on the same content: a token both
 * remove or write, or a point one inserts at inside what the other removes
 * or writes. The transform settles such a pair by values, so the update
 * undoes as one change instead.
 */
const reachesTakeBack = (
  takeBack: DocumentChange,
  edit: DocumentChange,
  value: JsonEditorValue
) =>
  [...getInternalDocumentChangeEntries(edit)].some(([root, change]) => {
    const taken = getInternalDocumentRootChange(takeBack, root);

    if (!taken) return false;

    const document = valueRootIndex(value, root);
    const takeBackReach = reachOf(taken, document);
    const editReach = reachOf(change, document);

    return (
      reachesInto(takeBackReach, editReach) ||
      reachesInto(editReach, takeBackReach)
    );
  });

/**
 * Move the update's settlement split past `step`: an ordinary step moves the
 * take-back and joins the rest, and a settling step joins the take-back.
 */
const advanceSettlementSplit = (
  snapshot: TransactionSnapshot,
  step: DocumentChangeStep,
  settles: ApplyDocumentChangeOptions['settles']
): SettlementSplit | undefined => {
  const split = snapshot.settlementSplit;

  if (split?.kind === 'dropped') return split;
  if (!split && !settles) return undefined;

  const preStepChange = step.change.empty
    ? snapshot.builder.change
    : snapshot.builder.changeBeforeLastStep();

  if (split && preStepChange !== split.at) return DROPPED_SPLIT;

  const { before } = step;
  let carried = split ?? {
    rest: preStepChange.invert(
      getChangeValue(snapshot.roots, snapshot.records)
    ),
    takeBack: DocumentChange.empty,
    unsettled: before,
  };
  const ordinary = (edit: DocumentChange) => {
    if (
      touchesRootLifecycle(carried.takeBack, edit) ||
      reachesTakeBack(carried.takeBack, edit, before)
    ) {
      return false;
    }

    // The take-back and the edit are two edits even where they match, so a
    // re-inserted struck leaf never takes over a leaf the update inserted.
    const { a, b } = transformRegisteredSettlementChange(
      carried.takeBack,
      edit,
      before,
      { keepEqualEdits: true, keepRecordWrites: true }
    );

    carried = {
      rest: b.invert(carried.unsettled).compose(carried.rest),
      takeBack: a,
      unsettled: b.apply(carried.unsettled),
    };
    return true;
  };

  if (!settles) {
    if (!ordinary(step.change)) return DROPPED_SPLIT;
  } else {
    const records = getInternalDocumentChangeRecords(step.change);
    const settled =
      settles === 'content'
        ? withDocumentChangeRecords(step.change, NO_RECORD_OPS)
        : step.change;

    if (
      settles === 'content' &&
      records.size > 0 &&
      !ordinary(
        withDocumentChangeRecords(
          createInternalDocumentChange(new Map()),
          records
        )
      )
    ) {
      return DROPPED_SPLIT;
    }
    carried = {
      ...carried,
      takeBack: settled.invert(before).compose(carried.takeBack),
    };
  }

  return { ...carried, at: snapshot.builder.change, kind: 'carried' };
};

/**
 * The update's settlement split as its commit keeps it, or `null` when the
 * draft's change left the split behind or taking the settlement back would
 * need a canonical repair, so the commit undoes as one change.
 */
const committedSettlementSplit = (
  editor: Editor,
  snapshot: TransactionSnapshot,
  after: EditorDocumentValue
) => {
  const split = snapshot.settlementSplit;

  if (split?.kind !== 'carried') return null;
  if (split.at !== snapshot.activeChange.change) return null;

  const { rest, takeBack } = split;
  const unsettled = takeBack.apply(after);

  if (
    !constructCanonicalDocumentChange(editor, unsettled, takeBack, {
      before: after,
      displacement: 'none',
      preserveInlineSpacersAdjacentTo: (root) =>
        getProtectedInlineSpacerNodes(editor, unsettled, root),
    }).empty
  ) {
    return null;
  }

  return { rest, takeBack };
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
  specContext: TransactionSpecContext,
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

  snapshot.settlementSplit = advanceSettlementSplit(
    snapshot,
    step,
    options.settles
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

  const runtimeIndexes = profileCoreDuration(
    specContext.kind === 'spec'
      ? 'transaction-draft-runtime-paths'
      : 'transaction-node-keys',
    () =>
      inheritDocumentChangeStepNodeKeys(editor, snapshot, step, {
        defer:
          specContext.kind === 'spec' &&
          explicitSelection !== undefined &&
          !changedRoots.some(([root]) => hasBookmarksIn(carets.book, root))
            ? specContext.id
            : undefined,
        ...(options.preparedRootIndexes
          ? { preparedRootIndexes: options.preparedRootIndexes }
          : {}),
      })
  );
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

    const mapSpecBook = (book: typeof carets.book) =>
      pruneCaretBookRecords(
        mapBookThroughStep(book, {
          ...(options.carried ? { carried: options.carried } : {}),
          before: (root) =>
            step.indexedBefore.get(root) ?? valueRootIndex(step.before, root),
          deletedRoots: step.change.deleteRoots,
          keys: (root) => getDefined(runtimeIndexes.get(root)),
          map: (selection, root) => mapThroughStep(selection, root).selection,
          roots: changedRoots,
        }),
        getValueRecords(after)
      );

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

  if (!specOrDryRun && coalescedChangeOwner === snapshot) {
    if (snapshot.transactionChangeObservers.size > 0) {
      dispatchTransactionChange(editor, snapshot, batch, 'observers');
    }
    if (!coalescedChangeBatch) {
      coalescedChangeBatch = {
        ...batch,
        indexedAfter: new Map(step.indexedAfter),
        indexedBefore: new Map(step.indexedBefore),
        keys: new Map(runtimeIndexes),
      };
    } else {
      const b = coalescedChangeBatch;

      b.after = after;
      b.change = b.change.compose(step.change, b.before);
      for (const [root, idx] of step.indexedBefore) {
        if (!b.indexedBefore.has(root)) b.indexedBefore.set(root, idx);
      }
      for (const root of step.change.deleteRoots) {
        b.indexedAfter.delete(root);
      }
      for (const [root, idx] of step.indexedAfter) {
        b.indexedAfter.set(root, idx);
      }
      for (const [root, pair] of runtimeIndexes) {
        const prev = b.keys.get(root);

        b.keys.set(
          root,
          prev ? { after: pair.after, before: prev.before } : pair
        );
      }
    }

    return;
  }

  dispatchTransactionChange(
    editor,
    snapshot,
    batch,
    specOrDryRun ? 'observers' : 'all'
  );
};

type TransactionChangeBatch = {
  after: EditorDocumentValue;
  before: EditorDocumentValue;
  change: DocumentChange;
  indexedAfter: ReadonlyMap<string, DocumentIndex>;
  indexedBefore: ReadonlyMap<string, DocumentIndex>;
  keys: Map<string, Readonly<{ after: SnapshotIndex; before: SnapshotIndex }>>;
  selectionBefore: Selection;
  selectionRoot: string;
};

type MutableTransactionChangeBatch = Omit<
  TransactionChangeBatch,
  'indexedAfter' | 'indexedBefore'
> & {
  indexedAfter: Map<string, DocumentIndex>;
  indexedBefore: Map<string, DocumentIndex>;
};

let coalescedChangeOwner: TransactionSnapshot | null = null;
let coalescedChangeBatch: MutableTransactionChangeBatch | null = null;
const readCoalescedChangeBatch = () => coalescedChangeBatch;

const dispatchTransactionChange = (
  editor: Editor,
  snapshot: TransactionSnapshot,
  batch: TransactionChangeBatch,
  target: 'all' | 'observers' | 'plugins'
) => {
  const listeners =
    target === 'observers'
      ? [...snapshot.transactionChangeObservers]
      : target === 'plugins'
        ? [...getPluginRegistry(editor).transactionChangeListeners]
        : [
            ...getPluginRegistry(editor).transactionChangeListeners,
            ...snapshot.transactionChangeObservers,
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
    tx: getTransactionRunnerHost().getActiveUpdateView(editor),
  };

  for (const listener of listeners) listener(context);
};

export const runWithCoalescedTransactionChange = <T>(
  editor: Editor,
  fn: () => T,
  shouldFlush?: (result: T) => boolean
): T => {
  const snapshot = getTransactionSnapshot(editor);

  if (
    !snapshot ||
    isEditorDryRun(editor) ||
    coalescedChangeOwner === snapshot ||
    getTransactionSpecContext(editor)?.kind === 'spec' ||
    getPluginRegistry(editor).transactionChangeListeners.size === 0
  ) {
    return fn();
  }

  const prevOwner = coalescedChangeOwner;
  const prevBatch = coalescedChangeBatch;
  const selectionBefore = getCurrentSelection(editor);
  const selectionRoot = getCurrentSelectionRoot(editor);

  coalescedChangeOwner = snapshot;
  coalescedChangeBatch = null;
  let result: T;
  let batch: MutableTransactionChangeBatch | null = null;

  try {
    result = fn();
    batch = readCoalescedChangeBatch();
  } finally {
    coalescedChangeOwner = prevOwner;
    coalescedChangeBatch = prevBatch;
  }

  if (batch && !batch.change.empty && (!shouldFlush || shouldFlush(result))) {
    batch.selectionBefore = selectionBefore;
    batch.selectionRoot = selectionRoot;
    dispatchTransactionChange(editor, snapshot, batch, 'plugins');
  }

  return result;
};

const isRecordConstraintCommitExempt = (
  snapshot: TransactionSnapshot,
  ignoreGuardRefusals: boolean
): boolean =>
  ignoreGuardRefusals ||
  isRecordConstraintReplayExemptScope() ||
  snapshot.reason === 'replace' ||
  snapshot.annotations.get(syncInternalConverge.key)?.value === true ||
  snapshot.annotations.get(branchInternalSync.key)?.value === true ||
  snapshot.annotations.has(historyReplayClaim.key) ||
  snapshot.annotations.get(documentReplacement.key)?.value === true;

const runRecordConstraintCommitEnforcement = (
  editor: Editor,
  snapshot: TransactionSnapshot,
  ignoreGuardRefusals: boolean
): void => {
  if (isRecordConstraintCommitExempt(snapshot, ignoreGuardRefusals)) return;

  const compiled = getCompiledEditorSchema(editor);

  if (!compiled) return;

  const store = getOwnerStore(editor);
  const activeLensDraft = store.draft.activeLensDraft as
    | ActiveLensDraftScope
    | undefined;

  enforceRecordConstraintsAtCommit(
    compiled,
    snapshot.records,
    snapshot.sessionRecordsBefore,
    {
      applyDocumentDrop: (setName, recordId, mutable) => {
        if (mutable) {
          applyRecordChange(
            editor,
            createRegisterDocumentChange([
              {
                action: 'drop',
                id: recordId,
                op: 'patch_record',
                recordSet: setName,
                writeId: compiled.elementIdMint.next(),
              },
            ])
          );

          return;
        }
        applyRecordChange(
          editor,
          createInternalDocumentChange(new Map(), {
            records: recordDrop(setName, recordId),
          })
        );
      },
      applyDocumentPatch: (setName, recordId, delta) => {
        applyRecordChange(
          editor,
          createRegisterDocumentChange([
            {
              action: 'patch',
              delta: cloneJson(delta),
              id: recordId,
              op: 'patch_record',
              recordSet: setName,
              writeId: compiled.elementIdMint.next(),
            },
          ])
        );
      },
      applySessionDrop: (setName, recordId) => {
        const nextSession = applyRecordOps(
          snapshot.sessionRecords,
          recordDrop(setName, recordId)
        );

        if (nextSession !== snapshot.sessionRecords) {
          snapshot.sessionRecords = nextSession;
          snapshot.sessionRecordsChanged = true;
          bumpMutationVersion(editor);
          markTransactionChanged(editor);
        }
      },
      applySessionPatch: (setName, recordId, nextRecordText) => {
        const nextSession = applyRecordOps(
          snapshot.sessionRecords,
          new Map([[setName, new Map([[recordId, nextRecordText]])]])
        );

        if (nextSession !== snapshot.sessionRecords) {
          snapshot.sessionRecords = nextSession;
          snapshot.sessionRecordsChanged = true;
          bumpMutationVersion(editor);
          markTransactionChanged(editor);
        }
      },
      getDraftDocumentRecords: () => getValueRecords(snapshot.builder.value),
      getDraftSessionRecords: () => snapshot.sessionRecords,
      ...(activeLensDraft
        ? {
            lensGuard:
              activeLensDraft.session.createRecordConstraintCommitGuard(
                activeLensDraft
              ),
          }
        : {}),
    }
  );
};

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
  options: ApplyDocumentChangeOptions = {},
  facts?: ChangeFacts
) => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot || !getTransactionSpecContext(editor)) {
    throw new Error('Document changes require an active transaction draft.');
  }

  const stepFirstAt = getInternalDocumentChangeStepFirstAt(change);
  if (stepFirstAt) snapshot.stepFirstAt = stepFirstAt;

  const bound = isUnboundV4DocumentChange(change)
    ? bindV4DocumentChange(change, snapshot.builder.value)
    : change;
  if (!options.checkedProposeOnlyRoot) {
    assertProposeOnlyStepRoot(editor, bound);
  }
  const step = snapshot.builder.applyCanonical(bound, facts);

  applyTransactionSpecDocumentChangeStep(editor, step, options);
};

/**
 * Apply a change no command wrote, such as a peer's, with the facts its
 * shape allows once history follows every recorded change, and unknown facts
 * until then. `touchesNodes` says the change's source wrote or dropped a
 * node, which a change that shows letters alone cannot then claim.
 *
 * @internal
 */
export const applyUnnamedDocumentChange = (
  editor: Editor,
  change: DocumentChange,
  touchesNodes?: boolean
) => {
  const builder = getTransactionSnapshot(editor)?.builder;
  const bound =
    builder && isUnboundV4DocumentChange(change)
      ? bindV4DocumentChange(change, builder.value)
      : change;

  applyDocumentChange(
    editor,
    bound,
    {},
    builder && historyFollowsAllFacts()
      ? builder.unnamedFacts(bound, { touchesNodes })
      : undefined
  );
};

const notifyListeners = (
  editor: Editor,
  change: EditorCommit,
  registry = getPluginRegistry(editor)
) => {
  const store = getOwnerStore(editor);

  store.commits.commitNotificationDepth += 1;

  try {
    const runtimeListeners = getRuntimeListeners(editor);
    const fenceListeners = getFenceListeners(editor);
    const liveRegistry = getPluginRegistry(editor);
    const pluginCommitListeners = registry.commitListeners;

    let snapshot: EditorSnapshot | null = null;
    const getSnapshotForListeners = () => {
      snapshot ??= profileCoreDuration('listener-snapshot', () =>
        getTransactionRunnerHost().getListenerSnapshot(editor, change)
      );

      return snapshot;
    };

    if ((store.lastCommit?.version ?? -1) < change.version) {
      store.lastCommit = change;
    }

    profileCoreDuration('notify-plugin-commit-listeners', () => {
      for (const listener of pluginCommitListeners) {
        if (
          registry !== liveRegistry &&
          !liveRegistry.commitListeners.has(listener)
        ) {
          continue;
        }
        countCoreWork('subscriberVisits');
        listener(change, editor);
      }
    });

    if (
      (store.commits.lastCommitListenersStarted?.version ?? 0) < change.version
    ) {
      store.commits.lastCommitListenersStarted = change;
    }

    profileCoreDuration('notify-commit-listeners', () => {
      notifyObservers(
        editor,
        getCommitListeners(editor),
        'commit-listener',
        (listener) => {
          countCoreWork('subscriberVisits');
          listener(change, getSnapshotForListeners());
        }
      );
    });

    if (runtimeListeners && runtimeListeners.size > 0) {
      profileCoreDuration('notify-runtime-listeners', () => {
        notifyObservers(
          editor,
          runtimeListeners,
          'snapshot-listener',
          (listener) => {
            countCoreWork('subscriberVisits');
            listener(change, getSnapshotForListeners());
          }
        );
      });
    }

    if (fenceListeners && fenceListeners.size > 0) {
      profileCoreDuration('notify-fence-listeners', () => {
        notifyObservers(
          editor,
          fenceListeners,
          'snapshot-listener',
          (listener) => {
            countCoreWork('subscriberVisits');
            listener(change, getSnapshotForListeners());
          }
        );
      });
    }

    publishCaretTarget(editor);
    publishActiveCaretRoot(editor);
    if (store.commits.lastDeliveredVersion < change.version) {
      store.commits.lastDeliveredVersion = change.version;
    }
  } finally {
    store.commits.commitNotificationDepth -= 1;
  }
};

const materializeAfterCommitHandlers = (
  editor: Editor,
  commit: EditorCommit,
  handlers: readonly TransactionAfterCommitHandler[]
): MaterializedAfterCommitHandler[] => {
  const snapshots = new Map<string, EditorSnapshot>();

  return handlers.flatMap((registered) => {
    if (registered.kind === 'ended') return [];

    const { handler, root } = registered;
    let snapshot = snapshots.get(root);

    if (!snapshot) {
      snapshot = getEditorCommitSnapshot(commit, root, 'after');
      snapshots.set(root, snapshot);
    }

    return {
      context: {
        commit,
        editor,
        snapshot,
      },
      handler,
    };
  });
};

const runAfterCommitHandlers = (
  handlers: readonly MaterializedAfterCommitHandler[]
) => {
  for (const { context, handler } of handlers) {
    runEditorObserver(context.editor, 'after-commit', () => {
      handler(context);
    });
  }
};

const runEndedHandlers = (
  editor: Editor,
  handlers: readonly TransactionAfterCommitHandler[],
  order?: 'after' | 'before'
) => {
  for (const registered of handlers) {
    if (
      registered.kind === 'ended' &&
      (order === undefined ||
        registered.beforeListeners === (order === 'before'))
    ) {
      runEditorObserver(editor, 'after-commit', registered.ended);
    }
  }
};

const readStoredRootDirectory =
  (ownerStore: ReturnType<typeof getOwnerStore>) => () =>
    ownerStore.rootDirectory;

const createEditorUpdateDraftContext = (
  editor: Editor,
  placement: Placement | null,
  options?: Readonly<{ dryRun?: boolean }>
): TransactionSpecContext => {
  const childrenRoot = getCurrentChildrenRoot(editor);
  const previousSnapshot =
    getCachedSnapshot(editor, childrenRoot) ??
    profileCoreDuration('transaction-previous-snapshot', () =>
      getTransactionRunnerHost().getSnapshot(editor)
    );
  const roots = getTransactionRunnerHost().getEditorDocumentRoots(editor);
  const transactionRoots = profileCoreDuration(
    'transaction-roots-snapshot',
    () =>
      childrenRoot === MAIN_ROOT_KEY || Object.hasOwn(roots, childrenRoot)
        ? withRoot(
            roots,
            childrenRoot,
            lazyRootOf(previousSnapshot, 'children') ??
              previousSnapshot.children
          )
        : withRoot(roots, MAIN_ROOT_KEY, rootSourceOf(roots, MAIN_ROOT_KEY))
  );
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
  const context: TransactionSpecContext = {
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
      getTransactionRunnerHost().createEditorDocumentValue({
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

const publishTransactionDraft = (
  editor: Editor,
  context: TransactionSpecContext,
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

const withPluginPublicationRollback = <T>(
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

const runTransactionCorrections = (editor: Editor) => {
  const activeChange = profileCoreDuration('transaction-active-change', () =>
    getActiveTransactionDocumentChange(editor)
  );
  const changedRoots = new Set([
    ...[...getInternalDocumentChangeEntries(activeChange)].map(
      ([root]) => root
    ),
    ...activeChange.createRoots,
  ]);

  for (const root of changedRoots) {
    if (activeChange.deleteRoots.has(root)) continue;

    const correct = () => {
      profileCoreDuration('transaction-correct', () => {
        const framed = runInEditorCommandFrame(
          editor,
          (place) => {
            const seed = {
              change: activeChange,
              place: (path: Path) => place.location(path),
            };

            return () => {
              correctDocument(editor, { force: false, root, seed });

              return true;
            };
          },
          { ignoresSelection: true, refusesStruckTargets: false }
        );

        if (framed === null) {
          correctDocument(editor, {
            force: false,
            root,
          });
        }
      });
    };

    withEditorUpdateRoot(editor, root, () => {
      withEditorUpdateRootChildren(editor, root, correct);
    });
  }
};

export const runEditorTransaction = <R>(
  editor: Editor,
  fn: (transaction: EditorTransaction) => R,
  options: {
    author?: string;
    authority?: TransactionAuthority;
    ignoreGuardRefusals?: boolean;
    onAdmission?: (admission: AdmittedRepair | null) => void;
    onRefusal?: (refusal: unknown) => void;
    origin?: string;
    outcome?: UpdateOutcome;
    placement?: ViewPresentation;
    skipCorrections?: boolean;
    speculative?: SpeculativeUpdate;
  } = {}
): R | undefined => {
  const store = getOwnerStore(editor);

  const owner = getEditorRuntimeOwner(editor);
  const hostSink = getAttachedTelemetrySink(owner);
  const runBody = () => {
    if (store.omittedRequiredRecordFields) {
      const allowedSpecs = new Set(
        getCompiledEditorSchema(editor)?.recordSets.values()
      );

      return withOmittedRequiredRecordFields(
        store.omittedRequiredRecordFields,
        () => runEditorTransactionBody(editor, store, fn, options),
        allowedSpecs
      );
    }

    return runEditorTransactionBody(editor, store, fn, options);
  };

  return runTelemetrySyncSpan(hostSink, TelemetryOp.CommitTransaction, runBody);
};

const runEditorTransactionBody = <R>(
  editor: Editor,
  store: ReturnType<typeof getOwnerStore>,
  fn: (transaction: EditorTransaction) => R,
  options: {
    author?: string;
    authority?: TransactionAuthority;
    ignoreGuardRefusals?: boolean;
    onAdmission?: (admission: AdmittedRepair | null) => void;
    onRefusal?: (refusal: unknown) => void;
    origin?: string;
    outcome?: UpdateOutcome;
    placement?: ViewPresentation;
    skipCorrections?: boolean;
    speculative?: SpeculativeUpdate;
  }
): R | undefined => {
  if (store.draft.preparingCommit) {
    throw new Error('Cannot reenter a finalized editor transaction.');
  }
  const depth = getEditorTransactionDepth(editor);

  if (depth > 0) {
    incrementEditorTransactionDepth(editor, depth);

    try {
      const run = () =>
        fn(getTransactionRunnerHost().getTransactionView(editor));
      const answer = options.placement
        ? withPlacement(editor, options.placement, run)
        : run();

      assertSynchronousTransactionAuthorResult(answer);

      return answer;
    } finally {
      decrementEditorTransactionDepth(editor);
    }
  }

  let pluginPublication:
    | ReturnType<InternalEditorRuntime['preparePluginPublication']>
    | undefined;
  let pluginSchemaIdentity: EditorSchemaIdentity | undefined;
  let committed: EditorCommit | null = null;
  let deferredDrainEntered = false;
  let answer: R | undefined;
  let transactionFailed = false;
  let transactionError: Readonly<{ value: unknown }> | null = null;
  const draftsBefore = options.speculative
    ? store.commits.afterOpenDrafts
    : undefined;
  const draftCountBefore = draftsBefore?.length ?? 0;

  assertCanStartEditorWrite(editor, options.authority);
  const transactionStartedAt = globalThis.performance?.now?.() ?? Date.now();
  const draftContext = createEditorUpdateDraftContext(
    editor,
    options.placement ?? currentPlacement(editor)
  );
  incrementEditorTransactionDepth(editor, depth);
  if (options.ignoreGuardRefusals) ignoreEditorDraftGuardRefusals(editor);

  try {
    const transaction = getTransactionRunnerHost().getTransactionView(editor);
    answer = profileCoreDuration('transaction-callback', () => fn(transaction));

    assertSynchronousTransactionAuthorResult(answer);

    const snapshot = getTransactionSnapshot(editor);

    if (snapshot) {
      if (options.author !== undefined) {
        snapshot.author = options.author;
      } else if (
        !options.ignoreGuardRefusals &&
        isLocalAuthorSnapshot(snapshot)
      ) {
        const defaultAuthor = resolveEditorCommitDefaultAuthor(
          getAuthoredUpdateView(editor)
        );

        if (defaultAuthor !== undefined) snapshot.author = defaultAuthor;
      }
      if (options.origin !== undefined) snapshot.origin = options.origin;
    }
    const keepReplacementAnnotation =
      snapshot?.annotations.get(documentReplacement.key)?.value === true;

    if (keepReplacementAnnotation) store.draft.inDocumentReplacement = true;
    try {
      if (snapshot) reconcileStagedSharedFields(editor, snapshot);
      finalizeWithoutOrphanedRoots(editor);

      const changeAfterFirstFinalize = snapshot?.activeChange.change;
      const hasDocumentChange = !(snapshot?.activeChange.change.empty ?? true);

      if (snapshot && draftContext?.changed && hasDocumentChange) {
        runEditorRecordCommitHooks(
          editor,
          snapshot,
          getTransactionRunnerHost().getUpdateView(editor),
          options.skipCorrections
        );
      }

      if (
        draftContext?.changed &&
        !(options.skipCorrections || snapshot?.skipCorrections) &&
        hasDocumentChange &&
        getPluginRegistry(editor).corrections.size > 0
      ) {
        runTransactionCorrections(editor);
      }

      if (snapshot) reconcileStagedSharedFields(editor, snapshot);
      if (
        !snapshot ||
        snapshot.activeChange.change !== changeAfterFirstFinalize ||
        snapshot.contentSliceRoots.size > 0
      ) {
        finalizeWithoutOrphanedRoots(editor);
      }
    } finally {
      if (keepReplacementAnnotation) store.draft.inDocumentReplacement = false;
    }

    if (snapshot) {
      snapshot.token.active = false;
    }

    if (snapshot?.pluginReconfigurations.size) {
      const stagedReconfigurations = [
        ...snapshot.pluginReconfigurations.values(),
      ];
      const migrations = stagedReconfigurations.flatMap(({ migrate }) =>
        migrate ? [migrate] : []
      );

      if (migrations.length > 1) {
        throw new Error(
          'One editor update cannot stage multiple schema migration callbacks.'
        );
      }
      const entries = stagedReconfigurations.flatMap(
        ({ editor: pluginEditor, input }) =>
          (Array.isArray(input) ? input : [input]).map((plugin) =>
            Object.freeze({
              editor: pluginEditor,
              plugin,
            })
          )
      ) satisfies readonly InternalPluginPublicationEntry[];

      pluginPublication = getEditorRuntime(editor).preparePluginPublication(
        entries,
        migrations[0] ? { migrate: migrations[0] } : {}
      );

      if (!pluginPublication.configurationChanged) {
        pluginPublication.rollback();
        pluginPublication = undefined;
        snapshot.pluginReconfigurations.clear();
      } else {
        pluginSchemaIdentity = pluginPublication.schemaContract().identity;
        pluginPublication.stage();
      }

      if (pluginPublication && !pluginPublication.documentChange.empty) {
        if (
          areEditorSchemaIdentitiesEqual(
            pluginPublication.schemas.before.getIdentity(),
            pluginPublication.schemas.after.getIdentity()
          )
        ) {
          applyEditorUpdateTags(snapshot.tags, ['history-skip']);
          if (options.author === undefined) {
            snapshot.author = undefined;
          }
        }
        withPluginPublicationRollback(pluginPublication, () => {
          pluginPublication?.commit();
          rebindTransactionBuilderToCurrentSchema(editor, snapshot);
        });
        applyTransactionSpecDocumentChangeStep(
          editor,
          snapshot.builder.apply(pluginPublication.documentChange, {
            origin: 'migration',
          }),
          { notifyTransactionListeners: false }
        );
        finalizeWithoutOrphanedRoots(editor);
      }

      reconcileStagedSharedFields(editor, snapshot, {
        notifyTransactionListeners: false,
      });
      pluginPublication?.validateDocument(getEditorDocumentValue(editor));
    }
    if (snapshot) {
      const keepBeforeCommit =
        snapshot.annotations.get(documentReplacement.key)?.value === true;

      if (keepBeforeCommit) store.draft.inDocumentReplacement = true;
      try {
        runRecordConstraintCommitEnforcement(
          editor,
          snapshot,
          options.ignoreGuardRefusals === true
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
        runEditorDocumentRecorder(editor);
        admitTransactionDraft(editor);
        reconcileStagedSharedFields(editor, snapshot, {
          notifyTransactionListeners: false,
        });
        syncDirtySharedStateKeys(
          snapshot,
          snapshot.records,
          getValueRecords(snapshot.builder.value)
        );
      } finally {
        if (keepBeforeCommit) store.draft.inDocumentReplacement = false;
      }
      store.draft.preparingCommit = true;
      try {
        const beforeDoc = getChangeValue(
          snapshot.roots,
          snapshot.records
        ) as EditorDocumentValue;

        runEditorDraftGuards(
          editor,
          'recorded',
          snapshot.builder.value as EditorDocumentValue,
          undefined,
          {
            before: beforeDoc,
            change: snapshot.builder.change,
            replayOrigin: getActiveHistoryReplayOrigin(editor),
          }
        );

        const activeLensDraft = store.draft.activeLensDraft as
          | ActiveLensDraftScope
          | undefined;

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
  } catch (error) {
    transactionFailed = true;
    pluginPublication?.rollback();
    pluginPublication = undefined;
    transactionError = { value: error };
  } finally {
    endEditorTransactionDraftGuards(editor);
  }

  decrementEditorTransactionDepth(editor);
  if (getEditorTransactionDepth(editor) === 0) {
    store.draft.activeLensDraft = undefined;
  }
  try {
    if (draftContext) {
      const snapshot = requireCommittedTransactionSnapshot(
        draftContext.snapshot
      );

      if (transactionFailed) {
        clearStagedAnchorHistory(editor);
        for (const restore of snapshot.runtimeIndexRollbacks.values()) {
          restore();
        }
        disposeTransactionSpecContext(editor, draftContext);
      } else {
        const admitted = snapshot.admissionRepair
          ? Object.freeze({
              base: getDefined(snapshot.admissionBase),
              repair: snapshot.admissionRepair,
            })
          : null;
        const { speculativeCaret } = draftContext;

        if (speculativeCaret) {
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
            if (speculativeCaret.mintedGeneration !== undefined) {
              discardPlacement(editor, speculativeCaret.mintedGeneration);
            }
            if (speculativeCaret.hadTypedRecord) {
              DRAFT_TYPED_MARKS.set(draftContext, speculativeCaret.typedRecord);
            } else {
              DRAFT_TYPED_MARKS.delete(draftContext);
            }
          } else if (
            draftContext.mutationVersion ===
            speculativeCaret.baseMutationVersion
          ) {
            bumpMutationVersion(editor);
          }
        }

        const changed =
          draftContext.changed &&
          profileCoreDuration('transaction-has-net-changes', () =>
            hasTransactionNetChanges(editor, snapshot)
          );

        if (!changed) {
          clearStagedAnchorHistory(editor);
          pluginPublication?.rollback();
          for (const restore of snapshot.runtimeIndexRollbacks.values()) {
            restore();
          }
          const survivingDraftAnchors = disposeTransactionSpecContext(
            editor,
            draftContext,
            { takeDraftAnchors: !options.speculative }
          );
          if (survivingDraftAnchors) {
            promoteDraftAnchorScope(
              editor,
              survivingDraftAnchors,
              getEditorDocumentValue(editor)
            );
          }
          publishTypedMarks(editor, draftContext);
          if (
            !options.speculative &&
            store.dryRunDepth === 0 &&
            store.speculativeRuntime &&
            snapshot.stagedSpeculativeActions &&
            snapshot.stagedSpeculativeActions.length > 0
          ) {
            withoutUpdateTagContext(editor, () => {
              store.speculativeRuntime?.onUnchanged(snapshot);
            });
          }
          let noCommitAdmissionError: Readonly<{ value: unknown }> | null =
            null;

          try {
            withoutUpdateTagContext(editor, () =>
              options.onAdmission?.(admitted)
            );
          } catch (error) {
            noCommitAdmissionError = { value: error };
          }
          // An update whose only change is a placement still commits it, so a
          // spec built before it goes stale.
          if (
            draftContext.caret.generation !==
            getCommittedCarets(editor).generation
          ) {
            commitCarets(editor, draftContext.caret);
            store.mutationVersion = draftContext.mutationVersion;
          }
          const runNoCommitEnded = () => {
            withoutUpdateTagContext(editor, () => {
              runEndedHandlers(editor, snapshot.afterCommitHandlers);
            });
          };

          if (
            store.commits.drainingObservers ||
            store.commits.publishingCommits > 0
          ) {
            enqueueReadyCommitObserver(store, runNoCommitEnded);
          } else if (noCommitAdmissionError) {
            try {
              runNoCommitEnded();
            } catch (error) {
              reportEditorLifecycleError(
                Object.freeze({
                  cause: error,
                  editor,
                  phase: 'after-commit',
                  pluginName: '$editor',
                })
              );
            }
          } else {
            runNoCommitEnded();
          }
          if (noCommitAdmissionError) {
            throw noCommitAdmissionError.value;
          }
        } else {
          let prepared;
          let anchorPublication;
          store.draft.preparingCommit = true;
          incrementEditorTransactionDepth(editor, depth);
          try {
            const draftValue = snapshot.builder.value as EditorDocumentValue;
            const builderChange = snapshot.builder.change;
            const draftRoots =
              Object.isFrozen(snapshot.roots) &&
              snapshot.reason !== 'replace' &&
              snapshot.deletedRoots.size === 0 &&
              snapshot.rootIndexes.size === 0 &&
              builderChange.createRoots.size === 0 &&
              builderChange.deleteRoots.size === 0 &&
              getInternalDocumentChangeEntries(builderChange).next().done ===
                true &&
              (lazyRootOf(draftValue, 'children') ?? draftValue.children) ===
                rootSourceOf(snapshot.roots, MAIN_ROOT_KEY)
                ? snapshot.roots
                : rootsOfValue(draftValue);
            const beforeValue = Object.freeze(
              getChangeValue(snapshot.roots, snapshot.records)
            ) as EditorDocumentValue;
            const afterValue = Object.freeze(
              getChangeValue(draftRoots, getValueRecords(draftValue))
            ) as EditorDocumentValue;
            const canonicalChanges = snapshot.activeChange.change;
            const completedTextDeletion =
              canonicalChanges === snapshot.builder.change
                ? snapshot.builder.completedTextDeletion()
                : null;
            if (
              snapshot.groupingIntent?.kind === 'recorded-delete' &&
              (canonicalChanges !== snapshot.builder.change ||
                snapshot.builder.draftSteps.some(
                  (step, index) => index > 0 && step.origin !== 'canonical'
                ))
            ) {
              snapshot.groupingIntent = undefined;
            }
            const canonicalIndexes =
              snapshot.builder.indexedAfter(canonicalChanges);

            const { previousSnapshot } = snapshot;
            const beforeSnapshot =
              snapshot.childrenRoot === MAIN_ROOT_KEY
                ? previousSnapshot
                : getTransactionRunnerHost().getTransactionBeforeRootSnapshot(
                    editor,
                    snapshot,
                    MAIN_ROOT_KEY
                  );
            const mainRootChanged =
              !!getInternalDocumentRootChange(
                canonicalChanges,
                MAIN_ROOT_KEY
              ) ||
              canonicalChanges.createRoots.has(MAIN_ROOT_KEY) ||
              canonicalChanges.deleteRoots.has(MAIN_ROOT_KEY);
            const afterSnapshot = profileCoreDuration(
              'transaction-after-snapshot',
              () =>
                mainRootChanged
                  ? getTransactionRunnerHost().getCurrentRootSnapshot(
                      editor,
                      MAIN_ROOT_KEY,
                      beforeSnapshot,
                      snapshot.rootIndexes.get(MAIN_ROOT_KEY),
                      snapshot.previousVersion + 1
                    )
                  : getTransactionRunnerHost().getSelectionOnlySnapshot(
                      editor,
                      beforeSnapshot,
                      snapshot.previousVersion + 1
                    )
            );

            if (snapshot.stepFirstAt) {
              withInternalDocumentChangeStepFirstAt(
                canonicalChanges,
                snapshot.stepFirstAt
              );
            }
            const change = profileCoreDuration('build-change', () =>
              createEditorCommit(
                {
                  ...buildCommonCommitFields(
                    editor,
                    snapshot,
                    draftContext,
                    beforeSnapshot,
                    afterSnapshot,
                    beforeValue,
                    afterValue,
                    canonicalChanges
                  ),
                  admission: admitted,
                  carried:
                    canonicalChanges === snapshot.builder.change
                      ? snapshot.builder.carriedRuns()
                      : [],
                  completedTextDeletion,
                  configurationChanged: Boolean(
                    pluginPublication?.configurationChanged
                  ),
                  facts: snapshot.publishesUnknownFacts
                    ? UNKNOWN_FACTS
                    : snapshot.builder.factsFor(canonicalChanges),
                  groupingIntent: snapshot.groupingIntent ?? null,
                  schemas: pluginPublication?.schemas ?? {
                    after: getCompiledEditorSchema(editor),
                    before: getCompiledEditorSchema(editor),
                  },
                  settlement: snapshot.settlement,
                  split: committedSettlementSplit(editor, snapshot, afterValue),
                },
                {
                  previousVersion: snapshot.previousVersion,
                  startedAt: transactionStartedAt,
                  version: snapshot.previousVersion + 1,
                }
              )
            );

            recordCommitCarets(
              change,
              draftContext.baseCaret,
              draftContext.caret
            );
            if (snapshot.slotForks.length > 0) {
              recordCommitSlotForks(change, {
                caretPresentation:
                  draftContext.baseCaret.owner?.presentation ?? null,
                forks: snapshot.slotForks,
              });
            }
            anchorPublication = prepareAnchorPublication(editor, change, () => {
              profileCoreDuration('transaction-publish-anchors', () => {
                beginAnchorTransaction(editor);
                if (!canonicalChanges.empty) {
                  notifyAnchorChanges(
                    editor,
                    canonicalChanges,
                    canonicalIndexes,
                    {
                      commit: change,
                      replace: snapshot.reason === 'replace',
                    }
                  );
                }
                commitAnchorTransaction(editor, undefined, change);
              });
            });
            const admissionChecks = [...(store.admissionChecks ?? [])];
            const transactionGuards = [...(store.guards ?? [])];
            const schemaIdentity =
              pluginSchemaIdentity ?? getEditorSchema(editor).identity();
            const branchSchemaChanged =
              Boolean(pluginPublication) &&
              !jsonEqual(getEditorSchema(editor).identity(), schemaIdentity);
            const runGuards = () => {
              runPreserveRemoteGuard(
                pluginPublication?.schemas.after ??
                  getCompiledEditorSchema(editor),
                {
                  acceptsPropertyValue:
                    getEditorSchema(editor).acceptsPropertyValue,
                  after: afterValue,
                  before: beforeValue,
                  change: canonicalChanges,
                  internalSync:
                    snapshot.annotations.get(branchInternalSync.key)?.value ===
                      true ||
                    snapshot.annotations.get(syncInternalConverge.key)
                      ?.value === true,
                  origin: snapshot.origin,
                  replace: snapshot.reason === 'replace',
                  tags: snapshot.tags,
                }
              );

              return runEditorCommitChecks(
                admissionChecks,
                transactionGuards,
                {
                  after: afterValue,
                  before: beforeValue,
                  change: canonicalChanges,
                  commit: change,
                  effects: snapshot.effects,
                  replace: snapshot.reason === 'replace',
                  schema: schemaIdentity,
                },
                options.ignoreGuardRefusals === true
              );
            };
            const publications = pluginPublication
              ? pluginPublication.withCandidateRegistry(runGuards)
              : runGuards();
            withPluginPublicationRollback(pluginPublication, () =>
              pluginPublication?.commit()
            );
            if (pluginPublication) {
              anchorPublication.initialize(
                afterValue,
                pluginPublication.beforePublish
              );
            }
            prepared = {
              draftRoots,
              beforeValue,
              afterValue,
              branchSchemaChanged,
              canonicalChanges,
              canonicalIndexes,
              beforeSnapshot,
              afterSnapshot,
              change,
              publications,
            };
          } catch (error) {
            transactionFailed = true;
            anchorPublication?.rollback();
            store.draft.preparingCommit = false;
            clearStagedAnchorHistory(editor);
            decrementEditorTransactionDepth(editor);
            pluginPublication?.rollback();
            pluginPublication = undefined;
            for (const restore of snapshot.runtimeIndexRollbacks.values()) {
              restore();
            }
            disposeTransactionSpecContext(editor, draftContext);
            throw error;
          }
          store.draft.preparingCommit = false;
          decrementEditorTransactionDepth(editor);
          const {
            draftRoots,
            beforeValue,
            afterValue,
            afterSnapshot,
            branchSchemaChanged,
            canonicalChanges,
            canonicalIndexes,
            change,
            publications,
          } = prepared;
          const survivingDraftAnchors = disposeTransactionSpecContext(
            editor,
            draftContext,
            { takeDraftAnchors: true }
          );
          if (survivingDraftAnchors) {
            anchorPublication?.adoptDraft(
              survivingDraftAnchors,
              afterValue,
              canonicalIndexes
            );
          }

          const { owner } = store;
          let anchorsPublished = false;
          try {
            withPluginPublicationRollback(pluginPublication, () => {
              profileCoreDuration('transaction-publish-draft', () =>
                publishTransactionDraft(editor, draftContext, draftRoots)
              );
            });
            if (draftContext.specKeyOverlay) {
              promoteSpecNodeKeyOverlay(
                store.owner,
                draftContext.specKeyOverlay
              );
            }
            profileCoreDuration('set-version', () => {
              setVersion(editor, snapshot.previousVersion + 1);
            });
            if ((store.lastCommit?.version ?? -1) < change.version) {
              store.lastCommit = change;
            }
            if (!change.changes.empty) {
              store.editedVersion = snapshot.previousVersion + 1;
            }

            profileCoreDuration('transaction-commit-snapshot', () => {
              setCachedSnapshot(editor, afterSnapshot, MAIN_ROOT_KEY);
              const retainedRoots = new Set([
                ...visitRootNames(snapshot.baseSnapshots),
                ...visitRootNames(snapshot.rootIndexes),
              ]);

              for (const root of retainedRoots) {
                if (
                  root === MAIN_ROOT_KEY ||
                  !Object.hasOwn(draftRoots, root)
                ) {
                  continue;
                }
                const previousRootSnapshot = snapshot.baseSnapshots.get(root);
                const rootSnapshot =
                  getTransactionRunnerHost().getCurrentRootSnapshot(
                    editor,
                    root,
                    previousRootSnapshot,
                    snapshot.rootIndexes.get(root) ??
                      previousRootSnapshot?.index
                  );

                setCachedSnapshot(editor, rootSnapshot, root);
              }
              const committedMain =
                lazyRootOf(afterSnapshot, 'children') ?? afterSnapshot.children;

              store.roots = withRoot(
                getTransactionRunnerHost().getEditorDocumentRoots(editor),
                MAIN_ROOT_KEY,
                committedMain
              );
              if (getCurrentChildrenRoot(editor) === MAIN_ROOT_KEY) {
                store.children = committedMain;
              }
            });

            const committedRoots =
              getTransactionRunnerHost().getEditorDocumentRoots(editor);

            committed = change;
            registerDocumentValueRoots(afterValue, committedRoots);
            COMMIT_DOCUMENT_VALUE_SOURCES.set(change, {
              editor,
              fields: new Map(getStateFieldIdentityMap(editor)),
              meta: getDocumentState(editor),
              records: getEditorDocumentRecords(editor),
              roots: committedRoots,
            });

            advanceStoredRootDirectory(
              owner,
              () =>
                rootsThatCanMoveHolders(
                  canonicalChanges,
                  snapshot.reason === 'replace',
                  afterValue,
                  beforeValue.roots
                ),
              {
                change: snapshot.builder.change,
                directory: snapshot.rootDirectory,
              }
            );
            anchorPublication?.publish();
            anchorsPublished = true;
            recordBranchParentCommit(
              store,
              change,
              () => getEditorDocumentValue(editor),
              snapshot.reason === 'replace' &&
                snapshot.annotations.get(branchInternalSync.key)?.value !==
                  true,
              branchSchemaChanged
            );
          } catch (error) {
            if (!anchorsPublished) anchorPublication?.rollback();
            throw error;
          }
          store.commits.deferredDrains += 1;
          deferredDrainEntered = true;
          const observerSlot = reserveCommitObserver(store, change.version);
          const commitRegistry = getPluginRegistry(owner);
          const publishError: { current: Readonly<{ value: unknown }> | null } =
            { current: null };
          const recordPublishError = (error: unknown) => {
            if (!publishError.current) {
              publishError.current = { value: error };
            } else {
              reportEditorLifecycleError(
                Object.freeze({
                  cause: error,
                  editor,
                  phase: 'after-commit',
                  pluginName: '$editor',
                })
              );
            }
          };
          try {
            let authoredNotified = false;
            let synchronousNotificationError: Readonly<{
              value: unknown;
            }> | null = null;
            const recordSynchronousStep = (step: () => void) => {
              try {
                step();
              } catch (error) {
                if (!synchronousNotificationError) {
                  synchronousNotificationError = { value: error };
                } else {
                  reportEditorLifecycleError(
                    Object.freeze({
                      cause: error,
                      editor,
                      phase: 'after-commit',
                      pluginName: '$editor',
                    })
                  );
                }
              }
            };

            if (!pluginPublication) {
              authoredNotified = true;
              recordSynchronousStep(() => {
                withoutUpdateTagContext(editor, () => {
                  notifyAuthoredCommit(owner, change);
                });
              });
            }
            let flushSpeculativeCommitNotifications: (() => void) | undefined;
            if (store.speculativeRuntime) {
              recordSynchronousStep(() => {
                withoutUpdateTagContext(editor, () => {
                  flushSpeculativeCommitNotifications =
                    store.speculativeRuntime?.onCommit(
                      change,
                      snapshot,
                      beforeValue,
                      afterValue
                    );
                });
              });
            }
            if (store.indexRuntime) {
              recordSynchronousStep(() => {
                withoutUpdateTagContext(editor, () => {
                  store.indexRuntime?.onCommit(change);
                });
              });
            }
            if (flushSpeculativeCommitNotifications) {
              const runSpeculativeNotifications =
                flushSpeculativeCommitNotifications;
              recordSynchronousStep(() => {
                withoutUpdateTagContext(editor, () => {
                  runSpeculativeNotifications();
                });
              });
            }

            store.commits.publishingCommits += 1;
            try {
              let publishFailed = false;

              try {
                withoutUpdateTagContext(editor, () =>
                  options.onAdmission?.(admitted)
                );
              } catch (error) {
                publishFailed = true;
                recordPublishError(error);
              }

              for (const publishPrepared of publications) {
                if (
                  publishFailed &&
                  store.editedVersion > snapshot.previousVersion + 1
                ) {
                  break;
                }
                try {
                  withoutUpdateTagContext(editor, publishPrepared);
                } catch (error) {
                  publishFailed = true;
                  recordPublishError(error);
                }
              }
            } finally {
              store.commits.publishingCommits -= 1;
            }
            const finalizePluginPublication = () => {
              pluginPublication?.finalize();
              if (pluginPublication) {
                seedUniqueMaps(editor);
                pluginPublication.handUninstalls([
                  ...snapshot.pluginReconfigurations.values(),
                ]);
              }
            };

            if (publishError.current) {
              try {
                finalizePluginPublication();
              } catch (error) {
                reportEditorLifecycleError(
                  Object.freeze({
                    cause: error,
                    editor,
                    phase: 'after-commit',
                    pluginName: '$editor',
                  })
                );
              }
            } else {
              finalizePluginPublication();
            }
            if (lawCheckEnabled()) {
              const roots =
                getTransactionRunnerHost().getEditorDocumentRoots(owner);
              const named: Array<readonly [string, ChildrenSource]> = [];

              for (const root of Object.keys(roots)) {
                assertBuiltUniqueMaps(owner, root, rootSourceOf(roots, root));
                if (root !== MAIN_ROOT_KEY) {
                  named.push([root, rootSourceOf(roots, root)]);
                }
              }
              assertRootDirectory(owner, named, store.rootDirectory);
            }

            if (!authoredNotified) {
              recordSynchronousStep(() => {
                withoutUpdateTagContext(editor, () => {
                  notifyAuthoredCommit(owner, change);
                });
              });
            }
            const registered = snapshot.afterCommitHandlers;
            let afterCommitHandlers: readonly MaterializedAfterCommitHandler[] =
              [];

            recordSynchronousStep(() => {
              afterCommitHandlers = materializeAfterCommitHandlers(
                editor,
                change,
                registered
              );
            });

            const commitNotificationError = synchronousNotificationError;
            const failedPublish = publishError.current !== null;

            observerSlot.run = () => {
              const notificationError: {
                current: Readonly<{ value: unknown }> | null;
              } = { current: commitNotificationError };
              const runPostCommitStep = (step: () => void) => {
                try {
                  step();
                } catch (error) {
                  if (!notificationError.current) {
                    notificationError.current = { value: error };
                  } else {
                    reportEditorLifecycleError(
                      Object.freeze({
                        cause: error,
                        editor,
                        phase: 'after-commit',
                        pluginName: '$editor',
                      })
                    );
                  }
                }
              };

              if (failedPublish) {
                store.commits.drainingFailedPublish += 1;
              }
              try {
                runPostCommitStep(() => {
                  withoutUpdateTagContext(editor, () => {
                    runEndedHandlers(editor, registered, 'before');
                  });
                });
                runPostCommitStep(() => {
                  withoutUpdateTagContext(editor, () => {
                    anchorPublication?.notify();
                  });
                });
                runPostCommitStep(() => {
                  withoutUpdateTagContext(editor, () => {
                    if (
                      commitRegistry.nodeChangeListeners.size > 0 ||
                      commitRegistry.textChangeListeners.size > 0 ||
                      hasPluginChangeListeners(editor)
                    ) {
                      profileCoreDuration(
                        'notify-plugin-change-listeners',
                        () => {
                          notifyEditorChangeListeners(
                            editor,
                            change,
                            beforeValue,
                            afterValue,
                            commitRegistry
                          );
                        }
                      );
                    }
                  });
                });
                runPostCommitStep(() => {
                  withoutUpdateTagContext(editor, () => {
                    anchorPublication?.freezeAnchors();
                  });
                });
                runPostCommitStep(() => {
                  withoutUpdateTagContext(editor, () => {
                    profileCoreDuration('notify-listeners', () => {
                      notifyListeners(editor, change, commitRegistry);
                    });
                  });
                });
                runPostCommitStep(() => {
                  withoutUpdateTagContext(editor, () => {
                    profileCoreDuration('run-after-commit-handlers', () => {
                      runAfterCommitHandlers(afterCommitHandlers);
                      runEndedHandlers(editor, registered, 'after');
                    });
                  });
                });
                runPostCommitStep(() => {
                  withoutUpdateTagContext(editor, () => {
                    profileCoreDuration('transaction-flush-post-commit', () => {
                      flushPostCommitNotificationQueue(editor);
                    });
                  });
                });
                runPostCommitStep(() => {
                  withoutUpdateTagContext(editor, () => {
                    pluginPublication?.afterPublish();
                  });
                });
              } finally {
                if (failedPublish) {
                  store.commits.drainingFailedPublish -= 1;
                }
              }
              if (notificationError.current) {
                throw notificationError.current.value;
              }
            };
            observerSlot.ready = true;
          } finally {
            if (!observerSlot.ready) {
              observerSlot.cancelled = true;
              try {
                drainCommitObservers(owner);
              } catch (error) {
                reportEditorLifecycleError(
                  Object.freeze({
                    cause: error,
                    editor,
                    phase: 'after-commit',
                    pluginName: '$editor',
                  })
                );
              }
            }
          }
          if (publishError.current) {
            try {
              drainCommitObservers(owner);
            } catch (error) {
              reportEditorLifecycleError(
                Object.freeze({
                  cause: error,
                  editor,
                  phase: 'after-commit',
                  pluginName: '$editor',
                })
              );
            }
            throw publishError.current.value;
          }
          drainCommitObservers(owner);
        }
      }
    }
  } catch (error) {
    transactionError = { value: error };
  }
  if (options.speculative) options.speculative.committed = committed !== null;
  if (options.outcome) options.outcome.committed = committed !== null;
  if (deferredDrainEntered) {
    store.commits.deferredDrains -= 1;
  }
  let drainError: Readonly<{ value: unknown }> | null = null;

  if (options.speculative && committed === null) {
    if (store.commits.afterOpenDrafts === draftsBefore) {
      store.commits.afterOpenDrafts.splice(draftCountBefore);
    } else {
      store.commits.afterOpenDrafts = [];
    }
  } else {
    try {
      drainAfterOpenDrafts(editor);
    } catch (error) {
      drainError = { value: error };
    }
  }

  if (transactionError) {
    if (
      committed === null &&
      transactionError.value instanceof EditorRefusalError
    ) {
      const { refusal } = transactionError.value;

      if (options.speculative) {
        options.speculative.refusal = refusal;
      } else if (options.outcome) {
        options.outcome.refused = true;
        options.outcome.refusal = refusal;
      } else if (
        transactionError.value instanceof EditorRecordConstraintError
      ) {
        options.onRefusal?.(refusal);
        publishEditorRefusal(editor, refusal);
        if (drainError) throw drainError.value;
        throw transactionError.value;
      } else {
        options.onRefusal?.(refusal);
        publishEditorRefusal(editor, refusal);
      }
      if (drainError) throw drainError.value;

      return undefined;
    }
    if (drainError) {
      reportEditorLifecycleError(
        Object.freeze({
          cause: drainError.value,
          editor,
          phase: 'after-commit',
          pluginName: '$editor',
        })
      );
    }

    throw transactionError.value;
  }
  if (drainError) throw drainError.value;

  return answer;
};

const isEditorCanRefusal = (error: unknown): boolean =>
  error instanceof EditorRefusalError ||
  error instanceof EditorSchemaValidationError ||
  error instanceof TransferRefusalError ||
  error instanceof EditorReadOnlyError ||
  error instanceof EditorLensError;

const createDryRunRootSnapshot = (
  owner: Editor,
  afterValue: EditorDocumentValue,
  snapshot: TransactionSnapshot,
  draftContext: TransactionSpecContext,
  beforeSnapshot: EditorSnapshot,
  mainRootChanged: boolean
): EditorSnapshot => {
  if (!mainRootChanged) {
    return getTransactionRunnerHost().getSelectionOnlySnapshot(
      owner,
      beforeSnapshot,
      snapshot.previousVersion + 1
    );
  }

  const selection =
    draftContext.caret.root === MAIN_ROOT_KEY
      ? cloneValue(draftContext.caret.selection)
      : null;
  const afterRoot = valueRootIndex(afterValue, MAIN_ROOT_KEY);
  let cachedIndex = snapshot.rootIndexes.get(MAIN_ROOT_KEY);
  const nextSnapshot: Record<string, unknown> = {
    selection,
    version: snapshot.previousVersion + 1,
  };

  Object.defineProperty(nextSnapshot, 'children', {
    enumerable: true,
    get: () => afterValue.children,
  });
  Object.defineProperty(nextSnapshot, 'index', {
    enumerable: true,
    get: () => (cachedIndex ??= snapshotIndexOf(owner, afterRoot.nodes)),
  });

  return Object.freeze(nextSnapshot) as unknown as EditorSnapshot;
};

const buildDryRunCommit = (
  owner: Editor,
  snapshot: TransactionSnapshot & { previousSnapshot: EditorSnapshot },
  draftContext: TransactionSpecContext
) => {
  const draftValue = snapshot.builder.value as EditorDocumentValue;
  const draftRoots = rootsOfValue(draftValue);
  const beforeValue = Object.freeze(
    getChangeValue(snapshot.roots, snapshot.records)
  ) as EditorDocumentValue;
  const afterValue = Object.freeze(
    getChangeValue(draftRoots, getValueRecords(draftValue))
  ) as EditorDocumentValue;
  const canonicalChanges = snapshot.activeChange.change;
  const { previousSnapshot } = snapshot;
  const beforeSnapshot =
    snapshot.childrenRoot === MAIN_ROOT_KEY
      ? previousSnapshot
      : getTransactionRunnerHost().getTransactionBeforeRootSnapshot(
          owner,
          snapshot,
          MAIN_ROOT_KEY
        );
  const mainRootChanged =
    !!getInternalDocumentRootChange(canonicalChanges, MAIN_ROOT_KEY) ||
    canonicalChanges.createRoots.has(MAIN_ROOT_KEY) ||
    canonicalChanges.deleteRoots.has(MAIN_ROOT_KEY);
  const afterSnapshot = createDryRunRootSnapshot(
    owner,
    afterValue,
    snapshot,
    draftContext,
    beforeSnapshot,
    mainRootChanged
  );
  const schema = getCompiledEditorSchema(owner);
  const commit = createEditorCommit(
    {
      ...buildCommonCommitFields(
        owner,
        snapshot,
        draftContext,
        beforeSnapshot,
        afterSnapshot,
        beforeValue,
        afterValue,
        canonicalChanges
      ),
      configurationChanged: false,
      groupingIntent: null,
      schemas: {
        after: schema,
        before: schema,
      },
    },
    {
      previousVersion: snapshot.previousVersion,
      startedAt: 0,
      version: snapshot.previousVersion + 1,
    }
  );

  return {
    afterValue,
    beforeValue,
    canonicalChanges,
    commit,
  };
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

export const runEditorCan = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>,
  fn: (transaction: EditorCanTransaction<V, TPlugins>) => boolean | void,
  options: InternalEditorCanOptions = {}
): boolean => {
  const owner = getEditorRuntimeOwner(editor);

  assertEditorNotDestroyed(owner);
  assertPluginPublicationInactive(owner);

  if (isDocumentView(editor) || getEditorViewState(editor, 'readOnly')) {
    return false;
  }

  const store = getOwnerStore(owner);
  const targetRoot = options.root ?? MAIN_ROOT_KEY;
  const savedDraft = {
    depth: store.draft.depth,
    inCommandFrame: store.draft.inCommandFrame,
    inDocumentReplacement: store.draft.inDocumentReplacement,
    movingSelection: store.draft.movingSelection,
    placements: store.draft.placements,
    preparingCommit: store.draft.preparingCommit,
    specContexts: store.draft.specContexts,
    specDraftReadDepth: store.draft.specDraftReadDepth,
  };
  const savedAfterOpenDrafts = store.commits.afterOpenDrafts;
  const savedAfterOpenDraftsLength = savedAfterOpenDrafts.length;

  store.draft.depth = 0;
  store.draft.inCommandFrame = false;
  store.draft.inDocumentReplacement = false;
  store.draft.movingSelection = false;
  store.draft.placements = undefined;
  store.draft.preparingCommit = false;
  store.draft.specContexts = [];
  store.draft.specDraftReadDepth = 0;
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
                    activeChildrenRoot: targetRoot,
                    activeReadViewWrapper: undefined,
                    activeUpdateRoot: targetRoot,
                    documentViewReadDepth: 0,
                    readProjection: undefined,
                    readProjectionRoot: undefined,
                    readSelection: undefined,
                    routedCallerScope: undefined,
                    viewReadRoot: undefined,
                  },
                  () =>
                    withUpdateTagContext(owner, options.tags ?? [], () => {
                      const draftContext = createEditorUpdateDraftContext(
                        owner,
                        options.placement ?? null,
                        { dryRun: true }
                      );
                      const snapshot = requireCommittedTransactionSnapshot(
                        draftContext.snapshot
                      );

                      if (options.skipCorrections) {
                        snapshot.skipCorrections = true;
                      }
                      if (options.origin !== undefined) {
                        snapshot.origin = options.origin;
                      }

                      incrementEditorTransactionDepth(owner, 0);

                      try {
                        const tx = getTransactionRunnerHost().getUpdateView(
                          owner
                        ) as unknown as EditorCanTransaction<V, TPlugins>;
                        const answer = fn(tx);

                        assertSynchronousTransactionAuthorResult(answer);
                        if (answer === false) {
                          return false;
                        }

                        const keepReplacementAnnotation =
                          snapshot.annotations.get(documentReplacement.key)
                            ?.value === true;

                        if (keepReplacementAnnotation) {
                          store.draft.inDocumentReplacement = true;
                        }
                        try {
                          reconcileStagedSharedFields(owner, snapshot);
                          finalizeWithoutOrphanedRoots(owner);

                          const hasDocumentChange =
                            !snapshot.activeChange.change.empty;

                          if (draftContext.changed && hasDocumentChange) {
                            runEditorRecordCommitHooks(
                              owner,
                              snapshot,
                              getTransactionRunnerHost().getUpdateView(owner)
                            );
                          }

                          if (
                            draftContext.changed &&
                            !snapshot.skipCorrections &&
                            hasDocumentChange &&
                            getPluginRegistry(owner).corrections.size > 0
                          ) {
                            runTransactionCorrections(owner);
                          }

                          reconcileStagedSharedFields(owner, snapshot);
                          finalizeWithoutOrphanedRoots(owner);
                        } finally {
                          if (keepReplacementAnnotation) {
                            store.draft.inDocumentReplacement = false;
                          }
                        }

                        snapshot.token.active = false;

                        const keepBeforeCommit =
                          snapshot.annotations.get(documentReplacement.key)
                            ?.value === true;

                        if (keepBeforeCommit) {
                          store.draft.inDocumentReplacement = true;
                        }
                        try {
                          runRecordConstraintCommitEnforcement(
                            owner,
                            snapshot,
                            false
                          );
                          const confined = activeProposeOnly(owner);

                          if (confined) {
                            assertProposeOnlyRecordChanges(
                              snapshot.builder.change,
                              snapshot.records,
                              getValueRecords(snapshot.builder.value),
                              confined.authorId,
                              getCompiledEditorSchema(owner)
                            );
                          }
                          runEditorDocumentRecorder(owner);
                          admitTransactionDraft(owner);
                          reconcileStagedSharedFields(owner, snapshot, {
                            notifyTransactionListeners: false,
                          });
                          syncDirtySharedStateKeys(
                            snapshot,
                            snapshot.records,
                            getValueRecords(snapshot.builder.value)
                          );
                        } finally {
                          if (keepBeforeCommit) {
                            store.draft.inDocumentReplacement = false;
                          }
                        }

                        store.draft.preparingCommit = true;
                        try {
                          const beforeDoc = getChangeValue(
                            snapshot.roots,
                            snapshot.records
                          ) as EditorDocumentValue;

                          runEditorDraftGuards(
                            owner,
                            'recorded',
                            snapshot.builder.value as EditorDocumentValue,
                            undefined,
                            {
                              before: beforeDoc,
                              change: snapshot.builder.change,
                              replayOrigin: getActiveHistoryReplayOrigin(owner),
                            }
                          );

                          const activeLensDraft = store.draft
                            .activeLensDraft as
                            | ActiveLensDraftScope
                            | undefined;

                          if (activeLensDraft) {
                            activeLensDraft.session.verifyCanonicalTransition(
                              activeLensDraft.beforeDoc,
                              snapshot.builder.value as EditorDocumentValue,
                              activeLensDraft.beforeSessionRecords,
                              getEditorSessionRecords(owner),
                              snapshot.builder.change,
                              {
                                afterMeta: draftContext.documentState,
                                authorizedRecordCreates:
                                  activeLensDraft.authorizedRecordCreates,
                                authorizedRecordDrops:
                                  activeLensDraft.authorizedRecordDrops,
                                beforeMeta: snapshot.documentState,
                                beforeSnapshot: activeLensDraft.beforeSnapshot,
                              }
                            );
                          }
                        } finally {
                          store.draft.preparingCommit = false;
                        }

                        const { speculativeCaret } = draftContext;

                        if (speculativeCaret) {
                          const hasSelectionOrDocumentMutation =
                            !snapshot.activeChange.change.empty ||
                            draftContext.selectionWritten ||
                            draftContext.caret !==
                              speculativeCaret.writtenCaret;
                          const hasRealMutation =
                            hasSelectionOrDocumentMutation ||
                            snapshot.effects.length > 0 ||
                            snapshot.annotations.size > 0 ||
                            snapshot.pluginReconfigurations.size > 0 ||
                            snapshot.dirtyStateKeys.size > 0;
                          const keepSpeculativeCaret =
                            speculativeCaret.requiresDocumentChange
                              ? hasSelectionOrDocumentMutation
                              : hasRealMutation;

                          if (!keepSpeculativeCaret) {
                            draftContext.caret = speculativeCaret.caret;
                            if (!hasRealMutation) {
                              draftContext.changed = speculativeCaret.changed;
                            }
                            if (speculativeCaret.hadTypedRecord) {
                              DRAFT_TYPED_MARKS.set(
                                draftContext,
                                speculativeCaret.typedRecord
                              );
                            } else {
                              DRAFT_TYPED_MARKS.delete(draftContext);
                            }
                          }
                        }

                        const changed =
                          draftContext.changed &&
                          hasTransactionNetChanges(owner, snapshot);

                        if (answer !== true && !changed) {
                          return false;
                        }

                        const admissionChecks = [
                          ...(store.admissionChecks ?? []),
                        ];

                        const compiledSchema = getCompiledEditorSchema(owner);

                        if (
                          admissionChecks.length > 0 ||
                          Boolean(compiledSchema?.closedLocalWrites)
                        ) {
                          store.draft.preparingCommit = true;
                          try {
                            const {
                              afterValue,
                              beforeValue,
                              canonicalChanges,
                              commit,
                            } = buildDryRunCommit(
                              owner,
                              snapshot,
                              draftContext
                            );
                            runPreserveRemoteGuard(compiledSchema, {
                              acceptsPropertyValue:
                                getEditorSchema(owner).acceptsPropertyValue,
                              after: afterValue,
                              before: beforeValue,
                              change: canonicalChanges,
                              internalSync:
                                snapshot.annotations.get(branchInternalSync.key)
                                  ?.value === true ||
                                snapshot.annotations.get(
                                  syncInternalConverge.key
                                )?.value === true,
                              origin: snapshot.origin,
                              replace: snapshot.reason === 'replace',
                              tags: snapshot.tags,
                            });
                            if (admissionChecks.length > 0) {
                              runEditorCommitChecks(
                                admissionChecks,
                                [],
                                {
                                  after: afterValue,
                                  before: beforeValue,
                                  change: canonicalChanges,
                                  commit,
                                  effects: snapshot.effects,
                                  replace: snapshot.reason === 'replace',
                                  schema: getEditorSchema(owner).identity(),
                                },
                                false
                              );
                            }
                          } finally {
                            store.draft.preparingCommit = false;
                          }
                        }

                        return true;
                      } catch (error) {
                        if (isEditorCanRefusal(error)) {
                          if (error instanceof EditorRefusalError) {
                            options.onRefusal?.(error.refusal);
                          }

                          return false;
                        }
                        throw error;
                      } finally {
                        endEditorTransactionDraftGuards(owner);
                        decrementEditorTransactionDepth(owner);
                        clearStagedAnchorHistory(owner);
                        for (const restore of snapshot.runtimeIndexRollbacks.values()) {
                          restore();
                        }
                        disposeTransactionSpecContext(owner, draftContext);
                      }
                    })
                )
              )
            )
          )
        )
      )
    );
  } finally {
    store.dryRunDepth -= 1;
    store.draft.depth = savedDraft.depth;
    store.draft.inCommandFrame = savedDraft.inCommandFrame;
    store.draft.inDocumentReplacement = savedDraft.inDocumentReplacement;
    store.draft.movingSelection = savedDraft.movingSelection;
    store.draft.placements = savedDraft.placements;
    store.draft.preparingCommit = savedDraft.preparingCommit;
    store.draft.specContexts = savedDraft.specContexts;
    store.draft.specDraftReadDepth = savedDraft.specDraftReadDepth;
    if (store.commits.afterOpenDrafts === savedAfterOpenDrafts) {
      store.commits.afterOpenDrafts.splice(savedAfterOpenDraftsLength);
    } else {
      store.commits.afterOpenDrafts = savedAfterOpenDrafts;
      savedAfterOpenDrafts.splice(savedAfterOpenDraftsLength);
    }
    syncActiveSpecKeyOverlay(owner);
  }
};

export const createRootFitTransactionSpec = (
  editor: Editor,
  root: RootKey,
  content: readonly Descendant[],
  selection?: NonNullable<Selection>
) => {
  const [kept] = keepElementIds(editor, [
    [valueRoot(getActiveDocumentChangeBuilder(editor).value, root), content],
  ]);
  const input = ContentSlice.closed(kept);
  let applicable = false;
  const spec = createTransactionSpec(editor, () => {
    applicable = getEditorSchema(editor).fit(input, {
      apply: (step, mappedSelection) => {
        applyDocumentChangeStep(
          editor,
          step,
          mappedSelection ? { selection: { root, value: mappedSelection } } : {}
        );
      },
      builder: getActiveDocumentChangeBuilder(editor),
      target: {
        kind: 'root',
        root,
        ...(selection ? { selection } : {}),
      },
    });
  });

  if (!applicable) {
    const current = getActiveDocumentChangeBuilder(editor)
      .value as EditorDocumentValue;
    const candidate = deriveValue<JsonEditorValue>(
      current,
      root === MAIN_ROOT_KEY
        ? { children: input.content }
        : { roots: { ...current.roots, [root]: input.content } }
    );

    const schema: InternalEditorSchemaApi = getEditorSchema(editor);

    schema.assertDocument(candidate);
    return createTransactionSpec(editor, () => {
      const builder = getActiveDocumentChangeBuilder(editor);
      const currentRoot =
        readDocumentRootChildren(builder.value as EditorDocumentValue, root) ??
        [];
      const step = builder.replaceChildren(
        root,
        [],
        0,
        currentRoot.length,
        input.content
      );

      applyDocumentChangeStep(
        editor,
        step,
        selection ? { selection: { root, value: selection } } : {}
      );
    });
  }

  return spec;
};

type DirectSnapshotInput = Exclude<SnapshotInput, PersistedDocument>;

const rejectSnapshotShape = (issue: EditorDocumentShapeIssue): never => {
  throw new TypeError(getEditorDocumentShapeIssueMessage(issue));
};

/** Read a snapshot's or envelope's admitted fields, without matching schemas. */
const readSnapshotRecord = (input: unknown) => {
  if (!isEnvelopeInput(input)) {
    return {
      document: readDocumentRecord(
        input,
        EDITOR_SNAPSHOT_FIELDS,
        rejectSnapshotShape
      ),
      envelope: undefined,
    };
  }

  const envelope = readPersistedEnvelope(input);

  return {
    document: readDocumentRecord(
      envelope.document,
      EDITOR_DOCUMENT_FIELDS,
      rejectEditorRecord('Persisted document')
    ),
    envelope,
  };
};

const stripExplicitSelectionRoot = (
  selection: EditorSelection
): EditorSelection => {
  switch (selection.kind) {
    case 'node': {
      return SelectionApi.nodes(selection.paths, {
        anchorPath: selection.anchorPath,
        focusPath: selection.focusPath,
        mode: selection.mode,
      });
    }

    case 'grid': {
      return SelectionApi.grid({
        anchorCellPath: selection.anchorCellPath,
        focusCellPath: selection.focusCellPath,
      });
    }

    case 'multi-range': {
      return Object.freeze({
        ...selection,
        ranges: Object.freeze(
          selection.ranges.map((range) =>
            Object.freeze({
              anchor: stripLocationRoots(range.anchor),
              focus: stripLocationRoots(range.focus),
            })
          )
        ) as typeof selection.ranges,
      });
    }

    case 'record': {
      return selection;
    }

    case 'text': {
      return {
        ...selection,
        anchor: stripLocationRoots(selection.anchor),
        focus: stripLocationRoots(selection.focus),
      };
    }

    default: {
      const _exhaustive: never = selection;

      return _exhaustive;
    }
  }
};

const readDirectSnapshotInput = (
  editor: Editor,
  transformedInput: SnapshotInput,
  options?: Readonly<{ exactSchema?: boolean }>
): Readonly<{
  compatibleSchemaMismatch?: CompatibleSchemaMismatch;
  input: DirectSnapshotInput;
}> => {
  const { document, envelope } = readSnapshotRecord(transformedInput);

  if (!envelope) return { input: document as DirectSnapshotInput };

  const source = envelope.schema;
  const current = getEditorSchema(editor).identity();
  const exact = areEditorSchemaIdentitiesEqual(source, current);
  const allowed = options?.exactSchema
    ? exact
    : isPersistedSchemaCompatible(source, current);

  if (!allowed) {
    throw createSchemaMismatchError(source, current);
  }

  const selection =
    envelope.selection === undefined
      ? {}
      : { selection: envelope.selection as PersistedSelection };
  const compatibleSchemaMismatch = exact ? undefined : { current, source };

  if (!Object.hasOwn(document, 'records')) {
    return {
      compatibleSchemaMismatch,
      input: deriveValue(document as DirectSnapshotInput, selection),
    };
  }

  // Saved records stay unread here, so only the open that adopts them loads them.
  const { records, ...fields } = document as DirectSnapshotInput;

  return {
    compatibleSchemaMismatch,
    input: { ...fields, records, ...selection },
  };
};

export const deserializeLocalAndLegacySharedMeta = (
  editor: Editor,
  meta: Readonly<Record<string, unknown>> | undefined,
  options: Readonly<{ markHydrated?: boolean }> = {}
): Readonly<{
  legacySharedMeta: Record<string, unknown>;
  localMeta: Record<string, unknown>;
}> => {
  const identityMap = getStateFieldIdentityMap(editor);
  const installed = getStateFieldMap(editor);
  const decoded = decodeMetaEntries(meta, identityMap, (_key, value) =>
    cloneFrozen(value)
  );
  const localMeta: Record<string, unknown> = {};
  const legacySharedMeta: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(decoded)) {
    const field = identityMap.get(key);
    const runtime = field ? getStateFieldRuntime(field) : undefined;

    if (runtime?.collab === 'shared') {
      legacySharedMeta[key] = value;
      if (options.markHydrated) markStateFieldHydrated(editor, key);
      continue;
    }

    if (value !== undefined) {
      localMeta[key] = value;
    }
    if (options.markHydrated && field) markStateFieldHydrated(editor, key);
  }

  for (const [key, field] of installed) {
    if (getStateFieldRuntime(field).collab === 'shared') {
      if (options.markHydrated) markStateFieldHydrated(editor, key);
      continue;
    }
    if (Object.hasOwn(localMeta, key)) continue;
    const initial = resolveStateFieldInitial(field);

    if (initial !== undefined) localMeta[key] = cloneFrozen(initial);
    if (options.markHydrated) markStateFieldHydrated(editor, key);
  }

  return { legacySharedMeta, localMeta };
};

export const migrateLegacySharedMetaToRecords = (
  editor: Editor,
  records: RecordStore,
  legacySharedMeta: Readonly<Record<string, unknown>>
): RecordStore => {
  const identityMap = getStateFieldIdentityMap(editor);
  let nextRecords = records;

  for (const [key, value] of Object.entries(legacySharedMeta)) {
    const field = identityMap.get(key);

    if (!field) continue;
    const runtime = getStateFieldRuntime(field);

    if (runtime.collab !== 'shared') continue;
    const fromRecords = readSharedFieldFromRecords(field, nextRecords);
    if (fromRecords.found || fromRecords.hasRaw) continue;

    nextRecords = liftLegacySharedMetaRecord(nextRecords, field, value);
  }

  return nextRecords;
};

const keepSnapshotIds = (
  editor: Editor,
  input: DirectSnapshotInput
): Pick<DirectSnapshotInput, 'children' | 'roots'> => {
  const inputRoots = isRecord(input.roots) ? Object.entries(input.roots) : [];

  if (
    !Array.isArray(input.children) ||
    (input.roots !== undefined && !isRecord(input.roots)) ||
    !inputRoots.every(([, nodes]) => Array.isArray(nodes))
  ) {
    return input;
  }

  const current = getActiveDocumentChangeBuilder(editor).value;
  const [children, ...roots] = keepElementIds(editor, [
    [current.children, input.children],
    ...inputRoots.map(
      ([root, nodes]) =>
        [readNamedRootChildren(current.roots, root) ?? [], nodes] as const
    ),
  ]);

  return children === input.children &&
    roots.every((nodes, at) => nodes === inputRoots[at][1])
    ? input
    : {
        children,
        ...(input.roots === undefined
          ? {}
          : {
              roots: Object.fromEntries(
                inputRoots.map(([root], at) => [root, roots[at]])
              ),
            }),
      };
};

export const replaceTransformedSnapshot = (
  editor: Editor,
  transformedInput: SnapshotInput,
  replacedRoot?: RootKey,
  options?: ValueReplaceOptions
) => {
  const apply = () => {
    const replaceRecords = options?.records === 'replace';

    if (
      replaceRecords &&
      replacedRoot === undefined &&
      isBoundToSharedRoom(editor)
    ) {
      throw new Error(
        'Cannot replace document records while bound to a shared room.'
      );
    }

    const { compatibleSchemaMismatch, input: snapshotInput } =
      readDirectSnapshotInput(editor, transformedInput);
    const { children, roots } = keepSnapshotIds(editor, snapshotInput);
    const transaction = getTransactionSnapshot(editor);
    const explicitSelection =
      snapshotInput.selection !== undefined &&
      snapshotInput.selection !== null &&
      snapshotInput.selection !== 'start' &&
      snapshotInput.selection !== 'end'
        ? snapshotInput.selection
        : null;
    if (
      explicitSelection !== null &&
      !SelectionApi.isSelection(explicitSelection)
    ) {
      assertSelectionSupported(editor, explicitSelection);
    }
    const selectedRoot =
      replacedRoot ??
      (explicitSelection !== null
        ? (SelectionApi.root(explicitSelection) ?? MAIN_ROOT_KEY)
        : MAIN_ROOT_KEY);
    assertDocumentRootKey(selectedRoot);
    const rawFitInput = {
      children: children as Value,
      ...(snapshotInput.meta === undefined ? {} : { meta: snapshotInput.meta }),
      ...(roots === undefined
        ? {}
        : { roots: roots as Record<RootKey, Value> }),
    };
    const editorSchema: InternalEditorSchemaApi = getEditorSchema(editor);
    let fitted: EditorDocumentValue;

    if (compatibleSchemaMismatch) {
      let report: ReturnType<typeof editorSchema.fitDocumentRawWithReport>;

      try {
        report = editorSchema.fitDocumentRawWithReport(rawFitInput);
      } catch (error) {
        throw createSchemaMismatchError(
          compatibleSchemaMismatch.source,
          compatibleSchemaMismatch.current,
          { cause: error }
        );
      }
      if (hasIncompatiblePersistedRepair(report.repairs)) {
        throw createSchemaMismatchError(
          compatibleSchemaMismatch.source,
          compatibleSchemaMismatch.current
        );
      }
      fitted = report.document;

      const compiled = getCompiledEditorSchema(editor);
      const candidateRecords = hasValueRecords(snapshotInput)
        ? collectValueRecords(snapshotInput, compiled?.recordSets ?? new Map())
        : null;

      if (candidateRecords) {
        assertNoDroppedInputRecords(
          snapshotInput,
          candidateRecords,
          compatibleSchemaMismatch
        );
      }
      const filled =
        loadElementIds(compiled, fitted, null).fill(fitted, {
          omitChange: true,
        })?.value ?? fitted;
      const candidate = candidateRecords
        ? withValueRecords(filled, candidateRecords)
        : filled;
      const admission = editorDocumentAdmission(editor);
      const probedAfter =
        admission?.load(candidate, compiled)?.value ?? candidate;

      assertCompatiblePostFitAdmission(
        candidate,
        probedAfter,
        compiled,
        compatibleSchemaMismatch,
        candidateRecords ?? undefined
      );
      try {
        editorSchema.assertDocument(candidate);
      } catch (error) {
        throw createSchemaMismatchError(
          compatibleSchemaMismatch.source,
          compatibleSchemaMismatch.current,
          { cause: error }
        );
      }
    } else {
      fitted = editorSchema.fitDocumentRaw(rawFitInput);
    }
    const representationSelection =
      explicitSelection !== null
        ? stripExplicitSelectionRoot(explicitSelection)
        : null;
    const selectedInputChildren =
      selectedRoot === MAIN_ROOT_KEY
        ? children
        : readNamedRootChildren(roots, selectedRoot);
    const protectedInlineSpacerPaths =
      representationSelection && RangeApi.isRange(representationSelection)
        ? getProtectedInlineSpacerEntries(editor, selectedInputChildren ?? [], [
            representationSelection.anchor,
            representationSelection.focus,
          ]).map(({ path }) => path)
        : [];
    const previousReason = transaction?.reason;
    if (transaction) {
      transaction.reason = 'replace';
      transaction.protectedInlineSpacerPaths.set(
        selectedRoot,
        protectedInlineSpacerPaths
      );
    }

    try {
      const fittedRoots: Record<string, readonly Descendant[]> = {
        [MAIN_ROOT_KEY]: fitted.children,
        ...fitted.roots,
      };
      const currentRoots =
        getTransactionRunnerHost().getEditorDocumentRoots(editor);

      const createdRoots: Array<readonly [string, readonly JsonNode[]]> = [];
      const modifiedRootChanges = new Map<string, RootChange>();

      for (const root of Object.keys(fittedRoots).sort((left, right) =>
        left === MAIN_ROOT_KEY
          ? -1
          : right === MAIN_ROOT_KEY
            ? 1
            : left.localeCompare(right)
      )) {
        if (replacedRoot !== undefined && root !== replacedRoot) continue;
        const mapsSelection =
          root === selectedRoot &&
          !!selectedInputChildren &&
          !!representationSelection;

        if (mapsSelection) {
          applyTransactionSpec(
            editor,
            createRootFitTransactionSpec(
              editor,
              root,
              selectedInputChildren,
              representationSelection
            )
          );
          continue;
        }

        const builder = getActiveDocumentChangeBuilder(editor);
        const nextChildren = (readNamedRootChildren(fittedRoots, root) ??
          []) as readonly JsonNode[];

        if (
          root !== MAIN_ROOT_KEY &&
          !Object.hasOwn(builder.value.roots ?? {}, root)
        ) {
          createdRoots.push([root, nextChildren]);
          continue;
        }

        const rootChange = reconcileRootChangeWithoutIdMutation(
          builder.getIndex(root),
          nextChildren
        );

        if (rootChange.empty) continue;
        modifiedRootChanges.set(root, rootChange);
      }

      if (createdRoots.length > 0) {
        applyDocumentChangeStep(
          editor,
          getActiveDocumentChangeBuilder(editor).createRoots(createdRoots)
        );
      }
      if (modifiedRootChanges.size > 0) {
        applyDocumentChangeStep(
          editor,
          getActiveDocumentChangeBuilder(editor).apply(
            createInternalDocumentChange(modifiedRootChanges),
            { origin: 'slice' }
          )
        );
      }

      finalizeWithoutOrphanedRoots(editor);

      const removedRoots =
        replacedRoot === undefined
          ? Object.keys(currentRoots)
              .sort()
              .filter(
                (root) =>
                  root !== MAIN_ROOT_KEY &&
                  !Object.hasOwn(fittedRoots, root) &&
                  Object.hasOwn(
                    getTransactionRunnerHost().getEditorDocumentRoots(editor),
                    root
                  )
              )
          : [];

      if (removedRoots.length > 0) {
        applyDocumentChangeStep(
          editor,
          getActiveDocumentChangeBuilder(editor).deleteRoots(removedRoots)
        );
      }

      if (replacedRoot === undefined) {
        const { legacySharedMeta, localMeta } =
          deserializeLocalAndLegacySharedMeta(editor, fitted.meta);

        const previousMeta = getDocumentState(editor) ?? {};

        for (const key of new Set([
          ...Object.keys(previousMeta),
          ...Object.keys(localMeta),
        ])) {
          setStateValueByKey(editor, key, getOwnStateValue(localMeta, key));
        }
        // Records are never removed while a room is live, since content a peer
        // writes at the same time can still name them, so a replacement's
        // records add to the editor's by default. Explicit `records: 'replace'`
        // drops stale non-retained records for local rewind/restore workflows.
        const inputRecords = hasValueRecords(snapshotInput)
          ? getValueRecords(snapshotInput)
          : EMPTY_RECORD_STORE;

        assertRecordMetaSet(inputRecords);

        if (hasValueRecords(snapshotInput) || replaceRecords) {
          const compiledRecordSets = getCompiledEditorSchema(editor).recordSets;

          for (const set of Object.keys(inputRecords)) {
            if (compiledRecordSets.get(set)?.scope === 'session') {
              throw new Error(
                `Session record set "${set}" cannot be loaded through value.replace.`
              );
            }
          }

          const allOps = recordOpsBetween(
            getEditorDocumentRecords(editor),
            inputRecords
          );
          const mutableRecordSteps: Array<
            import('./change/v4/types').V4RecordStep
          > = [];
          const emittedMutableKeys = new Set<string>();
          const immutableOps = new Map<string, Map<string, string | null>>();
          const preserveIncomingMeta = !isBoundToSharedRoom(editor);

          for (const [set, entries] of allOps) {
            if (set === V4_REGISTER_SET || set === 'record-meta') continue;

            const spec = compiledRecordSets.get(set);
            if (replaceRecords && spec?.history === 'retain') continue;
            const dropMissing = replaceRecords;

            if (spec?.mutable) {
              const inputSetVer = getRecordSetVersion(inputRecords, set);

              for (const [id, json] of entries) {
                if (json === null) {
                  if (!dropMissing) continue;
                  emittedMutableKeys.add(recordMetaKey(set, id));
                  mutableRecordSteps.push({
                    action: 'drop',
                    id,
                    op: 'patch_record',
                    recordSet: set,
                    writeId:
                      getCompiledEditorSchema(editor).elementIdMint.next(),
                  });
                  continue;
                }
                const rec = readRecord(inputSetVer, id);

                if (!rec) continue;
                const incomingMeta = preserveIncomingMeta
                  ? readRecordMeta(inputRecords, set, id)
                  : null;

                emittedMutableKeys.add(recordMetaKey(set, id));
                mutableRecordSteps.push({
                  action: 'put',
                  ...(incomingMeta?.fields &&
                  Object.keys(incomingMeta.fields).length > 0
                    ? { fieldWriteIds: incomingMeta.fields }
                    : {}),
                  id,
                  op: 'patch_record',
                  record: rec,
                  recordSet: set,
                  writeId:
                    incomingMeta?.baseWriteId ??
                    getCompiledEditorSchema(editor).elementIdMint.next(),
                });
              }
            } else {
              const puts = new Map<string, string | null>();

              for (const [id, json] of entries) {
                if (json !== null || dropMissing) puts.set(id, json);
              }
              if (puts.size > 0) immutableOps.set(set, puts);
            }
          }

          if (preserveIncomingMeta) {
            const metaEntries = allOps.get('record-meta');

            if (metaEntries) {
              for (const [metaKey, json] of metaEntries) {
                if (json === null || emittedMutableKeys.has(metaKey)) continue;
                const parsed = parseRecordMetaKey(metaKey);

                if (!parsed) continue;
                const { id, recordSet } = parsed;

                const spec = compiledRecordSets.get(recordSet);

                if (!spec?.mutable) continue;
                if (replaceRecords && spec.history === 'retain') continue;
                const rec = readRecord(
                  getRecordSetVersion(inputRecords, recordSet),
                  id
                );

                if (!rec) continue;
                const incomingMeta = readRecordMeta(
                  inputRecords,
                  recordSet,
                  id
                );

                if (!incomingMeta) continue;
                emittedMutableKeys.add(metaKey);
                mutableRecordSteps.push({
                  action: 'put',
                  ...(incomingMeta.fields &&
                  Object.keys(incomingMeta.fields).length > 0
                    ? { fieldWriteIds: incomingMeta.fields }
                    : {}),
                  id,
                  op: 'patch_record',
                  record: rec,
                  recordSet,
                  writeId: incomingMeta.baseWriteId,
                });
              }
            }
          }

          if (immutableOps.size > 0) {
            applyDocumentChange(
              editor,
              createInternalDocumentChange(new Map(), { records: immutableOps })
            );
          }
          if (mutableRecordSteps.length > 0) {
            applyDocumentChange(
              editor,
              createRegisterDocumentChange(mutableRecordSteps)
            );
          }
        }

        assertSharedStateRecordSet(inputRecords);

        const activeSnapshot = getTransactionSnapshot(editor);
        const inputSharedVer = getRecordSetVersion(
          inputRecords,
          V4_REGISTER_SET
        );
        const hasExplicitSharedRecords =
          hasValueRecords(snapshotInput) &&
          ((isRecord(snapshotInput.records) &&
            Object.hasOwn(snapshotInput.records, V4_REGISTER_SET)) ||
            inputSharedVer !== null);
        const installedFields = getStateFieldMap(editor);
        const currentRawSharedVer = getRecordSetVersion(
          getValueRecords(getActiveDocumentChangeBuilder(editor).value),
          V4_REGISTER_SET
        );

        if (activeSnapshot) {
          for (const field of installedFields.values()) {
            const runtime = getStateFieldRuntime(field);

            if (runtime.collab !== 'shared') continue;

            const beforeEntry = readRecord(currentRawSharedVer, field.key);
            const inputEntry = readRecord(inputSharedVer, field.key);
            const outerContexts = peekOwnerStore(editor)?.draft.specContexts;
            const hasOuterStaged =
              outerContexts?.some(
                (frame) =>
                  frame.snapshot !== activeSnapshot &&
                  frame.snapshot.stagedSharedFields.has(field.key)
              ) ?? false;

            if (inputEntry !== undefined) {
              const parsed = parseSharedStateRegisterEntry(
                inputEntry,
                field.key
              );
              const rawDecoded = runtime.deserialize(parsed.value);

              if (rawDecoded === undefined) {
                if (beforeEntry !== undefined || hasOuterStaged) {
                  stageSharedFieldWrite(
                    editor,
                    activeSnapshot,
                    field,
                    resolveStateFieldInitial(field),
                    { clearRegister: true }
                  );
                } else {
                  activeSnapshot.stagedSharedFields.delete(field.key);
                }
              } else {
                stageSharedFieldWrite(
                  editor,
                  activeSnapshot,
                  field,
                  cloneFrozen(rawDecoded),
                  {
                    replaceFromAbsent: beforeEntry === undefined,
                    sourceWriteId: inputEntry.writeId as string,
                  }
                );
              }
              continue;
            }

            if (Object.hasOwn(legacySharedMeta, field.key)) {
              const legacyValue = legacySharedMeta[field.key];

              if (legacyValue === undefined) {
                if (beforeEntry !== undefined || hasOuterStaged) {
                  stageSharedFieldWrite(
                    editor,
                    activeSnapshot,
                    field,
                    resolveStateFieldInitial(field),
                    { clearRegister: true }
                  );
                } else {
                  activeSnapshot.stagedSharedFields.delete(field.key);
                }
              } else {
                stageSharedFieldWrite(
                  editor,
                  activeSnapshot,
                  field,
                  cloneFrozen(legacyValue)
                );
              }
              continue;
            }

            if (beforeEntry !== undefined || hasOuterStaged) {
              stageSharedFieldWrite(
                editor,
                activeSnapshot,
                field,
                resolveStateFieldInitial(field),
                { clearRegister: true }
              );
            } else {
              activeSnapshot.stagedSharedFields.delete(field.key);
            }
          }
        }

        const identityFields = getStateFieldIdentityMap(editor);
        const isInstalledSharedField = (key: string) => {
          const installedField = installedFields.get(key);

          return (
            installedField !== undefined &&
            getStateFieldRuntime(installedField).collab === 'shared'
          );
        };
        const uninstalledLegacyKeys = Object.keys(legacySharedMeta).filter(
          (key) => !isInstalledSharedField(key)
        );

        if (hasExplicitSharedRecords || uninstalledLegacyKeys.length > 0) {
          const allSharedKeys = new Set([
            ...(hasExplicitSharedRecords
              ? [
                  ...recordSetIds(currentRawSharedVer),
                  ...recordSetIds(inputSharedVer),
                ]
              : []),
            ...uninstalledLegacyKeys,
          ]);

          const stageRawRegister = (
            key: string,
            rawValue: import('../interfaces/json').EditorJsonValue | undefined,
            replaceFromAbsent: boolean,
            sourceWriteId?: string
          ) => {
            if (activeSnapshot) {
              activeSnapshot.stagedSharedFields.set(key, {
                baselineValue: undefined,
                compare: Object.is,
                hasRawValue: true,
                key,
                rawValue,
                ...(replaceFromAbsent ? { replaceFromAbsent: true } : {}),
                ...(sourceWriteId !== undefined ? { sourceWriteId } : {}),
                value: undefined,
              });
              bumpMutationVersion(editor);
              markTransactionChanged(editor);
            } else {
              const writeId =
                sourceWriteId !== undefined &&
                !isBoundToSharedRoom(editor) &&
                replaceFromAbsent
                  ? sourceWriteId
                  : getCompiledEditorSchema(editor).elementIdMint.next();

              applyRecordChange(
                editor,
                createRegisterDocumentChange([
                  rawValue === undefined
                    ? {
                        action: 'drop',
                        id: key,
                        op: 'patch_record',
                        recordSet: V4_REGISTER_SET,
                        writeId,
                      }
                    : {
                        action: 'put',
                        id: key,
                        op: 'patch_record',
                        record: { value: rawValue },
                        recordSet: V4_REGISTER_SET,
                        writeId,
                      },
                ])
              );
            }
          };

          for (const key of [...allSharedKeys].sort()) {
            if (isInstalledSharedField(key)) continue;

            const beforeEntry = readRecord(currentRawSharedVer, key);
            const afterEntry = hasExplicitSharedRecords
              ? readRecord(inputSharedVer, key)
              : undefined;

            if (afterEntry !== undefined) {
              const parsed = parseSharedStateRegisterEntry(afterEntry, key);
              if (areEditorJsonValuesEqual(beforeEntry, afterEntry)) continue;
              stageRawRegister(
                key,
                parsed.value,
                beforeEntry === undefined,
                parsed.writeId
              );
              continue;
            }

            if (Object.hasOwn(legacySharedMeta, key)) {
              const field = identityFields.get(key);
              const runtime = field ? getStateFieldRuntime(field) : undefined;

              if (field && runtime?.collab === 'shared') {
                const legacyValue = legacySharedMeta[key];
                const initialValue = resolveStateFieldInitial(field);

                if (
                  legacyValue !== undefined &&
                  !stateFieldValuesEqual(field, legacyValue, initialValue)
                ) {
                  const serialized = runtime.serialize(legacyValue);

                  if (
                    !isRecord(beforeEntry) ||
                    !areEditorJsonValuesEqual(beforeEntry.value, serialized)
                  ) {
                    stageRawRegister(
                      key,
                      serialized,
                      beforeEntry === undefined
                    );
                  }
                  continue;
                }
              }
            }

            if (
              (hasExplicitSharedRecords ||
                Object.hasOwn(legacySharedMeta, key)) &&
              beforeEntry !== undefined
            ) {
              stageRawRegister(key, undefined, false);
            }
          }
        }

        const activeUpdateView =
          getTransactionRunnerHost().getActiveUpdateView(editor);

        activeUpdateView.annotations.set(documentReplacement, true);
        activeUpdateView.annotations.set(
          documentRecordsReplacement,
          replaceRecords
        );
      }
    } catch (error) {
      if (transaction && previousReason !== undefined) {
        transaction.reason = previousReason;
      }
      throw error;
    }

    const mappedInputSelection = representationSelection
      ? getCurrentSelection(editor)
      : snapshotInput.selection;

    withEditorUpdateRootScope(editor, selectedRoot, () => {
      placeSelection(editor, () =>
        setCurrentSelection(
          editor,
          resolveSnapshotSelection(editor, mappedInputSelection),
          selectedRoot
        )
      );
    });
  };
  runEditorTransaction(
    editor,
    () => {
      const store = getOwnerStore(editor);

      store.draft.inDocumentReplacement = true;
      try {
        apply();
      } finally {
        store.draft.inDocumentReplacement = false;
      }
    },
    {
      authority: 'replace',
    }
  );
};

export const replaceSnapshot = (
  editor: Editor,
  input: SnapshotInput,
  options?: ValueReplaceOptions
) => {
  replaceTransformedSnapshot(editor, input, undefined, options);
};

export const resolveSnapshotSelection = (
  editor: Editor,
  selection: PersistedSelection | undefined
): Selection => {
  if (selection === 'start' || selection === 'end') {
    const point = getTransactionRunnerHost().readPointEdge(
      editor,
      [],
      selection
    );

    return point ? SelectionApi.text({ anchor: point, focus: point }) : null;
  }

  if (selection === undefined || selection === null) return null;

  switch (selection.kind) {
    case 'node': {
      return selection.paths.every((path) => NodeApi.has(editor, path))
        ? SelectionApi.nodes(selection.paths, {
            anchorPath: selection.anchorPath,
            focusPath: selection.focusPath,
            mode: selection.mode,
          })
        : null;
    }

    case 'grid': {
      return NodeApi.has(editor, selection.anchorCellPath) &&
        NodeApi.has(editor, selection.focusCellPath)
        ? SelectionApi.grid({
            anchorCellPath: selection.anchorCellPath,
            focusCellPath: selection.focusCellPath,
          })
        : null;
    }

    case 'multi-range': {
      const resolvedRanges: Range[] = [];

      for (const range of selection.ranges) {
        const anchor = resolveSnapshotPoint(editor, range.anchor);
        const focus = resolveSnapshotPoint(editor, range.focus);

        if (anchor && focus) resolvedRanges.push({ anchor, focus });
      }

      if (resolvedRanges.length === 0) return null;

      return SelectionApi.multiRange(resolvedRanges as [Range, ...Range[]], {
        primaryIndex: Math.min(
          selection.primaryIndex,
          resolvedRanges.length - 1
        ),
      });
    }

    case 'record': {
      const store = getEditorDocumentRecords(editor);

      return filterRecordSelectionIds(selection, (id) =>
        hasRecord(store, selection.recordSet, id)
      );
    }

    case 'text': {
      const anchor = resolveSnapshotPoint(editor, selection.anchor);
      const focus = resolveSnapshotPoint(editor, selection.focus);

      return anchor && focus ? { ...selection, anchor, focus } : null;
    }

    default: {
      const _exhaustive: never = selection;

      return _exhaustive;
    }
  }
};

const resolveSnapshotPoint = (editor: Editor, point: Point): Point | null => {
  try {
    const [node] = getNode(editor, point.path);

    if (NodeApi.isText(node)) {
      return {
        offset: Math.min(point.offset, node.text.length),
        path: point.path,
      };
    }
  } catch {
    // Fall through to the next compatible selection reader.
  }

  try {
    const edge = getTransactionRunnerHost().readPointEdge(
      editor,
      point.path,
      'start'
    );

    if (!edge) {
      return null;
    }

    const [node] = getNode(editor, edge.path);

    if (NodeApi.isText(node)) {
      return {
        offset: Math.min(point.offset, node.text.length),
        path: edge.path,
      };
    }

    return edge;
  } catch {
    // Fall through to the root-edge reader.
  }

  try {
    return (
      getTransactionRunnerHost().readPointEdge(editor, [], 'start') ?? null
    );
  } catch {
    // Invalid or detached selections have no readable edge.
  }

  return null;
};

/** Adopt one initial snapshot without live mutation authority. */
export const initializeEditorSchemaSnapshot = (
  editor: Editor,
  input: SnapshotInput,
  selectionOverride?: Readonly<{ selection: PersistedSelection }>
) => {
  const { compatibleSchemaMismatch, input: snapshotInput } =
    readDirectSnapshotInput(editor, input);
  const effectiveSelection = selectionOverride
    ? selectionOverride.selection
    : snapshotInput.selection;
  const explicitSelection =
    effectiveSelection !== undefined &&
    effectiveSelection !== null &&
    effectiveSelection !== 'start' &&
    effectiveSelection !== 'end'
      ? effectiveSelection
      : null;
  if (
    explicitSelection !== null &&
    !SelectionApi.isSelection(explicitSelection)
  ) {
    assertSelectionSupported(editor, explicitSelection);
  }
  const selectedRoot =
    explicitSelection !== null
      ? (SelectionApi.root(explicitSelection) ?? MAIN_ROOT_KEY)
      : MAIN_ROOT_KEY;
  const representationSelection =
    explicitSelection !== null
      ? stripExplicitSelectionRoot(explicitSelection)
      : null;
  const inputDocument = {
    children: snapshotInput.children as Value,
    ...(snapshotInput.meta === undefined ? {} : { meta: snapshotInput.meta }),
    ...(snapshotInput.roots === undefined
      ? {}
      : { roots: snapshotInput.roots as Record<RootKey, Value> }),
  };
  const admission = editorDocumentAdmission(editor);
  const ids = admission
    ? loadElementIds(getCompiledEditorSchema(editor), inputDocument, admission)
    : null;
  const editorSchema: InternalEditorSchemaApi = getEditorSchema(editor);
  const fit = () =>
    representationSelection
      ? editorSchema.fitDocumentWithSelection(inputDocument, {
          ...(compatibleSchemaMismatch ? { report: true } : {}),
          root: selectedRoot,
          selection: representationSelection,
        })
      : compatibleSchemaMismatch
        ? {
            ...editorSchema.fitDocumentWithReport(inputDocument),
            selection: undefined,
          }
        : {
            document: editorSchema.fitDocument(inputDocument),
            repairs: undefined,
            selection: undefined,
          };
  let fitted: ReturnType<typeof fit>;

  if (compatibleSchemaMismatch) {
    try {
      fitted = ids ? ids.withStandInIds(fit) : fit();
    } catch (error) {
      throw createSchemaMismatchError(
        compatibleSchemaMismatch.source,
        compatibleSchemaMismatch.current,
        { cause: error }
      );
    }
    if (hasIncompatiblePersistedRepair(fitted.repairs)) {
      throw createSchemaMismatchError(
        compatibleSchemaMismatch.source,
        compatibleSchemaMismatch.current
      );
    }
  } else {
    fitted = ids ? ids.withStandInIds(fit) : fit();
  }

  const compiled = getCompiledEditorSchema(editor);
  const collectedRecords = collectValueRecords(
    snapshotInput,
    compiled?.recordSets ?? new Map()
  );

  if (compatibleSchemaMismatch) {
    assertNoDroppedInputRecords(
      snapshotInput,
      collectedRecords,
      compatibleSchemaMismatch
    );
  }

  const document = withValueRecords(
    {
      children: fitted.document.children,
      ...(fitted.document.meta === undefined
        ? {}
        : { meta: fitted.document.meta }),
      ...(fitted.document.roots === undefined
        ? {}
        : { roots: fitted.document.roots }),
    },
    collectedRecords
  );

  const admitted = admitEditorDocument(
    editor,
    document,
    ids,
    admission === null ? { skipReservedId: true } : undefined
  );

  if (compatibleSchemaMismatch) {
    assertCompatiblePostFitAdmission(
      document,
      admitted.document,
      compiled,
      compatibleSchemaMismatch,
      collectedRecords
    );
    try {
      editorSchema.assertDocument(admitted.document);
    } catch (error) {
      throw createSchemaMismatchError(
        compatibleSchemaMismatch.source,
        compatibleSchemaMismatch.current,
        { cause: error }
      );
    }
  }

  getTransactionRunnerHost().initializeEditorSchemaDocument(
    editor,
    admitted.document,
    getCompiledEditorSchema(editor)
  );
  const fittedSelection = representationSelection
    ? fitted.selection
    : effectiveSelection;
  const selectionInput =
    fittedSelection === 'start' || fittedSelection === 'end'
      ? fittedSelection
      : mapSelectionThroughChange(
          editor,
          fittedSelection ?? null,
          admitted.change,
          document,
          admitted.document,
          selectedRoot,
          { association: 'backward', preferPositionMapping: true }
        ).selection;
  const resolvedSelection = withEditorUpdateRootScope(
    editor,
    selectedRoot,
    () => resolveSnapshotSelection(editor, selectionInput)
  );

  initializeEditorSchemaSelection(editor, resolvedSelection, selectedRoot);

  return {
    alreadyValidated:
      admitted.change.empty &&
      Object.keys(getValueRecords(admitted.document)).length === 0,
  };
};

/** Normalize a `SnapshotInput` into an admitted document value without mutating editor state. */
export const normalizeSnapshotDocumentValue = <V extends Value>(
  editor: Editor<V>,
  input: SnapshotInput<V>
): EditorDocumentValue<V> => {
  const owner = getEditorRuntimeOwner(editor);
  const { input: snapshotInput } = readDirectSnapshotInput(owner, input, {
    exactSchema: true,
  });
  const inputDocument = {
    children: snapshotInput.children as Value,
    ...(snapshotInput.meta === undefined ? {} : { meta: snapshotInput.meta }),
    ...(snapshotInput.roots === undefined
      ? {}
      : { roots: snapshotInput.roots as Record<RootKey, Value> }),
  };
  const admission = editorDocumentAdmission(owner);
  const ids = admission
    ? loadElementIds(getCompiledEditorSchema(owner), inputDocument, admission)
    : null;
  const fit = () => getEditorSchema(owner).fitDocument(inputDocument);
  const fitted = ids ? ids.withStandInIds(fit) : fit();
  const document = withValueRecords(
    {
      children: fitted.children,
      ...(fitted.meta === undefined ? {} : { meta: fitted.meta }),
      ...(fitted.roots === undefined ? {} : { roots: fitted.roots }),
    },
    collectValueRecords(
      snapshotInput,
      getCompiledEditorSchema(owner)?.recordSets ?? new Map()
    )
  );
  const admitted = admitEditorDocument(
    owner,
    document,
    ids,
    admission === null ? { skipReservedId: true } : undefined
  );
  const { legacySharedMeta, localMeta } = deserializeLocalAndLegacySharedMeta(
    owner,
    admitted.document.meta
  );
  const normalizedRecords = migrateLegacySharedMetaToRecords(
    owner,
    getValueRecords(admitted.document),
    legacySharedMeta
  );

  return getTransactionRunnerHost().createEditorDocumentValue<V>({
    editor: owner,
    fields: getStateFieldMap(owner),
    meta: Object.keys(localMeta).length === 0 ? undefined : localMeta,
    records: normalizedRecords,
    roots: {
      [MAIN_ROOT_KEY]: admitted.document.children,
      ...admitted.document.roots,
    },
  });
};
