// Plugin

export type {
  DOMCoverageBoundary,
  DOMCoverageBoundaryAnchor,
  DOMCoverageBoundaryState,
  DOMCoverageCopyPolicy,
  DOMCoverageMaterializeRangeRole,
  DOMCoverageMaterializeReason,
  DOMCoveragePathRange,
  DOMCoverageReason,
  DOMCoverageRevealOptions,
  DOMCoverageRuntimeRange,
  DOMCoverageSelectionPolicy,
} from './plugin/dom-coverage';
export type {
  DOMDragStart,
  DOMDropEdge,
  DOMDropTarget,
  DOMDropTargetInput,
  DOMDropTargetOptions,
} from './plugin/dom-drag';
export type { DropIndicator } from './utils/drop-indicator';
export type { ViewportRect } from './plugin/dom-geometry';
export type {
  DOMApi,
  DOMDragApi,
  DOMRevealHandler,
  DOMRevealTarget,
  DOMVisualPoint,
  DOMVisualPointOptions,
  DOMClipboardApi,
  ScrollIntoViewOptions,
  ScrollIntoViewTarget,
  ScrollMargin,
} from './plugin/dom-editor';
export { subscribeEditorDOMScope } from './plugin/dom-editor';
export type { DOMPlugin, DOMPluginTypes } from './plugin/with-dom';
export type { DOMEditorOptions } from './plugin/with-dom';
export { dom } from './plugin/with-dom';
export { mountEditor } from './mount/mount-editor';
export {
  createHighlightDecorationDriver,
  type DecorationRange,
  type DecorationSourceFn,
  type DecorationVisibleRange,
  type HighlightDecorationDriver,
  type HighlightDecorationDriverOptions,
} from './mount/decorations';
export { FenwickHeights } from './mount/fenwick-heights';
export {
  createToroidalSlotView,
  type ToroidalBlockSlotView,
  type ToroidalSlotViewOptions,
} from './mount/toroidal-slot-view';
export {
  createWrapOracle,
  type WrapOracle,
  type WrapOracleMetrics,
} from './mount/wrap-oracle';
export {
  SLOT_DIRTY_ALL,
  SLOT_DIRTY_ATTRS,
  SLOT_DIRTY_LAYOUT,
  SLOT_DIRTY_MARKS,
  SLOT_DIRTY_NONE,
  SLOT_DIRTY_TEXT,
  SLOT_DIRTY_WIDGET,
} from './mount/types';
export type {
  DOMElementSpec,
  DOMElementWrapperSpec,
  DOMLeafSpec,
  DOMLeafTagSpec,
  DOMSpec,
  DOMStyleRecord,
  MountedBlockSlotView,
  MountedBlockSlotViewFactory,
  MountedDecorationDriver,
  MountedEditorHandle,
  MountedWidgetHoleHooks,
  MountedWidgetSlotDescriptor,
  MountEditorOptions,
  SlotPinReason,
} from './mount/types';
export {
  domClipboard,
  domCoverage,
  domDrag,
  domFull,
  domGeometry,
} from './plugin/dom-capabilities';
export type {
  ClipboardSliceRead,
  ClipboardSliceWrite,
} from './plugin/dom-clipboard-runtime';
export {
  cleanDOMClipboardContents,
  domCommands,
} from './plugin/dom-clipboard-runtime';
export {
  dataTransferFormats,
  writeDataTransferFragment,
} from './plugin/data-transfer-format';
export type {
  DataTransferSnapshot,
  DataTransferFormat,
  DataTransferDecodeContext,
  DataTransferDiagnostic,
  DataTransferSchemaClaim,
  DataTransferEncodeContext,
} from './plugin/data-transfer-format';

// Utils
export type {
  DOMElement,
  DOMNode,
  DOMPoint,
  DOMRange,
  DOMSelection,
  DOMStaticRange,
  DOMText,
} from './utils/dom';
export {
  closestShadowAware,
  containsShadowAware,
  getActiveElement,
  getDefaultView,
  getSelection,
  isDOMElement,
  isDOMNode,
  isDOMText,
  readComposedSelectionRange,
  registerClosedShadowRoot,
  shadowRootsAbove,
} from './utils/dom';

export { usesAppleDOMHotkeys } from './utils/environment';
export type {
  ComposingEditorLike,
  ComposingKeyEventLike,
  HotkeyMatchOptions,
  HotkeyPlatform,
  HotkeySpec,
  KeyboardEventLike,
} from './utils/hotkeys';
export { Hotkeys, isComposingKeyEvent, isHotkey } from './utils/hotkeys';
export { ariaKeyShortcuts } from './utils/hotkey-match';

export type { DOMSelectionPoints } from './utils/selection-writes';
export {
  readDOMSelectionRange,
  readShadowAwareDOMSelectionPoints as readShadowAwareSelectionPoints,
} from './utils/selection-writes';
export type {
  ForeignSurfaceBridge,
  ForeignSurfaceExitDirection,
  ForeignSurfaceScrollTarget,
  ForeignSurfaceUndo,
  SyncEpoch,
  SyncEpochReconcileInput,
} from './foreign-surface';
export { createSyncEpoch, registerForeignSurface } from './foreign-surface';
export type {
  DOMSelectionSnapshot,
  EditableDOMSelectionClearPolicy,
  EditableDOMSelectionWritePolicy,
  PublicClearEditableDOMSelectionOptions as ClearEditableDOMSelectionOptions,
  PublicWriteEditableDOMSelectionOptions as WriteEditableDOMSelectionOptions,
} from './plugin/dom-root-runtime';
export {
  captureDOMSelection,
  clearPublicEditableDOMSelection as clearEditableDOMSelection,
  isElementFocused,
  isNestedEditableOrInput,
  writePublicEditableDOMSelection as writeEditableDOMSelection,
} from './plugin/dom-root-runtime';
export type { ContainerFrame } from './utils/container-frame';
export {
  projectViewportRectToContainer,
  readContainerFrame,
} from './utils/container-frame';
