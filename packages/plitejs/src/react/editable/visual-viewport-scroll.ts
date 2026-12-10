import type { RefObject } from 'react';

import { RangeApi } from '../..';
import { type DOMRange, getSelection, isDOMElement } from '../../dom';
import {
  getVisibleViewportBox,
  isElementFocused,
  isSelectionProbeActive,
  readEditableDOMSelectionRange,
} from '../../dom/internal';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import { requestMeasure } from '../request-measure';
import {
  type EditableInputControllerState,
  getEditableInputTimestamp,
} from './input-controller';
import { readRuntimeSelectionRange } from './runtime-selection-state';
import { shouldSkipSelectionScroll } from './selection-side-effect-policy';
import { subscribeSharedTargetEvent } from './shared-window-hub.internal';

const VISUAL_VIEWPORT_MARGIN = 4;
const VISUAL_VIEWPORT_TOLERANCE = 1;

const getVisualViewportVisibleVerticalBounds = (
  win: Window,
  scrollingElement: Element,
  margin = VISUAL_VIEWPORT_MARGIN
) => {
  const box = getVisibleViewportBox(win, scrollingElement, margin);

  return {
    bottom: box.bottom,
    top: box.top,
  };
};

const getVisualViewportBaselineHeight = (
  doc: Document,
  win: Window
): number => {
  const scrollingElement = doc.scrollingElement ?? doc.documentElement;
  const clientHeight = scrollingElement?.clientHeight ?? 0;

  return clientHeight > 0 ? clientHeight : win.innerHeight;
};

export const isVisualViewportShrunk = (element: Element): boolean => {
  const doc = element.ownerDocument;
  const win = doc.defaultView;
  const vv = win?.visualViewport;
  const scrollingElement = doc.scrollingElement ?? doc.documentElement;

  if (!vv || !win || !scrollingElement) return false;

  const baselineHeight = getVisualViewportBaselineHeight(doc, win);

  return (
    baselineHeight > 0 && vv.height < baselineHeight - VISUAL_VIEWPORT_TOLERANCE
  );
};

const getCaretFocusRect = (
  domRange: DOMRange,
  isBackward = false
): DOMRectReadOnly | null => {
  const focusRange = domRange.cloneRange();

  focusRange.collapse(isBackward);

  if (typeof focusRange.getBoundingClientRect !== 'function') return null;

  const domRect = focusRange.getBoundingClientRect();

  if (domRect.height > 0) return domRect;

  const container = focusRange.startContainer;
  const leafEl = isDOMElement(container) ? container : container.parentElement;
  const leafRect = leafEl?.getBoundingClientRect();

  if (leafRect && (leafRect.height > 0 || leafRect.width > 0)) {
    return leafRect;
  }

  if (domRect.width > 0 || domRect.top !== 0 || domRect.bottom !== 0) {
    return domRect;
  }

  return null;
};

export const isDOMRangeOutsideVisualViewport = (
  domRange: DOMRange,
  isBackward = false
): boolean => {
  const container = isBackward
    ? domRange.startContainer
    : domRange.endContainer;
  const doc =
    container.ownerDocument ??
    (container.nodeType === 9 ? (container as Document) : null);
  const win = doc?.defaultView;
  const scrollingElement = doc?.scrollingElement ?? doc?.documentElement;

  if (!win || !scrollingElement) return false;

  const rect = getCaretFocusRect(domRange, isBackward);

  if (!rect) return false;

  const bounds = getVisualViewportVisibleVerticalBounds(win, scrollingElement);

  if (bounds.top >= bounds.bottom) return false;

  return (
    rect.top < bounds.top - VISUAL_VIEWPORT_TOLERANCE ||
    rect.bottom > bounds.bottom + VISUAL_VIEWPORT_TOLERANCE
  );
};

export const readObscuredEditableDOMSelectionRange = (
  rootElement: Element,
  editor: ReactRuntimeEditor,
  options?: Readonly<{ isBackward?: boolean }>
): DOMRange | null => {
  const tree = rootElement.getRootNode() as Document | ShadowRoot;
  const domSelection = getSelection(tree);
  const domRange = readEditableDOMSelectionRange(rootElement, domSelection);

  if (!domRange) return null;

  let isBackward = options?.isBackward;

  if (isBackward === undefined) {
    const { direction } = (domSelection ?? {}) as Selection & {
      direction?: string;
    };
    const runtimeSelection = readRuntimeSelectionRange(editor);

    isBackward =
      direction === 'backward'
        ? true
        : direction === 'forward'
          ? false
          : Boolean(runtimeSelection && RangeApi.isBackward(runtimeSelection));
  }

  return isDOMRangeOutsideVisualViewport(domRange, isBackward)
    ? domRange
    : null;
};

export const attachEditableVisualViewportResizeListener = ({
  editor,
  readOnly,
  rootRef,
  scrollSelectionIntoView,
  state,
  subscribeRootChange,
  subscribeSelectionChange,
  targetDocument,
}: {
  editor: ReactRuntimeEditor;
  readOnly: boolean | (() => boolean);
  rootRef: RefObject<HTMLElement | null>;
  scrollSelectionIntoView: (
    editor: ReactRuntimeEditor,
    domRange: DOMRange
  ) => void;
  state?: EditableInputControllerState;
  subscribeRootChange?: (listener: () => void) => () => void;
  subscribeSelectionChange?: (listener: () => void) => () => void;
  targetDocument: Document;
}) => {
  let detachCurrent: (() => void) | null = null;

  const bind = (doc: Document) => {
    const win = doc.defaultView;
    const visualViewport = win?.visualViewport;

    if (!win || !visualViewport) return () => {};

    let previousHeight: number | null = null;
    let shrinkRevealArmed = false;
    let suppressSelfScrollUntil = 0;
    let measureGeneration = 0;
    let pendingCancel: (() => void) | null = null;

    const scheduleRevealCheck = (
      reason: 'resize' | 'scroll' | 'selectionchange'
    ) => {
      const currentReadOnly =
        typeof readOnly === 'function' ? readOnly() : readOnly;
      if (currentReadOnly || shouldSkipSelectionScroll(editor)) return;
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
          const isReadOnly =
            typeof readOnly === 'function' ? readOnly() : readOnly;
          if (isReadOnly || shouldSkipSelectionScroll(editor)) return null;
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

          return readObscuredEditableDOMSelectionRange(liveRoot, editor);
        },
        write: (domRange) => {
          pendingCancel = null;
          if (reason === 'scroll' || reason === 'resize') {
            shrinkRevealArmed = false;
          }
          if (!domRange || generation !== measureGeneration) return;
          const isReadOnly =
            typeof readOnly === 'function' ? readOnly() : readOnly;
          if (isReadOnly || shouldSkipSelectionScroll(editor)) return;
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
      const baselineHeight =
        previousHeight ?? getVisualViewportBaselineHeight(doc, win);
      const shrank = nextHeight < baselineHeight - VISUAL_VIEWPORT_TOLERANCE;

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

    const detachResize = subscribeSharedTargetEvent(
      visualViewport,
      'resize',
      handleVisualViewportResize
    );
    const detachScroll = subscribeSharedTargetEvent(
      visualViewport,
      'scroll',
      handleVisualViewportScroll
    );
    const detachSelectionChange = subscribeSelectionChange?.(
      handleSelectionChange
    );

    return () => {
      pendingCancel?.();
      pendingCancel = null;
      detachResize();
      detachScroll();
      detachSelectionChange?.();
    };
  };

  let boundDoc: Document | null =
    rootRef.current?.ownerDocument ??
    (subscribeRootChange ? null : targetDocument);

  detachCurrent = boundDoc ? bind(boundDoc) : null;

  const unsubscribeRootChange = subscribeRootChange?.(() => {
    const nextDoc = rootRef.current?.ownerDocument ?? null;

    if (nextDoc === boundDoc) return;
    detachCurrent?.();
    detachCurrent = null;
    boundDoc = nextDoc;
    detachCurrent = boundDoc ? bind(boundDoc) : null;
  });

  return () => {
    unsubscribeRootChange?.();
    detachCurrent?.();
    detachCurrent = null;
  };
};
