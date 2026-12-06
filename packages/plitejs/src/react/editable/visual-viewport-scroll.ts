import { RangeApi } from '../..';
import { type DOMRange, getSelection, isDOMElement } from '../../dom';
import {
  getVisibleViewportBox,
  readEditableDOMSelectionRange,
} from '../../dom/internal';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import { readRuntimeSelectionRange } from './runtime-selection-state';

const VISUAL_VIEWPORT_MARGIN = 4;
const VISUAL_VIEWPORT_TOLERANCE = 1;

export const getVisualViewportVisibleVerticalBounds = (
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

export const isVisualViewportShrunk = (element: Element): boolean => {
  const doc = element.ownerDocument;
  const win = doc.defaultView;
  const vv = win?.visualViewport;
  const scrollingElement = doc.scrollingElement ?? doc.documentElement;

  if (!vv || !scrollingElement) return false;

  return vv.height < scrollingElement.clientHeight - VISUAL_VIEWPORT_TOLERANCE;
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
