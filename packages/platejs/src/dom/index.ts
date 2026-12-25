export { domAutoScroll, domIsAutoScrolling, DOMPlugin } from './auto-scroll';
export { CHILD_TEXT_INDEX_THRESHOLD, ChildTextIndex } from './child-text-index';
export {
  clearDropIndicators,
  type DOMDragPortApi,
  type DropIndicator,
  getAllMountedViews,
  getLastFocusedViewForEditor,
  getMountedViewsForEditor,
  type MountedViewEntry,
  publishDropIndicator,
  readDropIndicator,
  subscribeDropIndicator,
} from './drag-registry';
export {
  invertNonEditableAncestor,
  invertWidgetChromeEditable,
  isEditableFocusedElement,
  isNativeTextControlElement,
  syncContentDOMEditable,
  syncWidgetContentReadOnly,
} from './editing-host';
export * from './foreign-surface';
export { default as createHighlightDecorationDriver } from './highlight-driver';
export * from './hotkeys';
export { writeDataTransferFragment } from './html-clipboard-write';
export * from './html-render';
export { isComposingKeyEvent } from './composing-key';
export {
  type CompositionLeaseState,
  DEFER_COMPOSITION_MERGE_TAG,
} from './ime-runtime';
export * from './input/controller';
export * from './mount';
export {
  createDOMObserver,
  type DOMObserver,
  type DOMSelectionState,
  type InputBackend,
} from './observer';
export * from './options';
export {
  type CaretHitPoint,
  caretPointFromCoords,
  posAtCoords,
} from './pointer';
export * from './reconciler';
export {
  createDomScheduler,
  type DomScheduler,
  type MeasureRequest,
  type UpdateState,
} from './scheduler';
export * from './selection-writes';
export { type InputStage, inputStages } from './stages';
export type { Intent, IntentBinding } from './intents';
export * from './types';
