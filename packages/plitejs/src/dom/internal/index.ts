import { ensureFullDOMDefinitionRegistered } from '../plugin/dom-capabilities';

ensureFullDOMDefinitionRegistered();
export { ensureFullDOMDefinitionRegistered };
export {
  findExternalTextSurface,
  findForeignSurfaceRecord,
  hasComposingForeignSurfaceForRoot,
  type InternalExternalTextCallbacks,
  type InternalForeignSurfaceRecord,
  registerExternalTextSurface,
  registerNestedEditorSurface,
} from '../foreign-surface';
export {
  observeDataTransferInsertion,
  recordDataTransferOutcome,
} from '../plugin/data-transfer-format';
export {
  domCommands,
  writeDOMDataTransferFragment,
} from '../plugin/dom-clipboard-runtime';
export {
  closestShadowAware,
  isDOMSelection,
  isPlainTextOnlyPaste,
} from '../utils/dom';
export type {
  DOMCoverageBoundary,
  DOMCoverageCopyPolicy,
  DOMCoverageMaterializeRangeRole,
  DOMCoverageMaterializeReason,
  DOMCoverageReason,
  DOMCoverageSelectionPolicy,
  DOMCoverageSession,
} from '../plugin/dom-coverage';
export type { DOMEditorInterface } from '../plugin/dom-editor';
export {
  clearEditorDOMElement,
  createDOMEditorCapability,
  DOMEditor,
  getEditorDOMHostScrollElement,
  hasPointPath,
  isTrackedMutation,
  resolveVisualLineBoundaryPoint,
  setEditableRootReveal,
  setEditorDOMEditableElement,
  setEditorDOMRootElement,
  setEditorDOMScrollElement,
  subscribeEditorDOMScope,
} from '../plugin/dom-editor';
export {
  registerRuntimeNodeElement,
  unregisterRuntimeNodeElement,
} from '../plugin/dom-node-path';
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
  getEditorDOMPhaseSchedulerBinding,
  scheduleEditorDOMPhase,
} from '../plugin/dom-phase-scheduler';
export {
  type DOMIntegrityMutationOwner,
  type DOMIntegrityRepairEvidence,
} from '../plugin/dom-integrity-observer';
export {
  enableKernelTraceRetention,
  isKernelTraceRetentionEnabled,
  selectDOMInputDefaultActionPhase,
} from '../plugin/dom-input-runtime';
export {
  canWriteEditableDOMSelection,
  clearDOMNodeMapDirty,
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
  hasMountedDOMRoot,
  isElementFocused,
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
  isCanonicalDOMTextHostDisplay,
  restoreDOMTextHostDisplayText,
} from '../plugin/dom-text-display';
export {
  getVisibleViewportBox,
  isElementIntersectingScrollViewport,
  resolveCollapsedRangeRect,
  scrollDOMRangeFocusIntoViewIfNeeded,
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
export { getLineBoundaryKeyboardMove } from '../utils/hotkeys';
export {
  isDOMSyncMutation,
  markDOMSyncMutationTarget,
} from '../plugin/dom-sync-mutation-ownership';
export {
  releaseDOMTextFlowRecordIndex,
  isDOMTextFlowSegmentSynchronized,
  resolveDOMTextFlowEntry,
  resolveDOMTextFlowInsertTarget,
  resolveDOMTextFlowOffset,
  resolveDOMTextFlowRecordDOMText,
  resolveDOMTextFlowRecordText,
  setDOMTextFlowRecordIndex,
  setDOMTextFlowRecordIndexes,
} from '../plugin/dom-text-flow-index';
export type {
  DOMPhase,
  DOMPhaseScheduler,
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
  EDITOR_TO_ELEMENT,
  EDITOR_TO_DOM_ROOT,
  EDITOR_TO_PENDING_INSERTION_MARKS,
  EDITOR_TO_PLACEHOLDER_ELEMENT,
  EDITOR_TO_USER_MARKS,
  EDITOR_TO_USER_SELECTION,
  EDITOR_TO_WINDOW,
  ELEMENT_TO_NODE,
  IS_NODE_MAP_DIRTY,
} from '../utils/weak-maps';
