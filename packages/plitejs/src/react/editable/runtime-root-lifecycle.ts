import type { RefObject } from 'react';

import { RangeApi } from '../..';
import { runCleanupsLifo } from '../../core/editor-view-lifetime';
import {
  clearCaretUnlessHeldElsewhere,
  mayClearCaret,
} from '../../core/view-carets';
import {
  containsShadowAware,
  type DOMRange,
  getSelection,
  readDOMSelectionRange,
} from '../../dom';
import {
  clearEditableDOMSelection,
  type DOMPhaseScheduler,
  focusedElementOnPage,
  isElementFocused,
  isEventInsideRoot,
  isSelectionProbeActive,
  observeRootBoundaryEvent,
  readEditableDOMSelectionEndpoints,
  readEditableDOMSelectionPoints,
} from '../../dom/internal';
import { isDOMHTMLElement } from '../../dom/utils/dom';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import { requestMeasure } from '../request-measure';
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
import { readRuntimeSelectionRange } from './runtime-selection-state';
import { shouldSkipSelectionScroll } from './selection-side-effect-policy';
import {
  isDOMRangeOutsideVisualViewport,
  isVisualViewportShrunk,
} from './visual-viewport-scroll';

export const attachEditableOutsideFocusBoundaryListener = ({
  domPhaseScheduler,
  editor,
  publishFocusState,
  readOnly,
  rootRef,
  state,
  subscribeRootChange,
  targetDocument,
}: {
  domPhaseScheduler: DOMPhaseScheduler;
  editor: ReactRuntimeEditor;
  publishFocusState: () => void;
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
        publishFocusState();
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
    publishFocusState();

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

    targetDocument.addEventListener('mousedown', fallbackMouseDown);
    targetDocument.addEventListener('focusin', fallbackFocusIn, true);
    detachCurrent = () => {
      targetDocument.removeEventListener('mousedown', fallbackMouseDown);
      targetDocument.removeEventListener('focusin', fallbackFocusIn, true);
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

export const attachEditableVisualViewportResizeListener = ({
  editor,
  readOnly,
  rootRef,
  scrollSelectionIntoView,
  state,
  subscribeRootChange,
  targetDocument,
}: {
  editor: ReactRuntimeEditor;
  readOnly: boolean;
  rootRef: RefObject<HTMLElement | null>;
  scrollSelectionIntoView: (
    editor: ReactRuntimeEditor,
    domRange: DOMRange
  ) => void;
  state?: EditableInputControllerState;
  subscribeRootChange?: (listener: () => void) => () => void;
  targetDocument: Document;
}) => {
  let detachCurrent: (() => void) | null = null;

  const bind = (doc: Document) => {
    const win = doc.defaultView;
    const visualViewport = win?.visualViewport;

    if (!win || !visualViewport) return () => {};

    let previousHeight = visualViewport.height;
    let shrinkRevealArmed = false;
    let suppressSelfScrollUntil = 0;
    let measureGeneration = 0;
    let pendingCancel: (() => void) | null = null;

    const scheduleRevealCheck = (
      reason: 'resize' | 'scroll' | 'selectionchange'
    ) => {
      if (readOnly || shouldSkipSelectionScroll(editor)) return;
      if (
        reason !== 'resize' &&
        (state?.isComposing || state?.isNativeSelectionDragActive)
      ) {
        return;
      }

      const rootElement = rootRef.current;

      if (
        !rootElement?.isConnected ||
        !ReactEditor.isFocused(editor) ||
        !isElementFocused(rootElement) ||
        isSelectionProbeActive(rootElement)
      ) {
        return;
      }
      if (
        reason === 'selectionchange' &&
        !isVisualViewportShrunk(rootElement)
      ) {
        return;
      }

      measureGeneration += 1;
      const generation = measureGeneration;

      pendingCancel?.();
      pendingCancel = requestMeasure(editor, {
        key: 'mobile-visual-viewport-reveal',
        read: () => {
          if (generation !== measureGeneration) return null;
          if (readOnly || shouldSkipSelectionScroll(editor)) return null;
          if (
            reason !== 'resize' &&
            (state?.isComposing || state?.isNativeSelectionDragActive)
          ) {
            return null;
          }
          const liveRoot = rootRef.current;

          if (
            !liveRoot?.isConnected ||
            liveRoot !== rootElement ||
            !ReactEditor.isFocused(editor) ||
            !isElementFocused(liveRoot) ||
            isSelectionProbeActive(liveRoot)
          ) {
            return null;
          }
          if (
            reason === 'selectionchange' &&
            !isVisualViewportShrunk(liveRoot)
          ) {
            return null;
          }

          const root = liveRoot.getRootNode() as Document | ShadowRoot;
          const domSelection = getSelection(root);

          if (!domSelection || domSelection.rangeCount === 0) return null;

          const { anchorNode, focusNode } = readEditableDOMSelectionEndpoints(
            liveRoot,
            domSelection
          );

          if (
            !anchorNode ||
            !focusNode ||
            !containsShadowAware(liveRoot, anchorNode) ||
            !containsShadowAware(liveRoot, focusNode)
          ) {
            return null;
          }

          const domRange = readDOMSelectionRange(domSelection);
          const runtimeSelection = readRuntimeSelectionRange(editor);
          const { direction } = domSelection as Selection & {
            direction?: string;
          };
          const isBackward =
            direction === 'backward'
              ? true
              : direction === 'forward'
                ? false
                : Boolean(
                    runtimeSelection && RangeApi.isBackward(runtimeSelection)
                  );

          if (!isDOMRangeOutsideVisualViewport(domRange, isBackward)) {
            return null;
          }

          return domRange;
        },
        write: (domRange) => {
          pendingCancel = null;
          if (reason === 'scroll' || reason === 'resize') {
            shrinkRevealArmed = false;
          }
          if (!domRange || generation !== measureGeneration) return;
          if (readOnly || shouldSkipSelectionScroll(editor)) return;
          if (
            reason !== 'resize' &&
            (state?.isComposing || state?.isNativeSelectionDragActive)
          ) {
            return;
          }
          if (!rootRef.current?.isConnected) return;
          shrinkRevealArmed = false;
          suppressSelfScrollUntil = getEditableInputTimestamp() + 120;
          scrollSelectionIntoView(editor, domRange);
        },
      });
    };

    const handleVisualViewportResize = () => {
      const nextHeight = visualViewport.height;
      const shrank = nextHeight < previousHeight - 1;

      previousHeight = nextHeight;

      if (!shrank) {
        if (!rootRef.current || !isVisualViewportShrunk(rootRef.current)) {
          shrinkRevealArmed = false;
        }
        return;
      }

      shrinkRevealArmed = true;
      scheduleRevealCheck('resize');
    };

    const handleVisualViewportScroll = () => {
      if (!shrinkRevealArmed) return;
      if (getEditableInputTimestamp() < suppressSelfScrollUntil) return;
      if (!rootRef.current || !isVisualViewportShrunk(rootRef.current)) {
        shrinkRevealArmed = false;
        return;
      }
      scheduleRevealCheck('scroll');
    };

    const handleSelectionChange = () => {
      if (state) {
        const origin = state.selectionAuthority?.origin;

        if (
          state.isProjectingSelection ||
          origin === 'programmatic-export' ||
          origin === 'repair-induced' ||
          (state.selectionAuthority?.kind === 'model' &&
            origin !== 'native-user')
        ) {
          return;
        }
      }
      scheduleRevealCheck('selectionchange');
    };

    visualViewport.addEventListener('resize', handleVisualViewportResize);
    visualViewport.addEventListener('scroll', handleVisualViewportScroll);
    doc.addEventListener('selectionchange', handleSelectionChange);

    return () => {
      pendingCancel?.();
      pendingCancel = null;
      visualViewport.removeEventListener('resize', handleVisualViewportResize);
      visualViewport.removeEventListener('scroll', handleVisualViewportScroll);
      doc.removeEventListener('selectionchange', handleSelectionChange);
    };
  };

  let boundDoc = rootRef.current?.ownerDocument ?? targetDocument;

  detachCurrent = bind(boundDoc);

  const unsubscribeRootChange = subscribeRootChange?.(() => {
    const nextDoc = rootRef.current?.ownerDocument ?? targetDocument;

    if (nextDoc === boundDoc) return;
    detachCurrent?.();
    boundDoc = nextDoc;
    detachCurrent = bind(boundDoc);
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
      attachEditableGlobalDragLifecycleListeners({
        editor,
        state,
        targetDocument,
      });
    let detachOutsideFocusBoundaryListener: (() => void) | undefined;
    let detachVisualViewportResizeListener: () => void;
    try {
      detachOutsideFocusBoundaryListener =
        attachEditableOutsideFocusBoundaryListener({
          domPhaseScheduler,
          editor,
          publishFocusState: runtime.publishFocusState,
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
