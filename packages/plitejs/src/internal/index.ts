export type {
  AnyEditor,
  BaseEditor,
  EditorCommandContext,
  PluginDependencyReferenceFor,
  PluginDependencyContractReference,
  PluginFactoryTypeLambda,
  PluginFactoryTypeProvider,
  PluginFactoryTypeProviderOf,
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

export { assertEditorOptions, readEditorOptions } from './editor-options';
export { failInvariant } from './fail-invariant';

export {
  claimsHistoryReplay,
  getDocumentValueNode,
  getEditorCommitNode,
  getEditorCommitSnapshot,
  getEditorCommitValue,
} from '../core/commit';
export {
  createEditorCommitPublicationQueue,
  publishEditorCommitInVersionOrder,
  resetEditorCommitPublicationQueue,
} from '../core/commit-publication';
export { isEditorDraftView } from '../core/document-recorder';
export { readingCovered } from '../core/property-validity';
export {
  observeAnchorStateWork,
  type AnchorStateWork,
} from '../core/anchor-state';
export { getAnchorRuntimeId, restoreAnchor } from '../core/anchor';
export { countCoreWork, readCoreWork, type CoreWork } from '../core/work';
export {
  canonicalRecordJson,
  getRecordSetVersion,
  getValueRecords,
  readRecord,
  type RecordSetVersion,
  recordSetChanges,
  recordSetIds,
} from '../core/record-store';
export {
  markRootViewInteraction,
  markRootViewUsed,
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
  deleteFragment,
  deselect,
  edges,
  elementReadOnly,
  install,
  first,
  fragment,
  getCollabEffects,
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
  isElementReadOnly,
  isEmpty,
  isEnd,
  isInline,
  isSelectable,
  isStart,
  isVoid,
  last,
  leaf,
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
  read,
  removeMark,
  removeNodes,
  replaceChildren,
  reset,
  select,
  setNodes,
  setPoint,
  setSelection,
  shouldMergeNodesRemovePrevNode,
  splitNodes,
  toggleBlock,
  toggleMark,
  unsetNodes,
  unwrapNodes,
  update,
  void,
  wrapNodes,
} from '../interfaces/editor';

export {
  dispatchCommand,
  evaluateCommand,
  getActiveCommandEditor,
  hasCommandHandler,
  probeCommandNativeEquivalent,
} from '../core/command-registry';
export { txStored } from '../core/tx-only';
export type {
  EditorCommandEvaluation,
  EditorCommandNativeProbe,
} from '../core/command-registry';
export { createDetachedContentSlice } from '../core/content-slice';
export {
  findEndMatterLandingIndex,
  splitTopLevelEndMatter,
} from '../core/slice-end-matter';
export type { InternalEditorRuntimeElementEntry } from '../core/snapshot-index';

export {
  createInternalRootChangeFromSections,
  getInternalDocumentChangeClassification,
  getInternalDocumentChangeClassificationEntries,
  getInternalDocumentChangeRanges,
  getInternalDocumentChangeRootKeys,
  hasInternalDocumentChangeRoot,
  mapInternalDocumentChangePoint,
  mapInternalDocumentChangePosition,
} from '../core/change/document-change';
export {
  assertDetachedSelectionSupported,
  mapDetachedSelectionThroughChange,
} from '../core/selection-protocol';
export { completePersistedDocumentFields } from '../core/persisted-document';
export {
  getDocumentChangeRelocations,
  getExactDocumentChangeRelocation,
  getExactDocumentChangeRelocations,
  type DocumentChangeRelocation,
} from '../core/change/mapping';
export {
  compileEditorSchemaCapabilityEntries,
  getEditorAuthoredDocumentCapability,
  withCompiledEditorSchemaCapabilityEntries,
  compileEditorSchemaContractEntries,
  createDormantEditor,
  initializePluginEntries,
  initializePlugins,
} from '../create-editor';
export { isAuthorId } from '../core/authored-document-capability';
export {
  createAuthoredEditorView,
  getCarriedCaretEditor,
  getViewAuthor,
  getViewPresentation,
  projectEditorView,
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
export {
  createEditorOwner,
  type EditorOwner,
  startOwnedEditor,
} from '../core/editor-owner';
export {
  compileEditorSchemaContributions,
  EditorSchemaCompileError,
  getCompiledPropertyCandidates,
  getCompiledSchemaPropertyId,
  getCompiledPropertyMergeStrategy,
  matchesCompiledSchemaTarget,
  preserveCompiledSchemaPropertyIdentity,
  resolveCompiledSchemaProperty,
  tracksPlaces,
  type CompiledEditorSchema,
  type CompiledSchemaConstructionPlan,
  type CompiledSchemaContentProgram,
  type CompiledSchemaElement,
  type CompiledSchemaProperty,
  type CompiledSchemaPropertyMergeStrategy,
  type CompiledSchemaTargetContext,
  type EditorSchemaContributionRecord,
  type EditorSchemaDiagnostic,
} from '../core/schema-compiler';
export { getSchemaElementSourceReference } from '../core/schema-definition';
export { getPluginSlotInput } from '../core/plugin-slot';
export { setDOMClipboardFormatKey } from './clipboard-format-key';
export {
  containsCompleteEditorSchema,
  brandPluginDescriptor,
  compilePlugin,
  compilePluginInput,
  getCompiledEditorConfiguration,
  getCandidatePluginApi,
  getInstalledPlugin,
  getInstalledPluginApi,
  isPlugin,
  queueAfterPluginAcquisition,
  reportEditorLifecycleError,
  resolveInstalledPlugin,
  startEditor,
  releaseEditor,
  setPluginPortalFactory,
  withPluginPortalCandidates,
} from '../core/plugin';
export { notifyObservers, runEditorObserver } from '../core/lifecycle-error';
export {
  assertPublicRootKey,
  toInternalRoot,
  toPublicRoot,
} from '../core/public-root';
export {
  canPlaceBlocksAtPath,
  landNodePropertiesAt,
  placeElementAt,
  createDetachedEditorSchema,
  getCompiledEditorSchemaFromApi,
} from '../core/editor-schema';
export type { InternalEditorSchemaApi } from '../core/editor-schema';
export type { NativeAuthoredDocumentCapability } from '../core/authored-document-capability';
export type {
  EditorSchemaSourceProvider,
  EditorSchemaPluginProvider,
  SchemaDescendantInValue,
  SchemaElementInNode,
  SchemaNodeTypeProvider,
  SchemaTextInNode,
} from '../core/schema-source.internal';
export {
  getEditorRuntimeRoot,
  getEditorRuntime,
  hasEditorRuntime,
  setEditorRuntime,
} from '../core/editor-runtime';
export { createEditorReadApi } from '../core/editor-lifecycle-api';
export {
  callPluginUpdateMethod,
  resolvePluginMethod,
} from '../core/plugin-dispatch';
export type {
  InternalCompiledPluginPublicationEntry,
  InternalPluginPublicationEntry,
} from '../core/editor-runtime';
export {
  getCompiledEditorSchema,
  getPluginContributions,
  getPluginRegistry as getInternalPluginRegistry,
  inheritPluginRegistry,
} from '../core/plugin-registry';
export { exportContentSlice } from '../core/editor-read-execution';
export {
  serializeStructuralPlainText,
  type StructuralPlainTextDiagnostic,
  type StructuralPlainTextEncodeContext,
  type StructuralPlainTextEncoder,
  type StructuralPlainTextResult,
} from '../core/plain-text';
export {
  afterActiveTransactionEnds,
  applyBuiltDocumentChange,
  attachTransactionSpecAfterCommit,
  didCommitChangePersistedValue,
  getActiveEditorUpdateId,
  getActiveEditorUpdateTags,
  getActiveEditorTransaction,
  getCollabEffectTypes,
  getCommitDocumentValue,
  getCurrentMarks as getEditorCurrentMarks,
  getCurrentSelectionRoot as getEditorSelectionRoot,
  getEditorMaxLength,
  getEditorRuntimeElementEntries,
  getEditorRuntimeRootKeys,
  hasEditorRuntimeRoot,
  getEditorStateView,
  getEditorUpdateRoot,
  getEditorNodeKeyForNode,
  fitSlicePlacements,
  getLiveNode as getEditorLiveNode,
  getLiveText as getEditorLiveText,
  getMutationVersion,
  getSnapshotVersion,
  getUpdateStartValue,
  withTransactionSpecDraftRead,
  withEditorDocumentProjection,
  getStateFieldEffectTypes,
  isEditorPublishingCommit,
  repairEditorValue,
  runTrustedUpdate,
  scheduleAfterCommitNotification,
  setChildren as setEditorChildren,
  setEditorComposing,
  setEditorMaxLength,
  setEditorSnapshotInputTransform,
  setEditorTransactionViewTransform,
  setEditorStateViewTransform,
  setCurrentMarks as setEditorMarks,
  setCurrentSelection as setEditorSelection,
  setTargetRuntime as setEditorTargetRuntime,
  readEditorCommitHistoryEntry,
  readEditorViewStateFacts,
  recordEditorHistoryEffect,
  readElementPropertyWrites,
  registerEditorTransactionGuard,
  resolveLocationRoot,
  subscribeCaretTarget,
  subscribeEditorViewState,
  subscribeSharedEditorViewState,
  viewStateFactsChanged,
  withEditorUpdateRootScope,
} from '../core/public-state';
export type {
  EditorViewStateFacts,
  ElementPropertyWrite,
  SharedViewStateSubscription,
} from '../core/public-state';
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
  type NonWritableContentPredicate,
  type NonWritableRootPredicate,
} from '../core/non-writable';
export {
  readCommitRootIndex,
  visitDocumentChangeSections,
  type DocumentChangeSection,
} from '../core/change-sections';
export {
  shouldSkipHistoryForOnlyProperties,
  skipHistoryIfOnlyProperties,
} from '../core/history-skip';
export { mapSemanticUpdateMethodArguments } from '../core/semantic-update-method';
export {
  assertSelectionSupported,
  decodeEditorSelection,
  encodeEditorSelection,
  getSelectionDOMRange,
} from '../core/selection-protocol';
export { createEditorEffect } from '../core/transaction-values';
export {
  assertEditorDocumentContainers,
  EDITOR_DOCUMENT_FIELDS,
  type EditorDocumentShapeIssue,
  type EditorRecordIssue,
  getEditorDocumentShapeIssueMessage,
  isEnvelopeInput,
  readDocumentRecord,
  readEditorDocument,
  readPersistedEnvelope,
  readStoredEditorDocument,
  rejectEditorRecord,
} from '../core/document-shape';
export {
  areEditorJsonValuesEqual,
  assertEditorJsonValue,
  cloneEditorJsonValue,
  snapshotEditorJsonValue,
  decodeVersionedValue,
  encodeVersionedValue,
} from '../core/value-codec';
export {
  authoredDirectProperties,
  configureAuthoredView,
  getAuthoredUpdateView,
  getAuthoredViewCommit,
  getViewCommitSource,
  isAuthoredFormatOnlyPropertyWrite,
  readAuthoredViewKey,
  readShownPreview,
  readAuthoredView,
  withStoredAuthoredRead,
} from '../core/authored-runtime';
export { projectAuthoredRange } from '../core/project-range';
export { normalizeSetValues } from '../core/change/transform';
export {
  isDocumentView,
  withDocumentViewRead,
} from '../core/document-view-read';
export { formatDebugValue } from '../utils/format-debug-value';
export { isObject } from '../utils/is-object';
export { getRangeRoot, getReaderRange, MAIN_ROOT_KEY } from './root-location';
export { readDocumentRange } from './document-range';
export { vetoesWrite } from '../core/node-write-veto';
export {
  commitMatchesSelectorDependencies,
  normalizeSelectorDependencies,
  sameSelectorDependencies,
  selectorDependenciesSubscriptionKey,
  selectorDependenciesViewSubscription,
  selectorDependenciesWantCommits,
  selectorDependenciesWantShownPreview,
  selectorDependenciesWantViewKind,
  type EditorViewStateBucket,
  type NormalizedSelectorDependencies,
} from '../core/selector-dependencies';
export {
  createEditorSelectorStore,
  type EditorSelectorStore,
  type EditorSelectorSubscribeOptions,
} from '../core/selector-store';
export { withPliteReactPreservedSelection } from './update-policy';
