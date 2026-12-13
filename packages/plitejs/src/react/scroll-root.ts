export {
  readEditableDOMSelectionRange,
  resolveCollapsedRangeRect,
} from '../dom/internal';

const SCROLLABLE_OVERFLOW_PATTERN = /(auto|scroll|overlay)/;

export const parseCSSPixels = (value: string | null | undefined) => {
  if (!value || value === 'auto' || value === 'none') return 0;

  const parsed = Number.parseFloat(value);

  return Number.isFinite(parsed) ? parsed : 0;
};

const canUseElementAsScrollRoot = (
  element: HTMLElement | null,
  { requireOverflow = false }: { requireOverflow?: boolean } = {}
) => {
  if (!element) return false;

  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  const overflow = `${style?.overflow ?? ''} ${style?.overflowY ?? ''}`;

  if (!SCROLLABLE_OVERFLOW_PATTERN.test(overflow)) return false;

  if (requireOverflow) {
    return element.scrollHeight > element.clientHeight + 1;
  }

  const isLaidOut = element.clientHeight > 0 || element.scrollHeight > 0;

  return isLaidOut
    ? element.scrollHeight > element.clientHeight + 1 ||
        parseCSSPixels(style?.maxHeight) > 0
    : parseCSSPixels(style?.height) > 0 || parseCSSPixels(style?.maxHeight) > 0;
};

export const canUseWindowAsScrollRoot = (element: HTMLElement | null) => {
  const doc = element?.ownerDocument;

  return Boolean(doc?.defaultView && doc.documentElement.clientHeight > 0);
};

export const findScrollableAncestor = (
  element: HTMLElement | null,
  {
    requireOverflow = false,
    skip,
    startAtParent = false,
  }: {
    requireOverflow?: boolean;
    skip?: (candidate: HTMLElement) => boolean;
    startAtParent?: boolean;
  } = {}
): HTMLElement | null => {
  if (!element) return null;

  const doc = element.ownerDocument;
  let current = startAtParent ? element.parentElement : element;

  while (current) {
    if (current === doc.documentElement || current === doc.scrollingElement) {
      break;
    }
    if (
      !skip?.(current) &&
      canUseElementAsScrollRoot(current, { requireOverflow })
    ) {
      return current;
    }
    current = current.parentElement;
  }

  return null;
};
