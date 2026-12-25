export { domAutoScroll, domIsAutoScrolling, DOMPlugin } from './auto-scroll';
export { isComposingKeyEvent } from './composing-key';
export {
  ariaKeyShortcuts,
  domCommands,
  type DOMDropEdge,
  getActiveElement,
  type HotkeyEventLike,
  type HotkeyMatcher,
  type HotkeyMatchOptions,
  type HotkeyPlatform,
  type HotkeySpec,
  isHotkey,
  registerClosedShadowRoot,
  usesAppleDOMHotkeys,
} from './hotkeys';
export { writeDataTransferFragment } from './html-clipboard-write';
export type { Intent, IntentBinding } from './intents';
export { mountEditor } from './mount';
export {
  drawCursor,
  highlights,
  peerViews,
  runtimeDecorators,
} from './options';
export {
  type CaretHitPoint,
  caretPointFromCoords,
  posAtCoords,
} from './pointer';
export type {
  DecorationDriver,
  DOMSpec,
  HighlightHitResult,
  HighlightRange,
  MountedEditorHandle,
  MountInspection,
  MountOptions,
} from './types';
