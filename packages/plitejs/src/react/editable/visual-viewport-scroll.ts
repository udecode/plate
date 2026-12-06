import { type DOMRange, isDOMElement } from '../../dom';

const VISUAL_VIEWPORT_MARGIN = 4;
const VISUAL_VIEWPORT_TOLERANCE = 1;

const parseScrollPadding = (value: string | undefined, size: number) => {
  const parsed = Number.parseFloat(value ?? '');

  if (!Number.isFinite(parsed) || parsed <= 0) return 0;

  return value?.trim().endsWith('%') ? (parsed / 100) * size : parsed;
};

export const getVisualViewportVisibleVerticalBounds = (
  win: Window,
  scrollingElement: Element,
  margin = VISUAL_VIEWPORT_MARGIN
) => {
  const vv = win.visualViewport;
  const height = vv?.height ?? win.innerHeight;
  const topOffset = vv
    ? Math.min(Math.max(0, vv.pageTop - win.scrollY), Math.max(0, vv.offsetTop))
    : 0;
  const style = win.getComputedStyle(scrollingElement);
  const padTop = parseScrollPadding(style?.scrollPaddingTop, height);
  const padBottom = parseScrollPadding(style?.scrollPaddingBottom, height);

  return {
    bottom: topOffset + height - padBottom - margin,
    top: topOffset + padTop + margin,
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
