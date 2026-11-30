export type {
  AnyEditor,
  PluginDependencyReferenceFor,
  PluginDependencyContractReference,
  PluginInstalledCapabilitiesOf,
  PluginTypeProviderOf,
  PluginWitnessFor,
  PluginTypeLambda,
  EditorDirectUpdate,
  EditorGenericMethod,
  EditorNodeTypeProvider,
  EditorStateViewProvider,
  EditorValueTypeProvider,
  EditorUpdateTransactionOf,
  EditorUpdateTransactionProvider,
} from '../interfaces/editor';
export { readEditorOptions } from './editor-options';
export { failInvariant } from './fail-invariant';
export {
  claimsHistoryReplay,
  getDocumentValueNode,
  getEditorCommitNode,
  getEditorCommitSnapshot,
  getEditorCommitValue,
  isRootSelectionChanged,
} from '../core/commit';
export { subscribePublishedCommits } from '../core/commit-publication';
export {
  hasChangeListeners,
  subscribeEditorNodeChange,
  subscribeEditorTextChange,
} from '../core/plugin-registry';
export { isEditorDraftView } from '../core/document-recorder';
export { readingCovered } from '../core/property-validity';
export { observeAnchorStateWork } from '../core/anchor-state';
export {
  captureHistoryAnchor,
  getAnchorRuntimeId,
  type HistoryRangeAnchor,
  mapHistoryAnchor,
  resolveStoredAnchor,
  restoreHistoryAnchor,
} from '../core/anchor';
export { readCoreWork, type CoreWork } from '../core/work';
export {
  getRecordSetVersion,
  getValueRecords,
  readRecord,
  type RecordSetVersion,
  recordSetChanges,
  recordSetIds,
} from '../core/record-store';
export {
  markRootViewInteraction,
  readCaretViewIn,
  readRootContentTarget,
  readRootViewContentUse,
  readRootViewUse,
  readShownViewUse,
  subscribeShownViewUse,
} from '../core/root-target';
export { readRootEntries } from '../core/root-entries';
export { sameResult } from '../core/same-result';
export { getNodeKeyDOMValue } from '../utils/node-keys';
export { getTextSearchScope } from './text-run';
export {
  above,
  addMark,
  collapse,
  delete,
  deleteSlice,
  deselect,
  edges,
  first,
  fragment,
  getPluginRegistry,
  getLastCommit,
  getPathByNodeKey,
  getNodeKey,
  hasBlocks,
  hasInlines,
  hasPath,
  hasTexts,
  insertNode,
  insertNodes,
  insertSoftBreak,
  isEdge,
  isEmpty,
  isEnd,
  isInline,
  isStart,
  isVoid,
  last,
  levels,
  liftNodes,
  mergeNodes,
  moveNodes,
  next,
  parent,
  path,
  point,
  previous,
  projectRange,
  range,
  removeMark,
  removeNodes,
  reset,
  select,
  setNodes,
  setPoint,
  setSelection,
  splitNodes,
  toggleMark,
  unsetNodes,
  unwrapNodes,
  wrapNodes,
} from '../interfaces/editor';
export {
  dispatchCommand,
  evaluateCommand,
  getActiveCommandEditor,
  probeCommandNativeEquivalent,
} from '../core/command-registry';
export { txStored } from '../core/tx-only';
export { createDetachedContentSlice } from '../core/content-slice';
export {
  findEndMatterLandingIndex,
  splitTopLevelEndMatter,
} from '../core/slice-end-matter';
export {
  assertDetachedSelectionSupported,
  mapDetachedSelectionThroughChange,
} from '../core/selection-protocol';
export { completePersistedDocumentFields } from '../core/persisted-document';
export { getStateFieldEqualityFn } from '../core/state-fields';
export {
  getEditorAuthoredDocumentCapability,
  withCompiledEditorSchemaCapabilityEntries,
  createDormantEditor,
  initializePluginEntries,
  initializePlugins,
} from '../create-editor';
export { isAuthorId } from '../core/authored-document-capability';
export {
  createAuthoredEditorView,
  getCarriedCaretEditor,
  getCarriedRootEditor,
  getViewAuthor,
  getViewPresentation,
  projectEditorView,
  readOptionalRuntimeRootEditorLookup,
  readShownDocument,
  readShownElementById,
  readShownRecords,
  readViewPage,
  retainViewPresentation,
  withMountedPresentation,
} from '../editor-runtime-view';
export {
  getStateViewPresentation,
  onPresentationRelease,
  type ViewPresentation,
} from '../core/view-presentation';
export {
  getCaretOwner,
  holdsCaret,
  setSelectionAsView,
} from '../core/view-carets';
export { createEditorOwner } from '../core/editor-owner';
export {
  getCompiledPropertyCandidates,
  preserveCompiledSchemaPropertyIdentity,
  tracksPlaces,
  type CompiledEditorSchema,
} from '../core/schema-compiler';
export { getSchemaElementSourceReference } from '../core/schema-definition';
export { getPluginCompartmentInput } from '../core/plugin-compartment';
export { setDOMClipboardFormatKey } from './clipboard-format-key';
export {
  containsCompleteEditorSchema,
  brandPluginDescriptor,
  compilePlugin,
  compilePluginInput,
  getCompiledEditorConfiguration,
  getInstalledPlugin,
  getInstalledPluginApi,
  isPlugin,
  reportEditorLifecycleError,
  resolveInstalledPlugin,
  startEditor,
  releaseEditor,
  setPluginPortalFactory,
  withPluginPortalCandidates,
} from '../core/plugin';
export { notifyObservers, runEditorObserver } from '../core/lifecycle-error';
export {
  canPlaceBlocksAtPath,
  landNodePropertiesAt,
  createDetachedEditorSchema,
  getCompiledEditorSchemaFromApi,
  withMintingFitDocument,
} from '../core/editor-schema';
export type { InternalEditorSchemaApi } from '../core/editor-schema';
export type {
  AuthoredDocumentReview,
  AuthoredDocumentReviewMark,
  NativeAuthoredDocumentCapability,
} from '../core/authored-document-capability';
export type {
  EditorSchemaSourceProvider,
  EditorSchemaPluginProvider,
  SchemaNodeTypeProvider,
} from '../core/schema-source.internal';
export {
  getEditorRuntimeOwner as getInternalEditorRuntimeOwner,
  getEditorRuntime,
  hasEditorRuntime,
} from '../core/editor-runtime';
export {
  createPluginUpdateProxy,
  resolvePluginMethod,
} from '../core/plugin-dispatch';
export { isTxOnlyMethod } from '../core/tx-only';
export type {
  InternalCompiledPluginPublicationEntry,
  InternalPluginPublicationEntry,
} from '../core/editor-runtime';
export {
  getCompiledEditorSchema,
  getPluginContributions,
} from '../core/plugin-registry';
export { exportContentSlice } from '../core/editor-read-execution';
export { joinKeepsPrefixOccupant } from '../core/prefix-occupant-join';
export {
  serializeStructuralPlainText,
  type StructuralPlainTextDiagnostic,
  type StructuralPlainTextResult,
} from '../core/plain-text';
export {
  attachTransactionSpecAfterCommit,
  didCommitChangePersistedValue,
  getActiveEditorUpdateId,
  getActiveEditorUpdateIds,
  getActiveEditorUpdateTags,
  getActiveEditorTransaction,
  getCommitDocumentValue,
  getCurrentSelectionRoot as getEditorSelectionRoot,
  getEditorRuntimeRootKeys,
  getEditorUpdateRoot,
  fitSlicePlacements,
  getLiveNode as getEditorLiveNode,
  getMutationVersion,
  getSnapshotVersion,
  getUpdateStartValue,
  withTransactionSpecDraftRead,
  withEditorDocumentProjection,
  isEditorDryRun,
  isEditorPublishingCommit,
  runTrustedUpdate,
  scheduleAfterCommitNotification,
  setChildren as setEditorChildren,
  setEditorComposing,
  setEditorTransactionViewTransform,
  setEditorStateViewTransform,
  setCurrentMarks as setEditorMarks,
  setTargetRuntime as setEditorTargetRuntime,
  readEditorCommitChangesHistoryTopStep,
  readEditorCommitHistoryEntry,
  recordEditorHistoryEffect,
  readElementPropertyWrites,
  notifyEditorAdmissionChange,
  registerEditorAdmissionCheck,
  registerEditorTransactionGuard,
  resolveLocationRoot,
  fingerprintEditorDocumentValue,
  subscribeCaretTarget,
  subscribeEditorViewState,
  subscribeSharedEditorViewState,
  withEditorUpdateRootScope,
} from '../core/public-state';
export type { ElementPropertyWrite } from '../core/public-state';
export { projectRangeInSnapshot } from '../range-projection';
export {
  EditorRefusalError,
  publishEditorRefusal,
  subscribeEditorRefusals,
} from '../core/refusal';
export {
  hasNonWritableAt,
  hasNonWritableContributors,
  isElementNonWritable,
  nonWritableContent,
  nonWritableRoot,
} from '../core/non-writable';
export {
  readCommitRootIndex,
  visitDocumentChangeSections,
} from '../core/change-sections';
export { skipHistoryIfOnlyProperties } from '../core/history-skip';
export { HISTORY_ABSORB_DELETED_TAG } from '../core/update-policy';
export { mapSemanticUpdateMethodArguments } from '../core/semantic-update-method';
export { getSelectionDOMRange } from '../core/selection-protocol';
export {
  assertEditorDocumentContainers,
  EDITOR_DOCUMENT_FIELDS,
  type EditorDocumentShapeIssue,
  type EditorRecordIssue,
  getEditorDocumentShapeIssueMessage,
  isEnvelopeInput,
  readDocumentRecord,
  readPersistedEnvelope,
  readStoredEditorDocument,
  rejectEditorRecord,
} from '../core/document-shape';
export {
  cloneEditorJsonValue,
  snapshotEditorJsonValue,
} from '../core/value-codec';
export {
  authoredDirectProperties,
  configureAuthoredView,
  getAuthoredUpdateView,
  getAuthoredViewCommit,
  getViewCommitSource,
  hasAuthoredRuntime,
  isAuthoredFormatOnlyPropertyWrite,
  liftAuthoredRange,
  liftAuthoredViewRange,
  readAuthoredChangeBridge,
  readAuthoredProjectedRoot,
  readAuthoredViewKey,
  readShownPreview,
  readAuthoredView,
  withStoredAuthoredRead,
} from '../core/authored-runtime';
export {
  isProposeOnlyView,
  projectEditorViewCommit,
} from '../editor-runtime-view';
export { projectAuthoredRange } from '../core/project-range';
export { normalizeSetValues } from '../core/change/transform';
export {
  isDocumentView,
  withDocumentViewRead,
} from '../core/document-view-read';
export { formatDebugValue } from '../utils/format-debug-value';
export { isObject } from '../utils/is-object';
export {
  getReaderRange,
  MAIN_ROOT_KEY,
  readDocumentRootChildren,
  readNamedRootChildren,
} from './root-location';
export { readDocumentRange } from './document-range';
export { vetoesWrite } from '../core/node-write-veto';
export { buildDefaultChild } from '../editor/insert-default-child';
export {
  normalizeSelectorDependencies,
  selectorDependenciesSubscriptionKey,
} from '../core/selector-dependencies';
export { createEditorSelectorStore } from '../core/selector-store';
export { isGeckoDOMHost } from './dom-host-engine';
export {
  setDOMTextSyncRendererCapability,
  setRetainedTextFlowRendererCapability,
} from './dom-text-sync';
export { createCompiledHotkeyMatcher } from './hotkey-matcher';
export { isBoundToSharedRoom } from '../core/shared-room';
export {
  type EditableKeyDownFallbackEvent,
  type EditableKeyDownFallbackHandler,
  registerEditableKeyDownFallback,
  runEditableKeyDownFallback,
} from './editable-key-down-fallback';
export { withPliteReactPreservedSelection } from './update-policy';
