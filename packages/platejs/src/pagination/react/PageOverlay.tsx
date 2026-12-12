'use client';

import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type { PageLayoutSnapshot } from '..';
import {
  useEditor,
  useEditorEditableElement,
  useEditorSelector,
  type ViewportRect,
} from '../../react/core';
import {
  usePageLayout,
  usePageOfBlock,
  useResolvedEditableRef,
} from './PaginationPlugin';

const FIXED_CONTAIN_RE = /\b(?:content|layout|paint|strict)\b/;
const FIXED_WILL_CHANGE_RE =
  /\b(?:backdrop-filter|filter|perspective|transform)\b/;
const OVERFLOW_CLIP_RE = /\b(?:auto|clip|hidden|scroll)\b/;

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

/** Options for `usePageBox`. */
export type UsePageBoxOptions = Readonly<{
  /** Target editable ref; defaults to the primary mounted `<EditorContent />` of the enclosing `<EditorRoot>`. */
  editableRef?: React.RefObject<HTMLElement | null>;
  /** Suspend observers and return `null` when `false`. Defaults to `true`. */
  enabled?: boolean;
  /**
   * Which page to measure: a zero-based page number pins that page, `'active'`
   * (default) tracks the active selection page (falling back to `0`), and
   * `'visible'` tracks the page with the largest visible overlap in the
   * enclosing scroll area.
   */
  pageIndex?: number | 'active' | 'visible';
}>;

/** Which measured box a `PageOverlay` aligns and bounds itself to. */
export type PageOverlayAnchor =
  | 'content'
  | 'page'
  | 'visible-content'
  | 'visible-page';

/** Props for `PageOverlay`. */
export type PageOverlayProps = Readonly<{
  /** Which box the overlay frame tracks. Defaults to `'visible-content'`. */
  anchor?: PageOverlayAnchor;
  /** Overlay content or render function receiving the live `PageBox`. */
  children: React.ReactNode | ((box: PageBox) => React.ReactNode);
  className?: string;
  /** Optional `data-slot` attribute override. Defaults to `'page-overlay'`. */
  dataSlot?: string;
  /** Target editable ref; defaults to the primary mounted `<EditorContent />` of the enclosing `<EditorRoot>`. */
  editableRef?: React.RefObject<HTMLElement | null>;
  /** Suspend measurement and render nothing when `false`. Defaults to `true`. */
  enabled?: boolean;
  /**
   * Which page to anchor to: a zero-based page number pins that page,
   * `'active'` (default) tracks the active selection page (falling back to `0`),
   * and `'visible'` tracks the page with the largest visible overlap in the
   * enclosing scroll area.
   */
  pageIndex?: number | 'active' | 'visible';
  style?: React.CSSProperties;
}> &
  Readonly<Record<`data-${string}`, string | undefined>>;

type PageBoxMeasurement = Readonly<{
  box: PageBox | null;
  portalTarget: Element | DocumentFragment | null;
}>;

const EMPTY_MEASUREMENT: PageBoxMeasurement = {
  box: null,
  portalTarget: null,
};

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

const resolveConnectedEditable = (
  primary: HTMLElement | null,
  fallback: HTMLElement | null
): HTMLElement | null => {
  if (primary?.isConnected) return primary;
  if (fallback?.isConnected) return fallback;

  return primary ?? fallback;
};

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

const isFixedContainingBlock = (element: HTMLElement): boolean => {
  const view = element.ownerDocument.defaultView;
  const computed = view?.getComputedStyle?.(element);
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

const findOutermostFixedTrap = (
  element: HTMLElement | null
): HTMLElement | null => {
  if (!element) return null;

  const doc = element.ownerDocument;
  let trap: HTMLElement | null = null;

  for (
    let parent = element.parentElement;
    parent && parent !== doc.body && parent !== doc.documentElement;
    parent = parent.parentElement
  ) {
    if (isFixedContainingBlock(parent)) {
      trap = parent;
    }
  }

  return trap;
};

const resolvePortalTarget = (
  element: HTMLElement
): Element | DocumentFragment | null => {
  const doc = element.ownerDocument;
  const view = doc.defaultView;
  const root = element.getRootNode();

  if (view && root instanceof view.ShadowRoot) {
    return root;
  }

  return doc.body ?? null;
};

const getOverflowClipAxes = (
  element: HTMLElement
): Readonly<{ x: boolean; y: boolean }> => {
  const computed =
    element.ownerDocument.defaultView?.getComputedStyle?.(element);
  const overflow = computed?.overflow || element.style.overflow;
  const overflowX = computed?.overflowX || element.style.overflowX || overflow;
  const overflowY = computed?.overflowY || element.style.overflowY || overflow;

  return {
    x: Boolean(overflowX && OVERFLOW_CLIP_RE.test(overflowX)),
    y: Boolean(overflowY && OVERFLOW_CLIP_RE.test(overflowY)),
  };
};

const measureClipRect = (
  startElement: HTMLElement,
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

  for (
    let parent = startElement.parentElement;
    parent && parent !== doc.body && parent !== doc.documentElement;
    parent = parent.parentElement
  ) {
    const axes = getOverflowClipAxes(parent);

    if (!axes.x && !axes.y) continue;

    const rect = parent.getBoundingClientRect();
    const computed = view?.getComputedStyle?.(parent);
    const explicitlyCollapsed =
      computed?.display === 'none' ||
      parent.style.width === '0px' ||
      parent.style.height === '0px';

    // Skip unmeasured 0x0 wrapper elements in non-layout DOM test environments.
    if (rect.width <= 0 && rect.height <= 0 && !explicitlyCollapsed) {
      continue;
    }

    if (axes.x) {
      left = Math.max(left, rect.left);
      right = Math.min(right, rect.right);
      hasBounds = true;
    }
    if (axes.y) {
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
  editable: HTMLElement,
  pageIndex: number,
  knownContainer?: HTMLElement | null
): Readonly<{
  pageSurface: HTMLElement | null;
  surfacesContainer: HTMLElement | null;
}> => {
  const surfacesContainer =
    knownContainer === undefined
      ? findPageSurfacesContainer(editable)
      : knownContainer;
  const pageSurface =
    surfacesContainer?.querySelector<HTMLElement>(
      `:scope > [data-editor-page-surface="true"][data-editor-page-index="${pageIndex}"]`
    ) ?? null;

  return { pageSurface, surfacesContainer };
};

type SinglePageGeometry = Readonly<{
  pageIndex: number;
  pageRect: ViewportRect;
  pageSurface: HTMLElement | null;
  scaleX: number;
  scaleY: number;
}>;

const measurePagedSheetGeometry = ({
  editable,
  layout,
  pageIndex,
  surfacesContainer,
}: Readonly<{
  editable: HTMLElement;
  layout: PageLayoutSnapshot;
  pageIndex: number;
  surfacesContainer: HTMLElement | null;
}>): SinglePageGeometry | null => {
  const page = layout.pages[pageIndex];

  if (!page) return null;

  const { pageSurface } = findPageSurface(
    editable,
    pageIndex,
    surfacesContainer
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

  const containerDomRect = surfacesContainer?.getBoundingClientRect();

  if (
    containerDomRect &&
    containerDomRect.width > 0 &&
    containerDomRect.height > 0
  ) {
    const surfaceWidth = layout.pages.reduce(
      (max, item) => Math.max(max, item.width),
      page.width
    );
    const lastPage = layout.pages.at(-1);
    const totalHeight = lastPage ? lastPage.top + lastPage.height : page.height;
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

  const editableDomRect = editable.getBoundingClientRect();

  if (editableDomRect.width <= 0 || editableDomRect.height <= 0) {
    return null;
  }

  const scaleX =
    page.width > 0 ? normalizeScale(editableDomRect.width / page.width) : 1;
  const scaleY =
    editable.offsetHeight > 0
      ? normalizeScale(editableDomRect.height / editable.offsetHeight)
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

const measurePageBox = ({
  editable,
  fallbackPageIndex,
  layout,
  pageIndex,
  trackVisible,
  trap,
}: Readonly<{
  editable: HTMLElement;
  fallbackPageIndex: number;
  layout: PageLayoutSnapshot | null;
  pageIndex: number;
  trackVisible: boolean;
  trap: HTMLElement | null;
}>): Readonly<{
  box: PageBox | null;
  pageSurface: HTMLElement | null;
  surfacesContainer: HTMLElement | null;
}> => {
  const doc = editable.ownerDocument;
  const view = doc.defaultView;
  const trapped = trap !== null;

  if (layout && layout.pages.length > 0) {
    const clipRect = measureClipRect(editable, doc);
    const surfacesContainer = findPageSurfacesContainer(editable);
    let chosen: SinglePageGeometry | null = null;

    if (trackVisible) {
      let bestOverlap = 0;

      for (let idx = 0; idx < layout.pages.length; idx += 1) {
        const candidate = measurePagedSheetGeometry({
          editable,
          layout,
          pageIndex: idx,
          surfacesContainer,
        });

        if (!candidate) continue;

        if (!clipRect) {
          if (idx === fallbackPageIndex || chosen === null) {
            chosen = candidate;
            if (idx === fallbackPageIndex) break;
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
            idx === fallbackPageIndex)
        ) {
          bestOverlap = overlap;
          chosen = candidate;
        }
      }

      if (!chosen) {
        const safeFallback = Math.max(
          0,
          Math.min(fallbackPageIndex, layout.pages.length - 1)
        );

        chosen = measurePagedSheetGeometry({
          editable,
          layout,
          pageIndex: safeFallback,
          surfacesContainer,
        });
      }
    } else {
      chosen = measurePagedSheetGeometry({
        editable,
        layout,
        pageIndex,
        surfacesContainer,
      });
    }

    if (!chosen) {
      return { box: null, pageSurface: null, surfacesContainer };
    }

    const page = layout.pages[chosen.pageIndex];

    if (!page) {
      return { box: null, pageSurface: null, surfacesContainer };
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
      surfacesContainer,
    };
  }

  if (!trackVisible && pageIndex !== 0) {
    return { box: null, pageSurface: null, surfacesContainer: null };
  }

  const editableDomRect = editable.getBoundingClientRect();

  if (editableDomRect.width <= 0 || editableDomRect.height <= 0) {
    return { box: null, pageSurface: null, surfacesContainer: null };
  }

  const trapDomRect = trap ? trap.getBoundingClientRect() : null;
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
  const computed = view?.getComputedStyle?.(editable);
  const padLeft =
    (Number.parseFloat(computed?.paddingLeft || '0') || 0) * scaleX;
  const padRight =
    (Number.parseFloat(computed?.paddingRight || '0') || 0) * scaleX;
  const padTop = (Number.parseFloat(computed?.paddingTop || '0') || 0) * scaleY;
  const padBottom =
    (Number.parseFloat(computed?.paddingBottom || '0') || 0) * scaleY;

  const contentLeft = pageRect.left + padLeft;
  const contentTop = pageRect.top + padTop;
  const contentRight = Math.max(contentLeft, pageRect.right - padRight);
  const contentBottom = Math.max(contentTop, pageRect.bottom - padBottom);
  const contentRect = createViewportRect(
    contentLeft,
    contentTop,
    contentRight,
    contentBottom
  );
  const clipRect = measureClipRect(editable, doc);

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
    surfacesContainer: null,
  };
};

const usePageBoxMeasurement = (
  options?: UsePageBoxOptions
): PageBoxMeasurement => {
  const editor = useEditor();
  const enabled = options?.enabled ?? true;
  const pageTarget = options?.pageIndex ?? 'active';
  const explicitPageIndex =
    typeof pageTarget === 'number' ? pageTarget : undefined;
  const trackVisible = pageTarget === 'visible';
  const resolvedEditableRef = useResolvedEditableRef(options?.editableRef);
  const fallbackEditable = useEditorEditableElement(editor);
  const layout = usePageLayout(resolvedEditableRef);

  const activeBlockKey = useEditorSelector(
    (current) => {
      if (!enabled || explicitPageIndex !== undefined) return null;

      return current.read((state) => {
        const selection = state.selection();
        const topIndex = selection?.focus?.path?.[0];

        if (typeof topIndex !== 'number') return null;

        return state.key([topIndex]) ?? null;
      });
    },
    { dependsOn: 'selection' }
  );
  const activeLocation = usePageOfBlock(
    enabled && explicitPageIndex === undefined ? activeBlockKey : null,
    resolvedEditableRef
  );

  const fallbackPageIndex = activeLocation?.pageIndex ?? 0;
  const targetPageIndex =
    explicitPageIndex !== undefined ? explicitPageIndex : fallbackPageIndex;

  const [measurement, setMeasurement] =
    useState<PageBoxMeasurement>(EMPTY_MEASUREMENT);

  useLayoutEffect(() => {
    const editable = resolveConnectedEditable(
      resolvedEditableRef.current,
      fallbackEditable
    );

    if (!enabled || !editable) {
      setMeasurement((current) =>
        current.box === null && current.portalTarget === null
          ? current
          : EMPTY_MEASUREMENT
      );

      return undefined;
    }

    const doc = editable.ownerDocument;
    const view = doc.defaultView;
    let resizeObserver: ResizeObserver | null = null;
    let mutationObserver: MutationObserver | null = null;
    let observedEditable: HTMLElement | null = null;
    let observedTrap: HTMLElement | null = null;
    let observedSurface: HTMLElement | null = null;
    let observedSurfacesContainer: HTMLElement | null = null;

    const disconnectObservers = () => {
      resizeObserver?.disconnect();
      resizeObserver = null;
      mutationObserver?.disconnect();
      mutationObserver = null;
      observedEditable = null;
      observedTrap = null;
      observedSurface = null;
      observedSurfacesContainer = null;
    };

    const attachObservers = (
      currentEditable: HTMLElement,
      trap: HTMLElement | null,
      pageSurface: HTMLElement | null,
      surfacesContainer: HTMLElement | null
    ) => {
      if (
        (resizeObserver || typeof ResizeObserver !== 'function') &&
        (mutationObserver || typeof MutationObserver !== 'function') &&
        observedEditable === currentEditable &&
        observedTrap === trap &&
        observedSurface === pageSurface &&
        observedSurfacesContainer === surfacesContainer
      ) {
        return;
      }

      disconnectObservers();
      observedEditable = currentEditable;
      observedTrap = trap;
      observedSurface = pageSurface;
      observedSurfacesContainer = surfacesContainer;

      if (typeof ResizeObserver === 'function') {
        const targets = new Set<HTMLElement>([currentEditable]);

        if (currentEditable.parentElement) {
          targets.add(currentEditable.parentElement);
        }
        if (pageSurface) targets.add(pageSurface);
        if (surfacesContainer) targets.add(surfacesContainer);
        if (trap) {
          targets.add(trap);
          if (trap.parentElement) targets.add(trap.parentElement);
        }

        for (
          let parent = currentEditable.parentElement;
          parent && parent !== doc.body && parent !== doc.documentElement;
          parent = parent.parentElement
        ) {
          const axes = getOverflowClipAxes(parent);

          if (axes.x || axes.y) {
            targets.add(parent);
          }
        }

        resizeObserver = new ResizeObserver(sync);
        for (const target of targets) {
          resizeObserver.observe(target);
        }
      }

      if (typeof MutationObserver === 'function') {
        mutationObserver = new MutationObserver(sync);

        for (
          let parent = currentEditable.parentElement;
          parent && parent !== doc.body && parent !== doc.documentElement;
          parent = parent.parentElement
        ) {
          mutationObserver.observe(parent, {
            attributeFilter: [
              'class',
              'data-editor-zoom',
              'data-page-zoom',
              'style',
            ],
            attributes: true,
          });
        }

        if (surfacesContainer) {
          mutationObserver.observe(surfacesContainer, { childList: true });
        }
      }
    };

    function sync() {
      const currentEditable = resolveConnectedEditable(
        resolvedEditableRef.current,
        fallbackEditable
      );

      if (!currentEditable) {
        setMeasurement((current) =>
          current.box === null && current.portalTarget === null
            ? current
            : EMPTY_MEASUREMENT
        );

        return;
      }

      const trap = findOutermostFixedTrap(currentEditable);
      const {
        box: nextBox,
        pageSurface,
        surfacesContainer,
      } = measurePageBox({
        editable: currentEditable,
        fallbackPageIndex,
        layout,
        pageIndex: targetPageIndex,
        trackVisible,
        trap,
      });

      attachObservers(currentEditable, trap, pageSurface, surfacesContainer);

      const nextPortalTarget =
        nextBox && trap ? resolvePortalTarget(currentEditable) : null;

      setMeasurement((current) =>
        current.portalTarget === nextPortalTarget &&
        isSamePageBox(current.box, nextBox)
          ? current
          : { box: nextBox, portalTarget: nextPortalTarget }
      );
    }

    sync();

    view?.addEventListener('resize', sync);
    view?.addEventListener('scroll', sync, { capture: true, passive: true });

    return () => {
      disconnectObservers();
      view?.removeEventListener('resize', sync);
      view?.removeEventListener('scroll', sync, true);
    };
  }, [
    enabled,
    fallbackEditable,
    fallbackPageIndex,
    layout,
    resolvedEditableRef,
    targetPageIndex,
    trackVisible,
  ]);

  return measurement;
};

/**
 * Subscribe reactively to the rendered viewport `PageBox` (sheet rect, inner
 * content-box rect, visible clipped rects, and effective zoom scale) of the
 * active or requested page. Works in both paged and pageless mode, updating on
 * pagination layout commits, container resizes, ancestor CSS zoom transforms,
 * scroll, and selection page changes.
 */
export function usePageBox(options?: UsePageBoxOptions): PageBox | null {
  return usePageBoxMeasurement(options).box;
}

const selectAnchorRect = (
  box: PageBox,
  anchor: PageOverlayAnchor
): ViewportRect | null => {
  switch (anchor) {
    case 'content': {
      return box.contentRect;
    }
    case 'page': {
      return box.pageRect;
    }
    case 'visible-page': {
      return box.visiblePageRect;
    }
    default: {
      return box.visibleContentRect;
    }
  }
};

/**
 * Zoom-invariant overlay slot anchored to a page's rendered content box or
 * sheet box. Portals automatically to `ShadowRoot` or `ownerDocument.body`
 * whenever an ancestor creates a `position: fixed` containing-block trap (such
 * as `transform: scale(effectiveZoom)`), keeping children at unscaled 1:1 CSS
 * pixels and bounded strictly within the chosen page box. Renders inline when
 * no fixed-containing-block trap exists so multi-editor scopes stay intact.
 */
export function PageOverlay({
  anchor = 'visible-content',
  children,
  className,
  dataSlot = 'page-overlay',
  editableRef,
  enabled = true,
  pageIndex,
  style,
  ...dataProps
}: PageOverlayProps): React.ReactNode {
  const { box, portalTarget } = usePageBoxMeasurement({
    editableRef,
    enabled,
    pageIndex,
  });
  const overlayRef = useRef<HTMLDivElement>(null);
  const mountParentRef = useRef<HTMLElement | null>(null);
  const [selfPortalTarget, setSelfPortalTarget] = useState<
    Element | DocumentFragment | null
  >(null);

  useLayoutEffect(() => {
    if (!enabled || !box || portalTarget) return undefined;

    const node = overlayRef.current;
    const mountParent = mountParentRef.current?.isConnected
      ? mountParentRef.current
      : (node?.parentElement ?? null);

    if (!mountParent) return undefined;
    if (!selfPortalTarget && node?.parentElement) {
      mountParentRef.current = node.parentElement;
    }

    const checkSelfTrap = () => {
      const origin = mountParentRef.current?.isConnected
        ? mountParentRef.current
        : mountParent;
      const trap = isFixedContainingBlock(origin)
        ? origin
        : findOutermostFixedTrap(origin);
      const next = trap ? resolvePortalTarget(origin) : null;

      setSelfPortalTarget((current) => (current === next ? current : next));
    };

    checkSelfTrap();

    const mutationObserver =
      typeof MutationObserver === 'function'
        ? new MutationObserver(checkSelfTrap)
        : null;

    if (mutationObserver) {
      const doc = mountParent.ownerDocument;

      for (
        let parent: HTMLElement | null = mountParent;
        parent && parent !== doc.body && parent !== doc.documentElement;
        parent = parent.parentElement
      ) {
        mutationObserver.observe(parent, {
          attributeFilter: ['class', 'style'],
          attributes: true,
        });
      }
    }

    return () => {
      mutationObserver?.disconnect();
    };
  }, [box, enabled, portalTarget, selfPortalTarget]);

  if (!enabled || !box) return null;

  const rect = selectAnchorRect(box, anchor);

  if (!rect || rect.width <= 0 || rect.height <= 0) return null;

  const activePortalTarget = portalTarget ?? selfPortalTarget;
  const content = typeof children === 'function' ? children(box) : children;

  if (content === null || content === undefined || content === false) {
    return null;
  }

  const overlay = (
    <div
      {...dataProps}
      className={className}
      data-page-overlay-anchor={anchor}
      data-page-overlay-index={String(box.pageIndex)}
      data-page-overlay-mode={box.mode}
      data-page-overlay-portaled={activePortalTarget ? 'true' : undefined}
      data-slot={dataSlot}
      ref={overlayRef}
      style={{
        ...style,
        height: rect.height,
        left: rect.left,
        pointerEvents: style?.pointerEvents ?? 'none',
        position: 'fixed',
        top: rect.top,
        width: rect.width,
      }}
    >
      {content}
    </div>
  );

  return activePortalTarget
    ? createPortal(overlay, activePortalTarget)
    : overlay;
}
