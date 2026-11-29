export {
  observeDataTransferInsertion,
  recordDataTransferOutcome,
  type DataTransferInsertionListener,
} from '../plugin/data-transfer-format';
export {
  domCommands,
  getDOMClipboardFormatKey,
  readDOMFragmentData,
  setDOMClipboardFormatKey,
  writeDOMDataTransferFragment,
  writeDOMFragmentData,
  writeDOMRangeData,
  type DOMFragmentDataHtml,
  type DOMFragmentDataPayload,
} from '../plugin/dom-clipboard-runtime';
export { isPlainTextOnlyPaste } from '../utils/dom';
export type {
  DOMCoverageBoundary,
  DOMCoverageBoundaryAnchor,
  DOMCoverageBoundaryEdge,
  DOMCoverageBoundaryState,
  DOMCoverageCopyPolicy,
  DOMCoverageMaterializeHandler,
  DOMCoverageMaterializeOptions,
  DOMCoverageMaterializeRangeRole,
  DOMCoverageMaterializeReason,
  DOMCoverageMaterializeResult,
  DOMCoveragePathRange,
  DOMCoverageReason,
  DOMCoverageRuntimeRange,
  DOMCoverageSelectionPolicy,
  DOMCoverageSession,
  DOMCoveragePointResult,
} from '../plugin/dom-coverage';
export { DOMCoverage } from '../plugin/dom-coverage';
export type { DOMEditorInterface } from '../plugin/dom-editor';
export {
  createDOMEditorCapability,
  DOMEditor,
  getEditorDOMHostScrollElement,
  getOrCreateDOMNodeKey,
  hasPointPath,
  isTrackedMutation,
  setEditableExternalTextScroll,
  setEditableRootReveal,
  setEditorDOMEditableElement,
  setEditorDOMRootElement,
  setEditorDOMScrollElement,
  subscribeEditorDOMScope,
} from '../plugin/dom-editor';
export {
  caretShowsPointOffTextFlowCharacters,
  createDOMGeometryKernel,
  getPliteStringCoordinatePlacement,
  getPliteStringDocumentOffset,
  getPliteStringEdgeOffset,
  getPliteStringLength,
  getPliteStringLineEdgeTextOffset,
  getPliteStringPlacementDOMPoint,
  getPliteTextHostBounds,
  getPliteTextHostStrings,
  getTextFlowPointAtCoordinates,
  hasUsableDOMRect,
  isOnVisualRow,
} from '../plugin/dom-geometry';
export {
  createDOMPhaseScheduler,
  destroyEditorDOMPhaseSchedulerFallback,
  installEditorDOMPhaseScheduler,
  scheduleEditorDOMPhase,
} from '../plugin/dom-phase-scheduler';
export {
  DOMIntegrityObserver,
  type DOMIntegrityDiagnostics,
  type DOMIntegrityMutationEvidence,
  type DOMIntegrityMutationOwner,
  type DOMIntegrityObserverOptions,
  type DOMIntegrityRepairEvidence,
} from '../plugin/dom-integrity-observer';
export {
  enableKernelTraceRetention,
  selectDOMInputDefaultActionPhase,
  type DOMInputDefaultActionPhase,
  type DOMInputDefaultActionPhaseInput,
} from '../plugin/dom-input-runtime';
export {
  canWriteEditableDOMSelection,
  clearEditableDOMSelection,
  type ClearEditableDOMSelectionOptions,
  documentOf,
  DOMRootRuntime,
  type DOMRootRuntimeOptions,
  type DOMRootSelectionExportOptions,
  type EditableDOMSelectionClearPolicy,
  type EditableDOMSelectionWritePolicy,
  findEditorDOMRootRuntime,
  findDOMRootRuntime,
  focusedElementOnPage,
  getEventTargetInRoot,
  hasMountedDOMRoot,
  isElementFocused,
  isEventInsideRoot,
  isSelectionOwnedByEditable,
  observeRootBoundaryEvent,
  type ObserveRootBoundaryEventOptions,
  readEditableDOMSelectionPoints,
  resolveDOMReach,
  resolveDOMTargetView,
  type RootBoundaryEventInfo,
  writeEditableDOMSelection,
  type WriteEditableDOMSelectionOptions,
} from '../plugin/dom-root-runtime';
export {
  ensureDOMStringDisplaySentinel,
  formatDisplayedDOMStringData,
  formatDOMStringText,
  isCanonicalDOMTextHostDisplay,
  readDOMStringModelText,
  restoreDOMTextHostDisplayText,
} from '../plugin/dom-text-display';
export {
  isUsableScrollRect,
  scrollDOMRangeFocusIntoViewIfNeeded,
  scrollRectIntoViewIfNeeded,
  toScrollRect,
} from '../plugin/dom-scroll-into-view';
export {
  getDOMHostLanguage,
  hasDOMHostQuirk,
  isAndroidDOMHost,
  isBlinkDOMHost,
  isGeckoDOMHost,
  isWebKitDOMHost,
  supportsDOMBeforeInput,
  usesAppleDOMHotkeys,
} from '../utils/environment';
export { createCompiledHotkeyMatcher } from '../utils/hotkey-match';
export { getLineBoundaryKeyboardMove } from '../utils/hotkeys';
export {
  DOMSyncMutationOwnership,
  isDOMSyncMutation,
  markDOMSyncMutationTarget,
} from '../plugin/dom-sync-mutation-ownership';
export {
  releaseDOMTextFlowRecordIndex,
  releaseDOMTextFlowIndex,
  isDOMTextFlowSegmentSynchronized,
  resolveDOMTextFlowEntry,
  resolveDOMTextFlowInsertTarget,
  resolveDOMTextFlowOffset,
  resolveDOMTextFlowPoint,
  resolveDOMTextFlowRecordDOMText,
  resolveDOMTextFlowRecordText,
  resolveDOMTextFlowStringOffset,
  setDOMTextFlowRecordIndex,
  setDOMTextFlowRecordIndexes,
  setDOMTextFlowIndex,
} from '../plugin/dom-text-flow-index';
export { auditDOMTextProofs } from '../plugin/dom-text-proofs';
export type {
  DOMPhase,
  DOMPhaseScheduleOptions,
  DOMPhaseScheduler,
  DOMPhaseSchedulerDiagnostic,
  DOMPhaseSchedulerDiagnostics,
  DOMPhaseTiming,
} from '../plugin/dom-phase-scheduler';
export type {
  DOMGeometryAssociation,
  DOMGeometryPoint,
  DOMGeometryRect,
  PliteStringCoordinatePlacement,
} from '../plugin/dom-geometry';
export { TRIPLE_CLICK } from '../utils/constants';
export type { StringDiff, TextDiff } from '../utils/diff-text';
export {
  applyStringDiff,
  mergeStringDiffs,
  normalizePoint,
  normalizeRange,
  normalizeStringDiff,
  targetRange,
  verifyDiffState,
} from '../utils/diff-text';
export {
  getNodeDataAttributeKeys,
  getElements,
  isEditor,
  isElement,
  isLeaf,
  isNode,
  isString,
  isText,
  isVoid,
  keyToDataAttribute,
} from '../utils/plite-dom-markers';
export {
  EDITOR_TO_ELEMENT,
  EDITOR_TO_DOM_EDITABLE,
  EDITOR_TO_DOM_ROOT,
  EDITOR_TO_DOM_SCOPE_LISTENERS,
  EDITOR_TO_DOM_SCROLL,
  EDITOR_TO_FORCE_RENDER,
  EDITOR_TO_KEY_TO_ELEMENT,
  EDITOR_TO_PENDING_ACTION,
  EDITOR_TO_PENDING_DIFFS,
  EDITOR_TO_PENDING_INSERTION_MARKS,
  EDITOR_TO_PENDING_SELECTION,
  EDITOR_TO_PLACEHOLDER_ELEMENT,
  EDITOR_TO_ROOT_VIEW_EDITORS,
  EDITOR_TO_SCHEDULE_FLUSH,
  EDITOR_TO_USER_MARKS,
  EDITOR_TO_USER_SELECTION,
  EDITOR_TO_WINDOW,
  ELEMENT_TO_NODE,
  IS_FOCUSED,
  IS_NODE_MAP_DIRTY,
  IS_READ_ONLY,
  MARK_PLACEHOLDER_SYMBOL,
  NODE_TO_ELEMENT,
  NODE_TO_INDEX,
  NODE_TO_KEY,
  NODE_TO_PARENT,
  PLACEHOLDER_SYMBOL,
  resolveLastEditorWindow,
} from '../utils/weak-maps';
