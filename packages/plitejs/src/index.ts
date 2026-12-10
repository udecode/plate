import './core/lens-bootstrap';

export {
  defineEditorSchema,
  definePlugin,
  definePluginPoint,
} from './core/plugin';
export { defineCommand } from './core/command-registry';
export { editorCommands } from './core/editor-commands';
export { editorReads } from './core/editor-reads';
export { transfer, transferVeto } from './core/transfer';
export {
  type AuthoredTouch,
  authoredVeto,
  type AuthoredVeto,
} from './core/authored-veto';
export {
  nodeWriteVeto,
  type NodeWriteVeto,
  type NodeWriteVetoInput,
} from './core/node-write-veto';
export type {
  AuthoredDocumentProjection,
  AuthoredProjectionDiagnostic,
} from './core/authored-document-capability';
export type {
  TransferApi,
  TransferPlugin,
  TransferRead,
} from './core/transfer';
export type {
  TransferAdoptInput,
  TransferCheck,
  TransferDiagnostic,
  TransferEdge,
  TransferInput,
  TransferIntent,
  TransferLandingInput,
  TransferOutcome,
  TransferPatch,
  TransferPatchProperties,
  TransferPayload,
  TransferRefusalReason,
  TransferRelation,
  TransferSide,
  TransferSideInput,
  TransferSourceInput,
  TransferLandingTarget,
  TransferTarget,
  TransferVeto,
  TransferVetoInput,
  TransferWrap,
} from './core/transfer-types';
export type {
  SliceLanding,
  SliceLandingInput,
  SliceLandingTarget,
} from './core/slice-landing-types';
export { ContentSlice } from './core/content-slice';
export type {
  Anchor,
  AnchorAssociation,
  AnchorDeletionPolicy,
  AnchorOptions,
  AnchorValue,
  RangeAnchorAssociation,
  ReadonlyAnchor,
} from './core/anchor';
export {
  captureTextQuoteAnchor,
  captureTextQuoteAnchorInNodes,
  captureTextQuoteAnchorsInNodes,
  isRelativeAnchorOffset,
  isTextQuoteAnchor,
  relocateTextQuoteAnchor,
  relocateTextQuoteAnchorInNodes,
  type CaptureTextQuoteInNodesOptions,
  type CaptureTextQuoteOptions,
  type RelativeAnchorOffset,
  type RelocateTextQuoteInNodesOptions,
  type RelocateTextQuoteOptions,
  type TextQuoteAnchor,
  type TextQuoteEndpointHint,
  type TextQuoteHint,
  type TextQuoteNodesSchema,
  type TextQuoteRelocation,
  type TextQuoteSelector,
} from './core/text-quote-anchor';
export {
  canonicalDocumentDigest,
  canonicalJsonString,
} from './core/canonical-digest';
export { DocumentChange } from './core/document-change';
export type {
  DOMElementSpec,
  DOMLeafSpec,
  DOMLeafTagSpec,
  DOMSpecAttributeValue,
  DOMWrapperSpec,
} from './core/dom-spec';
export type {
  DocumentChangeJson,
  JsonEditorValue,
  JsonNode,
} from './core/document-change';
export { definePluginCompartment } from './core/plugin-compartment';
export type {
  PluginCompartment,
  PluginCompartmentValue,
} from './core/plugin-compartment';
export { property, schema, target } from './core/schema-definition';
export type { PropertyBuilderApi } from './core/schema-definition';
export { EditorSchemaValidationError } from './core/schema-validation';
export {
  documentReplacement,
  setEditorReadOnly,
  setEditorViewing,
} from './core/public-state';
export { defineStateField } from './core/state-field';
export { defineRecordSet } from './core/record-schema';
export { EditorRecordConstraintError } from './core/record-constraints';
export { defineIndex, EditorIndexCycleError } from './core/index-bootstrap';
export { createBranch } from './core/branch';
export { isEditorBranch } from './core/branch-host';
export type {
  BlockIdSpanMap,
  BlockSpanEntry,
  ParsedBlockSpan,
  SpanFidelity,
  TextSourceSpan,
  WorkspaceCodecParseResult,
  WorkspaceCodecSerializeResult,
  WorkspaceCodecSerializeSpansInput,
  WorkspaceDocumentCodec,
} from './interfaces/bridge';
export type {
  EditorBranch,
  EditorBranchBlockedReason,
  EditorBranchCheckpoint,
  EditorBranchConflict,
  EditorBranchConflictChoice,
  EditorBranchConflictKind,
  EditorBranchConflictStrategy,
  EditorBranchConflictTarget,
  EditorBranchControls,
  EditorBranchDiff,
  EditorBranchMergeOptions,
  EditorBranchMergeResult,
  EditorBranchOptions,
  EditorBranchProposalOptions,
  EditorBranchRebaseOptions,
  EditorBranchRebaseResult,
} from './interfaces/branch';
export type {
  BucketIndexSpec,
  EditorBucketIndex,
  EditorIndex,
  EditorIndexReader,
  EditorKeyedIndex,
  IndexElementEntry,
  IndexElementPathEntry,
  IndexReadContext,
  IndexReadNodesApi,
  IndexReadRecordsApi,
  IndexSchemaView,
  KeyedIndexSpec,
  SingletonIndexSpec,
} from './interfaces/index-engine';
export {
  compareFractionalKeys,
  fractionalKeyBetween,
  fractionalKeysBetween,
  isValidFractionalKey,
} from './core/fractional-index';
export {
  addORSet,
  addPNCounter,
  createORSet,
  createPNCounter,
  hasORSet,
  mergeORSet,
  mergePNCounter,
  observeORSetAdds,
  readORSet,
  readPNCounter,
  removeORSet,
} from './core/crdt-aggregates';
export type {
  ORSetEntry,
  ORSetState,
  PNCounterState,
  RecordCrdtCounterCell,
} from './core/crdt-aggregates';
export {
  applyRecordCrdtOp,
  compareRecordStamp,
  createRecordCrdtState,
  createRecordStamp,
  materializeRecordCrdtState,
  mergeRecordCrdtState,
  observeRecordSetRemovals,
} from './core/record-crdt';
export type {
  ObservedRecordSetRemovals,
  RecordCrdtEntry,
  RecordCrdtFieldCell,
  RecordCrdtOp,
  RecordCrdtScalarCell,
  RecordCrdtState,
  RecordStamp,
} from './core/record-crdt';
export {
  evaluateMutationBudget,
  measureMutationBudget,
  mutationBudgetRefusalCode,
  tightestMutationBudget,
  validateMutationBudget,
} from './core/mutation-budget';
export type {
  MeasureMutationBudgetOptions,
  MutationBudget,
  MutationBudgetLimit,
  MutationBudgetResult,
  MutationBudgetSchema,
  MutationBudgetUsage,
  MutationBudgetViolation,
} from './core/mutation-budget';
export {
  type RevealTargetHandler,
  revealEditorTarget,
  revealTarget,
} from './core/reveal-target';
export { screenReaderAnnouncementEffect } from './core/screen-reader-announcement';
export {
  defineEffect,
  defineUpdateAnnotation,
} from './core/transaction-values';
export { locateAt, txLocate, txOnly, txSelection } from './core/tx-only';
export type {
  TxDeclaredMethod,
  TxMethodDeclarations,
  TxOnlyMethod,
} from './core/tx-only';
export { createEditor } from './create-editor';
export { defineRecordLens } from './core/lens';
export { composeLenses, defineLens } from './core/lens-bootstrap';
export {
  liftLensChange,
  projectDocumentChange,
} from './core/lens-change-project';
export {
  isLensPathPrunedContainer,
  isLensRangeVisible,
} from './core/lens-host';
export { EditorLensError } from './interfaces/lens';
export type {
  EditorLens,
  EditorLensBlocksSpec,
  EditorLensElementsSpec,
  EditorLensErrorCode,
  EditorLensHoistRange,
  EditorLensHoistSpec,
  EditorLensRecordsSpec,
  EditorLensRootsSpec,
  EditorLensSpec,
  EditorLensTextMask,
  EditorLensTextSpec,
  EditorRecordSetLens,
  EditorRecordSetLensSpec,
  LensBlockContext,
  LensBlockWriteContext,
  LensElementContext,
  LensReadContext,
  LensRecordFieldAccess,
  LensRecordFieldKey,
  LensRecordPutInput,
  LensRecordValue,
  LensRecordWriteContext,
  LiftLensChangeOptions,
  ProjectDocumentChangeOptions,
} from './interfaces/lens';
export {
  DEFAULT_SENSITIVITY_LATTICE,
  defineSensitivityLattice,
  dominatesSensitivity,
  joinSensitivity,
  propagateTaint,
  type CompiledSchemaSensitivityView,
  type DocumentSensitivitySummary,
  type PropagateTaintDeclassifyContext,
  type PropagateTaintOptions,
  type PropagateTaintResult,
  type ReadDocumentSensitivityOptions,
  type SchemaSensitivitySource,
  type SensitivityDeclassification,
  type SensitivityLabel,
  type SensitivityLattice,
  type SensitivityLatticeSpec,
  type TaintCyclePolicy,
} from './core/sensitivity';
export { readDocumentSensitivity } from './core/sensitivity-document';
export {
  createSensitivityLens,
  type CreateSensitivityLensOptions,
} from './core/sensitivity-lens';
export { createEditorView } from './editor-runtime-view';
export { isEditor } from './interfaces/editor';
export type {
  BlockInsertOptions,
  CompatibleEditorCommand,
  CreateEditorOptions,
  Editor,
  EditorAboveOptions,
  EditorBlockOptions,
  EditorCan,
  EditorCanTransaction,
  EditorCanonicalUpdateTag,
  EditorCommand,
  EditorCommandAroundHandler,
  EditorCommandContinuation,
  EditorCommandDescriptor,
  EditorCommandDispatch,
  EditorDirectCommandDispatch,
  EditorCommandHandler,
  EditorCommandInput,
  EditorCommandPlace,
  EditorCommandResult,
  EditorCommit,
  EditorCommitChangeKind,
  EditorCommitChanged,
  EditorCommitContext,
  EditorCommitHandler,
  EditorCommitListener,
  EditorCommitRecordDelta,
  EditorCommitRuntimeChangeKind,
  EditorSliceReadOptions,
  EditorCoreStateView,
  EditorCoreUpdateMethods,
  EditorCoreUpdateTransaction,
  EditorTransactionRecordsApi,
  EditorTransactionSliceApi,
  EditorDocumentRecords,
  EditorDocumentValue,
  EditorLevelsOptions,
  EditorNextOptions,
  EditorNodeGetOptions,
  EditorNodesReadOptions,
  PersistedDocument,
  PersistedSelection,
  EditorParentOptions,
  EditorPreviousOptions,
  EditorEffect,
  EditorEffectHistoryKind,
  EditorEffectType,
  EditorValuePersistence,
  EditorElementBehavior,
  EditorElementEntry,
  DefinitionOf,
  Plugin,
  SchemaPlugin,
  PluginApiFactory,
  PluginApiFactoryContext,
  PluginDefinition,
  PluginDefinitionInput,
  PluginDependencyReference,
  PluginReference,
  EditorInstalledApiGroups,
  EditorInstalledReadGroups,
  EditorInstalledUpdateGroups,
  EditorToggleMarkOptions,
  PluginInput,
  PluginContribution,
  PluginContributionInput,
  PluginPoint,
  PluginPortal,
  PluginReadContext,
  PluginReadFactory,
  PluginReadFactoryContext,
  PluginReadMiddlewareFactory,
  PluginUpdateFactory,
  PluginUpdateFactoryContext,
  EditorNodeChangeContext,
  EditorNodeChangeHandler,
  PluginActivationContext,
  PluginCapabilities,
  PluginCleanupContext,
  PluginCandidateEditor,
  PluginCandidateContext,
  PluginMigrationContext,
  PluginReconfigureOptions,
  EditorLifecycleError,
  EditorLifecycleErrorSink,
  EditorNodeChangeKind,
  PluginTypeProvider,
  PluginTypes,
  EditorFragmentReadOptions,
  EditorSliceDeletionOptions,
  EditorIsEditorOptions,
  EditorMarks,
  EditorMarksOf,
  EditorNodesOptions,
  EditorRead,
  EditorReadAroundHandler,
  EditorReadContext,
  EditorReadDescriptor,
  EditorReadInput,
  EditorReadMethods,
  EditorReadMethodTree,
  EditorReadMethodRecord,
  EditorReadRegistration,
  EditorReadResult,
  EditorStateSliceApi,
  EditorReplaceChildrenOptions,
  EditorReplaceNodeOptions,
  EditorSelectionBlockOptions,
  EditorSchemaGetProperty,
  EditorSchemaPropertyReadOptions,
  EditorSchemaReadProperty,
  EditorSchemaVocabulary,
  EditorSnapshot,
  EditorStateField,
  EditorStateFragmentApi,
  EditorStateMarksApi,
  EditorStateNodesApi,
  EditorStatePointsApi,
  EditorStateRangesApi,
  EditorStateRecordsApi,
  EditorStateRuntimeApi,
  EditorStateSchemaApi,
  EditorStateSelectionApi,
  EditorStateTextApi,
  EditorStateUniqueApi,
  EditorStateValueApi,
  EditorStateView,
  EditorStateViewApi,
  EditorTextChangeContext,
  EditorTextChangeHandler,
  EditorBreakExitOptions,
  EditorTransactionBlocksApi,
  EditorTransactionBreakApi,
  EditorTransactionChangesApi,
  EditorTransactionAnnotationsApi,
  EditorTransactionEffectsApi,
  EditorTransactionPluginsApi,
  EditorTransactionAnchor,
  EditorTransactionAnchorApi,
  EditorTransactionMarksApi,
  EditorTransactionNodesApi,
  EditorTransactionRootsApi,
  EditorTransactionSelectionApi,
  EditorTransactionSpecBuilder,
  EditorTransactionTagsApi,
  EditorTransactionChangeContext,
  EditorTransactionChangeHandler,
  EditorTransactionChanged,
  EditorTransactionDocumentChangeKind,
  EditorTransactionRemoved,
  EditorTransactionTopLevelRange,
  EditorTransactionTextApi,
  EditorTransactionValueApi,
  EditorBlockToggleOptions,
  EditorToggleBlockOptions,
  EditorUpdateContext,
  EditorUpdate,
  EditorUpdateMethods,
  EditorUpdatePolicy,
  EditorUpdatePolicyFor,
  EditorUpdateRecordsApi,
  EditorUpdateResult,
  EditorUpdateTag,
  EditorUpdateTagInput,
  EditorUpdateAnnotation,
  EditorUpdateTransaction,
  EditorUpdateValueFromPlugin,
  EditorUniqueHolder,
  EditorEffectHistoryReplayContext,
  EditorEffectHistoryReplayResult,
  HistoryApi,
  HistoryBatchEntry,
  HistoryEntrySummary,
  HistoryMissingParentPolicy,
  HistoryOutcome,
  HistoryRecordOptions,
  HistoryRecordResult,
  HistoryReplayOptions,
  HistoryResult,
  HistoryRevertOptions,
  HistoryRevertTarget,
  HistoryScopeFilter,
  HistorySessionOwner,
  HistorySessionReplay,
  HistorySettlement,
  EditorNodeUnsetOptions,
  EditorRootEntry,
  EditorRootOwner,
  EditorValueFromPlugins,
  EditorView,
  EditorViewOptions,
  PluginsOf,
  RecordPatchDelta,
  InitialValue,
  NamedRootKey,
  NodeTarget,
  ElementIdTarget,
  TextTarget,
  WithNodeTarget,
  PlacedTarget,
  RootKey,
  NodeKey,
  SnapshotIndex,
  SnapshotInput,
  ValueReplaceOptions,
  LocalStateFieldDescriptor,
  SharedStateFieldDescriptor,
  StateFieldDescriptor,
  StateFieldHistoryPolicy,
  StateFieldInitial,
  StateFieldValueInput,
  TopLevelRuntimeRange,
  TransactionSpec,
  ReadValue,
  Value,
  ValueOf,
} from './interfaces/editor';
export type {
  EditorSelectorDependencies,
  EditorSelectorDependency,
  EditorViewStateDependency,
} from './core/selector-dependencies';
export { PluginPublicationError } from './core/plugin';

export type {
  EditorRuntimeCarrier,
  EditorRuntimeOwnerOf,
} from './core/editor-runtime';
export { getPublicEditorRuntimeOwner as getEditorRuntimeOwner } from './editor-runtime-view';

export {
  createSpeculativeDecorationSource,
  getSpeculativeLane,
  getSpeculativeLanes,
  openSpeculativeLane,
  speculativePromotion,
  subscribeSpeculativeLanes,
} from './core/speculative';
export {
  commitOrigin,
  defineTrigger,
  evaluateTriggers,
  OUTBOX_DEFAULT_MAX_ATTEMPTS,
  OUTBOX_MAX_ATTEMPTS,
  OUTBOX_MAX_INTENTS_PER_COMMIT,
  OUTBOX_MAX_PAYLOAD_BYTES,
  TRIGGER_DEFAULT_MAX_HOP_DEPTH,
  TRIGGER_MAX_HOP_DEPTH,
  type CommitOrigin,
  type EditorTriggerContext,
  type EvaluatedOutboxIntent,
  type OutboxIntentDraft,
  type TriggerDefinition,
} from './core/trigger';
export {
  composeSchemaLenses,
  convertValue,
  defaultField,
  defineSchemaLensGraph,
  invertSchemaLens,
  isSchemaLens,
  isSchemaLensGraph,
  renameElement,
  renameField,
  renameRecordSet,
  SchemaLensError,
  translateContentSliceWithSchemaLens,
  translateDocumentChangeWithSchemaLens,
  translateDocumentWithSchemaLens,
  wrapNode,
} from './core/schema-lens';
export type * from './interfaces/schema-lens';
export type * from './interfaces/decoration';
export type * from './interfaces/speculative';
export * from './interfaces/element';
export type * from './interfaces/json';
export * from './interfaces/location';
export * from './interfaces/node';
export * from './interfaces/selection';
export {
  createSelectionBookmark,
  isSelectionBookmark,
  mapSelectionBookmark,
  resolveSelectionBookmark,
  type MapSelectionBookmarkOptions,
  type SelectionBookmark,
  type SelectionNodeBookmark,
  type SelectionPointBookmark,
  type SelectionRangeBookmark,
} from './core/selection-bookmark';
export type * from './interfaces/schema';
export type * from './interfaces/schema-validation';
export * from './interfaces/path';
export * from './interfaces/point';
export * from './interfaces/range';
export * from './interfaces/text';
export type * from './interfaces/transforms/node';
export type * from './interfaces/transforms/selection';
export type * from './interfaces/transforms/text';
export type * from './types';
export {
  type DebugValueScrubber,
  setDebugValueScrubber,
} from './utils/format-debug-value';
