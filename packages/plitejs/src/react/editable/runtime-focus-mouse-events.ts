import {
  type FocusEvent,
  type MouseEvent,
  useCallback,
  useEffect,
  useRef,
} from 'react';

import { SelectionApi } from '../..';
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
import type { DOMPhaseScheduler } from '../../dom/internal';
import {
  isElementFocused,
  isSelectionOwnedByEditable,
} from '../../dom/plugin/dom-root-runtime';
import { ensureFocusCaret } from '../../dom/plugin/dom-view-caret';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import { readPliteViewSelection } from '../view-selection';
import { findMountedEditableDOMRuntime } from './editable-dom-runtime';
import { prepareEditableFocusMouseKernel } from './editing-kernel';
import {
  isNativeDraggableTarget,
  setEditableModelSelectionPreference,
} from './input-controller';
import {
  useEditableFocusHandler,
  useEditableMouseHandler,
} from './input-router';
import {
  type EditableInputController,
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
import { flushSharedEditorFocusedState } from './runtime-editor-api';
import type { EditableEventRuntime } from './runtime-event-engine';
import { readRuntimeSelection } from './runtime-selection-state';
import {
  applyEditableBlur,
  applyEditableClick,
  applyEditableFocus,
  applyEditableMouseDown,
  type EditableSelectionReconcilerState,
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

export const useRuntimeFocusMouseEvents = ({
  cancelNativeSelectionImport,
  clearVerticalGoal,
  domPhaseScheduler,
  editor,
  flushPendingNativeTextInput,
  inputController,
  onBlur,
  onClick,
  onFocus,
  onMouseDown,
  onMouseUp,
  readOnly,
  selection,
  state,
  syncDOMSelectionToEditor,
  trace,
}: {
  cancelNativeSelectionImport: () => void;
  clearVerticalGoal: () => void;
  domPhaseScheduler: DOMPhaseScheduler;
  editor: ReactRuntimeEditor;
  flushPendingNativeTextInput?: () => void;
  inputController: EditableInputController;
  onBlur?: FocusHandler;
  onClick?: MouseHandler;
  onFocus?: FocusHandler;
  onMouseDown?: MouseHandler;
  onMouseUp?: MouseHandler;
  readOnly: boolean;
  selection: EditableEventRuntime['selection'];
  state: EditableSelectionReconcilerState;
  syncDOMSelectionToEditor: () => void;
  trace: EditableEventRuntime['trace'];
}) => {
  const nativePointerFocusRef = useRef(false);
  const lastPointerFocusEventRef = useRef<globalThis.MouseEvent | null>(null);
  const externalMouseGestureRef = useRef(false);
  const interactiveControlMouseDownRef = useRef<globalThis.MouseEvent | null>(
    null
  );
  const suppressingControlFallbackBlurRef = useRef(false);
  const cancelControlFallbackBlurRef = useRef<(() => void) | null>(null);

  const clearControlFallbackBlur = useCallback(() => {
    cancelControlFallbackBlurRef.current?.();
    cancelControlFallbackBlurRef.current = null;
  }, []);

  useEffect(() => clearControlFallbackBlur, [clearControlFallbackBlur]);

  const scheduleControlFallbackBlur = useCallback(
    (editorElement: HTMLElement) => {
      clearControlFallbackBlur();

      const flush = () => {
        clearControlFallbackBlur();
        if (!ReactEditor.isFocused(editor) && isElementFocused(editorElement)) {
          suppressingControlFallbackBlurRef.current = true;
          try {
            editorElement.blur();
          } finally {
            suppressingControlFallbackBlurRef.current = false;
          }
        }
      };

      cancelControlFallbackBlurRef.current = watchControlFallbackBlur(
        editorElement.ownerDocument,
        flush
      );
    },
    [clearControlFallbackBlur, editor]
  );

  const isPointerFocus = useCallback(
    (event: FocusEvent<HTMLDivElement>) =>
      nativePointerFocusRef.current ||
      findMountedEditableDOMRuntime(event.currentTarget)?.longPressSelected ===
        true,
    []
  );

  const markNativePointerFocus = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (
        event.nativeEvent &&
        lastPointerFocusEventRef.current === event.nativeEvent
      ) {
        return;
      }
      lastPointerFocusEventRef.current = event.nativeEvent ?? null;
      const interactive = isInteractiveEditableTarget(
        editor,
        resolveEditableEventTarget(event).target,
        event.currentTarget
      );
      nativePointerFocusRef.current = !interactive;
      interactiveControlMouseDownRef.current =
        interactive && !isElementFocused(event.currentTarget)
          ? event.nativeEvent
          : null;
      domPhaseScheduler.schedule(
        'model',
        'clear-native-pointer-focus',
        () => {
          nativePointerFocusRef.current = false;
          interactiveControlMouseDownRef.current = null;
          lastPointerFocusEventRef.current = null;
        },
        { timing: 'timeout' }
      );
    },
    [domPhaseScheduler, editor]
  );

  const handleBlur = useCallback(
    (event: FocusEvent<HTMLDivElement>) => {
      if (suppressingControlFallbackBlurRef.current) {
        return;
      }
      clearControlFallbackBlur();
      nativePointerFocusRef.current = false;
      interactiveControlMouseDownRef.current = null;
      flushPendingNativeTextInput?.();
      const decision = prepareEditableFocusMouseKernel({
        editor,
        event,
        inputController,
      });
      trace.recordKernelEventTrace({
        family: 'blur',
        intent: decision.intent,
        ownership: decision.ownership,
        target: event.target,
      });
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
      flushSharedEditorFocusedState(editor);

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
    },
    [
      clearControlFallbackBlur,
      editor,
      flushPendingNativeTextInput,
      inputController,
      isPointerFocus,
      onBlur,
      readOnly,
      state,
      syncDOMSelectionToEditor,
      trace,
    ]
  );
  const onRuntimeBlur = useEditableFocusHandler({ handleFocus: handleBlur });

  const handleFocus = useCallback(
    (event: FocusEvent<HTMLDivElement>) => {
      try {
        const decision = prepareEditableFocusMouseKernel({
          editor,
          event,
          inputController,
        });
        trace.recordKernelEventTrace({
          family: 'focus',
          intent: decision.intent,
          ownership: decision.ownership,
          target: event.target,
        });
        const eventTarget = resolveEditableEventTarget(event).target;
        const focusTarget = classifyEditorEditableTarget(
          editor,
          eventTarget,
          event.currentTarget
        );

        if (
          focusTarget.kind === 'external-text' ||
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
        const pressedInteractiveMouseDown =
          interactiveControlMouseDownRef.current;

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
          interactiveControlMouseDownRef.current = null;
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
          !nativePointerFocusRef.current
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
                    placedStartCaret = !ensureFocusCaret(editor, editorElement);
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
      } finally {
        flushSharedEditorFocusedState(editor);
      }
    },
    [
      clearControlFallbackBlur,
      editor,
      domPhaseScheduler,
      inputController,
      onFocus,
      readOnly,
      scheduleControlFallbackBlur,
      state,
      syncDOMSelectionToEditor,
      trace,
    ]
  );
  const onRuntimeFocus = useEditableFocusHandler({ handleFocus });

  const handleClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      interactiveControlMouseDownRef.current = null;
      const mountedRuntime = findMountedEditableDOMRuntime(event.currentTarget);

      if (
        externalMouseGestureRef.current ||
        mountedRuntime?.takeOwnedPressClick()
      ) {
        externalMouseGestureRef.current = false;
        onClick?.(event);
        return;
      }

      const decision = prepareEditableFocusMouseKernel({
        editor,
        event,
        inputController,
      });
      trace.recordKernelEventTrace({
        family: 'click',
        intent: decision.intent,
        ownership: decision.ownership,
        target: event.target,
      });
      applyEditableClick({
        domPhaseScheduler,
        editor,
        event,
        inputController,
        onClick,
        readOnly,
      });
      if (SelectionApi.isNode(readRuntimeSelection(editor))) {
        syncDOMSelectionToEditor();
      }
    },
    [
      domPhaseScheduler,
      editor,
      inputController,
      onClick,
      readOnly,
      syncDOMSelectionToEditor,
      trace,
    ]
  );
  const onRuntimeClick = useEditableMouseHandler({ handleMouse: handleClick });

  const handleMouseDownCapture = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      cancelNativeSelectionImport();
      externalMouseGestureRef.current = event.defaultPrevented;

      if (externalMouseGestureRef.current) {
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
    },
    [
      cancelNativeSelectionImport,
      clearVerticalGoal,
      editor,
      inputController,
      markNativePointerFocus,
      readOnly,
    ]
  );
  const onRuntimeMouseDownCapture = useEditableMouseHandler({
    handleMouse: handleMouseDownCapture,
  });

  const handleMouseDown = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (
        externalMouseGestureRef.current ||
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
      trace.recordKernelEventTrace({
        family: 'mousedown',
        intent: decision.intent,
        ownership: decision.ownership,
        target: event.target,
      });
      applyEditableMouseDown({
        editor,
        event,
        inputController,
        onMouseDown,
      });
    },
    [
      editor,
      flushPendingNativeTextInput,
      inputController,
      markNativePointerFocus,
      onMouseDown,
      trace,
    ]
  );
  const onRuntimeMouseDown = useEditableMouseHandler({
    handleMouse: handleMouseDown,
  });

  const handleMouseUp = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      interactiveControlMouseDownRef.current = null;
      if (externalMouseGestureRef.current) {
        onMouseUp?.(event);
        domPhaseScheduler.schedule(
          'model',
          'clear-external-mouse-gesture',
          () => {
            externalMouseGestureRef.current = false;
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
      findMountedEditableDOMRuntime(
        event.currentTarget
      )?.unreadPress.released();
    },
    [domPhaseScheduler, editor, onMouseUp, selection, syncDOMSelectionToEditor]
  );
  const onRuntimeMouseUp = useEditableMouseHandler({
    handleMouse: handleMouseUp,
  });

  return {
    onBlur: onRuntimeBlur,
    onClick: onRuntimeClick,
    onFocus: onRuntimeFocus,
    onMouseDownCapture: onRuntimeMouseDownCapture,
    onMouseDown: onRuntimeMouseDown,
    onMouseUp: onRuntimeMouseUp,
  };
};
