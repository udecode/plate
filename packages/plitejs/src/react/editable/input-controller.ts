import type {
  ClipboardEvent as ReactClipboardEvent,
  CompositionEvent as ReactCompositionEvent,
  DragEvent as ReactDragEvent,
  KeyboardEvent as ReactKeyboardEvent,
} from 'react';

import {
  type Editor,
  PointApi,
  type Range,
  RangeApi,
  type Selection,
} from '../..';
import { Hotkeys, isDOMElement, isDOMText } from '../../dom';
import {
  DOMRootRuntime,
  findDOMRootRuntime,
  getLineBoundaryKeyboardMove,
} from '../../dom/internal';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import { isSelectAllHotkey } from '../viewport-commands';
import {
  shouldModelOwnPlainVerticalDOMCoveragePlugin,
  shouldModelOwnPlainVerticalLargeDocumentPlugin,
} from './dom-coverage-vertical-selection';
import {
  type EditableInputController,
  type InputIntent,
  setEditableCompositionSelectionSource,
} from './input-state';
import {
  getExternalTextHostOwner,
  isInteractiveEditableTarget,
  resolveEditableEventTarget,
} from './interaction-owner';
import { setEditorComposing } from './runtime-editor-api';
import { readRuntimeSelection } from './runtime-selection-state';

export type {
  ActiveSelectionExport,
  EditableInputController,
  EditableInputControllerState,
  InputIntent,
  SelectionAuthority,
  SelectionChangeOrigin,
  SelectionSource,
} from './input-state';
export {
  createEditableInputController,
  createEditableInputControllerState,
  getEditableInputTimestamp,
  getModelOwnedTextInputGuard,
  getModelSelectionPreference,
  getSelectionChangeOrigin,
  getSelectionSource,
  isEditableOutsideFocusBoundarySettling,
  isEditableSelectionExportActive,
  isModelSelectionPreferred,
} from './input-state';
export {
  applyEditableRepairRequest,
  applyModelOwnedDataTransferInput,
  applyModelOwnedDeleteIntent,
  applyModelOwnedHistoryIntent,
  applyModelOwnedLineBreak,
  applyModelOwnedNativeHistoryEvent,
  applyModelOwnedTextInput,
  type EditableRepairRequest,
} from './mutation-controller';
export {
  applyEditableDOMSelectionChange,
  armModelOwnedTextInputGuard,
  completeEditableSelectionChangeImport,
  type EditableDOMSelectionSyncOptions,
  type EditableSelectionController,
  executeEditableSelectionExport,
  executeEditableSelectionImport,
  exportDOMCoverageSelection,
  isEditableModelSelectionPreferred,
  isEditableModelSelectionPreferredForInput,
  isSelectionInEditorView,
  prepareEditableSelectionChangeImport,
  resolveEditableImplicitTarget,
  setEditableModelSelectionPreference,
  shouldForceModelOwnedTextInput,
  syncEditableDOMSelectionToEditor,
  syncEditorSelectionFromDOM,
} from './selection-controller';

type DocumentBoundaryKeyboardEvent = Pick<
  KeyboardEvent,
  'altKey' | 'ctrlKey' | 'key' | 'metaKey' | 'shiftKey'
>;

export const getDocumentBoundaryKeyboardMove = (
  event: DocumentBoundaryKeyboardEvent
): { extend: boolean; reverse: boolean } | null => {
  if (event.altKey) {
    return null;
  }

  if (event.ctrlKey && !event.metaKey) {
    if (event.key === 'Home') {
      return { extend: event.shiftKey, reverse: true };
    }

    if (event.key === 'End') {
      return { extend: event.shiftKey, reverse: false };
    }
  }

  if (event.metaKey && !event.ctrlKey) {
    if (event.key === 'ArrowUp') {
      return { extend: event.shiftKey, reverse: true };
    }

    if (event.key === 'ArrowDown') {
      return { extend: event.shiftKey, reverse: false };
    }
  }

  return null;
};

const TEXT_INPUT_TYPES = new Set([
  'email',
  'number',
  'password',
  'search',
  'tel',
  'text',
  'url',
]);

export const isTextFieldTarget = (target: EventTarget | null) =>
  isDOMElement(target) &&
  (target.localName === 'textarea' ||
    (target.localName === 'input' &&
      TEXT_INPUT_TYPES.has((target as HTMLInputElement).type)));

export const isNativeTextControlTarget = (target: EventTarget | null) =>
  isTextFieldTarget(target) && !getExternalTextHostOwner(target);

export const isNativeDraggableTarget = (
  editor: ReactRuntimeEditor,
  target: EventTarget | null
) => {
  const element = isDOMElement(target)
    ? target
    : isDOMText(target)
      ? target.parentElement
      : null;
  const draggable = element?.closest('[draggable="true"]');

  return Boolean(draggable && ReactEditor.hasDOMNode(editor, draggable));
};

const isPlainTextKeyboardIntent = (event: KeyboardEvent) =>
  event.key.length === 1 && !event.altKey && !event.ctrlKey && !event.metaKey;

const MODIFIER_ONLY_KEYS = new Set([
  'Alt',
  'AltGraph',
  'CapsLock',
  'Control',
  'Fn',
  'FnLock',
  'Meta',
  'NumLock',
  'ScrollLock',
  'Shift',
  'Symbol',
  'SymbolLock',
]);

export const isModifierOnlyKeyboardIntent = (event: KeyboardEvent) =>
  MODIFIER_ONLY_KEYS.has(event.key);

export const isImeKeyDown = (nativeEvent: KeyboardEvent) =>
  nativeEvent.isComposing ||
  // oxlint-disable-next-line typescript/no-deprecated -- [P1 local-invariant] WebKit sends the keydown that ends a composition, such as a Backspace that empties it, after compositionend, so only keyCode 229 marks it as consumed by the IME.
  nativeEvent.keyCode === 229;

// Safari sends the key that confirms a composition after compositionend, under
// its own name with keyCode 229. Android and Windows name such keys
// Unidentified or Process, and those keep their existing key path.
export const isNamedInputMethodKey = (event: KeyboardEvent) =>
  // oxlint-disable-next-line typescript/no-deprecated -- keyCode 229 is the only mark of a key the input method took.
  event.keyCode === 229 &&
  event.key !== 'Unidentified' &&
  event.key !== 'Process';

const isClipboardKeyboardIntent = (event: KeyboardEvent) =>
  !event.altKey &&
  (event.ctrlKey || event.metaKey) &&
  (event.key.toLowerCase() === 'c' ||
    event.key.toLowerCase() === 'v' ||
    event.key.toLowerCase() === 'x');

export const isPlainVerticalDocumentBoundary = ({
  editor,
  event,
  selection = readRuntimeSelection(editor),
}: {
  editor: ReactRuntimeEditor;
  event: Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'key' | 'metaKey'>;
  selection?: Range | Selection;
}) => {
  if (
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') ||
    !RangeApi.isRange(selection) ||
    !RangeApi.isCollapsed(selection)
  ) {
    return false;
  }

  const boundary = editor.read((state) =>
    event.key === 'ArrowUp' ? state.points.start([]) : state.points.end([])
  );

  return Boolean(boundary && PointApi.equals(selection.focus, boundary));
};

export const classifyKeyboardIntent = ({
  editor,
  event,
  isComposing = false,
  selection,
  viewportRuntime,
}: {
  editor: ReactRuntimeEditor;
  event: ReactKeyboardEvent<HTMLDivElement>;
  isComposing?: boolean;
  selection?: Range | Selection;
  viewportRuntime: unknown;
}): InputIntent | null => {
  const { nativeEvent } = event;

  if (
    isComposing ||
    nativeEvent.isComposing ||
    isNamedInputMethodKey(nativeEvent)
  ) {
    return 'composition';
  }

  const { root, target } = resolveEditableEventTarget(event);
  const internalTarget = isInteractiveEditableTarget(editor, target, root);

  if (
    (Hotkeys.isUndo(nativeEvent) || Hotkeys.isRedo(nativeEvent)) &&
    !(internalTarget && isNativeTextControlTarget(target))
  ) {
    return 'history';
  }

  if (internalTarget) {
    return 'internal-control';
  }

  if (isClipboardKeyboardIntent(nativeEvent)) {
    return 'clipboard';
  }

  if (isSelectAllHotkey(nativeEvent)) {
    return 'model-selection-move';
  }

  if (
    isPlainVerticalDocumentBoundary({ editor, event: nativeEvent, selection })
  ) {
    return 'model-selection-move';
  }

  if (
    Hotkeys.isSoftBreak(nativeEvent) ||
    Hotkeys.isSplitBlock(nativeEvent) ||
    Hotkeys.isOpenLine(nativeEvent)
  ) {
    return 'insert-break';
  }

  if (
    Hotkeys.isMoveLineBackward(nativeEvent) ||
    Hotkeys.isMoveLineForward(nativeEvent) ||
    Hotkeys.isExtendLineBackward(nativeEvent) ||
    Hotkeys.isExtendLineForward(nativeEvent) ||
    getLineBoundaryKeyboardMove(nativeEvent) ||
    getDocumentBoundaryKeyboardMove(nativeEvent) ||
    shouldModelOwnPlainVerticalLargeDocumentPlugin({
      viewportRuntime,
      editor,
      event: nativeEvent,
    }) ||
    shouldModelOwnPlainVerticalDOMCoveragePlugin({
      coverage: event.currentTarget
        ? findDOMRootRuntime(event.currentTarget)?.domCoverage
        : undefined,
      editor,
      event: nativeEvent,
    }) ||
    Hotkeys.isExtendBackward(nativeEvent) ||
    Hotkeys.isExtendForward(nativeEvent) ||
    Hotkeys.isMoveBackward(nativeEvent) ||
    Hotkeys.isMoveForward(nativeEvent) ||
    Hotkeys.isExtendWordBackward(nativeEvent) ||
    Hotkeys.isExtendWordForward(nativeEvent) ||
    Hotkeys.isMoveWordBackward(nativeEvent) ||
    Hotkeys.isMoveWordForward(nativeEvent)
  ) {
    return 'model-selection-move';
  }

  if (
    Hotkeys.isDeleteBackward(nativeEvent) ||
    Hotkeys.isDeleteForward(nativeEvent) ||
    Hotkeys.isDeleteLineBackward(nativeEvent) ||
    Hotkeys.isDeleteLineForward(nativeEvent) ||
    Hotkeys.isDeleteWordBackward(nativeEvent) ||
    Hotkeys.isDeleteWordForward(nativeEvent)
  ) {
    return 'delete';
  }

  if (
    nativeEvent.key.length === 1 &&
    (nativeEvent.altKey || nativeEvent.ctrlKey || nativeEvent.metaKey)
  ) {
    return null;
  }

  if (isPlainTextKeyboardIntent(nativeEvent)) {
    return 'text-insert';
  }

  if (isModifierOnlyKeyboardIntent(nativeEvent)) {
    return null;
  }

  return 'native-selection-move';
};

export const classifyBeforeInputIntent = ({
  editor,
  event,
  internalTarget,
  root: explicitRoot,
  target: explicitTarget,
}: {
  editor: ReactRuntimeEditor;
  event: InputEvent;
  internalTarget?: boolean;
  root?: Element | null;
  target?: EventTarget | null;
}): InputIntent | null => {
  const resolved =
    explicitTarget !== undefined
      ? { root: explicitRoot ?? null, target: explicitTarget }
      : resolveEditableEventTarget(event, explicitRoot);
  const resolvedInternalTarget =
    internalTarget ??
    isInteractiveEditableTarget(editor, resolved.target, resolved.root);

  if (resolvedInternalTarget && isNativeTextControlTarget(resolved.target)) {
    return 'internal-control';
  }

  const intent = DOMRootRuntime.classifyBeforeInputIntent({
    inputType: event.inputType,
    internalTarget: resolvedInternalTarget,
  });

  return intent === 'format' ? null : intent;
};

export const classifyClipboardIntent = ({
  editor,
  event,
}: {
  editor: ReactRuntimeEditor;
  event: ReactClipboardEvent<HTMLDivElement> | ReactDragEvent<HTMLDivElement>;
}): InputIntent => {
  const { root, target } = resolveEditableEventTarget(event);

  if (isInteractiveEditableTarget(editor, target, root)) {
    return 'internal-control';
  }

  return 'clipboard';
};

export const classifyCompositionIntent = ({
  editor,
  event,
}: {
  editor: ReactRuntimeEditor;
  event: ReactCompositionEvent<HTMLDivElement>;
}): InputIntent => {
  const { root, target } = resolveEditableEventTarget(event);

  if (isInteractiveEditableTarget(editor, target, root)) {
    return 'internal-control';
  }

  return 'composition';
};

export type EditableCompositionStateSetter = (nextValue: boolean) => void;

export const setEditableComposingState = ({
  editor,
  inputController,
  nextValue,
  preserveEditorComposing = false,
  setIsComposing,
}: {
  editor: ReactRuntimeEditor | Editor;
  inputController: EditableInputController;
  nextValue: boolean;
  preserveEditorComposing?: boolean;
  setIsComposing: (nextValue: boolean) => void;
}) => {
  inputController.state.isComposing = nextValue;
  setEditableCompositionSelectionSource(inputController.state, nextValue);
  if (nextValue) {
    inputController.state.isNativeSelectionDragActive = false;
  }
  setIsComposing(nextValue);
  const editorIsComposing = nextValue || preserveEditorComposing;

  setEditorComposing(editor, editorIsComposing);
};
