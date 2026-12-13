import type { FocusEvent, MouseEvent } from 'react';

import { isModelOnlySelection } from '../../core/selection-protocol';
import {
  capturePlacement,
  getPlacementGeneration,
  holdsCaret,
  mayClearCaret,
  placedSince,
  resolveLiveCaret,
} from '../../core/view-carets';
import { getSelection, isDOMNode } from '../../dom';
import {
  isElementFocused,
  isSelectionOwnedByEditable,
} from '../../dom/plugin/dom-root-runtime';
import { ensureFocusCaret } from '../../dom/plugin/dom-view-caret';
import { ReactEditor } from '../plugin/react-editor';
import { readPliteViewSelection } from '../view-selection';
import type { EditableDOMRuntime } from './editable-dom-runtime';
import { prepareEditableFocusMouseKernel } from './editing-kernel';
import {
  isNativeDraggableTarget,
  setEditableModelSelectionPreference,
} from './input-controller';
import {
  wrapEditableFocusHandler,
  wrapEditableMouseHandler,
} from './input-router';
import {
  endSelectionImport,
  getDeferredSelectionWriteStatus,
  isSelectionHeldForPendingImport,
  recordEditableUserGesture,
} from './input-state';
import {
  classifyEditorEditableTarget,
  findSelectionNestedEditable,
  isInteractiveEditableTarget,
  resolveEditableEventTarget,
} from './interaction-owner';
import { findMountedEditableDOMRuntime } from './mounted-dom-runtimes';
import type { EditableKernelTraceRuntime } from './runtime-kernel-trace';
import type { RuntimeSelectionImportController } from './runtime-selection-engine';
import { readRuntimeSelection } from './runtime-selection-state';
import {
  applyEditableBlur,
  applyEditableClick,
  applyEditableFocus,
  applyEditableMouseDown,
  preferNativePressSelection,
  selectEditableSelectableOwnerTarget,
  selectEditableVoidTarget,
} from './selection-reconciler';

type FocusHandler = (event: FocusEvent<HTMLDivElement>) => boolean | void;
type MouseHandler = (event: MouseEvent<HTMLDivElement>) => boolean | void;

const hasDOMCaretIn = (element: HTMLElement) =>
  isSelectionOwnedByEditable(
    element,
    getSelection(element.getRootNode() as Document | ShadowRoot)
  );

const CONTROL_FALLBACK_BLUR_EVENTS = [
  'mouseup',
  'dragend',
  'keydown',
  'blur',
] as const;

const watchControlFallbackBlur = (
  ownerDocument: Document,
  onFlush: () => void
) => {
  for (const type of CONTROL_FALLBACK_BLUR_EVENTS) {
    ownerDocument.addEventListener(type, onFlush, true);
  }

  return () => {
    for (const type of CONTROL_FALLBACK_BLUR_EVENTS) {
      ownerDocument.removeEventListener(type, onFlush, true);
    }
  };
};

export const createRuntimeFocusMouseEvents = (
  runtime: EditableDOMRuntime,
  selection: RuntimeSelectionImportController,
  trace: EditableKernelTraceRuntime,
  syncDOMSelectionToEditor: () => void,
  cancelNativeSelectionImport: () => void,
  flushPendingNativeTextInput: (() => void) | undefined,
  getProps: () => {
    callbacks: {
      onBlur?: FocusHandler;
      onClick?: MouseHandler;
      onFocus?: FocusHandler;
      onMouseDown?: MouseHandler;
      onMouseUp?: MouseHandler;
    };
    readOnly: boolean;
  }
) => {
  const {
    clearVerticalGoal,
    domPhaseScheduler,
    editor,
    inputController,
    state,
  } = runtime;
  const getCallbacks = () => getProps().callbacks;
  const getReadOnly = () => getProps().readOnly;
  let nativePointerFocus = false;
  let lastPointerFocusEvent: globalThis.MouseEvent | null = null;
  let externalMouseGesture = false;
  let interactiveControlMouseDown: globalThis.MouseEvent | null = null;
  let suppressingControlFallbackBlur = false;
  let cancelControlFallbackBlur: (() => void) | null = null;

  const clearControlFallbackBlur = () => {
    cancelControlFallbackBlur?.();
    cancelControlFallbackBlur = null;
  };

  const scheduleControlFallbackBlur = (editorElement: HTMLElement) => {
    clearControlFallbackBlur();

    const flush = () => {
      clearControlFallbackBlur();
      if (!ReactEditor.isFocused(editor) && isElementFocused(editorElement)) {
        suppressingControlFallbackBlur = true;
        try {
          editorElement.blur();
        } finally {
          suppressingControlFallbackBlur = false;
        }
      }
    };

    cancelControlFallbackBlur = watchControlFallbackBlur(
      editorElement.ownerDocument,
      flush
    );
  };

  const isPointerFocus = (event: FocusEvent<HTMLDivElement>) =>
    nativePointerFocus ||
    findMountedEditableDOMRuntime(event.currentTarget)?.longPressSelected ===
      true;

  const markNativePointerFocus = (event: MouseEvent<HTMLDivElement>) => {
    if (event.nativeEvent && lastPointerFocusEvent === event.nativeEvent) {
      return;
    }
    lastPointerFocusEvent = event.nativeEvent ?? null;
    const interactive = isInteractiveEditableTarget(
      editor,
      resolveEditableEventTarget(event).target,
      event.currentTarget
    );
    nativePointerFocus = !interactive;
    interactiveControlMouseDown =
      interactive && !isElementFocused(event.currentTarget)
        ? event.nativeEvent
        : null;
    domPhaseScheduler.schedule(
      'model',
      'clear-native-pointer-focus',
      () => {
        nativePointerFocus = false;
        interactiveControlMouseDown = null;
        lastPointerFocusEvent = null;
      },
      { timing: 'timeout' }
    );
  };

  const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (suppressingControlFallbackBlur) {
      return;
    }
    runtime.androidInputManagerRef.current?.handleBlur();
    clearControlFallbackBlur();
    nativePointerFocus = false;
    interactiveControlMouseDown = null;
    flushPendingNativeTextInput?.();
    const readOnly = getReadOnly();
    const { onBlur } = getCallbacks();
    const decision = prepareEditableFocusMouseKernel({
      editor,
      event,
      inputController,
    });
    trace.recordKernelEventTrace(
      'blur',
      decision.intent,
      event.target,
      decision.ownership
    );
    const { target: blurTarget } = resolveEditableEventTarget(event);
    if (blurTarget === event.currentTarget) {
      findMountedEditableDOMRuntime(
        event.currentTarget
      )?.externalText.clearRootFocusHold();
    }
    const { relatedTarget } = event;
    const movingWithinEditor =
      relatedTarget != null &&
      isDOMNode(relatedTarget) &&
      ReactEditor.hasDOMNode(editor, relatedTarget);

    const blurKind = classifyEditorEditableTarget(
      editor,
      blurTarget,
      event.currentTarget
    ).kind;

    // Writing a selection into the editor focuses its root, which would
    // pull focus back from an outside target or another internal control.
    if (
      (blurKind === 'external-text' ||
        blurKind === 'foreign-surface' ||
        blurKind === 'control' ||
        blurKind === 'chrome-ignore') &&
      !isPointerFocus(event) &&
      (relatedTarget == null ||
        (movingWithinEditor &&
          !isInteractiveEditableTarget(
            editor,
            relatedTarget,
            event.currentTarget
          )))
    ) {
      syncDOMSelectionToEditor();
    }

    applyEditableBlur({
      editor,
      event,
      onBlur,
      readOnly,
      state,
    });

    if (
      !readOnly &&
      ReactEditor.hasEditableTarget(editor, blurTarget) &&
      !movingWithinEditor
    ) {
      if (!ReactEditor.isFocused(editor)) {
        endSelectionImport(inputController);
      }
      setEditableModelSelectionPreference({
        inputController,
        preferModelSelection: true,
        reason: 'model-command',
        selectionSource: 'model-owned',
      });
    }
  };
  const onRuntimeBlur = wrapEditableFocusHandler(handleBlur);

  const handleFocus = (event: FocusEvent<HTMLDivElement>) => {
    const readOnly = getReadOnly();
    const { onFocus } = getCallbacks();
    const decision = prepareEditableFocusMouseKernel({
      editor,
      event,
      inputController,
    });
    trace.recordKernelEventTrace(
      'focus',
      decision.intent,
      event.target,
      decision.ownership
    );
    const eventTarget = resolveEditableEventTarget(event).target;
    const focusTarget = classifyEditorEditableTarget(
      editor,
      eventTarget,
      event.currentTarget
    );

    if (
      focusTarget.kind === 'external-text' ||
      focusTarget.kind === 'foreign-surface' ||
      focusTarget.kind === 'control' ||
      focusTarget.kind === 'chrome-ignore'
    ) {
      setEditableModelSelectionPreference({
        inputController,
        preferModelSelection: true,
        selectionSource: 'internal-control',
      });
      return;
    }

    if (focusTarget.kind === 'nested-editor') {
      return;
    }

    const editorElement = ReactEditor.editable(editor);
    const pressedInteractiveMouseDown = interactiveControlMouseDown;

    // WebKit skips mouse-focusing buttons and falls through to the enclosing
    // contenteditable host; deflect that fallback and defer blur until the
    // press finishes so draggable controls still initiate native drags.
    if (
      editorElement &&
      eventTarget === editorElement &&
      pressedInteractiveMouseDown &&
      pressedInteractiveMouseDown.eventPhase === 0 &&
      !pressedInteractiveMouseDown.defaultPrevented
    ) {
      interactiveControlMouseDown = null;
      setEditableModelSelectionPreference({
        inputController,
        preferModelSelection: true,
        selectionSource: 'internal-control',
      });
      if (isElementFocused(editorElement)) {
        scheduleControlFallbackBlur(editorElement);
      }
      return;
    }

    if (
      editorElement &&
      eventTarget === editorElement &&
      findSelectionNestedEditable(editorElement)
    ) {
      // While this editor holds the caret, the nested editor's DOM
      // selection no longer marks where typing goes.
      if (holdsCaret(editor) && !readPliteViewSelection(editor)) {
        syncDOMSelectionToEditor();
      }
      return;
    }

    const handled = applyEditableFocus({
      editor,
      event,
      onFocus,
      readOnly,
      state,
    });

    if (handled) {
      clearControlFallbackBlur();
      if (editorElement && eventTarget === editorElement) {
        findMountedEditableDOMRuntime(
          editorElement
        )?.externalText.holdRootFocus();
      }
    }

    if (
      handled &&
      editorElement &&
      eventTarget === editorElement &&
      !nativePointerFocus
    ) {
      if (findMountedEditableDOMRuntime(editorElement)?.longPressSelected) {
        preferNativePressSelection(inputController);
        return;
      }
      const syncProgrammaticFocusSelection = () => {
        if (
          ReactEditor.isFocused(editor) &&
          isElementFocused(editorElement) &&
          !isSelectionHeldForPendingImport(
            inputController,
            editor,
            editorElement
          )
        ) {
          syncDOMSelectionToEditor();
        }
      };
      let placedStartCaret = false;
      let receipt = getPlacementGeneration(editor);
      const lacksAnyCaret = () =>
        mayClearCaret(editor) &&
        !resolveLiveCaret(editor) &&
        !readPliteViewSelection(editor) &&
        !hasDOMCaretIn(editorElement);
      // WebKit puts no caret of its own when the root's first content is
      // not editable, such as a block's drag handle, and drops the typing.
      const fillStartCaretOnceFocusSettles = () => {
        if (!isElementFocused(editorElement)) return;
        if (
          getDeferredSelectionWriteStatus({
            editable: editorElement,
            editor,
            inputController,
            receipt,
          }) !== 'ready'
        ) {
          return;
        }
        if (!readOnly && !placedStartCaret && lacksAnyCaret()) {
          receipt = capturePlacement(
            editor,
            () => {
              editor.update({ tags: 'skip-scroll-into-view' }, () => {
                placedStartCaret =
                  !ensureFocusCaret(editor, editorElement) &&
                  Boolean(resolveLiveCaret(editor));
              });
            },
            receipt
          );
          if (placedSince(editor, receipt)) return;
        }
        if (!placedStartCaret || !hasDOMCaretIn(editorElement)) {
          syncDOMSelectionToEditor();
        }
      };

      syncProgrammaticFocusSelection();
      domPhaseScheduler.schedule(
        'selection-repair',
        'programmatic-focus-selection-microtask',
        fillStartCaretOnceFocusSettles,
        { timing: 'microtask' }
      );
      domPhaseScheduler.schedule(
        'selection-repair',
        'programmatic-focus-selection-timeout',
        fillStartCaretOnceFocusSettles,
        { timing: 'timeout' }
      );
    }
  };
  const onRuntimeFocus = wrapEditableFocusHandler(handleFocus);

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    interactiveControlMouseDown = null;
    const { onClick } = getCallbacks();
    const readOnly = getReadOnly();
    const mountedRuntime = findMountedEditableDOMRuntime(event.currentTarget);

    if (externalMouseGesture || mountedRuntime?.takeOwnedPressClick()) {
      externalMouseGesture = false;
      onClick?.(event);
      return;
    }

    const decision = prepareEditableFocusMouseKernel({
      editor,
      event,
      inputController,
    });
    trace.recordKernelEventTrace(
      'click',
      decision.intent,
      event.target,
      decision.ownership
    );
    applyEditableClick({
      domPhaseScheduler,
      editor,
      event,
      inputController,
      onClick,
      readOnly,
    });
    if (isModelOnlySelection(readRuntimeSelection(editor))) {
      syncDOMSelectionToEditor();
    }
  };
  const onRuntimeClick = wrapEditableMouseHandler(handleClick);

  const handleMouseDownCapture = (event: MouseEvent<HTMLDivElement>) => {
    const readOnly = getReadOnly();
    cancelNativeSelectionImport();
    externalMouseGesture = event.defaultPrevented;

    if (externalMouseGesture) {
      return;
    }

    clearVerticalGoal();
    markNativePointerFocus(event);
    const { target } = resolveEditableEventTarget(event);
    const interactiveTarget = isInteractiveEditableTarget(
      editor,
      target,
      event.currentTarget
    );

    if (!interactiveTarget) {
      recordEditableUserGesture(inputController, editor);
    }

    if (readOnly || interactiveTarget || (event.button ?? 0) !== 0) {
      return;
    }

    const nativeDraggable = isNativeDraggableTarget(editor, target);
    const selectedPath =
      selectEditableSelectableOwnerTarget({
        editor,
        inputController,
        target,
      }) ??
      selectEditableVoidTarget({
        editor,
        inputController,
        target,
      });

    if (selectedPath && !nativeDraggable) {
      // native-override: primary press selected a non-draggable void or object owner in the model so the browser must not place a DOM caret
      event.preventDefault();
    }
  };
  const onRuntimeMouseDownCapture = wrapEditableMouseHandler(
    handleMouseDownCapture
  );

  const handleMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    const { onMouseDown } = getCallbacks();
    if (
      externalMouseGesture ||
      findMountedEditableDOMRuntime(
        event.currentTarget
      )?.takeOwnedPressMouseDown()
    ) {
      onMouseDown?.(event);
      return;
    }

    flushPendingNativeTextInput?.();
    const decision = prepareEditableFocusMouseKernel({
      editor,
      event,
      inputController,
    });
    markNativePointerFocus(event);
    if (
      !isInteractiveEditableTarget(
        editor,
        resolveEditableEventTarget(event).target,
        event.currentTarget
      )
    ) {
      recordEditableUserGesture(inputController, editor);
    }
    trace.recordKernelEventTrace(
      'mousedown',
      decision.intent,
      event.target,
      decision.ownership
    );
    applyEditableMouseDown({
      editor,
      event,
      inputController,
      onMouseDown,
    });
  };
  const onRuntimeMouseDown = wrapEditableMouseHandler(handleMouseDown);

  const handleMouseUp = (event: MouseEvent<HTMLDivElement>) => {
    const { onMouseUp } = getCallbacks();
    interactiveControlMouseDown = null;
    if (externalMouseGesture) {
      onMouseUp?.(event);
      domPhaseScheduler.schedule(
        'model',
        'clear-external-mouse-gesture',
        () => {
          externalMouseGesture = false;
        },
        { timing: 'timeout' }
      );
      return;
    }

    if (
      isInteractiveEditableTarget(
        editor,
        resolveEditableEventTarget(event).target,
        event.currentTarget
      )
    ) {
      onMouseUp?.(event);
      return;
    }

    const handled = onMouseUp?.(event) ?? event.defaultPrevented;

    if (isModelOnlySelection(readRuntimeSelection(editor))) {
      syncDOMSelectionToEditor();
      return;
    }

    if (!handled) {
      selection.syncDOMSelectionFromRuntime();
    }
    findMountedEditableDOMRuntime(event.currentTarget)?.unreadPress.released();
  };
  const onRuntimeMouseUp = wrapEditableMouseHandler(handleMouseUp);

  return {
    dispose: clearControlFallbackBlur,
    onBlur: onRuntimeBlur,
    onClick: onRuntimeClick,
    onFocus: onRuntimeFocus,
    onMouseDownCapture: onRuntimeMouseDownCapture,
    onMouseDown: onRuntimeMouseDown,
    onMouseUp: onRuntimeMouseUp,
  };
};
