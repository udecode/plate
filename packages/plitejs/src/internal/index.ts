export type {
  AnyEditor,
  PluginDependencyReferenceFor,
  PluginDependencyContractReference,
  PluginInstalledCapabilitiesOf,
  PluginTypeProviderOf,
  PluginWitnessFor,
  EditorDirectUpdate,
  EditorGenericMethod,
  StripTxOnly,
  EditorNodeTypeProvider,
  EditorStateViewProvider,
  EditorValueTypeProvider,
  EditorUpdateTransactionProvider,
} from '../interfaces/editor';
export { getEditorCommitSnapshot, getEditorCommitValue } from '../core/commit';
export { subscribePublishedCommits } from '../core/commit-publication';
export {
  hasChangeListeners,
  subscribeEditorNodeChange,
  subscribeEditorTextChange,
} from '../core/plugin-registry';
export { isEditorClosingOrDestroyed } from '../core/plugin-lifecycle';
export { refuseWritePolicy } from '../core/view-presentation';
export { isEditorDraftView } from '../core/document-recorder';
export { readingCovered } from '../core/property-validity';
export {
  captureHistoryAnchor,
  getAnchorRuntimeId,
  isRangeReplacedAsSlice,
  mapHistoryAnchor,
  resolveStoredAnchor,
  restoreHistoryAnchor,
} from '../core/anchor';
export { readCoreWork } from '../core/work';
export {
  getRecordSetVersion,
  getValueRecords,
  readRecord,
  recordSetChanges,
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
export { sameResult } from '../core/same-result';
export { dispatchCommand } from '../core/command-dispatch';
export {
  evaluateCommand,
  getActiveCommandEditor,
  probeCommandNativeEquivalent,
} from '../core/command-registry';
export { txStored } from '../core/tx-only';
export { createDetachedContentSlice } from '../core/content-slice';
export { notePasteLoss } from '../core/slice-landing';
export {
  assertDetachedSelectionSupported,
  mapDetachedSelectionThroughChange,
} from '../core/selection-protocol';
export { completePersistedDocumentFields } from '../core/persisted-document';
export { getStateFieldEqualityFn } from '../core/state-fields';
export { isPersistedEffect } from '../core/state-handles';
export {
  getEditorAuthoredDocumentCapability,
  withCompiledEditorSchemaCapabilityEntries,
  createBranchEditor,
  createDormantEditor,
  initializePluginEntries,
} from '../core/create-core-editor';
export {
  getBranchDynamicPluginInputs,
  registerEditorBranchFactory,
} from '../core/branch-host';
export { setEditorDefaultAuthor } from '../core/owner-store';
export { getViewPresentation } from '../core/view-presentation';
export {
  getCarriedCaretEditor,
  getCarriedRootEditor,
  readOptionalRuntimeRootEditorLookup,
  retainViewPresentation,
  withMountedPresentation,
} from '../core/view-mount';
export {
  createAuthoredEditorView,
  projectEditorView,
} from '../editor-runtime-view';
export {
  getViewAuthor,
  readShownDocument,
  readShownRecords,
  readViewPage,
} from '../core/view-scope';
export { readShownElementById } from '../core/state-view';
export {
  getStateViewPresentation,
  onPresentationRelease,
} from '../core/view-presentation';
export {
  getCaretOwner,
  setSelectionAsView,
  setShownSelectionAsView,
} from '../core/view-carets';
export { createEditorOwner } from '../core/editor-owner';
export { preserveCompiledSchemaPropertyIdentity } from '../core/schema-compiler';
export { getSchemaElementSourceReference } from '../core/schema-definition';
export { getPluginCompartmentInput } from '../core/plugin-compartment';
export { setDOMClipboardFormatKey } from './clipboard-format-key';
export {
  containsCompleteEditorSchema,
  brandPluginDescriptor,
  compilePluginInput,
  isPlugin,
  reportEditorLifecycleError,
  resolveInstalledPlugin,
  setPluginPortalFactory,
} from '../core/plugin';
export { withPluginPortalCandidates } from '../core/public-plugin';
export { notifyObservers, runEditorObserver } from '../core/lifecycle-error';
export {
  canPlaceBlocksAtPath,
  landNodePropertiesAt,
  createDetachedEditorSchema,
  getCompiledEditorSchemaFromApi,
  withMintingFitDocument,
} from '../core/editor-schema';
export { getEditorRuntimeOwner as getInternalEditorRuntimeOwner } from '../core/editor-runtime';
export {
  createPluginUpdateProxy,
  resolvePluginMethod,
} from '../core/plugin-dispatch';
export { isTxOnlyMethod } from '../core/tx-only';
export { isEditorLensView } from '../core/lens-host';
export {
  getCompiledEditorSchema,
  getPluginContributions,
} from '../core/plugin-registry';
export { exportContentSlice } from '../core/editor-read-execution';
export { joinKeepsPrefixOccupant } from '../core/prefix-occupant-join';
export {
  didCommitChangePersistedValue,
  getCommitDocumentValue,
  fingerprintEditorDocumentValue,
} from '../core/document-revisions';
export {
  getActiveEditorUpdateId,
  getActiveEditorUpdateIds,
  getActiveEditorUpdateTags,
  getEditorUpdateRoot,
  getMutationVersion,
  getSnapshotVersion,
  isEditorDryRun,
} from '../core/owner-store';
export { fitSlicePlacements } from '../core/slice-fit';
export { setEditorStateViewTransform } from '../core/state-view';
export { readElementPropertyWrites } from '../core/state-live-queries';
export { resolveLocationRoot } from '../core/state-target-routing';
export { setTargetRuntime as setEditorTargetRuntime } from '../core/target-runtime';
export {
  isEditorPublishingCommit,
  scheduleAfterCommitNotification,
} from '../core/commit-observers';
export {
  getUpdateStartValue,
  withTransactionSpecDraftRead,
  withEditorUpdateRootScope,
} from '../core/draft-selection';
export {
  readEditorCommitChangesHistoryTopStep,
  readEditorCommitHistoryEntry,
} from '../core/history-bridge';
export { withEditorDocumentProjection } from '../core/projection-index';
export {
  registerEditorAdmissionCheck,
  registerEditorTransactionGuard,
} from '../core/record-commit-enforcement';
export { setEditorPluginInputValidator } from '../core/transaction-commit-phases';
export {
  attachTransactionSpecAfterCommit,
  getActiveTransactionEndedHandlers,
  afterActiveTransactionEnds,
} from '../core/transaction-spec';
export { getActiveEditorTransaction } from '../core/transaction-view';
export {
  notifyEditorAdmissionChange,
  subscribeCaretTarget,
  subscribeEditorViewState,
  subscribeSharedEditorViewState,
} from '../core/view-state';
export { EditorRefusalError, subscribeEditorRefusals } from '../core/refusal';
export {
  hasNonWritableAt,
  nonWritableContent,
  nonWritableRoot,
} from '../core/non-writable';
export {
  readCommitRootIndex,
  visitDocumentChangeSections,
} from '../core/change-sections';
export { skipHistoryIfOnlyProperties } from '../core/history-skip';
export { mapSemanticUpdateMethodArguments } from '../core/semantic-update-method';
export { readDocumentRecord } from '../core/document-shape';
export { snapshotEditorJsonValue } from '../core/value-codec';
export {
  authoredDirectProperties,
  configureAuthoredView,
  getAuthoredUpdateView,
  getAuthoredViewCommit,
  getViewCommitSource,
  liftAuthoredRange,
  liftAuthoredViewRange,
  readAuthoredChangeBridge,
  readAuthoredProjectedRoot,
  readAuthoredView,
  withStoredAuthoredRead,
} from '../core/authored-runtime';
export { readEditorSyncAccess } from '../core/sync-runtime';
export { isProposeOnlyView } from '../core/view-scope';
export { projectEditorViewCommit } from '../core/view-commit';
export {
  isDocumentView,
  withDocumentViewRead,
} from '../core/document-view-read';
export {
  normalizeSelectorDependencies,
  selectorDependenciesSubscriptionKey,
} from '../core/selector-dependencies';
export { createEditorSelectorStore } from '../core/selector-store';
export {
  setDOMTextSyncRendererCapability,
  setElementFactoryRendererCapability,
  setRetainedTextFlowRendererCapability,
} from './dom-text-sync';
export { createCompiledHotkeyMatcher } from './hotkey-matcher';
export {
  registerEditableKeyDownFallback,
  runEditableKeyDownFallback,
} from './editable-key-down-fallback';
