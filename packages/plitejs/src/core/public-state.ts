import {
  createEditorViewRuntime,
  getViewPresentation,
} from '../editor-runtime-view';
import { applyAddMark } from '../editor/add-mark';
import { correctDocument } from '../editor/correct-document';
import { applyDelete } from '../editor/delete-backward';
import { applyDeleteFragment } from '../editor/delete-fragment';
import { refusesReadOnlyWrite } from '../editor/element-read-only';
import { exitBreak } from '../editor/exit-break';
import { applyInsertBreak } from '../editor/insert-break';
import { applyInsertSoftBreak } from '../editor/insert-soft-break';
import { applyInsertTextCommand } from '../editor/insert-text';
import { node as getNode } from '../editor/node';
import { nodes as getNodes } from '../editor/nodes';
import { readTextEdge } from '../editor/point';
import { range as getRange } from '../editor/range';
import { applyRemoveMark } from '../editor/remove-mark';
import { applyToggleMark } from '../editor/toggle-mark';
import type {
  CreateEditorOptions,
  AnyEditor as Editor,
  EditorCommit,
  EditorCommitContext,
  EditorCommitHandler,
  EditorCommand,
  EditorCoreStateView,
  EditorCoreUpdateTransaction,
  EditorDocumentRecords,
  EditorDocumentValue,
  EditorEffect,
  EditorEffectType,
  HistoryRecordResult,
  PluginInput,
  PluginReference,
  PluginReconfigureOptions,
  EditorLeafOptions,
  EditorMarks,
  EditorNodeGetOptions,
  EditorNodesReadOptions,
  EditorNodesOptions,
  EditorParentOptions,
  EditorPathOptions,
  EditorPointOptions,
  EditorCorrectionTransaction,
  EditorSnapshot,
  EditorSelectionBlockOptions,
  EditorStateFragmentApi,
  EditorStateField,
  EditorStateMarksApi,
  EditorStateNodesApi,
  EditorStateSelectionApi,
  EditorStateSliceApi,
  EditorStateView,
  EditorTransaction,
  EditorTransactionBlocksApi,
  EditorTransactionBreakApi,
  EditorTransactionChanged,
  EditorTransactionRemoved,
  EditorTransactionFragmentApi,
  EditorTransactionMarksApi,
  EditorTransactionNodesApi,
  EditorTransactionSelectionApi,
  EditorTransactionSliceApi,
  EditorTransactionSpecBuilder,
  EditorTransactionTextApi,
  EditorUniqueHolder,
  EditorUpdateContext,
  ElementIdTarget,
  EditorUpdateTag,
  EditorUpdateTransaction,
  EditorUpdateAnnotation,
  NodeTarget,
  TextTarget,
  PersistedDocument,
  PersistedSelection,
  RootKey,
  NodeKey,
  Selection,
  SnapshotIndex,
  SnapshotInput,
  StateFieldHistoryPolicy,
  StateFieldTransition,
  StateFieldValueInput,
  TransactionSpec,
  Value,
} from '../interfaces/editor';
import {
  ElementApi,
  type Element,
  type ElementIn,
  type ElementOrTextIn,
} from '../interfaces/element';
import type { EditorJsonValue } from '../interfaces/json';
import { LocationApi, type Location, type Span } from '../interfaces/location';
import {
  type Ancestor,
  type Descendant,
  type DescendantIn,
  NodeApi,
  type NodeIn,
  type NodeMatch,
  type NodeMatchPredicate,
  type NodeTypeSelector,
  type NodeEntry,
  type Node as PliteNode,
} from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { type Point, PointApi } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import type {
  EditorSchemaIdentity,
  SchemaPropertyHandle,
} from '../interfaces/schema';
import {
  type NodeSelection,
  SelectionApi,
  type SelectionValue,
} from '../interfaces/selection';
import { type Text, TextApi } from '../interfaces/text';
import type {
  BlockDuplicateOptions,
  NodeDuplicateOptions,
  NodeInsertNodesOptions,
  NodeUnsetNodesOptions,
} from '../interfaces/transforms/node';
import { getDefined } from '../internal/get-defined';
import { lawCheckEnabled } from '../internal/law-check';
import {
  getLocationRoot,
  readDocumentRootChildren,
  readNamedRootChildren,
  stripLocationRoots,
} from '../internal/root-location';
import {
  insertNodes,
  liftNodes,
  mergeNodes,
  moveNodes,
  NON_SETTABLE_NODE_PROPERTIES,
  removeNodes,
  replaceChildren,
  setNodes,
  splitNodes,
  unsetNodes,
  unwrapNodes,
  wrapNodes,
} from '../transforms-node';
import {
  collapse as collapseSelection,
  deselect,
  applyMove,
  select,
  setPoint,
} from '../transforms-selection';
import { deleteText } from '../transforms-text';
import {
  applyRemoval,
  type PreparedRemoval,
  prepareRemoval,
} from '../transforms-text/delete-text';
import { copyExplicitReplacementMarks } from '../transforms-text/insert-text';
import type { MaximizeMode } from '../types/types';
import { getDefaultInsertLocation } from '../utils';
import {
  createSpecNodeKeyOverlay,
  deferNodeKeys,
  deferProjectionNodeKeys,
  dropDeferredNodeKeys,
  getNodeKeyForNode,
  getOrCreateNodeKey,
  getStoredCopy,
  inheritNodeKey,
  inheritNodeKeys,
  promoteSpecNodeKeyOverlay,
  type ProjectionLane,
  recordStoredCopy,
  setActiveSpecNodeKeyOverlay,
  setNodeKey,
  type SpecNodeKeyOverlay,
  withSpecNodeKeyOverlay,
} from '../utils/node-keys';
import { normalizeNodeMatch } from '../utils/node-match';
import {
  getActiveScopeFrame,
  pushActiveScopeFrame,
  withActiveScopeFrame,
} from './active-scope';
import { createAnchor } from './anchor';
import {
  beginAnchorTransaction,
  clearStagedAnchorHistory,
  commitAnchorTransaction,
  enterAnchorScope,
  hasScopedAnchorListeners,
  notifyAnchorChanges,
  prepareAnchorPublication,
  rebuildUnderAnchors,
  suspendAnchorScopes,
} from './anchor-state';
import {
  notifyAuthoredCommit,
  readAuthoredViewKey,
  readShownPreview,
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
  documentChangeWritesOnlyElementProperties,
  getInternalDocumentChangeClassification,
  getInternalDocumentChangeEntries,
  getInternalDocumentChangeRecords,
  getInternalDocumentChangeRootKeys,
  getInternalDocumentRootChange,
  getV4RegisterSteps,
  hasV4RegisterSteps,
  DocumentChange,
  isInternalRecordsOnlyChange,
  isUnboundV4DocumentChange,
  transformInternalDocumentChange,
  valueRoot,
  valueRootIndex,
  valueRootNodes,
  withDocumentChangeRecords,
  withoutRetainedRecordSets,
} from './change/document-change';
import {
  DocumentIndex,
  type NodeList,
  childAtPathIndex,
  rootNodesOf,
} from './change/document-index';
import { isRecord } from './change/json';
import {
  copyRoot,
  copyRoots,
  isFrozenWithRoots,
  lazyRootOf,
  visitRootNames,
  setLazyRoot,
} from './change/lazy-root';
import {
  type LetterSpan,
  markLetterOrigins,
  mapNewLetters,
  mergeSpans,
  type NewLetters,
} from './change/new-letters';
import { coversContent } from './change/range-content';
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
import type {
  JsonEditorValue,
  JsonNode,
  JsonToken,
  OpenToken,
} from './change/tokens';
import type { PropertyModification } from './change/transform';
import { applyV4RegisterSteps } from './change/v4/apply';
import { registerValueIdLookup } from './change/v4/lower';
import { V4_REGISTER_SET, type V4RegisterStep } from './change/v4/types';
import {
  areLiveValuesEqual,
  cloneFrozen,
  cloneValue,
  containsMutableBuiltin,
  freezeOwnedJsonValue,
  isolateReadValue,
  isStructurallyImmutable,
} from './clone';
import type { ImplicitTargetCrossingPolicy } from './command-definition';
import { unplacedIn } from './command-document';
import {
  FRAMED_SPECS,
  isInCommandFrame,
  runInEditorCommandFrame,
} from './command-frame';
import {
  createEditorCommit,
  type EditorCommitSettlement,
  getEditorCommitSnapshot,
} from './commit';
import { isEditorContent } from './content';
import {
  landTextWriteOutsideStruck,
  refuseTextWriteInStruck,
} from './content-landing';
import { ContentSlice, createContentSliceFromFragment } from './content-slice';
import {
  namesContentRoot,
  rewriteContentRootReferences,
} from './content-slice-roots';
import {
  type AdmittedDocument,
  admissionBound,
  admitEditorDocument,
  DOCUMENT_SETTLED_TAG,
  documentAdmissionPoint,
  editorDocumentAdmission,
  onlyDocumentAdmission,
  withoutRepairOrphans,
} from './document-admission';
import {
  type EditorDocumentRecorder,
  getEditorDocumentRecorder,
  getEditorFitsByLook,
  type PositionMap,
  endEditorTransactionDraftGuards,
  ignoreEditorDraftGuardRefusals,
  isEditorDraftView,
  recordedCarriedRuns,
  getActiveHistoryReplayOrigin,
  runEditorDraftGuards,
} from './document-recorder';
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
  type DraftTrack,
  mapSpans,
  moveDraftTracks,
  settleDraftTrack,
  trackDraftSpans,
} from './draft-track';
import { editorCommands } from './editor-commands';
import { assertEditorNotDestroyed, getEditorLifetime } from './editor-lifetime';
import {
  isEditorNodeSelectable,
  projectEditorExportSlice,
  projectEditorGetSlice,
} from './editor-read-execution';
import {
  type EditorRuntimeCarrier,
  getEditorRuntime,
  getEditorRuntimeOwner,
  getEditorRuntimeRoot,
  getEditorSchema,
  hasEditorRuntime,
  type InternalPluginPublicationEntry,
  type InternalEditorRuntime,
  type ViewFocus,
  type ViewPolicySource,
} from './editor-runtime';
import {
  getCompiledEditorSchemaFromApi,
  getInternalEditorSchemaFromApi,
  type InternalEditorSchemaApi,
} from './editor-schema';
import { keepElementIds, loadElementIds } from './element-id';
import { ownedRootsOf } from './element-owned-root-index';
import { getContentSlice } from './get-content-slice';
import { getFragment } from './get-fragment';
import { shouldSkipHistoryForOnlyProperties } from './history-skip';
import {
  sameNamedRoots,
  type Topology,
  topologyChangedHolders,
  topologyHolding,
} from './identity-owner';
import { normalizeEditorValue } from './initial-value';
import { canWrapAtTarget } from './inline-wrap';
import {
  getInsertRemainingLength,
  limitNodeInsert,
  limitSliceToLength,
} from './insert-limit';
import { getReplaceableEmptyBlock } from './is-empty-element';
import { fingerprintEditorJson } from './json-fingerprint';
import {
  renameSlice,
  renewCopy,
  restoreDroppedNames,
  type RenewedCopy,
  withRenewalOff,
} from './landed-names';
import { readLanding } from './landing';
import {
  notifyObservers,
  reportEditorLifecycleError,
  runEditorObserver,
} from './lifecycle-error';
import {
  getCommitListeners,
  getFenceListeners,
  getRuntimeListeners,
  initializeListenerState,
} from './listener-state';
import {
  combineHistoryGroupingIntent,
  type HistoryGroupingIntent,
} from './native-grouping-input';
import { normalizeNodeUnsetInput } from './node-property-mutation';
import {
  asBlockEntries,
  getCurrentNodeSelection,
  getNodeSelectionReplacement,
  replaceSelectedBlocks,
} from './node-selection';
import { decodeMetaEntries } from './persisted-document';
import {
  dispatchPluginUpdate,
  PLUGIN_UPDATE_METHOD,
  PLUGIN_UPDATE_ORIGIN,
} from './plugin-dispatch';
import {
  assertCanMutatePlugins,
  assertPluginPublicationInactive,
  type PluginRegistry,
  getCompiledEditorSchema,
  getPluginContributions,
  getPluginRegistry,
  hasChangeListeners as hasPluginChangeListeners,
} from './plugin-registry';
import { profileCoreDuration } from './profiling';
import {
  assertPublicLocationRoot,
  assertPublicRootKey,
  getPublicExplicitLocationRoot,
  getReadLocationRoot,
  MAIN_ROOT_KEY,
  requireMutableRoot,
  toInternalRoot,
  toPublicRoot,
  usesImplicitSelectionLocation,
} from './public-root';
import {
  canonicalRecordJson,
  deriveValue,
  EMPTY_RECORD_STORE,
  filterRecordOps,
  getRecordSetVersion,
  getValueRecords,
  hasValueRecords,
  NO_RECORD_OPS,
  collectLiveStore,
  collectRecordStore,
  collectValueRecords,
  readRecord,
  recordDrop,
  recordOpsBetween,
  recordPut,
  recordPutsOf,
  recordSetIds,
  type RecordStore,
  recordStoreToJson,
  showValueRecords,
  withValueRecords,
} from './record-store';
import { EditorRefusalError, publishEditorRefusal } from './refusal';
import {
  canonicalizeRootChildren,
  carriedHook,
  constructCanonicalDocumentChange,
  getProtectedInlineSpacerEntries,
} from './representation';
import { readRootEntries } from './root-entries';
import { changedRootsOf } from './root-ownership';
import {
  flushRootTargets,
  hasSlotCarryHosts,
  querySlotCarryHosts,
  recordCommitSlotForks,
  reportShownChange,
  type SlotForkRecord,
} from './root-target';
import {
  areEditorSchemaIdentitiesEqual,
  type CompiledEditorSchema,
  tracksPlaces,
  uniquePropertiesOf,
  contentRootSlotsOf,
  internedUniquePropertiesOf,
} from './schema-compiler';
import {
  EditorNoncanonicalChangeError,
  EditorSchemaValidationError,
} from './schema-validation';
import {
  assertSelectionSupported,
  getSelectionRange,
  getSelectionRanges,
  isValidEditorSelection,
  landAfterRemovedHolder,
  mapSelectionThroughChange,
} from './selection-protocol';
import {
  getSelectionStateCaret,
  setSelectionStateCaret,
} from './selection-state';
import {
  type EditorViewStateBucket,
  type NormalizedSelectorDependencies,
  selectorDependenciesWantShownPreview,
  selectorDependenciesWantViewKind,
} from './selector-dependencies';
import { defineSemanticUpdateMethod } from './semantic-update-method';
import {
  bootstrapCaret,
  carryCaret,
  crossesMembers,
  NO_CARET,
  refuseCrossing,
  type SetSite,
  type SettledCaret,
  type SettledSelection,
  settleCaret,
  settleShown,
  valueSite,
} from './set-root';
import {
  dissolveOpenEndMatter,
  findEndMatterLandingIndex,
  splitEndMatter,
} from './slice-end-matter';
import type { InternalSlicePlacementFit } from './slice-fit/compiled-slice-fitter';
import { replacesEmptyBlockHead } from './slice-fit/edge-plan';
import type { FitLanding } from './slice-fit/provenance';
import {
  aliasedRoots,
  type RenewedContentSlice,
  renewContentSlice,
} from './slice-identities';
import { readSliceLanding } from './slice-landing';
import type { SliceLandingTarget } from './slice-landing-types';
import {
  advancePathStableSnapshotIndex,
  advanceRootDirectory,
  assertBuiltUniqueMaps,
  assertRootDirectory,
  EMPTY_RUNTIME_INDEX,
  emptyRootDirectory,
  getSnapshotIndexElementEntries,
  hasRegisteredSnapshotIndex,
  inDocumentOrder,
  indexSurelyHoldsNodeKey,
  indexUniqueValues,
  mapSnapshotIndexThroughChange,
  type NodeKeyBinding,
  publishSnapshotIndex,
  readRootOwnerPlaces,
  readUniqueHolders,
  type RootDirectory,
  rootsHoldingValue,
  seedSnapshotIndex,
  snapshotIndexOf,
  uniqueTopologyOf,
} from './snapshot-index';
import {
  getInstalledStateField,
  getStateFieldIdentityMap,
  getStateFieldMap,
  initializeStateFieldMap,
  isStateFieldHydrated,
  markStateFieldHydrated,
  resolveStateFieldInitial,
  resolveStateFieldValue,
  restoreStateFieldHydration,
} from './state-fields';
import {
  getTargetRuntime,
  resolveTargetRuntimeImplicitTarget,
} from './target-runtime';
import {
  createEditorEffect,
  defineUpdateAnnotation,
  mapEffect,
} from './transaction-values';
import { copyTxMethodMarkers, isTxOnlyMethod } from './tx-only';
import { keptUniqueHolder, repairUniqueHolders } from './unique-values';
import {
  getCurrentUpdateTags,
  popUpdateTagContext,
  pushUpdateTagContext,
  withoutUpdateTagContext,
} from './update-context';
import {
  applyEditorUpdateTag,
  applyEditorUpdateTags,
  type InternalEditorUpdateOptions,
  reduceEditorUpdateTags,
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
  type CaretPair,
  getCommittedCarets,
  hasBookmarksIn,
  landCarets,
  mapBookThroughStep,
  type Placement,
  placeInDraft,
  recordCommitCarets,
  samePair,
  subscribeCaretOwner,
  withoutPlacement,
  withPlacement,
} from './view-carets';
import {
  assertWritablePresentationMode,
  getBaseViewPresentation,
  getProposeOnlyCapability,
  HISTORY_PROPOSE_ONLY_TAGS,
  isOwnerComposingState,
  isPresentationComposing as isComposingPresentation,
  PRIVILEGED_PROPOSE_ONLY_TAGS,
  refuseWritePolicy,
  setOwnerComposing,
  setPresentationComposing,
  setPresentationViewing,
  setStatePresentation,
  subscribeOwnerComposingState,
  type ViewPresentation,
} from './view-presentation';
import { countCoreWork } from './work';

export { subscribe, subscribeCommit, subscribeFence } from './listener-state';
export { profileCoreDuration } from './profiling';
export {
  getTargetRuntime,
  setTargetRuntime,
  withEditorTargetRuntime,
} from './target-runtime';

type AnyPluginEditor = Editor;

export type TransactionAuthority = 'explicit' | 'replace' | 'update';

/**
 * What an update settled kept apart from everything else it did, once a step
 * settles: so its undo takes back the settlement first, and its redo replays
 * only the rest and leaves the settling to admission. A draft step that skips
 * the split's bookkeeping drops it, and the update undoes as one change.
 */
type SettlementSplit =
  | Readonly<{
      kind: 'carried';
      /** The draft's change after the last step the split saw. */
      at: DocumentChange;
      /** From the draft to `unsettled`. */
      takeBack: DocumentChange;
      /** From `unsettled` to the transaction's base. */
      rest: DocumentChange;
      /** The draft without what the update settled. */
      unsettled: JsonEditorValue;
    }>
  | Readonly<{ kind: 'dropped' }>;

type StateRootDirectory = {
  advanced?: Readonly<{ change: DocumentChange; directory: RootDirectory }>;
  initial: () => RootDirectory | undefined;
};

type StagedSharedField = Readonly<{
  baselineValue: unknown;
  clearRegister?: boolean;
  compare: (left: unknown, right: unknown) => boolean;
  effect: object;
  forceRegisterWrite?: boolean;
  key: string;
  serialize: (value: unknown) => Readonly<{ value: unknown; version: number }>;
  value: unknown;
}>;

type TransactionSnapshot = {
  activeChange: {
    change: DocumentChange;
  };
  admissionBase?: EditorDocumentValue;
  admissionRepair?: DocumentChange;
  settlement?: EditorCommitSettlement;
  settlementSplit?: SettlementSplit;
  baseRuntimeIndexes: Map<string, () => SnapshotIndex>;
  baseSnapshots: ReadonlyMap<string, EditorSnapshot>;
  builder: ChangeDraft;
  builderValidation?: 'configuration-publication';
  afterCommitHandlers: TransactionAfterCommitHandler[];
  appliedUpdateIds?: Set<object>;
  annotations: Map<
    string,
    { type: EditorUpdateAnnotation<any>; value: unknown }
  >;
  childrenRoot: string;
  contentSliceRoots: Set<string>;
  deletedRoots: Set<string>;
  documentState: Record<string, unknown> | undefined;
  discardedNodeKeys: Set<NodeKey>;
  dirtyStateKeys: Set<string>;
  groupingIntent?: HistoryGroupingIntent | null;
  textInsertIntentDepth?: number;
  scopedAnchors: Set<{ release: () => unknown }>;
  effects: EditorEffect[];
  pluginReconfigurations: Map<
    string,
    Readonly<{
      editor?: Editor;
      input: PluginInput;
      migrate?: PluginReconfigureOptions['migrate'];
      onPublished?: (uninstall: ReturnType<Editor['install']>) => void;
    }>
  >;
  rootDirectory: StateRootDirectory;
  rootIndexes: Map<string, SnapshotIndex>;
  roots: Record<string, readonly Descendant[]>;
  slotForks: SlotForkRecord[];
  tags: Set<EditorUpdateTag>;
  transactionChangeObservers: Set<
    import('../interfaces/editor').EditorTransactionChangeHandler<Editor>
  >;
  token: TransactionToken;
  implicitTarget: Selection;
  frameSelection: ((selection: Selection) => Selection) | null;
  implicitTargetFrame: Readonly<{
    context: TransactionSpecContext;
    storedSelection: Selection;
    toFrame: (selection: Selection) => Selection;
  }> | null;
  implicitTargetResolved: boolean;
  previousSnapshot: EditorSnapshot | null;
  previousVersion: number;
  protectedInlineSpacerPaths: Map<string, Path[]>;
  publishesUnknownFacts?: true;
  reason: 'replace' | null;
  /** The records the transaction started from. */
  records: RecordStore;
  reservedRoots: ReadonlySet<string>;
  selectionInDroppedRoot: boolean;
  /** By what it moved, what puts each index or record back when the transaction fails. */
  runtimeIndexRollbacks: Map<object, () => void>;
  selection: Selection;
  selectionRoot: string;
  skipCorrections: boolean;
  stagedSharedFields: Map<string, StagedSharedField>;
  stepFirstAt?: ReadonlyMap<string, ReadonlySet<number>>;
};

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

type TransactionToken = {
  active: boolean;
};

type TransactionAfterCommitHandler =
  | Readonly<{
      handler: EditorCommitHandler<Editor>;
      kind: 'commit';
      root: string;
    }>
  | Readonly<{ beforeListeners: boolean; ended: () => void; kind: 'ended' }>;

type MaterializedAfterCommitHandler = {
  context: EditorCommitContext<Editor>;
  handler: EditorCommitHandler<Editor>;
};

const CHILDREN = new WeakMap<Editor, ChildrenSource>();
export const documentReplacement = defineUpdateAnnotation<boolean>({
  key: 'document.replace',
});
export const pluginRemovalMigration = defineUpdateAnnotation<boolean>({
  key: 'plugin.removal-migration',
});
const ROOTS = new WeakMap<
  Editor,
  Readonly<Record<string, readonly Descendant[]>>
>();
const DOCUMENT_STATE = new WeakMap<
  Editor,
  Record<string, unknown> | undefined
>();
const RECORDS = new WeakMap<Editor, RecordStore>();
const UNLOADED_RECORDS = new WeakMap<Editor, unknown>();
const UNLOADED_RECORD_STORE = new WeakMap<Editor, RecordStore>();
const RECORDS_JSON = new WeakMap<
  Editor,
  Readonly<{ json: EditorDocumentRecords; store: RecordStore }>
>();
const EDITOR_COMPOSING = new WeakMap<AnyPluginEditor, boolean>();
const EDITOR_COMPOSITION_PENDING = new WeakMap<object, Set<object>>();
const EDITOR_FOCUSED = new WeakMap<AnyPluginEditor, boolean>();
const EDITOR_MAX_LENGTH = new WeakMap<AnyPluginEditor, number | undefined>();
const EDITOR_READ_ONLY = new WeakMap<AnyPluginEditor, boolean>();
type EditorViewStateChange =
  | 'authored'
  | 'composing'
  | 'composition'
  | 'focused'
  | 'readOnly';
type ViewStateListeners = WeakMap<
  object,
  Set<(change: EditorViewStateChange) => void>
>;
const EDITOR_VIEW_STATE_LISTENERS: ViewStateListeners = new WeakMap();
const VIEW_STATE_FOLLOWS: ViewStateListeners = new WeakMap();
const LAST_COMMIT = new WeakMap<Editor, EditorCommit | null>();
const SNAPSHOT_CACHE = new WeakMap<Editor, Map<string, EditorSnapshot>>();
const PROJECTION_SNAPSHOTS = new WeakMap<
  Editor,
  WeakMap<EditorDocumentValue, Map<string, EditorSnapshot>>
>();
const PREVIEW_LISTS_TO_CARRY = new WeakMap<
  Editor,
  Map<ProjectionLane, WeakSet<NodeList<unknown>>>
>();

const projectedLists = (owner: Editor, lane: ProjectionLane = 'stored') => {
  let byLane = PREVIEW_LISTS_TO_CARRY.get(owner);
  if (!byLane) {
    byLane = new Map();
    PREVIEW_LISTS_TO_CARRY.set(owner, byLane);
  }
  let lists = byLane.get(lane);
  if (!lists) {
    lists = new WeakSet();
    byLane.set(lane, lists);
  }
  return lists;
};

const getStoredRootChildrenSource = (
  owner: Editor,
  root: string
): ChildrenSource | undefined => {
  const storedRoots = ROOTS.get(owner);

  if (!storedRoots) {
    return root === MAIN_ROOT_KEY ? getStoredChildrenSource(owner) : undefined;
  }
  if (!Object.hasOwn(storedRoots, root)) return undefined;

  return root === (CURRENT_CHILDREN_ROOT.get(owner) ?? MAIN_ROOT_KEY)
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

const indexedPropertyChange = (
  owner: Editor,
  before: DocumentIndex,
  after: DocumentIndex,
  classification: DocumentChangeRootClassification | null | undefined
): 'reroot' | 'restamp' | null => {
  if (!classification?.properties) return null;
  const schema = getCompiledEditorSchema(owner);
  const unique = internedUniquePropertiesOf(schema);
  const contentRoots = contentRootSlotsOf(schema).byType;
  let change: 'reroot' | null = null;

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
    classification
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
        lane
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
        lane
      );
};

export const inheritEditorProjectionIndexes = (
  editor: Editor,
  before: EditorDocumentValue,
  after: EditorDocumentValue,
  change: DocumentChange,
  discardedNodeKeys: ReadonlySet<NodeKey> = new Set(),
  lane: ProjectionLane = getReadProjectionLane(editor),
  storedAfter?: EditorDocumentValue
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
const TRANSACTION_VIEW_TRANSFORMS = new WeakMap<
  Editor,
  (transaction: Record<string, unknown>) => void
>();
const STATE_VIEW_TRANSFORMS = new WeakMap<
  Editor,
  (state: Record<string, unknown>) => void
>();
const STATE_VIEW_TRANSFORM_GENERATIONS = new WeakMap<Editor, number>();
const STATE_VIEW_CACHE = new WeakMap<
  Editor,
  {
    registry: PluginRegistry;
    transformGeneration: number;
    view: EditorStateView;
  }
>();
const STATE_VIEW_OWNERS = new WeakMap<object, Editor>();
const CONSTRUCTING_STATE_VIEWS = new WeakSet<Editor>();

const incrementStateViewTransformGeneration = (editor: Editor) => {
  STATE_VIEW_TRANSFORM_GENERATIONS.set(
    editor,
    (STATE_VIEW_TRANSFORM_GENERATIONS.get(editor) ?? 0) + 1
  );
};

/**
 * Install one host-owned projection before a transaction view freezes.
 *
 * @internal
 */
export const setEditorTransactionViewTransform = (
  editor: Editor,
  transform: ((transaction: Record<string, unknown>) => void) | undefined
) => {
  const owner = getEditorRuntimeOwner(editor);
  const previous = TRANSACTION_VIEW_TRANSFORMS.get(owner);

  if (transform) {
    TRANSACTION_VIEW_TRANSFORMS.set(owner, transform);
  } else {
    TRANSACTION_VIEW_TRANSFORMS.delete(owner);
  }

  return () => {
    if (TRANSACTION_VIEW_TRANSFORMS.get(owner) !== transform) return;

    if (previous) {
      TRANSACTION_VIEW_TRANSFORMS.set(owner, previous);
    } else {
      TRANSACTION_VIEW_TRANSFORMS.delete(owner);
    }
  };
};

/**
 * Install one host-owned projection before a state view freezes.
 *
 * @internal
 */
export const setEditorStateViewTransform = (
  editor: Editor,
  transform: ((state: Record<string, unknown>) => void) | undefined
) => {
  const owner = getEditorRuntimeOwner(editor);
  const previous = STATE_VIEW_TRANSFORMS.get(owner);

  if (transform) {
    STATE_VIEW_TRANSFORMS.set(owner, transform);
  } else {
    STATE_VIEW_TRANSFORMS.delete(owner);
  }
  incrementStateViewTransformGeneration(owner);

  return () => {
    if (STATE_VIEW_TRANSFORMS.get(owner) !== transform) return;

    if (previous) {
      STATE_VIEW_TRANSFORMS.set(owner, previous);
    } else {
      STATE_VIEW_TRANSFORMS.delete(owner);
    }
    incrementStateViewTransformGeneration(owner);
  };
};

export type TransactionSpecContext = {
  activeChildrenRoot?: string;
  activeUpdateRoot?: string;
  baseViewDocument?: EditorDocumentValue;
  baseViewProjectionLane?: ProjectionLane;
  baseCaret: CaretState;
  baseDraftEpoch: number;
  caret: CaretState;
  baseRevision: number;
  changed: boolean;
  currentChildrenRoot: string;
  deferValidation: boolean;
  depth: number;
  documentState: Record<string, unknown> | undefined;
  draftEpoch: number;
  exitAnchorScope: () => void;
  id: object;
  isCommandFrame?: boolean;
  kind: 'spec' | 'update';
  lastSpecLanding?: DraftTrack;
  mutationVersion: number;
  parentId?: object;
  /** Who a selection write in this draft credits, unless a scope says. */
  placement: Placement | null;
  pluginRoot?: string;
  pluginRootTransactions?: Map<
    ViewPresentation | undefined,
    Map<string, EditorUpdateTransaction>
  >;
  selectionWritten: boolean;
  snapshot: TransactionSnapshot;
  specKeyOverlay?: SpecNodeKeyOverlay;
  speculativeCaret?: Readonly<{
    baseMutationVersion: number;
    caret: CaretState;
    changed: boolean;
    hadTypedRecord: boolean;
    mintedGeneration: number | undefined;
    requiresDocumentChange?: boolean;
    typedRecord: TypedMarks | null;
    writtenCaret: CaretState;
  }>;
  strandedCaret?: Readonly<{
    key: NodeKey;
    root: string;
    selection: SettledSelection;
  }>;
  transactionView?: EditorTransaction;
  updateView?: { token: TransactionToken; view: object };
};

const TRANSACTION_SPEC_CONTEXTS = new WeakMap<
  Editor,
  TransactionSpecContext[]
>();
const TRANSACTION_SPEC_KEY_OVERLAYS = new WeakMap<
  TransactionSpec,
  SpecNodeKeyOverlay
>();
export const ensureContextSpecKeyOverlay = (
  editor: Editor,
  context: TransactionSpecContext
): SpecNodeKeyOverlay => {
  if (!context.specKeyOverlay) {
    context.specKeyOverlay = createSpecNodeKeyOverlay();
    const owner = getEditorRuntimeOwner(editor);

    if (getTransactionSpecContext(owner) === context) {
      syncActiveSpecKeyOverlay(owner);
    }
  }

  return context.specKeyOverlay;
};

const syncActiveSpecKeyOverlay = (owner: Editor) => {
  setActiveSpecNodeKeyOverlay(
    owner,
    TRANSACTION_SPEC_CONTEXTS.get(owner)?.at(-1)?.specKeyOverlay ?? null
  );
};
const TRANSACTION_SPEC_DRAFT_READ_DEPTH = new WeakMap<Editor, number>();

type EditorTransactionGuard = (context: {
  readonly after: EditorDocumentValue;
  readonly before: EditorDocumentValue;
  readonly change: DocumentChange;
  readonly effects: readonly EditorEffect[];
  readonly commit: EditorCommit;
  readonly replace: boolean;
  readonly schema: EditorSchemaIdentity;
}) => void | (() => void);

const TRANSACTION_GUARDS = new WeakMap<Editor, Set<EditorTransactionGuard>>();
const LETTER_TRACKERS = new WeakMap<Editor, number>();
const PREPARING_COMMIT = new WeakSet<Editor>();
const PUBLISHING_COMMITS = new WeakMap<Editor, number>();
const DEFERRED_DRAINS = new WeakMap<Editor, number>();
const EDITED_VERSIONS = new WeakMap<Editor, number>();

export const isEditorPublishingCommit = (editor: Editor) =>
  (PUBLISHING_COMMITS.get(getEditorRuntimeOwner(editor)) ?? 0) > 0;

export type EditorHistoryReplayReceipt =
  | Readonly<{
      group: object;
      kind: 'document';
      selection: Readonly<{ root: string; selection: Selection }> | null;
      version: number;
    }>
  | Readonly<{
      /** Version of the claim commit when the replay waited on an effect owner. */
      claimVersion: number;
      group: object;
      kind: 'session';
      selection: null;
      version: number;
    }>;

export type EditorHistoryStep = Readonly<{
  how: 'merge' | 'push' | 'redo' | 'undo';
  id: string;
}>;

export type EditorHistoryEdge = Readonly<{
  root: string | undefined;
  selection: Selection;
}>;

export type EditorHistoryEntry = Readonly<{
  after: EditorHistoryEdge;
  before: EditorHistoryEdge;
  entry: object;
  how: 'merge' | 'push';
  made: Editor;
}>;

/**
 * The roots the next undo or redo writes or deletes, without the roots it
 * creates: `null` with nothing to replay, and `'broken'` when the head's
 * entry cannot be read, so its replay fails and drops it. The same batch
 * answers the same array.
 */
export type EditorHistoryHeadRoots = readonly RootKey[] | 'broken' | null;

type EditorHistoryRuntime = Readonly<{
  changesTopStep: (
    before: EditorDocumentValue,
    commit: EditorCommit,
    effects: readonly EditorEffect[]
  ) => boolean;
  entryOf: (commit: EditorCommit) => EditorHistoryEntry | null;
  forgetStep: (step: string) => boolean;
  headRoots: (direction: 'redo' | 'undo') => EditorHistoryHeadRoots;
  mintStepOf: (commit: EditorCommit) => EditorHistoryStep | null;
  record: <TValue>(
    editor: Editor,
    effect: EditorEffectType<TValue, EditorJsonValue, 'session'>,
    value: TValue,
    writeRecords: (tx: EditorUpdateTransaction) => void
  ) => HistoryRecordResult;
  replaceUndoStep: (
    step: string,
    change: DocumentChange,
    matches: (base: EditorDocumentValue) => boolean
  ) => boolean;
  restores: (commit: EditorCommit) => boolean;
  stepOf: (commit: EditorCommit) => EditorHistoryStep | null;
}>;

const EDITOR_HISTORY_RUNTIMES = new WeakMap<Editor, EditorHistoryRuntime>();
const EDITOR_HISTORY_REPLAY_RECEIPTS = new WeakMap<
  object,
  EditorHistoryReplayReceipt
>();

/** Register the private history identity bridge used by mounted editor views. */
export const registerEditorHistoryRuntime = (
  editor: Editor,
  runtime: EditorHistoryRuntime
) => {
  const owner = getEditorRuntimeOwner(editor);
  const previous = EDITOR_HISTORY_RUNTIMES.get(owner);

  EDITOR_HISTORY_RUNTIMES.set(owner, runtime);

  return () => {
    if (EDITOR_HISTORY_RUNTIMES.get(owner) !== runtime) return;
    if (previous) EDITOR_HISTORY_RUNTIMES.set(owner, previous);
    else EDITOR_HISTORY_RUNTIMES.delete(owner);
  };
};

export const readEditorCommitHistoryEntry = (
  editor: Editor,
  commit: EditorCommit
) =>
  EDITOR_HISTORY_RUNTIMES.get(getEditorRuntimeOwner(editor))?.entryOf(commit) ??
  null;

/** @internal */
export const readEditorCommitChangesHistoryTopStep = (
  editor: Editor,
  before: EditorDocumentValue,
  commit: EditorCommit,
  effects: readonly EditorEffect[]
): boolean => {
  const runtime = EDITOR_HISTORY_RUNTIMES.get(getEditorRuntimeOwner(editor));

  if (runtime) return runtime.changesTopStep(before, commit, effects);

  return (
    commit.tags.includes('historic') ||
    commit.annotations[documentReplacement.key] === true ||
    commit.annotations[pluginRemovalMigration.key] === true ||
    (!commit.tags.includes('history-skip') &&
      !shouldSkipHistoryForOnlyProperties(editor, before, commit, effects) &&
      (!withoutRetainedRecordSets(
        commit.changes,
        getCompiledEditorSchema(editor).recordSets
      ).empty ||
        effects.some(({ type: effect }) => effect.history !== 'skip')))
  );
};

/** @internal */
export const recordEditorHistoryEffect = <TValue>(
  editor: Editor,
  effect: EditorEffectType<TValue, EditorJsonValue, 'session'>,
  value: TValue,
  writeRecords: (tx: EditorUpdateTransaction) => void
): HistoryRecordResult => {
  const runtime = EDITOR_HISTORY_RUNTIMES.get(getEditorRuntimeOwner(editor));

  if (!runtime) throw new Error('Recording a session step requires History.');

  return runtime.record(editor, effect, value, writeRecords);
};

export const readEditorHistoryHeadRoots = (
  editor: Editor,
  direction: 'redo' | 'undo'
): EditorHistoryHeadRoots =>
  EDITOR_HISTORY_RUNTIMES.get(getEditorRuntimeOwner(editor))?.headRoots(
    direction
  ) ?? null;

export const readEditorCommitHistoryStep = (
  editor: Editor,
  commit: EditorCommit
) =>
  EDITOR_HISTORY_RUNTIMES.get(getEditorRuntimeOwner(editor))?.stepOf(commit) ??
  null;

export const mintEditorCommitHistoryStep = (
  editor: Editor,
  commit: EditorCommit
) =>
  EDITOR_HISTORY_RUNTIMES.get(getEditorRuntimeOwner(editor))?.mintStepOf(
    commit
  ) ?? null;

export const isEditorHistoryRestore = (editor: Editor, commit: EditorCommit) =>
  EDITOR_HISTORY_RUNTIMES.get(getEditorRuntimeOwner(editor))?.restores(
    commit
  ) ?? false;

export const replaceEditorUndoStep = (
  editor: Editor,
  step: string,
  change: DocumentChange,
  matches: (base: EditorDocumentValue) => boolean
) =>
  EDITOR_HISTORY_RUNTIMES.get(getEditorRuntimeOwner(editor))?.replaceUndoStep(
    step,
    change,
    matches
  ) ?? false;

export const forgetEditorHistoryStep = (editor: Editor, step: string) =>
  EDITOR_HISTORY_RUNTIMES.get(getEditorRuntimeOwner(editor))?.forgetStep(
    step
  ) ?? false;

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

export const getTransactionSpecContext = (editor: Editor) =>
  TRANSACTION_SPEC_CONTEXTS.get(getEditorRuntimeOwner(editor))?.at(-1);

const getReadProjectionFrame = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);

  // A finalized draft cannot be edited; reads can use its prepared view projection.
  return !getTransactionSpecContext(owner) || PREPARING_COMMIT.has(owner)
    ? getActiveScopeFrame(owner).readProjection
    : undefined;
};

export const getReadProjection = (editor: Editor) =>
  getReadProjectionFrame(editor)?.value;

export const getReadProjectionLane = (editor: Editor): ProjectionLane => {
  const frame = getReadProjectionFrame(editor);

  if (frame) return frame.lane;

  return isInCommandFrame(editor) ? 'proposed' : 'stored';
};

const PLACING = new WeakSet<TransactionSpecContext>();

export const setDraftCaret = (editor: Editor, caret: CaretState) => {
  const context = getDefined(getTransactionSpecContext(editor));

  context.caret = caret;
  bumpMutationVersion(editor);
  markTransactionChanged(editor);
};

const PLACEMENTS = new WeakMap<Editor, number>();
const PLACING_SPECS = new WeakSet<TransactionSpec>();
let countingEditors = 0;

export const countingPlacements = <T>(editor: Editor, run: () => T): T => {
  const owner = getEditorRuntimeOwner(editor);

  PLACEMENTS.set(owner, 0);
  countingEditors += 1;
  try {
    return run();
  } finally {
    countingEditors -= 1;
    PLACEMENTS.delete(owner);
  }
};

export const getPlacementCount = (editor: Editor) =>
  PLACEMENTS.get(getEditorRuntimeOwner(editor)) ?? 0;

const countPlacement = (editor: Editor) => {
  if (countingEditors === 0) return;

  const owner = getEditorRuntimeOwner(editor);
  const count = PLACEMENTS.get(owner);

  if (count !== undefined) PLACEMENTS.set(owner, count + 1);
};

/**
 * Builds a spec whose placements count only once it applies, so a spec draft
 * that is never applied placed nothing.
 */
const countingSpecPlacements = <T extends false | TransactionSpec>(
  editor: Editor,
  build: () => T
): T => {
  if (countingEditors === 0) return build();

  const owner = getEditorRuntimeOwner(editor);
  const before = PLACEMENTS.get(owner);

  if (before === undefined) return build();
  try {
    const spec = build();

    if (spec && PLACEMENTS.get(owner) !== before) PLACING_SPECS.add(spec);

    return spec;
  } finally {
    PLACEMENTS.set(owner, before);
  }
};

const markSelectionPlaced = (context: TransactionSpecContext) => {
  context.selectionWritten = true;
  context.strandedCaret = undefined;
};

export const placeSelection = <T>(editor: Editor, write: () => T): T => {
  countPlacement(editor);

  const context = getTransactionSpecContext(editor);

  if (!context || PLACING.has(context)) return write();

  const before = context.caret;
  let result: T;

  PLACING.add(context);
  try {
    result = write();
  } finally {
    PLACING.delete(context);
  }
  markSelectionPlaced(context);

  const placed = placeInDraft(editor, before, context.caret, () =>
    getEditorDocumentValue(editor)
  );

  if (placed) setDraftCaret(editor, placed);

  return result;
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
  const owner = getEditorRuntimeOwner(editor);
  const depth = TRANSACTION_SPEC_DRAFT_READ_DEPTH.get(owner) ?? 0;

  TRANSACTION_SPEC_DRAFT_READ_DEPTH.set(owner, depth + 1);

  try {
    return fn();
  } finally {
    if (depth === 0) TRANSACTION_SPEC_DRAFT_READ_DEPTH.delete(owner);
    else TRANSACTION_SPEC_DRAFT_READ_DEPTH.set(owner, depth);
  }
};

const suspendTransactionSpecDraft = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);
  const contexts = TRANSACTION_SPEC_CONTEXTS.get(owner);

  if (!contexts || contexts.length === 0) return () => {};

  TRANSACTION_SPEC_CONTEXTS.delete(owner);
  setActiveSpecNodeKeyOverlay(owner, null);
  const restoreAnchorScopes = suspendAnchorScopes(owner);

  return () => {
    if ((TRANSACTION_SPEC_CONTEXTS.get(owner)?.length ?? 0) > 0) {
      throw new Error(
        'Transaction spec contexts leaked from an ambient editor read.'
      );
    }

    restoreAnchorScopes();
    TRANSACTION_SPEC_CONTEXTS.set(owner, contexts);
    syncActiveSpecKeyOverlay(owner);
  };
};

const withContextsBelow = <T>(
  editor: Editor,
  context: TransactionSpecContext,
  fn: () => T
): T => {
  const owner = getEditorRuntimeOwner(editor);
  const contexts = getDefined(TRANSACTION_SPEC_CONTEXTS.get(owner));
  const above = contexts.splice(contexts.indexOf(context));

  syncActiveSpecKeyOverlay(owner);
  try {
    return fn();
  } finally {
    contexts.push(...above);
    TRANSACTION_SPEC_CONTEXTS.set(owner, contexts);
    syncActiveSpecKeyOverlay(owner);
  }
};

export const getTransactionSnapshot = (editor: Editor) =>
  getTransactionSpecContext(editor)?.snapshot;

export const getUpdateStartSnapshot = (editor: Editor) =>
  TRANSACTION_SPEC_CONTEXTS.get(getEditorRuntimeOwner(editor))?.at(0)?.snapshot;

export const getUpdateStartValue = (
  editor: Editor
): EditorDocumentValue | undefined => {
  const snapshot = getUpdateStartSnapshot(editor);

  return (
    snapshot &&
    (getChangeValue(snapshot.roots, snapshot.records) as EditorDocumentValue)
  );
};

/**
 * Final semantic tags visible to the active command layer.
 *
 * @internal
 */
export const getActiveEditorUpdateTags = (
  editor: Editor
): readonly EditorUpdateTag[] => {
  const owner = getEditorRuntimeOwner(editor);
  const contexts = TRANSACTION_SPEC_CONTEXTS.get(owner) ?? [];

  return reduceEditorUpdateTags([
    ...getCurrentUpdateTags(owner),
    ...contexts.flatMap((context) => [...context.snapshot.tags]),
  ]);
};

/**
 * Identity of the outermost update the active command layer runs in, shared
 * by every frame and nested update inside it.
 *
 * @internal
 */
export const getActiveEditorUpdateId = (editor: Editor): object | null =>
  TRANSACTION_SPEC_CONTEXTS.get(getEditorRuntimeOwner(editor))?.[0]?.id ?? null;

/**
 * Identities of the outermost active update and any prebuilt transaction specs
 * applied inside it.
 *
 * @internal
 */
export const getActiveEditorUpdateIds = (editor: Editor): readonly object[] => {
  const owner = getEditorRuntimeOwner(editor);
  const outer = TRANSACTION_SPEC_CONTEXTS.get(owner)?.[0];

  if (!outer) return [];

  const applied = outer.snapshot.appliedUpdateIds;

  if (!applied || applied.size === 0) return [outer.id];

  const ids = new Set<object>([outer.id]);

  for (const id of applied) ids.add(id);

  return [...ids];
};

const closeScopedTransactionAnchors = (snapshot: TransactionSnapshot) => {
  snapshot.token.active = false;
  for (const anchor of snapshot.scopedAnchors) anchor.release();
  snapshot.scopedAnchors.clear();
};

const getDocumentState = (editor: Editor) => {
  const context = getTransactionSpecContext(editor);

  return context ? context.documentState : DOCUMENT_STATE.get(editor);
};

const setDocumentState = (
  editor: Editor,
  value: Record<string, unknown> | undefined
) => {
  const context = getTransactionSpecContext(editor);

  if (context) {
    context.documentState = value;
    return;
  }

  if (value === undefined) DOCUMENT_STATE.delete(editor);
  else DOCUMENT_STATE.set(editor, value);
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
const copyDocumentState = (
  value: Readonly<Record<string, unknown>> | undefined
) => (value ? { ...value } : undefined);
const CURRENT_CHILDREN_ROOT = new WeakMap<Editor, string>();
const MUTATION_VERSION = new WeakMap<Editor, number>();
const READ_DEPTH = new WeakMap<Editor, number>();
const SNAPSHOT_VERSION = new WeakMap<Editor, number>();
const TRANSACTION_DEPTH = new WeakMap<Editor, number>();
const IN_DOCUMENT_REPLACEMENT = new WeakSet<Editor>();
const COMMIT_NOTIFICATION_DEPTH = new WeakMap<Editor, number>();
const POST_COMMIT_NOTIFICATION_QUEUE = new WeakMap<Editor, Array<() => void>>();
const TRANSACTION_SPEC_BASE = new WeakMap<
  TransactionSpec,
  Readonly<{
    context?: object;
    draftEpoch: number;
    editor: Editor;
    groupingIntent?: HistoryGroupingIntent | null;
    revision: number;
    updateIds?: readonly object[];
    viewDocument?: EditorDocumentValue;
  }>
>();
const TRANSACTION_SPEC_PARENT = new WeakMap<TransactionSpec, TransactionSpec>();
const TRANSACTION_SPEC_DOCUMENT_STATES = new WeakMap<
  TransactionSpec,
  Record<string, unknown> | undefined
>();
const TRANSACTION_SPEC_CONTENT_SLICE_ROOTS = new WeakMap<
  TransactionSpec,
  readonly string[]
>();
const TRANSACTION_SPEC_DELETED_ROOTS = new WeakMap<
  TransactionSpec,
  readonly string[]
>();
const TRANSACTION_SPEC_AFTER_COMMIT_HANDLERS = new WeakMap<
  TransactionSpec,
  readonly TransactionAfterCommitHandler[]
>();
const TRANSACTION_SPEC_LANDINGS = new WeakMap<
  TransactionSpec,
  Readonly<{ root: string; span: DraftSpan }>
>();
const APPLIED_SPEC_LANDINGS = new WeakMap<TransactionSpec, DraftTrack>();
const TRANSACTION_SPEC_CARETS = new WeakMap<TransactionSpec, CarriedCarets>();

/** @internal */
export const getAppliedSpecLanding = (spec: TransactionSpec) =>
  APPLIED_SPEC_LANDINGS.get(spec);

/** @internal */
export const getTransactionLanding = (editor: Editor) =>
  getTransactionSpecContext(editor)?.lastSpecLanding;

const trackLandedRange = (editor: Editor, range: Range) => {
  const snapshot = getDefined(getTransactionSnapshot(editor));
  const root = range.anchor.root ?? MAIN_ROOT_KEY;
  const index = snapshot.builder.getIndex(root);
  const schema = getEditorSchema(editor);
  // An edge inside a void tracks the void's outer edge, so the landing holds
  // the whole void with its text, even after a later step rewrites it.
  const edgeOf = (point: Point, side: 'from' | 'to') => {
    const atVoid = PathApi.ancestors(point.path).find((at) => {
      const node = index.find(at) as Descendant | undefined;

      return !!node && schema.isVoid(node);
    });

    return atVoid ? index.nodeRange(atVoid)[side] : index.positionAt(point);
  };

  return trackDraftSpans(snapshot, snapshot.builder, root, [
    { from: edgeOf(range.anchor, 'from'), to: edgeOf(range.focus, 'to') },
  ]);
};

const recordSpecLanding = (spec: TransactionSpec, track?: DraftTrack) => {
  const [span] = (track && settleDraftTrack(track)) ?? [];

  if (track && span) {
    TRANSACTION_SPEC_LANDINGS.set(spec, { root: track.root, span });
  }
};

/** Attach one observer to a prepared transaction without changing its contents. */
export const attachTransactionSpecAfterCommit = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  spec: TransactionSpec,
  handler: EditorCommitHandler<Editor<V, TPlugins>>
) => {
  const editor = TRANSACTION_SPEC_BASE.get(spec)?.editor as
    | Editor<V, TPlugins>
    | undefined;

  if (!editor) {
    throw new Error('Transaction spec is missing its opaque base.');
  }
  assertTransactionSpecBase(editor, spec);
  const previous = TRANSACTION_SPEC_AFTER_COMMIT_HANDLERS.get(spec) ?? [];

  TRANSACTION_SPEC_AFTER_COMMIT_HANDLERS.set(
    spec,
    Object.freeze([
      ...previous,
      {
        handler: handler as EditorCommitHandler<Editor>,
        kind: 'commit',
        root: getCurrentChildrenRoot(editor),
      },
    ])
  );

  return spec;
};

/** @internal */
export const afterActiveTransactionEnds = (
  editor: Editor,
  ended: () => void,
  options: Readonly<{ beforeListeners?: boolean }> = {}
) => {
  const snapshot = getTransactionSnapshot(getEditorRuntimeOwner(editor));

  if (!snapshot) return false;

  snapshot.afterCommitHandlers.push({
    beforeListeners: options.beforeListeners === true,
    ended,
    kind: 'ended',
  });

  return true;
};
const PREPARED_TRANSACTION_SPECS = new WeakMap<
  TransactionSpec,
  Readonly<{
    deferValidation: boolean;
    discardedNodeKeys: ReadonlySet<NodeKey>;
    document: object;
  }>
>();

export const isNotifyingNestedCommit = (editor: Editor) =>
  (COMMIT_NOTIFICATION_DEPTH.get(editor) ?? 0) > 1;

export const scheduleAfterCommitNotification = (
  editor: Editor,
  callback: () => void
) => {
  if ((COMMIT_NOTIFICATION_DEPTH.get(editor) ?? 0) === 0) {
    callback();
    return;
  }

  const queue = POST_COMMIT_NOTIFICATION_QUEUE.get(editor) ?? [];

  queue.push(callback);
  POST_COMMIT_NOTIFICATION_QUEUE.set(editor, queue);
};

const flushPostCommitNotificationQueue = (editor: Editor) => {
  const queue = POST_COMMIT_NOTIFICATION_QUEUE.get(editor);

  if (!queue) return;

  POST_COMMIT_NOTIFICATION_QUEUE.delete(editor);

  for (const callback of queue) callback();
};

const scheduleMicrotask =
  typeof queueMicrotask === 'function'
    ? queueMicrotask
    : (callback: () => void) => {
        void Promise.resolve().then(callback);
      };

export const getEditorChildrenRoot = (editor: Editor): string | undefined => {
  const context = getTransactionSpecContext(editor);

  if (context) return context.activeChildrenRoot;
  const scope = getActiveScopeFrame(editor);

  if (getReadProjection(editor)) {
    return scope.readProjectionRoot ?? scope.activeChildrenRoot;
  }

  return scope.activeChildrenRoot;
};

export const getActiveUpdateRoot = (editor: Editor): string | undefined =>
  getTransactionSpecContext(editor)?.activeUpdateRoot ??
  getActiveScopeFrame(editor).activeUpdateRoot;

export const withEditorUpdateRoot = <T>(
  editor: Editor,
  root: string,
  fn: () => T
): T => {
  const context = getTransactionSpecContext(editor);

  if (context) {
    const previousRoot = context.activeUpdateRoot;
    context.activeUpdateRoot = root;

    try {
      return fn();
    } finally {
      context.activeUpdateRoot = previousRoot;
    }
  }

  return withActiveScopeFrame(editor, { activeUpdateRoot: root }, fn);
};

export const getEditorUpdateRoot = (editor: Editor): string =>
  getActiveUpdateRoot(getEditorRuntimeOwner(editor)) ??
  getEditorRuntimeRoot(editor);

/** @internal */
export const resolveLocationRoot = (
  editor: Editor,
  target: NodeTarget | NodeSelection | undefined
): RootKey => {
  if (target === undefined) return getEditorUpdateRoot(editor);

  if (typeof target === 'object' && target !== null) {
    if (SelectionApi.isNode(target)) {
      return target.root ?? getEditorUpdateRoot(editor);
    }

    const locationRoot = getReadLocationRoot(
      target as Location | Span | undefined
    );

    if (locationRoot !== undefined) return locationRoot;
  }

  const route = routeNodeTarget(editor, target);

  return route?.root ?? getEditorUpdateRoot(editor);
};

export const isInTransaction = (editor: Editor) =>
  getEditorTransactionDepth(editor) > 0;

export const getEditorReadDepth = (editor: Editor) =>
  READ_DEPTH.get(getEditorRuntimeOwner(editor)) ?? 0;

export const getEditorTransactionDepth = (editor: Editor) =>
  getTransactionSpecContext(editor)?.depth ??
  TRANSACTION_DEPTH.get(getEditorRuntimeOwner(editor)) ??
  0;

/** Register an internal acceptance guard that runs before a draft publishes. */
export const registerEditorTransactionGuard = (
  editor: Editor,
  guard: EditorTransactionGuard
) => {
  const owner = getEditorRuntimeOwner(editor);
  const guards = TRANSACTION_GUARDS.get(owner) ?? new Set();

  guards.add(guard);
  TRANSACTION_GUARDS.set(owner, guards);
  let active = true;

  return () => {
    if (!active) return;

    active = false;
    guards.delete(guard);
    if (guards.size === 0) TRANSACTION_GUARDS.delete(owner);
  };
};

/**
 * Make the editor's drafts track which letters each step keeps, moves or a
 * user writes, until the returned release runs. A draft already open keeps
 * its setting.
 *
 * @internal
 */
export const trackEditorLetters = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);
  let active = true;

  LETTER_TRACKERS.set(owner, (LETTER_TRACKERS.get(owner) ?? 0) + 1);

  return () => {
    if (!active) return;

    active = false;
    const count = (LETTER_TRACKERS.get(owner) ?? 1) - 1;

    if (count > 0) LETTER_TRACKERS.set(owner, count);
    else LETTER_TRACKERS.delete(owner);
  };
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

const RECORDING_FRONTIERS = new WeakMap<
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

const noteKeyRead = (editor: Editor, key: NodeKey) => {
  for (const { snapshot } of TRANSACTION_SPEC_CONTEXTS.get(
    getEditorRuntimeOwner(editor)
  ) ?? []) {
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
        draft ??= retainTransactionSnapshotIndex(editor, snapshot, root);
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
    letters,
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
    /** A frame draft's new letters, in its written document. */
    letters?: NewLetters;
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
  const recordedLetters = new Map<string, LetterSpan[]>();
  const recordedRuns =
    mapPosition && plainSteps
      ? recordedCarriedRuns(plainSteps.steps, mapPosition, plainSteps.toStored)
      : [];

  if (mapPosition && plainToRecorded) {
    for (const [root, spans] of [
      ...mapNewLetters(plainBuilder.newLetters, plainToRecorded),
      ...(letters ? mapNewLetters(letters, mapPosition) : []),
    ]) {
      recordedLetters.set(
        root,
        mergeSpans([...(recordedLetters.get(root) ?? []), ...spans])
      );
    }
  }

  if (plain) carryDraftNodeKeys(editor, snapshot, recorded, plain);

  const base = getChangeValue(
    snapshot.roots,
    snapshot.records
  ) as EditorDocumentValue;
  const inFrame = storedToWritten !== undefined;
  const anchorChange =
    inFrame || !hasScopedAnchorListeners(editor)
      ? undefined
      : recorded.anchorChange;

  if (anchorChange) {
    const written = snapshot.builder.value;

    notifyAnchorChanges(
      editor,
      anchorChange((root) =>
        DocumentIndex.fromValue(readDocumentRootChildren(written, root) ?? [])
      ),
      recorded.indexedAfter,
      { runtimePaths: false }
    );
  } else {
    context.exitAnchorScope();
    context.exitAnchorScope = enterAnchorScope(editor, base);
  }
  for (const restore of snapshot.runtimeIndexRollbacks.values()) restore();
  snapshot.runtimeIndexRollbacks.clear();
  snapshot.rootIndexes = new Map();
  snapshot.deletedRoots.clear();
  snapshot.discardedNodeKeys.clear();
  snapshot.builder = createEditorDocumentChangeBuilder(
    editor,
    getChangeValue(snapshot.roots, snapshot.records),
    snapshot.builderValidation ? { validation: snapshot.builderValidation } : {}
  );
  snapshot.activeChange = { change: snapshot.builder.change };
  context.caret = {
    ...context.baseCaret,
    root: snapshot.selectionRoot,
    selection: null,
  };
  const checkpoint = frontier?.checkpoint;
  const resumes = checkpoint !== undefined && checkpoint.steps.length > 0;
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
        ...(recordedLetters.size > 0 ? { letters: recordedLetters } : {}),
        ...(recordedRuns.length > 0 ? { carried: recordedRuns } : {}),
      }),
      { notifyTransactionListeners: false }
    );
  };

  if (anchorChange) rebuildUnderAnchors(editor, base, applyRecorded);
  else applyRecorded();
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

/** Run a pure text-insert operation while marking stored history grouping intent. */
export const withHistoryTextInsertIntent = <T>(
  editor: Editor,
  fn: () => T
): T => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot) return fn();

  const beforeSteps = snapshot.builder.draftSteps.length;

  snapshot.textInsertIntentDepth = (snapshot.textInsertIntentDepth ?? 0) + 1;
  try {
    return fn();
  } finally {
    snapshot.textInsertIntentDepth -= 1;
    if (snapshot.builder.draftSteps.length > beforeSteps) {
      snapshot.groupingIntent = combineHistoryGroupingIntent(
        snapshot.groupingIntent,
        Object.freeze({ kind: 'text-insert' })
      );
    }
  }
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

const activeProposeOnly = (editor: Editor) => {
  const placement = currentPlacement(editor);

  return placement && placement !== 'base'
    ? getProposeOnlyCapability(placement)
    : undefined;
};

const assertProposeOnlyStepRoot = (editor: Editor, change: DocumentChange) => {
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

const rootsThatCanMoveHolders = (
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

const ROOT_DIRECTORIES = new WeakMap<Editor, RootDirectory>();

const advanceStoredRootDirectory = (
  owner: Editor,
  changed: (() => Iterable<string>) | null,
  drafted?: Readonly<{ change: DocumentChange; directory: StateRootDirectory }>
) => {
  const roots = getEditorDocumentRoots(owner);
  const properties = internedUniquePropertiesOf(getCompiledEditorSchema(owner));
  const stored = ROOT_DIRECTORIES.get(owner);
  const advanced = drafted?.directory.advanced;
  const known =
    advanced && advanced.change === drafted?.change
      ? advanced.directory
      : stored;
  const rebuild = !changed || !known || known.uniqueProperties !== properties;

  if (!rebuild && properties.length === 0) return;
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
  ROOT_DIRECTORIES.set(owner, directory);
};

export const seedUniqueMaps = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);
  const roots = getEditorDocumentRoots(editor);

  for (const root of Object.keys(roots)) {
    indexUniqueValues(owner, rootSourceOf(roots, root));
  }
  advanceStoredRootDirectory(owner, null);
};

// Reads the index without `getSnapshot`, whose selection read an authored
// preview works out over every root.
const shownRootIndex = (owner: Editor, root: string) =>
  withEditorRootChildren(owner, root, () =>
    getEditorProjectionSnapshotIndex(owner, getChildrenSource(owner))
  );

const PROJECTED_ROOT_DIRECTORIES = new WeakMap<
  Editor,
  WeakMap<EditorDocumentValue, RootDirectory>
>();

// Like a transaction's, a view's directory can still name a root the view
// drops.
const projectedRootDirectory = (
  owner: Editor,
  projection: EditorDocumentValue
): RootDirectory => {
  const properties = internedUniquePropertiesOf(getCompiledEditorSchema(owner));
  let directories = PROJECTED_ROOT_DIRECTORIES.get(owner);

  if (!directories) {
    directories = new WeakMap();
    PROJECTED_ROOT_DIRECTORIES.set(owner, directories);
  }
  const known = directories.get(projection);

  if (known?.uniqueProperties === properties) return known;
  const stored = ROOT_DIRECTORIES.get(owner);
  let directory =
    stored?.uniqueProperties === properties
      ? stored
      : emptyRootDirectory(owner);

  for (const root of visitRootNames(projection.roots)) {
    directory = advanceRootDirectory(
      owner,
      directory,
      root,
      valueRootNodes(projection, root),
      shownRootIndex(owner, root)
    );
  }
  directories.set(projection, directory);

  return directory;
};

// A state's directory advances from its start over every root the change
// creates, deletes or edits. It can still name a root whose edit a command
// frame's projection hides or that a later step took back, so lookups check
// each root's own map.
const transactionRootDirectory = (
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
        ? retainTransactionSnapshotIndex(owner, snapshot, root)
        : undefined
    );
  }
  snapshot.rootDirectory.advanced = { change, directory };

  return directory;
};

const readUniqueHolder = (editor: Editor, property: string, value: unknown) => {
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
  const update = getReadProjection(owner)
    ? undefined
    : TRANSACTION_SPEC_CONTEXTS.get(owner)?.[0];

  if (!update) return stateUniqueHolders(owner, property, value)[0] ?? null;
  const holder = draftUniqueHolder(owner, property, value);

  // A command frame's commit carries only the keys read while it ran, so the
  // key named here keeps naming the element the commit leaves the value on.
  if (holder) noteKeyRead(owner, holder.key);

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
      runtimeRootIndex(owner, root),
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
  const update = TRANSACTION_SPEC_CONTEXTS.get(owner)?.[0];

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
    withEditorDocumentProjection(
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
          getEditorRuntimeRootKeys(owner).every(
            (root) => !runtimeRootIndex(owner, root).pathOf(stored.key)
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
  const projection = getReadProjection(owner);

  if (!projection && getTransactionSpecContext(owner)) {
    return draftHolders(draftHolding(owner, property, value));
  }
  const stored = projection ? undefined : getEditorDocumentRoots(owner);
  const named = projection?.roots ?? stored ?? {};
  const holdersIn = (root: string) => {
    if (root !== MAIN_ROOT_KEY && !Object.hasOwn(named, root)) return [];
    const index = projection
      ? shownRootIndex(owner, root)
      : runtimeRootIndex(owner, root);
    const children = projection
      ? valueRootNodes(projection, root)
      : rootSourceOf(getDefined(stored), root);

    return holdersAt(
      root,
      readUniqueHolders(owner, index, children, property, value)
    );
  };
  const main = holdersIn(MAIN_ROOT_KEY);
  const directory = () => {
    if (projection) return projectedRootDirectory(owner, projection);
    if (
      ROOT_DIRECTORIES.get(owner)?.uniqueProperties !==
      internedUniquePropertiesOf(getCompiledEditorSchema(owner))
    ) {
      advanceStoredRootDirectory(owner, null);
    }

    return getDefined(ROOT_DIRECTORIES.get(owner));
  };

  if (main.length > 0) return main;

  return rootsHoldingValue(directory(), property, value)
    .toSorted()
    .flatMap(holdersIn);
};

const admitTransactionDraft = (editor: Editor) => {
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

  const stored = getChangeValue(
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

    applyTransactionSpecDocumentChangeStep(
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
      applyTransactionSpecDocumentChangeStep(editor, constructed, {
        notifyTransactionListeners: false,
        selectionMapping: 'representation',
        settles: options.settles,
      });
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
          retainTransactionSnapshotIndex(owner, snapshot, root),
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

/** Reject an external side effect while an editor transaction or plugin publication is active. */
export const assertEditorExternalMutationAllowed = (editor: Editor): void => {
  const owner = getEditorRuntimeOwner(editor);

  assertEditorNotDestroyed(owner);
  assertPluginPublicationInactive(owner);
  if (
    getEditorTransactionDepth(owner) > 0 ||
    (TRANSACTION_SPEC_CONTEXTS.get(owner)?.length ?? 0) > 0
  ) {
    throw new Error(
      'Yjs API mutations cannot run inside an editor update or transaction spec.'
    );
  }
};

const runEditorTransactionGuards = (
  guards: readonly EditorTransactionGuard[],
  before: EditorDocumentValue,
  after: EditorDocumentValue,
  change: DocumentChange,
  effects: readonly EditorEffect[],
  commit: EditorCommit,
  replace: boolean,
  schema: EditorSchemaIdentity,
  ignoreRefusals: boolean
) => {
  const publications: Array<() => void> = [];
  for (const guard of guards) {
    try {
      const publish = guard({
        after,
        before,
        change,
        effects,
        commit,
        replace,
        schema,
      });
      if (publish) publications.push(publish);
    } catch (error) {
      if (!ignoreRefusals || !(error instanceof EditorRefusalError)) {
        throw error;
      }
    }
  }
  return publications;
};

export const enterEditorRead = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);
  const depth = getEditorReadDepth(owner);
  READ_DEPTH.set(owner, depth + 1);

  return () => {
    if (depth === 0) {
      READ_DEPTH.delete(owner);
      drainAfterOpenDrafts(owner);
    } else {
      READ_DEPTH.set(owner, depth);
    }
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

  TRANSACTION_DEPTH.set(owner, depth + 1);
};

export const decrementEditorTransactionDepth = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);
  const context = getTransactionSpecContext(owner);

  if (context) {
    context.depth -= 1;
    return context.depth;
  }

  const nextDepth = (TRANSACTION_DEPTH.get(owner) ?? 1) - 1;
  TRANSACTION_DEPTH.set(owner, nextDepth);

  return nextDepth;
};

export const assertCanStartEditorWrite = (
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

const getVersion = (editor: Editor) => SNAPSHOT_VERSION.get(editor) ?? 0;

/** @internal */
export const getMutationVersion = (editor: Editor) =>
  getTransactionSpecContext(editor)?.mutationVersion ??
  MUTATION_VERSION.get(editor) ??
  0;

export const getSnapshotVersion = (editor: Editor) => getVersion(editor);

const setSnapshotVersion = (editor: Editor, version: number) => {
  SNAPSHOT_VERSION.set(editor, version);
};

const bumpMutationVersion = (editor: Editor) => {
  const context = getTransactionSpecContext(editor);

  if (context) {
    context.mutationVersion += 1;
    return;
  }

  MUTATION_VERSION.set(editor, getMutationVersion(editor) + 1);
};

const initializeVersionState = (editor: Editor) => {
  MUTATION_VERSION.set(editor, 0);
  setSnapshotVersion(editor, 0);
};

const getEditorRecordsJson = (editor: Editor, store: RecordStore) => {
  const cached = RECORDS_JSON.get(editor);

  if (cached?.store === store) return cached.json;

  const json = recordStoreToJson(store, cached?.json);

  RECORDS_JSON.set(editor, { json, store });

  return json;
};

type ChildrenSource = DocumentIndex | readonly Descendant[];

const EMPTY_CHILDREN: readonly Descendant[] = Object.freeze([]);

const childrenOf = (source: ChildrenSource) =>
  source instanceof DocumentIndex
    ? (source.value as readonly Descendant[])
    : source;

const rootSourceOf = (
  roots: Readonly<Record<string, readonly Descendant[]>>,
  root: string
): ChildrenSource =>
  lazyRootOf(roots, root) ??
  readNamedRootChildren(roots, root) ??
  EMPTY_CHILDREN;

const setRoot = (
  target: Record<string, unknown>,
  root: string,
  source: ChildrenSource
) => {
  if (source instanceof DocumentIndex) setLazyRoot(target, root, source);
  else target[root] = source;
};

const ROOT_SWAPS = new WeakMap<
  object,
  Readonly<{
    next: Readonly<Record<string, readonly Descendant[]>>;
    root: string;
    source: ChildrenSource;
  }>
>();

const withRoot = (
  roots: Readonly<Record<string, readonly Descendant[]>>,
  root: string,
  source: ChildrenSource
): Readonly<Record<string, readonly Descendant[]>> => {
  const known = ROOT_SWAPS.get(roots);

  if (known?.root === root && known.source === source) return known.next;

  const next = copyRoots({}, roots) as Record<string, readonly Descendant[]>;

  setRoot(next, root, source);
  Object.freeze(next);
  if (Object.isFrozen(roots)) ROOT_SWAPS.set(roots, { next, root, source });

  return next;
};

const VALUE_ROOTS = new WeakMap<
  object,
  Readonly<Record<string, readonly Descendant[]>>
>();
const DOCUMENT_VALUES = new WeakMap<
  object,
  Readonly<{
    editor: Editor;
    fields: ReadonlyMap<string, unknown>;
    meta: Record<string, unknown> | undefined;
    records: RecordStore;
    value: EditorDocumentValue;
  }>
>();

const rootsOfValue = (
  value: JsonEditorValue
): Readonly<Record<string, readonly Descendant[]>> => {
  const known = VALUE_ROOTS.get(value);

  if (known) return known;

  const roots: Record<string, readonly Descendant[]> = {};

  copyRoot(roots, MAIN_ROOT_KEY, value, 'children');

  copyRoots(roots, value.roots ?? {});

  if (isFrozenWithRoots(value)) VALUE_ROOTS.set(value, Object.freeze(roots));

  return roots;
};

const savesStateKey = (
  fields: ReadonlyMap<string, Pick<EditorStateField, 'persist'>>,
  key: string
) => {
  const field = fields.get(key);

  return !field || Boolean(field.persist);
};

const savesMetaKey = (
  fields: ReadonlyMap<string, Pick<EditorStateField, 'collab' | 'persist'>>,
  key: string
) => {
  const field = fields.get(key);

  return !field || (field.collab !== 'shared' && Boolean(field.persist));
};

const stateFieldValuesEqual = <TValue>(
  field: EditorStateField<TValue>,
  left: TValue,
  right: TValue
) => {
  if (Object.is(left, right)) return true;
  if (!field.persist) return field.compare(left, right);
  if (left === undefined || right === undefined) return false;

  return areEditorJsonValuesEqual(
    field.serialize(left),
    field.serialize(right)
  );
};

/** One element a commit writes stored properties on, as it stood before. */
export type ElementPropertyWrite = Readonly<{
  element: Element;
  modifications: readonly PropertyModification[];
  path: Path;
  root: RootKey;
}>;

/** @internal */
export const readElementPropertyWrites = (
  editor: Editor,
  {
    before,
    commit,
  }: Readonly<{ before: EditorDocumentValue; commit: EditorCommit }>
): readonly ElementPropertyWrite[] | null => {
  const fields = getPluginRegistry(editor).stateFieldIdentities;

  if (
    commit.dirtyStateKeys.some((key) => savesStateKey(fields, key)) ||
    !documentChangeWritesOnlyElementProperties(commit.changes, before)
  ) {
    return null;
  }

  const writes: ElementPropertyWrite[] = [];

  for (const [root, rootChange] of getInternalDocumentChangeEntries(
    commit.changes
  )) {
    let document: DocumentIndex | undefined;
    let position = 0;

    for (let at = 0; at < rootChange.sections.length; at += 2) {
      if (rootChange.sections[at + 1] === -2) {
        document ??= valueRootIndex(before, root);

        const { path } = getDefined(document.nodeStartingAt(position));

        writes.push(
          Object.freeze({
            element: document.node(path) as Element,
            modifications: rootChange.data[
              at / 2
            ] as readonly PropertyModification[],
            path: Object.freeze([...path]),
            root,
          })
        );
      }
      position += getDefined(rootChange.sections[at]);
    }
  }

  return Object.freeze(writes);
};

const createEditorDocumentValue = <V extends Value>({
  editor,
  fields,
  meta,
  records,
  roots,
}: {
  editor: Editor;
  fields: ReadonlyMap<string, Pick<EditorStateField, 'persist' | 'serialize'>>;
  meta: Record<string, unknown> | undefined;
  records: RecordStore;
  roots: Readonly<Record<string, readonly Descendant[]>>;
}): EditorDocumentValue<V> => {
  const known = DOCUMENT_VALUES.get(roots);

  if (
    known?.editor === editor &&
    known.meta === meta &&
    known.records === records &&
    known.fields.size === fields.size &&
    [...fields].every(([key, field]) => known.fields.get(key) === field)
  ) {
    return known.value as EditorDocumentValue<V>;
  }

  countCoreWork('documentValues');

  const extraRoots: Record<string, readonly Descendant[]> = {};
  let hasExtraRoots = false;

  for (const root of visitRootNames(roots)) {
    if (root === MAIN_ROOT_KEY) continue;
    copyRoot(extraRoots, root, roots, root);
    hasExtraRoots = true;
  }
  const persistentMetaKeys = Object.keys(meta ?? {}).filter((key) =>
    savesMetaKey(fields, key)
  );
  const hasPersistentMeta = persistentMetaKeys.length > 0;
  const persistentMeta = hasPersistentMeta
    ? (() => {
        const result: Record<string, unknown> = {};

        // State codecs can be much larger than the visible document. Resolve
        // each immutable field only if persisted metadata is actually read.
        for (const key of persistentMetaKeys) {
          const field = fields.get(key);
          const item = meta?.[key];
          let encoded: unknown;
          let resolved = false;

          Object.defineProperty(result, key, {
            enumerable: true,
            get: () => {
              if (!resolved) {
                encoded = field ? field.serialize(item) : cloneFrozen(item);
                resolved = true;
              }

              return encoded;
            },
          });
        }

        return freezeOwnedJsonValue(result);
      })()
    : undefined;
  const value: Record<string, unknown> = {};

  if (Object.hasOwn(roots, MAIN_ROOT_KEY)) {
    copyRoot(value, 'children', roots, MAIN_ROOT_KEY);
  } else {
    value.children = Object.freeze([]);
  }
  if (persistentMeta) value.meta = persistentMeta;

  showValueRecords(value, records, (store) =>
    getEditorRecordsJson(editor, store)
  );
  if (hasExtraRoots) value.roots = Object.freeze(extraRoots);

  const documentValue = Object.freeze(value) as EditorDocumentValue<V>;

  if (Object.isFrozen(roots)) {
    const owner = getEditorRuntimeOwner(editor);
    const lane = getReadProjectionLane(owner);

    registerValueIdLookup(documentValue, (id) => {
      const currentRoots = getEditorDocumentRoots(owner);

      for (const root of visitRootNames(roots)) {
        const source = rootSourceOf(roots, root);
        const snapshotIndex =
          snapshotIndexOf(owner, source, lane) ??
          (currentRoots === roots ? runtimeRootIndex(owner, root) : undefined);

        if (!snapshotIndex) continue;

        const topology = uniqueTopologyOf(owner, snapshotIndex, source);
        const holding = topology && topologyHolding(topology, 'id', id);
        const first = holding?.all()[0];

        if (first) {
          return { path: first.path, root };
        }
      }

      return null;
    });

    DOCUMENT_VALUES.set(roots, {
      editor,
      fields,
      meta,
      records,
      value: documentValue,
    });
  }

  return documentValue;
};

const projectStagedSharedFields = (
  base: RecordStore,
  staged: ReadonlyMap<string, StagedSharedField>
): RecordStore => {
  if (staged.size === 0) return base;

  const steps: V4RegisterStep[] = [];

  for (const entry of staged.values()) {
    if (
      !entry.clearRegister &&
      entry.compare(entry.baselineValue, entry.value)
    ) {
      continue;
    }

    steps.push({
      after:
        entry.clearRegister || entry.value === undefined
          ? null
          : canonicalRecordJson(entry.serialize(entry.value)),
      id: entry.key,
      op: 'set_register',
      set: V4_REGISTER_SET,
      writeId: `staged:${entry.key}`,
    });
  }

  return steps.length > 0 ? applyV4RegisterSteps(base, steps) : base;
};

/**
 * The records of the document `editor` reads: its transaction draft's, or its
 * committed ones.
 *
 * @internal
 */
export const getEditorDocumentRecords = (editor: Editor): RecordStore => {
  const context = getTransactionSpecContext(editor);

  if (!context) return RECORDS.get(editor) ?? EMPTY_RECORD_STORE;

  const base = getValueRecords(context.snapshot.builder.value);

  return context.snapshot.stagedSharedFields.size > 0
    ? projectStagedSharedFields(base, context.snapshot.stagedSharedFields)
    : base;
};

const getCurrentChildrenRoot = (editor: Editor): string => {
  const context = getTransactionSpecContext(editor);

  if (context) return context.currentChildrenRoot;
  if (getReadProjection(editor)) {
    return (
      getActiveScopeFrame(editor).readProjectionRoot ??
      CURRENT_CHILDREN_ROOT.get(editor) ??
      MAIN_ROOT_KEY
    );
  }

  return CURRENT_CHILDREN_ROOT.get(editor) ?? MAIN_ROOT_KEY;
};

const getNodeSelectionRoot = (
  editor: Editor,
  selection: NodeSelection,
  from: 'stored' | 'target'
) =>
  selection.root ??
  (from === 'target' ? getCurrentChildrenRoot(editor) : MAIN_ROOT_KEY);

const getCachedSnapshot = (
  editor: Editor,
  root = getCurrentChildrenRoot(editor)
) =>
  getTransactionSpecContext(editor)
    ? undefined
    : SNAPSHOT_CACHE.get(editor)?.get(root);

const setCachedSnapshot = (
  editor: Editor,
  snapshot: EditorSnapshot,
  root = getCurrentChildrenRoot(editor)
) => {
  if (getTransactionSpecContext(editor)) return;

  const cache = SNAPSHOT_CACHE.get(editor) ?? new Map();

  cache.set(root, snapshot);
  SNAPSHOT_CACHE.set(editor, cache);
};

const clearSnapshotCache = (editor: Editor) => {
  if (getTransactionSpecContext(editor)) return;

  SNAPSHOT_CACHE.delete(editor);
};

const withLocationRootRead = <T>(
  editor: Editor,
  location: Location | Span | undefined,
  fn: () => T,
  options?: { selectionFallback?: boolean }
): T => {
  const root =
    getReadLocationRoot(location) ??
    getEditorChildrenRoot(editor) ??
    (options?.selectionFallback && getCurrentSelection(editor)
      ? getCurrentSelectionRoot(editor)
      : undefined);

  return root
    ? withRoutedCallerScope(editor, () =>
        withEditorRootChildren(editor, root, fn)
      )
    : fn();
};

const withOptionsRootRead = <T>(
  editor: Editor,
  options: { at?: Location | NodeSelection | Span } | undefined,
  fn: () => T,
  queryOptions?: { selectionFallback?: boolean }
): T => {
  if (SelectionApi.isNode(options?.at)) {
    const { root = getCurrentChildrenRoot(editor) } = options.at;

    return withRoutedCallerScope(editor, () =>
      withEditorRootChildren(editor, root, fn)
    );
  }

  return withLocationRootRead(editor, options?.at, fn, queryOptions);
};

const withOptionsRootGenerator = <T>(
  editor: Editor,
  options: { at?: Location | NodeSelection | Span } | undefined,
  create: () => Iterable<T>,
  queryOptions?: { selectionFallback?: boolean }
): Generator<T, void, undefined> =>
  (function* rootedReadGenerator() {
    if (SelectionApi.isNode(options?.at)) {
      yield* withRoutedCallerScopeGenerator(
        editor,
        withEditorRootChildrenGenerator(
          editor,
          options.at.root ?? getCurrentChildrenRoot(editor),
          create
        )
      );
      return;
    }

    const root =
      getReadLocationRoot(options?.at) ??
      getEditorChildrenRoot(editor) ??
      (queryOptions?.selectionFallback && getCurrentSelection(editor)
        ? getCurrentSelectionRoot(editor)
        : undefined);

    if (root) {
      yield* withRoutedCallerScopeGenerator(
        editor,
        withEditorRootChildrenGenerator(editor, root, create)
      );
      return;
    }

    yield* create();
  })();

const assertPathShape = (path: Path) => {
  if (!PathApi.isPath(path)) {
    throw new Error('Got non-numeric path index');
  }
};

const assertLocationPathShape = (location: Location | Span) => {
  if (LocationApi.isSpan(location)) {
    assertPathShape(location[0]);
    assertPathShape(location[1]);
    return;
  }

  if (PathApi.isPath(location)) {
    return;
  }

  if (LocationApi.isPoint(location)) {
    assertPathShape(location.path);
    return;
  }

  assertPathShape(location.anchor.path);
  assertPathShape(location.focus.path);
};

const hasLocationPath = (
  editor: Editor,
  location: Location | Span
): boolean => {
  assertLocationPathShape(location);

  if (LocationApi.isSpan(location)) {
    return NodeApi.has(editor, location[0]) && NodeApi.has(editor, location[1]);
  }

  if (PathApi.isPath(location)) {
    return NodeApi.has(editor, location);
  }

  if (LocationApi.isPoint(location)) {
    return NodeApi.has(editor, location.path);
  }

  return (
    NodeApi.has(editor, location.anchor.path) &&
    NodeApi.has(editor, location.focus.path)
  );
};

const hasReadableNodeCollection = (
  editor: Editor,
  options: { at?: Location | NodeSelection | Span } | undefined
): boolean =>
  options?.at === undefined ||
  SelectionApi.isNode(options.at) ||
  hasLocationPath(editor, options.at);

const readNodeEntry = <T extends PliteNode>(
  editor: Editor,
  at: Location
): NodeEntry<T> | undefined => {
  if (!hasLocationPath(editor, at)) return undefined;

  return getNode(editor, at) as NodeEntry<T>;
};

const readNodePath = (
  editor: Editor,
  at: Location,
  options: EditorPathOptions = {}
): Path | undefined => {
  if (!hasLocationPath(editor, at)) return undefined;

  const path = getEditorRuntime(editor).path(at, options);
  assertPathShape(path);

  if (NodeApi.has(editor, path)) return path;

  return undefined;
};

export const resolveNodeTargetLocation = (
  editor: Editor,
  target: TextTarget
): Location | undefined => {
  if (typeof target === 'string') {
    return getPathByNodeKey(editor, target) ?? undefined;
  }
  if (!NodeApi.isDescendant(target)) {
    const { path } = target as { path?: unknown };

    if (
      !Array.isArray(target) &&
      !('offset' in target) &&
      Array.isArray(path)
    ) {
      return path as Path;
    }
    const location = target as Location;

    assertLocationPathShape(location);
    return location;
  }

  const owner = getEditorRuntimeOwner(editor);
  const lane = getReadProjectionLane(owner);
  const readPath = () => {
    const nodeKey = getNodeKeyForNode(target, owner, lane);

    return nodeKey
      ? (getPathByNodeKey(editor, nodeKey) ?? undefined)
      : undefined;
  };

  const path = readPath();

  if (path || !getReadProjection(owner)) return path;
  // Nodes of a projected document register their keys when its index
  // materializes, as in `getEditorNodeKeyForNode`.
  getCurrentRuntimeIndex(owner).entries();

  return readPath();
};

type NodeTargetOptions = { at?: NodeTarget };

const getOptionsNodeTarget = (options: object | undefined) =>
  options && 'at' in options ? (options as NodeTargetOptions).at : undefined;

const LAST_TARGET_ROOTS = new WeakMap<Editor, string>();
const getLookupIndex = (
  owner: Editor,
  transactionSnapshot: TransactionSnapshot,
  root: string
) => {
  const known = getKnownTransactionIndex(transactionSnapshot, root);

  if (known) return known;

  const children = readNamedRootChildren(transactionSnapshot.roots, root);

  return children
    ? snapshotIndexOf(owner, children, getReadProjectionLane(owner))
    : null;
};

const getRuntimeTargetRoot = (
  editor: Editor,
  nodeKey: NodeKey
): string | undefined => {
  const owner = getEditorRuntimeOwner(editor);
  const transactionSnapshot = getReadProjection(editor)
    ? undefined
    : getTransactionSnapshot(editor);

  const holds = (root: string) =>
    transactionSnapshot
      ? getLookupIndex(owner, transactionSnapshot, root)?.pathOf(nodeKey)
      : withEditorRootChildren(editor, root, () =>
          getPathByNodeKey(editor, nodeKey)
        );
  const likely = new Set([
    getCurrentChildrenRoot(editor),
    MAIN_ROOT_KEY,
    LAST_TARGET_ROOTS.get(owner) ?? MAIN_ROOT_KEY,
  ]);
  const root =
    [...likely].find(holds) ??
    getEditorRuntimeRootKeys(editor).find(
      (key) => !likely.has(key) && holds(key)
    );

  if (root !== undefined) LAST_TARGET_ROOTS.set(owner, root);

  return root;
};

/** @internal */
export const UNPLACED_TARGET: ElementIdTarget = Object.freeze({ id: '' });

export const elementIdOf = (target: unknown): string | undefined => {
  if (typeof target !== 'object' || target === null || Array.isArray(target)) {
    return undefined;
  }
  const keys = Reflect.ownKeys(target);

  if (keys.length !== 1 || keys[0] !== 'id') return undefined;
  const { id } = target as ElementIdTarget;

  return typeof id === 'string' ? id : undefined;
};

type NodeTargetRoute<TTarget> = Readonly<{
  path?: Path;
  root: string | undefined;
  target: Exclude<TTarget, ElementIdTarget> | NodeKey;
}>;

const routeNodeTarget = <
  TTarget extends NodeTarget | NodeSelection | Span | undefined,
>(
  editor: Editor,
  target: TTarget
): NodeTargetRoute<TTarget> | null => {
  if (target === UNPLACED_TARGET) return null;

  const id = elementIdOf(target);

  if (id === undefined) {
    return {
      root: getNodeTargetRoot(editor, target),
      target: target as Exclude<TTarget, ElementIdTarget>,
    };
  }
  const holder = lookupElementId(editor, id);

  if (!holder) return null;

  const { viewReadRoot } = getActiveScopeFrame(editor);

  if (viewReadRoot !== undefined && holder.root !== viewReadRoot) return null;

  return { path: holder.path, root: holder.root, target: holder.key };
};

export const getNodeTargetRoot = (
  editor: Editor,
  target: NodeTarget | NodeSelection | Span | undefined
) => {
  if (typeof target === 'string') {
    return getRuntimeTargetRoot(editor, target);
  }
  if (NodeApi.isDescendant(target)) {
    const owner = getEditorRuntimeOwner(editor);
    const key = getNodeKeyForNode(target, owner, getReadProjectionLane(owner));
    const root = key && getRuntimeTargetRoot(editor, key);

    if (root) return root;

    const found = resolveEditorNodeKeyForNode(editor, target);

    return found ? getRuntimeTargetRoot(editor, found) : undefined;
  }

  return undefined;
};

const getSelectionNodeTargetRoot = (
  editor: Editor,
  target: Descendant | NodeKey
) => {
  if (typeof target === 'string') return getRuntimeTargetRoot(editor, target);

  const owner = getEditorRuntimeOwner(editor);
  const nodeKey = getNodeKeyForNode(
    target,
    owner,
    getReadProjectionLane(owner)
  );

  return nodeKey ? getRuntimeTargetRoot(editor, nodeKey) : undefined;
};

const inTargetRoot = <T>(
  editor: Editor,
  root: string | undefined,
  fn: () => T
): T =>
  root
    ? withRoutedCallerScope(editor, () =>
        withEditorRootChildren(editor, root, fn)
      )
    : fn();

const readAtNodeTarget = <T>(
  editor: Editor,
  target: NodeTarget,
  miss: T,
  read: (at: Location, root: string | undefined) => T
): T => {
  const route = routeNodeTarget(editor, target);

  if (!route) return miss;

  return inTargetRoot(editor, route.root, () => {
    const at = route.path ?? resolveNodeTargetLocation(editor, route.target);

    return at ? read(at, route.root) : miss;
  });
};

const assertInTargetRoot = (
  root: string | undefined,
  location: Location | undefined
) => {
  const other = location && getLocationRoot(location);

  if (root !== undefined && other !== undefined && other !== root) {
    throw new Error('Cannot read an editor location across multiple roots.');
  }
};

const routeOptions = <TOptions extends object>(
  options: TOptions,
  { target }: NodeTargetRoute<unknown>
): TOptions =>
  getOptionsNodeTarget(options) === target
    ? options
    : { ...options, at: target };

const readAtOptionsTarget = <TOptions extends object, T>(
  editor: Editor,
  options: TOptions,
  miss: T,
  read: (options: TOptions) => T
): T => {
  const route = routeNodeTarget(editor, getOptionsNodeTarget(options));

  return route
    ? inTargetRoot(editor, route.root, () => read(routeOptions(options, route)))
    : miss;
};

const withReadGeneratorScope = <T>(
  editor: Editor,
  iterable: Iterable<T>
): Generator<T, void, undefined> =>
  (function* scopedReadGenerator() {
    const iterator = iterable[Symbol.iterator]();
    let done = false;

    try {
      while (true) {
        const exitRead = enterEditorRead(editor);
        let result: IteratorResult<T>;

        try {
          result = iterator.next();
        } finally {
          exitRead();
        }
        if (result.done) {
          done = true;
          return;
        }
        yield result.value;
      }
    } finally {
      if (!done) {
        const exitRead = enterEditorRead(editor);

        try {
          iterator.return?.();
        } finally {
          exitRead();
        }
      }
    }
  })();

const readAtOptionsTargetGenerator = <TOptions extends object, T>(
  editor: Editor,
  options: TOptions,
  create: (options: TOptions) => Iterable<T>
): Generator<T, void, undefined> => {
  const inRead = !isInTransaction(editor);
  const route = routeNodeTarget(editor, getOptionsNodeTarget(options));

  if (!route) return (function* missedNodeTarget() {})();
  const routed = routeOptions(options, route);
  const generator = route.root
    ? withRoutedCallerScopeGenerator(
        editor,
        withEditorRootChildrenGenerator(editor, route.root, () =>
          create(routed)
        )
      )
    : (function* unscopedNodeTargetGenerator() {
        yield* create(routed);
      })();

  return inRead ? withReadGeneratorScope(editor, generator) : generator;
};

const readElementEntry = (
  editor: Editor,
  { key, path, root }: EditorUniqueHolder
) =>
  Object.freeze({
    key,
    node: withEditorRootChildren(editor, root, () => getNode(editor, path)[0]),
    path,
    ...(root !== MAIN_ROOT_KEY && { root }),
  });

const localizeLocation = (location: Location): Location =>
  LocationApi.isPath(location) ? location : stripLocationRoots(location);

type NodeMatchOptions = {
  match?: NodeMatch;
  type?: import('../interfaces/node').NodeTypeSelector;
};

type NormalizedNodeMatchOptions<TOptions extends object> = Omit<
  TOptions,
  'match' | 'type'
> & {
  match?: NodeMatchPredicate;
};

type ResolvedNodeTargetOptions<TOptions extends NodeTargetOptions> = Omit<
  NormalizedNodeMatchOptions<TOptions>,
  'at'
> & {
  at?: Location;
};

const normalizeNodeMatchOption = <TOptions extends object>(
  editor: Editor,
  options: TOptions
): NormalizedNodeMatchOptions<TOptions> => {
  const callerOptions = keepCallbacksInCallerScope(editor, options);

  if (!('match' in callerOptions) && !('type' in callerOptions)) {
    return callerOptions;
  }

  const {
    match: optionMatch,
    type,
    ...rest
  } = callerOptions as TOptions & NodeMatchOptions;
  const match = normalizeCallerMatch(editor, type, optionMatch);

  return { ...rest, match };
};

type CallerCallbackOptions = {
  compare?: (...args: never[]) => unknown;
  merge?: (...args: never[]) => unknown;
  split?: { match?: NodeMatch };
};

const keepCallbacksInCallerScope = <TOptions extends object>(
  editor: Editor,
  options: TOptions
): TOptions => {
  const { compare, merge, split } = options as TOptions & CallerCallbackOptions;

  if (!compare && !merge && !split?.match) return options;

  return {
    ...options,
    ...(compare && { compare: inCallerScope(editor, compare) }),
    ...(merge && { merge: inCallerScope(editor, merge) }),
    ...(split?.match && {
      split: { ...split, match: inCallerScope(editor, split.match) },
    }),
  };
};

const resolveNodeTargetOptions = <TOptions extends NodeTargetOptions>(
  editor: Editor,
  options: TOptions | undefined
): null | ResolvedNodeTargetOptions<TOptions> | undefined => {
  if (!options || options.at === undefined) {
    return options
      ? (normalizeNodeMatchOption(
          editor,
          options
        ) as ResolvedNodeTargetOptions<TOptions>)
      : undefined;
  }

  const at = resolveNodeTargetLocation(editor, options.at as TextTarget);

  if (at === undefined) return null;

  return normalizeNodeMatchOption(editor, {
    ...options,
    at,
  });
};

type NodeTargetOrSpanOptions = {
  at?: NodeSelection | NodeTarget | Span;
};

type ResolvedNodeTargetOrSpanOptions<TOptions extends NodeTargetOrSpanOptions> =
  Omit<NormalizedNodeMatchOptions<TOptions>, 'at'> & {
    at?: Location | NodeSelection | Span;
  };

const rangeCoversBlock = (
  schema: Pick<ReturnType<typeof getEditorSchema>, 'isBlock' | 'isVoid'>,
  block: Element,
  path: Path,
  start: Point,
  end: Point
): boolean => {
  let firstText: Path | null = null;
  let hasContent = false;

  for (const [index, child] of block.children.entries()) {
    const childPath = path.concat(index);

    if (NodeApi.isElement(child) && schema.isBlock(child)) {
      if (!rangeCoversBlock(schema, child, childPath, start, end)) {
        return false;
      }

      hasContent = true;
      continue;
    }

    const texts = NodeApi.isText(child)
      ? [[child, []] as const]
      : NodeApi.texts(child);

    for (const [text, relative] of texts) {
      const textPath = childPath.concat(relative);
      const parent =
        relative.length > 0 ? NodeApi.parent(child, relative) : block;
      const isVoid = NodeApi.isElement(parent) && schema.isVoid(parent);
      const length = isVoid ? 1 : text.text.length;

      firstText ??= textPath;

      if (length === 0) continue;

      hasContent = true;

      const fromStart = PathApi.compare(textPath, start.path);
      const toEnd = PathApi.compare(textPath, end.path);

      if (fromStart < 0 || toEnd > 0) return false;
      if (isVoid) continue;
      if (fromStart === 0 && start.offset > 0) return false;
      if (toEnd === 0 && end.offset < length) return false;
    }
  }

  if (hasContent) return true;
  if (firstText) {
    const place = { offset: 0, path: firstText };

    return (
      PointApi.compare(start, place) <= 0 && PointApi.compare(end, place) >= 0
    );
  }

  return (
    PathApi.compare(start.path, path) < 0 && PathApi.compare(end.path, path) > 0
  );
};

const narrowCoveredBlocks = (
  entries: ReadonlyArray<NodeEntry<Element>>,
  mode: 'all' | 'highest' | 'lowest' | undefined
) => {
  if (mode === 'highest') {
    let top: Path | null = null;

    return entries.filter(([, path]) => {
      if (top && PathApi.isAncestor(top, path)) return false;

      top = path;

      return true;
    });
  }
  if (mode === 'lowest') {
    return entries.filter(
      ([, path], index) =>
        !entries[index + 1] || !PathApi.isAncestor(path, entries[index + 1][1])
    );
  }

  return entries;
};

const resolveNodeTargetOrSpanOptions = <
  TOptions extends NodeTargetOrSpanOptions,
>(
  editor: Editor,
  options: TOptions | undefined
): null | ResolvedNodeTargetOrSpanOptions<TOptions> | undefined => {
  if (!options || options.at === undefined) {
    return options
      ? (normalizeNodeMatchOption(
          editor,
          options
        ) as ResolvedNodeTargetOrSpanOptions<TOptions>)
      : undefined;
  }
  if (SelectionApi.isNode(options.at)) {
    return normalizeNodeMatchOption(
      editor,
      options
    ) as ResolvedNodeTargetOrSpanOptions<TOptions>;
  }
  if (LocationApi.isSpan(options.at)) {
    return normalizeNodeMatchOption(
      editor,
      options
    ) as ResolvedNodeTargetOrSpanOptions<TOptions>;
  }

  const at = resolveNodeTargetLocation(editor, options.at as TextTarget);

  if (at === undefined) return null;

  return normalizeNodeMatchOption(editor, {
    ...options,
    at,
  });
};

const readNodeChildren = (
  editor: Editor,
  at: Location = []
): readonly PliteNode[] => {
  if (!hasLocationPath(editor, at)) {
    return [];
  }

  if (Array.isArray(at) && at.length === 0) {
    return getChildren(editor) as readonly PliteNode[];
  }

  const [node] = getNode(editor, at);

  return 'children' in node && Array.isArray(node.children)
    ? node.children
    : [];
};

const readNodeFirst = (editor: Editor, at: Location): NodeEntry | undefined => {
  if (!hasLocationPath(editor, at)) return undefined;

  return getEditorRuntime(editor).first(at);
};

const readNodeLeaf = (
  editor: Editor,
  at: Location,
  options: EditorLeafOptions = {}
): NodeEntry<Text> | undefined => {
  if (!hasLocationPath(editor, at)) return undefined;

  return getEditorRuntime(editor).leaf(at, options);
};

const readNodeParent = (
  editor: Editor,
  at: Location,
  options: EditorParentOptions = {}
): NodeEntry<Ancestor> | undefined => {
  if (PathApi.isPath(at) && at.length === 0) return undefined;

  if (!hasLocationPath(editor, at)) return undefined;

  const { match: _match, type: _type, ...pathOptions } = options;

  return getEditorRuntime(editor).parent(at, pathOptions);
};

export const readPoint = (
  editor: Editor,
  at: Location,
  options: EditorPointOptions = {}
): Point | undefined => {
  if (!hasLocationPath(editor, at)) return undefined;
  if (!PathApi.isPath(at)) return getEditorRuntime(editor).point(at, options);

  const edge = readTextEdge(editor, at, options.edge ?? 'start');

  if (!edge) return undefined;

  const root = getEditorChildrenRoot(editor);

  return root && root !== MAIN_ROOT_KEY ? { ...edge, root } : edge;
};

const readPointEdge = (
  editor: Editor,
  at: Location,
  edge: 'start' | 'end'
): Point | undefined => readPoint(editor, at, { edge });

const readAdjacentPoint = (
  editor: Editor,
  at: Location,
  direction: 'after' | 'before',
  options = {}
): Point | undefined => {
  if (!hasLocationPath(editor, at)) {
    return undefined;
  }

  return direction === 'after'
    ? getEditorRuntime(editor).after(at, options)
    : getEditorRuntime(editor).before(at, options);
};

const readRangeEdges = (
  editor: Editor,
  at: Location
): readonly [Point, Point] | undefined => {
  if (!hasLocationPath(editor, at)) return undefined;

  return getEditorRuntime(editor).edges(at);
};

const readRange = (
  editor: Editor,
  at: Location,
  to?: Location
): Range | undefined => {
  if (!hasLocationPath(editor, at) || (to && !hasLocationPath(editor, to))) {
    return undefined;
  }

  return getEditorRuntime(editor).range(at, to);
};

const readRangeFromEntries = (
  editor: Editor,
  entries: readonly NodeEntry[]
): Range | undefined => {
  const first = entries[0];
  const last = entries.at(-1);

  if (!first || !last) return undefined;

  return readRange(editor, first[1], last[1]);
};

const SHARED_FIELD_DECODE_CACHE = new WeakMap<
  object,
  WeakMap<object, Readonly<{ found: boolean; value: unknown }>>
>();

const readSharedFieldFromRecords = <TValue>(
  field: EditorStateField<TValue>,
  records: RecordStore
): Readonly<{ found: boolean; value: TValue }> => {
  const version = getRecordSetVersion(records, V4_REGISTER_SET);

  if (version === null) {
    return { found: false, value: resolveStateFieldInitial(field) as TValue };
  }

  let perVersion = SHARED_FIELD_DECODE_CACHE.get(version);

  if (!perVersion) {
    perVersion = new WeakMap();
    SHARED_FIELD_DECODE_CACHE.set(version, perVersion);
  }

  const cached = perVersion.get(field);

  if (cached) {
    return cached.found
      ? { found: true, value: isolateReadValue(cached.value) as TValue }
      : { found: false, value: resolveStateFieldInitial(field) as TValue };
  }

  const entry = readRecord(version, field.key);

  if (
    isRecord(entry) &&
    typeof entry.encoded === 'string' &&
    typeof entry.writeId === 'string'
  ) {
    const decoded = cloneFrozen(field.deserialize(JSON.parse(entry.encoded)));

    perVersion.set(field, Object.freeze({ found: true, value: decoded }));

    return {
      found: true,
      value: isolateReadValue(decoded),
    };
  }

  perVersion.set(field, Object.freeze({ found: false, value: undefined }));

  return { found: false, value: resolveStateFieldInitial(field) as TValue };
};

/** @internal */
export const readStateFieldFromDocumentValue = <TValue>(
  editor: Editor,
  field: EditorStateField<TValue>,
  document: EditorDocumentValue
): TValue => {
  getInstalledStateField(editor, field);

  if (field.collab === 'shared') {
    const fromRecords = readSharedFieldFromRecords(
      field,
      getValueRecords(document)
    );

    if (fromRecords.found) return fromRecords.value;
    if (document.meta && Object.hasOwn(document.meta, field.key)) {
      return isolateReadValue(
        cloneFrozen(field.deserialize(document.meta[field.key]))
      );
    }

    return fromRecords.value;
  }

  if (document.meta && Object.hasOwn(document.meta, field.key)) {
    if (!field.persist) {
      throw new Error(
        `State field "${field.key}" cannot load persisted metadata without persistence.`
      );
    }

    return isolateReadValue(
      cloneFrozen(field.deserialize(document.meta[field.key]))
    );
  }

  return resolveStateFieldInitial(field) as TValue;
};

const stripDocumentStateKey = (editor: Editor, key: string) => {
  const existingState = getDocumentState(editor);

  if (!existingState || !Object.hasOwn(existingState, key)) return;

  const nextState = { ...existingState };

  delete nextState[key];
  setDocumentState(
    editor,
    Object.keys(nextState).length === 0 ? undefined : nextState
  );
};

const stageSharedFieldWrite = <TValue>(
  editor: Editor,
  snapshot: TransactionSnapshot,
  field: EditorStateField<TValue>,
  storedValue: TValue,
  options?: Readonly<{ clearRegister?: boolean; forceRegisterWrite?: boolean }>
) => {
  const existing = snapshot.stagedSharedFields.get(field.key);
  const baselineValue = existing
    ? existing.baselineValue
    : readSharedFieldFromRecords(field, getValueRecords(snapshot.builder.value))
        .value;

  snapshot.stagedSharedFields.set(field.key, {
    baselineValue,
    ...(options?.clearRegister ? { clearRegister: true } : {}),
    compare: (left, right) => field.compare(left as TValue, right as TValue),
    effect: field.effect,
    ...(options?.forceRegisterWrite || existing?.forceRegisterWrite
      ? { forceRegisterWrite: true }
      : {}),
    key: field.key,
    serialize: (value) => field.serialize(value as TValue),
    value: storedValue,
  });
  bumpMutationVersion(editor);
  markTransactionChanged(editor);
};

const reconcileStagedSharedFields = (
  editor: Editor,
  snapshot: TransactionSnapshot,
  options?: Readonly<{ notifyTransactionListeners?: boolean }>
) => {
  while (snapshot.stagedSharedFields.size > 0) {
    const entries = [...snapshot.stagedSharedFields.values()];

    snapshot.stagedSharedFields.clear();

    const steps: V4RegisterStep[] = [];

    for (const entry of entries) {
      if (
        !entry.clearRegister &&
        !entry.forceRegisterWrite &&
        entry.compare(entry.baselineValue, entry.value)
      ) {
        for (let i = snapshot.effects.length - 1; i >= 0; i -= 1) {
          if (snapshot.effects[i]?.type === entry.effect) {
            snapshot.effects.splice(i, 1);
          }
        }
        snapshot.dirtyStateKeys.delete(entry.key);
        continue;
      }

      const writeId = getCompiledEditorSchema(editor).elementIdMint.next();
      const after =
        entry.clearRegister || entry.value === undefined
          ? null
          : canonicalRecordJson(entry.serialize(entry.value));

      steps.push({
        after,
        id: entry.key,
        op: 'set_register',
        set: V4_REGISTER_SET,
        writeId,
      });
    }

    if (steps.length > 0) {
      applyTransactionSpecDocumentChangeStep(
        editor,
        snapshot.builder.applyRecordChange(createRegisterDocumentChange(steps)),
        options?.notifyTransactionListeners === false
          ? { notifyTransactionListeners: false }
          : {}
      );
    }
  }
};

const syncDirtySharedStateKeysAndEffects = (
  editor: Editor,
  snapshot: TransactionSnapshot,
  beforeRecords: RecordStore,
  afterRecords: RecordStore
) => {
  const beforeVer = getRecordSetVersion(beforeRecords, V4_REGISTER_SET);
  const afterVer = getRecordSetVersion(afterRecords, V4_REGISTER_SET);

  if (beforeVer === afterVer) return;

  const fields = getStateFieldMap(editor);
  const keys = new Set([...recordSetIds(beforeVer), ...recordSetIds(afterVer)]);

  for (const key of keys) {
    if (
      areEditorJsonValuesEqual(
        readRecord(beforeVer, key),
        readRecord(afterVer, key)
      )
    ) {
      continue;
    }

    snapshot.dirtyStateKeys.add(key);

    const field = fields.get(key);

    if (
      field?.collab === 'shared' &&
      !snapshot.tags.has('collaboration') &&
      !snapshot.effects.some((effect) => effect.type === field.effect)
    ) {
      const previousValue = readSharedFieldFromRecords(
        field,
        beforeRecords
      ).value;
      const nextValue = readSharedFieldFromRecords(field, afterRecords).value;

      if (!field.compare(previousValue, nextValue)) {
        snapshot.effects.push(
          createEditorEffect(field.effect, {
            previousValue: isolateReadValue(previousValue),
            value: isolateReadValue(nextValue),
          })
        );
      }
    }
  }
};

export const activateStateField = <TValue>(
  editor: Editor,
  field: EditorStateField<TValue>
) => {
  const snapshot = getTransactionSnapshot(editor);
  const previousState = getDocumentState(editor);
  const previousRecords = getEditorDocumentRecords(editor);
  const wasHydrated = isStateFieldHydrated(editor, field.key);
  const hadStagedShared = snapshot?.stagedSharedFields.has(field.key) ?? false;
  const previousStagedShared = snapshot?.stagedSharedFields.get(field.key);
  const rollback = () => {
    setDocumentState(editor, previousState);
    if (!snapshot) {
      RECORDS.set(editor, previousRecords);
    } else if (hadStagedShared && previousStagedShared) {
      snapshot.stagedSharedFields.set(field.key, previousStagedShared);
    } else {
      snapshot.stagedSharedFields.delete(field.key);
    }
    restoreStateFieldHydration(editor, field.key, wasHydrated);
  };

  try {
    if (field.collab === 'shared') {
      const { found } = readSharedFieldFromRecords(field, previousRecords);
      const existingState = getDocumentState(editor);

      if (found) {
        stripDocumentStateKey(editor, field.key);
        markStateFieldHydrated(editor, field.key);
        return rollback;
      }

      if (existingState && Object.hasOwn(existingState, field.key)) {
        const hydratedValue = isStateFieldHydrated(editor, field.key)
          ? (existingState[field.key] as TValue)
          : cloneFrozen(field.deserialize(existingState[field.key]));

        stripDocumentStateKey(editor, field.key);
        markStateFieldHydrated(editor, field.key);

        const initialValue = resolveStateFieldInitial(field) as TValue;

        if (!stateFieldValuesEqual(field, hydratedValue, initialValue)) {
          if (snapshot) {
            stageSharedFieldWrite(editor, snapshot, field, hydratedValue);
          } else {
            RECORDS.set(
              editor,
              applyV4RegisterSteps(getEditorDocumentRecords(editor), [
                {
                  after: canonicalRecordJson(field.serialize(hydratedValue)),
                  id: field.key,
                  op: 'set_register',
                  set: V4_REGISTER_SET,
                  writeId: `init:${field.key}`,
                },
              ])
            );
          }
        }

        return rollback;
      }

      markStateFieldHydrated(editor, field.key);
      return rollback;
    }

    const existingState = getDocumentState(editor);

    if (existingState && Object.hasOwn(existingState, field.key)) {
      if (!isStateFieldHydrated(editor, field.key)) {
        if (!field.persist) {
          throw new Error(
            `State field "${field.key}" cannot load persisted metadata without persistence.`
          );
        }

        const decoded = cloneFrozen(
          field.deserialize(existingState[field.key])
        );
        setDocumentState(editor, {
          ...existingState,
          [field.key]: decoded,
        });
        markStateFieldHydrated(editor, field.key);
      }

      return rollback;
    }

    const initial = resolveStateFieldInitial(field);

    if (initial === undefined) {
      markStateFieldHydrated(editor, field.key);
      return rollback;
    }

    setDocumentState(editor, {
      ...existingState,
      [field.key]: cloneFrozen(initial),
    });
    markStateFieldHydrated(editor, field.key);
    return rollback;
  } catch (error) {
    rollback();
    throw error;
  }
};

const getStateFieldValue = <TValue>(
  editor: Editor,
  field: EditorStateField<TValue>
): TValue => {
  getInstalledStateField(editor, field);

  if (field.collab === 'shared') {
    const staged = getTransactionSnapshot(editor)?.stagedSharedFields.get(
      field.key
    );

    if (staged !== undefined) {
      return isolateReadValue(staged.value) as TValue;
    }

    return readSharedFieldFromRecords(field, getEditorDocumentRecords(editor))
      .value;
  }

  const state = getDocumentState(editor);

  if (state && Object.hasOwn(state, field.key)) {
    return isolateReadValue(state[field.key]) as TValue;
  }

  return resolveStateFieldInitial(field) as TValue;
};

const setStateFieldValue = <TValue>(
  editor: Editor,
  field: EditorStateField<TValue>,
  value: StateFieldValueInput<TValue>,
  options?: { emitEffect?: boolean }
) => {
  getInstalledStateField(editor, field);

  const previousValue = getStateFieldValue(editor, field);
  const nextValue = resolveStateFieldValue(previousValue, value);

  if (field.compare(previousValue, nextValue)) {
    return;
  }

  const storedValue = cloneFrozen(nextValue);

  if (options?.emitEffect !== false) {
    const snapshot = getTransactionSnapshot(editor);
    const previousEffect = snapshot?.effects.at(-1);

    emitEditorEffectInternal(
      editor,
      field.effect,
      {
        previousValue,
        value: storedValue,
      },
      { fromSetField: true }
    );

    if (snapshot && previousEffect?.type === field.effect) {
      const baseline = (previousEffect.value as StateFieldTransition<TValue>)
        .previousValue;

      snapshot.effects.splice(
        -2,
        2,
        ...(field.compare(baseline, storedValue)
          ? []
          : [
              Object.freeze({
                type: field.effect,
                value: Object.freeze({
                  previousValue: cloneFrozen(baseline),
                  value: cloneFrozen(storedValue),
                }),
              }),
            ])
      );

      if (field.collab !== 'shared') {
        const currentState = getDocumentState(editor);
        const currentHasValue = currentState
          ? Object.hasOwn(currentState, field.key)
          : false;
        const baselineHasValue = snapshot.documentState
          ? Object.hasOwn(snapshot.documentState, field.key)
          : false;

        const current = currentState?.[field.key] as TValue;
        const before = snapshot.documentState?.[field.key] as TValue;

        if (
          currentHasValue === baselineHasValue &&
          (!currentHasValue || stateFieldValuesEqual(field, current, before))
        ) {
          snapshot.dirtyStateKeys.delete(field.key);
        }
      }
    }

    return;
  }

  if (field.collab === 'shared') {
    const snapshot = getTransactionSnapshot(editor);

    if (snapshot) {
      stageSharedFieldWrite(editor, snapshot, field, storedValue);
    }

    return;
  }

  setStateValueByKey(editor, field.key, storedValue, previousValue);
};

const getOwnStateValue = (
  state: Readonly<Record<string, unknown>> | undefined,
  key: string
) => (state && Object.hasOwn(state, key) ? state[key] : undefined);

const setStateValueByKey = (
  editor: Editor,
  key: string,
  nextValue: unknown,
  previousValue = getOwnStateValue(getDocumentState(editor), key)
) => {
  const existingState = getDocumentState(editor);
  const hadKey = existingState ? Object.hasOwn(existingState, key) : false;

  if (
    Object.is(previousValue, nextValue) &&
    (nextValue !== undefined || !hadKey)
  ) {
    return;
  }

  const nextState = { ...existingState };

  if (nextValue === undefined) {
    delete nextState[key];
  } else {
    nextState[key] = cloneFrozen(nextValue);
  }

  if (Object.keys(nextState).length === 0) {
    setDocumentState(editor, undefined);
  } else {
    setDocumentState(editor, nextState);
  }

  const snapshot = getTransactionSnapshot(editor);
  if (snapshot) {
    snapshot.dirtyStateKeys.add(key);
  }

  bumpMutationVersion(editor);
  markTransactionChanged(editor);
};

const emitEditorEffectInternal = <TValue>(
  editor: Editor,
  type: EditorEffectType<TValue>,
  value: TValue,
  options?: Readonly<{ fromSetField?: boolean }>
) => {
  const snapshot = getTransactionSnapshot(editor);
  const installed = getPluginRegistry(editor).effectTypes.get(type.key);

  if (!snapshot) {
    throw new Error('Effects can only be emitted during editor.update');
  }

  if (!installed) {
    throw new Error(
      `Editor effect "${type.key}" is not installed. Add it to an plugin's effects.`
    );
  }
  if (installed.type !== type) {
    throw new Error(
      `Editor effect "${type.key}" does not match the installed descriptor from "${installed.pluginName}".`
    );
  }

  const effect = createEditorEffect(type, value);

  snapshot.effects.push(effect);

  for (const field of getStateFieldMap(editor).values()) {
    if (!field.reduce) continue;

    const previous = getStateFieldValue(editor, field);
    const reducerEffect = containsMutableBuiltin(effect.value)
      ? Object.freeze({
          type: effect.type,
          value: isolateReadValue(effect.value),
        })
      : effect;
    const next = field.reduce(previous, reducerEffect);

    if (field.collab === 'shared' && Object.is(effect.type, field.effect)) {
      stageSharedFieldWrite(
        editor,
        snapshot,
        field,
        cloneFrozen(next),
        options?.fromSetField ? undefined : { forceRegisterWrite: true }
      );
      continue;
    }

    setStateFieldValue(editor, field, next, { emitEffect: false });
  }

  markTransactionChanged(editor);
};

/** @internal */
export function emitAnyEditorEffect<TValue>(
  editor: Editor,
  type: EditorEffectType<TValue>,
  value: TValue
) {
  emitEditorEffectInternal(editor, type, value);
}

export const getCollabEffects = (
  _editor: Editor,
  commit: EditorCommit
): ReadonlyArray<EditorEffect<any, EditorJsonValue, StateFieldHistoryPolicy>> =>
  commit.effects.filter(
    (
      effect
    ): effect is EditorEffect<any, EditorJsonValue, StateFieldHistoryPolicy> =>
      effect.type.collab === 'shared'
  );

export const getCollabEffectTypes = (
  editor: Editor
): readonly EditorEffectType[] =>
  Object.freeze(
    [...getPluginRegistry(editor).effectTypes.values()]
      .map((registration) => registration.type)
      .filter((effect) => effect.collab === 'shared')
  );

export const getStateFieldEffectTypes = (
  editor: Editor
): readonly EditorEffectType[] =>
  Object.freeze(
    [...getStateFieldMap(editor).values()].map((field) => field.effect)
  );

const getImplicitSelectionRoot = (editor: Editor): string | undefined =>
  getCurrentSelection(editor) ? getCurrentSelectionRoot(editor) : undefined;

const getActiveMutationRoot = (editor: Editor): string | undefined =>
  getEditorChildrenRoot(editor) ?? getActiveUpdateRoot(editor);

const getMutationRoot = (
  editor: Editor,
  options?: { at?: Location | NodeSelection }
): string | undefined => {
  if (options?.at !== undefined) {
    if (SelectionApi.isNode(options.at)) {
      return options.at.root ?? getCurrentChildrenRoot(editor);
    }

    return (
      getPublicExplicitLocationRoot(options.at) ??
      getActiveMutationRoot(editor) ??
      MAIN_ROOT_KEY
    );
  }

  const activeRoot = getActiveMutationRoot(editor);
  const selectionRoot = getImplicitSelectionRoot(editor);

  if (!selectionRoot) {
    return activeRoot;
  }

  if (!activeRoot || activeRoot === selectionRoot) {
    return selectionRoot;
  }

  const transactionSnapshot = getTransactionSnapshot(editor);

  return transactionSnapshot &&
    transactionSnapshot.selectionRoot !== selectionRoot
    ? selectionRoot
    : activeRoot;
};

const getLocationMutationRoot = (
  editor: Editor,
  location: Location
): string | undefined =>
  getPublicExplicitLocationRoot(location) ??
  getActiveMutationRoot(editor) ??
  MAIN_ROOT_KEY;

const runWithMutationRoot = <T>(
  editor: Editor,
  root: string | undefined,
  fn: () => T
): T =>
  profileCoreDuration('mutation-root', () =>
    root
      ? withRoutedCallerScope(editor, () =>
          withEditorUpdateRoot(editor, root, () =>
            withEditorUpdateRootChildren(editor, root, fn)
          )
        )
      : fn()
  );

const runInTargetRoot = <T>(
  editor: Editor,
  at: NodeSelection | NodeTarget,
  selectionRoot: (selection: NodeSelection) => string,
  fn: (at: NodeSelection | Location, root: string | undefined) => T,
  miss: T
): T => {
  if (SelectionApi.isNode(at)) {
    const root = selectionRoot(at);

    return runWithMutationRoot(editor, root, () => fn(at, root));
  }
  const route = routeNodeTarget(editor, at);

  if (!route) return miss;

  const { root } = route;

  if (root) {
    return runWithMutationRoot(editor, root, () => {
      const location =
        route.path ?? resolveNodeTargetLocation(editor, route.target);

      return location ? fn(location, root) : miss;
    });
  }
  const location = resolveNodeTargetLocation(editor, route.target);
  const locationRoot = location && getLocationMutationRoot(editor, location);

  return location
    ? runWithMutationRoot(editor, locationRoot, () =>
        fn(location, locationRoot)
      )
    : miss;
};

const runAtOptionsTarget = <TOptions extends NodeTargetOptions, T, TMiss>(
  editor: Editor,
  options: TOptions | undefined,
  childrenRoot: string | undefined,
  run: (
    localOptions: ResolvedNodeTargetOptions<TOptions> | undefined,
    root: string | undefined
  ) => T,
  miss: TMiss
): T | TMiss => {
  const route = routeNodeTarget(editor, options?.at);

  if (!route) return miss;
  const routed = options && routeOptions(options, route);
  const runtimeRoot = childrenRoot ?? route.root;
  const preResolvedOptions = runtimeRoot
    ? undefined
    : resolveNodeTargetOptions(editor, routed);

  if (preResolvedOptions === null) return miss;
  const root = runtimeRoot ?? getMutationRoot(editor, preResolvedOptions);

  return runWithMutationRoot(editor, root, () => {
    const resolvedOptions = runtimeRoot
      ? resolveNodeTargetOptions(editor, routed)
      : preResolvedOptions;

    if (resolvedOptions === null) return miss;

    return run(
      resolvedOptions?.at === undefined
        ? resolvedOptions
        : { ...resolvedOptions, at: localizeLocation(resolvedOptions.at) },
      root
    );
  });
};

type RootScope = Readonly<
  Pick<
    TransactionSpecContext,
    'activeChildrenRoot' | 'activeUpdateRoot' | 'currentChildrenRoot'
  >
>;

const readRootScope = (context: TransactionSpecContext): RootScope => ({
  activeChildrenRoot: context.activeChildrenRoot,
  activeUpdateRoot: context.activeUpdateRoot,
  currentChildrenRoot: context.currentChildrenRoot,
});

const isSameRootScope = (left: RootScope, right: RootScope) =>
  left.activeChildrenRoot === right.activeChildrenRoot &&
  left.activeUpdateRoot === right.activeUpdateRoot &&
  left.currentChildrenRoot === right.currentChildrenRoot;

const withRoutedCallerScope = <T>(editor: Editor, fn: () => T): T => {
  const owner = getEditorRuntimeOwner(editor);
  const context = getTransactionSpecContext(owner);

  if (!context || getActiveScopeFrame(owner).routedCallerScope !== undefined) {
    return fn();
  }

  return withActiveScopeFrame(
    owner,
    { routedCallerScope: readRootScope(context) },
    fn
  );
};

const withRoutedCallerScopeGenerator = <T>(
  editor: Editor,
  routed: Iterable<T>
): Generator<T, void, undefined> =>
  (function* routedCallerScopeGenerator() {
    const iterator = routed[Symbol.iterator]();
    let done = false;

    try {
      while (true) {
        const result = withRoutedCallerScope(editor, () => iterator.next());

        if (result.done) {
          done = true;
          return;
        }

        yield result.value;
      }
    } finally {
      if (!done) withRoutedCallerScope(editor, () => iterator.return?.());
    }
  })();

const inCallerScope =
  <TArgs extends unknown[], TResult>(
    editor: Editor,
    fn: (...args: TArgs) => TResult
  ) =>
  (...args: TArgs): TResult => {
    const owner = getEditorRuntimeOwner(editor);
    const caller = getActiveScopeFrame(owner).routedCallerScope;
    const context = getTransactionSpecContext(owner);

    if (!caller || !context) return fn(...args);
    const routed = readRootScope(context);

    if (isSameRootScope(caller, routed)) return fn(...args);

    return withActiveScopeFrame(owner, { routedCallerScope: undefined }, () => {
      Object.assign(context, caller);
      try {
        return fn(...args);
      } finally {
        Object.assign(context, routed);
      }
    });
  };

const normalizeCallerMatch = <T extends PliteNode>(
  editor: Editor,
  type: NodeTypeSelector | undefined,
  match: NodeMatch<T> | undefined
) => normalizeNodeMatch(type, match && inCallerScope(editor, match));

const getCurrentRuntimeIndex = (editor: Editor): SnapshotIndex => {
  if (getReadProjection(editor)) {
    return getEditorProjectionSnapshotIndex(editor, getChildrenSource(editor));
  }
  const root = getCurrentChildrenRoot(editor);
  const transactionSnapshot = getTransactionSnapshot(editor);

  if (transactionSnapshot) {
    return retainTransactionSnapshotIndex(editor, transactionSnapshot, root);
  }

  return getSnapshot(editor).index;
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

export const markTransactionChanged = (editor: Editor) => {
  const context = getTransactionSpecContext(editor);

  if (context) {
    context.changed = true;
  }
};

export const stagePluginCandidate = (
  editor: Editor,
  key: string,
  input: PluginInput,
  onPublished?: (uninstall: ReturnType<Editor['install']>) => void,
  pluginEditor?: Editor,
  options: PluginReconfigureOptions = {}
) => {
  const owner = getEditorRuntimeOwner(editor);

  assertCanMutatePlugins(owner, 'reconfigure');
  const snapshot = getTransactionSnapshot(owner);

  if (!snapshot) {
    throw new Error(
      'An editor plugin candidate can only be staged during editor.update.'
    );
  }

  snapshot.pluginReconfigurations.set(
    key,
    Object.freeze({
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

const getChildrenSource = (editor: Editor): ChildrenSource => {
  const projection = getReadProjection(editor);
  if (projection) {
    const root = getCurrentChildrenRoot(editor);
    return root === MAIN_ROOT_KEY
      ? (lazyRootOf(projection, 'children') ?? projection.children)
      : (lazyRootOf(projection.roots, root) ??
          readNamedRootChildren(projection.roots, root) ??
          EMPTY_CHILDREN);
  }
  const context = getTransactionSpecContext(editor);

  if (context) {
    const { value } = context.snapshot.builder;

    return context.currentChildrenRoot === MAIN_ROOT_KEY
      ? (lazyRootOf(value, 'children') ??
          (value.children as readonly Descendant[]))
      : (lazyRootOf(value.roots, context.currentChildrenRoot) ??
          (readNamedRootChildren(value.roots, context.currentChildrenRoot) as
            | readonly Descendant[]
            | undefined) ??
          EMPTY_CHILDREN);
  }

  return getStoredChildrenSource(editor);
};

export const getChildren = <V extends Value>(editor: Editor<V>): V =>
  childrenOf(getChildrenSource(editor)) as V;

/** @internal */
export const getChildList = (editor: Editor): NodeList<Descendant> => {
  const source = getChildrenSource(editor);

  return source instanceof DocumentIndex
    ? (source.nodes as NodeList<Descendant>)
    : source;
};

const VIEW_CHILDREN_SOURCES = new WeakMap<
  InternalEditorRuntime,
  () => ChildrenSource
>();
const VIEW_READ_SCOPES = new WeakMap<
  InternalEditorRuntime,
  <T>(fn: () => T) => T
>();

/** @internal */
export const setViewChildrenSource = (
  view: Editor,
  owner: Editor,
  read: <T>(fn: () => T) => T
) => {
  const runtime = getEditorRuntime(view);

  VIEW_READ_SCOPES.set(runtime, read);
  VIEW_CHILDREN_SOURCES.set(runtime, () =>
    read(() => getChildrenSource(owner))
  );
};

/** @internal */
export const withEditorViewRead = <T>(editor: Editor, fn: () => T): T => {
  const read = hasEditorRuntime(editor)
    ? VIEW_READ_SCOPES.get(getEditorRuntime(editor))
    : undefined;

  return read ? read(fn) : fn();
};

const readViewChildrenSource = (editor: Editor) =>
  hasEditorRuntime(editor)
    ? VIEW_CHILDREN_SOURCES.get(getEditorRuntime(editor))?.()
    : undefined;

const getStoredChildrenSource = (editor: Editor): ChildrenSource =>
  CHILDREN.get(editor) ??
  readViewChildrenSource(editor) ??
  ((editor.read?.children?.() ?? []) as readonly Descendant[]);

export const getEditorDocumentRoots = (
  editor: Editor
): Readonly<Record<string, readonly Descendant[]>> => {
  const projection = getReadProjection(editor);
  if (projection) {
    return rootsOfValue(projection);
  }
  const owner = getEditorRuntimeOwner(editor);
  const context = getTransactionSpecContext(owner);

  if (context) return rootsOfValue(context.snapshot.builder.value);

  const children = getStoredChildrenSource(owner);
  const storedRoots = ROOTS.get(owner);

  if (!storedRoots) return withRoot({}, MAIN_ROOT_KEY, children);

  const currentRoot = getCurrentChildrenRoot(owner);

  if (!Object.hasOwn(storedRoots, currentRoot)) {
    return storedRoots;
  }

  return rootSourceOf(storedRoots, currentRoot) === children
    ? storedRoots
    : withRoot(storedRoots, currentRoot, children);
};

const getEditorRootChildren = (
  editor: Editor,
  root: string
): readonly unknown[] | undefined => {
  const value =
    getReadProjection(editor) ??
    getTransactionSpecContext(editor)?.snapshot.builder.value;

  if (value) {
    return root === MAIN_ROOT_KEY
      ? value.children
      : readNamedRootChildren(value.roots, root);
  }
  const owner = getEditorRuntimeOwner(editor);
  const storedRoots = ROOTS.get(owner);

  if (!storedRoots) {
    return root === MAIN_ROOT_KEY
      ? childrenOf(getStoredChildrenSource(owner))
      : undefined;
  }
  if (!Object.hasOwn(storedRoots, root)) return undefined;

  return childrenOf(
    root === getCurrentChildrenRoot(owner)
      ? getStoredChildrenSource(owner)
      : rootSourceOf(storedRoots, root)
  );
};

type CommitDocumentValueSource = Readonly<{
  editor: Editor;
  fields: ReadonlyMap<string, Pick<EditorStateField, 'persist' | 'serialize'>>;
  meta: Record<string, unknown> | undefined;
  records: RecordStore;
  roots: Readonly<Record<string, readonly Descendant[]>>;
}>;

const COMMIT_DOCUMENT_VALUE_SOURCES = new WeakMap<
  EditorCommit,
  CommitDocumentValueSource
>();

/** @internal */
export const getCommitDocumentValue = <V extends Value = Value>(
  commit: EditorCommit<V>
): EditorDocumentValue<V> | undefined => {
  const source = COMMIT_DOCUMENT_VALUE_SOURCES.get(commit);

  if (!source) return undefined;

  return createEditorDocumentValue<V>(source);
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
    const frontier = RECORDING_FRONTIERS.get(snapshot)?.value;
    const baseValue = createEditorDocumentValue({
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

  const storedRoots = ROOTS.get(owner) ?? {
    [MAIN_ROOT_KEY]: childrenOf(getStoredChildrenSource(owner)),
  };

  return fingerprintEditorDocumentValue(
    createEditorDocumentValue({
      editor: owner,
      fields: getStateFieldIdentityMap(owner),
      meta: DOCUMENT_STATE.get(owner),
      records: RECORDS.get(owner) ?? EMPTY_RECORD_STORE,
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
    const frontier = RECORDING_FRONTIERS.get(snapshot)?.value;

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
        getEditorProjectionSnapshotIndex(owner, source);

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
  const storedRoots = ROOTS.get(owner);
  const getStoredSource = (root: string) => {
    if (!storedRoots) {
      return root === MAIN_ROOT_KEY
        ? getStoredChildrenSource(owner)
        : undefined;
    }
    if (!Object.hasOwn(storedRoots, root)) return undefined;

    return root === getCurrentChildrenRoot(owner)
      ? getStoredChildrenSource(owner)
      : rootSourceOf(storedRoots, root);
  };
  const readStoredRoot = (root: string): readonly JsonNode[] | undefined => {
    const source = getStoredSource(root);

    return source ? childrenOf(source) : undefined;
  };
  const findInStoredRoot = (root: string): Path | undefined => {
    const source = getStoredSource(root);

    if (!source) return undefined;

    return findUniqueIdPath(owner, runtimeRootIndex(owner, root), source, id);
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
      if (
        ROOT_DIRECTORIES.get(owner)?.uniqueProperties !==
        internedUniquePropertiesOf(schema)
      ) {
        advanceStoredRootDirectory(owner, null);
      }

      const directory = ROOT_DIRECTORIES.get(owner);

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

  return withEditorRootChildren(owner, MAIN_ROOT_KEY, () =>
    createEditorDocumentValue({
      editor: owner,
      fields: getStateFieldIdentityMap(owner),
      meta: getDocumentState(owner),
      records: getEditorDocumentRecords(owner),
      roots: getEditorDocumentRoots(owner),
    })
  );
};

export const getLiveNode = (
  editor: Editor,
  path: Path
): PliteNode | undefined => {
  if (path.length === 0) {
    return editor;
  }

  let node: PliteNode | undefined;
  let children: NodeList<Descendant> = getChildList(editor);

  for (let index = 0; index < path.length; index += 1) {
    node = childAtPathIndex(children, path[index]);

    if (!node) {
      return undefined;
    }

    if (index === path.length - 1) {
      return node;
    }

    if (!('children' in node) || !Array.isArray(node.children)) {
      return undefined;
    }

    ({ children } = node);
  }

  return node;
};

export const getLiveText = (editor: Editor, path: Path): Text | null => {
  const node = getLiveNode(editor, path);

  return node && 'text' in node && typeof node.text === 'string'
    ? (node as Text)
    : null;
};

// Typed by the runtime carrier alone: relating a schema-typed editor to
// `AnyEditor` depends on TypeScript's variance measurement order.
export const getLiveSelection = (editor: EditorRuntimeCarrier): Selection =>
  getCurrentSelection(getEditorRuntimeOwner(editor));

export const getNodeKey = <V extends Value>(
  editor: Editor<V>,
  path: Path
): NodeKey | null =>
  path.length === 0 ? null : getCurrentRuntimeIndex(editor).keyAt(path);

/**
 * Query runtime-backed element entries in one explicit root.
 *
 * @internal
 */
export const getEditorRuntimeElementEntries = (
  editor: Editor,
  types: readonly string[],
  root: RootKey
) =>
  withEditorRootChildren(editor, root, () =>
    getSnapshotIndexElementEntries(getCurrentRuntimeIndex(editor), types)
  );

/** @internal */
export const getEditorRootOwnerPlaces = (editor: Editor, root: RootKey) =>
  withEditorRootChildren(editor, root, () =>
    readRootOwnerPlaces(
      editor,
      getCurrentRuntimeIndex(editor),
      getChildrenSource(editor)
    )
  );

/**
 * Read current root keys without traversing document content.
 *
 * @internal
 */
export const getEditorRuntimeRootKeys = (editor: Editor): readonly RootKey[] =>
  Object.freeze(Object.keys(getEditorDocumentRoots(editor)));

export const hasEditorRuntimeRoot = (
  editor: Editor,
  root: RootKey
): boolean => {
  if (root === MAIN_ROOT_KEY) return true;
  const owner = getEditorRuntimeOwner(editor);
  const projection = getReadProjection(owner);

  if (projection) {
    return (
      projection.roots !== undefined && Object.hasOwn(projection.roots, root)
    );
  }

  const context = getTransactionSpecContext(owner);

  if (context) {
    const { roots } = context.snapshot.builder.value;

    return roots !== undefined && Object.hasOwn(roots, root);
  }

  const storedRoots = ROOTS.get(owner);

  return storedRoots !== undefined && Object.hasOwn(storedRoots, root);
};

const currentRootIndex = (owner: Editor, root: string): SnapshotIndex => {
  const cached = SNAPSHOT_CACHE.get(owner)?.get(root);

  return cached &&
    rootNodesOf(cached, 'children') ===
      rootNodesOf(getEditorDocumentRoots(owner), root)
    ? cached.index
    : getCurrentRootSnapshot(owner, root).index;
};

/** @internal */
export const resolveEditorNodeKeyForNode = (
  editor: Editor,
  node: Descendant
): NodeKey | null => {
  const owner = getEditorRuntimeOwner(editor);
  const lane = getReadProjectionLane(owner);
  let nodeKey = getNodeKeyForNode(node, owner, lane);
  const index = getCurrentRuntimeIndex(owner);
  const resolvesIn = (candidate: SnapshotIndex) => {
    if (nodeKey && candidate.pathOf(nodeKey)) return true;

    candidate.entries();
    nodeKey = getNodeKeyForNode(node, owner, lane);

    return Boolean(nodeKey && candidate.pathOf(nodeKey));
  };

  if (resolvesIn(index)) return getDefined(nodeKey);
  const currentRoot = getCurrentChildrenRoot(owner);

  for (const root of getEditorRuntimeRootKeys(owner)) {
    if (root === currentRoot) continue;
    if (resolvesIn(runtimeRootIndex(owner, root))) return getDefined(nodeKey);
  }

  const copy = getStoredCopy(node, owner);

  return copy ? resolveLiveCopyKey(owner, copy) : null;
};

const runtimeRootIndex = (owner: Editor, root: string): SnapshotIndex => {
  if (root === getCurrentChildrenRoot(owner)) {
    return getCurrentRuntimeIndex(owner);
  }

  if (getReadProjection(owner)) {
    return shownRootIndex(owner, root);
  }

  const transactionSnapshot = getTransactionSnapshot(owner);

  return transactionSnapshot
    ? retainTransactionSnapshotIndex(owner, transactionSnapshot, root)
    : currentRootIndex(owner, root);
};

const nodeAtPath = (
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

const resolveLiveCopyKey = (owner: Editor, copy: object) => {
  const roots = getEditorDocumentRoots(owner);
  const lane = getReadProjectionLane(owner);

  for (const root of Object.keys(roots)) {
    const index = runtimeRootIndex(owner, root);
    let nodeKey = getNodeKeyForNode(copy, owner, lane);
    let path = nodeKey ? index.pathOf(nodeKey) : null;

    if (!path) {
      index.entries();
      nodeKey = getNodeKeyForNode(copy, owner, lane);
      path = nodeKey ? index.pathOf(nodeKey) : null;
    }
    const rootChildren = readNamedRootChildren(roots, root);

    if (path && rootChildren && nodeAtPath(rootChildren, path) === copy) {
      return nodeKey;
    }
  }

  return null;
};

export const getEditorNodeKeyForNode = (
  editor: Editor,
  node: Descendant
): NodeKey => {
  const nodeKey = resolveEditorNodeKeyForNode(editor, node);

  if (nodeKey) return nodeKey;

  throw new Error(
    `Node key requires a live node in this editor; received ${
      'text' in node ? 'text' : `"${node.type}" element`
    }.`
  );
};

export const getPathByNodeKey = (
  editor: Editor,
  nodeKey: NodeKey
): Path | null => {
  const path = getCurrentRuntimeIndex(editor).pathOf(nodeKey);

  return path ? ([...path] as Path) : null;
};

export const findLiveNodeKeys = (
  owner: Editor,
  nodeKeys: readonly NodeKey[]
): ReadonlySet<NodeKey> => {
  if (nodeKeys.length === 0) return new Set();

  const snapshot = getDefined(getTransactionSnapshot(owner));
  const roots = getEditorDocumentRoots(owner);
  const committedRoots = ROOTS.get(owner);
  const currentRoot = getCurrentChildrenRoot(owner);
  let committedCurrentIndex: SnapshotIndex | null | undefined;
  const heldHereAtCommit = (nodeKey: NodeKey) => {
    committedCurrentIndex ??=
      SNAPSHOT_CACHE.get(owner)?.get(currentRoot)?.index ?? null;

    return (
      !!committedCurrentIndex &&
      indexSurelyHoldsNodeKey(owner, committedCurrentIndex, nodeKey)
    );
  };
  const pending = new Set(nodeKeys);
  const live = new Set<NodeKey>();

  for (const root of Object.keys(roots)) {
    if (pending.size === 0) break;
    const unchangedSinceCommit =
      root !== currentRoot &&
      !!committedRoots &&
      rootNodesOf(roots, root) === rootNodesOf(committedRoots, root);
    const keys = [...pending].filter(
      (nodeKey) => !(unchangedSinceCommit && heldHereAtCommit(nodeKey))
    );

    if (keys.length === 0) continue;
    const index = retainTransactionSnapshotIndex(owner, snapshot, root);

    for (const nodeKey of keys) {
      if (!index.pathOf(nodeKey)) continue;
      pending.delete(nodeKey);
      live.add(nodeKey);
    }
  }

  if (pending.size > 0 && isInCommandFrame(owner)) {
    const contexts = TRANSACTION_SPEC_CONTEXTS.get(owner);
    const frameIndex = contexts
      ? contexts.findLastIndex((context) => context.isCommandFrame)
      : -1;
    const outer = frameIndex > 0 ? contexts?.[frameIndex - 1] : undefined;
    const storedRoots = outer
      ? rootsOfValue(outer.snapshot.builder.value)
      : committedRoots;

    if (storedRoots) {
      for (const root of Object.keys(storedRoots)) {
        if (pending.size === 0) break;
        if (
          Object.hasOwn(roots, root) &&
          rootNodesOf(storedRoots, root) === rootNodesOf(roots, root)
        ) {
          continue;
        }
        const index = outer
          ? withSpecNodeKeyOverlay(owner, outer.specKeyOverlay ?? null, () =>
              retainTransactionSnapshotIndex(owner, outer.snapshot, root)
            )
          : (SNAPSHOT_CACHE.get(owner)?.get(root)?.index ??
            withSpecNodeKeyOverlay(owner, null, () =>
              snapshotIndexOf(owner, rootSourceOf(storedRoots, root), 'stored')
            ));

        for (const nodeKey of [...pending]) {
          if (!index.pathOf(nodeKey)) continue;
          pending.delete(nodeKey);
          live.add(nodeKey);
        }
      }
    }
  }

  return live;
};

export const getLastCommit = (editor: Editor): EditorCommit | null => {
  const commit = LAST_COMMIT.get(editor) ?? null;
  const mapSelection = getTransactionSnapshot(editor)?.frameSelection;

  if (!commit || !mapSelection || !commit.selectionAfter) return commit;

  return {
    ...commit,
    selectionAfter: mapSelection(commit.selectionAfter),
  };
};

const equalMarkValue = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => equalMarkValue(value, right[index]))
    );
  }
  if (
    typeof left !== 'object' ||
    left === null ||
    typeof right !== 'object' ||
    right === null
  ) {
    return false;
  }

  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const keys = Object.keys(leftRecord);

  return (
    keys.length === Object.keys(rightRecord).length &&
    keys.every(
      (key) =>
        Object.hasOwn(rightRecord, key) &&
        equalMarkValue(leftRecord[key], rightRecord[key])
    )
  );
};

export const getSelectionMarks = <V extends Value>(
  editor: Editor<V>
): EditorMarks<V> | null => {
  const marks = getCurrentMarks(editor);
  const selection = getCurrentSelection(editor);

  if (!selection) {
    return null;
  }

  const typed = marks ?? getTypedMarks(editor);

  if (typed) {
    return typed as EditorMarks<V>;
  }

  if (SelectionApi.isNode(selection)) {
    return withEditorRootChildren(
      editor,
      selection.root ?? MAIN_ROOT_KEY,
      () => {
        const texts = selection.paths.flatMap((path) =>
          Array.from(
            getNodes(editor as unknown as Editor, {
              at: path,
              match: NodeApi.isText,
            })
          ).map(([node]) => node)
        );
        const first = texts[0];

        if (!first) return {};

        const common: Record<string, unknown> = { ...first };

        delete common.text;

        for (const text of texts.slice(1)) {
          for (const key of Object.keys(common)) {
            if (
              !Object.hasOwn(text, key) ||
              !equalMarkValue(common[key], text[key])
            ) {
              delete common[key];
            }
          }
        }

        // Dependent package configs preserve the generic mark projection even
        // when the root type-aware lint sees the assertion as redundant.
        // oxlint-disable-next-line typescript/no-unnecessary-type-assertion
        return common as EditorMarks<V>;
      }
    );
  }

  if (!RangeApi.isRange(selection)) {
    return null;
  }

  return withEditorRootChildren(editor, getCurrentSelectionRoot(editor), () => {
    let { anchor, focus } = selection;

    if (RangeApi.isExpanded(selection)) {
      if (RangeApi.isBackward(selection)) {
        [focus, anchor] = [anchor, focus];
      }

      const anchorEnd = readPointEdge(editor, anchor.path, 'end');

      if (anchorEnd && PointApi.equals(anchor, anchorEnd)) {
        const after = getEditorRuntime(editor).after(anchor);

        if (after) {
          anchor = after;
        }
      }

      const [match] = getNodes(editor as unknown as Editor, {
        at: { anchor, focus },
        match: NodeApi.isText,
      });

      if (match && NodeApi.isText(match[0])) {
        const [node] = match;
        const { text, ...rest } = node;

        // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- [P0 behavior-boundary] This restores the caller's generic text-mark shape after runtime NodeApi narrowing.
        return rest as EditorMarks<V>;
      }

      return {};
    }

    const { path } = anchor;

    if (!getEditorRuntime(editor).hasPath(path)) {
      return null;
    }

    const [node] = getEditorRuntime(editor).leaf(path);
    const { text, ...nodeProperties } = node;
    const rest: Record<string, unknown> = { ...nodeProperties };

    if (anchor.offset === node.text.length) {
      for (const key of Object.keys(rest)) {
        if (
          getEditorSchema(editor).getTextPropertyAt(
            key,
            path,
            anchor.root ?? getCurrentSelectionRoot(editor)
          )?.lifecycle.inclusive === false
        ) {
          delete rest[key];
        }
      }
    }

    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- [P0 behavior-boundary] This restores the caller's generic text-mark shape after property filtering.
    return rest as EditorMarks<V>;
  });
};

const createNodesToArray = <V extends Value>(
  editor: Editor<V>
): EditorStateNodesApi<V>['toArray'] => {
  const toArray = (
    options: EditorNodesReadOptions<PliteNode> = {}
  ): readonly NodeEntry[] =>
    readAtOptionsTarget(editor, options, [], (routedOptions) => {
      const resolvedOptions = resolveNodeTargetOrSpanOptions(
        editor,
        routedOptions
      );

      if (resolvedOptions === null) return [];

      return withOptionsRootRead(
        editor,
        resolvedOptions,
        () =>
          hasReadableNodeCollection(editor, resolvedOptions)
            ? Array.from(
                getNodes(
                  editor as unknown as Editor,
                  resolvedOptions as EditorNodesOptions<PliteNode>
                )
              )
            : [],
        {
          selectionFallback: usesImplicitSelectionLocation(resolvedOptions),
        }
      );
    });

  return toArray as EditorStateNodesApi<V>['toArray'];
};

type SelectionBlockState<V extends Value = Value> = Pick<
  EditorCoreStateView<V>,
  'nodes'
>;

type SelectionQueryState<V extends Value = Value> = Pick<
  EditorCoreStateView<V>,
  'nodes' | 'ranges'
>;

export const getSelectionNodeEntries = <V extends Value>(
  editor: Editor<V>,
  state: Pick<EditorCoreStateView<V>, 'nodes'>,
  selection: Selection
): ReadonlyArray<NodeEntry<DescendantIn<V>>> => {
  if (!SelectionApi.isNode(selection)) return [];

  const root = selection.root ?? MAIN_ROOT_KEY;
  const entries = withEditorRootChildren(editor, root, () =>
    selection.paths.flatMap((path) => {
      const entry = state.nodes.get(path, {
        match: (node): node is DescendantIn<V> => NodeApi.isDescendant(node),
      });

      return entry ? [entry] : [];
    })
  );

  return Object.freeze(entries);
};

const WHITESPACE_OR_END_REGEX = /^(?:\s|$)/;

const resolveSelectionQueryRange = (
  state: Pick<EditorStateView, 'ranges'>,
  selection: Range | null,
  at: TextTarget | null | undefined
): Range | null => {
  if (at === null) return null;
  if (at === undefined) return selection;

  return state.ranges.get(at) ?? null;
};

const getSelectionBlockEntries = <V extends Value>(
  state: SelectionBlockState<V>,
  selection: Range | null,
  options: EditorSelectionBlockOptions = {}
) => {
  if (!selection) {
    return {
      endBlock: undefined,
      startBlock: undefined,
    };
  }

  const [startPoint, endPoint] = RangeApi.edges(selection);

  return {
    endBlock: state.nodes.block({
      at: endPoint,
      match: options.match,
      type: options.type,
    }),
    startBlock: state.nodes.block({
      at: startPoint,
      match: options.match,
      type: options.type,
    }),
  };
};

export const isSelectionWithinBlock = <V extends Value>(
  state: SelectionQueryState<V>,
  selection: Range | null,
  options: EditorSelectionBlockOptions = {}
) => {
  const range = resolveSelectionQueryRange(state, selection, options.at);
  const { endBlock, startBlock } = getSelectionBlockEntries(
    state,
    range,
    options
  );

  return !!(
    startBlock &&
    endBlock &&
    PathApi.equals(startBlock[1], endBlock[1])
  );
};

export const isSelectionAcrossBlocks = <V extends Value>(
  state: SelectionQueryState<V>,
  selection: Range | null,
  options: EditorSelectionBlockOptions = {}
) => {
  const range = resolveSelectionQueryRange(state, selection, options.at);
  const { endBlock, startBlock } = getSelectionBlockEntries(
    state,
    range,
    options
  );

  if (!startBlock && !endBlock) return false;
  if (!startBlock || !endBlock) return true;

  return !PathApi.equals(startBlock[1], endBlock[1]);
};

export const isSelectionAtBlockStart = <V extends Value>(
  state: SelectionQueryState<V> & Pick<EditorCoreStateView<V>, 'points'>,
  selection: Range | null,
  options: EditorSelectionBlockOptions = {}
) => {
  const range = resolveSelectionQueryRange(state, selection, options.at);
  const { startBlock } = getSelectionBlockEntries(state, range, options);

  if (!range || !startBlock) return false;

  const [startPoint, endPoint] = RangeApi.edges(range);

  return (
    state.points.isStart(startPoint, startBlock[1]) ||
    (RangeApi.isExpanded(range) &&
      state.points.isStart(endPoint, startBlock[1]))
  );
};

export const isSelectionAtBlockEnd = <V extends Value>(
  state: SelectionQueryState<V> & Pick<EditorCoreStateView<V>, 'points'>,
  selection: Range | null,
  options: EditorSelectionBlockOptions = {}
) => {
  const range = resolveSelectionQueryRange(state, selection, options.at);
  const { endBlock } = getSelectionBlockEntries(state, range, options);

  if (!range || !endBlock) return false;

  const endPoint = RangeApi.end(range);

  if (state.points.isEnd(endPoint, endBlock[1])) return true;
  if (!state.points.isEnd(endPoint, endPoint.path)) return false;

  const pointAfter = state.points.after(endPoint, { unit: 'offset' });
  const nextBlock = pointAfter
    ? state.nodes.block({
        at: pointAfter,
        match: options.match,
        type: options.type,
      })
    : undefined;

  return !!nextBlock && !PathApi.equals(endBlock[1], nextBlock[1]);
};

export const doesSelectionIntersect = (
  state: Pick<EditorStateView, 'ranges'>,
  selection: Selection,
  target: NodeTarget,
  selectionRanges: readonly Range[] = RangeApi.isRange(selection)
    ? [selection]
    : []
) => {
  if (!selection) return false;

  const range = state.ranges.get(target);

  return (
    !!range &&
    selectionRanges.some(
      (selectionRange) => !!RangeApi.intersection(selectionRange, range)
    )
  );
};

export const doesSelectionContain = (
  state: Pick<EditorStateView, 'ranges'>,
  selection: Selection,
  target: NodeTarget,
  selectionRanges: readonly Range[] = RangeApi.isRange(selection)
    ? [selection]
    : []
) => {
  if (!selection) return false;

  const range = state.ranges.get(target);

  return (
    !!range &&
    selectionRanges.some((selectionRange) =>
      RangeApi.surrounds(selectionRange, range)
    )
  );
};

const NO_RESERVED_ROOTS: ReadonlySet<string> = new Set();

type RootCopyScope = Readonly<{ counter: object; name: () => string }>;

const rootCopyScopes = new WeakMap<object, RootCopyScope>();
const rootCopyCounts = new WeakMap<object, number>();

/** @internal */
export const setRootCopyScope = (editor: Editor, scope: RootCopyScope) => {
  rootCopyScopes.set(getEditorRuntimeOwner(editor), scope);
};

/** @internal */
export const nextCopiedRootName = (
  editor: Editor,
  root: string,
  taken: Set<string>
) => {
  const owner = getEditorRuntimeOwner(editor);
  const scope = rootCopyScopes.get(owner);
  const counter = scope?.counter ?? owner;
  const prefix = scope?.name();
  let count = rootCopyCounts.get(counter) ?? 0;
  let name: string;

  do {
    count += 1;
    name = prefix ? `${root}:copy:${prefix}:${count}` : `${root}:copy:${count}`;
  } while (taken.has(name));
  rootCopyCounts.set(counter, count);
  taken.add(name);

  return name;
};

/** @internal */
export const takenRootNames = (editor: Editor) =>
  new Set([
    ...Object.keys(
      (getActiveDocumentChangeBuilder(editor).value as EditorDocumentValue)
        .roots ?? {}
    ),
    ...(getTransactionSpecContext(editor)?.snapshot.reservedRoots ??
      NO_RESERVED_ROOTS),
  ]);

const materializeContentSliceRoots = (
  editor: Editor,
  slice: import('../interfaces/editor').ContentSlice
) => {
  if (!slice.roots) return;
  const payloadRoots = new Set(Object.keys(slice.roots));
  const pending = new Set<string>();
  const created = new Set<string>();
  const collect = (children: readonly Descendant[]) => {
    const visit = (node: Descendant) => {
      if (!NodeApi.isElement(node)) return;

      for (const { root } of getEditorSchema(editor).getElementOwnedRoots(
        node
      )) {
        if (payloadRoots.has(root) && !created.has(root)) pending.add(root);
      }
      node.children.forEach(visit);
    };

    children.forEach(visit);
  };
  const current = getActiveDocumentChangeBuilder(editor)
    .value as EditorDocumentValue;

  collect(slice.content);
  collect(current.children);
  for (const children of Object.values(current.roots ?? {})) collect(children);

  while (pending.size > 0) {
    const root = [...pending].sort()[0];

    pending.delete(root);
    if (created.has(root)) continue;
    const content = readNamedRootChildren(slice.roots, root);

    if (!content) continue;
    applyDocumentChangeStep(
      editor,
      getActiveDocumentChangeBuilder(editor).createRoot(root, content)
    );
    getTransactionSnapshot(editor)?.contentSliceRoots.add(root);
    created.add(root);

    collect(content);
  }
};

const discardReplacedNodeKeys = (
  editor: Editor,
  entries: readonly NodeEntry[]
) => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot || entries.length === 0) return;
  const currentIndex = retainTransactionSnapshotIndex(
    getEditorRuntimeOwner(editor),
    snapshot,
    getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY
  );

  for (const [node, path] of entries) {
    for (const [, relativePath] of NodeApi.nodes(node)) {
      const nodeKey = currentIndex.keyAt([...path, ...relativePath]);

      if (nodeKey) snapshot.discardedNodeKeys.add(nodeKey);
    }
  }
};

type SliceFitOptions<V extends Value = Value> = Parameters<
  EditorTransactionSliceApi<V>['replace']
>[1];

type SliceFitPlace =
  | Readonly<{
      bounds: Readonly<{ from: number; to: number }> | undefined;
      kind: 'range';
      range: Range;
      remainingLength: number | undefined;
      removals: readonly NodeKey[];
      root: string | undefined;
    }>
  | Readonly<{
      blocks: ReadonlyArray<NodeEntry<Element>>;
      kind: 'blocks';
      remainingLength: number | undefined;
      root: string;
    }>;

type PasteLandingTarget = Exclude<SliceLandingTarget, { kind: 'beside' }>;

let readSliceFitPlace: (site: SliceFitSite) => SliceFitPlace;

class SliceFitSite {
  readonly #place: SliceFitPlace;
  readonly remainingLength: number | undefined;
  readonly target: PasteLandingTarget;

  constructor(place: SliceFitPlace, target: PasteLandingTarget) {
    this.#place = place;
    this.remainingLength = place.remainingLength;
    this.target = target;
    Object.freeze(this);
  }

  static {
    readSliceFitPlace = (site) => site.#place;
  }
}

export type { SliceFitSite };

type SliceFitInternal = Readonly<{
  boundary?: boolean;
  childrenAt?: NodeKey | Path;
  drop?: true;
  renewed?: (renewal: RenewedContentSlice) => void;
  rootsPrepared?: boolean;
}>;

const NO_ALIASED_ROOTS: ReadonlySet<string> = new Set();

const sliceFitRoot = (editor: Editor, place: SliceFitPlace) =>
  place.kind === 'blocks'
    ? place.root
    : (place.range.anchor.root ?? place.root ?? getEditorUpdateRoot(editor));

const withSliceFitTarget = <V extends Value, T>(
  editor: Editor<V>,
  options: SliceFitOptions<V>,
  childrenAt: NodeKey | Path | undefined,
  run: (
    localOptions:
      | ResolvedNodeTargetOptions<NonNullable<SliceFitOptions<V>>>
      | undefined,
    root: string | undefined
  ) => T | false
): T | false => {
  const childrenRoot =
    childrenAt === undefined
      ? undefined
      : typeof childrenAt === 'string'
        ? getRuntimeTargetRoot(editor, childrenAt)
        : getCurrentChildrenRoot(editor);

  if (childrenAt !== undefined && !childrenRoot) return false;

  return runAtOptionsTarget(editor, options, childrenRoot, run, false);
};

type SliceFitRangePlace = Extract<SliceFitPlace, { kind: 'range' }>;

type SliceFitPlaceOptions = Readonly<{
  boundary?: boolean;
  childrenAt?: Path;
  hanging?: boolean;
  voids?: boolean;
}>;

const placeSliceFitRange = <V extends Value>(
  editor: Editor<V>,
  state: EditorStateView<V>,
  at: Location,
  root: string | undefined,
  options: SliceFitPlaceOptions | undefined
): SliceFitRangePlace | false => {
  const childrenAt = options?.childrenAt;
  let range: Range | undefined;
  let insertionBoundary: Readonly<{ from: number; to: number }> | undefined;

  if (LocationApi.isRange(at)) {
    range = at;
  } else {
    const point = LocationApi.isPoint(at)
      ? at
      : options?.boundary
        ? undefined
        : state.points.get(at, { edge: 'start' });

    if (point) {
      range = { anchor: point, focus: point };
    } else if (LocationApi.isPath(at) && at.length > 0) {
      const parentPath = PathApi.parent(at);
      const index = getDefined(at.at(-1));
      const parentChildren =
        parentPath.length === 0
          ? getChildren(editor)
          : state.nodes.children(parentPath);

      if (index >= 0 && index <= parentChildren.length) {
        const boundaryPoint =
          parentPath.length === 0 && parentChildren.length === 0
            ? { offset: 0, path: parentPath }
            : ((index < parentChildren.length
                ? state.points.start([...parentPath, index])
                : undefined) ??
              (index > 0
                ? state.points.end([...parentPath, index - 1])
                : undefined));

        if (boundaryPoint) {
          const position = DocumentIndex.fromValue(
            getChildren(editor)
          ).childPosition(parentPath, index);

          range = { anchor: boundaryPoint, focus: boundaryPoint };
          insertionBoundary = { from: position, to: position };
        }
      }
    }
  }
  if (!range) return false;
  const site = getSetSite(editor);
  const rangeRoot = range.anchor.root ?? root ?? getEditorUpdateRoot(editor);

  if (crossesMembers(site, range, rangeRoot)) return false;
  if (!insertionBoundary && childrenAt === undefined) {
    range = landTextWriteOutsideStruck(editor, range, getChildren(editor));
  }

  if (!insertionBoundary && !options?.hanging) {
    range = state.ranges.unhang(range, { voids: options?.voids });
    if (childrenAt === undefined) {
      refuseTextWriteInStruck(editor, range, getChildren(editor));
    }
  }
  if (crossesMembers(site, range, rangeRoot)) return false;
  if (
    !insertionBoundary &&
    ((!options?.voids && getEditorRuntime(editor).void({ at: range })) ||
      getEditorRuntime(editor).elementReadOnly({ at: range }) ||
      refusesReadOnlyWrite(editor, range))
  ) {
    return false;
  }

  const remainingLength = getInsertRemainingLength(state, { at: range });

  if (root !== undefined && root !== MAIN_ROOT_KEY) {
    range = {
      anchor: { ...range.anchor, root },
      focus: { ...range.focus, root },
    };
  }
  const parentBounds = childrenAt
    ? DocumentIndex.fromValue(getChildren(editor)).nodeRange(childrenAt)
    : undefined;

  return {
    bounds: parentBounds
      ? { from: parentBounds.from + 1, to: parentBounds.to - 1 }
      : insertionBoundary,
    kind: 'range',
    range,
    remainingLength,
    removals: [],
    root,
  };
};

const resolveSliceFitPlace = (
  editor: Editor,
  at: Location | NodeSelection,
  root: string | undefined,
  options: SliceFitPlaceOptions | undefined
): SliceFitPlace | false => {
  const state = getStateView(editor);

  if (!SelectionApi.isNode(at)) {
    return placeSliceFitRange(editor, state, at, root, options);
  }

  const rootedAt =
    root && root !== MAIN_ROOT_KEY && at.root === undefined
      ? { ...at, root }
      : at;
  const entries = getSelectionNodeEntries(editor, state, rootedAt);
  const blocks = asBlockEntries(state, entries);

  if (blocks) {
    return {
      blocks,
      kind: 'blocks',
      remainingLength: getInsertRemainingLength(state, { at: rootedAt }),
      root: root ?? MAIN_ROOT_KEY,
    };
  }

  const [first, ...rest] = entries;
  const firstRange = first ? state.ranges.get(state.key(first[0])) : undefined;

  if (!firstRange) return false;
  const place = placeSliceFitRange(
    editor,
    state,
    localizeLocation(firstRange),
    root,
    options
  );

  return (
    place && {
      ...place,
      removals: rest.map(([node]) => state.key(node)),
    }
  );
};

const getSliceFitTarget = (
  state: EditorStateView,
  place: SliceFitPlace,
  requested: Location | undefined
): PasteLandingTarget => {
  const publicRoot = toPublicRoot(place.root ?? MAIN_ROOT_KEY);
  const root = publicRoot === undefined ? {} : { root: publicRoot };

  if (place.kind === 'blocks') {
    const [, firstPath] = getDefined(place.blocks[0]);
    const start = state.points.start(firstPath);

    return {
      block: (start && state.nodes.block({ at: start })) ?? null,
      kind: 'context',
      ...root,
    };
  }
  if (place.bounds === undefined) {
    const empty = getReplaceableEmptyBlock(
      place.range,
      (path) => state.nodes.get(path)?.[0],
      state.schema
    );

    if (empty) return { block: empty, kind: 'empty', ...root };
  }

  return {
    block:
      state.nodes.block({
        at:
          place.bounds !== undefined &&
          requested !== undefined &&
          LocationApi.isPath(requested)
            ? requested
            : RangeApi.start(place.range),
      }) ?? null,
    kind: 'context',
    ...root,
  };
};

export const resolveSliceFitSite = (
  editor: Editor,
  state: EditorStateView,
  options: SliceFitOptions
): SliceFitSite | false => {
  const owner = getEditorRuntimeOwner(editor);
  const snapshot = getTransactionSnapshot(owner);
  const implicitTarget =
    options?.at === undefined
      ? (getCurrentNodeSelection(state) ??
        state.selection() ??
        (snapshot?.implicitTargetResolved
          ? snapshot.implicitTarget
          : (peekImplicitTarget(editor) ?? null)))
      : null;
  const createSite = (
    at: Location | NodeSelection | null,
    root: string | undefined,
    placeOptions: SliceFitPlaceOptions | undefined,
    requested: Location | undefined
  ) => {
    if (!at) return false;
    const place = resolveSliceFitPlace(owner, at, root, placeOptions);

    return (
      place &&
      new SliceFitSite(
        place,
        getSliceFitTarget(getStateView(owner), place, requested)
      )
    );
  };
  const resolve = () => {
    const explicitNodeTarget = SelectionApi.isNode(options?.at)
      ? options.at
      : null;
    const nodeTarget =
      explicitNodeTarget ??
      (SelectionApi.isNode(implicitTarget) ? implicitTarget : null);

    if (nodeTarget) {
      const root = getNodeSelectionRoot(
        owner,
        nodeTarget,
        explicitNodeTarget ? 'target' : 'stored'
      );

      return runWithMutationRoot(owner, root, () =>
        createSite(nodeTarget, root, options, undefined)
      );
    }

    return withSliceFitTarget(
      owner,
      implicitTarget ? { ...options, at: implicitTarget } : options,
      undefined,
      (localOptions, root) =>
        createSite(
          localOptions?.at ??
            (getCurrentSelection(owner)
              ? null
              : getDefaultInsertLocation(owner)),
          root,
          localOptions,
          localOptions?.at
        )
    );
  };
  const viewRoot = state.view.root();

  return viewRoot === undefined
    ? resolve()
    : runWithMutationRoot(owner, viewRoot, resolve);
};

export const readAtSliceFitSite = <T>(
  editor: Editor,
  site: SliceFitSite,
  read: (state: EditorStateView) => T
): T => {
  const owner = getEditorRuntimeOwner(editor);

  return runWithMutationRoot(owner, readSliceFitPlace(site).root, () =>
    read(getStateView(owner))
  );
};

export const isPlainTextSliceFitSite = (
  editor: Editor,
  site: SliceFitSite
): boolean => {
  const place = readSliceFitPlace(site);

  if (place.kind !== 'range' || place.bounds !== undefined) {
    return false;
  }

  return readAtSliceFitSite(editor, site, (rootState) => {
    const startBlock = rootState.nodes.block({
      at: RangeApi.start(place.range),
    });

    if (!startBlock) return false;

    const endBlock = RangeApi.isCollapsed(place.range)
      ? startBlock
      : rootState.nodes.block({ at: RangeApi.end(place.range) });

    return (
      !!endBlock &&
      PathApi.equals(startBlock[1], endBlock[1]) &&
      rootState.schema.getElementSlicePolicy(startBlock[0]).plainText
    );
  });
};

const prepareGridSliceRemoval = (
  editor: Editor,
  place: Extract<SliceFitPlace, { kind: 'range' }>
): Extract<PreparedRemoval, { kind: 'grid' }> | 'refused' | null => {
  if (place.bounds !== undefined || RangeApi.isCollapsed(place.range)) {
    return null;
  }

  const prepared = prepareRemoval(editor, {
    at: place.range,
    hanging: true,
    writes: true,
  });

  if (!prepared) return 'refused';

  return prepared.kind === 'grid' ? prepared : null;
};

const finalizeBeforeSliceFit = (editor: Editor, landing: Point) => {
  const anchor = createAnchor(editor, landing, {
    association: 'backward',
    deletion: 'nearest',
  });

  finalizeTransactionRepresentation(editor);

  return anchor.release();
};

const removeGridForSlice = (
  editor: Editor,
  place: Extract<SliceFitPlace, { kind: 'range' }>
): Point | 'refused' | null => {
  const removal = prepareGridSliceRemoval(editor, place);

  if (removal === 'refused') return removal;
  if (!removal) return null;

  const outcome = applyRemoval(editor, removal);
  const removed = outcome?.kind === 'grid' ? outcome.landing : null;

  return (removed && finalizeBeforeSliceFit(editor, removed)) ?? 'refused';
};

const fitReadingFor = (
  editor: Editor,
  builder: ChangeDraft
): 'carry' | 'commit' | undefined => {
  const fitsByLook = getEditorFitsByLook(editor);

  if (!fitsByLook) return undefined;
  // A command frame runs on the document with every suggestion accepted,
  // which shows no marks, so a fit inside one reads as marked.
  if (isInCommandFrame(editor)) return 'commit';

  const snapshot = getTransactionSnapshot(editor);
  const stored = snapshot
    ? (RECORDING_FRONTIERS.get(snapshot)?.value ??
      getChangeValue(snapshot.roots, snapshot.records))
    : builder.value;

  return fitsByLook(stored as EditorDocumentValue) ? 'commit' : 'carry';
};

const writeSliceAtRange = <V extends Value>(
  editor: Editor<V>,
  place: Extract<SliceFitPlace, { kind: 'range' }>,
  slice: import('../interfaces/editor').ContentSlice<V>,
  options: Readonly<{
    fitLanding?: FitLanding;
    landed?: (track: DraftTrack) => void;
    paste: object;
    replaceEmptyBlock?: true;
    rootsPrepared?: boolean;
    selection?: 'keep';
  }>
) => {
  const state = getStateView(editor);
  const { bounds } = place;
  let { range } = place;

  const removedTo = removeGridForSlice(editor, place);

  if (removedTo === 'refused') return false;
  if (removedTo) {
    range = { anchor: removedTo, focus: removedTo };

    if (slice.content.length === 0) return true;
  }

  if (slice.content.length === 0 && RangeApi.isCollapsed(range)) {
    return false;
  }

  const emptyBlock = options.replaceEmptyBlock
    ? getReplaceableEmptyBlock(
        range,
        (path) => state.nodes.get(path)?.[0],
        state.schema
      )
    : null;

  if (options.replaceEmptyBlock && !emptyBlock) return false;
  const replacedEntries =
    emptyBlock &&
    replacesEmptyBlockHead(
      emptyBlock[0],
      slice.content[0],
      (node) => state.schema.getElementBehavior(node),
      options.fitLanding?.kind === 'move'
    )
      ? [emptyBlock]
      : [];

  const landings: DraftTrack[] = [];
  const fit = () => {
    const builder = getActiveDocumentChangeBuilder(editor);
    const since = builder.draftSteps.length;

    return getEditorSchema(editor).fit(slice, {
      apply: (step, selection, landing) => {
        discardReplacedNodeKeys(editor, replacedEntries);
        applyDocumentChangeStep(
          editor,
          step,
          selection && options.selection !== 'keep'
            ? {
                selection: {
                  root: range.anchor.root ?? MAIN_ROOT_KEY,
                  value: selection,
                },
              }
            : {}
        );
        if (!landing) return;
        if (builder.marksLetters) {
          const root = landing.anchor.root ?? MAIN_ROOT_KEY;
          const index = builder.getIndex(root);

          builder.markLetters(
            since,
            root,
            index.positionAt(landing.anchor),
            index.positionAt(landing.focus)
          );
        }
        if (options.landed) landings.push(trackLandedRange(editor, landing));
      },
      builder,
      target: {
        at: range,
        ...(bounds ? { contentBounds: bounds, exactBounds: bounds } : {}),
        byLook: fitReadingFor(editor, builder),
        ...(options.fitLanding ? { fitLanding: options.fitLanding } : {}),
        kind: 'range',
        paste: options.paste,
        ...(emptyBlock ? { replaceEmptyBlock: true } : {}),
        ...(options.landed || builder.marksLetters
          ? { reportLanding: true }
          : {}),
      },
    });
  };

  if (
    !options.rootsPrepared &&
    (slice.roots || namesContentRoot(editor, slice.content))
  ) {
    const spec = createCheckedSliceSpec(editor, () => {
      materializeContentSliceRoots(editor, slice);

      return fit();
    });

    if (!spec) return false;
    applyTransactionSpec(editor, spec);

    return true;
  }

  const fitted = fit();
  const [landing] = landings;

  if (fitted && landing) options.landed?.(landing);

  return fitted;
};

const createCheckedSliceSpec = (
  editor: Editor,
  write: (transaction: EditorTransactionSpecBuilder) => boolean,
  restore?: () => void
): false | TransactionSpec => {
  let written = false;

  try {
    const spec = buildTransactionSpec(
      editor,
      (transaction) => {
        written = write(transaction);
        if (!written) return;
        finalizeWithoutOrphanedRoots(editor);
        restore?.();
        getActiveDocumentChangeBuilder(editor).check();
      },
      undefined,
      { deferValidation: true }
    );

    return written && spec;
  } catch (error) {
    if (error instanceof EditorSchemaValidationError) return false;
    throw error;
  }
};

const namesUncopiedRoot = (
  state: EditorStateView,
  node: Element,
  slice: import('../interfaces/editor').ContentSlice,
  aliased: ReadonlySet<string>
) => {
  const slots = state.schema.element(node.type)?.contentRoots;
  const roots = state.schema.getElementContentRoots(node);

  return (
    !!slots &&
    Object.keys(slots).some((slot) => {
      const childRoot = Object.hasOwn(roots, slot) ? roots[slot] : undefined;

      return (
        typeof childRoot !== 'string' ||
        (!Object.hasOwn(slice.roots ?? {}, childRoot) &&
          !aliased.has(childRoot))
      );
    })
  );
};

const getDefaultChildContent = (
  state: EditorStateView,
  slice: import('../interfaces/editor').ContentSlice,
  aliased: ReadonlySet<string>
) => {
  const [head] = slice.content;

  if (
    slice.openStart === 1 &&
    slice.openEnd === 1 &&
    slice.content.length === 1 &&
    NodeApi.isElement(head) &&
    (Object.keys(state.schema.getElementContentRoots(head)).length === 0 ||
      namesUncopiedRoot(state, head, slice, aliased))
  ) {
    return head.children;
  }

  return slice.openStart === 0 &&
    slice.openEnd === 0 &&
    slice.content.every(
      (node) => !NodeApi.isElement(node) || state.schema.isInline(node)
    )
    ? slice.content
    : null;
};

const getWholeBlockReplacements = (
  state: EditorStateView,
  slice: import('../interfaces/editor').ContentSlice,
  at: Path,
  root: string,
  aliased: ReadonlySet<string>
) => {
  const inline = getDefaultChildContent(state, slice, aliased);
  const defaultChild =
    inline && state.schema.createDefaultChild({ at, root: toPublicRoot(root) });
  const schema = getInternalEditorSchemaFromApi(state.schema);

  if (
    inline &&
    NodeApi.isElement(defaultChild) &&
    inline.every((node) => schema.canContain(defaultChild, node))
  ) {
    return { replacements: [{ ...defaultChild, children: inline }] };
  }

  const blocks = slice.content.filter(
    (node): node is Element =>
      NodeApi.isElement(node) &&
      state.schema.element(node.type) !== null &&
      state.schema.isBlock(node)
  );

  if (blocks.length !== slice.content.length) return null;
  const index = getDefined(at.at(-1));
  const replacements = blocks.map((node, offset) =>
    schema.placeElementAt(node, {
      at: [...PathApi.parent(at), index + offset],
      root,
    })
  );

  return replacements.every((node) => node !== null) ? { replacements } : null;
};

const replaceBlocksAtSite = (
  editor: Editor,
  transaction: EditorTransactionSpecBuilder,
  place: Extract<SliceFitPlace, { kind: 'blocks' }>,
  slice: import('../interfaces/editor').ContentSlice,
  aliased: ReadonlySet<string>,
  landed?: (track: DraftTrack) => void
) => {
  const state = getStateView(editor);

  if (slice.content.length === 0) {
    const [first, ...rest] = place.blocks.map(([block]) => state.key(block));
    const range = state.ranges.get(getDefined(first));

    if (!range || !transaction.slice.replace(slice, { at: range })) {
      return false;
    }
    for (const key of rest.toReversed()) transaction.nodes.remove({ at: key });

    return true;
  }
  const [, firstPath] = getDefined(place.blocks[0]);
  const planned = getWholeBlockReplacements(
    state,
    slice,
    firstPath,
    place.root,
    aliased
  );
  const replacement =
    planned &&
    getNodeSelectionReplacement(
      state,
      place.blocks,
      place.root,
      planned.replacements
    );

  if (!replacement) return false;
  replaceSelectedBlocks(transaction, replacement);
  if (landed) {
    const snapshot = getDefined(getTransactionSnapshot(editor));
    const index = snapshot.builder.getIndex(place.root);
    const { parentPath } = replacement;
    const first = replacement.index;
    const last = first + replacement.replacements.length - 1;

    landed(
      trackDraftSpans(snapshot, snapshot.builder, place.root, [
        {
          from: index.nodeRange([...parentPath, first]).from,
          to: index.nodeRange([...parentPath, last]).to,
        },
      ])
    );
  }

  return true;
};

const landSlice = (
  editor: Editor,
  transaction: EditorTransactionSpecBuilder,
  place: SliceFitPlace,
  slice: import('../interfaces/editor').ContentSlice,
  options: Readonly<{
    aliased?: ReadonlySet<string>;
    drop?: true;
    fitLanding?: FitLanding;
    landed?: (track: DraftTrack) => void;
    replaceEmptyBlock?: true;
    rootsPrepared?: boolean;
  }> = {}
): boolean => {
  const paste = {};
  const write = (
    target: SliceFitPlace,
    content: import('../interfaces/editor').ContentSlice
  ) => {
    if (target.kind === 'blocks') {
      return replaceBlocksAtSite(
        editor,
        transaction,
        target,
        content,
        options.aliased ?? NO_ALIASED_ROOTS,
        options.landed
      );
    }
    if (!writeSliceAtRange(editor, target, content, { ...options, paste })) {
      return false;
    }
    for (const key of target.removals.toReversed()) {
      transaction.nodes.remove({ at: key });
    }
    return true;
  };
  if (options.drop) return write(place, slice);
  const schema = getEditorSchema(editor);
  const compiled = getCompiledEditorSchemaFromApi(schema);
  const { endMatter, flow } = splitEndMatter(slice, compiled);

  if (endMatter.length === 0) return write(place, flow);
  if (!endMatter.every((node) => schema.canContainAtRoot(node, place.root))) {
    return write(place, dissolveOpenEndMatter(slice, compiled));
  }
  if (
    !options.rootsPrepared &&
    (slice.roots || namesContentRoot(editor, slice.content))
  ) {
    const spec = createCheckedSliceSpec(editor, (tx) => {
      materializeContentSliceRoots(editor, slice);
      return landSlice(editor, tx, place, slice, {
        ...options,
        rootsPrepared: true,
      });
    });
    if (!spec) return false;
    applyTransactionSpec(editor, spec);
    return true;
  }
  const writesSite =
    flow.content.length > 0 ||
    (place.kind === 'range' && !RangeApi.isCollapsed(place.range));
  const landing =
    place.kind === 'range' ? removeGridForSlice(editor, place) : null;

  if (landing === 'refused') return false;

  const site =
    landing && place.kind === 'range'
      ? { ...place, range: { anchor: landing, focus: landing } }
      : place;
  const state = getStateView(editor);
  const root = site.root ?? MAIN_ROOT_KEY;
  const children = root === MAIN_ROOT_KEY ? state.children() : state.root(root);
  const sitePath = writesSite
    ? site.kind === 'blocks'
      ? getDefined(site.blocks.at(-1))[1]
      : RangeApi.end(site.range).path
    : [];
  const notesFloor = sitePath.length === 0 ? 0 : getDefined(sitePath[0]) + 1;
  const removing =
    site.kind === 'blocks' && !writesSite
      ? site.blocks.flatMap(([, path]) => (path.length === 1 ? path : []))
      : [];
  const boundary = findEndMatterLandingIndex(editor, children, endMatter, {
    minIndex: notesFloor,
    removing,
    root,
  });
  const end = placeSliceFitRange(editor, state, [boundary], site.root, {
    boundary: true,
  });
  if (!end) return false;
  const blocks =
    site.kind === 'blocks' ? site.blocks.map(([node]) => state.key(node)) : [];

  if (
    !writeSliceAtRange(
      editor,
      end,
      createContentSliceFromFragment(endMatter, 0, 0, slice.roots),
      {
        ...(options.fitLanding ? { fitLanding: options.fitLanding } : {}),
        paste,
        rootsPrepared: true,
        selection: 'keep',
      }
    )
  ) {
    return false;
  }
  if (site.kind === 'range') {
    return (
      !writesSite ||
      (!!landing && flow.content.length === 0) ||
      write(site, flow)
    );
  }
  if (flow.content.length === 0) {
    for (const key of blocks.toReversed()) {
      transaction.nodes.remove({ at: key });
    }
    return true;
  }
  const current = getStateView(editor);
  return write(
    {
      ...site,
      blocks: blocks.map((key) => {
        const entry = current.nodes.get(key);
        if (!entry || !NodeApi.isElement(entry[0])) {
          throw new Error('Missing selected slice block.');
        }
        return [entry[0], entry[1]];
      }),
    },
    flow
  );
};

export const fitSliceAtSite = (
  editor: Editor,
  site: SliceFitSite,
  slice: import('../interfaces/editor').ContentSlice,
  options: Readonly<{
    copy?: RenewedCopy | null;
    drop?: true;
    fitLanding?: FitLanding;
    landing?: true;
    replaceEmptyBlock?: true;
  }> = {}
) => {
  const owner = getEditorRuntimeOwner(editor);
  const place = readSliceFitPlace(site);
  const landings: DraftTrack[] = [];
  let renewal: RenewedContentSlice | undefined;
  const fit = (transaction: EditorTransactionSpecBuilder) =>
    runWithMutationRoot(owner, place.root, () => {
      renewal = renewContentSlice(
        owner,
        ContentSlice.fromJSON(slice),
        sliceFitRoot(owner, place)
      );

      materializeContentSliceRoots(owner, renewal.slice);
      return landSlice(owner, transaction, place, renewal.slice, {
        aliased: aliasedRoots(renewal),
        ...(options.drop ? { drop: true } : {}),
        ...(options.fitLanding ? { fitLanding: options.fitLanding } : {}),
        ...(options.replaceEmptyBlock ? { replaceEmptyBlock: true } : {}),
        ...(options.landing
          ? {
              landed: (track: DraftTrack) => {
                landings.push(track);
              },
            }
          : {}),
        rootsPrepared: true,
      });
    });
  let written = slice;
  const spec = createCheckedSliceSpec(
    owner,
    (transaction) => withRenewalOff(owner, fit, transaction),
    () => {
      const dropped = options.copy && restoreDroppedNames(owner, options.copy);

      if (dropped) {
        const { bySliceKey, slice: renewedSlice } = getDefined(renewal);

        written = renameSlice(owner, slice, dropped);
        renewal = {
          bySliceKey,
          slice: renameSlice(owner, renewedSlice, dropped),
        };
      }
    }
  );

  if (!spec) return false;
  recordSpecLanding(spec, landings[0]);

  return { renewed: getDefined(renewal), spec, written };
};

const resolveRawSliceFitPlace = (
  editor: Editor,
  resolvedOptions:
    | ResolvedNodeTargetOptions<NonNullable<SliceFitOptions>>
    | undefined,
  root: string | undefined,
  internal: Readonly<{ boundary?: boolean; childrenAt?: NodeKey | Path }> = {}
): SliceFitRangePlace | false => {
  const state = getStateView(editor);

  if (internal.childrenAt === undefined) {
    const at =
      getTransactionView(editor).resolveTarget({ at: resolvedOptions?.at }) ??
      getDefaultInsertLocation(editor);

    return (
      !SelectionApi.isNode(at) &&
      placeSliceFitRange(editor, state, at, root, {
        boundary: internal.boundary,
        hanging: resolvedOptions?.hanging,
        voids: resolvedOptions?.voids,
      })
    );
  }

  const childrenAt =
    typeof internal.childrenAt === 'string'
      ? getPathByNodeKey(editor, internal.childrenAt)
      : internal.childrenAt;

  if (!childrenAt || childrenAt.length === 0) return false;
  const parent = state.nodes.get(childrenAt)?.[0];

  if (!parent || !NodeApi.isElement(parent)) return false;
  const anchor = state.points.start(childrenAt);
  const focus = state.points.end(childrenAt);

  if (!anchor || !focus) return false;

  return placeSliceFitRange(editor, state, { anchor, focus }, root, {
    boundary: internal.boundary,
    childrenAt,
    hanging: true,
  });
};

const fitSliceIntoActiveDraft = <V extends Value>(
  editor: Editor<V>,
  slice: import('../interfaces/editor').ContentSlice,
  options?: SliceFitOptions<V>,
  internal?: SliceFitInternal
) => {
  const runAtPlace = (place: SliceFitPlace | false) => {
    if (!place) return false;
    const copy = renewCopy(editor, slice);
    const placeRoot = sliceFitRoot(editor, place);
    const sourceSlice = ContentSlice.fromJSON<V>(copy?.slice ?? slice);
    const renewal = internal?.rootsPrepared
      ? null
      : renewContentSlice(editor, sourceSlice, placeRoot);
    const inputSlice = renewal?.slice ?? sourceSlice;

    if (renewal) internal?.renewed?.(renewal);
    const limitedSlice = limitSliceToLength(
      internal?.drop
        ? inputSlice
        : dissolveOpenEndMatter(
            inputSlice,
            getCompiledEditorSchemaFromApi(getEditorSchema(editor))
          ),
      place.remainingLength
    );

    if (limitedSlice.content.length === 0 && inputSlice.content.length > 0) {
      return false;
    }

    const fitted = withRenewalOff(
      editor,
      landSlice,
      editor,
      getUpdateView(getEditorRuntimeOwner(editor)),
      place,
      limitedSlice,
      {
        ...(renewal ? { aliased: aliasedRoots(renewal) } : {}),
        ...(internal?.drop ? { drop: true } : {}),
        rootsPrepared: internal?.rootsPrepared,
      }
    );

    if (fitted && copy) {
      finalizeWithoutOrphanedRoots(editor);
      restoreDroppedNames(editor, copy);
    }

    return fitted;
  };

  const explicitNodeTarget =
    internal?.childrenAt === undefined && SelectionApi.isNode(options?.at)
      ? options.at
      : null;

  if (explicitNodeTarget) {
    const root = getNodeSelectionRoot(editor, explicitNodeTarget, 'target');

    return runWithMutationRoot(editor, root, () =>
      runAtPlace(
        resolveSliceFitPlace(editor, explicitNodeTarget, root, options)
      )
    );
  }

  return withSliceFitTarget(
    editor,
    options,
    internal?.childrenAt,
    (resolvedOptions, root) =>
      runAtPlace(
        resolveRawSliceFitPlace(editor, resolvedOptions, root, internal)
      )
  );
};

export type InternalSliceChildrenTarget = NodeKey | Path;

export type InternalSlicePlacement<V extends Value = Value> = Readonly<{
  at: InternalSliceChildrenTarget;
  content: ReadonlyArray<DescendantIn<V>>;
}>;

/** Fit one complete slice into an element's exact child interval. */
export const fitSliceChildren = <V extends Value>(
  editor: Editor<V>,
  slice: import('../interfaces/editor').ContentSlice,
  options: Readonly<{ at: InternalSliceChildrenTarget }>
) => {
  const spec = createSliceFitTransactionSpec(editor, slice, undefined, {
    childrenAt: options.at,
  });

  if (spec) applyTransactionSpec(editor, spec);

  return spec !== false;
};

type GroupedSliceParent = Readonly<{
  key: NodeKey;
  properties: Readonly<Record<string, unknown>>;
}>;

const prepareCopiedRootContent = (
  editor: Editor,
  children: readonly Descendant[],
  childrenRoot: string,
  options: Readonly<{
    exclusiveRoots: Map<string, string>;
    ownership: Map<string, 'exclusive' | 'shared'>;
    ownRoots: Map<string, readonly Descendant[]>;
    readRoot: (root: string) => readonly Descendant[] | undefined;
    sharedCopyRoots?: Map<string, readonly Descendant[]>;
    sharedRoots: Map<string, string> | 'keep';
    usedRoots: Set<string>;
  }>
): readonly Descendant[] | null => {
  const schema = getEditorSchema(editor);
  const copied = ContentSlice.closed(
    schema.carryChildren(children, childrenRoot)
  ).content;
  const collect = (nodes: readonly Descendant[]): boolean => {
    for (const node of nodes) {
      if (!NodeApi.isElement(node)) continue;

      for (const owned of schema.getElementOwnedRoots(node)) {
        const previousOwnership = options.ownership.get(owned.root);

        if (previousOwnership && previousOwnership !== owned.ownership) {
          return false;
        }
        options.ownership.set(owned.root, owned.ownership);

        if (owned.ownership === 'shared' && options.sharedRoots === 'keep') {
          continue;
        }

        const remapped =
          owned.ownership === 'shared'
            ? (options.sharedRoots as Map<string, string>)
            : options.exclusiveRoots;

        if (remapped.has(owned.root)) continue;
        const content = options.readRoot(owned.root);

        if (!content) return false;
        const name = nextCopiedRootName(editor, owned.root, options.usedRoots);

        remapped.set(owned.root, name);

        const rootsOfCopy =
          owned.ownership === 'shared'
            ? getDefined(options.sharedCopyRoots)
            : options.ownRoots;
        const prepared = prepareCopiedRootContent(editor, content, owned.root, {
          ...options,
          ownRoots: rootsOfCopy,
        });

        if (!prepared) return false;
        rootsOfCopy.set(name, prepared);
      }
      if (!collect(node.children)) return false;
    }

    return true;
  };

  if (!collect(copied)) return null;

  return rewriteContentRootReferences(editor, copied, (name) =>
    options.sharedRoots === 'keep'
      ? (options.exclusiveRoots.get(name) ?? name)
      : getDefined(
          options.sharedRoots.get(name) ?? options.exclusiveRoots.get(name)
        )
  );
};

const fitSlicePlacementsIntoActiveDraft = <V extends Value>(
  editor: Editor<V>,
  sourceTile: import('../interfaces/editor').ContentSlice,
  placements: ReadonlyArray<InternalSlicePlacement<V>>,
  copies: 'each' | 'tile',
  endMatter?: ReadonlyArray<DescendantIn<V>>
) => {
  const state = getStateView(editor);
  const schema: InternalEditorSchemaApi<V> = getEditorSchema(editor);
  const parents: GroupedSliceParent[] = [];
  const paths: Path[] = [];

  for (const placement of placements) {
    const path =
      typeof placement.at === 'string'
        ? getPathByNodeKey(editor, placement.at)
        : placement.at;

    if (!path || path.length === 0) return false;
    const node = state.nodes.get(path)?.[0];
    const key = getNodeKey(editor, path);

    if (!node || !NodeApi.isElement(node) || !key) return false;
    const { children: _children, ...properties } = node;

    parents.push({ key, properties });
    paths.push(path);
  }

  const orderedPaths = paths.toSorted(PathApi.compare);

  for (let index = 1; index < orderedPaths.length; index++) {
    const previous = getDefined(orderedPaths[index - 1]);
    const current = getDefined(orderedPaths[index]);

    if (
      PathApi.equals(previous, current) ||
      PathApi.isAncestor(previous, current)
    ) {
      return false;
    }
  }

  const root = getCurrentChildrenRoot(editor);
  const source = ContentSlice.fromJSON<V>(sourceTile);
  const usedRoots = takenRootNames(editor);
  const ownership = new Map<string, 'exclusive' | 'shared'>();
  const sharedRoots = new Map<string, string>();
  const sharedCopyRoots = new Map<string, readonly Descendant[]>();
  const prepareChildren = (
    children: readonly Descendant[],
    childrenRoot: string,
    exclusiveRoots: Map<string, string>,
    ownRoots: Map<string, readonly Descendant[]>
  ): readonly Descendant[] | null =>
    prepareCopiedRootContent(editor, children, childrenRoot, {
      exclusiveRoots,
      ownership,
      ownRoots,
      readRoot: (name) => readNamedRootChildren(source.roots, name),
      sharedCopyRoots,
      sharedRoots,
      usedRoots,
    });
  const closed = (
    content: readonly Descendant[],
    roots: ReadonlyMap<string, readonly Descendant[]>
  ) =>
    ContentSlice.fromJSON<V>({
      content,
      openEnd: 0,
      openStart: 0,
      roots: Object.fromEntries(roots),
    });
  const copied: Array<readonly Descendant[]> = [];
  const cells: Array<import('../interfaces/editor').ContentSlice> = [];

  for (const placement of placements) {
    const ownRoots =
      copies === 'tile'
        ? sharedCopyRoots
        : new Map<string, readonly Descendant[]>();
    const content = prepareChildren(
      placement.content,
      root,
      new Map(),
      ownRoots
    );

    if (!content) return false;
    copied.push(content);
    if (copies === 'each') cells.push(closed(content, ownRoots));
  }
  const endMatterCopied =
    copies === 'tile' && endMatter && endMatter.length > 0
      ? prepareChildren(endMatter, root, new Map(), sharedCopyRoots)
      : [];

  if (!endMatterCopied) return false;

  const whole = closed(
    copies === 'tile' ? [...copied.flat(), ...endMatterCopied] : [],
    sharedCopyRoots
  );
  const copy = renewCopy(editor, whole, cells);
  const renewedWhole = copy?.slice ?? whole;
  const landedWhole =
    copies === 'tile' && renewedWhole.content.length > 0
      ? readSliceLanding(editor, {
          intent: 'copy',
          slice: renewedWhole,
          source: renewedWhole,
          target: {
            kind: 'beside',
            ...(root === MAIN_ROOT_KEY ? {} : { root }),
          },
        }).slice
      : renewedWhole;
  const effectiveWhole =
    landedWhole.content.length === renewedWhole.content.length
      ? landedWhole
      : renewedWhole;
  const cellsTotal = copied.reduce((sum, items) => sum + items.length, 0);
  const tileCellsContent =
    copies === 'tile'
      ? effectiveWhole.content.slice(0, cellsTotal)
      : effectiveWhole.content;
  const landedEndMatter =
    copies === 'tile' && endMatterCopied.length > 0
      ? effectiveWhole.content.slice(cellsTotal)
      : [];
  const renewed = [
    closed(
      tileCellsContent,
      new Map(Object.entries(effectiveWhole.roots ?? {}))
    ),
    ...(copy?.separateCopies ?? cells),
  ];
  const prepared = closed(
    renewed.flatMap(({ content }) => content),
    new Map(renewed.flatMap(({ roots }) => Object.entries(roots ?? {})))
  );

  materializeContentSliceRoots(editor, prepared);

  const verifyParent = (parent: GroupedSliceParent) => {
    const path = getPathByNodeKey(editor, parent.key);
    const node = path ? getStateView(editor).nodes.get(path)?.[0] : undefined;

    if (!path || !node || !NodeApi.isElement(node)) return null;
    const { children: _children, ...properties } = node;

    return areEditorJsonValuesEqual(parent.properties, properties)
      ? { node, path }
      : null;
  };
  const tryBatchFit = () => {
    const builder = getActiveDocumentChangeBuilder(editor);

    if (
      parents.length <= 1 ||
      getEditorMaxLength(editor) !== undefined ||
      getEditorFitsByLook(editor) !== undefined ||
      builder.marksLetters
    ) {
      return 'fallback';
    }

    const currentState = getStateView(editor);
    const document = builder.getIndex(root);
    const compiled = getCompiledEditorSchemaFromApi(schema);
    const site = getSetSite(editor);
    const runtime = getEditorRuntime(editor);
    const batch: InternalSlicePlacementFit[] = [];
    let batchOffset = 0;

    for (let index = 0; index < parents.length; index++) {
      const path = getDefined(paths[index]);
      const childCount = getDefined(copied[index]).length;
      const content = prepared.content.slice(
        batchOffset,
        batchOffset + childCount
      );

      batchOffset += childCount;
      const anchor = currentState.points.start(path);
      const focus = currentState.points.end(path);

      if (!anchor || !focus) return 'invalid';

      const rawRange = { anchor, focus };

      if (
        crossesMembers(site, rawRange, root) ||
        runtime.void({ at: rawRange }) ||
        runtime.elementReadOnly({ at: rawRange })
      ) {
        return 'invalid';
      }

      const cellSlice = createContentSliceFromFragment(content, 0, 0);
      const dissolved = dissolveOpenEndMatter(cellSlice, compiled);
      const { endMatter: cellEndMatter, flow } = splitEndMatter(
        dissolved,
        compiled
      );

      if (cellEndMatter.length > 0) return 'fallback';

      const range =
        root === MAIN_ROOT_KEY
          ? rawRange
          : {
              anchor: { ...anchor, root },
              focus: { ...focus, root },
            };
      const parentBounds = document.nodeRange(path);

      batch.push({
        at: range,
        bounds: { from: parentBounds.from + 1, to: parentBounds.to - 1 },
        parentPath: path,
        slice: flow,
      });
    }

    return schema.fitPlacements(batch, {
      apply: (step, selection) => {
        applyDocumentChangeStep(
          editor,
          step,
          selection ? { selection: { root, value: selection } } : {}
        );
      },
      builder,
      root,
    });
  };
  const batchOutcome = tryBatchFit();

  if (batchOutcome === 'invalid') return false;
  if (batchOutcome === 'fallback') {
    let offset = 0;

    for (let index = 0; index < parents.length; index++) {
      const parent = verifyParent(getDefined(parents[index]));
      const childCount = getDefined(copied[index]).length;
      const content = prepared.content.slice(offset, offset + childCount);

      offset += childCount;
      if (!parent) return false;
      const rawCellSlice = ContentSlice.fromJSON<V>({
        content,
        openEnd: 0,
        openStart: 0,
        ...(prepared.roots ? { roots: prepared.roots } : {}),
      });
      const cellPlace =
        copies === 'each'
          ? resolveRawSliceFitPlace(editor, undefined, root, {
              childrenAt: getDefined(parents[index]).key,
            })
          : false;
      const limitedCellSlice =
        copies === 'each' && cellPlace
          ? limitSliceToLength(
              dissolveOpenEndMatter(
                rawCellSlice,
                getCompiledEditorSchemaFromApi(schema)
              ),
              cellPlace.remainingLength
            )
          : rawCellSlice;
      if (
        copies === 'each' &&
        limitedCellSlice.content.length === 0 &&
        rawCellSlice.content.length > 0
      ) {
        return false;
      }
      const cellSlice =
        copies === 'each'
          ? readSliceLanding(editor, {
              intent: 'copy',
              slice: limitedCellSlice,
              source: rawCellSlice,
              target: {
                kind: 'beside',
                ...(root === MAIN_ROOT_KEY ? {} : { root }),
              },
            }).slice
          : rawCellSlice;
      if (
        !withRenewalOff(
          editor,
          fitSliceIntoActiveDraft<V>,
          editor,
          cellSlice,
          undefined,
          {
            childrenAt: getDefined(parents[index]).key,
            rootsPrepared: true,
          }
        ) ||
        !verifyParent(getDefined(parents[index]))
      ) {
        return false;
      }
    }
  }

  if (landedEndMatter.length > 0) {
    if (!landedEndMatter.every((node) => schema.canContainAtRoot(node, root))) {
      return false;
    }
    const currentRootState = getStateView(editor);
    const currentRootChildren =
      root === MAIN_ROOT_KEY
        ? currentRootState.children()
        : currentRootState.root(root);
    const minIndex = Math.max(...paths.map((path) => (path[0] ?? 0) + 1));
    const boundary = findEndMatterLandingIndex(
      editor,
      currentRootChildren,
      landedEndMatter,
      { minIndex, root }
    );
    const endSite = placeSliceFitRange(
      editor,
      currentRootState,
      [boundary],
      root === MAIN_ROOT_KEY ? undefined : root,
      { boundary: true }
    );
    const rawEndMatterSlice = ContentSlice.fromJSON<V>({
      content: landedEndMatter,
      openEnd: 0,
      openStart: 0,
      ...(prepared.roots ? { roots: prepared.roots } : {}),
    });
    const limitedEndMatterSlice = endSite
      ? limitSliceToLength(rawEndMatterSlice, endSite.remainingLength)
      : rawEndMatterSlice;

    if (
      !endSite ||
      (limitedEndMatterSlice.content.length > 0 &&
        !withRenewalOff(
          editor,
          writeSliceAtRange,
          editor,
          endSite,
          limitedEndMatterSlice,
          {
            paste: {},
            rootsPrepared: true,
            selection: 'keep',
          }
        ))
    ) {
      return false;
    }
  }

  const surviving = new Set<string>();
  const current = getActiveDocumentChangeBuilder(editor)
    .value as EditorDocumentValue;
  const walk = (children: readonly Descendant[], appended = false): boolean => {
    for (const node of children) {
      if (!NodeApi.isElement(node)) continue;

      for (const { root: ownedRoot } of schema.getElementOwnedRoots(node)) {
        const preparedRoot = readNamedRootChildren(prepared.roots, ownedRoot);

        if (appended && !preparedRoot) continue;
        if (surviving.has(ownedRoot)) continue;
        const rootChildren = readNamedRootChildren(current.roots, ownedRoot);

        if (!preparedRoot || !rootChildren) return false;
        surviving.add(ownedRoot);
        if (!walk(rootChildren)) return false;
      }
      if (!walk(node.children, appended)) return false;
    }

    return true;
  };

  for (const parent of parents) {
    const target = verifyParent(parent);

    if (!target || !walk(target.node.children)) return false;
  }
  if (
    !walk(
      (readDocumentRootChildren(current, root) ?? []).filter(
        (node) =>
          NodeApi.isElement(node) &&
          schema.getElementSlicePolicy(node).endMatter
      ),
      true
    )
  ) {
    return false;
  }
  for (const rootName of Object.keys(prepared.roots ?? {})) {
    if (
      surviving.has(rootName) ||
      !readNamedRootChildren(current.roots, rootName)
    ) {
      continue;
    }
    applyDocumentChangeStep(
      editor,
      getActiveDocumentChangeBuilder(editor).deleteRoot(rootName)
    );
    getTransactionSnapshot(editor)?.contentSliceRoots.delete(rootName);
  }

  validateContentSliceRoots(editor);
  finalizeTransactionRepresentation(editor);
  if (copy) restoreDroppedNames(editor, copy);
  if (parents.some((parent) => !verifyParent(parent))) return false;
  schema.assertDocument(getActiveDocumentChangeBuilder(editor).value);

  return true;
};

/** Fit one complete source tile into multiple exact child intervals atomically. */
export const fitSlicePlacements = <V extends Value>(
  editor: Editor<V>,
  sourceTile: import('../interfaces/editor').ContentSlice,
  options: Readonly<{
    /**
     * What one copy is when a placement carries a unique value a `references`
     * names: `tile` when the placements together are one copy, and `each`
     * when each placement is a copy of its own. Under `each`, the content
     * roots the placements share are one more copy, whose holders a
     * placement's references can name.
     */
    copies: 'each' | 'tile';
    /** Root-only end-matter blocks paired with a `tile` copy. */
    endMatter?: ReadonlyArray<DescendantIn<V>>;
    placements: ReadonlyArray<InternalSlicePlacement<V>>;
  }>
) => {
  if (options.placements.length === 0) return false;
  const roots = new Set(
    options.placements.map((placement) =>
      typeof placement.at === 'string'
        ? getRuntimeTargetRoot(editor, placement.at)
        : getCurrentChildrenRoot(editor)
    )
  );

  if (roots.size !== 1 || roots.has(undefined)) return false;
  let fitted = false;

  try {
    if (getTransactionSnapshot(editor)) {
      finalizeTransactionRepresentation(editor);
    }
    const spec = createTransactionSpec(editor, () => {
      fitted = runWithMutationRoot(editor, getDefined([...roots][0]), () =>
        fitSlicePlacementsIntoActiveDraft(
          editor,
          sourceTile,
          options.placements,
          options.copies,
          options.endMatter
        )
      );
    });

    if (!fitted) return false;
    applyTransactionSpec(editor, spec);

    return true;
  } catch (error) {
    if (error instanceof EditorSchemaValidationError) return false;
    throw error;
  }
};

/**
 * Fit one slice between two children at `boundary`, never into an existing
 * block, inside the active update.
 *
 * @internal
 */
export const replaceSliceAtBlockBoundary = <V extends Value>(
  editor: Editor<V>,
  slice: import('../interfaces/editor').ContentSlice,
  boundary: Path,
  internal: Readonly<{
    drop?: true;
    renewed?: (renewal: RenewedContentSlice) => void;
  }> = {}
): boolean => {
  let applicable = false;
  const spec = createTransactionSpec(editor, () => {
    applicable = fitSliceIntoActiveDraft(
      editor,
      slice,
      { at: boundary },
      { ...internal, boundary: true }
    );
  });

  if (!applicable) return false;

  applyTransactionSpec(editor, spec);

  return true;
};

const createSliceFitTransactionSpec = <V extends Value>(
  editor: Editor<V>,
  slice: import('../interfaces/editor').ContentSlice,
  options?: Parameters<EditorTransactionSliceApi<V>['replace']>[1],
  internal?: SliceFitInternal
): false | TransactionSpec => {
  let applicable = false;
  const spec = createTransactionSpec(editor, () => {
    applicable = fitSliceIntoActiveDraft(editor, slice, options, internal);
  });

  return applicable ? spec : false;
};

const isReadMethodRecord = (value: object) => {
  const prototype = Object.getPrototypeOf(value);

  if (prototype === null) return true;
  const objectConstructor = Object.getOwnPropertyDescriptor(
    prototype,
    'constructor'
  )?.value;

  return (
    Object.getPrototypeOf(prototype) === null &&
    typeof objectConstructor === 'function' &&
    objectConstructor.name === 'Object'
  );
};

const READ_METHOD_FUNCTION_INTRINSIC_KEYS = new Set([
  'arguments',
  'caller',
  'length',
  'name',
  'prototype',
]);

const isValidFunctionIntrinsicDescriptor = (
  key: string,
  descriptor: PropertyDescriptor
) => {
  if (!('value' in descriptor) || descriptor.enumerable) return false;

  switch (key) {
    case 'length': {
      return (
        typeof descriptor.value === 'number' && descriptor.writable === false
      );
    }
    case 'name': {
      return (
        typeof descriptor.value === 'string' && descriptor.writable === false
      );
    }
    case 'arguments':
    case 'caller': {
      return (
        descriptor.value === null &&
        descriptor.writable === false &&
        descriptor.configurable === false
      );
    }
    case 'prototype': {
      return (
        typeof descriptor.value === 'object' &&
        descriptor.value !== null &&
        descriptor.configurable === false
      );
    }
    default: {
      return false;
    }
  }
};

const freezeReadMethodTree = (
  groupName: string,
  value: unknown,
  path: readonly string[] = [],
  visited = new WeakSet<object>()
): unknown => {
  if (typeof value !== 'function' && (typeof value !== 'object' || !value)) {
    throw new TypeError(
      `Editor read group "${groupName}" must return a callable method tree; "${[
        groupName,
        ...path,
      ].join('.')}" is a data value.`
    );
  }
  if (Array.isArray(value)) {
    throw new TypeError(
      `Editor read group "${groupName}" must return a callable method tree; arrays are not supported.`
    );
  }
  if (visited.has(value)) {
    throw new TypeError(
      `Editor read group "${groupName}" must return a callable method tree; cycles are not supported.`
    );
  }
  if (typeof value !== 'function' && !isReadMethodRecord(value)) {
    throw new TypeError(
      `Editor read group "${groupName}" must return a callable method tree; only plain records and methods are supported.`
    );
  }

  visited.add(value);

  for (const key of Reflect.ownKeys(value)) {
    const descriptor = getDefined(Object.getOwnPropertyDescriptor(value, key));

    if (
      typeof value === 'function' &&
      typeof key === 'string' &&
      READ_METHOD_FUNCTION_INTRINSIC_KEYS.has(key)
    ) {
      if (!isValidFunctionIntrinsicDescriptor(key, descriptor)) {
        throw new TypeError(
          `Editor read group "${groupName}" must return a callable method tree; function intrinsic property "${key}" was redefined.`
        );
      }
      continue;
    }
    if (typeof key === 'symbol') {
      throw new TypeError(
        `Editor read group "${groupName}" must return a callable method tree; symbol properties are not supported.`
      );
    }
    if (key === 'then' || key === 'toJSON') {
      throw new TypeError(
        `Editor read group "${groupName}" method "${[...path, key].join(
          '.'
        )}" uses a reserved protocol name.`
      );
    }
    if ('get' in descriptor || 'set' in descriptor) {
      throw new TypeError(
        `Editor read group "${groupName}" must return a callable method tree; accessors are not supported.`
      );
    }
    if (!descriptor.enumerable) {
      throw new TypeError(
        `Editor read group "${groupName}" must return a callable method tree; non-enumerable properties are not supported.`
      );
    }
    freezeReadMethodTree(groupName, descriptor.value, [...path, key], visited);
  }

  visited.delete(value);

  return Object.freeze(value);
};

const assertUpdateMethodTreeProtocolKeys = (
  groupName: string,
  value: unknown,
  path: readonly string[] = [],
  visited = new WeakSet<object>()
) => {
  if (
    (typeof value !== 'object' || value === null) &&
    typeof value !== 'function'
  ) {
    return;
  }
  if (visited.has(value)) return;

  visited.add(value);

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') continue;
    if (key === 'then' || key === 'toJSON') {
      throw new TypeError(
        `Editor update group "${groupName}" method "${[...path, key].join(
          '.'
        )}" uses a reserved protocol name.`
      );
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (descriptor && 'value' in descriptor) {
      assertUpdateMethodTreeProtocolKeys(
        groupName,
        descriptor.value,
        [...path, key],
        visited
      );
    }
  }
};

const createReadFactoryState = <T extends Record<string, unknown>>(
  state: T
) => {
  let constructing = true;
  const cache = new WeakMap<object, object>();
  const guard = (value: unknown): unknown => {
    if (
      (typeof value !== 'object' || value === null) &&
      typeof value !== 'function'
    ) {
      return value;
    }

    const existing = cache.get(value);
    if (existing) return existing;

    const target =
      typeof value === 'function'
        ? () => {}
        : Object.create(Reflect.getPrototypeOf(value));
    const synchronizedKeys = new Set<PropertyKey>();
    const synchronizeOwnProperty = (key: PropertyKey) => {
      if (synchronizedKeys.has(key)) return;

      const descriptor = Reflect.getOwnPropertyDescriptor(value, key);

      if (!descriptor) {
        synchronizedKeys.add(key);
        return;
      }
      const targetDescriptor = Reflect.getOwnPropertyDescriptor(target, key);

      if (targetDescriptor && !targetDescriptor.configurable) {
        synchronizedKeys.add(key);
        return;
      }

      Object.defineProperty(
        target,
        key,
        'value' in descriptor
          ? {
              configurable: true,
              enumerable: descriptor.enumerable,
              value: guard(descriptor.value),
              writable: descriptor.writable,
            }
          : {
              configurable: true,
              enumerable: descriptor.enumerable,
              get: descriptor.get
                ? (guard(descriptor.get) as () => unknown)
                : undefined,
              set: descriptor.set
                ? (guard(descriptor.set) as (value: unknown) => void)
                : undefined,
            }
      );
      synchronizedKeys.add(key);
    };
    const synchronizeOwnProperties = () => {
      for (const key of Reflect.ownKeys(value)) synchronizeOwnProperty(key);
    };
    const proxy = new Proxy(target, {
      apply(_target, thisArg, args) {
        if (constructing) {
          throw new Error(
            'Editor read factories cannot read document state while constructing read groups. Return methods that read state when invoked.'
          );
        }

        return Reflect.apply(
          value as (...args: unknown[]) => unknown,
          thisArg,
          args
        );
      },
      get(_target, key) {
        return guard(Reflect.get(value, key, value));
      },
      getOwnPropertyDescriptor(_target, key) {
        synchronizeOwnProperty(key);
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
      has(_target, key) {
        return Reflect.has(value, key);
      },
      ownKeys() {
        synchronizeOwnProperties();
        return Reflect.ownKeys(target);
      },
      preventExtensions() {
        synchronizeOwnProperties();
        return Reflect.preventExtensions(target);
      },
    });

    cache.set(value, proxy);

    return proxy;
  };

  return {
    finish: () => {
      constructing = false;
    },
    state: guard(state) as T,
  };
};

const getStateView = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>
): EditorStateView<V, TPlugins> => {
  const registry = getPluginRegistry(editor);
  const owner = getEditorRuntimeOwner(editor);
  const transformGeneration = STATE_VIEW_TRANSFORM_GENERATIONS.get(owner) ?? 0;
  const cached = STATE_VIEW_CACHE.get(editor);

  if (
    cached?.registry === registry &&
    cached.transformGeneration === transformGeneration
  ) {
    return cached.view as unknown as EditorStateView<V, TPlugins>;
  }
  if (CONSTRUCTING_STATE_VIEWS.has(editor)) {
    throw new Error(
      'editor.read cannot be called while constructing read groups'
    );
  }

  CONSTRUCTING_STATE_VIEWS.add(editor);

  try {
    let state!: EditorStateView<V, TPlugins>;
    const fragmentApi = Object.freeze(((options = {}) =>
      (({ options: innerOptions2 }) => {
        const readOptions = innerOptions2 ?? {};

        return withOptionsRootRead(
          editor,
          readOptions,
          () => {
            if (readOptions.at && !hasLocationPath(editor, readOptions.at)) {
              return [];
            }

            return getFragment(editor, readOptions) as ReturnType<
              EditorStateFragmentApi<V>
            >;
          },
          { selectionFallback: usesImplicitSelectionLocation(readOptions) }
        );
      })({ options })) satisfies EditorStateFragmentApi<V>);
    const marksApi = Object.freeze((() =>
      getSelectionMarks(editor)) satisfies EditorStateMarksApi<V>);
    const getSlice: EditorStateSliceApi<V>['get'] = (options = {}) => {
      const selection = getCurrentSelection(editor);
      const target = options.at ?? selection;
      const read = () => {
        if (
          target &&
          RangeApi.isRange(target) &&
          !hasLocationPath(editor, target)
        ) {
          return ContentSlice.empty;
        }

        return getContentSlice(
          editor,
          SelectionApi.isNode(target) || RangeApi.isRange(target)
            ? target
            : null
        );
      };

      const slice = SelectionApi.isNode(target)
        ? withEditorRootChildren(
            editor,
            getNodeSelectionRoot(
              editor,
              target,
              options.at === undefined ? 'stored' : 'target'
            ),
            read
          )
        : withOptionsRootRead(editor, options as { at?: Range }, read, {
            selectionFallback: options.at === undefined,
          });

      return projectEditorGetSlice(editor, slice, options);
    };
    const sliceApi = Object.freeze({
      export: (options = {}) =>
        projectEditorExportSlice(editor, getSlice(options), options),
      fit: (
        slice: import('../interfaces/editor').ContentSlice,
        options?: Parameters<EditorStateSliceApi<V>['fit']>[1]
      ) => createSliceFitTransactionSpec(editor, slice, options),
      fitContent: (
        slice: import('../interfaces/editor').ContentSlice,
        options: Parameters<EditorStateSliceApi<V>['fitContent']>[1]
      ) => {
        if (options.root === MAIN_ROOT_KEY) {
          throw new Error('Omit root to use the primary document context.');
        }

        const scopedRoot = getCurrentChildrenRoot(editor);
        const root =
          options.root ??
          (scopedRoot === MAIN_ROOT_KEY ? undefined : scopedRoot);

        return getEditorSchema(editor).fitContent(
          ContentSlice.fromJSON<V>(slice),
          {
            parent: options.parent,
            ...(root === undefined ? {} : { root }),
          }
        ) as ReadonlyArray<DescendantIn<V>> | null;
      },
      get: getSlice,
    }) satisfies EditorStateSliceApi<V>;
    const selectionNodes = () =>
      getSelectionNodeEntries(editor, state, getCurrentSelection(editor));
    const selectionApi = Object.freeze(
      Object.assign(() => getPublicSelection(editor), {
        contains: (target: NodeTarget) => {
          const selection = getCurrentSelection(editor);

          return doesSelectionContain(
            state,
            selection,
            target,
            getSelectionRanges(
              editor,
              selection,
              getEditorDocumentValue(editor)
            )
          );
        },
        intersects: (target: NodeTarget) => {
          const selection = getCurrentSelection(editor);

          return doesSelectionIntersect(
            state,
            selection,
            target,
            getSelectionRanges(
              editor,
              selection,
              getEditorDocumentValue(editor)
            )
          );
        },
        isAcrossBlocks: (options?: EditorSelectionBlockOptions) =>
          isSelectionAcrossBlocks(state, getPublicSelection(editor), options),
        isAtBlockEnd: (options?: EditorSelectionBlockOptions) =>
          isSelectionAtBlockEnd(state, getPublicSelection(editor), options),
        isAtBlockStart: (options?: EditorSelectionBlockOptions) =>
          isSelectionAtBlockStart(state, getPublicSelection(editor), options),
        isCollapsed: () => {
          const selection = getPublicSelection(editor);

          return selection ? RangeApi.isCollapsed(selection) : false;
        },
        isExpanded: () => {
          const selection = getPublicSelection(editor);

          return selection ? RangeApi.isExpanded(selection) : false;
        },
        isValid: (value: unknown) =>
          isValidEditorSelection(
            editor,
            value,
            getEditorDocumentValue(editor),
            getCurrentChildrenRoot(editor)
          ),
        isWithinBlock: (options?: EditorSelectionBlockOptions) =>
          isSelectionWithinBlock(state, getPublicSelection(editor), options),
        nodeMode: () => {
          const selection = getCurrentSelection(editor);

          return SelectionApi.isNode(selection) ? selection.mode : null;
        },
        nodes: selectionNodes as EditorStateSelectionApi<
          SelectionValue,
          V
        >['nodes'],
        ranges: () =>
          getSelectionRanges(
            editor,
            getCurrentSelection(editor),
            getEditorDocumentValue(editor)
          ),
        value: () => getCurrentSelection(editor),
      }) satisfies EditorStateSelectionApi<SelectionValue, V>
    );
    const findNode = (
      options: EditorNodesReadOptions<PliteNode> = {}
    ): NodeEntry | undefined =>
      readAtOptionsTarget(editor, options, undefined, (routedOptions) => {
        const resolvedOptions = resolveNodeTargetOrSpanOptions(
          editor,
          routedOptions
        );

        if (resolvedOptions === null) return undefined;

        return withOptionsRootRead(
          editor,
          resolvedOptions,
          () => {
            if (!hasReadableNodeCollection(editor, resolvedOptions)) {
              return undefined;
            }
            const [entry] = getNodes(
              editor as unknown as Editor,
              resolvedOptions
            );

            return entry;
          },
          {
            selectionFallback: usesImplicitSelectionLocation(resolvedOptions),
          }
        );
      });
    const readBlock = ((
      options: {
        at?: NodeTarget;
        match?: NodeMatch<Element>;
        mode?: MaximizeMode;
        type?: NodeTypeSelector;
        voids?: boolean;
      } = {}
    ) =>
      readAtOptionsTarget(editor, options, undefined, (routedOptions) => {
        const resolvedOptions = resolveNodeTargetOptions(editor, routedOptions);

        if (resolvedOptions === null) return undefined;
        const nextOptions = resolvedOptions ?? {};
        const { at, match } = nextOptions;

        if (
          at &&
          !withLocationRootRead(editor, at, () => hasLocationPath(editor, at))
        ) {
          return undefined;
        }
        const exact = PathApi.isPath(at)
          ? readNodeEntry<PliteNode>(editor, at)
          : undefined;

        if (
          exact &&
          NodeApi.isElement(exact[0]) &&
          getEditorSchema(editor).isBlock(exact[0]) &&
          (match?.(exact[0], exact[1]) ?? true)
        ) {
          return exact as NodeEntry<any>;
        }
        const entry = getEditorRuntime(editor).above({
          ...nextOptions,
          match: (node, path) =>
            NodeApi.isElement(node) &&
            getEditorSchema(editor).isBlock(node) &&
            (match?.(node, path) ?? true),
        });

        return entry && NodeApi.isElement(entry[0])
          ? (entry as NodeEntry<any>)
          : undefined;
      })) as EditorStateNodesApi<V>['block'];
    const readBlocks = ((
      inputOptions: Parameters<EditorStateNodesApi<V>['blocks']>[0] = {}
    ) => {
      const target =
        inputOptions.at ?? getCurrentSelection(editor) ?? undefined;

      if (!target) return [];

      const match = normalizeCallerMatch(
        editor,
        inputOptions.type,
        inputOptions.match
      );
      const matchesBlock = (node: PliteNode, path: Path) =>
        NodeApi.isElement(node) &&
        getEditorSchema(editor).isBlock(node) &&
        (match?.(node, path) ?? true);

      if (SelectionApi.isNode(target)) {
        return withEditorRootChildren(
          editor,
          getNodeSelectionRoot(
            editor,
            target,
            inputOptions.at === undefined ? 'stored' : 'target'
          ),
          () => {
            const entries: Array<NodeEntry<Element>> = [];
            const seen = new Set<string>();
            const {
              at: _at,
              coverage,
              reverse: _reverse,
              ...queryOptions
            } = inputOptions;
            const full = coverage === 'full';

            for (const path of target.paths) {
              if (!NodeApi.has(editor, path)) continue;

              const selectedBlocks = (
                Array.from(
                  getNodes(editor as unknown as Editor, {
                    ...queryOptions,
                    at: path,
                    match: matchesBlock,
                    mode: full ? 'all' : (queryOptions.mode ?? 'lowest'),
                  })
                ) as Array<NodeEntry<Element>>
              ).filter(
                ([, blockPath]) =>
                  !full ||
                  PathApi.equals(path, blockPath) ||
                  PathApi.isAncestor(path, blockPath)
              );
              const fallbackBlock =
                selectedBlocks.length === 0 && !full
                  ? readBlock({ at: path, match: matchesBlock })
                  : undefined;
              const blocks =
                selectedBlocks.length > 0
                  ? selectedBlocks
                  : fallbackBlock
                    ? [fallbackBlock as NodeEntry<Element>]
                    : [];

              for (const block of blocks) {
                const key = block[1].join(',');

                if (!seen.has(key)) {
                  seen.add(key);
                  entries.push(block);
                }
              }
            }

            const read = full
              ? narrowCoveredBlocks(
                  entries.toSorted(([, a], [, b]) => PathApi.compare(a, b)),
                  queryOptions.mode
                )
              : entries;

            return Object.freeze(
              inputOptions.reverse ? read.toReversed() : read
            );
          }
        );
      }

      const { coverage, ...targetOptions } = inputOptions;

      return readAtOptionsTarget(
        editor,
        { ...targetOptions, at: target },
        Object.freeze([]) as ReadonlyArray<NodeEntry<Element>>,
        (routedOptions) => {
          const resolvedOptions = resolveNodeTargetOrSpanOptions(
            editor,
            routedOptions
          );

          if (resolvedOptions === null) return [];
          const queryOptions = resolvedOptions ?? {};
          const full = coverage === 'full';
          const { at } = queryOptions;
          const coveredPath = full && PathApi.isPath(at) ? at : null;
          const coveredRange =
            !full || !at || coveredPath || SelectionApi.isNode(at)
              ? null
              : LocationApi.isSpan(at)
                ? getRange(editor, at[0], at[1])
                : getRange(editor, at);

          if (coveredRange && RangeApi.isCollapsed(coveredRange)) return [];

          return withOptionsRootRead(editor, queryOptions, () => {
            if (!hasReadableNodeCollection(editor, queryOptions)) return [];

            const entries = Array.from(
              getNodes(editor as unknown as Editor, {
                ...queryOptions,
                match: matchesBlock,
                mode: full ? 'all' : (queryOptions.mode ?? 'lowest'),
                reverse: !full && queryOptions.reverse,
              })
            ) as Array<NodeEntry<Element>>;

            if (!full) return Object.freeze(entries);

            const schema = getEditorSchema(editor);
            const [rangeStart, rangeEnd] = coveredRange
              ? RangeApi.edges(coveredRange)
              : [];
            const covered = entries.filter(([block, path]) =>
              coveredPath
                ? PathApi.equals(coveredPath, path) ||
                  PathApi.isAncestor(coveredPath, path)
                : !rangeStart ||
                  !rangeEnd ||
                  rangeCoversBlock(schema, block, path, rangeStart, rangeEnd)
            );

            const read = narrowCoveredBlocks(covered, queryOptions.mode);

            return Object.freeze(
              queryOptions.reverse ? read.toReversed() : read
            );
          });
        }
      );
    }) as EditorStateNodesApi<V>['blocks'];
    function getStateNodeKey(node: Descendant): NodeKey;
    function getStateNodeKey(at: Location): NodeKey | null;
    function getStateNodeKey(target: Descendant | Location): NodeKey | null {
      const key = NodeApi.isDescendant(target)
        ? getEditorNodeKeyForNode(editor, target)
        : withLocationRootRead(editor, target, () => {
            const path = readNodePath(editor, target);

            return path ? getNodeKey(editor, path) : null;
          });

      if (key) noteKeyRead(editor, key);

      return key;
    }

    const coreState = {
      children: () =>
        (getEditorDocumentRoots(editor)[MAIN_ROOT_KEY] ??
          []) as unknown as ReturnType<EditorCoreStateView<V>['children']>,
      fragment: fragmentApi,
      getField: <TValue>(field: EditorStateField<TValue>) =>
        getStateFieldValue(editor, field),
      key: getStateNodeKey,
      lastCommit: () => getLastCommit(editor) as EditorCommit<V> | null,
      marks: marksApi,
      meta: () => getEditorDocumentValue(editor).meta,
      nodes: Object.freeze<EditorStateNodesApi<V>>({
        above: ((options = {}) =>
          readAtOptionsTarget(editor, options, undefined, (routedOptions) => {
            const resolvedOptions = resolveNodeTargetOptions(
              editor,
              routedOptions
            );

            if (resolvedOptions === null) return undefined;

            return getEditorRuntime(editor).above(resolvedOptions) as
              | [Ancestor, Path]
              | undefined;
          })) as EditorStateNodesApi<V>['above'],
        block: readBlock,
        blocks: readBlocks,
        byId: ((id: string) => {
          const holder = lookupElementId(editor, id);

          return holder && readElementEntry(editor, holder);
        }) as EditorStateNodesApi<V>['byId'],
        children(
          target: NodeTarget = []
        ): ReturnType<EditorStateNodesApi<V>['children']> {
          return readAtNodeTarget(
            editor,
            target,
            [] as ReturnType<EditorStateNodesApi<V>['children']>,
            (at) =>
              withLocationRootRead(editor, at, () =>
                readNodeChildren(editor, at)
              ) as ReturnType<EditorStateNodesApi<V>['children']>
          );
        },
        elementReadOnly: (options = {}) =>
          readAtOptionsTarget(editor, options, undefined, (routedOptions) => {
            const resolvedOptions = resolveNodeTargetOptions(
              editor,
              routedOptions
            );

            if (resolvedOptions === null) return undefined;

            return getEditorRuntime(editor).elementReadOnly(
              resolvedOptions
            ) as ReturnType<EditorStateNodesApi<V>['elementReadOnly']>;
          }),
        first: (target: NodeTarget) =>
          readAtNodeTarget(editor, target, undefined, (at) =>
            withLocationRootRead(editor, at, () => readNodeFirst(editor, at))
          ) as ReturnType<EditorStateNodesApi<V>['first']>,
        get: ((
          target: NodeTarget,
          options: EditorNodeGetOptions<PliteNode> = {}
        ) =>
          readAtNodeTarget(editor, target, undefined, (at) =>
            withLocationRootRead(editor, at, () => {
              const entry = readNodeEntry<PliteNode>(editor, at);
              const match = normalizeCallerMatch(
                editor,
                options.type,
                options.match
              );

              if (!entry) return undefined;

              return !match || match(entry[0], entry[1]) ? entry : undefined;
            })
          )) as EditorStateNodesApi<V>['get'],
        isContent: (node: import('../interfaces/node').Node) =>
          isEditorContent(editor, node),
        isSelectable: (element: import('../interfaces/node').Node) =>
          isEditorNodeSelectable(editor, element),
        isEmpty: (element: import('../interfaces/element').Element) =>
          (({ element: innerElement5 }) =>
            getEditorRuntime(editor).isEmpty(innerElement5))({
            element,
          }),
        last: (target: NodeTarget, options = {}) =>
          readAtNodeTarget(editor, target, undefined, (at) =>
            getEditorRuntime(editor).last(at, options)
          ) as ReturnType<EditorStateNodesApi<V>['last']>,
        leaf: (target: NodeTarget, options: EditorLeafOptions = {}) =>
          readAtNodeTarget(editor, target, undefined, (at) =>
            withLocationRootRead(editor, at, () =>
              readNodeLeaf(editor, at, options)
            )
          ) as ReturnType<EditorStateNodesApi<V>['leaf']>,
        levels: <T extends PliteNode>(options = {}) =>
          readAtOptionsTargetGenerator(editor, options, (routedOptions) => {
            const resolvedOptions = resolveNodeTargetOptions(
              editor,
              routedOptions
            );

            if (resolvedOptions === null) return [];

            return hasReadableNodeCollection(editor, resolvedOptions)
              ? getEditorRuntime(editor).levels(resolvedOptions)
              : [];
          }) as Generator<[T, Path], void, undefined>,
        path: (target: NodeTarget, options: EditorPathOptions = {}) => {
          // A Path has no root discriminator. Keep this lookup scoped to the
          // current editor/view root; use a root view for a named-root path.
          const id = elementIdOf(target);
          const holder = id === undefined ? null : lookupElementId(editor, id);
          const at =
            id === undefined
              ? resolveNodeTargetLocation(editor, target as TextTarget)
              : holder?.root === getCurrentChildrenRoot(editor)
                ? holder.path
                : undefined;

          if (!at) return undefined;

          return withLocationRootRead(editor, at, () =>
            readNodePath(editor, at, options)
          );
        },
        entries: <T extends PliteNode>(options = {}) =>
          readAtOptionsTargetGenerator(editor, options, (routedOptions) => {
            const resolvedOptions = resolveNodeTargetOrSpanOptions(
              editor,
              routedOptions
            );

            if (resolvedOptions === null) return [];

            return withOptionsRootGenerator(
              editor,
              resolvedOptions,
              () =>
                hasReadableNodeCollection(editor, resolvedOptions)
                  ? getNodes(editor as unknown as Editor, resolvedOptions)
                  : [],
              {
                selectionFallback:
                  usesImplicitSelectionLocation(resolvedOptions),
              }
            );
          }) as Generator<[T, Path], void, undefined>,
        find: findNode as EditorStateNodesApi<V>['find'],
        some: (options = {}) => findNode(options) !== undefined,
        toArray: createNodesToArray(editor),
        next: ((options = {}) =>
          readAtOptionsTarget(editor, options, undefined, (routedOptions) => {
            const resolvedOptions = resolveNodeTargetOptions(
              editor,
              routedOptions
            );

            if (resolvedOptions === null) return undefined;

            return (
              hasReadableNodeCollection(editor, resolvedOptions)
                ? getEditorRuntime(editor).next(resolvedOptions)
                : undefined
            ) as [PliteNode, Path] | undefined;
          })) as EditorStateNodesApi<V>['next'],
        previous: ((options = {}) =>
          readAtOptionsTarget(editor, options, undefined, (routedOptions) => {
            const resolvedOptions = resolveNodeTargetOptions(
              editor,
              routedOptions
            );

            if (resolvedOptions === null) return undefined;

            return (
              hasReadableNodeCollection(editor, resolvedOptions)
                ? getEditorRuntime(editor).previous(resolvedOptions)
                : undefined
            ) as [PliteNode, Path] | undefined;
          })) as EditorStateNodesApi<V>['previous'],
        parent: ((target: NodeTarget, options: EditorParentOptions = {}) =>
          readAtNodeTarget(editor, target, undefined, (at) =>
            withLocationRootRead(editor, at, () => {
              const entry = readNodeParent(editor, at, options);
              const match = normalizeCallerMatch(
                editor,
                options.type,
                options.match
              );

              if (!entry) return undefined;

              return !match || match(entry[0], entry[1]) ? entry : undefined;
            })
          )) as EditorStateNodesApi<V>['parent'],
        revision: (id: string) =>
          readStoredElementRevision(editor, id, getCurrentChildrenRoot(editor)),
        void: (options = {}) =>
          readAtOptionsTarget(editor, options, undefined, (routedOptions) => {
            const resolvedOptions = resolveNodeTargetOptions(
              editor,
              routedOptions
            );

            if (resolvedOptions === null) return undefined;

            return getEditorRuntime(editor).void(resolvedOptions) as ReturnType<
              EditorStateNodesApi<V>['void']
            >;
          }),
      }),
      points: Object.freeze({
        after: (target: NodeTarget, options = {}) =>
          readAtNodeTarget(editor, target, undefined, (at) =>
            readAdjacentPoint(editor, at, 'after', options)
          ),
        before: (target: NodeTarget, options = {}) =>
          readAtNodeTarget(editor, target, undefined, (at) =>
            readAdjacentPoint(editor, at, 'before', options)
          ),
        end: (target: NodeTarget) =>
          readAtNodeTarget(editor, target, undefined, (at) =>
            readPointEdge(editor, at, 'end')
          ),
        get: (target: NodeTarget, options: EditorPointOptions = {}) =>
          readAtNodeTarget(editor, target, undefined, (at) =>
            readPoint(editor, at, options)
          ),
        isEdge: (point, target) =>
          readAtNodeTarget(editor, target, false, (at, root) => {
            assertInTargetRoot(root, point);

            return (
              hasLocationPath(editor, at) &&
              getEditorRuntime(editor).isEdge(point, at)
            );
          }),
        isEnd: (point, target) =>
          readAtNodeTarget(editor, target, false, (at, root) => {
            assertInTargetRoot(root, point);

            return (
              hasLocationPath(editor, at) &&
              getEditorRuntime(editor).isEnd(point, at)
            );
          }),
        isStart: (point, target) =>
          readAtNodeTarget(editor, target, false, (at, root) => {
            assertInTargetRoot(root, point);

            return (
              hasLocationPath(editor, at) &&
              getEditorRuntime(editor).isStart(point, at)
            );
          }),
        isWordEnd: (point) => {
          const after = state.points.after(point);

          if (!after) return true;

          const range = state.ranges.get(point, after);

          return (
            !!range && WHITESPACE_OR_END_REGEX.test(state.text.string(range))
          );
        },
        positions: (options = {}) =>
          readAtOptionsTargetGenerator(editor, options, (routedOptions) => {
            const resolvedOptions = resolveNodeTargetOptions(
              editor,
              routedOptions
            );

            return resolvedOptions !== null &&
              hasReadableNodeCollection(editor, resolvedOptions)
              ? getEditorRuntime(editor).positions(resolvedOptions)
              : [];
          }),
        start: (target: NodeTarget) =>
          readAtNodeTarget(editor, target, undefined, (at) =>
            readPointEdge(editor, at, 'start')
          ),
      }),
      ranges: Object.freeze({
        edges: (target: NodeTarget) =>
          readAtNodeTarget(editor, target, undefined, (at) =>
            readRangeEdges(editor, at)
          ),
        fromEntries: (entries) =>
          (({ entries: innerEntries }) =>
            readRangeFromEntries(editor, innerEntries))({ entries }),
        get: (target: NodeTarget, to?: Location) =>
          readAtNodeTarget(editor, target, undefined, (at, root) => {
            assertInTargetRoot(root, to);

            return readRange(editor, at, to);
          }),
        isEmpty: (range) =>
          withLocationRootRead(editor, range, () => {
            const source = getChildrenSource(editor);
            const index =
              source instanceof DocumentIndex
                ? source
                : DocumentIndex.fromValue(source);
            const from = index.positionAt(range.anchor);
            const to = index.positionAt(range.focus);

            return !coversContent(
              index,
              Math.min(from, to),
              Math.max(from, to),
              getEditorSchema(editor)
            );
          }),
        project: (range) =>
          (({ range: innerRange }) =>
            getEditorRuntime(editor).projectRange(innerRange))({
            range,
          }),
        unhang: (range, options = {}) =>
          (({ options: innerOptions10, range: innerRange2 }) =>
            getEditorRuntime(editor).unhangRange(innerRange2, innerOptions10))({
            options,
            range,
          }),
      }),
      revision: () => readStoredDocumentRevision(editor),
      root: (root: RootKey) => {
        if (root === MAIN_ROOT_KEY) {
          throw new Error(
            'editor.read.root("main") is invalid. Use editor.read.children().'
          );
        }
        assertDocumentRootKey(root);

        return (readNamedRootChildren(getEditorDocumentRoots(editor), root) ??
          []) as ReturnType<EditorCoreStateView<V>['root']>;
      },
      roots: () => readRootEntries(editor),
      runtime: Object.freeze({
        snapshot: () => getSnapshot(editor) as EditorSnapshot<V>,
      }),
      schema: getEditorSchema(editor),
      selection: selectionApi,
      slice: sliceApi,
      text: Object.freeze({
        string: (target?: NodeSelection | NodeTarget, options = {}) => {
          const resolvedTarget = target ?? getCurrentSelection(editor);

          if (!resolvedTarget) return '';
          if (SelectionApi.isNode(resolvedTarget)) {
            return withEditorRootChildren(
              editor,
              getNodeSelectionRoot(
                editor,
                resolvedTarget,
                target === undefined ? 'stored' : 'target'
              ),
              () =>
                resolvedTarget.paths
                  .filter((path) => NodeApi.has(editor, path))
                  .map((path) => getEditorRuntime(editor).string(path, options))
                  .join('')
            );
          }
          return readAtNodeTarget(editor, resolvedTarget, '', (at) =>
            withLocationRootRead(editor, at, () =>
              hasLocationPath(editor, at)
                ? getEditorRuntime(editor).string(at, options)
                : ''
            )
          );
        },
      }),
      unique: Object.freeze({
        holder: (property: string, value: unknown) =>
          readUniqueHolder(editor, property, value),
      }),
      persisted: (options?: Readonly<{ selection?: boolean }>) => {
        const document = withEditorDocumentProjection(editor, undefined, () =>
          getEditorDocumentValue(editor)
        ) as unknown as ReturnType<EditorCoreStateView<V>['value']>;
        const schema = getEditorSchema(editor).identity();

        if (!options?.selection) {
          return Object.freeze({ document, schema });
        }

        const selection = withEditorDocumentProjection(editor, undefined, () =>
          withEditorViewSelectionRead(editor, undefined, () => {
            const current = getCurrentSelection(editor);

            if (!current) return null;

            const root = getCurrentSelectionRoot(editor);

            if (root === MAIN_ROOT_KEY) return current;
            if (SelectionApi.isNode(current)) {
              return SelectionApi.nodes(current.paths, {
                anchorPath: current.anchorPath,
                focusPath: current.focusPath,
                mode: current.mode,
                root,
              });
            }

            return {
              ...current,
              anchor: { ...current.anchor, root },
              focus: { ...current.focus, root },
            };
          })
        );

        return Object.freeze({ document, schema, selection });
      },
      value: () =>
        withEditorDocumentProjection(editor, undefined, () =>
          getEditorDocumentValue(editor)
        ) as unknown as ReturnType<EditorCoreStateView<V>['value']>,
      view: Object.freeze({
        isComposing: () => EDITOR_COMPOSING.get(editor) ?? false,
        isFocused: () => EDITOR_FOCUSED.get(editor) ?? false,
        isReadOnly: () => EDITOR_READ_ONLY.get(editor) ?? false,
        isViewing: () => EDITOR_READ_ONLY.get(editor) ?? false,
        root: () => undefined,
      }),
    } satisfies EditorCoreStateView<V>;

    const stateRecord = coreState as unknown as Record<string, unknown>;

    stateRecord.transaction = Object.assign(
      (fn: (transaction: EditorTransactionSpecBuilder<V, TPlugins>) => void) =>
        createTransactionSpec(editor, fn),
      {
        extend: (
          base: TransactionSpec,
          fn: (transaction: EditorTransactionSpecBuilder<V, TPlugins>) => void
        ) => extendTransactionSpec(editor, base, fn),
      }
    );

    STATE_VIEW_TRANSFORMS.get(owner)?.(stateRecord);

    for (const [groupName, registration] of registry.stateGroups) {
      const factoryState = createReadFactoryState(stateRecord);

      try {
        stateRecord[groupName] = freezeReadMethodTree(
          groupName,
          registration.factory(factoryState.state as never, editor)
        );
      } finally {
        factoryState.finish();
      }
    }

    state = Object.freeze(stateRecord) as EditorStateView<V, TPlugins>;
    STATE_VIEW_OWNERS.set(state, owner);
    STATE_VIEW_CACHE.set(editor, {
      registry,
      transformGeneration,
      view: state as unknown as EditorStateView,
    });

    return state;
  } finally {
    CONSTRUCTING_STATE_VIEWS.delete(editor);
  }
};

/**
 * Read the full state view without suspending an active draft.
 *
 * @internal
 */
export const getEditorStateView = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>
): EditorStateView<V, TPlugins> => getStateView(editor);

export const createEditorViewReadState = <T extends object>(
  editor: Editor,
  core: T,
  presentation: ViewPresentation
): T => {
  const state = { ...core } as Record<string, unknown>;
  setStatePresentation(state, presentation);
  for (const [name, registration] of getPluginRegistry(editor).stateGroups) {
    const factoryState = createReadFactoryState(state);
    setStatePresentation(factoryState.state, presentation);
    try {
      state[name] = freezeReadMethodTree(
        name,
        registration.factory(factoryState.state as never, editor)
      );
    } finally {
      factoryState.finish();
    }
  }
  return Object.freeze(state) as T;
};

const createTransactionPluginSelector = (
  registry: PluginRegistry,
  groups: Record<string, unknown>,
  directPluginGroup: unknown
) => {
  const pluginPortal = (plugin: PluginReference | string) => {
    const name = typeof plugin === 'string' ? plugin : plugin.name;
    const installed =
      typeof plugin === 'string'
        ? registry.plugins.get(plugin)
        : registry.pluginsByDescriptor.get(plugin);

    if (!installed) {
      throw new Error(
        `Editor plugin "${name}" is not installed on this editor.`
      );
    }
    const group =
      installed.name === 'plugin' ? directPluginGroup : groups[installed.name];

    if (group === undefined) {
      throw new Error(
        `Editor plugin "${installed.name}" does not expose transaction methods.`
      );
    }

    return group;
  };

  const pluginSelector =
    (typeof directPluginGroup === 'object' && directPluginGroup !== null) ||
    typeof directPluginGroup === 'function'
      ? new Proxy(pluginPortal, {
          get(target, property, receiver) {
            if (
              property === PLUGIN_UPDATE_METHOD ||
              Reflect.has(directPluginGroup, property)
            ) {
              return Reflect.get(
                directPluginGroup,
                property,
                directPluginGroup
              );
            }

            return Reflect.get(target, property, receiver);
          },
          getOwnPropertyDescriptor(target, property) {
            const descriptor = Reflect.getOwnPropertyDescriptor(
              directPluginGroup,
              property
            );

            return descriptor
              ? { ...descriptor, configurable: true }
              : Reflect.getOwnPropertyDescriptor(target, property);
          },
        })
      : pluginPortal;

  copyTxMethodMarkers(directPluginGroup, pluginSelector);
  return pluginSelector;
};

export const createEditorViewTransactionState = <T extends object>(
  editor: Editor,
  core: T,
  presentation: ViewPresentation,
  projectContext: (
    context: EditorUpdateContext<Editor>
  ) => EditorUpdateContext<Editor>
): T => {
  const owner = getEditorRuntimeOwner(editor);
  const scope = getTransactionSpecContext(owner);
  if (!scope) {
    throw new Error('An editor view transaction requires an active draft.');
  }
  const state = {
    ...createEditorViewReadState(editor, core, presentation),
  } as Record<string, unknown>;
  setStatePresentation(state, presentation);
  const registry = getPluginRegistry(editor);
  if (!registry.stateGroups.has('plugin')) delete state.plugin;
  const assertActive = () =>
    assertActiveTransaction(owner, scope.snapshot.token);
  const context = projectContext(getUpdateContext(owner));
  for (const [name] of registry.stateGroups) {
    if (!registry.txGroups.has(name)) {
      state[name] = guardTransactionValue(
        state[name],
        assertActive,
        new WeakMap()
      );
    }
  }
  for (const [name, registration] of registry.txGroups) {
    const update = registration.factory(state as never, editor, context);
    assertUpdateMethodTreeProtocolKeys(name, update);
    const { group, origin } = mergeTransactionGroup(state[name], update);
    state[name] = guardTransactionValue(
      scope.kind === 'spec' ? getSpecSafeTransactionGroup(group) : group,
      assertActive,
      new WeakMap(),
      origin,
      {
        editor,
        transaction: state as EditorUpdateTransaction,
        group: name,
        path: [],
      }
    );
  }
  state.plugin = createTransactionPluginSelector(registry, state, state.plugin);
  return Object.freeze(state) as T;
};

const getUpdateContext = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>
): EditorUpdateContext<Editor<V, TPlugins>> => {
  const transactionSnapshot = getTransactionSnapshot(editor);
  const transactionRoot = getCurrentChildrenRoot(editor);

  return Object.freeze({
    afterCommit(handler) {
      const snapshot = getTransactionSnapshot(editor);

      if (!snapshot || snapshot !== transactionSnapshot) {
        throw new Error(
          'afterCommit can only be registered during editor.update'
        );
      }

      snapshot.afterCommitHandlers.push({
        handler: handler as EditorCommitHandler<Editor>,
        kind: 'commit',
        root: transactionRoot,
      });
    },
  });
};

const assertActiveTransaction = (editor: Editor, token: TransactionToken) => {
  if (PREPARING_COMMIT.has(getEditorRuntimeOwner(editor))) {
    throw new Error('Cannot write through a finalized editor transaction.');
  }
  if (
    !token.active ||
    getTransactionSnapshot(editor)?.token !== token ||
    !isInTransaction(editor)
  ) {
    throw new Error('editor transaction is no longer active');
  }
};

const mergeTransactionGroup = (read: unknown, update: unknown) => {
  if (
    typeof read !== 'object' ||
    read === null ||
    typeof update !== 'object' ||
    update === null
  ) {
    return { group: update, origin: update };
  }

  const origin = { ...update };

  return { group: { ...read, ...origin }, origin };
};

const LAZY_UPDATE_GROUP_VIEWS = new WeakSet<object>();

/** @internal */
export const hasLazyUpdateGroups = (view: object) =>
  LAZY_UPDATE_GROUP_VIEWS.has(view);

const defineLazyUpdateGroup = (
  record: Record<string, unknown>,
  name: string,
  build: (read: unknown) => unknown
) => {
  const read = record[name];
  let group: unknown;
  let state: 'building' | 'built' | 'unbuilt' = 'unbuilt';

  Object.defineProperty(record, name, {
    enumerable: true,
    get: () => {
      if (state === 'built') return group;
      if (state === 'building') return read;
      state = 'building';
      try {
        group = build(read);
        state = 'built';
      } catch (error) {
        state = 'unbuilt';
        throw error;
      }

      return group;
    },
  });
};

const guardTransactionValue = (
  value: unknown,
  assertActive: () => void,
  cache: WeakMap<object, Map<unknown, object>>,
  updateValue?: unknown,
  dispatch?: {
    editor: Editor;
    transaction: object & { view: { root: () => string | undefined } };
    group: string;
    path: readonly PropertyKey[];
    transactionOnly?: boolean;
  }
): unknown => {
  if (
    (typeof value !== 'object' || value === null) &&
    typeof value !== 'function'
  ) {
    return value;
  }

  const objectValue = value;
  const pathBound = dispatch !== undefined && updateValue !== undefined;
  const existing = pathBound
    ? undefined
    : cache.get(objectValue)?.get(updateValue);

  if (existing) {
    return existing;
  }

  const members = new Map<PropertyKey, readonly [unknown, unknown]>();
  const guardMember = (property: PropertyKey, member: unknown) => {
    const known = members.get(property);
    if (known && known[0] === member) return known[1];
    const updateDescriptor =
      updateValue !== null &&
      (typeof updateValue === 'object' || typeof updateValue === 'function')
        ? Object.getOwnPropertyDescriptor(updateValue, property)
        : undefined;

    const guardedMember = guardTransactionValue(
      member,
      assertActive,
      cache,
      updateDescriptor && 'value' in updateDescriptor
        ? updateDescriptor.value
        : undefined,
      dispatch && {
        ...dispatch,
        path: [...dispatch.path, property],
        transactionOnly:
          dispatch.transactionOnly || isTxOnlyMethod(objectValue),
      }
    );
    members.set(property, [member, guardedMember]);
    return guardedMember;
  };
  const proxyTarget =
    typeof objectValue === 'function' ? () => {} : Object.create(null);
  const guarded = new Proxy(proxyTarget, {
    apply(_target, thisArg, args) {
      assertActive();

      const method = objectValue as (...args: unknown[]) => unknown;
      const result =
        typeof updateValue === 'function' && dispatch
          ? dispatchPluginUpdate(
              dispatch.editor,
              dispatch.transaction,
              dispatch.group,
              dispatch.path,
              method,
              thisArg,
              args,
              dispatch.transactionOnly
            )
          : Reflect.apply(method, thisArg, args);

      if (typeof updateValue === 'function') {
        assertSynchronousTransactionAuthorResult(result);
      }

      return result;
    },
    get(_target, property) {
      if (
        property === PLUGIN_UPDATE_METHOD &&
        typeof updateValue === 'function'
      ) {
        return objectValue;
      }
      if (property === PLUGIN_UPDATE_ORIGIN) {
        return typeof updateValue === 'function';
      }

      const descriptor = Object.getOwnPropertyDescriptor(objectValue, property);

      if (!descriptor || !('value' in descriptor)) return undefined;

      return guardMember(property, descriptor.value);
    },
    getOwnPropertyDescriptor(target, property) {
      const targetDescriptor = Object.getOwnPropertyDescriptor(
        target,
        property
      );

      if (targetDescriptor && !targetDescriptor.configurable) {
        return targetDescriptor;
      }
      const descriptor = Object.getOwnPropertyDescriptor(objectValue, property);

      if (!descriptor || !('value' in descriptor)) return undefined;

      return {
        configurable: true,
        enumerable: descriptor.enumerable,
        value: guardMember(property, descriptor.value),
        writable: false,
      };
    },
    has(_target, property) {
      return Object.hasOwn(objectValue, property);
    },
  });

  if (!pathBound) {
    let variants = cache.get(objectValue);

    if (!variants) {
      variants = new Map();
      cache.set(objectValue, variants);
    }
    variants.set(updateValue, guarded);
  }
  copyTxMethodMarkers(objectValue, guarded);

  return guarded;
};

const getSpecSafeTransactionGroup = (value: unknown): unknown => {
  if (typeof value !== 'object' || value === null) return value;

  return Object.freeze(
    Object.fromEntries(
      Object.entries(value).filter(([, member]) => !isTxOnlyMethod(member))
    )
  );
};

export const getUpdateView = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>
): EditorUpdateTransaction<V, TPlugins> => {
  const transactionSnapshot = getTransactionSnapshot(editor);

  if (!transactionSnapshot) {
    throw new Error('editor transaction is no longer active');
  }

  const { token } = transactionSnapshot;
  const specContext = getTransactionSpecContext(editor);
  const existing = specContext?.updateView;

  if (existing?.token === token) {
    return existing.view as unknown as EditorUpdateTransaction<V, TPlugins>;
  }

  const assertActive = () => {
    assertActiveTransaction(editor, token);
  };
  const runActive = <T>(fn: () => T): T => {
    assertActive();

    return fn();
  };
  const state = getStateView(editor);
  const runMutation = <T>(
    options: { at?: Location } | undefined,
    fn: () => T
  ) => {
    assertActive();

    return runWithMutationRoot(editor, getMutationRoot(editor, options), fn);
  };
  const runTargetMutation = <TOptions extends NodeTargetOptions, TResult>(
    options: TOptions | undefined,
    fn: (options: ResolvedNodeTargetOptions<TOptions> | undefined) => TResult
  ): TResult | undefined => {
    assertActive();

    return runAtOptionsTarget(editor, options, undefined, fn, undefined);
  };
  type NodeMutationTargetOptions = {
    at?: NodeSelection | NodeTarget;
  };
  type ResolvedNodeMutationTargetOptions<
    TOptions extends NodeMutationTargetOptions,
  > = Omit<NormalizedNodeMatchOptions<TOptions>, 'at'> & {
    at?: Location | NodeSelection;
  };
  const runNodeTargetMutation = <
    TOptions extends NodeMutationTargetOptions,
    TResult,
  >(
    options: TOptions | undefined,
    fn: (
      options: ResolvedNodeMutationTargetOptions<TOptions> | undefined
    ) => TResult
  ): TResult | undefined => {
    const currentSelection =
      options?.at === undefined ? getCurrentSelection(editor) : null;
    const nodeSelection = SelectionApi.isNode(options?.at)
      ? options.at
      : SelectionApi.isNode(currentSelection)
        ? currentSelection
        : null;

    if (!nodeSelection) {
      return runTargetMutation(
        options as (TOptions & NodeTargetOptions) | undefined,
        (resolvedOptions) =>
          fn(
            resolvedOptions as
              | ResolvedNodeMutationTargetOptions<TOptions>
              | undefined
          )
      );
    }

    assertActive();

    return runWithMutationRoot(
      editor,
      getNodeSelectionRoot(
        editor,
        nodeSelection,
        options?.at === undefined ? 'stored' : 'target'
      ),
      () =>
        fn(
          normalizeNodeMatchOption(editor, {
            ...options,
            at: nodeSelection,
          } as TOptions) as ResolvedNodeMutationTargetOptions<TOptions>
        )
    );
  };
  const runSelectionMutation = <T>(fn: () => T) => {
    assertActive();

    return runWithMutationRoot(editor, getMutationRoot(editor), fn);
  };
  const runSelectionWrite = <T>(fn: () => T) =>
    runSelectionMutation(() => placeSelection(editor, fn));
  const runLocationMutation = <T>(location: Location, fn: () => T) => {
    assertActive();

    return runWithMutationRoot(
      editor,
      getLocationMutationRoot(editor, location),
      fn
    );
  };
  const writeBlockProps = (
    path: Path,
    props: Readonly<Record<string, unknown>>,
    unset: readonly string[],
    voids?: boolean
  ) => {
    if (unset.length > 0) unsetNodes(editor, unset, { at: path, voids });
    setNodes(editor, props as never, { at: path, voids });
  };
  const canApplyBlockProps = (
    path: Path,
    root: string,
    props: Readonly<Record<string, unknown>>,
    unset: readonly string[] = []
  ) => {
    const entry = state.nodes.get(path);

    if (!entry || !ElementApi.isElement(entry[0])) return false;

    const candidate: Record<string, unknown> = { ...entry[0], ...props };

    for (const key of unset) {
      if (!NON_SETTABLE_NODE_PROPERTIES.has(key)) delete candidate[key];
    }

    const parent = state.nodes.parent(path)?.[0];

    return getEditorSchema(editor).canContainAt(
      ElementApi.isElement(parent) ? parent : null,
      candidate as Element,
      path.at(-1) ?? 0,
      root
    );
  };
  const applyBlockPatches = (
    patches: ReadonlyArray<{
      path: Path;
      props: Readonly<Record<string, unknown>>;
      unset: readonly string[];
    }>,
    root: string,
    voids?: boolean
  ) => {
    if (
      !patches.every(({ path, props, unset }) =>
        canApplyBlockProps(path, root, props, unset)
      )
    ) {
      return false;
    }
    for (const { path, props, unset } of patches) {
      writeBlockProps(path, props, unset, voids);
    }
    return true;
  };
  /**
   * Each block's patch that converts it to its slot's default, or `null` when
   * any block has no default it can become. `keys` other than `type` and
   * `children` are dropped before the type change keeps properties, so the
   * default supplies them, and unset when the default does not.
   */
  const prepareBlockResets = (
    paths: readonly Path[],
    root: string,
    keys: readonly string[]
  ) => {
    const schema = getEditorSchema(editor);
    const patches = paths.map((path) => {
      const entry = state.nodes.get(path);

      if (!entry || !ElementApi.isElement(entry[0])) return null;
      const element = {
        ...Object.fromEntries(
          Object.entries(entry[0]).filter(([key]) => !keys.includes(key))
        ),
        children: entry[0].children,
        type: entry[0].type,
      };
      const props = schema.elementPropertiesForResetAt(element, path, root);

      return (
        props && {
          path,
          props,
          unset: keys.filter(
            (key) => key !== 'type' && !Object.hasOwn(props, key)
          ),
        }
      );
    });

    return patches.every(
      (patch): patch is NonNullable<typeof patch> => patch !== null
    )
      ? patches
      : null;
  };
  const exitBlock: EditorTransactionBreakApi['exit'] = (options) =>
    runSelectionMutation(() => exitBreak(editor, options));
  const resetBlocks: EditorTransactionBlocksApi<V>['reset'] = (options) =>
    runNodeTargetMutation(options, (resolvedOptions) => {
      const root = getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY;
      const keys =
        options?.unset === undefined
          ? []
          : [
              normalizeNodeUnsetInput(
                options.unset,
                (property) => state.schema.property(property)?.key
              ),
            ].flat();
      const patches = prepareBlockResets(
        state.nodes.blocks(resolvedOptions).map(([, path]) => path),
        root,
        keys
      );

      return !!patches && applyBlockPatches(patches, root);
    }) ?? false;
  const toggleBlock = defineSemanticUpdateMethod<
    EditorTransactionBlocksApi<V>['toggle']
  >(
    (props, { at: explicitAt, voids, wrap } = {}) => {
      assertActive();
      const at = explicitAt ?? getCurrentSelection(editor) ?? undefined;
      if (!at) return false;
      return runInTargetRoot(
        editor,
        at,
        (selection) =>
          getNodeSelectionRoot(
            editor,
            selection,
            explicitAt === undefined ? 'stored' : 'target'
          ),
        (routedTarget, targetRoot) => {
          const root = targetRoot ?? MAIN_ROOT_KEY;
          const selectedBlockPaths = state.nodes
            .blocks({ at: routedTarget, voids })
            .map(([, path]) => path);

          if (selectedBlockPaths.length === 0) return false;

          const propsMatch = (node: PliteNode) =>
            NodeApi.isElement(node) && ElementApi.matches(node, props);
          const isActive = wrap
            ? selectedBlockPaths.some((path) =>
                state.nodes.some({ at: path, match: propsMatch, voids })
              )
            : selectedBlockPaths.some((path) => {
                const entry = state.nodes.get(path);

                return !!entry && propsMatch(entry[0]);
              });

          if (!wrap) {
            const before = getActiveDocumentChangeBuilder(editor).change;
            const patches = isActive
              ? prepareBlockResets(selectedBlockPaths, root, Object.keys(props))
              : selectedBlockPaths.map((path) => ({
                  path,
                  props,
                  unset: [],
                }));
            const applied =
              !!patches && applyBlockPatches(patches, root, voids);

            return (
              applied &&
              getActiveDocumentChangeBuilder(editor).change !== before
            );
          }

          const before = getActiveDocumentChangeBuilder(editor).change;

          if (isActive) {
            for (const path of selectedBlockPaths.toReversed()) {
              if (state.nodes.some({ at: path, match: propsMatch, voids })) {
                unwrapNodes(editor, { at: path, match: propsMatch, voids });
              }
            }

            return getActiveDocumentChangeBuilder(editor).change !== before;
          }

          const runs: Array<[Path, ...Path[]]> = [];

          for (const path of selectedBlockPaths.toSorted(PathApi.compare)) {
            const run = runs.at(-1);
            const last = run?.at(-1);

            if (run && last && PathApi.equals(PathApi.next(last), path)) {
              run.push(path);
            } else {
              runs.push([path]);
            }
          }

          const schema = getEditorSchema(editor);
          const allowed = runs.every((run) => {
            const children = run.map((path) => state.nodes.get(path)?.[0]);

            if (!children.every((node) => ElementApi.isElement(node))) {
              return false;
            }

            const [first] = run;
            const parent = state.nodes.parent(first)?.[0];

            return schema.canWrapChildren(
              ElementApi.isElement(parent) ? parent : null,
              { ...props, children },
              first.at(-1) ?? 0,
              root
            );
          });

          if (!allowed) return false;

          for (const run of runs.toReversed()) {
            wrapNodes(editor, { ...props, children: [] } as ElementIn<V>, {
              at: PathApi.parent(run[0]),
              match: (_node, path) =>
                run.some((member) => PathApi.equals(member, path)),
              voids,
            });
          }

          return getActiveDocumentChangeBuilder(editor).change !== before;
        },
        false
      );
    },
    (command, [props, options]) =>
      command(editorCommands.toggleBlock, { options, props })
  );
  let txRecord!: EditorUpdateTransaction<V, TPlugins>;
  const duplicateNodes = (
    entries: ReadonlyArray<NodeEntry<ElementOrTextIn<V>>>,
    options: NodeDuplicateOptions = {},
    redirectLanding = false
  ) => {
    if (entries.length === 0) return;

    const root = getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY;
    const lastEntry = getDefined(entries.at(-1));
    let insertPath = PathApi.next(lastEntry[1]);
    const lastKey =
      redirectLanding && NodeApi.isElement(lastEntry[0])
        ? state.key(lastEntry[1])
        : null;

    if (lastKey) {
      const defaultEdge = { edge: 'after' as const, key: lastKey };
      const placement = getTransactionSpecContext(editor)?.placement;
      const landingRoot = root === MAIN_ROOT_KEY ? undefined : root;
      const editorPresentation = getViewPresentation(editor);
      const activePresentation =
        placement && placement !== 'base' ? placement : editorPresentation;
      const resolvedEdge = readLanding(
        editor,
        {
          edge: 'after',
          from: editor,
          intent: 'copy',
          payload: {
            kind: 'nodes',
            nodes: entries.map(([node]) => node),
            parentKeys: entries.map(([, path]) =>
              path.length > 1 ? state.key(PathApi.parent(path)) : null
            ),
          },
          relation: 'document',
          target: lastEntry as NodeEntry<Element>,
        },
        defaultEdge,
        landingRoot === editor.read.view.root() &&
          activePresentation === editorPresentation
          ? editor
          : () =>
              createEditorViewRuntime(
                editor,
                landingRoot === undefined ? {} : { root: landingRoot },
                activePresentation
              )
      );
      const landedTarget =
        resolvedEdge.key !== lastKey || resolvedEdge.edge !== 'after'
          ? state.nodes.get(resolvedEdge.key)
          : undefined;

      if (landedTarget) {
        insertPath =
          resolvedEdge.edge === 'before'
            ? landedTarget[1]
            : PathApi.next(landedTarget[1]);
      }
    }
    const roots: Record<string, readonly Descendant[]> = {};
    const visited = new Set<string>();
    const document = getActiveDocumentChangeBuilder(editor)
      .value as EditorDocumentValue;
    const collect = (nodes: readonly Descendant[]) => {
      for (const node of nodes) {
        if (!NodeApi.isElement(node)) continue;

        for (const { root: ownedRoot } of getEditorSchema(
          editor
        ).getElementOwnedRoots(node)) {
          if (visited.has(ownedRoot)) continue;
          const children = readNamedRootChildren(document.roots, ownedRoot);

          if (!children) continue;
          visited.add(ownedRoot);
          roots[ownedRoot] = children;
          collect(children);
        }
        collect(node.children);
      }
    };
    const schema = getEditorSchema(editor);
    const source = entries.map(([node, path]) =>
      schema.carryNodeAt(node, path, root)
    );

    collect(source);
    for (const [name, children] of Object.entries(roots)) {
      roots[name] = schema.carryChildren(children, name);
    }
    const scope = root === MAIN_ROOT_KEY ? {} : { root };
    const exported = projectEditorExportSlice(
      editor,
      ContentSlice.fromJSON({
        content: source,
        openEnd: 0,
        openStart: 0,
        ...(Object.keys(roots).length > 0 ? { roots } : {}),
      }),
      {
        at: SelectionApi.nodes(
          entries.map(([, path]) => path) as [Path, ...Path[]],
          { mode: 'block', ...scope }
        ),
      }
    );
    const renewed = renewCopy(editor, exported);
    const copy = renewed?.slice ?? exported;
    const limited = limitSliceToLength(
      copy,
      getInsertRemainingLength(getStateView(editor), { at: insertPath })
    );

    if (limited.content.length === 0) return;
    const landed = readSliceLanding(editor, {
      intent: 'copy',
      slice: limited,
      source: copy,
      target: { kind: 'beside', ...scope },
    });
    const { slice } = renewContentSlice(
      editor,
      ContentSlice.fromJSON<V>(landed.slice),
      root
    );

    const parentPath = PathApi.parent(insertPath);
    const insertIndex = getDefined(insertPath.at(-1));
    const content = slice.content.map((node, offset) => {
      const at = parentPath.concat(insertIndex + offset);

      return NodeApi.isElement(node)
        ? schema.placeElementAt(node, { at, root })
        : node;
    });

    if (!content.every((node) => node !== null)) return;

    const insertOptions = { ...options, at: insertPath };

    if (!renewed && !slice.roots && !namesContentRoot(editor, slice.content)) {
      txRecord.nodes.insert(
        content as Array<ElementOrTextIn<V>>,
        insertOptions
      );
      return;
    }
    const spec = createCheckedSliceSpec(
      editor,
      (transaction) => {
        transaction.nodes.insert(
          content as Array<ElementOrTextIn<V>>,
          insertOptions
        );
        materializeContentSliceRoots(editor, slice);

        return true;
      },
      () => {
        if (renewed) restoreDroppedNames(editor, renewed);
      }
    );

    if (spec) applyTransactionSpec(editor, spec);
  };
  const duplicateBlocks = ((
    inputOptions: BlockDuplicateOptions & {
      at?: NodeSelection | NodeTarget;
    } = {}
  ) => {
    const {
      at: explicitAt,
      hanging,
      match,
      mode,
      select: innerSelect,
      type,
      voids,
    } = inputOptions;
    assertActive();
    const at = explicitAt ?? getCurrentSelection(editor) ?? undefined;

    if (!at) return;
    runInTargetRoot(
      editor,
      at,
      (selection) =>
        getNodeSelectionRoot(
          editor,
          selection,
          explicitAt === undefined ? 'stored' : 'target'
        ),
      (routedTarget) => {
        const nodeSelection = SelectionApi.isNode(routedTarget)
          ? routedTarget
          : null;
        const targetAt = nodeSelection ? null : (routedTarget as Location);
        const blockMatch = normalizeCallerMatch(editor, type, match);

        const matchesBlock = (node: PliteNode, path: Path) =>
          NodeApi.isElement(node) &&
          state.schema.isBlock(node) &&
          (!blockMatch || blockMatch(node, path));
        const entries = nodeSelection
          ? nodeSelection.paths.reduce<Array<NodeEntry<Element>>>(
              (all, path) => {
                const exact = state.nodes.get(path);
                const block =
                  exact &&
                  NodeApi.isElement(exact[0]) &&
                  state.schema.isBlock(exact[0])
                    ? (exact as NodeEntry<Element>)
                    : state.nodes.block({ at: path });

                if (
                  block &&
                  matchesBlock(block[0], block[1]) &&
                  !all.some(([, candidate]) =>
                    PathApi.equals(candidate, block[1])
                  )
                ) {
                  all.push(block);
                }

                return all;
              },
              []
            )
          : targetAt
            ? LocationApi.isRange(targetAt)
              ? state.nodes.blocks({ at: targetAt, match, mode, type, voids })
              : (() => {
                  const entry = state.nodes.block({ at: targetAt });

                  return entry && matchesBlock(entry[0], entry[1])
                    ? [entry]
                    : [];
                })()
            : [];

        duplicateNodes(
          entries as ReadonlyArray<NodeEntry<ElementOrTextIn<V>>>,
          {
            hanging,
            select: innerSelect,
            voids,
          },
          explicitAt === undefined
        );
      },
      undefined
    );
  }) as EditorTransactionBlocksApi<V>['duplicate'];
  const insertBlocks: EditorTransactionBlocksApi<V>['insert'] = (
    nodes,
    { after, at, before, replaceEmpty, ...options } = {}
  ) => {
    if (
      [after, at, before].filter((target) => target !== undefined).length > 1
    ) {
      throw new TypeError(
        'tx.blocks.insert takes one of after, before and at.'
      );
    }
    if (
      replaceEmpty !== undefined &&
      (at !== undefined || before !== undefined)
    ) {
      throw new TypeError(
        'tx.blocks.insert: replaceEmpty applies only to an after landing.'
      );
    }
    if (Array.isArray(nodes) && nodes.length === 0) return undefined;

    const landAt = (slot: Path, replacedEmpty?: NodeEntry<Element>) => {
      const index = slot.at(-1);
      const parentPath = PathApi.parent(slot);
      const childCount = () => {
        if (parentPath.length === 0) return getChildren(editor).length;
        const parent = state.nodes.get(parentPath)?.[0];
        return NodeApi.isElement(parent) ? parent.children.length : -1;
      };
      const count = childCount();

      if (index === undefined || index > count) {
        throw new Error(
          `Cannot insert blocks at [${slot.join(
            ', '
          )}]: its parent has no such slot.`
        );
      }

      const limited = limitNodeInsert(getStateView(editor), nodes, {
        at: slot,
      });
      const fit = Array.isArray(limited) ? limited : limited ? [limited] : [];

      if (
        fit.length === 0 ||
        !getEditorSchema(editor).canPlaceAtPath(slot, fit, {
          removing: replacedEmpty ? [getDefined(replacedEmpty[1].at(-1))] : [],
          root: getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY,
        })
      ) {
        return undefined;
      }
      txRecord.nodes.insert(fit, { ...options, at: slot });

      const landed = childCount() - count;

      if (landed <= 0) return undefined;

      const keys = Array.from({ length: landed }, (_, offset) =>
        getDefined(getNodeKey(editor, [...parentPath, index + offset]))
      ) as [NodeKey, ...NodeKey[]];

      if (replacedEmpty) removeNodes(editor, { at: replacedEmpty[1] });

      return keys;
    };
    const blockAt = (target: Location, edge: 'end' | 'start') =>
      hasLocationPath(editor, target)
        ? state.nodes.block({
            at: LocationApi.isRange(target)
              ? state.points[edge](target)
              : target,
          })
        : undefined;
    const landAfter = (block: NodeEntry<Element>) =>
      landAt(
        PathApi.next(block[1]),
        replaceEmpty &&
          NodeApi.isText(block[0].children[0]) &&
          !state.schema.isReadOnly(block[0]) &&
          state.nodes.isEmpty(block[0])
          ? block
          : undefined
      );

    if (at !== undefined) {
      if (!LocationApi.isPath(at)) {
        throw new TypeError('tx.blocks.insert takes a path for at.');
      }

      return runTargetMutation({ at }, (resolvedOptions) =>
        resolvedOptions?.at && LocationApi.isPath(resolvedOptions.at)
          ? landAt(resolvedOptions.at)
          : undefined
      );
    }

    if (before !== undefined) {
      return runTargetMutation({ at: before }, (resolvedOptions) => {
        const targetAt = resolvedOptions?.at;
        const block = targetAt && blockAt(targetAt, 'start');

        return block ? landAt(block[1]) : undefined;
      });
    }

    const target = after ?? getCurrentSelection(editor) ?? undefined;

    if (!target) return landAt([getChildren(editor).length]);

    if (SelectionApi.isNode(target)) {
      const last = target.paths.at(-1);

      if (!last) return undefined;
      return runWithMutationRoot(
        editor,
        getNodeSelectionRoot(
          editor,
          target,
          after === undefined ? 'stored' : 'target'
        ),
        () => {
          const block = blockAt(last, 'end');

          return block ? landAfter(block) : undefined;
        }
      );
    }

    return runTargetMutation({ at: target }, (resolvedOptions) => {
      const targetAt = resolvedOptions?.at;
      const block = targetAt && blockAt(targetAt, 'end');

      return block ? landAfter(block) : undefined;
    });
  };
  const setTransactionNodes = defineSemanticUpdateMethod<
    EditorTransactionNodesApi<V>['set']
  >(
    (props, options) =>
      runNodeTargetMutation(options, (resolvedOptions) => {
        setNodes(editor, props, resolvedOptions);
      }),
    (command, [props, options]) =>
      command(editorCommands.setNodes, { options: options as never, props })
  );
  const setTransactionBlocks = ((
    inputProps:
      | Partial<Element>
      | ((node: Readonly<Element>) => Partial<Element>),
    options?: {
      at?: NodeSelection | NodeTarget;
      match?: NodeMatch<Element>;
      mode?: MaximizeMode;
      type?: NodeTypeSelector;
      voids?: boolean;
    }
  ) =>
    runNodeTargetMutation(options, (resolvedOptions) => {
      const readProps =
        typeof inputProps === 'function'
          ? inCallerScope(editor, inputProps)
          : () => inputProps;
      const entries = state.nodes
        .blocks(resolvedOptions)
        .map(([node, path]) => ({ node, path, props: readProps(node) }));
      const root = getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY;

      if (
        entries.length === 0 ||
        !entries.every(({ path, props }) =>
          canApplyBlockProps(path, root, props)
        )
      ) {
        return false;
      }

      if (entries.every(({ node, props }) => ElementApi.matches(node, props))) {
        return false;
      }

      const before = getActiveDocumentChangeBuilder(editor).change;

      for (const { path, props } of entries) {
        setTransactionNodes(props as never, {
          ...resolvedOptions,
          at: path,
        });
      }
      return getActiveDocumentChangeBuilder(editor).change !== before;
    }) ?? false) as EditorTransactionBlocksApi<V>['set'];
  const unsetTransactionNodes = ((
    props: string | readonly string[] | SchemaPropertyHandle,
    options?: NodeUnsetNodesOptions<NodeIn<V>>
  ) =>
    runNodeTargetMutation(options, (resolvedOptions) => {
      unsetNodes(
        editor,
        normalizeNodeUnsetInput(
          props,
          (property) => state.schema.property(property)?.key
        ),
        resolvedOptions
      );
    })) as EditorTransactionNodesApi<V>['unset'];
  const replaceNode: EditorTransactionNodesApi<V>['replace'] = (
    nodes,
    options
  ) =>
    runTargetMutation(options, (resolved) => {
      const at = resolved?.at;

      if (!at || !LocationApi.isPath(at)) return false;

      return runMutation({ at }, () => {
        if (at.length === 0) {
          throw new Error('Cannot replace the editor root.');
        }

        const replacedNode = NodeApi.get(editor, at);
        const replacements = Array.isArray(nodes) ? nodes : [nodes];
        const parentPath = PathApi.parent(at);
        const index = getDefined(at.at(-1));
        const parent = state.nodes.get(parentPath)?.[0];

        if (
          replacements.length === 1 &&
          !getEditorSchema(editor).canContainAt(
            ElementApi.isElement(parent) ? parent : null,
            replacements[0],
            index,
            getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY
          )
        ) {
          return false;
        }

        discardReplacedNodeKeys(editor, [[replacedNode, at]]);

        const newSelection =
          options.select && replacements.length > 0
            ? (() => {
                const lastNode = getDefined(replacements.at(-1));
                const [lastText, relativePath] = NodeApi.last(lastNode, []);

                if (!NodeApi.isText(lastText)) {
                  throw new Error('Cannot select a replacement with no text.');
                }

                const point = {
                  offset: lastText.text.length,
                  path: [
                    ...parentPath,
                    index + replacements.length - 1,
                    ...relativePath,
                  ],
                };

                return SelectionApi.text({ anchor: point, focus: point });
              })()
            : undefined;

        const before = getActiveDocumentChangeBuilder(editor).change;

        replaceChildren(editor, replacements, {
          at: parentPath,
          count: 1,
          index,
          newSelection,
        });

        return getActiveDocumentChangeBuilder(editor).change !== before;
      });
    }) ?? false;
  const replaceChildrenNodes: EditorTransactionNodesApi<V>['replaceChildren'] =
    (children, options) => {
      if (options.root !== undefined) {
        const { root, ...pathOptions } = options;

        assertActive();
        runWithMutationRoot(editor, toInternalRoot(root), () => {
          replaceChildren(editor, children, pathOptions);
        });
        return;
      }

      runTargetMutation(options, (resolvedOptions) => {
        const at = resolvedOptions?.at;

        if (!at || !LocationApi.isPath(at)) return;

        replaceChildren(editor, children, { ...options, at });
      });
    };

  const { persisted: _persisted, ...transactionState } = state;
  const tx: EditorCoreUpdateTransaction<V> = {
    ...transactionState,
    anchor: (value, options) =>
      runActive(() => {
        assertPublicLocationRoot(value);
        assertPublicRootKey(options.root);
        const anchor = createAnchor(editor, value, options);

        transactionSnapshot.scopedAnchors.add(anchor);

        return Object.freeze({
          resolve: () => {
            assertActive();

            return anchor.resolve();
          },
        });
      }),
    annotations: Object.freeze({
      get: <TValue>(annotation: EditorUpdateAnnotation<TValue>) =>
        runActive(
          () =>
            getTransactionSnapshot(editor)?.annotations.get(annotation.key)
              ?.value as TValue | undefined
        ),
      set: <TValue>(
        annotation: EditorUpdateAnnotation<TValue>,
        value: TValue
      ) => {
        runActive(() => {
          if (activeProposeOnly(editor)) {
            refuseWritePolicy('annotations.set');
          }

          const snapshot = getTransactionSnapshot(editor);

          if (!snapshot) {
            throw new Error(
              'tx.annotations.set can only run during editor.update'
            );
          }

          const previous = snapshot.annotations.get(annotation.key)?.value as
            | TValue
            | undefined;
          snapshot.annotations.set(annotation.key, {
            type: annotation,
            value:
              previous === undefined
                ? cloneValue(value)
                : cloneValue(annotation.combine(previous, value)),
          });
          markTransactionChanged(editor);
        });
      },
    }),
    blocks: Object.freeze({
      duplicate: duplicateBlocks,
      insert: insertBlocks,
      reset: resetBlocks,
      set: setTransactionBlocks,
      toggle: toggleBlock,
    }),
    break: Object.freeze({
      exit: exitBlock,
      insert: defineSemanticUpdateMethod<EditorTransactionBreakApi['insert']>(
        () => {
          runSelectionMutation(() => applyInsertBreak(editor));
        },
        (command) => {
          command(editorCommands.insertBreak);
        }
      ),
      insertSoft: defineSemanticUpdateMethod<
        EditorTransactionBreakApi['insertSoft']
      >(
        () => {
          runSelectionMutation(() => applyInsertSoftBreak(editor));
        },
        (command) => {
          command(editorCommands.insertSoftBreak);
        }
      ),
    }),
    changes: Object.freeze({
      apply: (change: DocumentChange) => {
        runActive(() => {
          const snapshot = getTransactionSnapshot(editor);
          const bound =
            snapshot && isUnboundV4DocumentChange(change)
              ? bindV4DocumentChange(change, snapshot.builder.value)
              : change;

          if (activeProposeOnly(editor)) {
            if (
              getInternalDocumentChangeRecords(bound).size > 0 ||
              hasV4RegisterSteps(bound) ||
              bound.createRoots.size > 0 ||
              bound.deleteRoots.size > 0
            ) {
              refuseWritePolicy('changes.apply');
            }
            assertProposeOnlyStepRoot(editor, bound);
          }

          assertChangeDoesNotMutateElementId(editor, bound);
          applyDocumentChange(editor, bound);
        });
      },
    }),
    effects: Object.freeze({
      all: () => runActive(() => getTransactionSnapshot(editor)?.effects ?? []),
      emit: <TValue>(
        type: EditorEffectType<
          TValue,
          EditorJsonValue,
          StateFieldHistoryPolicy
        >,
        value: TValue
      ) => {
        if (typeof type.history === 'object') {
          throw new Error(
            `Session effect "${type.key}" records through editor.api.history.record, not in an update.`
          );
        }
        runActive(() => {
          if (activeProposeOnly(editor)) {
            refuseWritePolicy('effects.emit');
          }
          emitAnyEditorEffect(editor, type, value);
        });
      },
    }),
    plugins: Object.freeze({
      has: (plugin: PluginReference | string) =>
        runActive(() => {
          const registry = getPluginRegistry(editor);

          return typeof plugin === 'string'
            ? registry.plugins.has(plugin)
            : registry.pluginsByDescriptor.has(plugin);
        }),
      reconfigure: (slot, input, options) => {
        runActive(() => {
          if (activeProposeOnly(editor)) {
            refuseWritePolicy('plugins.reconfigure');
          }
          stagePluginCandidate(
            editor,
            slot.key,
            slot.of(input),
            undefined,
            undefined,
            options
          );
        });
      },
    }),
    fragment: Object.freeze(
      Object.assign(
        (...args: Parameters<typeof state.fragment>) => state.fragment(...args),
        {
          delete: defineSemanticUpdateMethod<
            EditorTransactionFragmentApi<V>['delete']
          >(
            (options) =>
              runNodeTargetMutation(options, (resolvedOptions) => {
                applyDeleteFragment(editor, resolvedOptions);
              }),
            (command, [options = {}]) => {
              command(editorCommands.deleteFragment, {
                at: options.at,
                direction: options.direction ?? 'forward',
              });
            }
          ),
        }
      )
    ),
    marks: Object.freeze(
      Object.assign((() => state.marks()) satisfies EditorStateMarksApi<V>, {
        add: defineSemanticUpdateMethod<EditorTransactionMarksApi<V>['add']>(
          (key, value) => {
            runSelectionMutation(() => applyAddMark(editor, key, value));
          },
          (command, [key, value]) => {
            command(editorCommands.addMark, { key, value });
          }
        ),
        remove: defineSemanticUpdateMethod<
          EditorTransactionMarksApi<V>['remove']
        >(
          (key) => {
            runSelectionMutation(() => applyRemoveMark(editor, key));
          },
          (command, [key]) => {
            command(editorCommands.removeMark, { key });
          }
        ),
        set: (marks: EditorMarks<V> | null) => {
          runSelectionMutation(() => {
            setCurrentMarks(editor, marks);
            if (marks === null) setTypedMarks(editor, null);
          });
        },
        toggle: defineSemanticUpdateMethod<
          EditorTransactionMarksApi<V>['toggle']
        >(
          (key, value) => {
            const nextValue = value === undefined ? true : value;

            runSelectionMutation(() => {
              applyToggleMark(editor, key, nextValue);
            });
          },
          (command, [key, value = true]) => {
            command(editorCommands.toggleMark, { key, value });
          }
        ),
      })
    ),
    nodes: Object.freeze({
      ...state.nodes,
      byId: (id: string) => runActive(() => state.nodes.byId(id)),
      revision: (id: string) =>
        runActive(() =>
          readStoredElementRevision(editor, id, getCurrentChildrenRoot(editor))
        ),
      insert: defineSemanticUpdateMethod<
        EditorTransactionNodesApi<V>['insert']
      >(
        (nodes, options) =>
          runTargetMutation(options, (resolvedOptions) => {
            const runtimeOptions = resolvedOptions as
              | NodeInsertNodesOptions<PliteNode, NodeTypeSelector | undefined>
              | undefined;
            const limited = limitNodeInsert(
              getStateView(editor),
              nodes,
              runtimeOptions
            );

            if (!limited || (Array.isArray(limited) && limited.length === 0)) {
              return;
            }

            (
              insertNodes as (
                editor: Editor,
                nodes: Descendant | readonly Descendant[],
                options?: NodeInsertNodesOptions<
                  PliteNode,
                  NodeTypeSelector | undefined
                >
              ) => void
            )(editor, limited, runtimeOptions);
          }),
        (command, [nodes, options]) => {
          command(editorCommands.insertNodes, {
            nodes,
            options: options as
              | NodeInsertNodesOptions<PliteNode, NodeTypeSelector | undefined>
              | undefined,
          });
        }
      ),
      lift: (options?: { at?: NodeSelection | NodeTarget }) =>
        runNodeTargetMutation(options, (resolvedOptions) => {
          liftNodes(editor, resolvedOptions);
        }),
      merge: (options?: { at?: NodeSelection | NodeTarget }) =>
        runNodeTargetMutation(options, (resolvedOptions) => {
          mergeNodes(editor, resolvedOptions);
        }),
      move: (options: { at?: NodeSelection | NodeTarget }) =>
        runNodeTargetMutation(options, (resolvedOptions) => {
          moveNodes(editor, resolvedOptions as never);
        }),
      remove: defineSemanticUpdateMethod<
        EditorTransactionNodesApi<V>['remove']
      >(
        (options: { at?: NodeSelection | NodeTarget } | undefined) =>
          runNodeTargetMutation(options, (resolvedOptions) => {
            removeNodes(editor, resolvedOptions);
          }),
        (command, [options]) => {
          command(editorCommands.removeNodes, { options: options as never });
        }
      ),
      replace: replaceNode,
      replaceChildren: replaceChildrenNodes,
      set: setTransactionNodes,
      split: (options?: { at?: NodeTarget }) =>
        runTargetMutation(options, (resolvedOptions) => {
          splitNodes(editor, resolvedOptions);
        }),
      unset: unsetTransactionNodes,
      unwrap: (options?: { at?: NodeSelection | NodeTarget }) =>
        runNodeTargetMutation(options, (resolvedOptions) => {
          const before = getActiveDocumentChangeBuilder(editor).change;

          unwrapNodes(editor, resolvedOptions);

          return getActiveDocumentChangeBuilder(editor).change !== before;
        }) ?? false,
      wrap: (
        element: ElementIn<V>,
        options?: { at?: NodeSelection | NodeTarget }
      ) =>
        runNodeTargetMutation(options, (resolvedOptions) => {
          const at = resolvedOptions?.at;

          if (at && PathApi.isPath(at) && resolvedOptions?.match == null) {
            const entry = state.nodes.get(at);

            if (!entry || !ElementApi.isElement(entry[0])) return false;

            const parent = state.nodes.parent(at)?.[0];
            const wrapper = { ...element, children: [entry[0]] };
            const schema = getEditorSchema(editor);

            if (
              !schema.canWrapChildren(
                ElementApi.isElement(parent) ? parent : null,
                wrapper,
                at.at(-1) ?? 0,
                getActiveUpdateRoot(editor) ?? MAIN_ROOT_KEY
              )
            ) {
              return false;
            }
          }

          const before = getActiveDocumentChangeBuilder(editor).change;

          wrapNodes(editor, element, resolvedOptions);

          return getActiveDocumentChangeBuilder(editor).change !== before;
        }) ?? false,
    }),
    records: Object.freeze({
      drop: (set: string, id: string) => {
        runActive(() => {
          if (activeProposeOnly(editor)) {
            refuseWritePolicy('records.drop');
          }
          if (set === V4_REGISTER_SET) {
            throw new Error(
              `Record set "${V4_REGISTER_SET}" is reserved for shared state fields.`
            );
          }
          applyRecordChange(
            editor,
            createInternalDocumentChange(new Map(), {
              records: recordDrop(set, id),
            })
          );
        });
      },
      put: (
        set: string,
        id: string,
        record: Readonly<Record<string, unknown>>
      ) => {
        runActive(() => {
          if (activeProposeOnly(editor)) {
            refuseWritePolicy('records.put');
          }
          if (set === V4_REGISTER_SET) {
            throw new Error(
              `Record set "${V4_REGISTER_SET}" is reserved for shared state fields.`
            );
          }
          applyRecordChange(
            editor,
            createInternalDocumentChange(new Map(), {
              records: recordPut(
                getEditorDocumentRecords(editor),
                set,
                id,
                record
              ),
            })
          );
        });
      },
    }),
    roots: Object.freeze({
      create: (root, children) => {
        runActive(() => {
          if (activeProposeOnly(editor)) {
            refuseWritePolicy('roots.create');
          }
          requireMutableRoot(root);
          if (
            Object.hasOwn(getEditorDocumentRoots(editor), root) ||
            takenRootNames(editor).has(root)
          ) {
            throw new Error(`Cannot create existing editor root "${root}".`);
          }

          applyTransactionSpec(
            editor,
            createRootFitTransactionSpec(editor, root, children)
          );
        });
      },
      delete: (root) => {
        runActive(() => {
          if (activeProposeOnly(editor)) {
            refuseWritePolicy('roots.delete');
          }
          requireMutableRoot(root);
          const roots = getEditorDocumentRoots(editor);
          const children = readNamedRootChildren(roots, root);

          if (children === undefined) {
            throw new Error(`Cannot delete missing editor root "${root}".`);
          }

          applyDocumentChangeStep(
            editor,
            getActiveDocumentChangeBuilder(editor).deleteRoot(root)
          );
        });
      },
      fork: (root, options) => {
        runActive(() => {
          if (activeProposeOnly(editor)) {
            refuseWritePolicy('roots.fork');
          }
          requireMutableRoot(root);
          const documentRoots = getEditorDocumentRoots(editor);

          if (
            Object.hasOwn(documentRoots, root) ||
            takenRootNames(editor).has(root)
          ) {
            throw new Error(`Cannot fork into existing editor root "${root}".`);
          }

          let resolvedHit = false;

          runTargetMutation({ at: options.at }, (resolved) => {
            const resolvedAt = resolved?.at;
            const entry = resolvedAt ? state.nodes.get(resolvedAt) : undefined;

            if (!entry || !NodeApi.isElement(entry[0])) {
              throw new Error(
                `Cannot fork content root slot "${options.slot}" without a valid element target.`
              );
            }

            resolvedHit = true;

            const [node, path] = entry;
            const activeRoot = getCurrentChildrenRoot(editor);
            const schema = getEditorSchema(editor);
            const owned = schema
              .getElementOwnedRoots(node)
              .find((item) => item.slot === options.slot);

            if (!owned) {
              throw new Error(
                `Element at [${path.join(', ')}] holds no declared content root in slot "${options.slot}".`
              );
            }

            const sourceChildren = Object.hasOwn(documentRoots, owned.root)
              ? documentRoots[owned.root]
              : undefined;

            if (sourceChildren === undefined) {
              throw new Error(
                `Cannot fork missing content root "${owned.root}".`
              );
            }

            const elementKey = getNodeKey(editor, path);
            const currentSelection = getCurrentSelection(editor);
            const currentSelectionRoot = getCurrentSelectionRoot(editor);
            const rootEntries = readRootEntries(editor);
            const pendingOrphaned = new Set(getPendingOrphanedRoots(editor));
            const ownedEntry = rootEntries.find(
              (item) => item.root === owned.root
            );
            const hasOtherHolder =
              ownedEntry?.owners.some(
                (owner) =>
                  !pendingOrphaned.has(owner.root ?? MAIN_ROOT_KEY) &&
                  ((owner.root ?? MAIN_ROOT_KEY) !== activeRoot ||
                    !PathApi.equals(owner.path, path) ||
                    owner.slot !== options.slot)
              ) ?? false;
            const rootRemap = new Map<string, string>([[owned.root, root]]);
            let renewedContent: readonly Descendant[] = sourceChildren;
            let copiedExclusiveRoots: Readonly<
              Record<string, readonly Descendant[]>
            > = {};

            if (hasOtherHolder) {
              const usedRoots = takenRootNames(editor);
              const exclusiveRoots = new Map<string, string>();
              const ownRoots = new Map<string, readonly Descendant[]>();

              usedRoots.add(root);

              const preparedContent = prepareCopiedRootContent(
                editor,
                sourceChildren,
                owned.root,
                {
                  exclusiveRoots,
                  ownership: new Map(),
                  ownRoots,
                  readRoot: (name) =>
                    Object.hasOwn(documentRoots, name)
                      ? documentRoots[name]
                      : undefined,
                  sharedRoots: 'keep',
                  usedRoots,
                }
              );

              if (!preparedContent) {
                throw new Error(`Cannot fork content root "${owned.root}".`);
              }

              const whole = ContentSlice.fromJSON<V>({
                content: preparedContent,
                openEnd: 0,
                openStart: 0,
                roots: Object.fromEntries(ownRoots),
              });
              const renewed = renewCopy(editor, whole)?.slice ?? whole;

              renewedContent = renewed.content;
              copiedExclusiveRoots = renewed.roots ?? {};
              for (const [from, to] of exclusiveRoots) rootRemap.set(from, to);
            }

            let selectionRoot: string | null = null;

            if (currentSelection) {
              if (SelectionApi.isNode(currentSelection)) {
                const candidate = currentSelection.root ?? currentSelectionRoot;

                if (rootRemap.has(candidate)) selectionRoot = candidate;
              } else if (RangeApi.isRange(currentSelection)) {
                const anchorRoot =
                  currentSelection.anchor.root ?? currentSelectionRoot;
                const focusRoot =
                  currentSelection.focus.root ?? currentSelectionRoot;

                if (anchorRoot === focusRoot && rootRemap.has(anchorRoot)) {
                  selectionRoot = anchorRoot;
                }
              }
            }

            const hostDecision =
              hasOtherHolder && selectionRoot && elementKey
                ? querySlotCarryHosts(editor, {
                    elementKey,
                    oldRoot: owned.root,
                    selectionRoot,
                    slot: options.slot,
                  })
                : 'unshown';

            withRenewalOff(editor, () => {
              const snapshot = getTransactionSnapshot(editor);
              const createCopiedRoot = (
                name: string,
                children: readonly Descendant[]
              ) => {
                applyDocumentChangeStep(
                  editor,
                  getActiveDocumentChangeBuilder(editor).createRoot(
                    name,
                    children
                  )
                );
                snapshot?.contentSliceRoots.add(name);
              };

              for (const [copyName, copyChildren] of Object.entries(
                copiedExclusiveRoots
              )) {
                createCopiedRoot(copyName, copyChildren);
              }
              createCopiedRoot(root, renewedContent);

              const rawChildRoots =
                'childRoots' in node ? node.childRoots : undefined;
              const existingChildRoots =
                typeof rawChildRoots === 'object' && rawChildRoots !== null
                  ? (rawChildRoots as Readonly<Record<string, string>>)
                  : {};

              applyDocumentChangeStep(
                editor,
                getActiveDocumentChangeBuilder(editor).setNodes(activeRoot, [
                  {
                    newProperties: {
                      childRoots: {
                        ...existingChildRoots,
                        [options.slot]: root,
                      },
                    },
                    path,
                    properties:
                      rawChildRoots === undefined
                        ? {}
                        : { childRoots: existingChildRoots },
                  },
                ])
              );

              if (snapshot && elementKey && hasSlotCarryHosts(editor)) {
                const keyRemap = new Map<string, string>();
                const collectForkElementKeys = (
                  fromRoot: string,
                  toRoot: string,
                  nodes: readonly Descendant[],
                  prefix: readonly number[] = []
                ) => {
                  nodes.forEach((child, index) => {
                    if (!NodeApi.isElement(child)) return;

                    const childPath = [...prefix, index];

                    if (schema.getElementOwnedRoots(child).length > 0) {
                      const fromKey = withEditorRootChildren(
                        editor,
                        fromRoot,
                        () => getNodeKey(editor, childPath)
                      );
                      const toKey = withEditorRootChildren(editor, toRoot, () =>
                        getNodeKey(editor, childPath)
                      );

                      if (fromKey && toKey) {
                        keyRemap.set(fromKey, toKey);
                      }
                    }

                    collectForkElementKeys(
                      fromRoot,
                      toRoot,
                      child.children,
                      childPath
                    );
                  });
                };

                for (const [fromRoot, toRoot] of rootRemap) {
                  const fromNodes = Object.hasOwn(documentRoots, fromRoot)
                    ? documentRoots[fromRoot]
                    : undefined;

                  if (fromNodes) {
                    collectForkElementKeys(fromRoot, toRoot, fromNodes);
                  }
                }

                snapshot.slotForks.push({
                  elementKey,
                  keyRemap,
                  newRoot: root,
                  oldRoot: owned.root,
                  slot: options.slot,
                });
              }

              if (!hasOtherHolder) {
                applyDocumentChangeStep(
                  editor,
                  getActiveDocumentChangeBuilder(editor).deleteRoot(owned.root)
                );
              }

              if (renewedContent.length === 0) {
                applyTransactionSpec(
                  editor,
                  createRootFitTransactionSpec(editor, root, [])
                );
              }
            });

            if (currentSelection && selectionRoot) {
              const nextRoot = rootRemap.get(selectionRoot);

              if (nextRoot && (hostDecision === 'carry' || !hasOtherHolder)) {
                if (SelectionApi.isNode(currentSelection)) {
                  const pathsValid = withEditorRootChildren(
                    editor,
                    nextRoot,
                    () =>
                      currentSelection.paths.every((targetPath) =>
                        Boolean(state.nodes.get(targetPath))
                      )
                  );

                  if (pathsValid) {
                    tx.selection.set(
                      SelectionApi.nodes(
                        currentSelection.paths,
                        currentSelection.anchorPath &&
                          currentSelection.focusPath
                          ? {
                              anchorPath: currentSelection.anchorPath,
                              focusPath: currentSelection.focusPath,
                              mode: currentSelection.mode,
                              root: nextRoot,
                            }
                          : {
                              mode: currentSelection.mode,
                              root: nextRoot,
                            }
                      )
                    );
                  }
                } else if (RangeApi.isRange(currentSelection)) {
                  const nextRange = {
                    anchor: { ...currentSelection.anchor, root: nextRoot },
                    focus: { ...currentSelection.focus, root: nextRoot },
                  };
                  const rangeValid = withEditorRootChildren(
                    editor,
                    nextRoot,
                    () => {
                      const anchorEntry = state.nodes.get(
                        nextRange.anchor.path
                      );
                      const focusEntry = state.nodes.get(nextRange.focus.path);

                      return (
                        !!anchorEntry &&
                        !!focusEntry &&
                        NodeApi.isText(anchorEntry[0]) &&
                        NodeApi.isText(focusEntry[0]) &&
                        nextRange.anchor.offset >= 0 &&
                        nextRange.anchor.offset <= anchorEntry[0].text.length &&
                        nextRange.focus.offset >= 0 &&
                        nextRange.focus.offset <= focusEntry[0].text.length
                      );
                    }
                  );

                  if (rangeValid) {
                    const marks = SelectionApi.isText(currentSelection)
                      ? currentSelection.marks
                      : undefined;

                    tx.selection.set(
                      SelectionApi.isText(currentSelection)
                        ? { ...currentSelection, ...nextRange }
                        : nextRange
                    );
                    if (marks) {
                      setCurrentMarks(editor, marks);
                    }
                  } else {
                    const fallbackStart = withEditorRootChildren(
                      editor,
                      nextRoot,
                      () => state.points.start([])
                    );

                    if (fallbackStart) {
                      tx.selection.set({
                        anchor: { ...fallbackStart, root: nextRoot },
                        focus: { ...fallbackStart, root: nextRoot },
                      });
                    }
                  }
                }
              }
            }
          });

          if (!resolvedHit) {
            throw new Error(
              `Cannot fork content root slot "${options.slot}" at missing element.`
            );
          }
        });
      },
      replace: (root, children) => {
        runActive(() => {
          if (activeProposeOnly(editor)) {
            refuseWritePolicy('roots.replace');
          }
          requireMutableRoot(root);
          const roots = getEditorDocumentRoots(editor);
          const previousChildren = readNamedRootChildren(roots, root);

          if (previousChildren === undefined) {
            throw new Error(`Cannot replace missing editor root "${root}".`);
          }

          applyTransactionSpec(
            editor,
            createRootFitTransactionSpec(editor, root, children)
          );
        });
      },
    }),
    slice: Object.freeze({
      get: (options) => state.slice.get(options),
      replace: defineSemanticUpdateMethod<
        EditorTransactionSliceApi<V>['replace']
      >(
        (slice, options) =>
          runActive(() => {
            const spec = createSliceFitTransactionSpec(editor, slice, options);

            if (!spec) return false;

            applyTransactionSpec(editor, spec);

            return true;
          }),
        (command, [slice, options]) =>
          command(editorCommands.replaceSlice, { options, slice })
      ),
    }),
    tags: Object.freeze({
      add: (tag: EditorUpdateTag) => {
        runActive(() => {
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
        });
      },
      has: (tag: EditorUpdateTag) =>
        runActive(() => getTransactionSnapshot(editor)?.tags.has(tag) ?? false),
    }),
    selection: Object.freeze(
      Object.assign(() => state.selection(), {
        contains: (target: NodeTarget) => state.selection.contains(target),
        intersects: (target: NodeTarget) => state.selection.intersects(target),
        isAcrossBlocks: (options?: EditorSelectionBlockOptions) =>
          state.selection.isAcrossBlocks(options),
        isAtBlockEnd: (options?: EditorSelectionBlockOptions) =>
          state.selection.isAtBlockEnd(options),
        isAtBlockStart: (options?: EditorSelectionBlockOptions) =>
          state.selection.isAtBlockStart(options),
        isCollapsed: () => state.selection.isCollapsed(),
        isExpanded: () => state.selection.isExpanded(),
        isValid: (value: unknown) => state.selection.isValid(value),
        isWithinBlock: (options?: EditorSelectionBlockOptions) =>
          state.selection.isWithinBlock(options),
        nodeMode: () => state.selection.nodeMode(),
        nodes: state.selection.nodes,
        ranges: () => state.selection.ranges(),
        value: () => state.selection.value(),
        collapse: defineSemanticUpdateMethod<
          EditorTransactionSelectionApi['collapse']
        >(
          (options = {}) => {
            runSelectionWrite(() => collapseSelection(editor, options));
          },
          (command, [options]) => {
            command(editorCommands.collapse, { options });
          }
        ),
        move: defineSemanticUpdateMethod<EditorTransactionSelectionApi['move']>(
          (options = {}) => {
            runSelectionWrite(() =>
              asSelectionMotion(editor, () => applyMove(editor, options))
            );
          },
          (command, [options]) => {
            command(editorCommands.move, { options });
          }
        ),
        set: defineSemanticUpdateMethod<EditorTransactionSelectionApi['set']>(
          (target) => {
            if (target == null) {
              runSelectionWrite(() => {
                deselect(editor);
              });
              return;
            }

            if (SelectionApi.isSelection(target)) {
              placeSelection(editor, () => {
                runWithMutationRoot(
                  editor,
                  SelectionApi.root(target) ??
                    getActiveMutationRoot(editor) ??
                    MAIN_ROOT_KEY,
                  () => select(editor, target)
                );
              });
              return;
            }

            if (
              typeof target === 'object' &&
              target !== null &&
              Object.hasOwn(target, 'kind')
            ) {
              assertSelectionSupported(editor, target);
            }

            if (RangeApi.isRange(target)) {
              placeSelection(editor, () => {
                runLocationMutation(target, () => select(editor, target));
              });
              return;
            }

            placeSelection(editor, () => {
              runLocationMutation(target, () => select(editor, target));
            });
          },
          (command, [target], primitive) => {
            if (target == null) {
              primitive(target);
              return;
            }

            command(editorCommands.select, { target });
          }
        ),
        setNodes: (
          ...[targets, options]: Parameters<
            EditorTransactionSelectionApi['setNodes']
          >
        ) => {
          runSelectionWrite(() => {
            if (targets.length === 0) {
              deselect(editor);
              return;
            }

            const fallbackRoot =
              getCurrentChildrenRoot(editor) ??
              getActiveMutationRoot(editor) ??
              MAIN_ROOT_KEY;
            const directionalTargets = options?.anchor
              ? [options.anchor, options.focus]
              : [];
            const targetRoots = [...targets, ...directionalTargets].map(
              (target) =>
                PathApi.isPath(target)
                  ? fallbackRoot
                  : getSelectionNodeTargetRoot(editor, target)
            );
            const root = targetRoots[0];

            if (!root || targetRoots.some((candidate) => candidate !== root)) {
              throw new Error(
                'Node selection targets must be live nodes in one editor root.'
              );
            }

            runWithMutationRoot(editor, root, () => {
              const resolveSelectedPath = (
                target: (typeof targets)[number]
              ) => {
                const location = resolveNodeTargetLocation(editor, target);

                if (!location || !PathApi.isPath(location)) {
                  throw new Error(
                    'Node selection targets must resolve to live node paths.'
                  );
                }
                if (!state.nodes.get(location)) {
                  throw new Error(
                    `Cannot select a missing node at path ${JSON.stringify(
                      location
                    )}.`
                  );
                }

                return location;
              };
              const paths = targets.map(resolveSelectedPath);
              const firstPath = paths[0];

              if (!firstPath) return;
              const endpoints = options?.anchor
                ? {
                    anchorPath: resolveSelectedPath(options.anchor),
                    focusPath: resolveSelectedPath(options.focus),
                  }
                : null;

              if (
                endpoints &&
                !paths.some((path) =>
                  PathApi.equals(path, endpoints.anchorPath)
                )
              ) {
                throw new Error(
                  'Node selection anchor must be one of the selected targets.'
                );
              }
              if (
                endpoints &&
                !paths.some((path) => PathApi.equals(path, endpoints.focusPath))
              ) {
                throw new Error(
                  'Node selection focus must be one of the selected targets.'
                );
              }

              const publicRoot = toPublicRoot(root);
              const selectionOptions = {
                mode: options?.mode ?? 'block',
                ...(publicRoot ? { root: publicRoot } : {}),
              };
              select(
                editor,
                SelectionApi.nodes(
                  [firstPath, ...paths.slice(1)],
                  endpoints
                    ? { ...endpoints, ...selectionOptions }
                    : selectionOptions
                )
              );
            });
          });
        },
        setPoint: (
          ...args: Parameters<EditorTransactionSelectionApi['setPoint']>
        ) => {
          runSelectionWrite(() => setPoint(editor, ...args));
        },
      }) satisfies EditorTransactionSelectionApi
    ),
    setField: <TValue>(
      field: EditorStateField<TValue>,
      value: StateFieldValueInput<TValue>
    ) => {
      runActive(() => {
        if (activeProposeOnly(editor)) {
          refuseWritePolicy('setField');
        }
        setStateFieldValue(editor, field, value);
      });
    },
    text: Object.freeze({
      ...state.text,
      delete: (options = {}) =>
        runTargetMutation(options, (resolvedOptions) => {
          deleteText(editor, resolvedOptions);
        }),
      deleteBackward: defineSemanticUpdateMethod<
        EditorTransactionTextApi['deleteBackward']
      >(
        (options = {}) => {
          runSelectionMutation(() =>
            applyDelete(editor, {
              direction: 'backward',
              unit: options.unit ?? 'character',
            })
          );
        },
        (command, [options = {}]) => {
          command(editorCommands.delete, {
            direction: 'backward',
            unit: options.unit ?? 'character',
          });
        }
      ),
      deleteForward: defineSemanticUpdateMethod<
        EditorTransactionTextApi['deleteForward']
      >(
        (options = {}) => {
          runSelectionMutation(() =>
            applyDelete(editor, {
              direction: 'forward',
              unit: options.unit ?? 'character',
            })
          );
        },
        (command, [options = {}]) => {
          command(editorCommands.delete, {
            direction: 'forward',
            unit: options.unit ?? 'character',
          });
        }
      ),
      insert: defineSemanticUpdateMethod<EditorTransactionTextApi['insert']>(
        (text, options = {}) =>
          runTargetMutation(options, (resolvedOptions) => {
            copyExplicitReplacementMarks(options, resolvedOptions);
            applyInsertTextCommand(editor, text, resolvedOptions);
          }),
        (command, [text, options]) => {
          command(editorCommands.insertText, { options, text });
        }
      ),
    }),
    unique: Object.freeze({
      holder: (property: string, value: unknown) =>
        runActive(() => state.unique.holder(property, value)),
    }),
    revision: () => runActive(() => readStoredDocumentRevision(editor)),
    value: Object.freeze(
      Object.assign(() => state.value(), {
        replace: (input: SnapshotInput<V>) => {
          runActive(() => {
            if (activeProposeOnly(editor)) {
              refuseWritePolicy('value.replace');
            }
            replaceSnapshot(editor, input);
          });
        },
      })
    ),
  };

  txRecord = tx as unknown as EditorUpdateTransaction<V, TPlugins>;
  const txPluginRecord = txRecord as unknown as Record<string, unknown>;

  if (specContext?.kind === 'update') {
    txPluginRecord.command = (
      command: EditorCommand<unknown>,
      input?: unknown
    ) =>
      runActive(() =>
        Reflect.apply(getEditorRuntime(editor).runCommand, undefined, [
          command,
          input,
        ])
      );
  }

  const pluginRegistry = getPluginRegistry(editor);

  for (const [groupName] of pluginRegistry.stateGroups) {
    if (pluginRegistry.txGroups.has(groupName)) continue;

    txPluginRecord[groupName] = guardTransactionValue(
      txPluginRecord[groupName],
      assertActive,
      new WeakMap()
    );
  }

  for (const [groupName, registration] of pluginRegistry.txGroups) {
    const build = (read: unknown) => {
      assertActive();

      const authored = registration.factory(
        txPluginRecord as never,
        editor,
        getUpdateContext(editor)
      );

      assertUpdateMethodTreeProtocolKeys(groupName, authored);
      const { group, origin } = mergeTransactionGroup(read, authored);

      return guardTransactionValue(
        specContext?.kind === 'spec'
          ? getSpecSafeTransactionGroup(group)
          : group,
        assertActive,
        new WeakMap(),
        origin,
        { editor, transaction: txRecord, group: groupName, path: [] }
      );
    };

    if (groupName === 'plugin') {
      txPluginRecord.plugin = build(txPluginRecord.plugin);
    } else {
      defineLazyUpdateGroup(txPluginRecord, groupName, build);
    }
  }

  txPluginRecord.plugin = createTransactionPluginSelector(
    pluginRegistry,
    txPluginRecord,
    txPluginRecord.plugin
  );

  TRANSACTION_VIEW_TRANSFORMS.get(getEditorRuntimeOwner(editor))?.(
    txPluginRecord
  );

  const view = Object.freeze(txRecord) as EditorUpdateTransaction<V, TPlugins>;
  LAZY_UPDATE_GROUP_VIEWS.add(view);
  if (!specContext) {
    throw new Error('Missing editor transaction draft.');
  }
  specContext.updateView = { token, view };
  return view;
};

export const getActiveUpdateView = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>
): EditorUpdateTransaction<V, TPlugins> => {
  const owner = getEditorRuntimeOwner(editor) as Editor<V, TPlugins>;

  if (!isInTransaction(owner)) {
    throw new Error(
      'The active transaction is only available during editor.update'
    );
  }

  return getUpdateView(owner);
};

export const getActiveEditorTransaction = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>
): EditorUpdateTransaction<V, TPlugins> | null => {
  const owner = getEditorRuntimeOwner(editor) as Editor<V, TPlugins>;

  return isInTransaction(owner) ? getUpdateView(owner) : null;
};

/**
 * Whether writes currently target an immutable detached spec.
 *
 * @internal
 */
export const isBuildingTransactionSpec = (editor: Editor) =>
  getTransactionSpecContext(editor)?.kind === 'spec';

export const createTransactionSpecContext = (
  editor: Editor,
  options: Readonly<{ deferValidation?: boolean }> = {}
) => {
  const parent = getTransactionSpecContext(editor);
  const parentSnapshot = getTransactionSnapshot(editor);
  const activeChildrenRoot = getEditorChildrenRoot(editor);
  const activeUpdateRoot = getActiveUpdateRoot(editor);
  const anchorValue = getEditorDocumentValue(editor);
  const baseViewDocument = parent
    ? parent.baseViewDocument
    : getReadProjection(editor);
  const baseViewProjectionLane = parent
    ? parent.baseViewProjectionLane
    : baseViewDocument
      ? getReadProjectionLane(editor)
      : undefined;

  if (!parent && baseViewDocument) {
    getEditorSchema(editor).ensureDocumentBaseline(baseViewDocument);
  }
  const roots = getEditorDocumentRoots(editor);
  const selection = getCurrentSelection(editor);
  const caret: CaretState = {
    ...(parent?.caret ?? getCommittedCarets(getEditorRuntimeOwner(editor))),
    ...getCurrentCaret(editor),
  };
  const currentChildrenRoot = getCurrentChildrenRoot(editor);
  const baseRuntimeIndexes = new Map<string, () => SnapshotIndex>();

  if (parentSnapshot) {
    for (const root of Object.keys(roots)) {
      baseRuntimeIndexes.set(root, () =>
        retainTransactionSnapshotIndex(editor, parentSnapshot, root)
      );
    }
  } else {
    const baseSnapshot = getSnapshot(editor);

    for (const [root, cached] of SNAPSHOT_CACHE.get(
      getEditorRuntimeOwner(editor)
    ) ?? []) {
      if (rootNodesOf(cached, 'children') === rootNodesOf(roots, root)) {
        baseRuntimeIndexes.set(root, () => cached.index);
      }
    }
    baseRuntimeIndexes.set(currentChildrenRoot, () => baseSnapshot.index);
  }
  const records = getEditorDocumentRecords(editor);
  const source =
    parentSnapshot?.builder ??
    createEditorDocumentChangeBuilder(editor, getChangeValue(roots, records));
  const deferValidation = !!parentSnapshot || options.deferValidation === true;
  const builder = deferValidation
    ? source.fork({ validation: 'defer-to-parent' })
    : source;
  const token = { active: true };
  const snapshot: TransactionSnapshot = {
    activeChange: { change: builder.change },
    afterCommitHandlers: [],
    annotations: new Map(),
    baseRuntimeIndexes,
    baseSnapshots: new Map(),
    builder,
    childrenRoot: getCurrentChildrenRoot(editor),
    contentSliceRoots: new Set(parentSnapshot?.contentSliceRoots),
    deletedRoots: new Set(),
    dirtyStateKeys: new Set(),
    documentState: copyDocumentState(getDocumentState(editor)),
    discardedNodeKeys: new Set(),
    scopedAnchors: new Set(),
    effects: [],
    pluginReconfigurations: new Map(),
    implicitTarget: parentSnapshot?.implicitTargetResolved
      ? cloneValue(parentSnapshot.implicitTarget)
      : null,
    frameSelection: parentSnapshot?.frameSelection ?? null,
    implicitTargetFrame: parentSnapshot?.implicitTargetFrame ?? null,
    implicitTargetResolved: parentSnapshot?.implicitTargetResolved ?? false,
    previousSnapshot: null,
    previousVersion: getSnapshotVersion(editor),
    protectedInlineSpacerPaths: new Map(
      parentSnapshot?.protectedInlineSpacerPaths
    ),
    reason: null,
    reservedRoots: parentSnapshot?.reservedRoots ?? NO_RESERVED_ROOTS,
    selectionInDroppedRoot: parentSnapshot?.selectionInDroppedRoot ?? false,
    slotForks: parentSnapshot ? [...parentSnapshot.slotForks] : [],
    records,
    rootDirectory: {
      initial: parentSnapshot
        ? () =>
            transactionRootDirectory(
              getEditorRuntimeOwner(editor),
              parentSnapshot
            )
        : baseViewDocument
          ? () =>
              projectedRootDirectory(
                getEditorRuntimeOwner(editor),
                baseViewDocument
              )
          : () => ROOT_DIRECTORIES.get(getEditorRuntimeOwner(editor)),
    },
    rootIndexes: new Map(),
    roots,
    runtimeIndexRollbacks: new Map(),
    selection,
    selectionRoot: caret.root,
    skipCorrections: true,
    stagedSharedFields: new Map(parentSnapshot?.stagedSharedFields),
    tags: new Set(),
    transactionChangeObservers: new Set(),
    token,
  };
  const context: TransactionSpecContext = {
    ...(activeChildrenRoot ? { activeChildrenRoot } : {}),
    ...(activeUpdateRoot ? { activeUpdateRoot } : {}),
    ...(baseViewDocument ? { baseViewDocument } : {}),
    ...(baseViewProjectionLane ? { baseViewProjectionLane } : {}),
    baseDraftEpoch: parent?.draftEpoch ?? 0,
    baseRevision: getMutationVersion(editor),
    changed: false,
    currentChildrenRoot,
    deferValidation,
    depth: 1,
    documentState: copyDocumentState(getDocumentState(editor)),
    draftEpoch: parent?.draftEpoch ?? 0,
    baseCaret: caret,
    caret,
    exitAnchorScope: () => {},
    id: {},
    kind: 'spec',
    mutationVersion: getMutationVersion(editor),
    ...(parent ? { parentId: parent.id } : {}),
    placement: currentPlacement(editor),
    selectionWritten: false,
    snapshot,
    specKeyOverlay: createSpecNodeKeyOverlay(parent?.specKeyOverlay ?? null),
  };
  const owner = getEditorRuntimeOwner(editor);
  const contexts = TRANSACTION_SPEC_CONTEXTS.get(owner) ?? [];

  contexts.push(context);
  TRANSACTION_SPEC_CONTEXTS.set(owner, contexts);
  syncActiveSpecKeyOverlay(owner);
  try {
    context.exitAnchorScope = enterAnchorScope(owner, anchorValue);
  } catch (error) {
    contexts.pop();
    if (contexts.length === 0) TRANSACTION_SPEC_CONTEXTS.delete(owner);
    syncActiveSpecKeyOverlay(owner);
    throw error;
  }

  return context;
};

export const disposeTransactionSpecContext = (
  editor: Editor,
  context: TransactionSpecContext
) => {
  const owner = getEditorRuntimeOwner(editor);

  closeScopedTransactionAnchors(context.snapshot);
  dropDeferredNodeKeys(owner, context.id);
  const contexts = TRANSACTION_SPEC_CONTEXTS.get(owner);

  if (contexts?.at(-1) !== context) {
    throw new Error('Transaction spec contexts must close in stack order.');
  }

  context.exitAnchorScope();
  contexts.pop();
  if (contexts.length === 0) {
    TRANSACTION_SPEC_CONTEXTS.delete(owner);
    syncActiveSpecKeyOverlay(owner);
    // An update drains once it has published, at the end of its transaction.
    if (context.kind !== 'update') drainAfterOpenDrafts(owner);
  } else {
    syncActiveSpecKeyOverlay(owner);
  }
};

const AFTER_OPEN_DRAFTS = new WeakMap<Editor, Array<() => void>>();

export const hasOpenDraft = (owner: Editor) =>
  (TRANSACTION_SPEC_CONTEXTS.get(owner)?.length ?? 0) > 0 ||
  (TRANSACTION_DEPTH.get(owner) ?? 0) > 0 ||
  getEditorReadDepth(owner) > 0;

export const afterOpenDrafts = (editor: Editor, fn: () => void) => {
  const owner = getEditorRuntimeOwner(editor);

  if (!hasOpenDraft(owner)) {
    fn();
    return;
  }

  const queued = AFTER_OPEN_DRAFTS.get(owner);

  if (queued) queued.push(fn);
  else AFTER_OPEN_DRAFTS.set(owner, [fn]);
};

const drainAfterOpenDrafts = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);
  const queued = AFTER_OPEN_DRAFTS.get(owner);

  if (!queued || hasOpenDraft(owner) || (DEFERRED_DRAINS.get(owner) ?? 0) > 0) {
    return;
  }

  AFTER_OPEN_DRAFTS.delete(owner);
  const failure = withoutUpdateTagContext(editor, () => {
    let first: Readonly<{ value: unknown }> | null = null;

    for (const fn of queued) {
      try {
        fn();
      } catch (error) {
        first ??= { value: error };
      }
    }
    return first;
  });
  if (failure) throw failure.value;
};

const assertTransactionSpecBase = (editor: Editor, spec: TransactionSpec) => {
  if (
    spec.kind !== 'transaction' ||
    !(spec.changes instanceof DocumentChange)
  ) {
    throw new Error('Invalid transaction spec.');
  }

  const base = TRANSACTION_SPEC_BASE.get(spec);

  if (!base) {
    throw new Error('Transaction spec is missing its opaque base.');
  }
  const owner = getEditorRuntimeOwner(editor);

  if (base.editor !== owner) {
    throw new Error('Cannot apply a transaction spec to a different editor.');
  }
  const context = getTransactionSpecContext(owner);
  const validContext =
    base.context === context?.id ||
    (context?.kind === 'update' && base.context === undefined);

  const currentViewDocument =
    TRANSACTION_SPEC_CONTEXTS.get(owner)?.[0]?.baseViewDocument ??
    getReadProjection(owner);

  if (
    (!validContext && (base.context !== undefined || context !== undefined)) ||
    base.viewDocument !== currentViewDocument
  ) {
    throw new Error('Cannot apply a transaction spec outside its base state.');
  }
  if (base.revision !== getMutationVersion(editor)) {
    throw new Error('Cannot apply a stale transaction spec.');
  }
};

/**
 * Publish the canonical representation of the active draft, validating unless
 * `options.validate` is `false`.
 *
 * @internal
 */
export const finalizeTransactionRepresentation = (
  editor: Editor,
  options: Readonly<{ validate?: boolean }> = {}
) => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot) {
    throw new Error('Missing transaction draft for canonical construction.');
  }

  const step = profileCoreDuration('transaction-finalize-representation', () =>
    snapshot.builder.finalize(undefined, options)
  );

  if (step) {
    applyTransactionSpecDocumentChangeStep(editor, step, {
      selectionMapping: 'representation',
    });
  }

  return step;
};

const getPendingOrphanedRoots = (editor: Editor): readonly string[] => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot) return [];

  const schema: InternalEditorSchemaApi = getEditorSchema(editor);
  const { builder, roots } = snapshot;
  const after = builder.value as EditorDocumentValue;
  const existsAfter = (root: string) =>
    root === MAIN_ROOT_KEY || Object.hasOwn(after.roots ?? {}, root);

  return schema.getOrphanedElementOwnedRoots({
    after: (root) => (existsAfter(root) ? builder.getIndex(root) : null),
    afterRoots: () => [MAIN_ROOT_KEY, ...Object.keys(after.roots ?? {})],
    before: (root) =>
      Object.hasOwn(roots, root)
        ? (lazyRootOf(roots, root) ?? DocumentIndex.fromValue(roots[root]))
        : null,
    beforeRoots: () => Object.keys(roots),
    changedRoots: changedRootsOf(builder.change),
    tracked: snapshot.contentSliceRoots,
  });
};

const dropOrphanedRoots = (
  editor: Editor,
  options: ApplyDocumentChangeOptions = {}
) => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot) return false;
  const { builder, roots } = snapshot;
  const after = builder.value as EditorDocumentValue;
  const orphaned = getPendingOrphanedRoots(editor);
  const caret = getTransactionSpecContext(editor)?.caret;
  const landed =
    caret?.selection && orphaned.includes(caret.root)
      ? landAfterRemovedHolder(
          editor,
          caret,
          builder.change,
          getChangeValue(roots, snapshot.records) as EditorDocumentValue,
          after
        )
      : null;

  for (const root of orphaned) {
    applyDocumentChangeStep(editor, builder.deleteRoot(root), options);
    snapshot.contentSliceRoots.delete(root);

    if (getCurrentSelectionRoot(editor) === root) {
      setCurrentSelection(editor, null, MAIN_ROOT_KEY);
    }
  }
  if (landed?.selection) setCurrentCaret(editor, landed);

  return orphaned.length > 0;
};

const validateContentSliceRoots = (editor: Editor) => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot || snapshot.contentSliceRoots.size === 0) return;
  const schema = getEditorSchema(editor);
  const value = snapshot.builder.value as EditorDocumentValue;

  for (const root of snapshot.contentSliceRoots) {
    schema.assertContentRoot(value, root);
  }
};

export const finalizeWithoutOrphanedRoots = (editor: Editor) => {
  dropOrphanedRoots(editor);
  validateContentSliceRoots(editor);
  finalizeTransactionRepresentation(editor);
  if (dropOrphanedRoots(editor)) finalizeTransactionRepresentation(editor);
};

const hasDocumentStateChanged = (
  editor: Editor,
  before: Readonly<Record<string, unknown>> | undefined,
  after: Readonly<Record<string, unknown>> | undefined
): boolean => {
  if (before === after) return false;

  const fields = getStateFieldMap(editor);
  const keys = new Set([
    ...Object.keys(before ?? {}),
    ...Object.keys(after ?? {}),
  ]);

  for (const key of keys) {
    const hadBefore = before !== undefined && Object.hasOwn(before, key);
    const hasAfter = after !== undefined && Object.hasOwn(after, key);

    if (hadBefore !== hasAfter) return true;
    if (!hadBefore) continue;

    const left = before[key];
    const right = after?.[key];
    const field = fields.get(key);

    if (field) {
      if (!stateFieldValuesEqual(field, left, right)) return true;
    } else if (!areLiveValuesEqual(left, right)) {
      return true;
    }
  }

  return false;
};

const finalizeTransactionSpecContext = (
  editor: Editor,
  context: TransactionSpecContext
): TransactionSpec => {
  const { snapshot } = context;

  reconcileStagedSharedFields(editor, snapshot, {
    notifyTransactionListeners: false,
  });
  finalizeTransactionRepresentation(editor);

  if (snapshot.pluginReconfigurations.size > 0) {
    throw new Error('Transaction specs cannot reconfigure editor plugins.');
  }

  const stateChanged = hasDocumentStateChanged(
    editor,
    snapshot.documentState,
    getDocumentState(editor)
  );

  if (
    stateChanged &&
    snapshot.effects.length === 0 &&
    snapshot.reason !== 'replace'
  ) {
    throw new Error(
      'Transaction spec state changes must be represented by typed effects.'
    );
  }

  const selectionAfter = getCurrentSelection(editor);
  const selectionAfterRoot = getCurrentSelectionRoot(editor);
  const selectionChanged =
    context.selectionWritten ||
    selectionAfterRoot !== snapshot.selectionRoot ||
    !areEditorJsonValuesEqual(selectionAfter, snapshot.selection);
  const changes = snapshot.builder.change;
  const spec = Object.freeze({
    annotations: Object.freeze(
      [...snapshot.annotations.values()].map((entry) =>
        Object.freeze({
          type: entry.type,
          value: cloneFrozen(entry.value),
        })
      )
    ),
    changes,
    effects: Object.freeze([...snapshot.effects]),
    kind: 'transaction' as const,
    ...(selectionChanged
      ? {
          selection: Object.freeze({
            ...(toPublicRoot(selectionAfterRoot)
              ? { root: toPublicRoot(selectionAfterRoot) }
              : {}),
            value: snapshotEditorJsonValue(selectionAfter, 'Editor value'),
          }),
        }
      : {}),
    tags: Object.freeze([...snapshot.tags]),
  }) as TransactionSpec;

  const originUpdateIds = new Set<object>([context.id]);
  const outerUpdateId = getActiveEditorUpdateId(editor);

  if (outerUpdateId) originUpdateIds.add(outerUpdateId);
  if (snapshot.appliedUpdateIds) {
    for (const id of snapshot.appliedUpdateIds) originUpdateIds.add(id);
  }

  TRANSACTION_SPEC_BASE.set(spec, {
    ...(context.parentId ? { context: context.parentId } : {}),
    draftEpoch: context.baseDraftEpoch,
    editor: getEditorRuntimeOwner(editor),
    ...(snapshot.groupingIntent !== undefined
      ? { groupingIntent: snapshot.groupingIntent }
      : {}),
    revision: context.baseRevision,
    updateIds: Object.freeze([...originUpdateIds]),
    ...(context.baseViewDocument
      ? { viewDocument: context.baseViewDocument }
      : {}),
  });
  if (snapshot.reason === 'replace') {
    TRANSACTION_SPEC_DOCUMENT_STATES.set(
      spec,
      copyDocumentState(getDocumentState(editor))
    );
  }
  if (snapshot.contentSliceRoots.size > 0) {
    TRANSACTION_SPEC_CONTENT_SLICE_ROOTS.set(
      spec,
      Object.freeze([...snapshot.contentSliceRoots])
    );
  }
  if (snapshot.deletedRoots.size > 0) {
    TRANSACTION_SPEC_DELETED_ROOTS.set(
      spec,
      Object.freeze([...snapshot.deletedRoots])
    );
  }
  if (snapshot.afterCommitHandlers.length > 0) {
    TRANSACTION_SPEC_AFTER_COMMIT_HANDLERS.set(
      spec,
      Object.freeze([...snapshot.afterCommitHandlers])
    );
  }
  PREPARED_TRANSACTION_SPECS.set(
    spec,
    Object.freeze({
      deferValidation: context.deferValidation,
      discardedNodeKeys: new Set(snapshot.discardedNodeKeys),
      document: snapshot.builder.prepare(changes, { classify: false }),
    })
  );
  if (
    context.specKeyOverlay &&
    (context.specKeyOverlay.stored.size > 0 ||
      context.specKeyOverlay.projected.size > 0)
  ) {
    TRANSACTION_SPEC_KEY_OVERLAYS.set(spec, context.specKeyOverlay);
  }
  const carried = carryCarets(editor, context.baseCaret, context.caret);

  if (carried) TRANSACTION_SPEC_CARETS.set(spec, carried);
  keepSpecTypedMarks(context, spec);
  recordSpecLanding(spec, context.lastSpecLanding);

  return spec;
};

/**
 * Whether a value is an opaque spec minted by this runtime.
 *
 * @internal
 */
export const isTransactionSpec = (value: unknown): value is TransactionSpec =>
  typeof value === 'object' &&
  value !== null &&
  TRANSACTION_SPEC_BASE.has(value as TransactionSpec);

/**
 * Materialize one detached spec as the full persisted document.
 *
 * @internal
 */
export const applyTransactionSpecToDocument = (
  editor: Editor,
  spec: TransactionSpec,
  value: EditorDocumentValue
): EditorDocumentValue => {
  const document = spec.changes.apply(value);

  if (!TRANSACTION_SPEC_DOCUMENT_STATES.has(spec)) return document;

  return createEditorDocumentValue({
    editor,
    fields: getStateFieldIdentityMap(editor),
    meta: TRANSACTION_SPEC_DOCUMENT_STATES.get(spec),
    records: getValueRecords(document),
    roots: rootsOfValue(document),
  });
};

const applyPreparedTransactionSpecChange = (
  editor: Editor,
  spec: TransactionSpec,
  options: ApplyDocumentChangeOptions
) => {
  const prepared = PREPARED_TRANSACTION_SPECS.get(spec);
  const snapshot = getTransactionSnapshot(editor);
  const context = getTransactionSpecContext(editor);
  const base = TRANSACTION_SPEC_BASE.get(spec);

  if (
    !prepared ||
    !snapshot ||
    !context ||
    !base ||
    base.draftEpoch !== context.draftEpoch
  ) {
    return false;
  }

  const step = profileCoreDuration('transaction-spec-adopt', () =>
    snapshot.builder.adopt(prepared.document)
  );

  if (!step) return false;

  if (prepared.deferValidation) snapshot.builder.requireValidation();

  for (const nodeKey of prepared.discardedNodeKeys) {
    snapshot.discardedNodeKeys.add(nodeKey);
  }

  applyTransactionSpecDocumentChangeStep(editor, step, options);

  return true;
};

const applyTransactionSpecContents = <V extends Value>(
  editor: Editor<V>,
  spec: TransactionSpec
) => {
  const keyOverlay = TRANSACTION_SPEC_KEY_OVERLAYS.get(spec);

  if (keyOverlay) {
    const owner = getEditorRuntimeOwner(editor);
    const activeContext = getTransactionSpecContext(owner);

    if (activeContext && !activeContext.specKeyOverlay) {
      activeContext.specKeyOverlay = createSpecNodeKeyOverlay();
      syncActiveSpecKeyOverlay(owner);
    }
    promoteSpecNodeKeyOverlay(owner, keyOverlay);
  }

  const landing = TRANSACTION_SPEC_LANDINGS.get(spec);
  const carried = TRANSACTION_SPEC_CARETS.get(spec);
  const options = {
    ...(carried ? { carried } : {}),
    ...(spec.selection
      ? {
          selection: {
            root: toInternalRoot(spec.selection.root),
            value: spec.selection.value,
          },
        }
      : {}),
    ...(landing
      ? {
          beforeListeners: () => {
            const snapshot = getDefined(getTransactionSnapshot(editor));
            const track = trackDraftSpans(
              snapshot,
              snapshot.builder,
              landing.root,
              [landing.span]
            );
            const context = getTransactionSpecContext(editor);

            APPLIED_SPEC_LANDINGS.set(spec, track);
            if (context) context.lastSpecLanding = track;
          },
        }
      : {}),
  };

  const specBase = TRANSACTION_SPEC_BASE.get(spec);
  const applySpecChange = () => {
    if (!spec.changes.empty) {
      if (!applyPreparedTransactionSpecChange(editor, spec, options)) {
        applyDocumentChange(editor, spec.changes, options);
      }
    } else if (spec.selection) {
      setCurrentSelection(
        editor,
        spec.selection.value,
        toInternalRoot(spec.selection.root)
      );
      syncImplicitTargetToCurrentSelection(editor);
    }
  };

  // Applying a spec places nothing: it installs the placements it made.
  withoutPlacement(editor, () => {
    if (specBase?.groupingIntent?.kind === 'text-insert') {
      withHistoryTextInsertIntent(editor, applySpecChange);
    } else {
      applySpecChange();
    }
  });

  if (PLACING_SPECS.has(spec)) countPlacement(editor);

  const context = getTransactionSpecContext(editor);

  if (context && spec.selection) markSelectionPlaced(context);
  if (context && carried) {
    setDraftCaret(editor, landCarets(editor, context.caret, carried));
  }
  landSpecTypedMarks(editor, spec);

  if (TRANSACTION_SPEC_DOCUMENT_STATES.has(spec)) {
    const nextState = TRANSACTION_SPEC_DOCUMENT_STATES.get(spec);
    const previousState = getDocumentState(editor) ?? {};
    const next = nextState ?? {};

    for (const key of new Set([
      ...Object.keys(previousState),
      ...Object.keys(next),
    ])) {
      setStateValueByKey(editor, key, getOwnStateValue(next, key));
    }
    const snapshot = getTransactionSnapshot(editor);

    if (snapshot) snapshot.reason = 'replace';
  }
  const contentSliceRoots = TRANSACTION_SPEC_CONTENT_SLICE_ROOTS.get(spec);
  const deletedRoots = TRANSACTION_SPEC_DELETED_ROOTS.get(spec);
  const snapshot = getTransactionSnapshot(editor);

  if (contentSliceRoots && snapshot) {
    for (const root of contentSliceRoots) snapshot.contentSliceRoots.add(root);
  }
  if (deletedRoots && snapshot) {
    for (const root of deletedRoots) snapshot.deletedRoots.add(root);
  }
  if (
    specBase?.groupingIntent !== undefined &&
    specBase.groupingIntent?.kind !== 'text-insert' &&
    snapshot &&
    (snapshot.textInsertIntentDepth ?? 0) === 0
  ) {
    snapshot.groupingIntent = combineHistoryGroupingIntent(
      snapshot.groupingIntent,
      specBase.groupingIntent
    );
  }

  const specRegisterKeys = new Set(
    getV4RegisterSteps(spec.changes).map((step) => step.id)
  );
  const installedFields =
    specRegisterKeys.size > 0 ? getStateFieldMap(editor) : undefined;

  for (const effect of spec.effects) {
    let appliedBySpecRegister = false;

    if (snapshot && installedFields) {
      for (const key of specRegisterKeys) {
        const field = installedFields.get(key);

        if (
          field?.collab === 'shared' &&
          Object.is(effect.type, field.effect)
        ) {
          snapshot.effects.push(createEditorEffect(effect.type, effect.value));
          markTransactionChanged(editor);
          appliedBySpecRegister = true;
          break;
        }
      }
    }

    if (!appliedBySpecRegister) {
      emitAnyEditorEffect(editor, effect.type, effect.value);
    }
  }

  const afterCommitHandlers = TRANSACTION_SPEC_AFTER_COMMIT_HANDLERS.get(spec);

  if (afterCommitHandlers && snapshot) {
    snapshot.afterCommitHandlers.push(...afterCommitHandlers);
  }

  if (specBase?.updateIds && snapshot) {
    snapshot.appliedUpdateIds ??= new Set();
    for (const id of specBase.updateIds) snapshot.appliedUpdateIds.add(id);
  }

  if (spec.annotations.length > 0 || spec.tags.length > 0) {
    const tx = getUpdateView(editor);

    for (const annotation of spec.annotations) {
      tx.annotations.set(annotation.type, annotation.value);
    }
    for (const tag of spec.tags) {
      tx.tags.add(tag);
    }
  }
};

const buildTransactionSpec = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: Editor<V, TPlugins>,
  fn: (transaction: EditorTransactionSpecBuilder<V, TPlugins>) => void,
  baseSpec?: TransactionSpec,
  options?: Parameters<typeof createTransactionSpecContext>[1]
): TransactionSpec => {
  if (baseSpec) assertTransactionSpecBase(editor, baseSpec);

  return countingSpecPlacements(editor, () => {
    const context = profileCoreDuration('transaction-spec-context', () =>
      createTransactionSpecContext(editor, options)
    );

    try {
      if (baseSpec) applyTransactionSpecContents(editor, baseSpec);
      profileCoreDuration('transaction-spec-callback', () => {
        const author: (
          transaction: EditorTransactionSpecBuilder<V, TPlugins>
        ) => unknown = fn;

        assertSynchronousTransactionAuthorResult(author(getUpdateView(editor)));
      });

      const spec = profileCoreDuration('transaction-spec-finalize', () =>
        finalizeTransactionSpecContext(editor, context)
      );

      if (baseSpec) TRANSACTION_SPEC_PARENT.set(spec, baseSpec);

      return spec;
    } finally {
      disposeTransactionSpecContext(editor, context);
    }
  });
};

/**
 * Whether a spec explicitly continues one delegated ancestor.
 *
 * @internal
 */
export const isTransactionSpecContinuation = (
  candidate: TransactionSpec,
  ancestor: TransactionSpec
) => {
  let current = TRANSACTION_SPEC_PARENT.get(candidate);

  while (current) {
    if (current === ancestor) return true;

    current = TRANSACTION_SPEC_PARENT.get(current);
  }

  return false;
};

/** Build a frozen transaction spec against the current committed or draft state. */
export const createTransactionSpec = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: Editor<V, TPlugins>,
  fn: (transaction: EditorTransactionSpecBuilder<V, TPlugins>) => void
): TransactionSpec => buildTransactionSpec(editor, fn);

/** Continue a spec from the same editor revision on one isolated draft. */
export const extendTransactionSpec = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: Editor<V, TPlugins>,
  base: TransactionSpec,
  fn: (transaction: EditorTransactionSpecBuilder<V, TPlugins>) => void
): TransactionSpec => buildTransactionSpec(editor, fn, base);

/**
 * Continue command dispatch against one prepared immutable spec.
 *
 * @internal
 */
export const continueTransactionSpec = (
  editor: Editor,
  prefix: TransactionSpec,
  run: () => false | TransactionSpec
): false | TransactionSpec => {
  assertTransactionSpecBase(editor, prefix);

  return countingSpecPlacements(editor, () => {
    const context = createTransactionSpecContext(editor);

    try {
      applyTransactionSpecContents(editor, prefix);
      const result = run();

      if (result === false) return false;

      assertTransactionSpecBase(editor, result);
      applyTransactionSpecContents(editor, result);

      return finalizeTransactionSpecContext(editor, context);
    } finally {
      disposeTransactionSpecContext(editor, context);
    }
  });
};

const discardTransactionSpecPrefix = (
  editor: Editor,
  prefix: TransactionSpec,
  result: TransactionSpec
): TransactionSpec => {
  const inverse = prefix.changes.invert(getEditorDocumentValue(editor));
  const effects = result.effects.flatMap((effect) => {
    const mapped = prefix.changes.empty ? effect : mapEffect(effect, inverse);

    return mapped ? [mapped] : [];
  });
  const rebased = createTransactionSpec(editor, (tx) => {
    for (const annotation of result.annotations) {
      tx.annotations.set(annotation.type, annotation.value);
    }
    for (const effect of effects) {
      emitAnyEditorEffect(editor, effect.type, effect.value);
    }
    for (const tag of result.tags) tx.tags.add(tag);
  });
  const afterCommitHandlers =
    TRANSACTION_SPEC_AFTER_COMMIT_HANDLERS.get(result);

  if (afterCommitHandlers) {
    TRANSACTION_SPEC_AFTER_COMMIT_HANDLERS.set(rebased, afterCommitHandlers);
  }

  const resultUpdateIds = TRANSACTION_SPEC_BASE.get(result)?.updateIds;

  if (resultUpdateIds?.length) {
    const rebasedBase = TRANSACTION_SPEC_BASE.get(rebased);

    if (rebasedBase) {
      const mergedIds = new Set<object>(rebasedBase.updateIds);

      for (const id of resultUpdateIds) mergedIds.add(id);
      TRANSACTION_SPEC_BASE.set(rebased, {
        ...rebasedBase,
        updateIds: Object.freeze([...mergedIds]),
      });
    }
  }

  return rebased;
};

/**
 * Continue command dispatch against a prefix that stands only when the
 * continuation changes the document.
 *
 * @internal
 */
export const continueTransactionSpecOrDiscardPrefix = (
  editor: Editor,
  prefix: TransactionSpec,
  run: () => false | TransactionSpec
): false | TransactionSpec => {
  const unchanged: { result?: TransactionSpec } = {};
  const spec = continueTransactionSpec(editor, prefix, () => {
    const result = run();

    if (result && result.changes.empty) unchanged.result = result;

    return result;
  });

  return unchanged.result
    ? discardTransactionSpecPrefix(editor, prefix, unchanged.result)
    : spec;
};

/** Apply one transaction spec inside the dispatcher's active transaction. */
export const applyTransactionSpec = <V extends Value>(
  editor: Editor<V>,
  spec: TransactionSpec
) => {
  if (!isInTransaction(editor)) {
    throw new Error('Transaction specs can only be applied during dispatch.');
  }
  const framed = FRAMED_SPECS.get(spec);

  if (framed && !isInCommandFrame(editor)) {
    const applied = runInEditorCommandFrame(
      editor,
      () => () => {
        applyTransactionSpecContents(editor, spec);
        return true;
      },
      framed
    );

    if (applied === null) {
      throw new Error('A spec evaluated in a frame needs its frame.');
    }
    return;
  }
  assertTransactionSpecBase(editor, spec);
  applyTransactionSpecContents(editor, spec);
};

const CORRECTION_VIEW_OF_UPDATE_VIEW = new WeakMap<object, object>();

export const getCorrectionUpdateView = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>
): EditorCorrectionTransaction<V, TPlugins> => {
  const tx = getUpdateView(editor);
  const kept = CORRECTION_VIEW_OF_UPDATE_VIEW.get(tx);

  if (kept) return kept as EditorCorrectionTransaction<V, TPlugins>;

  const txRecord = tx as unknown as Record<string, unknown>;
  const view: Record<string, unknown> = {
    anchor: tx.anchor,
    blocks: tx.blocks,
    break: tx.break,
    fragment: tx.fragment,
    marks: tx.marks,
    nodes: tx.nodes,
    schema: tx.schema,
    selection: tx.selection,
    slice: tx.slice,
    tags: tx.tags,
    text: tx.text,
    value: tx.value,
  };

  for (const groupName of getPluginRegistry(editor).txGroups.keys()) {
    if (groupName in view) continue;
    Object.defineProperty(view, groupName, {
      enumerable: true,
      get: () => txRecord[groupName],
    });
  }
  CORRECTION_VIEW_OF_UPDATE_VIEW.set(tx, Object.freeze(view));
  LAZY_UPDATE_GROUP_VIEWS.add(view);

  return view as EditorCorrectionTransaction<V, TPlugins>;
};

export const readEditorStored = <T>(editor: Editor, fn: () => T): T => {
  const owner = getEditorRuntimeOwner(editor);
  const exitRead = enterEditorRead(owner);
  const restoreDraft =
    (TRANSACTION_SPEC_DRAFT_READ_DEPTH.get(owner) ?? 0) === 0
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
    (TRANSACTION_SPEC_DRAFT_READ_DEPTH.get(owner) ?? 0) === 0
      ? suspendTransactionSpecDraft(owner)
      : () => {};

  try {
    return withActiveReadViewScope(editor, undefined, () =>
      withEditorDocumentProjection(editor, undefined, () =>
        withAuthoredViewRead(editor, editor, () => fn(getStateView(editor)))
      )
    );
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
  if ((TRANSACTION_SPEC_CONTEXTS.get(owner)?.length ?? 0) > 0) {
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
      () => fn(getUpdateView(editor), getUpdateContext(editor)),
      {
        authority: 'update',
        ignoreGuardRefusals: options.ignoreGuardRefusals,
        onAdmission: options.onAdmission,
        onRefusal: options.onRefusal,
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
export type AdmittedRepair = Readonly<{
  base: EditorDocumentValue;
  repair: DocumentChange;
}>;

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
    fn(getUpdateView(owner), getUpdateContext(owner));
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

  const previousRoot = getCurrentChildrenRoot(editor);
  const previousChildren = getStoredChildrenSource(editor);
  const previousRoots = getEditorDocumentRoots(editor);

  if (
    previousRoot === targetRoot &&
    Object.hasOwn(previousRoots, previousRoot) &&
    rootSourceOf(previousRoots, previousRoot) === previousChildren
  ) {
    return undefined;
  }

  const hadTargetRoot = Object.hasOwn(previousRoots, targetRoot);

  ROOTS.set(editor, previousRoots);
  CHILDREN.set(editor, rootSourceOf(previousRoots, targetRoot));
  CURRENT_CHILDREN_ROOT.set(editor, targetRoot);
  const restoreScope = pushActiveScopeFrame(owner, {
    activeChildrenRoot: targetRoot,
  });

  return () => {
    const currentRoots = ROOTS.get(editor) ?? previousRoots;
    const nextRoots =
      hadTargetRoot || Object.hasOwn(currentRoots, targetRoot)
        ? getEditorDocumentRoots(editor)
        : previousRoots;
    CHILDREN.set(editor, rootSourceOf(nextRoots, previousRoot));
    ROOTS.set(editor, nextRoots);
    CURRENT_CHILDREN_ROOT.set(editor, previousRoot);
    restoreScope();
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

        correctDocument(editor, {
          force: true,
        });
      });
    });
  }
};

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

export const deleteEditorRoot = (
  editor: Editor,
  root: string | null | undefined
) => {
  const targetRoot = root ?? MAIN_ROOT_KEY;

  if (targetRoot === MAIN_ROOT_KEY) {
    return;
  }

  const currentRoots = getEditorDocumentRoots(editor);

  if (!Object.hasOwn(currentRoots, targetRoot)) {
    return;
  }

  if (!getTransactionSpecContext(editor)) {
    throw new Error('Editor roots can only change inside editor.update.');
  }

  applyDocumentChangeStep(
    editor,
    getActiveDocumentChangeBuilder(editor).deleteRoot(targetRoot)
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
    rootChildren: (root) => getEditorRootChildren(owner, root),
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

const MOVING = new WeakSet<Editor>();

type TypedMarks = Readonly<{
  marks: EditorMarks;
  offset: number;
  path: Path;
  root: string;
  text: PliteNode | null;
}>;

const TYPED_MARKS = new WeakMap<Editor, TypedMarks>();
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
  const owner = getEditorRuntimeOwner(editor);

  if (MOVING.has(owner)) return run();
  MOVING.add(owner);
  try {
    return run();
  } finally {
    MOVING.delete(owner);
  }
};

const storeCaret = (editor: Editor, caret: SettledCaret) => {
  const context = getTransactionSpecContext(editor);
  const { root, selection, session, inSetRoot } = caret;

  if (context) {
    context.caret = { ...context.caret, root, selection, session, inSetRoot };
  } else {
    setSelectionStateCaret(editor, { root, selection, session, inSetRoot });
  }
};

const setSelectionValue = (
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
      MOVING.has(owner) ? 'move' : 'place'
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
  const draft = TRANSACTION_SPEC_CONTEXTS.get(owner)?.findLast((context) =>
    DRAFT_TYPED_MARKS.has(context)
  );

  return draft ? DRAFT_TYPED_MARKS.get(draft) : TYPED_MARKS.get(owner);
};

const writeTypedRecord = (owner: Editor, typed: TypedMarks | null) => {
  const context = getTransactionSpecContext(owner);

  if (context) DRAFT_TYPED_MARKS.set(context, typed);
  else if (typed) TYPED_MARKS.set(owner, typed);
  else TYPED_MARKS.delete(owner);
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
    (getTypedMarks(owner) ? null : getSelectionMarks(owner))
  );
};

const keepSpecTypedMarks = (
  context: TransactionSpecContext,
  spec: TransactionSpec
) => {
  const typed = DRAFT_TYPED_MARKS.get(context);

  if (typed !== undefined) SPEC_TYPED_MARKS.set(spec, typed);
};

const landSpecTypedMarks = (editor: Editor, spec: TransactionSpec) => {
  const typed = SPEC_TYPED_MARKS.get(spec);

  if (typed !== undefined) {
    writeTypedRecord(getEditorRuntimeOwner(editor), typed);
  }
};

const publishTypedMarks = (editor: Editor, context: TransactionSpecContext) => {
  const owner = getEditorRuntimeOwner(editor);
  const typed = DRAFT_TYPED_MARKS.get(context);

  if (typed !== undefined) writeTypedRecord(owner, typed);
  if (
    TYPED_MARKS.has(owner) &&
    !getTransactionSpecContext(owner) &&
    !getTypedMarks(owner)
  ) {
    TYPED_MARKS.delete(owner);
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

  return context
    ? context.caret.selection
    : frame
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

export const evaluateSchemaCanWrap = <V extends Value>(
  editor: Editor<V>,
  element: Element,
  options: Readonly<{
    at?: Location;
    replace?: boolean;
    root?: RootKey;
    split?: boolean;
  }> = {}
): boolean => {
  const run = (): boolean => {
    if (options.root !== undefined) {
      assertDocumentRootKey(options.root);
    }
    const owner = getEditorRuntimeOwner(editor);
    const scopedRoot =
      options.root ??
      getActiveScopeFrame(owner).viewReadRoot ??
      getActiveUpdateRoot(owner);
    const target =
      options.at ??
      (scopedRoot !== undefined
        ? withEditorViewSelectionRead(editor, scopedRoot, () =>
            getCurrentSelection(editor)
          )
        : getCurrentSelection(editor));

    if (!target || SelectionApi.isNode(target)) return false;

    if (options.root !== undefined) {
      const explicitRoot = options.root;

      return withRoutedCallerScope(editor, () =>
        withEditorRootChildren(editor, explicitRoot, () =>
          hasLocationPath(editor, target)
            ? canWrapAtTarget(
                editor as unknown as Editor,
                element,
                stripLocationRoots(target),
                {
                  replace: options.replace,
                  root: explicitRoot,
                  split: options.split,
                }
              )
            : false
        )
      );
    }

    return withLocationRootRead(
      editor,
      target,
      () =>
        hasLocationPath(editor, target)
          ? canWrapAtTarget(
              editor as unknown as Editor,
              element,
              stripLocationRoots(target),
              {
                replace: options.replace,
                root: getCurrentChildrenRoot(editor),
                split: options.split,
              }
            )
          : false,
      { selectionFallback: options.at === undefined }
    );
  };

  return withActiveSchemaReadScope(editor, run);
};

export const getCurrentSelection = (editor: Editor): SettledSelection =>
  cloneValue(readCurrentSelection(editor));

export const getCurrentSelectionRoot = (editor: Editor): string => {
  const owner = getEditorRuntimeOwner(editor);

  return (
    getTransactionSpecContext(owner)?.caret.root ??
    getActiveScopeFrame(owner).readSelection?.root ??
    getSelectionStateCaret(owner).root
  );
};

const getCurrentCaret = (editor: Editor): SettledCaret => {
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
): string =>
  (SelectionApi.isNode(selection)
    ? selection.root
    : (selection.anchor.root ?? selection.focus.root)) ??
  getCurrentSelectionRoot(editor);

export const getBaseCallRoot = (editor: Editor): string =>
  readCurrentSelection(editor) ||
  getTransactionSnapshot(editor)?.selectionInDroppedRoot
    ? getCurrentSelectionRoot(editor)
    : MAIN_ROOT_KEY;

export const getActiveCaretRoot = (editor: Editor): string | null => {
  const owner = getEditorRuntimeOwner(editor);
  const committed = getSelectionStateCaret(owner);

  return committed.selection ? committed.root : null;
};

type ActiveCaretRootWatch = {
  readonly listeners: Set<() => void>;
  root: string | null;
  readonly stopOwner: () => void;
};

const ACTIVE_CARET_ROOT_WATCHES = new WeakMap<Editor, ActiveCaretRootWatch>();

const publishActiveCaretRoot = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);
  const watch = ACTIVE_CARET_ROOT_WATCHES.get(owner);

  if (!watch) return;

  const nextRoot = getActiveCaretRoot(owner);

  if (watch.root === nextRoot) return;
  watch.root = nextRoot;
  notifyObservers(owner, watch.listeners, 'commit-listener', (listener) =>
    listener()
  );
};

export const subscribeActiveCaretRoot = (
  editor: Editor,
  listener: () => void
) => {
  const owner = getEditorRuntimeOwner(editor);
  const watch = ACTIVE_CARET_ROOT_WATCHES.get(owner) ?? {
    listeners: new Set<() => void>(),
    root: getActiveCaretRoot(owner),
    stopOwner: subscribeCaretOwner(owner, () => publishActiveCaretRoot(owner)),
  };

  ACTIVE_CARET_ROOT_WATCHES.set(owner, watch);
  watch.listeners.add(listener);

  return () => {
    watch.listeners.delete(listener);
    if (
      watch.listeners.size > 0 ||
      ACTIVE_CARET_ROOT_WATCHES.get(owner) !== watch
    ) {
      return;
    }
    watch.stopOwner();
    ACTIVE_CARET_ROOT_WATCHES.delete(owner);
  };
};

type CaretTarget = Readonly<{ root: string; view: CaretPair | null }>;

type CaretTargetWatch = {
  readonly listeners: Set<() => void>;
  readonly stopOwner: () => void;
  target: CaretTarget;
};

const CARET_TARGET_WATCHES = new WeakMap<Editor, CaretTargetWatch>();

const readCaretTarget = (owner: Editor): CaretTarget => ({
  root: getBaseCallRoot(owner),
  view: getCommittedCarets(owner).owner,
});

const publishCaretTarget = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);
  const watch = CARET_TARGET_WATCHES.get(owner);

  if (!watch) return;

  const previous = watch.target;
  const target = readCaretTarget(owner);

  if (previous.root === target.root && samePair(previous.view, target.view)) {
    return;
  }
  watch.target = target;
  notifyObservers(owner, watch.listeners, 'commit-listener', (listener) =>
    listener()
  );
};

export const subscribeCaretTarget = (editor: Editor, listener: () => void) => {
  const owner = getEditorRuntimeOwner(editor);
  const watch = CARET_TARGET_WATCHES.get(owner) ?? {
    listeners: new Set<() => void>(),
    stopOwner: subscribeCaretOwner(owner, () => publishCaretTarget(owner)),
    target: readCaretTarget(owner),
  };

  CARET_TARGET_WATCHES.set(owner, watch);
  watch.listeners.add(listener);

  return () => {
    watch.listeners.delete(listener);
    if (watch.listeners.size > 0 || CARET_TARGET_WATCHES.get(owner) !== watch) {
      return;
    }
    watch.stopOwner();
    CARET_TARGET_WATCHES.delete(owner);
  };
};

const selectionPositionEquals = (left: Selection, right: Selection) => {
  const withoutPendingMarks = (selection: Selection) => {
    if (!SelectionApi.isText(selection)) return selection;

    const { marks: _marks, ...position } = selection;

    return position;
  };

  return SelectionApi.equals(
    withoutPendingMarks(left),
    withoutPendingMarks(right)
  );
};

export const getEditorViewState = (
  editor: AnyPluginEditor,
  key: 'composing' | 'focused' | 'readOnly'
): boolean => {
  const { getViewState } = getEditorRuntime(editor);

  if (getViewState) return getViewState(key);

  if (key === 'composing') return EDITOR_COMPOSING.get(editor) ?? false;
  if (key === 'focused') return EDITOR_FOCUSED.get(editor) ?? false;

  return EDITOR_READ_ONLY.get(editor) ?? false;
};

const writeEditorViewStateFlag = (
  editor: AnyPluginEditor,
  key: 'composing' | 'focused' | 'readOnly',
  value: boolean,
  fallback: WeakMap<AnyPluginEditor, boolean>
) => {
  const { setViewState } = getEditorRuntime(editor);

  if (setViewState) return setViewState(key, value);
  if ((fallback.get(editor) ?? false) === value) return false;
  fallback.set(editor, value);

  return true;
};

const setEditorViewStateFlag = (
  editor: AnyPluginEditor,
  key: 'composing' | 'focused',
  value: boolean,
  fallback: WeakMap<AnyPluginEditor, boolean>
) => {
  const changed = writeEditorViewStateFlag(editor, key, value, fallback);

  if (changed) notifyEditorViewState(editor, key);

  return changed;
};

export const isEditorCompositionPending = (editor: AnyPluginEditor) =>
  (EDITOR_COMPOSITION_PENDING.get(getEditorRuntime(editor))?.size ?? 0) > 0;

const recordPresentationComposing = (editor: AnyPluginEditor) => {
  // A view that follows another answers composition from that view, which
  // records its own.
  if (getEditorRuntime(editor).policySource?.follows) return;

  const composing =
    editor.read.view.isComposing() || isEditorCompositionPending(editor);
  const runtime = getEditorRuntime(editor);

  setOwnerComposing(getEditorRuntimeOwner(editor), runtime, composing);

  if (setPresentationComposing(presentationOf(editor), runtime, composing)) {
    notifyPresentationViewState(editor, 'composition');
  }
};

export const isOwnerComposing = (editor: AnyPluginEditor) =>
  isOwnerComposingState(getEditorRuntimeOwner(editor));

export const subscribeOwnerComposition = (
  editor: AnyPluginEditor,
  listener: () => void
) => subscribeOwnerComposingState(getEditorRuntimeOwner(editor), listener);

export const isPresentationComposing = (editor: AnyPluginEditor) =>
  isComposingPresentation(presentationOf(editor));

export const subscribePresentationComposition = (
  editor: AnyPluginEditor,
  listener: () => void
) =>
  listenToViewState(presentationOf(editor), (change) => {
    if (change === 'composition') listener();
  });

export const setEditorComposing = (
  editor: AnyPluginEditor,
  composing: boolean
) => {
  setEditorViewStateFlag(editor, 'composing', composing, EDITOR_COMPOSING);
  recordPresentationComposing(editor);
};

export const setEditorCompositionPending = (
  editor: AnyPluginEditor,
  input: object,
  pending: boolean
) => {
  if (isDocumentView(editor)) return;

  const runtime = getEditorRuntime(editor);
  const inputs = EDITOR_COMPOSITION_PENDING.get(runtime) ?? new Set();
  const was = inputs.size > 0;

  if (pending) inputs.add(input);
  else inputs.delete(input);
  EDITOR_COMPOSITION_PENDING.set(runtime, inputs);
  if (was !== inputs.size > 0) notifyEditorViewState(editor, 'composition');
  recordPresentationComposing(editor);
};

export const setEditorFocused = (editor: AnyPluginEditor, focused: boolean) => {
  setEditorViewStateFlag(editor, 'focused', focused, EDITOR_FOCUSED);
};

const normalizeEditorMaxLength = (maxLength: number | undefined) => {
  if (maxLength === undefined) {
    return undefined;
  }

  if (!Number.isSafeInteger(maxLength) || maxLength < 0) {
    throw new Error('maxLength must be a non-negative safe integer.');
  }

  return maxLength;
};

export const getEditorMaxLength = (editor: object): number | undefined =>
  EDITOR_MAX_LENGTH.get(
    STATE_VIEW_OWNERS.get(editor) ?? getEditorRuntimeOwner(editor as Editor)
  );

/** @internal */
export const setEditorMaxLength = (
  editor: AnyPluginEditor,
  maxLength: number | undefined
) => {
  EDITOR_MAX_LENGTH.set(editor, normalizeEditorMaxLength(maxLength));
};

const reportReadOnlyChange = <T>(
  editor: AnyPluginEditor,
  change: () => T
): T => {
  const wasReadOnly = editor.read.view.isReadOnly();
  const result = change();

  if (editor.read.view.isReadOnly() !== wasReadOnly) {
    notifyEditorViewState(editor, 'readOnly');
  }

  return result;
};

const OWN_READ_ONLY_LISTENERS = new WeakMap<
  object,
  (readOnly: boolean) => void
>();

export const onOwnViewReadOnlyChange = (
  editor: AnyPluginEditor,
  listener: (readOnly: boolean) => void
) => {
  OWN_READ_ONLY_LISTENERS.set(getEditorRuntime(editor), listener);
};

export const isModelEditorReadOnly = (editor: AnyPluginEditor): boolean =>
  EDITOR_READ_ONLY.get(getEditorRuntimeOwner(editor)) ?? false;

export const setEditorReadOnly = (
  editor: AnyPluginEditor,
  readOnly: boolean
) => {
  reportReadOnlyChange(editor, () => {
    const changed = writeEditorViewStateFlag(
      editor,
      'readOnly',
      readOnly,
      EDITOR_READ_ONLY
    );

    if (changed) {
      OWN_READ_ONLY_LISTENERS.get(getEditorRuntime(editor))?.(readOnly);
    }

    return changed;
  });
};

const presentationOf = (editor: AnyPluginEditor) =>
  getEditorRuntime(editor).presentation ??
  getBaseViewPresentation(getEditorRuntimeOwner(editor));

/**
 * Put the editor root that shows this view in Viewing, or take it out. Every
 * view of that editor root, nested ones included, turns read-only at once,
 * while another editor root of the same editor keeps its own Mode. A lock
 * from `setEditorReadOnly` stays on its view and the views nested in it, and
 * leaving Viewing keeps it. An editor that no editor root shows, such as the
 * one `createEditor` returns, has only that lock, so on that editor Viewing
 * is the lock `setEditorReadOnly` writes and leaving Viewing unlocks it.
 */
export const setEditorViewing = (editor: AnyPluginEditor, viewing: boolean) => {
  const runtime = getEditorRuntime(editor);

  assertWritablePresentationMode(runtime, 'viewing');

  const { presentation } = runtime;

  if (!presentation) {
    setEditorReadOnly(editor, viewing);

    return;
  }
  if (setPresentationViewing(presentation, viewing)) {
    notifyPresentationViewState(editor, 'readOnly');
  }
};

export const registerEditorSurface = (
  editor: AnyPluginEditor,
  readOnly: boolean
) => {
  const { registerSurface } = getEditorRuntime(editor);

  if (!registerSurface) return () => {};

  const report = <T>(change: () => T) =>
    reportReadOnlyChange(editor, () => reportShownChange(editor, change));
  const release = report(() => registerSurface(readOnly));

  return () => report(release);
};

export const hasEditorSurface = (editor: AnyPluginEditor): boolean =>
  getEditorRuntime(editor).hasSurface?.() ?? false;

type ViewStateNotice = Readonly<{
  change: EditorViewStateChange;
  editor: AnyPluginEditor;
}>;

const PENDING_VIEW_STATE_NOTICES = new WeakMap<object, Set<ViewStateNotice>>();

const deliverViewStateNotice = (channel: object, notice: ViewStateNotice) => {
  if (!PENDING_VIEW_STATE_NOTICES.get(channel)?.delete(notice)) return;

  const lifetime = getEditorLifetime(notice.editor);

  if (lifetime === 'destroyed' || lifetime === 'released') return;

  for (const listeners of [EDITOR_VIEW_STATE_LISTENERS, VIEW_STATE_FOLLOWS]) {
    notifyObservers(
      notice.editor,
      listeners.get(channel),
      'commit-listener',
      (listener) => listener(notice.change)
    );
  }
};

const notifyViewStateChannel = (
  editor: AnyPluginEditor,
  channel: object,
  change: EditorViewStateChange
) => {
  if (
    !EDITOR_VIEW_STATE_LISTENERS.get(channel)?.size &&
    !VIEW_STATE_FOLLOWS.get(channel)?.size
  ) {
    return;
  }

  const notice = { change, editor };
  const pending = PENDING_VIEW_STATE_NOTICES.get(channel) ?? new Set();

  pending.add(notice);
  PENDING_VIEW_STATE_NOTICES.set(channel, pending);
  scheduleMicrotask(() => deliverViewStateNotice(channel, notice));
};

const PENDING_SWITCH_NOTICES = new Set<() => void>();

export const flushEditorViewState = (editor: AnyPluginEditor) => {
  const channel = getEditorRuntime(editor);

  flushRootTargets();

  const channels =
    channel.ownerRuntime && channel.ownerRuntime !== channel
      ? [channel, channel.ownerRuntime]
      : [channel];
  let delivered = false;

  for (const current of channels) {
    const notices = [...(PENDING_VIEW_STATE_NOTICES.get(current) ?? [])];

    for (const notice of notices) {
      deliverViewStateNotice(current, notice);
      delivered = true;
    }
  }

  if (!delivered) return;

  for (const tell of [...PENDING_SWITCH_NOTICES]) tell();
};

export const notifyEditorViewState = (
  editor: AnyPluginEditor,
  change: EditorViewStateChange
) => notifyViewStateChannel(editor, getEditorRuntime(editor), change);

export const notifyPresentationViewState = (
  editor: AnyPluginEditor,
  change: EditorViewStateChange
) => notifyViewStateChannel(editor, presentationOf(editor), change);

const policyChannels = (
  runtime: Pick<
    InternalEditorRuntime,
    'mountedIn' | 'ownerRuntime' | 'presentation'
  >,
  presentation = runtime.presentation
) => {
  const channels = new Set<object>(presentation ? [presentation] : []);

  if (runtime.ownerRuntime && runtime.ownerRuntime !== runtime) {
    channels.add(runtime.ownerRuntime);
  }

  for (let next = runtime.mountedIn; next; next = next.mountedIn) {
    channels.add(next);
    if (next.presentation) channels.add(next.presentation);
  }

  return channels;
};

const isPolicyChange = (change: EditorViewStateChange) =>
  change === 'authored' || change === 'readOnly';

const listenToViewState = (
  runtime: object,
  listener: (change: EditorViewStateChange) => void,
  registry = EDITOR_VIEW_STATE_LISTENERS
) => {
  const listeners = registry.get(runtime) ?? new Set();

  listeners.add(listener);
  registry.set(runtime, listeners);

  return () => {
    listeners.delete(listener);

    if (listeners.size === 0) {
      registry.delete(runtime);
    }
  };
};

type PolicyFollower = Readonly<{
  hearFocus: (key: keyof ViewFocus, now: boolean) => void;
  hearPolicy: (change: EditorViewStateChange) => void;
  hearSwitch: () => void;
}>;

const POLICY_FOLLOWS = new WeakMap<
  ViewPolicySource,
  Readonly<{ followers: Set<PolicyFollower>; stop: () => void }>
>();

const startPolicyFollow = (
  source: ViewPolicySource,
  followers: ReadonlySet<PolicyFollower>
) => {
  const tell = (hear: (follower: PolicyFollower) => void) => {
    for (const follower of [...followers]) {
      if (followers.has(follower)) hear(follower);
    }
  };
  const tellSwitch = () => tell((follower) => follower.hearSwitch());
  const follow = (target: InternalEditorRuntime | undefined) => {
    if (!target) return () => {};

    // The source names its next view before its switch notice arrives, so a
    // notice from the view it stopped naming counts as that switch, which has
    // the listener read both policies.
    const hearTarget = (change: EditorViewStateChange) => {
      if (!isPolicyChange(change)) return;

      if (source.current() === target) {
        tell((follower) => follower.hearPolicy(change));
      } else {
        tellSwitch();
      }
    };
    const stops = [target, ...policyChannels(target)].map((channel) =>
      listenToViewState(channel, hearTarget, VIEW_STATE_FOLLOWS)
    );

    stops.push(
      joinPolicyFollow(target, {
        hearFocus: source.follows
          ? (change) => {
              const now = source.focus()?.[change] ?? false;

              tell((follower) => follower.hearFocus(change, now));
            }
          : () => {},
        hearPolicy: hearTarget,
        hearSwitch: tellSwitch,
      })
    );
    if (source.follows) {
      stops.push(
        listenToViewState(
          target,
          (change) => {
            if (change !== 'focused' && change !== 'composing') return;

            const now = source.focus()?.[change] ?? false;

            tell((follower) => follower.hearFocus(change, now));
          },
          VIEW_STATE_FOLLOWS
        )
      );
    }

    return () => {
      for (const stop of stops) stop();
    };
  };
  let followed = source.current();
  let stopFollowed = follow(followed);
  const stopSource = source.follows?.subscribe(() => {
    const next = source.current();

    if (next === followed) return;

    stopFollowed();
    followed = next;
    stopFollowed = follow(next);
    tellSwitch();

    const focus = source.focus();

    tell((follower) => {
      follower.hearFocus('focused', focus?.focused ?? false);
      follower.hearFocus('composing', focus?.composing ?? false);
    });
  });

  return () => {
    stopSource?.();
    stopFollowed();
  };
};

const joinPolicyFollow = (
  { policySource: source }: Pick<InternalEditorRuntime, 'policySource'>,
  follower: PolicyFollower
): (() => void) => {
  if (!source) return () => {};

  let shared = POLICY_FOLLOWS.get(source);

  if (!shared) {
    const followers = new Set<PolicyFollower>();

    shared = { followers, stop: startPolicyFollow(source, followers) };
    POLICY_FOLLOWS.set(source, shared);
  }

  const { followers, stop } = shared;

  followers.add(follower);

  return () => {
    followers.delete(follower);
    if (followers.size > 0) return;

    POLICY_FOLLOWS.delete(source);
    stop();
  };
};

const listenToOwnerAuthoredView = <V extends Value>(
  editor: Editor<V>,
  listener: (change: EditorViewStateChange) => void
) => {
  const base = getBaseViewPresentation(getEditorRuntimeOwner(editor));

  if (base === presentationOf(editor)) return () => {};

  return listenToViewState(base, (change) => {
    if (change === 'authored') listener(change);
  });
};

export const subscribeEditorViewState = <V extends Value>(
  editor: Editor<V>,
  listener: (change: EditorViewStateChange) => void
) => {
  const runtime = getEditorRuntime(editor);
  let subscribed = true;
  // A switch sends a focus and a composition notice whether or not the answer
  // changed, and the followed view sends its own, so only a changed answer
  // reaches the listener.
  const heard = {
    composing: editor.read.view.isComposing(),
    focused: editor.read.view.isFocused(),
  };
  const hearFocus = (key: keyof ViewFocus, now: boolean) => {
    if (!subscribed || now === heard[key]) return;

    heard[key] = now;
    runEditorObserver(editor, 'commit-listener', () => listener(key));
  };
  const hearPolicy = (change: EditorViewStateChange) => {
    // A pending switch notice already has the listener read both policies
    // of the view it now follows, so that view's own notice would repeat it.
    if (!subscribed || PENDING_SWITCH_NOTICES.has(tellSwitch)) return;

    runEditorObserver(editor, 'commit-listener', () => listener(change));
  };
  const tellSwitch = () => {
    if (!PENDING_SWITCH_NOTICES.delete(tellSwitch)) return;

    for (const change of ['readOnly', 'authored'] as const) {
      if (!subscribed) return;

      runEditorObserver(editor, 'commit-listener', () => listener(change));
    }
  };
  const hearSwitch = () => {
    if (PENDING_SWITCH_NOTICES.has(tellSwitch)) return;

    PENDING_SWITCH_NOTICES.add(tellSwitch);
    scheduleMicrotask(tellSwitch);
  };
  const hearOwnPolicy = (change: EditorViewStateChange) => {
    if (isPolicyChange(change)) listener(change);
  };
  const stops = [
    listenToViewState(runtime, listener),
    ...[...policyChannels(runtime, presentationOf(editor))].map((channel) =>
      listenToViewState(channel, hearOwnPolicy)
    ),
    joinPolicyFollow(runtime, { hearFocus, hearPolicy, hearSwitch }),
    listenToOwnerAuthoredView(editor, listener),
  ];

  return () => {
    subscribed = false;
    for (const stop of stops) stop();
  };
};

export type SharedViewStateSubscription =
  | 'any'
  | EditorViewStateBucket
  | readonly EditorViewStateBucket[];

type SharedViewStateHub = Readonly<{
  any: Set<() => void>;
  authored: Set<() => void>;
  composing: Set<() => void>;
  focused: Set<() => void>;
  readOnly: Set<() => void>;
  stop: () => void;
}>;

const SHARED_VIEW_STATE_HUBS = new WeakMap<object, SharedViewStateHub>();

const bucketForViewStateChange = (
  change: EditorViewStateChange
): EditorViewStateBucket => (change === 'composition' ? 'composing' : change);

export const subscribeSharedEditorViewState = <V extends Value>(
  editor: Editor<V>,
  kinds: SharedViewStateSubscription,
  listener: () => void
): (() => void) => {
  if (Array.isArray(kinds) && kinds.length === 0) return () => {};

  const runtime = getEditorRuntime(editor);
  let hub = SHARED_VIEW_STATE_HUBS.get(runtime);

  if (!hub) {
    const any = new Set<() => void>();
    const authored = new Set<() => void>();
    const composing = new Set<() => void>();
    const focused = new Set<() => void>();
    const readOnly = new Set<() => void>();
    const buckets: Record<EditorViewStateBucket, Set<() => void>> = {
      authored,
      composing,
      focused,
      readOnly,
    };
    const notifyBucket = (listeners: Set<() => void>) => {
      if (listeners.size === 0) return;
      notifyObservers(editor, listeners, 'commit-listener', (notify) => {
        notify();
      });
    };
    const stop = subscribeEditorViewState(editor, (change) => {
      notifyBucket(any);
      notifyBucket(buckets[bucketForViewStateChange(change)]);
    });

    hub = { any, authored, composing, focused, readOnly, stop };
    SHARED_VIEW_STATE_HUBS.set(runtime, hub);
  }

  const shared = hub;
  const registration = () => {
    listener();
  };
  const targets: Array<Set<() => void>> =
    kinds === 'any'
      ? [shared.any]
      : typeof kinds === 'string'
        ? [shared[kinds]]
        : [...new Set(kinds)].map((kind) => shared[kind]);

  for (const target of targets) target.add(registration);

  let active = true;

  return () => {
    if (!active) return;
    active = false;
    for (const target of targets) target.delete(registration);
    if (
      shared.any.size > 0 ||
      shared.authored.size > 0 ||
      shared.composing.size > 0 ||
      shared.focused.size > 0 ||
      shared.readOnly.size > 0
    ) {
      return;
    }
    shared.stop();
    if (SHARED_VIEW_STATE_HUBS.get(runtime) === shared) {
      SHARED_VIEW_STATE_HUBS.delete(runtime);
    }
  };
};

export type EditorViewStateFacts = Readonly<{
  authoredKey: string | undefined;
  composing: boolean;
  compositionPending: boolean;
  focused: boolean;
  readOnly: boolean;
  shownPreview: ReturnType<typeof readShownPreview>;
  viewing: boolean;
}>;

const EMPTY_VIEW_STATE_FACTS: EditorViewStateFacts = Object.freeze({
  authoredKey: undefined,
  composing: false,
  compositionPending: false,
  focused: false,
  readOnly: false,
  shownPreview: undefined,
  viewing: false,
});

export const readEditorViewStateFacts = (
  editor: AnyPluginEditor,
  deps?: NormalizedSelectorDependencies
): EditorViewStateFacts => {
  if (!deps) {
    return {
      authoredKey: readAuthoredViewKey(editor),
      composing: editor.read.view.isComposing(),
      compositionPending: isEditorCompositionPending(editor),
      focused: editor.read.view.isFocused(),
      readOnly: editor.read.view.isReadOnly(),
      shownPreview: readShownPreview(editor),
      viewing: editor.read.view.isViewing(),
    };
  }

  const wantsAuthored = selectorDependenciesWantViewKind(deps, 'authored');
  const wantsComposing = selectorDependenciesWantViewKind(deps, 'composing');
  const wantsFocused = selectorDependenciesWantViewKind(deps, 'focused');
  const wantsReadOnly = selectorDependenciesWantViewKind(deps, 'readOnly');
  const wantsShownPreview = selectorDependenciesWantShownPreview(deps);

  if (
    !wantsAuthored &&
    !wantsComposing &&
    !wantsFocused &&
    !wantsReadOnly &&
    !wantsShownPreview
  ) {
    return EMPTY_VIEW_STATE_FACTS;
  }

  return {
    authoredKey: wantsAuthored ? readAuthoredViewKey(editor) : undefined,
    composing: wantsComposing ? editor.read.view.isComposing() : false,
    compositionPending: wantsComposing
      ? isEditorCompositionPending(editor)
      : false,
    focused: wantsFocused ? editor.read.view.isFocused() : false,
    readOnly: wantsReadOnly ? editor.read.view.isReadOnly() : false,
    shownPreview: wantsShownPreview ? readShownPreview(editor) : undefined,
    viewing: wantsReadOnly ? editor.read.view.isViewing() : false,
  };
};

export const viewStateFactsChanged = (
  previous: EditorViewStateFacts,
  next: EditorViewStateFacts,
  deps: NormalizedSelectorDependencies
): boolean => {
  if (
    selectorDependenciesWantViewKind(deps, 'readOnly') &&
    (previous.readOnly !== next.readOnly || previous.viewing !== next.viewing)
  ) {
    return true;
  }
  if (
    selectorDependenciesWantViewKind(deps, 'focused') &&
    previous.focused !== next.focused
  ) {
    return true;
  }
  if (
    selectorDependenciesWantViewKind(deps, 'composing') &&
    (previous.composing !== next.composing ||
      previous.compositionPending !== next.compositionPending)
  ) {
    return true;
  }
  if (
    selectorDependenciesWantViewKind(deps, 'authored') &&
    previous.authoredKey !== next.authoredKey
  ) {
    return true;
  }
  if (
    selectorDependenciesWantShownPreview(deps) &&
    previous.shownPreview !== next.shownPreview
  ) {
    return true;
  }

  return false;
};

export const getPublicSelection = (editor: Editor): Range | null => {
  const owner = getEditorRuntimeOwner(editor);
  const selection = readCurrentSelection(owner);

  if (selection === undefined || selection === null) return null;
  if (SelectionApi.isNode(selection)) {
    return getSelectionRange(owner, selection, getEditorDocumentValue(owner));
  }

  return getSelectionRange(owner, selection);
};

export const setCurrentSelection = (
  editor: Editor,
  selection: Selection,
  root?: string
) => {
  const owner = getEditorRuntimeOwner(editor);
  const targetRoot =
    root ?? getActiveUpdateRoot(owner) ?? getCurrentSelectionRoot(owner);
  const snapshot = getTransactionSnapshot(owner);

  if (snapshot && selection) {
    assertRootPlaced(
      owner,
      snapshot,
      SelectionApi.root(selection) ?? targetRoot
    );
  }
  assertSelectionSupported(
    owner,
    selection,
    getEditorDocumentValue(owner),
    targetRoot
  );
  setSelectionValue(owner, selection, targetRoot);
  bumpMutationVersion(owner);
  clearSnapshotCache(owner);
  markTransactionChanged(owner);
};

/**
 * Stores a caret a change carried or landed, as `setCurrentSelection` stores
 * a written one, without settling it again or starting an edit session.
 */
const setCurrentCaret = (editor: Editor, caret: SettledCaret) => {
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
  root = getCurrentSelectionRoot(editor)
) => {
  const owner = getEditorRuntimeOwner(editor);

  assertSelectionSupported(
    owner,
    selection,
    getEditorDocumentValue(owner),
    root
  );
  storeCaret(
    owner,
    settleCaret(
      getSetSite(owner),
      { ...NO_CARET, session: getSelectionStateCaret(owner).session },
      { root, selection: cloneValue(selection) },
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
  const owner = getEditorRuntimeOwner(editor);

  MUTATION_VERSION.set(owner, (MUTATION_VERSION.get(owner) ?? 0) + 1);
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

export const transformImplicitTarget = (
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

export const getActiveImplicitTarget = (
  editor: Editor
): Selection | undefined => {
  const snapshot = getTransactionSnapshot(editor);

  return snapshot?.implicitTargetResolved ? snapshot.implicitTarget : undefined;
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

const askImplicitTargetOnce = (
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

export const setActiveImplicitTarget = (editor: Editor, target: Selection) => {
  const snapshot = getTransactionSnapshot(editor);

  if (snapshot?.implicitTargetResolved) {
    snapshot.implicitTarget = target;
  }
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
  if (SelectionApi.isNode(selection)) {
    return SelectionApi.nodes(selection.paths, {
      anchorPath: selection.anchorPath,
      focusPath: selection.focusPath,
      mode: selection.mode,
      root,
    });
  }

  return {
    ...selection,
    anchor: { ...selection.anchor, root },
    focus: { ...selection.focus, root },
  };
};

const sameTargetPlacement = (
  left: Selection,
  leftRoot: string,
  right: Selection,
  rightRoot: string
): boolean => {
  if (left === null || right === null) return left === right;
  if (leftRoot !== rightRoot) return false;
  if (SelectionApi.isNode(left) || SelectionApi.isNode(right)) {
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

  if (SelectionApi.isNode(fallback)) {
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

  const beforeCaret = context.caret;
  const beforeChanged = context.changed;
  const baseMutationVersion = context.mutationVersion;
  const hadTypedRecord = DRAFT_TYPED_MARKS.has(context);
  const typedRecord = DRAFT_TYPED_MARKS.get(context) ?? null;

  setSelectionValue(owner, normalizedTarget, targetRoot);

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
      typedRecord,
      writtenCaret: context.caret,
    };
  }

  snapshot.implicitTarget = cloneValue(getCurrentSelection(owner));
  snapshot.implicitTargetResolved = true;

  return null;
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
  selection: Range | SelectionValue,
  options?: Readonly<{ requiresDocumentChange?: boolean }>
): boolean => {
  const owner = getEditorRuntimeOwner(editor);
  const context = getTransactionSpecContext(owner);
  const snapshot = context?.snapshot;

  if (!context || !snapshot) return false;

  const selectionValue: SelectionValue = SelectionApi.isSelection(selection)
    ? selection
    : SelectionApi.text(selection);
  let explicitRoot: ReturnType<typeof SelectionApi.root>;

  try {
    explicitRoot = SelectionApi.root(selectionValue);
  } catch {
    return false;
  }

  const targetRoot =
    explicitRoot === undefined
      ? getCurrentChildrenRoot(editor)
      : toInternalRoot(explicitRoot);
  const normalizedTarget = withSelectionRoot(
    cloneValue(selectionValue),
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

  const beforeCaret = context.caret;
  const beforeChanged = context.changed;
  const baseMutationVersion = context.mutationVersion;
  const hadTypedRecord = DRAFT_TYPED_MARKS.has(context);
  const typedRecord = DRAFT_TYPED_MARKS.get(context) ?? null;

  setSelectionValue(owner, normalizedTarget, targetRoot);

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
      ...(options?.requiresDocumentChange
        ? { requiresDocumentChange: true }
        : {}),
      typedRecord,
      writtenCaret: context.caret,
    };
  }

  snapshot.implicitTarget = cloneValue(getCurrentSelection(owner));
  snapshot.implicitTargetResolved = true;

  return true;
};

export const hasInternalEditorState = (value: unknown): value is Editor =>
  typeof value === 'object' &&
  value !== null &&
  CHILDREN.has(value as Editor) &&
  ROOTS.has(value as Editor);

const getTransactionView = (editor: Editor): EditorTransaction => {
  const context = getTransactionSpecContext(editor);
  const existing = context?.transactionView;

  if (existing) {
    return existing;
  }

  const transaction = Object.freeze({
    get children() {
      return getChildren(editor);
    },
    getModelSelection() {
      return getCurrentSelection(editor);
    },
    getSelectionMarks() {
      return getSelectionMarks(editor);
    },
    get marks() {
      return getCurrentMarks(editor);
    },
    resolveTarget(options: { at?: Location | NodeSelection } = {}) {
      if (options.at !== undefined) {
        return options.at;
      }

      return profileCoreDuration('transaction-resolve-target', () => {
        const snapshot = getTransactionSnapshot(editor);

        if (snapshot?.implicitTargetResolved) {
          return cloneValue(snapshot.implicitTarget);
        }

        const target = profileCoreDuration('resolve-implicit-target', () => {
          const moved = askImplicitTargetOnce(editor);

          if (moved) setCurrentSelection(editor, cloneValue(moved.target));

          return getCurrentSelection(editor);
        });

        if (snapshot) {
          snapshot.implicitTarget = cloneValue(target);
          snapshot.implicitTargetResolved = true;
        }

        return target;
      });
    },
    get selection() {
      return getCurrentSelection(editor);
    },
    setMarks(marks: EditorMarks | null) {
      setCurrentMarks(editor, marks);
    },
    setSelection(selection: Selection) {
      placeSelection(editor, () => {
        if (!SelectionApi.equals(getCurrentSelection(editor), selection)) {
          setCurrentSelection(editor, selection);
        }
        syncImplicitTargetToCurrentSelection(editor);
      });
    },
  }) as unknown as EditorTransaction;

  if (!context) {
    throw new Error('Missing editor transaction draft.');
  }
  context.transactionView = transaction;

  return transaction;
};

export const getSnapshot = (editor: Editor): EditorSnapshot => {
  const projection = getReadProjection(editor);
  if (projection) {
    const root = getCurrentChildrenRoot(editor);
    const owner = getEditorRuntimeOwner(editor);
    const lane = getReadProjectionLane(owner);
    let projections = PROJECTION_SNAPSHOTS.get(owner);
    if (!projections) {
      projections = new WeakMap();
      PROJECTION_SNAPSHOTS.set(owner, projections);
    }
    let snapshots = projections.get(projection);
    if (!snapshots) {
      snapshots = new Map();
      projections.set(projection, snapshots);
    }
    const cacheKey = `${lane}:${root}`;
    const previous = snapshots.get(cacheKey);
    const selection = getCurrentSelection(editor);
    const version = getVersion(editor);
    if (
      previous?.version === version &&
      SelectionApi.equals(previous.selection, selection)
    ) {
      return previous;
    }
    const children = getChildrenSource(editor);
    const storedChildren =
      lane === 'accepted' || lane === 'proposed'
        ? getStoredRootChildrenSource(owner, root)
        : undefined;
    let index: SnapshotIndex | undefined;
    const snapshot: Record<string, unknown> = { selection, version };

    setRoot(snapshot, 'children', children);
    Object.defineProperty(snapshot, 'index', {
      enumerable: true,
      get: () =>
        (index ??= getEditorProjectionSnapshotIndex(
          owner,
          children,
          lane,
          storedChildren
        )),
    });

    const frozen = Object.freeze(snapshot) as unknown as EditorSnapshot;

    snapshots.set(cacheKey, frozen);
    return frozen;
  }
  const cached = getCachedSnapshot(editor);

  if (cached) {
    return cached;
  }

  const live = getChildrenSource(editor);
  const children =
    live instanceof DocumentIndex || isStructurallyImmutable(live)
      ? live
      : cloneFrozen(live);
  const selection = getRootScopedSelection(
    getCurrentSelection(editor),
    getCurrentSelectionRoot(editor),
    getCurrentChildrenRoot(editor)
  );
  const owner = getEditorRuntimeOwner(editor);
  let index: SnapshotIndex | undefined;
  const snapshot: Record<string, unknown> = {};

  setRoot(snapshot, 'children', children);
  snapshot.selection = selection;
  snapshot.version = getVersion(editor);
  Object.defineProperty(snapshot, 'index', {
    enumerable: true,
    get: () => (index ??= snapshotIndexOf(owner, children)),
  });

  const frozen = Object.freeze(snapshot) as unknown as EditorSnapshot;

  setCachedSnapshot(editor, frozen);

  return frozen;
};

const getSnapshotNode = (
  children: readonly Descendant[],
  path: Path
): Descendant | undefined => {
  let nodes = children;
  let node: Descendant | undefined;

  for (const index of path) {
    node = nodes[index];

    if (!node) return undefined;

    nodes = NodeApi.isElement(node) ? node.children : [];
  }

  return node;
};

const shareSnapshotNode = (
  editor: Editor,
  node: Descendant,
  path: Path,
  previousSnapshot: EditorSnapshot
): Descendant => {
  const nodeKey = getOrCreateNodeKey(node, editor);
  const previousPath = previousSnapshot.index.pathOf(nodeKey);
  const previousNode = previousPath
    ? getSnapshotNode(previousSnapshot.children, previousPath)
    : undefined;

  if (previousNode && areEditorJsonValuesEqual(previousNode, node)) {
    return previousNode;
  }

  const props = Object.fromEntries(
    Object.entries(node)
      .filter(([key]) => key !== 'children')
      .map(([key, value]) => [key, cloneFrozen(value)])
  );
  const nextNode = NodeApi.isElement(node)
    ? Object.freeze({
        ...props,
        children: Object.freeze(
          node.children.map((child, index) =>
            shareSnapshotNode(
              editor,
              child,
              [...path, index] as Path,
              previousSnapshot
            )
          )
        ),
      })
    : Object.freeze(props);

  inheritNodeKey(nextNode, node, editor);

  return nextNode as Descendant;
};

const snapshotChildren = (
  owner: Editor,
  liveChildren: readonly Descendant[],
  previousSnapshot: EditorSnapshot | undefined
) =>
  previousSnapshot
    ? shareSnapshotChildren(owner, liveChildren, previousSnapshot)
    : cloneFrozen(liveChildren);

const shareSnapshotChildren = (
  editor: Editor,
  children: readonly Descendant[],
  previousSnapshot: EditorSnapshot
): readonly Descendant[] =>
  Object.freeze(
    children.map((node, index) =>
      shareSnapshotNode(editor, node, [index], previousSnapshot)
    )
  );

const getSelectionOnlySnapshot = (
  editor: Editor,
  previousSnapshot: EditorSnapshot,
  version = getVersion(editor)
): EditorSnapshot => {
  const snapshot = {
    children: previousSnapshot.children,
    selection: getRootScopedSelection(
      getCurrentSelection(editor),
      getCurrentSelectionRoot(editor),
      MAIN_ROOT_KEY
    ),
    version,
  };

  // Share the lazy index without retaining a getter chain through every selection.
  Object.defineProperty(
    snapshot,
    'index',
    getDefined(Object.getOwnPropertyDescriptor(previousSnapshot, 'index'))
  );

  return Object.freeze(snapshot) as unknown as EditorSnapshot;
};

const getRootScopedSelection = (
  selection: Selection,
  selectionRoot: string,
  root: string
): Selection =>
  selectionRoot === root
    ? snapshotEditorJsonValue(selection, 'Editor value')
    : null;

const getKnownTransactionIndex = (
  transactionSnapshot: TransactionSnapshot,
  root: string
) =>
  transactionSnapshot.rootIndexes.get(root) ??
  transactionSnapshot.baseRuntimeIndexes.get(root)?.() ??
  (root === transactionSnapshot.childrenRoot
    ? transactionSnapshot.previousSnapshot?.index
    : null);

export function retainTransactionSnapshotIndex(
  editor: Editor,
  transactionSnapshot: TransactionSnapshot,
  root: string
): SnapshotIndex {
  const existingIndex = getKnownTransactionIndex(transactionSnapshot, root);

  if (existingIndex) {
    return existingIndex;
  }

  const index = snapshotIndexOf(
    getEditorRuntimeOwner(editor),
    readNamedRootChildren(transactionSnapshot.roots, root) ?? []
  );

  transactionSnapshot.rootIndexes.set(root, index);
  transactionSnapshot.baseRuntimeIndexes.set(root, () => index);

  return index;
}

const getTransactionBeforeRootSnapshot = (
  editor: Editor,
  transactionSnapshot: TransactionSnapshot,
  root: string
): EditorSnapshot => {
  const children = readNamedRootChildren(transactionSnapshot.roots, root) ?? [];
  const index =
    transactionSnapshot.baseRuntimeIndexes.get(root)?.() ??
    retainTransactionSnapshotIndex(editor, transactionSnapshot, root);

  return Object.freeze({
    children: isStructurallyImmutable(children)
      ? children
      : cloneFrozen(children),
    index,
    selection: getRootScopedSelection(
      transactionSnapshot.selection,
      transactionSnapshot.selectionRoot,
      root
    ),
    version: transactionSnapshot.previousVersion,
  }) as unknown as EditorSnapshot;
};

const getCurrentRootSnapshot = (
  editor: Editor,
  root: string,
  previousSnapshot?: EditorSnapshot,
  knownIndex?: SnapshotIndex,
  version = getVersion(editor)
): EditorSnapshot => {
  countCoreWork('rootSnapshots');
  const owner = getEditorRuntimeOwner(editor);
  const live = rootSourceOf(getEditorDocumentRoots(editor), root);
  const selectionRoot = getCurrentSelectionRoot(editor);
  const children =
    live instanceof DocumentIndex || isStructurallyImmutable(live)
      ? live
      : profileCoreDuration(
          'snapshot-clone-children',
          snapshotChildren.bind(undefined, owner, live, previousSnapshot)
        );
  const snapshot: Record<string, unknown> = {};

  setRoot(snapshot, 'children', children);
  snapshot.selection = getRootScopedSelection(
    getCurrentSelection(editor),
    selectionRoot,
    root
  );
  snapshot.version = version;
  if (!(children instanceof DocumentIndex)) DocumentIndex.fromValue(children);
  if (knownIndex) publishSnapshotIndex(owner, children, knownIndex);
  Object.defineProperty(snapshot, 'index', {
    enumerable: true,
    get: snapshotIndexReader(owner, () => children, knownIndex),
  });

  return Object.freeze(snapshot) as unknown as EditorSnapshot;
};

const snapshotIndexReader = (
  owner: Editor,
  children: () => ChildrenSource,
  known: SnapshotIndex | undefined
) => {
  let index = known;

  return () => {
    index ??= snapshotIndexOf(owner, children());

    return index;
  };
};

const getListenerSnapshot = (
  editor: Editor,
  change?: EditorCommit
): EditorSnapshot =>
  change?.after ??
  withEditorRootChildren(editor, MAIN_ROOT_KEY, () => getSnapshot(editor));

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

const getChangeValue = (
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
    const named: Record<string, unknown> = {};

    for (const [root] of rootEntries) copyRoot(named, root, roots, root);
    fields.roots = Object.freeze(named);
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

export const getActiveDocumentChangeBuilder = (editor: Editor) => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot) {
    throw new Error('Document change builders require an active transaction.');
  }

  return snapshot.builder;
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

export const createEditorDocumentChangeBuilder = (
  editor: Editor,
  value: JsonEditorValue,
  options: Readonly<{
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
    tracksLetters: LETTER_TRACKERS.has(getEditorRuntimeOwner(editor)),
    tracksPlaces: tracksPlaces(compiled),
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
              before: before as EditorDocumentValue,
            });
          },
          validateRecordsOnlyChange: (change) => {
            assertRevision();
            schema.assertRecordSetsDeclared(
              getInternalDocumentChangeRecords(change).keys()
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
  snapshot.activeChange = { change: builder.change };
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
  const { nodeKeyTransfers, storedCopies, ...applyOptions } = options;

  if (storedCopies?.length) {
    const before = getDocumentRootChildren(step.before, root);
    const after = getDocumentRootChildren(step.after, root);
    const owner = getEditorRuntimeOwner(editor);

    for (const { path, source } of storedCopies) {
      const copy = nodeAtPath(after, path);
      const earlier = getStoredCopy(source, owner);

      if (
        copy &&
        copy !== nodeAtPath(before, path) &&
        !(earlier && resolveLiveCopyKey(owner, earlier))
      ) {
        recordStoredCopy(source, owner, copy);
      }
    }
  }

  if (nodeKeyTransfers) {
    const after = valueRootIndex(step.after, root);
    const owner = getEditorRuntimeOwner(editor);
    const lane = getReadProjectionLane(owner);

    for (const transfer of nodeKeyTransfers) {
      inheritNodeKeys(
        after.node(transfer.path) as Descendant,
        transfer.source,
        owner,
        lane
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

type ApplyDocumentChangeOptions = Readonly<{
  /** Bookmarks a spec carries, which it installs after its step. */
  carried?: CarriedCarets;
  notifyTransactionListeners?: boolean;
  beforeListeners?: () => void;
  selection?: Readonly<{ root: RootKey; value: Selection }>;
  selectionAssociation?: 'backward' | 'forward' | 'inward' | 'outward';
  selectionMapping?: 'representation';
  /**
   * The part of the step the update settles: all of it, or its content while
   * its record writes stay ordinary edits.
   */
  settles?: 'all' | 'content';
}>;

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
  options: Readonly<{ defer?: TransactionSpecContext['id'] }> = {}
) => {
  const owner = getEditorRuntimeOwner(editor);
  const publishNodeKeys = getTransactionSpecContext(editor)?.kind !== 'spec';
  const indexes = new Map<string, StepNodeKeys>();

  for (const [root, rootChange] of getInternalDocumentChangeEntries(
    step.change
  )) {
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
      const source = getSourceIndex();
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
      const pathStable =
        publishNodeKeys &&
        classification &&
        !classification.structure &&
        property !== 'restamp' &&
        snapshot.discardedNodeKeys.size === 0;

      return profileCoreDuration('transaction-runtime-map-index', () =>
        pathStable
          ? advancePathStableSnapshotIndex(
              before,
              after,
              rootChange,
              source,
              owner,
              step.runtimeCandidates.get(root),
              'publish',
              property === 'reroot',
              lane
            )
          : mapSnapshotIndexThroughChange(
              before,
              after,
              rootChange,
              source,
              owner,
              snapshot.discardedNodeKeys,
              step.runtimeCandidates.get(root),
              publishNodeKeys ? 'publish' : 'inherited',
              lane
            )
      );
    };

    if (options.defer) {
      let mappedIndex: SnapshotIndex | undefined;
      const settle = () => (mappedIndex ??= mapIndex());

      snapshot.rootIndexes.delete(root);
      snapshot.baseRuntimeIndexes.set(root, settle);
      deferNodeKeys(owner, options.defer, root, settle);
      continue;
    }

    const mappedIndex = mapIndex();
    const resolvedSourceIndex = getSourceIndex();

    if (!currentIndex && !baseIndex) {
      snapshot.baseRuntimeIndexes.set(root, () => resolvedSourceIndex);
    }

    snapshot.rootIndexes.set(
      root,
      step.change.deleteRoots.has(root) ? EMPTY_RUNTIME_INDEX : mappedIndex
    );
    indexes.set(
      root,
      Object.freeze({ after: mappedIndex, before: resolvedSourceIndex })
    );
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

    if (inserted === -2) {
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
  if (split && snapshot.activeChange.change !== split.at) return DROPPED_SPLIT;

  const { before } = step;
  let carried = split ?? {
    rest: snapshot.activeChange.change.invert(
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
    const { a, b } = transformInternalDocumentChange(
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
    if (!path) return mapped;

    const point = { ...selection.anchor, offset: 0, path };

    return settleCaret(
      valueSite(getEditorSchema(editor), () => after),
      mapped,
      { root, selection: { ...selection, anchor: point, focus: point } },
      'carry'
    );
  }

  const held = caretBefore.selection;

  if (!held || SelectionApi.isNode(held) || !RangeApi.isCollapsed(held)) {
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

const applyTransactionSpecDocumentChangeStep = (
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
    !IN_DOCUMENT_REPLACEMENT.has(getEditorRuntimeOwner(editor)) &&
    !step.change.empty &&
    snapshot.annotations.get(documentReplacement.key)?.value === true
  ) {
    snapshot.annotations.set(documentReplacement.key, {
      type: documentReplacement,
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
  const leavesSelection =
    !explicitSelection &&
    !options.carried &&
    isInternalRecordsOnlyChange(step.change);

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

    specContext.caret = {
      ...carets,
      book: mapBookThroughStep(carets.book, {
        ...(options.carried ? { carried: options.carried } : {}),
        before: (root) =>
          step.indexedBefore.get(root) ?? valueRootIndex(step.before, root),
        deletedRoots: step.change.deleteRoots,
        keys: (root) => getDefined(runtimeIndexes.get(root)),
        map: (selection, root) => mapThroughStep(selection, root).selection,
        roots: changedRoots,
      }),
    };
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

  snapshot.activeChange = { change: snapshot.builder.change };
  const beforeSharedRecords = getRecordSetVersion(
    getValueRecords(before),
    V4_REGISTER_SET
  );
  const afterRecords = getValueRecords(after);
  const afterSharedRecords = getRecordSetVersion(afterRecords, V4_REGISTER_SET);

  if (
    beforeSharedRecords !== afterSharedRecords &&
    snapshot.stagedSharedFields.size > 0
  ) {
    for (const key of [...snapshot.stagedSharedFields.keys()]) {
      if (
        !areEditorJsonValuesEqual(
          readRecord(beforeSharedRecords, key),
          readRecord(afterSharedRecords, key)
        )
      ) {
        snapshot.stagedSharedFields.delete(key);
      }
    }
  }
  notifyAnchorChanges(editor, step.change, step.indexedAfter, {
    replace: snapshot.reason === 'replace',
  });
  markTransactionChanged(editor);
  specContext.draftEpoch += 1;
  options.beforeListeners?.();

  const listeners = [
    ...(options.notifyTransactionListeners === false
      ? []
      : specContext.kind === 'spec'
        ? snapshot.transactionChangeObservers
        : [
            ...getPluginRegistry(editor).transactionChangeListeners,
            ...snapshot.transactionChangeObservers,
          ]),
  ];

  if (listeners.length > 0) {
    const context = {
      after,
      before,
      change: step.change,
      changed: createTransactionChanged({
        after,
        before,
        change: step.change,
        indexedAfter: step.indexedAfter,
        indexedBefore: step.indexedBefore,
        keys: (root) => {
          const indexes = runtimeIndexes.get(root);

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
      selectionBefore,
      selectionBeforeRoot: toPublicRoot(selectionRoot),
      tx: getActiveUpdateView(editor),
    };

    for (const listener of listeners) {
      listener(context);
    }
  }
};

const applyRecordChange = (editor: Editor, change: DocumentChange) => {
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

const assertChangeDoesNotMutateElementId = (
  editor: Editor,
  change: DocumentChange
) => {
  let before: JsonEditorValue | undefined;

  for (const [root, rootChange] of getInternalDocumentChangeEntries(change)) {
    let needsInspection = false;

    for (let i = 0; i < rootChange.sections.length; i += 2) {
      const length = getDefined(rootChange.sections[i]);
      const inserted = getDefined(rootChange.sections[i + 1]);

      if (inserted === -2 && length > 0) {
        const mods = rootChange.data[i >> 1] as
          | ReadonlyArray<
              Readonly<{ key: string; type: string; value?: unknown }>
            >
          | undefined;

        if (mods?.some((mod) => mod.key === 'id')) {
          needsInspection = true;
          break;
        }
      } else if (inserted > 0 && length > 0) {
        const replacement = rootChange.data[i >> 1] as
          | Readonly<{ tokens: readonly JsonToken[] }>
          | undefined;

        if (
          replacement &&
          onlyElementOpens(replacement.tokens).some((token) =>
            Object.hasOwn(token.props, 'id')
          )
        ) {
          needsInspection = true;
          break;
        }
      }
    }

    if (!needsInspection) continue;

    before ??= getTransactionSnapshot(editor)?.builder.value;
    if (!before) return;
    if (root !== 'main' && !Object.hasOwn(before.roots ?? {}, root)) continue;

    const index = valueRootIndex(before, root);
    let pos = 0;

    for (let i = 0; i < rootChange.sections.length; i += 2) {
      const length = getDefined(rootChange.sections[i]);
      const inserted = getDefined(rootChange.sections[i + 1]);

      if (inserted === -2 && length > 0) {
        const mods = rootChange.data[i >> 1] as
          | ReadonlyArray<
              Readonly<{ key: string; type: string; value?: unknown }>
            >
          | undefined;
        const idMods = mods?.filter((mod) => mod.key === 'id');

        if (idMods && idMods.length > 0) {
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

          if (insertedOpens.length > 0) {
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
  assertProposeOnlyStepRoot(editor, bound);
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

export const notifyListeners = (editor: Editor, change: EditorCommit) => {
  COMMIT_NOTIFICATION_DEPTH.set(
    editor,
    (COMMIT_NOTIFICATION_DEPTH.get(editor) ?? 0) + 1
  );

  try {
    const runtimeListeners = getRuntimeListeners(editor);
    const fenceListeners = getFenceListeners(editor);
    const pluginCommitListeners = getPluginRegistry(editor).commitListeners;

    let snapshot: EditorSnapshot | null = null;
    const getSnapshotForListeners = () => {
      snapshot ??= profileCoreDuration('listener-snapshot', () =>
        getListenerSnapshot(editor, change)
      );

      return snapshot;
    };

    if ((LAST_COMMIT.get(editor)?.version ?? -1) < change.version) {
      LAST_COMMIT.set(editor, change);
    }

    profileCoreDuration('notify-plugin-commit-listeners', () => {
      for (const listener of pluginCommitListeners) {
        countCoreWork('subscriberVisits');
        (listener as (commit: EditorCommit) => void)(change);
      }
    });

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
  } finally {
    const depth = (COMMIT_NOTIFICATION_DEPTH.get(editor) ?? 1) - 1;

    if (depth === 0) {
      COMMIT_NOTIFICATION_DEPTH.delete(editor);
    } else {
      COMMIT_NOTIFICATION_DEPTH.set(editor, depth);
    }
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

export const incrementVersion = (editor: Editor) => {
  setVersion(editor, getVersion(editor) + 1);
};

const createEditorUpdateDraftContext = (
  editor: Editor,
  placement: Placement | null
): TransactionSpecContext => {
  const childrenRoot = getCurrentChildrenRoot(editor);
  const previousSnapshot =
    getCachedSnapshot(editor, childrenRoot) ??
    profileCoreDuration('transaction-previous-snapshot', () =>
      getSnapshot(editor)
    );
  const roots = getEditorDocumentRoots(editor);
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
  const records = RECORDS.get(editor) ?? EMPTY_RECORD_STORE;
  const builder = createEditorDocumentChangeBuilder(
    editor,
    getChangeValue(transactionRoots, records)
  );
  const documentState = copyDocumentState(DOCUMENT_STATE.get(editor));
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
  const baseSnapshots = new Map(SNAPSHOT_CACHE.get(editor));

  baseSnapshots.set(childrenRoot, previousSnapshot);
  const snapshot: TransactionSnapshot = {
    activeChange: { change: builder.change },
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
      initial: () => ROOT_DIRECTORIES.get(getEditorRuntimeOwner(editor)),
    },
    rootIndexes: new Map(),
    roots: transactionRoots,
    runtimeIndexRollbacks: new Map(),
    selection,
    selectionRoot,
    skipCorrections: false,
    stagedSharedFields: new Map(),
    tags: new Set(getCurrentUpdateTags(editor)),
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
    exitAnchorScope: () => {},
    id: {},
    baseCaret: caret,
    caret,
    kind: 'update',
    mutationVersion: getMutationVersion(editor),
    placement,
    selectionWritten: false,
    snapshot,
  };
  const owner = getEditorRuntimeOwner(editor);
  const contexts = TRANSACTION_SPEC_CONTEXTS.get(owner) ?? [];

  contexts.push(context);
  TRANSACTION_SPEC_CONTEXTS.set(owner, contexts);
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
    if (contexts.length === 0) TRANSACTION_SPEC_CONTEXTS.delete(owner);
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

  ROOTS.set(editor, roots);
  RECORDS.set(editor, getValueRecords(context.snapshot.builder.value));
  CURRENT_CHILDREN_ROOT.set(editor, currentRoot);
  CHILDREN.set(editor, rootSourceOf(roots, currentRoot));
  setSelectionStateCaret(
    editor,
    context.caret.selection === null
      ? { ...context.caret, root: MAIN_ROOT_KEY, selection: null }
      : context.caret
  );
  commitCarets(editor, context.caret);
  if (documentState === undefined) DOCUMENT_STATE.delete(editor);
  else DOCUMENT_STATE.set(editor, documentState);
  MUTATION_VERSION.set(editor, context.mutationVersion);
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

const assertSynchronousTransactionAuthorResult = (result: unknown) => {
  if (
    result !== null &&
    (typeof result === 'object' || typeof result === 'function') &&
    typeof (result as { then?: unknown }).then === 'function'
  ) {
    throw new Error('Transaction authors must be synchronous');
  }
};

export const runEditorTransaction = <R>(
  editor: Editor,
  fn: (transaction: EditorTransaction) => R,
  options: {
    authority?: TransactionAuthority;
    ignoreGuardRefusals?: boolean;
    onAdmission?: (admission: AdmittedRepair | null) => void;
    onRefusal?: (refusal: unknown) => void;
    outcome?: UpdateOutcome;
    placement?: ViewPresentation;
    skipCorrections?: boolean;
    speculative?: SpeculativeUpdate;
  } = {}
): R | undefined => {
  if (PREPARING_COMMIT.has(getEditorRuntimeOwner(editor))) {
    throw new Error('Cannot reenter a finalized editor transaction.');
  }
  const depth = getEditorTransactionDepth(editor);

  if (depth > 0) {
    incrementEditorTransactionDepth(editor, depth);

    try {
      const run = () => fn(getTransactionView(editor));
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
    ? AFTER_OPEN_DRAFTS.get(getEditorRuntimeOwner(editor))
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
    const transaction = getTransactionView(editor);
    answer = profileCoreDuration('transaction-callback', () => fn(transaction));

    assertSynchronousTransactionAuthorResult(answer);

    const owner = getEditorRuntimeOwner(editor);
    const snapshot = getTransactionSnapshot(editor);
    const keepReplacementAnnotation =
      snapshot?.annotations.get(documentReplacement.key)?.value === true;

    if (keepReplacementAnnotation) IN_DOCUMENT_REPLACEMENT.add(owner);
    try {
      finalizeWithoutOrphanedRoots(editor);

      const hasDocumentChange = !(snapshot?.activeChange.change.empty ?? true);

      if (
        draftContext?.changed &&
        !(options.skipCorrections || snapshot?.skipCorrections) &&
        hasDocumentChange &&
        getPluginRegistry(editor).corrections.size > 0
      ) {
        const activeChange = profileCoreDuration(
          'transaction-active-change',
          () => getActiveTransactionDocumentChange(editor)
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
      }

      if (snapshot) reconcileStagedSharedFields(editor, snapshot);
      finalizeWithoutOrphanedRoots(editor);
    } finally {
      if (keepReplacementAnnotation) IN_DOCUMENT_REPLACEMENT.delete(owner);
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
        snapshot.dirtyStateKeys.add('$configuration');
        pluginSchemaIdentity = pluginPublication.schemaContract().identity;
        pluginPublication.stage();
      }

      if (pluginPublication && !pluginPublication.documentChange.empty) {
        if (pluginPublication.pluginRemovalMigration) {
          snapshot.annotations.set(pluginRemovalMigration.key, {
            type: pluginRemovalMigration,
            value: true,
          });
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

      if (keepBeforeCommit) IN_DOCUMENT_REPLACEMENT.add(owner);
      try {
        runEditorDocumentRecorder(editor);
        admitTransactionDraft(editor);
        reconcileStagedSharedFields(editor, snapshot, {
          notifyTransactionListeners: false,
        });
        syncDirtySharedStateKeysAndEffects(
          editor,
          snapshot,
          snapshot.records,
          getValueRecords(snapshot.builder.value)
        );
      } finally {
        if (keepBeforeCommit) IN_DOCUMENT_REPLACEMENT.delete(owner);
      }
      PREPARING_COMMIT.add(owner);
      try {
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
      } finally {
        PREPARING_COMMIT.delete(owner);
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
          disposeTransactionSpecContext(editor, draftContext);
          publishTypedMarks(editor, draftContext);
          withoutUpdateTagContext(editor, () =>
            options.onAdmission?.(admitted)
          );
          // An update whose only change is a placement still commits it, so a
          // spec built before it goes stale.
          if (
            draftContext.caret.generation !==
            getCommittedCarets(editor).generation
          ) {
            commitCarets(editor, draftContext.caret);
            MUTATION_VERSION.set(
              getEditorRuntimeOwner(editor),
              draftContext.mutationVersion
            );
          }
          withoutUpdateTagContext(editor, () => {
            runEndedHandlers(editor, snapshot.afterCommitHandlers);
          });
        } else {
          let prepared;
          let anchorPublication;
          PREPARING_COMMIT.add(getEditorRuntimeOwner(editor));
          incrementEditorTransactionDepth(editor, depth);
          try {
            const draftValue = snapshot.builder.value as EditorDocumentValue;
            const draftRoots = rootsOfValue(draftValue);
            const beforeValue = Object.freeze(
              getChangeValue(snapshot.roots, snapshot.records)
            ) as EditorDocumentValue;
            const afterValue = Object.freeze(
              getChangeValue(draftRoots, getValueRecords(draftValue))
            ) as EditorDocumentValue;
            const canonicalChanges = snapshot.activeChange.change;
            if (
              snapshot.builder.tracksLetters &&
              canonicalChanges === snapshot.builder.change
            ) {
              markLetterOrigins(canonicalChanges, [
                ...snapshot.builder.draftSteps,
              ]);
            }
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
                : getTransactionBeforeRootSnapshot(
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
                  ? getCurrentRootSnapshot(
                      editor,
                      MAIN_ROOT_KEY,
                      beforeSnapshot,
                      snapshot.rootIndexes.get(MAIN_ROOT_KEY),
                      snapshot.previousVersion + 1
                    )
                  : getSelectionOnlySnapshot(
                      editor,
                      beforeSnapshot,
                      snapshot.previousVersion + 1
                    )
            );

            const selectionBefore = cloneValue(snapshot.selection);
            const selectionAfter = cloneValue(draftContext.caret.selection);
            const beforeIndexAt = (root: string) =>
              root === MAIN_ROOT_KEY
                ? beforeSnapshot.index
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
            if (snapshot.stepFirstAt) {
              withInternalDocumentChangeStepFirstAt(
                canonicalChanges,
                snapshot.stepFirstAt
              );
            }
            const change = profileCoreDuration('build-change', () =>
              createEditorCommit(
                {
                  admission: admitted,
                  settlement: snapshot.settlement,
                  split: committedSettlementSplit(editor, snapshot, afterValue),
                  after: afterSnapshot,
                  afterValue,
                  annotations: Object.fromEntries(
                    [...snapshot.annotations].map(([key, entry]) => [
                      key,
                      entry.value,
                    ])
                  ),
                  before: beforeSnapshot,
                  afterIndexAt: (root) =>
                    Object.hasOwn(afterValue.roots ?? {}, root)
                      ? (snapshot.rootIndexes.get(root) ??
                        snapshot.baseRuntimeIndexes.get(root)?.())
                      : undefined,
                  beforeIndexAt,
                  beforeValue,
                  carried:
                    canonicalChanges === snapshot.builder.change
                      ? snapshot.builder.carriedRuns()
                      : [],
                  changes: canonicalChanges,
                  facts: snapshot.publishesUnknownFacts
                    ? UNKNOWN_FACTS
                    : snapshot.builder.factsFor(canonicalChanges),
                  completedTextDeletion,
                  dirtyStateKeys: [...snapshot.dirtyStateKeys],
                  effects: [...snapshot.effects],
                  editor,
                  groupingIntent: snapshot.groupingIntent ?? null,
                  recreatedRoots:
                    recreatedRoots && recreatedRoots.size > 0
                      ? recreatedRoots
                      : undefined,
                  replace: snapshot.reason === 'replace',
                  schemas: pluginPublication?.schemas ?? {
                    after: getCompiledEditorSchema(editor),
                    before: getCompiledEditorSchema(editor),
                  },
                  selectionAfter,
                  selectionAfterRoot: draftContext.caret.root,
                  selectionBefore,
                  selectionBeforeRoot: snapshot.selectionRoot,
                  selectionChanged:
                    !selectionPositionEquals(selectionBefore, selectionAfter) ||
                    snapshot.selectionRoot !== draftContext.caret.root,
                  tags: [...snapshot.tags],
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
            const transactionGuards = [
              ...(TRANSACTION_GUARDS.get(getEditorRuntimeOwner(editor)) ?? []),
            ];
            const runGuards = () =>
              runEditorTransactionGuards(
                transactionGuards,
                beforeValue,
                afterValue,
                canonicalChanges,
                snapshot.effects,
                change,
                snapshot.reason === 'replace',
                pluginSchemaIdentity ?? getEditorSchema(editor).identity(),
                options.ignoreGuardRefusals === true
              );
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
            PREPARING_COMMIT.delete(getEditorRuntimeOwner(editor));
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
          PREPARING_COMMIT.delete(getEditorRuntimeOwner(editor));
          decrementEditorTransactionDepth(editor);
          const {
            draftRoots,
            beforeValue,
            afterValue,
            afterSnapshot,
            canonicalChanges,
            change,
            publications,
          } = prepared;
          disposeTransactionSpecContext(editor, draftContext);

          withPluginPublicationRollback(pluginPublication, () => {
            profileCoreDuration('transaction-publish-draft', () =>
              publishTransactionDraft(editor, draftContext, draftRoots)
            );
          });
          if (draftContext.specKeyOverlay) {
            promoteSpecNodeKeyOverlay(
              getEditorRuntimeOwner(editor),
              draftContext.specKeyOverlay
            );
          }
          profileCoreDuration('set-version', () => {
            setVersion(editor, snapshot.previousVersion + 1);
          });
          if (!change.changes.empty) {
            EDITED_VERSIONS.set(editor, snapshot.previousVersion + 1);
          }

          profileCoreDuration('transaction-commit-snapshot', () => {
            setCachedSnapshot(editor, afterSnapshot, MAIN_ROOT_KEY);
            const retainedRoots = new Set([
              ...visitRootNames(snapshot.baseSnapshots),
              ...visitRootNames(snapshot.rootIndexes),
            ]);

            for (const root of retainedRoots) {
              if (root === MAIN_ROOT_KEY || !Object.hasOwn(draftRoots, root)) {
                continue;
              }
              const previousRootSnapshot = snapshot.baseSnapshots.get(root);
              const rootSnapshot = getCurrentRootSnapshot(
                editor,
                root,
                previousRootSnapshot,
                snapshot.rootIndexes.get(root) ?? previousRootSnapshot?.index
              );

              setCachedSnapshot(editor, rootSnapshot, root);
            }
            const committedMain =
              lazyRootOf(afterSnapshot, 'children') ?? afterSnapshot.children;

            ROOTS.set(
              editor,
              withRoot(
                getEditorDocumentRoots(editor),
                MAIN_ROOT_KEY,
                committedMain
              )
            );
            if (getCurrentChildrenRoot(editor) === MAIN_ROOT_KEY) {
              CHILDREN.set(editor, committedMain);
            }
          });

          committed = change;
          COMMIT_DOCUMENT_VALUE_SOURCES.set(change, {
            editor,
            fields: new Map(getStateFieldIdentityMap(editor)),
            meta: getDocumentState(editor),
            records: getEditorDocumentRecords(editor),
            roots: getEditorDocumentRoots(editor),
          });
          const owner = getEditorRuntimeOwner(editor);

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
          DEFERRED_DRAINS.set(owner, (DEFERRED_DRAINS.get(owner) ?? 0) + 1);
          deferredDrainEntered = true;
          PUBLISHING_COMMITS.set(
            owner,
            (PUBLISHING_COMMITS.get(owner) ?? 0) + 1
          );
          try {
            withoutUpdateTagContext(editor, () =>
              options.onAdmission?.(admitted)
            );
            anchorPublication?.publish();
            let publishError: Readonly<{ value: unknown }> | null = null;

            for (const publishPrepared of publications) {
              if (
                publishError &&
                (EDITED_VERSIONS.get(editor) ?? 0) >
                  snapshot.previousVersion + 1
              ) {
                break;
              }
              try {
                withoutUpdateTagContext(editor, publishPrepared);
              } catch (error) {
                publishError ??= { value: error };
              }
            }
            if (publishError) throw publishError.value;
          } finally {
            PUBLISHING_COMMITS.set(
              owner,
              (PUBLISHING_COMMITS.get(owner) ?? 1) - 1
            );
          }
          pluginPublication?.finalize();
          if (pluginPublication) {
            seedUniqueMaps(editor);
            pluginPublication.handUninstalls([
              ...snapshot.pluginReconfigurations.values(),
            ]);
          }
          if (lawCheckEnabled()) {
            const roots = getEditorDocumentRoots(owner);
            const named: Array<readonly [string, ChildrenSource]> = [];

            for (const root of Object.keys(roots)) {
              assertBuiltUniqueMaps(owner, root, rootSourceOf(roots, root));
              if (root !== MAIN_ROOT_KEY) {
                named.push([root, rootSourceOf(roots, root)]);
              }
            }
            assertRootDirectory(owner, named, ROOT_DIRECTORIES.get(owner));
          }
          withoutUpdateTagContext(editor, () => {
            notifyAuthoredCommit(owner, change);
          });
          const registered = snapshot.afterCommitHandlers;
          const afterCommitHandlers = materializeAfterCommitHandlers(
            editor,
            change,
            registered
          );

          withoutUpdateTagContext(editor, () => {
            runEndedHandlers(editor, registered, 'before');
            anchorPublication?.notify();
          });

          let notificationError: Readonly<{ value: unknown }> | null = null;
          try {
            withoutUpdateTagContext(editor, () => {
              if (hasPluginChangeListeners(editor)) {
                profileCoreDuration('notify-plugin-change-listeners', () => {
                  notifyEditorChangeListeners(
                    editor,
                    change,
                    beforeValue,
                    afterValue
                  );
                });
              }
              profileCoreDuration('notify-listeners', () => {
                anchorPublication?.freezeAnchors();
                notifyListeners(editor, change);
              });
              profileCoreDuration('run-after-commit-handlers', () => {
                runAfterCommitHandlers(afterCommitHandlers);
                runEndedHandlers(editor, registered, 'after');
              });
              profileCoreDuration('transaction-flush-post-commit', () => {
                flushPostCommitNotificationQueue(editor);
              });
            });
          } catch (error) {
            notificationError = { value: error };
          }
          withoutUpdateTagContext(editor, () =>
            pluginPublication?.afterPublish()
          );
          if (notificationError) {
            throw notificationError.value;
          }
        }
      }
    }
  } catch (error) {
    transactionError = { value: error };
  }
  if (options.speculative) options.speculative.committed = committed !== null;
  if (options.outcome) options.outcome.committed = committed !== null;
  if (deferredDrainEntered) {
    const owner = getEditorRuntimeOwner(editor);

    DEFERRED_DRAINS.set(owner, (DEFERRED_DRAINS.get(owner) ?? 1) - 1);
  }
  let drainError: Readonly<{ value: unknown }> | null = null;

  if (options.speculative && committed === null) {
    const owner = getEditorRuntimeOwner(editor);
    const drafts = AFTER_OPEN_DRAFTS.get(owner);

    if (drafts && drafts === draftsBefore) {
      drafts.splice(draftCountBefore);
    } else {
      AFTER_OPEN_DRAFTS.delete(owner);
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
      } else {
        options.onRefusal?.(refusal);
        publishEditorRefusal(editor, refusal);
      }
      if (drainError) throw drainError.value;

      return undefined;
    }

    throw transactionError.value;
  }
  if (drainError) throw drainError.value;

  return answer;
};

const createRootFitTransactionSpec = (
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

const readDirectSnapshotInput = (
  editor: Editor,
  transformedInput: SnapshotInput
): DirectSnapshotInput => {
  const { document, envelope } = readSnapshotRecord(transformedInput);

  if (!envelope) return document as DirectSnapshotInput;

  const source = envelope.schema;
  const current = getEditorSchema(editor).identity();

  if (!areEditorSchemaIdentitiesEqual(source, current)) {
    throw new Error(
      `Persisted document schema ${JSON.stringify(
        source
      )} does not match current schema ${JSON.stringify(current)}.`
    );
  }

  const selection =
    envelope.selection === undefined
      ? {}
      : { selection: envelope.selection as PersistedSelection };

  if (!Object.hasOwn(document, 'records')) {
    return deriveValue(document as DirectSnapshotInput, selection);
  }

  // Saved records stay unread here, so only the open that adopts them loads them.
  const { records, ...fields } = document as DirectSnapshotInput;

  return { ...fields, records, ...selection };
};

const deserializeLocalAndLegacySharedMeta = (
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

    if (field?.collab === 'shared') {
      legacySharedMeta[key] = value;
      if (options.markHydrated) markStateFieldHydrated(editor, key);
      continue;
    }

    localMeta[key] = value;
    if (options.markHydrated && field) markStateFieldHydrated(editor, key);
  }

  for (const [key, field] of installed) {
    if (field.collab === 'shared') {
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

const migrateLegacySharedMetaToRecords = (
  editor: Editor,
  records: RecordStore,
  legacySharedMeta: Readonly<Record<string, unknown>>
): RecordStore => {
  const identityMap = getStateFieldIdentityMap(editor);
  let nextRecords = records;

  for (const [key, value] of Object.entries(legacySharedMeta)) {
    const field = identityMap.get(key);

    if (!field || field.collab !== 'shared') continue;
    if (readSharedFieldFromRecords(field, nextRecords).found) continue;

    const initialValue = resolveStateFieldInitial(field);

    if (stateFieldValuesEqual(field, value, initialValue)) continue;

    nextRecords = applyV4RegisterSteps(nextRecords, [
      {
        after: canonicalRecordJson(field.serialize(value)),
        id: field.key,
        op: 'set_register',
        set: V4_REGISTER_SET,
        writeId: `init:${field.key}`,
      },
    ]);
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
  replacedRoot?: RootKey
) => {
  const apply = () => {
    const snapshotInput = readDirectSnapshotInput(editor, transformedInput);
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
    const fitted = getEditorSchema(editor).fitDocumentRaw({
      children: children as Value,
      ...(snapshotInput.meta === undefined ? {} : { meta: snapshotInput.meta }),
      ...(roots === undefined
        ? {}
        : { roots: roots as Record<RootKey, Value> }),
    });
    const representationSelection =
      explicitSelection !== null
        ? SelectionApi.isNode(explicitSelection)
          ? SelectionApi.nodes(explicitSelection.paths, {
              anchorPath: explicitSelection.anchorPath,
              focusPath: explicitSelection.focusPath,
              mode: explicitSelection.mode,
            })
          : {
              ...explicitSelection,
              anchor: stripLocationRoots(explicitSelection.anchor),
              focus: stripLocationRoots(explicitSelection.focus),
            }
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
    if (transaction) {
      transaction.protectedInlineSpacerPaths.set(
        selectedRoot,
        protectedInlineSpacerPaths
      );
    }

    const fittedRoots: Record<string, readonly Descendant[]> = {
      [MAIN_ROOT_KEY]: fitted.children,
      ...fitted.roots,
    };
    const currentRoots = getEditorDocumentRoots(editor);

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
                Object.hasOwn(getEditorDocumentRoots(editor), root)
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
      // records add to the editor's.
      const inputRecords = hasValueRecords(snapshotInput)
        ? getValueRecords(snapshotInput)
        : EMPTY_RECORD_STORE;

      if (hasValueRecords(snapshotInput)) {
        const allOps = recordOpsBetween(
          getEditorDocumentRecords(editor),
          inputRecords
        );
        const records = recordPutsOf(
          allOps.has(V4_REGISTER_SET)
            ? filterRecordOps(allOps, (set) => set !== V4_REGISTER_SET)
            : allOps
        );

        if (records.size > 0) {
          applyDocumentChange(
            editor,
            createInternalDocumentChange(new Map(), { records })
          );
        }
      }

      const activeSnapshot = getTransactionSnapshot(editor);
      const inputSharedVer = getRecordSetVersion(inputRecords, V4_REGISTER_SET);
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
          if (field.collab !== 'shared') continue;

          const inputEntry = readRecord(inputSharedVer, field.key);
          const hasInputRegister =
            isRecord(inputEntry) &&
            typeof inputEntry.encoded === 'string' &&
            typeof inputEntry.writeId === 'string';

          if (hasInputRegister) {
            const decoded = cloneFrozen(
              field.deserialize(JSON.parse(inputEntry.encoded as string))
            );

            stageSharedFieldWrite(editor, activeSnapshot, field, decoded);
            continue;
          }

          if (Object.hasOwn(legacySharedMeta, field.key)) {
            stageSharedFieldWrite(
              editor,
              activeSnapshot,
              field,
              cloneFrozen(legacySharedMeta[field.key])
            );
            continue;
          }

          const hasCurrentRegister =
            readRecord(currentRawSharedVer, field.key) !== undefined ||
            activeSnapshot.stagedSharedFields.has(field.key);

          if (hasCurrentRegister) {
            stageSharedFieldWrite(
              editor,
              activeSnapshot,
              field,
              resolveStateFieldInitial(field),
              { clearRegister: true }
            );
          }
        }
      }

      if (hasExplicitSharedRecords) {
        const uninstalledSteps: V4RegisterStep[] = [];
        const allSharedKeys = new Set([
          ...recordSetIds(currentRawSharedVer),
          ...recordSetIds(inputSharedVer),
        ]);

        for (const key of [...allSharedKeys].sort()) {
          if (installedFields.get(key)?.collab === 'shared') continue;

          const beforeEntry = readRecord(currentRawSharedVer, key);
          const afterEntry = readRecord(inputSharedVer, key);

          if (areEditorJsonValuesEqual(beforeEntry, afterEntry)) continue;

          if (afterEntry === undefined) {
            uninstalledSteps.push({
              after: null,
              id: key,
              op: 'set_register',
              set: V4_REGISTER_SET,
              writeId: getCompiledEditorSchema(editor).elementIdMint.next(),
            });
          } else if (
            isRecord(afterEntry) &&
            typeof afterEntry.encoded === 'string' &&
            typeof afterEntry.writeId === 'string'
          ) {
            uninstalledSteps.push({
              after: afterEntry.encoded,
              id: key,
              op: 'set_register',
              set: V4_REGISTER_SET,
              writeId: getCompiledEditorSchema(editor).elementIdMint.next(),
            });
          }
        }

        if (uninstalledSteps.length > 0) {
          applyRecordChange(
            editor,
            createRegisterDocumentChange(uninstalledSteps)
          );
        }
      }

      getActiveUpdateView(editor).annotations.set(documentReplacement, true);
    }
    if (transaction) transaction.reason = 'replace';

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
      const owner = getEditorRuntimeOwner(editor);

      IN_DOCUMENT_REPLACEMENT.add(owner);
      try {
        apply();
      } finally {
        IN_DOCUMENT_REPLACEMENT.delete(owner);
      }
    },
    {
      authority: 'replace',
    }
  );
};

export const replaceSnapshot = (editor: Editor, input: SnapshotInput) => {
  replaceTransformedSnapshot(editor, input);
};

export const resolveSnapshotSelection = (
  editor: Editor,
  selection: PersistedSelection | undefined
): Selection => {
  if (selection === 'start' || selection === 'end') {
    const point = readPointEdge(editor, [], selection);

    return point ? SelectionApi.text({ anchor: point, focus: point }) : null;
  }

  if (selection === undefined || selection === null) return null;

  if (SelectionApi.isNode(selection)) {
    return selection.paths.every((path) => NodeApi.has(editor, path))
      ? SelectionApi.nodes(selection.paths, {
          anchorPath: selection.anchorPath,
          focusPath: selection.focusPath,
          mode: selection.mode,
        })
      : null;
  }

  const anchor = resolveSnapshotPoint(editor, selection.anchor);
  const focus = resolveSnapshotPoint(editor, selection.focus);

  return anchor && focus ? { ...selection, anchor, focus } : null;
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
    const edge = readPointEdge(editor, point.path, 'start');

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
    return readPointEdge(editor, [], 'start') ?? null;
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
  const snapshotInput = readDirectSnapshotInput(editor, input);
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
      ? SelectionApi.isNode(explicitSelection)
        ? SelectionApi.nodes(explicitSelection.paths, {
            anchorPath: explicitSelection.anchorPath,
            focusPath: explicitSelection.focusPath,
            mode: explicitSelection.mode,
          })
        : {
            ...explicitSelection,
            anchor: stripLocationRoots(explicitSelection.anchor),
            focus: stripLocationRoots(explicitSelection.focus),
          }
      : null;
  const inputDocument = {
    children: snapshotInput.children as Value,
    ...(snapshotInput.meta === undefined ? {} : { meta: snapshotInput.meta }),
    ...(snapshotInput.roots === undefined
      ? {}
      : { roots: snapshotInput.roots as Record<RootKey, Value> }),
  };
  const ids = loadElementIds(
    getCompiledEditorSchema(editor),
    inputDocument,
    editorDocumentAdmission(editor)
  );
  const fit = () =>
    representationSelection
      ? getEditorSchema(editor).fitDocumentWithSelection(inputDocument, {
          root: selectedRoot,
          selection: representationSelection,
        })
      : {
          document: getEditorSchema(editor).fitDocument(inputDocument),
          selection: undefined,
        };
  const fitted = ids ? ids.withStandInIds(fit) : fit();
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
    collectValueRecords(
      snapshotInput,
      getCompiledEditorSchema(editor)?.recordSets ?? new Map()
    )
  );

  const admitted = admitEditorDocument(editor, document, ids);

  initializeEditorSchemaDocument(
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
};

/** Normalize a `SnapshotInput` into an admitted document value without mutating editor state. */
export const normalizeSnapshotDocumentValue = <V extends Value>(
  editor: Editor<V>,
  input: SnapshotInput<V>
): EditorDocumentValue<V> => {
  const owner = getEditorRuntimeOwner(editor);
  const snapshotInput = readDirectSnapshotInput(owner, input);
  const inputDocument = {
    children: snapshotInput.children as Value,
    ...(snapshotInput.meta === undefined ? {} : { meta: snapshotInput.meta }),
    ...(snapshotInput.roots === undefined
      ? {}
      : { roots: snapshotInput.roots as Record<RootKey, Value> }),
  };
  const ids = loadElementIds(
    getCompiledEditorSchema(owner),
    inputDocument,
    editorDocumentAdmission(owner)
  );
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
  const admitted = admitEditorDocument(owner, document, ids);
  const { legacySharedMeta, localMeta } = deserializeLocalAndLegacySharedMeta(
    owner,
    admitted.document.meta
  );
  const normalizedRecords = migrateLegacySharedMetaToRecords(
    owner,
    getValueRecords(admitted.document),
    legacySharedMeta
  );

  return createEditorDocumentValue<V>({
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

const CORE_STATE_VIEWS = new WeakMap<object, EditorCoreStateView<any>>();

/**
 * Remove transaction and plugin groups from a public state view.
 *
 * @internal
 */
export const toEditorCoreStateView = <V extends Value>(
  state: EditorCoreStateView<V>
): EditorCoreStateView<V> => {
  const cached = CORE_STATE_VIEWS.get(state);

  if (cached) return cached as EditorCoreStateView<V>;

  const core = Object.freeze({
    children: state.children,
    fragment: state.fragment,
    getField: state.getField,
    key: state.key,
    lastCommit: state.lastCommit,
    marks: state.marks,
    meta: state.meta,
    nodes: state.nodes,
    persisted: state.persisted,
    points: state.points,
    ranges: state.ranges,
    revision: state.revision,
    root: state.root,
    roots: state.roots,
    runtime: state.runtime,
    schema: state.schema,
    selection: state.selection,
    slice: state.slice,
    text: state.text,
    unique: state.unique,
    value: state.value,
    view: state.view,
  }) satisfies EditorCoreStateView<V>;

  CORE_STATE_VIEWS.set(state, core);

  return core;
};

export const initializePublicState = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>,
  options: CreateEditorOptions<V, TPlugins> = {}
) => {
  const initialValue = normalizeEditorValue(options.initialValue);
  const initialChildren = initialValue.children;
  const initialRoots = initialValue.roots;

  if (!NodeApi.isNodeList(initialChildren)) {
    throw new Error('initialValue is invalid! Expected a list of elements.');
  }

  for (const [key, children] of Object.entries(initialRoots)) {
    if (!NodeApi.isNodeList(children)) {
      throw new Error(
        `initialValue.roots.${key} is invalid! Expected a list of elements.`
      );
    }
  }

  CHILDREN.set(editor, initialChildren);
  ROOTS.set(editor, initialRoots);
  RECORDS.set(editor, EMPTY_RECORD_STORE);
  if (initialValue.savedRecordStore !== undefined) {
    UNLOADED_RECORD_STORE.set(editor, initialValue.savedRecordStore);
  } else if (initialValue.savedRecords !== undefined) {
    UNLOADED_RECORDS.set(editor, initialValue.savedRecords);
  }
  CURRENT_CHILDREN_ROOT.set(editor, MAIN_ROOT_KEY);
  DOCUMENT_STATE.set(editor, initialValue.meta);
  EDITOR_COMPOSING.set(editor, false);
  EDITOR_FOCUSED.set(editor, false);
  setEditorMaxLength(editor, options.maxLength);
  EDITOR_READ_ONLY.set(editor, options.readOnly ?? false);
  const initialSelectionValue =
    options.initialSelection !== undefined &&
    options.initialSelection !== null &&
    options.initialSelection !== 'start' &&
    options.initialSelection !== 'end'
      ? options.initialSelection
      : null;
  if (
    initialSelectionValue !== null &&
    !SelectionApi.isSelection(initialSelectionValue)
  ) {
    assertSelectionSupported(editor, initialSelectionValue);
  }
  const initialSelectionRoot =
    initialSelectionValue !== null
      ? (SelectionApi.root(initialSelectionValue) ?? MAIN_ROOT_KEY)
      : MAIN_ROOT_KEY;
  setSelectionStateCaret(
    editor,
    bootstrapCaret(initialSelectionRoot, initialSelectionValue)
  );
  initializeListenerState(editor);
  LAST_COMMIT.set(editor, null);
  initializeStateFieldMap(editor);
  initializeVersionState(editor);
  clearSnapshotCache(editor);

  return Object.freeze({ explicit: initialValue.explicit });
};

/** @internal */
export const loadOpenedRecords = (
  editor: Editor,
  schema: CompiledEditorSchema | undefined
) => {
  const store = UNLOADED_RECORD_STORE.get(editor);

  if (store !== undefined) {
    UNLOADED_RECORD_STORE.delete(editor);
    RECORDS.set(
      editor,
      collectLiveStore(store, schema?.recordSets ?? new Map())
    );
    clearSnapshotCache(editor);
    return;
  }
  if (!UNLOADED_RECORDS.has(editor)) return;

  const json = UNLOADED_RECORDS.get(editor);

  UNLOADED_RECORDS.delete(editor);
  RECORDS.set(
    editor,
    collectRecordStore(json, schema?.recordSets ?? new Map())
  );
  clearSnapshotCache(editor);
};

export const initializeEditorSchemaDocument = (
  editor: Editor,
  value: AdmittedDocument,
  schema: CompiledEditorSchema,
  preserveState = false
) => {
  adoptEditorSchemaDocument(editor, value, schema, preserveState);
};

export const saveEditorSchemaDocument = (editor: Editor) => {
  const document = getEditorDocumentValue(editor);

  return () => {
    adoptEditorSchemaDocument(
      editor,
      document,
      getCompiledEditorSchema(editor)
    );
  };
};

export const saveEditorSchemaSelection = (editor: Editor) => {
  const owner = getEditorRuntimeOwner(editor);
  const caret = getSelectionStateCaret(owner);

  return () => {
    storeCaret(owner, caret);
    clearSnapshotCache(owner);
  };
};

const adoptEditorSchemaDocument = (
  editor: Editor,
  value: EditorDocumentValue,
  schema: CompiledEditorSchema,
  preserveState = false
) => {
  const records = getValueRecords(value);
  const document = withValueRecords(
    snapshotEditorJsonValue(value, 'Editor value'),
    records
  );

  getEditorSchema(editor).adoptDocumentBaseline(document);

  const roots = Object.freeze({
    [MAIN_ROOT_KEY]: document.children,
    ...document.roots,
  });

  CHILDREN.set(editor, getDefined(readNamedRootChildren(roots, MAIN_ROOT_KEY)));
  ROOTS.set(editor, roots);
  CURRENT_CHILDREN_ROOT.set(editor, MAIN_ROOT_KEY);
  if (!preserveState) {
    const { legacySharedMeta, localMeta } = deserializeLocalAndLegacySharedMeta(
      editor,
      document.meta,
      { markHydrated: true }
    );
    const adoptedRecords = migrateLegacySharedMetaToRecords(
      editor,
      records,
      legacySharedMeta
    );

    if (Object.keys(localMeta).length === 0) DOCUMENT_STATE.delete(editor);
    else DOCUMENT_STATE.set(editor, localMeta);
    RECORDS.set(editor, adoptedRecords);
  } else {
    RECORDS.set(editor, records);
  }
  const owner = getEditorRuntimeOwner(editor);

  ROOT_DIRECTORIES.delete(owner);
  for (const children of Object.values(roots)) {
    seedSnapshotIndex(owner, children, schema);
  }
  clearSnapshotCache(editor);
};

export const withActiveReadViewScope = <T>(
  editor: Editor,
  wrap: (<R>(fn: () => R) => R) | undefined,
  read: () => T
): T => withActiveScopeFrame(editor, { activeReadViewWrapper: wrap }, read);

export const withEditorViewSelectionRead = <T>(
  editor: Editor,
  root: string | undefined,
  read: () => T
): T => withActiveScopeFrame(editor, { viewReadRoot: root }, read);
