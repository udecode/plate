'use client';

import type React from 'react';
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from 'react';

import type { ViewportRect } from '../../react';
import type { PageLayoutSnapshot } from '../index';
import { usePageLayout } from './layout-store';
import { findPageRangeInBounds } from './viewport-plan';

const FIXED_CONTAIN_RE = /\b(?:content|layout|paint|strict)\b/;
const FIXED_WILL_CHANGE_RE =
  /\b(?:backdrop-filter|filter|perspective|transform)\b/;
const OVERFLOW_CLIP_RE = /\b(?:auto|clip|hidden|scroll)\b/;
const DIRECT_SCAN_PAGE_LIMIT = 6;
const VISIBLE_SEARCH_OVERSCAN = 2;

/** Rendered margin thickness on each side of a page in viewport CSS pixels. */
export type PageBoxMargins = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;

/**
 * Reactive viewport geometry for one page's rendered sheet and content box
 * (or the editable's inner content box in pageless mode).
 */
export type PageBox = Readonly<{
  /** Viewport- and overflow-clipped bounds of the enclosing scroll area. */
  clipRect: ViewportRect | null;
  /** Rendered viewport rect of the page's inner content box (inside margins and header/footer). */
  contentRect: ViewportRect;
  /** ResizeObserver-measured rendered scale factor (`pageRect.width / pageWidthPx` in paged mode, or `scaleX` in pageless mode). */
  effectiveScale: number;
  /** Rendered margin thickness on each side of the page in viewport CSS pixels. */
  margins: PageBoxMargins;
  /** Active layout mode of the measured editor surface. */
  mode: 'paged' | 'pageless';
  /** Zero-based page index (`0` in pageless mode). */
  pageIndex: number;
  /** Rendered viewport rect of the paper sheet (or editable border box in pageless mode). */
  pageRect: ViewportRect;
  /** Effective horizontal rendered scale factor (e.g. `0.61` at 61% fit zoom, `1` unzoomed). */
  scaleX: number;
  /** Effective vertical rendered scale factor. */
  scaleY: number;
  /** Whether an ancestor creates a `position: fixed` containing-block trap (such as `transform: scale(...)`). */
  trapped: boolean;
  /** Intersection of `contentRect` with `clipRect`, or `null` when scrolled out of view. */
  visibleContentRect: ViewportRect | null;
  /** Intersection of `pageRect` with `clipRect`, or `null` when scrolled out of view. */
  visiblePageRect: ViewportRect | null;
}>;

/** Options for Plite's host-keyed `usePageBox(editableRef, options?)` hook. */
export type PliteUsePageBoxOptions = Readonly<{
  /** Suspend observers and return `null` when `false`. Defaults to `true`. */
  enabled?: boolean;
  /** Optional fallback editable element when `editableRef.current` is temporarily disconnected (e.g. tab switch). */
  fallbackEditable?: HTMLElement | null;
  /** Fallback page index used when `pageIndex` is `'visible'` and pages tie or no clip rect exists. Defaults to `0`. */
  fallbackPageIndex?: number;
  /** Zero-based page index, or `'visible'` to track the page with the largest visible overlap. Defaults to `0`. */
  pageIndex?: number | 'visible';
}>;

type SyncReason =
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

type CachedHostClassification = Readonly<{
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

type HostFrameCache = Readonly<{
  classification: CachedHostClassification;
  clipRect: ViewportRect | null;
  containerDomRect: DOMRect | null;
  editableDomRect: DOMRect;
  layout: PageLayoutSnapshot | null;
  surfaceWidth: number;
  totalHeight: number;
  trapDomRect: DOMRect | null;
}>;

type PageBoxSubscriber = {
  fallbackPageIndex: number;
  lastBox: PageBox | null;
  notify: (next: PageBox | null) => void;
  pageIndex: number | 'visible';
};

type HostPageBoxStore = {
  cachedLayoutRef: PageLayoutSnapshot | null;
  cachedSurfaceWidth: number;
  cachedTotalHeight: number;
  classification: CachedHostClassification | null;
  cleanup: () => void;
  editable: HTMLElement;
  layout: PageLayoutSnapshot | null;
  mutationObserver: MutationObserver | null;
  observedMutationTargets: Set<HTMLElement>;
  observedResizeTargets: Set<HTMLElement>;
  observedSurfacesContainer: HTMLElement | null;
  resizeObserver: ResizeObserver | null;
  subscribers: Set<PageBoxSubscriber>;
  sync: (reason: SyncReason) => void;
};

const HOST_PAGE_BOX_STORES = new WeakMap<HTMLElement, HostPageBoxStore>();

const createViewportRect = (
  left: number,
  top: number,
  right: number,
  bottom: number
): ViewportRect =>
  Object.freeze({
    bottom,
    height: bottom - top,
    left,
    right,
    top,
    width: right - left,
    x: left,
    y: top,
  });

const normalizeScale = (raw: number): number =>
  Number.isFinite(raw) && raw > 0.01 ? Math.round(raw * 10_000) / 10_000 : 1;

const isSameViewportRect = (
  a: ViewportRect | null,
  b: ViewportRect | null
): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.left === b.left &&
    a.top === b.top &&
    a.width === b.width &&
    a.height === b.height);

const isSamePageBoxMargins = (a: PageBoxMargins, b: PageBoxMargins): boolean =>
  a === b ||
  (a.top === b.top &&
    a.right === b.right &&
    a.bottom === b.bottom &&
    a.left === b.left);

const isSamePageBox = (a: PageBox | null, b: PageBox | null): boolean =>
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
): boolean => {
  const transform = computed?.transform || element.style.transform;

  if (transform && transform !== 'none') return true;

  const perspective = computed?.perspective || element.style.perspective;

  if (perspective && perspective !== 'none') return true;

  const filter = computed?.filter || element.style.filter;

  if (filter && filter !== 'none') return true;

  const backdropFilter =
    computed?.backdropFilter || element.style.backdropFilter;

  if (backdropFilter && backdropFilter !== 'none') return true;

  const contain = computed?.contain || element.style.contain;

  if (contain && FIXED_CONTAIN_RE.test(contain)) return true;

  const willChange = computed?.willChange || element.style.willChange;

  return Boolean(willChange && FIXED_WILL_CHANGE_RE.test(willChange));
};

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

const classifyHost = (editable: HTMLElement): CachedHostClassification => {
  const doc = editable.ownerDocument;
  const view = doc.defaultView;
  let trap: HTMLElement | null = null;
  const clipAncestors: CachedOverflowClip[] = [];

  for (
    let parent = editable.parentElement;
    parent && parent !== doc.body && parent !== doc.documentElement;
    parent = parent.parentElement
  ) {
    const computed = view?.getComputedStyle?.(parent);

    if (isFixedContainingBlock(parent, computed)) {
      trap = parent;
    }

    const overflow = computed?.overflow || parent.style.overflow;
    const overflowX = computed?.overflowX || parent.style.overflowX || overflow;
    const overflowY = computed?.overflowY || parent.style.overflowY || overflow;
    const x = Boolean(overflowX && OVERFLOW_CLIP_RE.test(overflowX));
    const y = Boolean(overflowY && OVERFLOW_CLIP_RE.test(overflowY));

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

const measureClipRectFromCache = (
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
      scaleX: page.width > 0 ? normalizeScale(pageRect.width / page.width) : 1,
      scaleY:
        page.height > 0 ? normalizeScale(pageRect.height / page.height) : 1,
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
        ? normalizeScale(containerDomRect.width / surfaceWidth)
        : 1;
    const scaleY =
      totalHeight > 0
        ? normalizeScale(containerDomRect.height / totalHeight)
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
    page.width > 0 ? normalizeScale(editableDomRect.width / page.width) : 1;
  const scaleY =
    editable.offsetHeight > 0
      ? normalizeScale(editableDomRect.height / editable.offsetHeight)
      : frame.totalHeight > 0
        ? normalizeScale(editableDomRect.height / frame.totalHeight)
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

  // Use unrounded rawScaleY for projection so page 990+ does not accumulate rounding drift.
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

  // Non-layout DOM fallback: scan only currently mounted windowed page surfaces.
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

const computeBoxForSubscriber = (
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
      page.width > 0 ? normalizeScale(pageRect.width / page.width) : scaleY;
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
      ? normalizeScale(editableDomRect.width / editable.offsetWidth)
      : trap && trap.offsetWidth > 0 && trapDomRect
        ? normalizeScale(trapDomRect.width / trap.offsetWidth)
        : 1;
  const scaleY =
    editable.offsetHeight > 0
      ? normalizeScale(editableDomRect.height / editable.offsetHeight)
      : trap && trap.offsetHeight > 0 && trapDomRect
        ? normalizeScale(trapDomRect.height / trap.offsetHeight)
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

const reconcileResizeTargets = (
  store: HostPageBoxStore,
  desired: ReadonlySet<HTMLElement>
) => {
  const observer = store.resizeObserver;

  if (!observer) return;

  for (const existing of store.observedResizeTargets) {
    if (!desired.has(existing)) {
      observer.unobserve(existing);
      store.observedResizeTargets.delete(existing);
    }
  }

  for (const target of desired) {
    if (!store.observedResizeTargets.has(target)) {
      observer.observe(target);
      store.observedResizeTargets.add(target);
    }
  }
};

const syncMutationTargets = (
  store: HostPageBoxStore,
  surfacesContainer: HTMLElement | null
) => {
  const observer = store.mutationObserver;

  if (!observer) return;

  const doc = store.editable.ownerDocument;
  const nextTargets = new Set<HTMLElement>([store.editable]);

  for (
    let parent = store.editable.parentElement;
    parent && parent !== doc.body && parent !== doc.documentElement;
    parent = parent.parentElement
  ) {
    nextTargets.add(parent);
  }

  let changed = store.observedSurfacesContainer !== surfacesContainer;

  if (!changed && nextTargets.size === store.observedMutationTargets.size) {
    for (const target of nextTargets) {
      if (!store.observedMutationTargets.has(target)) {
        changed = true;
        break;
      }
    }
  } else {
    changed = true;
  }

  if (!changed) return;

  observer.disconnect();
  store.observedMutationTargets.clear();
  store.observedSurfacesContainer = surfacesContainer;

  for (const target of nextTargets) {
    observer.observe(target, {
      attributeFilter: ['class', 'data-editor-zoom', 'data-page-zoom', 'style'],
      attributes: true,
    });
    store.observedMutationTargets.add(target);
  }

  if (surfacesContainer) {
    observer.observe(surfacesContainer, { childList: true });
  }
};

const createHostPageBoxStore = (
  editable: HTMLElement,
  initialLayout: PageLayoutSnapshot | null
): HostPageBoxStore => {
  const doc = editable.ownerDocument;
  const view = doc.defaultView;
  const rootNode = editable.getRootNode();
  const shadowRoot =
    view && rootNode instanceof view.ShadowRoot ? rootNode : null;

  const ResizeObserverConstructor =
    view?.ResizeObserver ??
    (typeof ResizeObserver === 'function' ? ResizeObserver : null);
  const MutationObserverConstructor =
    view?.MutationObserver ??
    (typeof MutationObserver === 'function' ? MutationObserver : null);

  const store: HostPageBoxStore = {
    cachedLayoutRef: null,
    cachedSurfaceWidth: 0,
    cachedTotalHeight: 0,
    classification: null,
    cleanup: () => {},
    editable,
    layout: initialLayout,
    mutationObserver: null,
    observedMutationTargets: new Set(),
    observedResizeTargets: new Set(),
    observedSurfacesContainer: null,
    resizeObserver: null,
    subscribers: new Set(),
    sync: () => {},
  };

  const sync = (reason: SyncReason) => {
    if (!editable.isConnected) {
      for (const sub of store.subscribers) {
        if (sub.lastBox !== null) {
          sub.lastBox = null;
          sub.notify(null);
        }
      }

      return;
    }

    if (reason !== 'scroll' || store.classification === null) {
      store.classification = classifyHost(editable);
      syncMutationTargets(store, store.classification.surfacesContainer);
    }

    const { classification, layout } = store;

    if (layout !== store.cachedLayoutRef) {
      store.cachedLayoutRef = layout;
      let surfaceWidth = 0;
      let totalHeight = 0;

      if (layout && layout.pages.length > 0) {
        const lastPage = layout.pages.at(-1);

        totalHeight = lastPage ? lastPage.top + lastPage.height : 0;
        for (const page of layout.pages) {
          if (page.width > surfaceWidth) surfaceWidth = page.width;
        }
      }

      store.cachedSurfaceWidth = surfaceWidth;
      store.cachedTotalHeight = totalHeight;
    }

    const clipRect = measureClipRectFromCache(classification, doc);
    const containerDomRect =
      classification.surfacesContainer?.getBoundingClientRect() ?? null;
    const editableDomRect = editable.getBoundingClientRect();
    const trapDomRect =
      !layout && classification.trap
        ? classification.trap.getBoundingClientRect()
        : null;

    const frame: HostFrameCache = {
      classification,
      clipRect,
      containerDomRect,
      editableDomRect,
      layout,
      surfaceWidth: store.cachedSurfaceWidth,
      totalHeight: store.cachedTotalHeight,
      trapDomRect,
    };

    const desiredResizeTargets = new Set<HTMLElement>([editable]);

    if (editable.parentElement) {
      desiredResizeTargets.add(editable.parentElement);
    }
    if (classification.surfacesContainer) {
      desiredResizeTargets.add(classification.surfacesContainer);
    }
    if (classification.trap) {
      desiredResizeTargets.add(classification.trap);
      if (classification.trap.parentElement) {
        desiredResizeTargets.add(classification.trap.parentElement);
      }
    }
    for (const clip of classification.clipAncestors) {
      desiredResizeTargets.add(clip.el);
    }

    const tickCache = new Map<
      string,
      Readonly<{ box: PageBox | null; pageSurface: HTMLElement | null }>
    >();

    for (const sub of store.subscribers) {
      const cacheKey =
        sub.pageIndex === 'visible'
          ? `v:${sub.fallbackPageIndex}`
          : `p:${sub.pageIndex}`;
      let result = tickCache.get(cacheKey);

      if (!result) {
        result = computeBoxForSubscriber(frame, editable, sub);
        tickCache.set(cacheKey, result);
      }

      const { box: nextBox, pageSurface } = result;

      if (pageSurface) {
        desiredResizeTargets.add(pageSurface);
      }
      if (!isSamePageBox(sub.lastBox, nextBox)) {
        sub.lastBox = nextBox;
        sub.notify(nextBox);
      }
    }

    reconcileResizeTargets(store, desiredResizeTargets);
  };

  store.sync = sync;

  const onResize = () => sync('resize');
  const onScroll = () => sync('scroll');
  const onMutation = () => sync('mutation');
  const onTransition = () => sync('transition');

  store.resizeObserver = ResizeObserverConstructor
    ? new ResizeObserverConstructor(onResize)
    : null;
  store.mutationObserver = MutationObserverConstructor
    ? new MutationObserverConstructor(onMutation)
    : null;

  view?.addEventListener('resize', onResize, { passive: true });
  view?.addEventListener('scroll', onScroll, { capture: true, passive: true });
  shadowRoot?.addEventListener('scroll', onScroll, {
    capture: true,
    passive: true,
  });
  doc.addEventListener('transitionend', onTransition, {
    capture: true,
    passive: true,
  });
  doc.addEventListener('animationend', onTransition, {
    capture: true,
    passive: true,
  });

  store.cleanup = () => {
    store.resizeObserver?.disconnect();
    store.resizeObserver = null;
    store.observedResizeTargets.clear();
    store.mutationObserver?.disconnect();
    store.mutationObserver = null;
    store.observedMutationTargets.clear();
    store.observedSurfacesContainer = null;
    view?.removeEventListener('resize', onResize);
    view?.removeEventListener('scroll', onScroll, true);
    shadowRoot?.removeEventListener('scroll', onScroll, true);
    doc.removeEventListener('transitionend', onTransition, true);
    doc.removeEventListener('animationend', onTransition, true);
  };

  return store;
};

const acquireHostPageBoxStore = (
  editable: HTMLElement,
  layout: PageLayoutSnapshot | null
): HostPageBoxStore => {
  let store = HOST_PAGE_BOX_STORES.get(editable);

  if (!store) {
    store = createHostPageBoxStore(editable, layout);
    HOST_PAGE_BOX_STORES.set(editable, store);
  } else {
    store.layout = layout;
  }

  return store;
};

const resolveConnectedEditable = (
  primary: HTMLElement | null,
  fallback: HTMLElement | null | undefined
): HTMLElement | null => {
  if (primary?.isConnected) return primary;
  if (fallback?.isConnected) return fallback;

  return primary ?? fallback ?? null;
};

const GET_NULL = () => null;

/**
 * Subscribe reactively to the rendered viewport `PageBox` (sheet rect, inner
 * content-box rect, visible clipped rects, rendered margins, and effective zoom
 * scale) of one editable host. Multiple subscribers on the same host share one
 * `ResizeObserver`, `MutationObserver`, scroll/resize registration, and
 * O(log N) visible-page calculation.
 */
export function usePageBox(
  editableRef: React.RefObject<HTMLElement | null>,
  options?: PliteUsePageBoxOptions
): PageBox | null {
  const enabled = options?.enabled ?? true;
  const pageIndex = options?.pageIndex ?? 0;
  const fallbackEditable = options?.fallbackEditable;
  const fallbackPageIndex = options?.fallbackPageIndex ?? 0;
  const layout = usePageLayout(editableRef);

  const cellRef = useRef<{
    box: PageBox | null;
    listeners: Set<() => void>;
  } | null>(null);

  cellRef.current ??= {
    box: null,
    listeners: new Set(),
  };

  const subscribe = useCallback((listener: () => void) => {
    const cell = cellRef.current;

    if (!cell) return () => {};
    cell.listeners.add(listener);

    return () => {
      cell.listeners.delete(listener);
    };
  }, []);

  const getSnapshot = useCallback(
    () => (enabled ? (cellRef.current?.box ?? null) : null),
    [enabled]
  );

  useLayoutEffect(() => {
    const cell = cellRef.current;

    if (!cell) return undefined;

    const emit = (next: PageBox | null) => {
      if (isSamePageBox(cell.box, next)) return;
      cell.box = next;
      for (const listener of cell.listeners) {
        listener();
      }
    };

    const editable = resolveConnectedEditable(
      editableRef.current,
      fallbackEditable
    );

    if (!enabled || !editable) {
      emit(null);

      return undefined;
    }

    const store = acquireHostPageBoxStore(editable, layout);
    const subscriber: PageBoxSubscriber = {
      fallbackPageIndex,
      lastBox: null,
      notify: emit,
      pageIndex,
    };

    store.subscribers.add(subscriber);
    store.layout = layout;
    store.sync('layout');
    emit(subscriber.lastBox);

    return () => {
      store.subscribers.delete(subscriber);
      if (store.subscribers.size === 0) {
        store.cleanup();
        HOST_PAGE_BOX_STORES.delete(editable);
      }
    };
  }, [
    editableRef,
    enabled,
    fallbackEditable,
    fallbackPageIndex,
    layout,
    pageIndex,
  ]);

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}
