import {
  findScrollableAncestor,
  readEditableDOMSelectionRange,
  resolveCollapsedRangeRect,
} from '../../react/scroll-root';
import {
  type PagedScrollAlign,
  type PagedScrollContext,
  SCROLL_CORRECTION_EPSILON_PX,
  type ScrollAnchor,
  type ScrollWindowMetrics,
} from './contracts';
import { resolveZoom } from './measure-dom';

export const findPaginationScrollContainer = (
  el: HTMLElement
): HTMLElement | null =>
  findScrollableAncestor(el, {
    requireOverflow: true,
    skip: (candidate) => candidate.hasAttribute('data-editor-pagination-shell'),
    startAtParent: true,
  });

const getRootSelection = (editable: HTMLElement): Selection | null => {
  const rootNode = editable.getRootNode() as Partial<Document>;

  if (typeof rootNode.getSelection === 'function') {
    return rootNode.getSelection();
  }

  return editable.ownerDocument.getSelection();
};

export type ActiveBlockAnchorHint = Readonly<{
  blockElements?: readonly HTMLElement[];
  endIndex?: number;
  startIndex?: number;
}>;

const isAnchorableBlockElement = (el: HTMLElement): boolean =>
  !el.hasAttribute('data-editor-root-chrome-ignore') &&
  el.getAttribute('data-editor-page-placed-insertion') !== 'true' &&
  !el.hasAttribute('data-editor-viewport-spacer');

export const readActiveBlockAnchor = (
  editable: HTMLElement,
  scroller: HTMLElement | null,
  hint?: ActiveBlockAnchorHint
): ScrollAnchor | null => {
  const win = editable.ownerDocument.defaultView;
  const scrollerRect = scroller?.getBoundingClientRect() ?? null;
  const scrollerTop = scrollerRect ? scrollerRect.top : 0;
  const scrollerBottom = scrollerRect
    ? scrollerRect.bottom
    : win?.innerHeight ||
      editable.ownerDocument.documentElement.clientHeight ||
      900;
  const sel = getRootSelection(editable);

  if (sel && sel.rangeCount > 0 && editable.contains(sel.anchorNode)) {
    let cur: Node | null = sel.anchorNode;

    while (cur && cur.parentNode !== editable) {
      cur = cur.parentNode;
    }
    if (cur instanceof HTMLElement) {
      if (sel.isCollapsed) {
        const range = readEditableDOMSelectionRange(editable, sel);
        const rect = range ? resolveCollapsedRangeRect(range, scroller) : null;

        if (
          range &&
          rect &&
          rect.top >= scrollerTop &&
          rect.bottom <= scrollerBottom
        ) {
          return {
            container: range.startContainer,
            el: cur,
            range,
            viewportOffset: rect.top - scrollerTop,
          };
        }
      }

      return {
        el: cur,
        viewportOffset: cur.getBoundingClientRect().top - scrollerTop,
      };
    }
  }

  // Prefer O(log N)-bounded candidate elements when the height map supplies a visible range.
  const hintedElements = hint?.blockElements;

  if (
    hintedElements &&
    hintedElements.length > 0 &&
    hint.startIndex !== undefined &&
    hint.endIndex !== undefined
  ) {
    const start = Math.max(0, hint.startIndex);
    const end = Math.min(hintedElements.length - 1, hint.endIndex);

    for (let i = start; i <= end; i += 1) {
      const child = hintedElements[i];

      if (!child || !child.isConnected || !isAnchorableBlockElement(child)) {
        continue;
      }
      if (child.getClientRects().length === 0) continue;

      const rect = child.getBoundingClientRect();

      if (rect.bottom > scrollerTop) {
        return { el: child, viewportOffset: rect.top - scrollerTop };
      }
    }
  }

  for (const child of editable.children) {
    if (!(child instanceof HTMLElement) || !isAnchorableBlockElement(child)) {
      continue;
    }
    if (child.getClientRects().length === 0) continue;

    const rect = child.getBoundingClientRect();

    if (rect.bottom > scrollerTop) {
      return { el: child, viewportOffset: rect.top - scrollerTop };
    }
  }

  return null;
};

export const restoreScrollAnchor = (
  editable: HTMLElement,
  scroller: HTMLElement | null,
  anchor: ScrollAnchor | null
) => {
  if (!anchor) return;
  const scrollerTop = scroller ? scroller.getBoundingClientRect().top : 0;

  if (anchor.range && anchor.container) {
    // Replacing an anchored node relocates a live Range onto its parent element.
    if (
      anchor.range.startContainer !== anchor.container ||
      !editable.contains(anchor.container)
    ) {
      return;
    }

    const rect = resolveCollapsedRangeRect(anchor.range, scroller);

    if (!rect) return;
    const delta = rect.top - scrollerTop - anchor.viewportOffset;

    if (Math.abs(delta) <= 0.5) return;
    if (scroller) {
      scroller.scrollTop += delta;
    } else {
      editable.ownerDocument.defaultView?.scrollBy(0, delta);
    }

    return;
  }

  if (!anchor.el.isConnected) return;
  const delta =
    anchor.el.getBoundingClientRect().top - scrollerTop - anchor.viewportOffset;

  if (Math.abs(delta) <= 1) return;
  if (scroller) {
    scroller.scrollTop += delta;
  } else {
    editable.ownerDocument.defaultView?.scrollBy(0, delta);
  }
};

export const readPaginationScrollMetrics = (
  editable: HTMLElement,
  scroller: HTMLElement | null
): ScrollWindowMetrics => {
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  const zoom = resolveZoom(editable);

  if (scroller) {
    const scrollerRect = scroller.getBoundingClientRect();
    const editableRect = editable.getBoundingClientRect();
    const relativeTop = Math.max(
      0,
      (scrollerRect.top - editableRect.top) / zoom
    );
    const scrollerZoom = resolveZoom(scroller);
    const rawViewportHeight =
      scroller.clientHeight > 0
        ? scroller.clientHeight * scrollerZoom
        : scrollerRect.height > 0
          ? scrollerRect.height
          : win?.innerHeight || 900;

    return { scrollTop: relativeTop, viewportHeight: rawViewportHeight / zoom };
  }

  const editableRect = editable.getBoundingClientRect();
  const relativeTop = Math.max(0, -editableRect.top / zoom);
  const viewportHeight =
    (win?.innerHeight || doc.documentElement.clientHeight || 900) / zoom;

  return { scrollTop: relativeTop, viewportHeight };
};

export const computePagedScrollToOffset = ({
  align,
  blockBottom,
  blockHeight,
  blockTop,
  currentHeight,
  currentTop,
}: {
  align: PagedScrollAlign;
  blockBottom: number;
  blockHeight: number;
  blockTop: number;
  currentHeight: number;
  currentTop: number;
}): number | null => {
  const currentBottom = currentTop + currentHeight;

  if (align === 'start') {
    return Math.max(0, blockTop);
  }
  if (align === 'end') {
    return Math.max(0, blockBottom - currentHeight);
  }
  if (align === 'center') {
    return Math.max(0, blockTop - (currentHeight - blockHeight) / 2);
  }
  if (blockHeight >= currentHeight) {
    if (
      blockTop <= currentTop + SCROLL_CORRECTION_EPSILON_PX &&
      blockBottom >= currentBottom - SCROLL_CORRECTION_EPSILON_PX
    ) {
      return null;
    }

    return Math.max(0, blockTop);
  }
  if (blockTop < currentTop - SCROLL_CORRECTION_EPSILON_PX) {
    return Math.max(0, blockTop);
  }
  if (blockBottom > currentBottom + SCROLL_CORRECTION_EPSILON_PX) {
    return Math.max(0, blockBottom - currentHeight);
  }

  return null;
};

export const resolvePagedScrollContext = (
  editable: HTMLElement,
  scroller: HTMLElement | null
): PagedScrollContext | null => {
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  const zoom = resolveZoom(editable);
  const editableRect = editable.getBoundingClientRect();

  if (scroller) {
    const scrollerZoom = resolveZoom(scroller);
    const scrollerRect = scroller.getBoundingClientRect();
    const scrollMargin =
      (editableRect.top -
        (scrollerRect.top + (scroller.clientTop || 0) * scrollerZoom)) /
        scrollerZoom +
      scroller.scrollTop;
    const viewportHeight =
      scroller.clientHeight > 0
        ? scroller.clientHeight
        : scrollerRect.height > 0
          ? scrollerRect.height / scrollerZoom
          : (win?.innerHeight || 900) / scrollerZoom;

    return {
      currentScrollTop: scroller.scrollTop,
      scrollMargin: Number.isFinite(scrollMargin) ? scrollMargin : 0,
      scrollScale: zoom / scrollerZoom,
      viewportHeight,
    };
  }

  if (!win) return null;
  const scrollMargin = editableRect.top + win.scrollY;
  const viewportHeight =
    win.innerHeight || doc.documentElement.clientHeight || 900;

  return {
    currentScrollTop: win.scrollY,
    scrollMargin: Number.isFinite(scrollMargin) ? scrollMargin : 0,
    scrollScale: zoom,
    viewportHeight,
  };
};

export const readRawScrollOffset = (
  editable: HTMLElement,
  scroller: HTMLElement | null
): number =>
  scroller
    ? scroller.scrollTop
    : (editable.ownerDocument.defaultView?.scrollY ?? 0);

export const writePagedScrollOffset = (
  editable: HTMLElement,
  scroller: HTMLElement | null,
  nextScrollTop: number
): number => {
  const clamped = Math.max(0, nextScrollTop);

  if (scroller) {
    scroller.scrollTop = clamped;

    return scroller.scrollTop;
  }

  const win = editable.ownerDocument.defaultView;

  if (win) {
    win.scrollTo({ behavior: 'instant' as ScrollBehavior, top: clamped });

    return win.scrollY;
  }

  return 0;
};
