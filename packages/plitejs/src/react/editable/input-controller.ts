import type {
  ClipboardEvent as ReactClipboardEvent,
  CompositionEvent as ReactCompositionEvent,
  DragEvent as ReactDragEvent,
} from 'react';

import {
  type Editor,
  PointApi,
  type Range,
  RangeApi,
  type Selection,
} from '../..';
import { containsShadowAware, isDOMElement } from '../../dom';
import {
  DOMRootRuntime,
  findExternalTextSurface,
  resolveWritingAxesInRoot,
} from '../../dom/internal';
import { closestShadowAware } from '../../dom/utils/dom';
import { asShadowElement } from '../../internal/shadow-dom';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import {
  type EditableInputController,
  type InputIntent,
  setEditableCompositionSelectionSource,
} from './input-state';
import {
  isForeignEditableTarget,
  isInteractiveEditableTarget,
  resolveEditableEventTarget,
} from './interaction-owner';
import { setEditorComposing } from './runtime-editor-api';
import { readRuntimeSelection } from './runtime-selection-state';

export type {
  EditableInputController,
  EditableInputControllerState,
  InputIntent,
  SelectionChangeOrigin,
} from './input-state';
export {
  createEditableInputController,
  createEditableInputControllerState,
  getEditableInputTimestamp,
  isEditableOutsideFocusBoundarySettling,
} from './input-state';
export type { EditableRepairRequest } from './mutation-controller';
export {
  armModelOwnedTextInputGuard,
  executeEditableSelectionExport,
  isEditableModelSelectionPreferred,
  isEditableModelSelectionPreferredForInput,
  isSelectionInEditorView,
  resolveEditableImplicitTarget,
  setEditableModelSelectionPreference,
  shouldForceModelOwnedTextInput,
} from './selection-controller';
export type { EditableDOMSelectionSyncOptions } from './selection-export';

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
  isTextFieldTarget(target) && !findExternalTextSurface(target);

export const isNativeDraggableTarget = (
  editor: ReactRuntimeEditor,
  target: EventTarget | null
) => {
  const element = asShadowElement(target);
  const draggable = closestShadowAware(element, '[draggable="true"]');

  return Boolean(draggable && ReactEditor.hasDOMNode(editor, draggable));
};

export const isPlainTextKeyboardIntent = (
  event: Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'key' | 'metaKey'>
) =>
  typeof event.key === 'string' &&
  event.key.length === 1 &&
  !event.altKey &&
  !event.ctrlKey &&
  !event.metaKey;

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

export const isModifierOnlyKeyboardIntent = (
  event: Pick<KeyboardEvent, 'key'>
) => typeof event.key === 'string' && MODIFIER_ONLY_KEYS.has(event.key);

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

export const isClipboardKeyboardIntent = (event: KeyboardEvent) => {
  if (
    event.altKey ||
    !(event.ctrlKey || event.metaKey) ||
    typeof event.key !== 'string'
  ) {
    return false;
  }

  const key = event.key.toLowerCase();

  return key === 'c' || key === 'v' || key === 'x';
};

export const dispatchEditableSelectStart = (
  root: HTMLElement | null | undefined,
  targetNode?: globalThis.Node | null
): boolean => {
  const target =
    targetNode && root && containsShadowAware(root, targetNode)
      ? targetNode
      : root;
  const EventConstructor =
    target?.ownerDocument?.defaultView?.Event ??
    (typeof Event === 'function' ? Event : null);

  if (!target || !EventConstructor) return true;

  const selectStartEvent = new EventConstructor('selectstart', {
    bubbles: true,
    cancelable: true,
  });

  return target.dispatchEvent(selectStartEvent);
};

export const isPlainVerticalDocumentBoundary = ({
  editor,
  event,
  root,
  selection = readRuntimeSelection(editor),
}: {
  editor: ReactRuntimeEditor;
  event: Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'key' | 'metaKey'> & {
    currentTarget?: EventTarget | null;
  };
  root?: Element | null;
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

  const rootEl =
    root ??
    (event.currentTarget &&
    typeof event.currentTarget === 'object' &&
    'nodeType' in event.currentTarget &&
    (event.currentTarget as Node).nodeType === 1
      ? (event.currentTarget as Element)
      : null);

  if (rootEl && resolveWritingAxesInRoot(rootEl).isVertical) {
    return false;
  }

  const boundary = editor.read((state) =>
    event.key === 'ArrowUp' ? state.points.start([]) : state.points.end([])
  );

  return Boolean(boundary && PointApi.equals(selection.focus, boundary));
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

  if (
    resolvedInternalTarget &&
    (isNativeTextControlTarget(resolved.target) ||
      isForeignEditableTarget(resolved.target, resolved.root))
  ) {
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
