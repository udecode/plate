import type { RefObject } from 'react';

import { runCleanupsLifo } from '../../core/editor-view-lifetime';
import {
  clearCaretUnlessHeldElsewhere,
  mayClearCaret,
} from '../../core/view-carets';
import { containsShadowAware, type DOMRange, getSelection } from '../../dom';
import {
  clearEditableDOMSelection,
  type DOMPhaseScheduler,
  focusedElementOnPage,
  isEventInsideRoot,
  observeRootBoundaryEvent,
  readEditableDOMSelectionPoints,
} from '../../dom/internal';
import { isDOMHTMLElement } from '../../dom/utils/dom';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import {
  type EditableDOMRuntime,
  isDOMTargetInAnotherSelectionView,
} from './editable-dom-runtime';
import {
  type EditableInputControllerState,
  getEditableInputTimestamp,
} from './input-controller';
import { attachEditableGlobalDragLifecycleListeners } from './input-router';
import { setEditorFocused } from './runtime-editor-api';
import { subscribeSharedTargetEvent } from './shared-window-hub.internal';
import { attachEditableVisualViewportResizeListener } from './visual-viewport-scroll';

export const attachEditableOutsideFocusBoundaryListener = ({
  domPhaseScheduler,
  editor,
  readOnly,
  rootRef,
  state,
  subscribeRootChange,
  targetDocument,
}: {
  domPhaseScheduler: DOMPhaseScheduler;
  editor: ReactRuntimeEditor;
  readOnly: boolean;
  rootRef: RefObject<HTMLElement | null>;
  state: EditableInputControllerState;
  subscribeRootChange?: (
    listener: (node: HTMLElement | null) => void
  ) => () => void;
  targetDocument: Document;
}) => {
  let outsideFocusBoundaryRevision = 0;
  const releaseRootOwnedNativeState = () => {
    const rootElement = rootRef.current;

    if (!rootElement?.isConnected) {
      return false;
    }

    let hadRootOwnedNativeState = false;
    const root = rootElement.getRootNode() as Document | ShadowRoot;
    const activeElement = focusedElementOnPage(rootElement);
    const selection = getSelection(root);
    const selectionPoints = readEditableDOMSelectionPoints(
      rootElement,
      selection
    );
    const anchorNode =
      selectionPoints?.anchor[0] ?? selection?.anchorNode ?? null;
    const focusNode = selectionPoints?.focus[0] ?? selection?.focusNode ?? null;

    if (
      readOnly &&
      (isDOMTargetInAnotherSelectionView(editor, rootElement, activeElement) ||
        isDOMTargetInAnotherSelectionView(editor, rootElement, anchorNode) ||
        isDOMTargetInAnotherSelectionView(editor, rootElement, focusNode))
    ) {
      // Keep the sibling's native selection, but release this view's focus.
      if (ReactEditor.isFocused(editor)) {
        setEditorFocused(editor, false);
      }
      return undefined;
    }
    const holdsReadOnlyCaret =
      readOnly &&
      mayClearCaret(editor) &&
      Boolean(editor.read((innerState) => innerState.selection()));

    if (
      isDOMHTMLElement(activeElement) &&
      containsShadowAware(rootElement, activeElement)
    ) {
      activeElement.blur();
      hadRootOwnedNativeState = true;
    }

    const selectionInRoot =
      containsShadowAware(rootElement, anchorNode) ||
      containsShadowAware(rootElement, focusNode);

    if (selectionInRoot) {
      hadRootOwnedNativeState = true;
      if (readOnly) {
        clearEditableDOMSelection(rootElement, { editor, policy: 'owned' });
      }
    }

    if (holdsReadOnlyCaret) {
      hadRootOwnedNativeState = true;
    }

    if (!hadRootOwnedNativeState) {
      return undefined;
    }

    setEditorFocused(editor, false);

    if (holdsReadOnlyCaret) {
      clearCaretUnlessHeldElsewhere(editor);
    }

    return true;
  };

  // A touch or pen tap also sends a compatibility mousedown before its click,
  // so every pointer decides here, where a control keeps the editor's focus
  // by preventing mousedown.
  const handleOutsideMouseDown = (event: MouseEvent, inRoot: boolean) => {
    const rootElement = rootRef.current;

    if (!rootElement || event.defaultPrevented || inRoot) {
      return;
    }

    outsideFocusBoundaryRevision += 1;
    const releaseRevision = outsideFocusBoundaryRevision;

    state.outsideFocusBoundarySettleUntil = getEditableInputTimestamp() + 100;
    domPhaseScheduler.schedule(
      'dom-write',
      'release-outside-focus-native-state',
      () => {
        if (releaseRevision !== outsideFocusBoundaryRevision) return;

        releaseRootOwnedNativeState();
      },
      {
        key: 'release-outside-focus-native-state',
        timing: 'timeout',
      }
    );
  };

  const handleFocusIn = (inRoot: boolean) => {
    if (inRoot) {
      outsideFocusBoundaryRevision += 1;
      state.outsideFocusBoundarySettleUntil = 0;
    }
  };

  let detachCurrent: (() => void) | null = null;
  const bindForRoot = (mountedRoot: HTMLElement | null) => {
    detachCurrent?.();
    detachCurrent = null;

    if (mountedRoot) {
      const detachMouseDown = observeRootBoundaryEvent(
        mountedRoot,
        'mousedown',
        (event, { inRoot }) => handleOutsideMouseDown(event, inRoot),
        { capture: false, scope: 'document' }
      );
      // Capture, so a refocus ends the window before the editor's own focus
      // handler, which React runs at its root, reads it.
      const detachFocusIn = observeRootBoundaryEvent(
        mountedRoot,
        'focusin',
        (_event, { inRoot }) => handleFocusIn(inRoot),
        { capture: true, filter: 'inside', scope: 'document' }
      );

      detachCurrent = () => {
        detachMouseDown();
        detachFocusIn();
      };
      return;
    }

    if (subscribeRootChange) {
      return;
    }

    const fallbackMouseDown = (event: MouseEvent) => {
      const rootElement = rootRef.current;

      if (!rootElement) return;
      handleOutsideMouseDown(event, isEventInsideRoot(rootElement, event));
    };
    const fallbackFocusIn = (event: FocusEvent) => {
      const rootElement = rootRef.current;

      if (!rootElement) return;
      handleFocusIn(isEventInsideRoot(rootElement, event));
    };

    const detachMouseDown = subscribeSharedTargetEvent(
      targetDocument,
      'mousedown',
      (event) => fallbackMouseDown(event as MouseEvent),
      false
    );
    const detachFocusIn = subscribeSharedTargetEvent(
      targetDocument,
      'focusin',
      (event) => fallbackFocusIn(event as FocusEvent),
      true
    );
    detachCurrent = () => {
      detachMouseDown();
      detachFocusIn();
    };
  };

  bindForRoot(rootRef.current);
  const unsubscribeRootChange = subscribeRootChange?.((nextRoot) => {
    bindForRoot(nextRoot);
  });

  return () => {
    outsideFocusBoundaryRevision += 1;
    unsubscribeRootChange?.();
    detachCurrent?.();
    detachCurrent = null;
  };
};

const attachRebindingGlobalDragLifecycleListeners = ({
  editor,
  rootRef,
  state,
  subscribeRootChange,
  targetDocument,
}: {
  editor: ReactRuntimeEditor;
  rootRef: RefObject<HTMLElement | null>;
  state: EditableInputControllerState;
  subscribeRootChange?: (listener: () => void) => () => void;
  targetDocument: Document;
}) => {
  let boundDoc: Document | null =
    rootRef.current?.ownerDocument ??
    (subscribeRootChange ? null : targetDocument);
  let detachCurrent: (() => void) | null = boundDoc
    ? attachEditableGlobalDragLifecycleListeners({
        editor,
        state,
        targetDocument: boundDoc,
      })
    : null;

  const unsubscribeRootChange = subscribeRootChange?.(() => {
    const nextDoc = rootRef.current?.ownerDocument ?? null;

    if (nextDoc === boundDoc) return;
    detachCurrent?.();
    detachCurrent = null;
    boundDoc = nextDoc;
    if (!boundDoc) return;
    detachCurrent = attachEditableGlobalDragLifecycleListeners({
      editor,
      state,
      targetDocument: boundDoc,
    });
  });

  return () => {
    unsubscribeRootChange?.();
    detachCurrent?.();
    detachCurrent = null;
  };
};

export const useEditableRootGlobalLifecycle = ({
  readOnly,
  runtime,
  scrollSelectionIntoView,
}: {
  readOnly: boolean;
  runtime: EditableDOMRuntime;
  scrollSelectionIntoView: (
    editor: ReactRuntimeEditor,
    domRange: DOMRange
  ) => void;
}) => {
  const { domPhaseScheduler, editor, rootRef, state } = runtime;

  useIsomorphicLayoutEffect(() => {
    const targetDocument =
      rootRef.current?.ownerDocument ??
      (typeof document === 'undefined' ? null : document);
    if (!targetDocument) return undefined;
    const detachGlobalDragLifecycleListeners =
      attachRebindingGlobalDragLifecycleListeners({
        editor,
        rootRef,
        state,
        subscribeRootChange: (listener) =>
          runtime.subscribeRootChange(listener),
        targetDocument,
      });
    let detachOutsideFocusBoundaryListener: (() => void) | undefined;
    let detachVisualViewportResizeListener: () => void;
    try {
      detachOutsideFocusBoundaryListener =
        attachEditableOutsideFocusBoundaryListener({
          domPhaseScheduler,
          editor,
          readOnly,
          rootRef,
          state,
          subscribeRootChange: (listener) =>
            runtime.subscribeRootChange(listener),
          targetDocument,
        });
      detachVisualViewportResizeListener =
        attachEditableVisualViewportResizeListener({
          editor,
          readOnly,
          rootRef,
          scrollSelectionIntoView,
          state,
          subscribeRootChange: (listener) =>
            runtime.subscribeRootChange(listener),
          subscribeSelectionChange: (listener) =>
            runtime.subscribeDOMSelectionChange(listener),
          targetDocument,
        });
    } catch (error) {
      detachOutsideFocusBoundaryListener?.();
      detachGlobalDragLifecycleListeners();
      throw error;
    }

    const cleanupOutsideFocusBoundary = detachOutsideFocusBoundaryListener;

    return runtime.installDisposable('global-listeners', () => {
      runCleanupsLifo(
        [
          detachGlobalDragLifecycleListeners,
          cleanupOutsideFocusBoundary,
          detachVisualViewportResizeListener,
        ],
        'global-listeners'
      );
    });
  }, [
    domPhaseScheduler,
    editor,
    readOnly,
    rootRef,
    runtime,
    scrollSelectionIntoView,
    state,
  ]);
};
