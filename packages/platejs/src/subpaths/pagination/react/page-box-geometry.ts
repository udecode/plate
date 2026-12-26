import {
  clipsCssAxes,
  createViewportRect,
  getFlatTreeParentElement,
  isCssContainingBlock,
  isHTMLElementNode,
} from '../../../dom/geometry';
import type { PageLayoutSnapshot } from '../../../pagination';
import { findPageRangeInBounds } from '../../../pagination/page-geometry';
import type { ViewportRect } from '../../../react/primitives';
import type { PageBox, PageBoxMargins } from './types';

const DIRECT_SCAN_PAGE_LIMIT = 6;
const VISIBLE_SEARCH_OVERSCAN = 2;

export type PageBoxSyncReason =
  | 'init'
  | 'layout'
  | 'mutation'
  | 'resize'
  | 'scroll'
  | 'transition';

type CachedOverflowClip = Readonly<{
  axes: Readonly<{ x: boolean; y: boolean }>;
  el: HTMLElement;
  explicitlyCollapsed: boolean;
}>;

type CachedEditablePadding = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;

export type CachedHostClassification = Readonly<{
  clipAncestors: readonly CachedOverflowClip[];
  editablePadding: CachedEditablePadding;
  surfacesContainer: HTMLElement | null;
  trap: HTMLElement | null;
}>;

type SinglePageGeometry = Readonly<{
  pageIndex: number;
  pageRect: ViewportRect;
  pageSurface: HTMLElement | null;
  scaleX: number;
  scaleY: number;
}>;

export type HostFrameCache = Readonly<{
  classification: CachedHostClassification;
  clipRect: ViewportRect | null;
  containerDomRect: DOMRect | null;
  editableDomRect: DOMRect;
  layout: PageLayoutSnapshot | null;
  surfaceWidth: number;
  totalHeight: number;
  trapDomRect: DOMRect | null;
}>;

export type PageBoxSubscriber = {
  fallbackPageIndex: number;
  lastBox: PageBox | null;
  notify: (next: PageBox | null) => void;
  pageIndex: number | 'visible';
};

const normalizePageBoxScale = (raw: number): number =>
  Number.isFinite(raw) && raw > 0.01 ? Math.round(raw * 10_000) / 10_000 : 1;

const isSameViewportRect = (
  a: ViewportRect | null | undefined,
  b: ViewportRect | null | undefined
): boolean => {
  const left = a ?? null;
  const right = b ?? null;
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.left === right.left &&
      left.top === right.top &&
      left.width === right.width &&
      left.height === right.height)
  );
};

const isSamePageBoxMargins = (a: PageBoxMargins, b: PageBoxMargins): boolean =>
  a === b ||
  (a.top === b.top &&
    a.right === b.right &&
    a.bottom === b.bottom &&
    a.left === b.left);

export const isSamePageBox = (a: PageBox | null, b: PageBox | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.mode === b.mode &&
    a.pageIndex === b.pageIndex &&
    a.effectiveScale === b.effectiveScale &&
    a.scaleX === b.scaleX &&
    a.scaleY === b.scaleY &&
    a.trapped === b.trapped &&
    isSamePageBoxMargins(a.margins, b.margins) &&
    isSameViewportRect(a.pageRect, b.pageRect) &&
    isSameViewportRect(a.contentRect, b.contentRect) &&
    isSameViewportRect(a.clipRect, b.clipRect) &&
    isSameViewportRect(a.visiblePageRect, b.visiblePageRect) &&
    isSameViewportRect(a.visibleContentRect, b.visibleContentRect));

const createPageBoxMargins = (
  pageRect: ViewportRect,
  contentRect: ViewportRect
): PageBoxMargins =>
  Object.freeze({
    bottom: Math.max(0, pageRect.bottom - contentRect.bottom),
    left: Math.max(0, contentRect.left - pageRect.left),
    right: Math.max(0, pageRect.right - contentRect.right),
    top: Math.max(0, contentRect.top - pageRect.top),
  });

const intersectViewportRect = (
  a: ViewportRect,
  b: ViewportRect | null
): ViewportRect | null => {
  if (!b) return a;

  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right);
  const bottom = Math.min(a.bottom, b.bottom);

  if (right - left <= 0 || bottom - top <= 0) return null;

  return createViewportRect(left, top, right, bottom);
};

const isFixedContainingBlock = (
  element: HTMLElement,
  computed: CSSStyleDeclaration | undefined
): boolean =>
  isCssContainingBlock(computed) || isCssContainingBlock(element.style);

const findPageSurfacesContainer = (
  editable: HTMLElement
): HTMLElement | null => {
  const shell = editable.closest<HTMLElement>(
    '[data-editor-pagination-shell="true"]'
  );
  return (
    shell?.querySelector<HTMLElement>(
      ':scope > [data-editor-page-surfaces="true"]'
    ) ?? null
  );
};

const findPageSurface = (
  surfacesContainer: HTMLElement | null,
  pageIndex: number
): HTMLElement | null =>
  surfacesContainer?.querySelector<HTMLElement>(
    `:scope > [data-editor-page-surface="true"][data-editor-page-index="${pageIndex}"]`
  ) ?? null;

export const classifyPageBoxHost = (
  editable: HTMLElement
): CachedHostClassification => {
  const doc = editable.ownerDocument;
  const view = doc.defaultView;
  let trap: HTMLElement | null = null;
  const clipAncestors: CachedOverflowClip[] = [];

  for (
    let parent = getFlatTreeParentElement(editable);
    parent && parent !== doc.body && parent !== doc.documentElement;
    parent = getFlatTreeParentElement(parent)
  ) {
    if (!isHTMLElementNode(parent, view)) continue;
    const computed = view?.getComputedStyle?.(parent);

    if (isFixedContainingBlock(parent, computed)) {
      trap = parent;
    }

    const { x, y } = clipsCssAxes(computed, parent);

    if (x || y) {
      const explicitlyCollapsed =
        computed?.display === 'none' ||
        parent.style.width === '0px' ||
        parent.style.height === '0px';

      clipAncestors.push({
        axes: { x, y },
        el: parent,
        explicitlyCollapsed,
      });
    }
  }

  const editableComputed = view?.getComputedStyle?.(editable);
  const editablePadding: CachedEditablePadding = {
    bottom: Number.parseFloat(editableComputed?.paddingBottom || '0') || 0,
    left: Number.parseFloat(editableComputed?.paddingLeft || '0') || 0,
    right: Number.parseFloat(editableComputed?.paddingRight || '0') || 0,
    top: Number.parseFloat(editableComputed?.paddingTop || '0') || 0,
  };

  return {
    clipAncestors,
    editablePadding,
    surfacesContainer: findPageSurfacesContainer(editable),
    trap,
  };
};

export const measureClipRectFromCache = (
  classification: CachedHostClassification,
  doc: Document
): ViewportRect | null => {
  const view = doc.defaultView;
  const viewportWidth =
    doc.documentElement.clientWidth || view?.innerWidth || 0;
  const viewportHeight =
    doc.documentElement.clientHeight || view?.innerHeight || 0;

  let left = viewportWidth > 0 ? 0 : Number.NEGATIVE_INFINITY;
  let top = viewportHeight > 0 ? 0 : Number.NEGATIVE_INFINITY;
  let right = viewportWidth > 0 ? viewportWidth : Number.POSITIVE_INFINITY;
  let bottom = viewportHeight > 0 ? viewportHeight : Number.POSITIVE_INFINITY;
  let hasBounds = viewportWidth > 0 && viewportHeight > 0;

  for (const clip of classification.clipAncestors) {
    if (!clip.el.isConnected) continue;

    const rect = clip.el.getBoundingClientRect();

    // Skip unmeasured 0x0 wrapper elements in non-layout DOM test environments.
    if (rect.width <= 0 && rect.height <= 0 && !clip.explicitlyCollapsed) {
      continue;
    }

    if (clip.axes.x) {
      left = Math.max(left, rect.left);
      right = Math.min(right, rect.right);
      hasBounds = true;
    }
    if (clip.axes.y) {
      top = Math.max(top, rect.top);
      bottom = Math.min(bottom, rect.bottom);
      hasBounds = true;
    }
  }

  if (
    !hasBounds ||
    !Number.isFinite(left) ||
    !Number.isFinite(top) ||
    !Number.isFinite(right) ||
    !Number.isFinite(bottom)
  ) {
    return null;
  }

  if (right - left <= 0 || bottom - top <= 0) {
    return createViewportRect(left, top, left, top);
  }

  return createViewportRect(left, top, right, bottom);
};

const measurePagedSheetGeometry = (
  frame: HostFrameCache,
  editable: HTMLElement,
  pageIndex: number
): SinglePageGeometry | null => {
  const { containerDomRect, editableDomRect, layout } = frame;
  if (!layout) return null;

  const page = layout.pages[pageIndex];
  if (!page) return null;

  const pageSurface = findPageSurface(
    frame.classification.surfacesContainer,
    pageIndex
  );
  const surfaceDomRect = pageSurface?.getBoundingClientRect();

  if (surfaceDomRect && surfaceDomRect.width > 0 && surfaceDomRect.height > 0) {
    const pageRect = createViewportRect(
      surfaceDomRect.left,
      surfaceDomRect.top,
      surfaceDomRect.right,
      surfaceDomRect.bottom
    );

    return {
      pageIndex,
      pageRect,
      pageSurface,
      scaleX:
        page.width > 0 ? normalizePageBoxScale(pageRect.width / page.width) : 1,
      scaleY:
        page.height > 0
          ? normalizePageBoxScale(pageRect.height / page.height)
          : 1,
    };
  }

  if (
    containerDomRect &&
    containerDomRect.width > 0 &&
    containerDomRect.height > 0
  ) {
    const surfaceWidth = frame.surfaceWidth || page.width;
    const totalHeight = frame.totalHeight || page.height;
    const scaleX =
      surfaceWidth > 0
        ? normalizePageBoxScale(containerDomRect.width / surfaceWidth)
        : 1;
    const scaleY =
      totalHeight > 0
        ? normalizePageBoxScale(containerDomRect.height / totalHeight)
        : scaleX;
    const pageLeft =
      containerDomRect.left + ((surfaceWidth - page.width) / 2) * scaleX;
    const pageTop = containerDomRect.top + page.top * scaleY;

    return {
      pageIndex,
      pageRect: createViewportRect(
        pageLeft,
        pageTop,
        pageLeft + page.width * scaleX,
        pageTop + page.height * scaleY
      ),
      pageSurface,
      scaleX,
      scaleY,
    };
  }

  if (editableDomRect.width <= 0 || editableDomRect.height <= 0) {
    return null;
  }

  const scaleX =
    page.width > 0
      ? normalizePageBoxScale(editableDomRect.width / page.width)
      : 1;
  const scaleY =
    editable.offsetHeight > 0
      ? normalizePageBoxScale(editableDomRect.height / editable.offsetHeight)
      : frame.totalHeight > 0
        ? normalizePageBoxScale(editableDomRect.height / frame.totalHeight)
        : scaleX;
  const pageTop = editableDomRect.top + page.top * scaleY;

  return {
    pageIndex,
    pageRect: createViewportRect(
      editableDomRect.left,
      pageTop,
      editableDomRect.left + page.width * scaleX,
      pageTop + page.height * scaleY
    ),
    pageSurface,
    scaleX,
    scaleY,
  };
};

const collectVisibleCandidateIndices = (
  frame: HostFrameCache,
  fallbackPageIndex: number
): readonly number[] => {
  const { clipRect, containerDomRect, layout, totalHeight } = frame;
  if (!layout || layout.pages.length === 0) return [];

  const count = layout.pages.length;
  if (count <= DIRECT_SCAN_PAGE_LIMIT) {
    return Array.from({ length: count }, (_, idx) => idx);
  }

  if (!clipRect) {
    return [Math.max(0, Math.min(fallbackPageIndex, count - 1))];
  }

  let originTop: number | null = null;
  let rawScaleY: number | null = null;

  if (
    containerDomRect &&
    containerDomRect.width > 0 &&
    containerDomRect.height > 0 &&
    totalHeight > 0
  ) {
    originTop = containerDomRect.top;
    rawScaleY = containerDomRect.height / totalHeight;
  } else if (
    frame.editableDomRect.width > 0 &&
    frame.editableDomRect.height > 0 &&
    totalHeight > 0
  ) {
    originTop = frame.editableDomRect.top;
    rawScaleY = frame.editableDomRect.height / totalHeight;
  }

  if (
    originTop !== null &&
    rawScaleY !== null &&
    Number.isFinite(rawScaleY) &&
    rawScaleY > 0.001
  ) {
    const startY = (clipRect.top - originTop) / rawScaleY;
    const endY = (clipRect.bottom - originTop) / rawScaleY;
    const range = findPageRangeInBounds(
      layout.pages,
      startY,
      endY,
      VISIBLE_SEARCH_OVERSCAN
    );
    const indices: number[] = [];
    for (let idx = range.startIndex; idx <= range.endIndex; idx += 1) {
      indices.push(idx);
    }
    return indices;
  }

  const { surfacesContainer } = frame.classification;
  if (surfacesContainer) {
    const mounted = surfacesContainer.querySelectorAll<HTMLElement>(
      ':scope > [data-editor-page-surface="true"]'
    );
    const indices: number[] = [];
    for (const el of mounted) {
      const parsed = Number.parseInt(
        el.getAttribute('data-editor-page-index') ?? '',
        10
      );
      if (Number.isInteger(parsed) && parsed >= 0 && parsed < count) {
        indices.push(parsed);
      }
    }
    if (indices.length > 0) return indices;
  }

  return [Math.max(0, Math.min(fallbackPageIndex, count - 1))];
};

export const computeBoxForSubscriber = (
  frame: HostFrameCache,
  editable: HTMLElement,
  sub: PageBoxSubscriber
): Readonly<{ box: PageBox | null; pageSurface: HTMLElement | null }> => {
  const { classification, clipRect, layout } = frame;
  const trapped = classification.trap !== null;
  const trackVisible = sub.pageIndex === 'visible';
  const targetPageIndex =
    sub.pageIndex === 'visible' ? sub.fallbackPageIndex : sub.pageIndex;

  if (layout && layout.pages.length > 0) {
    let chosen: SinglePageGeometry | null = null;

    if (trackVisible) {
      const candidates = collectVisibleCandidateIndices(
        frame,
        sub.fallbackPageIndex
      );
      let bestOverlap = 0;

      for (const idx of candidates) {
        const candidate = measurePagedSheetGeometry(frame, editable, idx);
        if (!candidate) continue;

        if (!clipRect) {
          if (idx === sub.fallbackPageIndex || chosen === null) {
            chosen = candidate;
            if (idx === sub.fallbackPageIndex) break;
          }
          continue;
        }

        const overlap =
          Math.min(candidate.pageRect.bottom, clipRect.bottom) -
          Math.max(candidate.pageRect.top, clipRect.top);

        if (
          overlap > bestOverlap + 0.5 ||
          (overlap > 0 &&
            Math.abs(overlap - bestOverlap) <= 0.5 &&
            idx === sub.fallbackPageIndex)
        ) {
          bestOverlap = overlap;
          chosen = candidate;
        }
      }

      if (!chosen) {
        const safeFallback = Math.max(
          0,
          Math.min(sub.fallbackPageIndex, layout.pages.length - 1)
        );
        chosen = measurePagedSheetGeometry(frame, editable, safeFallback);
      }
    } else {
      chosen = measurePagedSheetGeometry(frame, editable, targetPageIndex);
    }

    if (!chosen) {
      return { box: null, pageSurface: null };
    }

    const page = layout.pages[chosen.pageIndex];
    if (!page) {
      return { box: null, pageSurface: null };
    }

    const { pageRect, scaleX, scaleY } = chosen;
    const effectiveScale =
      page.width > 0
        ? normalizePageBoxScale(pageRect.width / page.width)
        : scaleY;
    const contentLeft = pageRect.left + page.contentRect.left * scaleX;
    const contentTop = pageRect.top + page.contentRect.top * scaleY;
    const contentRect = createViewportRect(
      contentLeft,
      contentTop,
      contentLeft + page.contentRect.width * scaleX,
      contentTop + page.contentRect.height * scaleY
    );

    return {
      box: Object.freeze({
        clipRect,
        contentRect,
        effectiveScale,
        margins: createPageBoxMargins(pageRect, contentRect),
        mode: 'paged' as const,
        pageIndex: chosen.pageIndex,
        pageRect,
        scaleX,
        scaleY,
        trapped,
        visibleContentRect: intersectViewportRect(contentRect, clipRect),
        visiblePageRect: intersectViewportRect(pageRect, clipRect),
      }),
      pageSurface: chosen.pageSurface,
    };
  }

  if (!trackVisible && targetPageIndex !== 0) {
    return { box: null, pageSurface: null };
  }

  const { editableDomRect, trapDomRect } = frame;
  if (editableDomRect.width <= 0 || editableDomRect.height <= 0) {
    return { box: null, pageSurface: null };
  }

  const { trap } = classification;
  const scaleX =
    editable.offsetWidth > 0
      ? normalizePageBoxScale(editableDomRect.width / editable.offsetWidth)
      : trap && trap.offsetWidth > 0 && trapDomRect
        ? normalizePageBoxScale(trapDomRect.width / trap.offsetWidth)
        : 1;
  const scaleY =
    editable.offsetHeight > 0
      ? normalizePageBoxScale(editableDomRect.height / editable.offsetHeight)
      : trap && trap.offsetHeight > 0 && trapDomRect
        ? normalizePageBoxScale(trapDomRect.height / trap.offsetHeight)
        : 1;

  const pageRect = createViewportRect(
    editableDomRect.left,
    editableDomRect.top,
    editableDomRect.right,
    editableDomRect.bottom
  );
  const { editablePadding } = classification;
  const contentLeft = pageRect.left + editablePadding.left * scaleX;
  const contentTop = pageRect.top + editablePadding.top * scaleY;
  const contentRight = Math.max(
    contentLeft,
    pageRect.right - editablePadding.right * scaleX
  );
  const contentBottom = Math.max(
    contentTop,
    pageRect.bottom - editablePadding.bottom * scaleY
  );
  const contentRect = createViewportRect(
    contentLeft,
    contentTop,
    contentRight,
    contentBottom
  );

  return {
    box: Object.freeze({
      clipRect,
      contentRect,
      effectiveScale: scaleX,
      margins: createPageBoxMargins(pageRect, contentRect),
      mode: 'pageless' as const,
      pageIndex: 0,
      pageRect,
      scaleX,
      scaleY,
      trapped,
      visibleContentRect: intersectViewportRect(contentRect, clipRect),
      visiblePageRect: intersectViewportRect(pageRect, clipRect),
    }),
    pageSurface: null,
  };
};
