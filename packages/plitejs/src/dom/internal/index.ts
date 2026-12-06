export {
  observeDataTransferInsertion,
  recordDataTransferOutcome,
} from '../plugin/data-transfer-format';
export {
  domCommands,
  getDOMClipboardFormatKey,
  readDOMFragmentData,
  writeDOMDataTransferFragment,
  writeDOMFragmentData,
  writeDOMRangeData,
  type DOMFragmentDataPayload,
} from '../plugin/dom-clipboard-runtime';
export {
  closestShadowAware,
  getActiveElement,
  isAfter,
  isBefore,
  isDOMSelection,
  isPlainTextOnlyPaste,
  normalizeDOMPoint,
} from '../utils/dom';
export type {
  DOMCoverageBoundary,
  DOMCoverageBoundaryAnchor,
  DOMCoverageBoundaryState,
  DOMCoverageCopyPolicy,
  DOMCoverageMaterializeOptions,
  DOMCoverageMaterializeRangeRole,
  DOMCoverageMaterializeReason,
  DOMCoveragePathRange,
  DOMCoverageReason,
  DOMCoverageRuntimeRange,
  DOMCoverageSelectionPolicy,
  DOMCoverageSession,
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
  resolveVisualLineBoundaryPoint,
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
  createViewportRect,
  getPliteStringCoordinatePlacement,
  getPliteStringDocumentOffset,
  getPliteStringEdgeOffset,
  getPliteStringLength,
  getPliteStringPlacementDOMPoint,
  getPliteTextHostBounds,
  getPliteTextHostStrings,
  getTextFlowPointAtCoordinates,
  hasNativeTextPointInTarget,
  hasUsableDOMRect,
  isOnVisualRow,
} from '../plugin/dom-geometry';
export {
  createDOMPhaseScheduler,
  destroyEditorDOMPhaseSchedulerFallback,
  getEditorDOMPhaseSchedulerBinding,
  installEditorDOMPhaseScheduler,
  scheduleEditorDOMPhase,
} from '../plugin/dom-phase-scheduler';
export {
  DOMIntegrityObserver,
  type DOMIntegrityDiagnostics,
  type DOMIntegrityMutationOwner,
  type DOMIntegrityObserverOptions,
  type DOMIntegrityRepairEvidence,
} from '../plugin/dom-integrity-observer';
export {
  enableKernelTraceRetention,
  isKernelTraceRetentionEnabled,
  selectDOMInputDefaultActionPhase,
} from '../plugin/dom-input-runtime';
export {
  canWriteEditableDOMSelection,
  clearEditableDOMSelection,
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
  isSelectionProbeActive,
  observeRootBoundaryEvent,
  readEditableDOMSelectionEndpoints,
  readEditableDOMSelectionPoints,
  readEditableDOMSelectionRange,
  resolveDOMReach,
  resolveDOMTargetView,
  shouldSuppressSelectionProbeEvent,
  writeEditableDOMSelection,
} from '../plugin/dom-root-runtime';
export {
  classifyPhysicalArrowKey,
  isPhysicalArrowKey,
  readWritingAxes,
  rectBlockEnd,
  rectBlockSize,
  rectBlockStart,
  resolveWritingAxesInRoot,
} from '../plugin/writing-mode';
export {
  ensureDOMStringDisplaySentinel,
  formatDOMStringText,
  isCanonicalDOMTextHostDisplay,
  readDOMStringModelText,
  restoreDOMTextHostDisplayText,
} from '../plugin/dom-text-display';
export {
  getVisibleViewportBox,
  isUsableScrollRect,
  scrollDOMRangeFocusIntoViewIfNeeded,
  toScrollRect,
} from '../plugin/dom-scroll-into-view';
export {
  CAN_USE_DOM,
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
} from '../plugin/dom-text-flow-index';
export { auditDOMTextProofs } from '../plugin/dom-text-proofs';
export type {
  DOMPhase,
  DOMPhaseScheduler,
  DOMPhaseSchedulerDiagnostics,
  DOMPhaseTiming,
} from '../plugin/dom-phase-scheduler';
export type {
  DOMGeometryPoint,
  PliteStringCoordinatePlacement,
  ViewportRect,
} from '../plugin/dom-geometry';
export { TRIPLE_CLICK } from '../utils/constants';
export type {
  PendingDocumentChange,
  StringDiff,
  TextDiff,
} from '../utils/diff-text';
export {
  applyStringDiff,
  mergeStringDiffs,
  normalizePoint,
  normalizeRange,
  normalizeStringDiff,
  targetRange,
  transformPendingPoint,
  transformPendingRange,
  transformTextDiff,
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
  EDITOR_TO_DOM_ROOT,
  EDITOR_TO_DOM_SCROLL,
  EDITOR_TO_KEY_TO_ELEMENT,
  EDITOR_TO_PENDING_INSERTION_MARKS,
  EDITOR_TO_PLACEHOLDER_ELEMENT,
  EDITOR_TO_USER_MARKS,
  EDITOR_TO_USER_SELECTION,
  EDITOR_TO_WINDOW,
  ELEMENT_TO_NODE,
  IS_NODE_MAP_DIRTY,
  NODE_TO_ELEMENT,
  NODE_TO_INDEX,
  NODE_TO_PARENT,
  resolveLastEditorWindow,
} from '../utils/weak-maps';
