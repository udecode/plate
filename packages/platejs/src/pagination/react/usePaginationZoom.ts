'use client';

import type React from 'react';
import { useCallback, useRef, useState } from 'react';

import type { PageSettingsSource } from '..';
import { useEditor, useIsomorphicLayoutEffect } from '../../react/core';
import { usePageBox } from './PageOverlay';
import { PaginationPlugin, usePageLayout } from './PaginationPlugin';

const DEFAULT_MIN_ZOOM = 0.5;
const DEFAULT_MAX_ZOOM = 2;
const DEFAULT_FIT_HORIZONTAL_GUTTER = 16;
const PAGED_HORIZONTAL_PADDING = 64;
const MIN_EFFECTIVE_ZOOM = 0.2;
const DEFAULT_PAGE_WIDTH = 816;
const SCROLLBAR_HYSTERESIS_MAX_PX = 24;
const ZOOM_EPSILON = 1e-4;

type SharedResizePool = {
  listeners: Map<Element, Set<() => void>>;
  observer: ResizeObserver;
};

const sharedResizePools = new WeakMap<
  typeof ResizeObserver,
  SharedResizePool
>();

const resolveResizeObserverCtor = (
  element: Element
): typeof ResizeObserver | null => {
  const view =
    element.ownerDocument?.defaultView ??
    (typeof window === 'undefined' ? null : window);
  const ctor =
    view && 'ResizeObserver' in view
      ? view.ResizeObserver
      : typeof globalThis.ResizeObserver === 'function'
        ? globalThis.ResizeObserver
        : null;

  return typeof ctor === 'function' ? ctor : null;
};

const observeElementResize = (
  targets: ReadonlyArray<Element | null | undefined>,
  listener: () => void
): (() => void) => {
  const cleanups: Array<() => void> = [];

  for (const element of targets) {
    if (!element) continue;
    const ResizeObserverCtor = resolveResizeObserverCtor(element);

    if (!ResizeObserverCtor) continue;

    let pool = sharedResizePools.get(ResizeObserverCtor);

    if (!pool) {
      const listeners = new Map<Element, Set<() => void>>();
      const observer = new ResizeObserverCtor((entries) => {
        const toInvoke = new Set<() => void>();

        for (const entry of entries) {
          const set = listeners.get(entry.target);

          if (!set) continue;
          for (const cb of set) toInvoke.add(cb);
        }

        for (const cb of toInvoke) cb();
      });

      pool = { listeners, observer };
      sharedResizePools.set(ResizeObserverCtor, pool);
    }

    let set = pool.listeners.get(element);

    if (!set) {
      set = new Set();
      pool.listeners.set(element, set);
      pool.observer.observe(element);
    }
    set.add(listener);

    const activePool = pool;
    let active = true;

    cleanups.push(() => {
      if (!active) return;
      active = false;
      const currentSet = activePool.listeners.get(element);

      if (!currentSet) return;
      currentSet.delete(listener);

      if (currentSet.size === 0) {
        activePool.listeners.delete(element);
        activePool.observer.unobserve(element);

        if (
          activePool.listeners.size === 0 &&
          sharedResizePools.get(ResizeObserverCtor) === activePool
        ) {
          activePool.observer.disconnect();
          sharedResizePools.delete(ResizeObserverCtor);
        }
      }
    });
  }

  return () => {
    for (const cleanup of cleanups) cleanup();
  };
};

/** Options for `usePaginationZoom`. */
export type UsePaginationZoomOptions = Readonly<{
  /** Optional ref to the scrollable canvas container. Created internally when omitted. */
  canvasRef?: React.RefObject<HTMLDivElement | null>;
  /** Optional ref to the scaled page-content wrapper. Created internally when omitted. */
  contentRef?: React.RefObject<HTMLDivElement | null>;
  /** Initial user zoom factor for uncontrolled usage. Defaults to `1`. */
  defaultZoom?: number;
  /** Target editable ref; defaults to the primary mounted `<EditorContent />` of the enclosing `<EditorRoot>`. */
  editableRef?: React.RefObject<HTMLElement | null>;
  /** Horizontal gutter (px) reserved when shrinking pages to fit narrow canvases. Defaults to `16`. */
  fitHorizontalGutter?: number;
  /** Automatically shrink pages to fit containers narrower than the page width. Defaults to `true`. */
  fitToContainer?: boolean;
  /** Maximum user zoom factor. Defaults to `2`. */
  maxZoom?: number;
  /** Minimum user zoom factor. Defaults to `0.5`. */
  minZoom?: number;
  /** Called when `setZoom` updates the clamped user zoom factor. */
  onZoomChange?: (zoom: number) => void;
  /** Controlled user zoom factor. Omit for uncontrolled zoom state. */
  zoom?: number;
}>;

/** Live responsive zoom layout and controls for a paginated Plate surface. */
export type PaginationZoomState = Readonly<{
  /** Ref to attach to the scrollable canvas container measuring available width. */
  canvasRef: React.RefObject<HTMLDivElement | null>;
  /** Ref to attach to the scaled page-content wrapper measuring unscaled height. */
  contentRef: React.RefObject<HTMLDivElement | null>;
  /** Inline CSS styles applying scale transform and layout width when zoomed; `undefined` at 100% or in pageless mode. */
  contentStyle: React.CSSProperties | undefined;
  /** Effective CSS scale applied to the paged surface (`fitZoom * zoom`, or `1` in pageless mode). */
  effectiveZoom: number;
  /** Container-fit scale factor (`<= 1`) applied on narrow viewports before user `zoom`. */
  fitZoom: number;
  /** Update the user zoom factor (clamped to `[minZoom, maxZoom]`). */
  setZoom: (zoom: number | ((prev: number) => number)) => void;
  /** Inline CSS styles reserving scaled scroll dimensions when zoomed; `undefined` otherwise. */
  sizerStyle: React.CSSProperties | undefined;
  /** Current clamped user zoom factor (`[minZoom, maxZoom]`). */
  zoom: number;
}>;

/** Options for `useVisiblePageNumber`. */
export type UseVisiblePageNumberOptions = Readonly<{
  /** Target editable ref; defaults to the primary mounted `<EditorContent />` of the enclosing `<EditorRoot>`. */
  editableRef?: React.RefObject<HTMLElement | null>;
  /** Suspend observers and return `null` when `false`. Defaults to `true`. */
  enabled?: boolean;
}>;

const resolveFallbackPageWidth = (
  source: PageSettingsSource | null
): number => {
  if (!source || typeof source !== 'object' || !('preset' in source)) {
    return DEFAULT_PAGE_WIDTH;
  }

  const rawW = source.size
    ? source.size.widthPx
    : source.preset === 'a4'
      ? 794
      : DEFAULT_PAGE_WIDTH;
  const rawH = source.size
    ? source.size.heightPx
    : source.preset === 'a4'
      ? 1123
      : 1056;

  const isLandscape =
    source.orientation === 'landscape' ||
    source.sections?.some((section) => section.orientation === 'landscape') ===
      true;

  return isLandscape ? Math.max(rawW, rawH) : Math.min(rawW, rawH);
};

const clampZoom = (value: number, min: number, max: number): number =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : 1;

const resolveZoomBounds = (
  rawMin: number | undefined,
  rawMax: number | undefined
): Readonly<{ max: number; min: number }> => {
  const min =
    typeof rawMin === 'number' && Number.isFinite(rawMin) && rawMin > 0
      ? rawMin
      : DEFAULT_MIN_ZOOM;
  const max =
    typeof rawMax === 'number' && Number.isFinite(rawMax) && rawMax >= min
      ? rawMax
      : Math.max(min, DEFAULT_MAX_ZOOM);

  return { max, min };
};

const resolveZoomGeometry = ({
  canvasWidth,
  contentHeight,
  fitHorizontalGutter,
  fitToContainer,
  isPaged,
  maxZoom,
  minZoom,
  pageWidth,
  rawZoom,
}: Readonly<{
  canvasWidth: number;
  contentHeight: number;
  fitHorizontalGutter: number;
  fitToContainer: boolean;
  isPaged: boolean;
  maxZoom: number;
  minZoom: number;
  pageWidth: number;
  rawZoom: number;
}>) => {
  const userZoom = clampZoom(rawZoom, minZoom, maxZoom);
  const width = pageWidth > 0 ? pageWidth : DEFAULT_PAGE_WIDTH;
  const gutter =
    Number.isFinite(fitHorizontalGutter) && fitHorizontalGutter >= 0
      ? fitHorizontalGutter
      : DEFAULT_FIT_HORIZONTAL_GUTTER;
  const fitZoom =
    isPaged && fitToContainer && canvasWidth > 0 && canvasWidth < width + gutter
      ? Math.min(
          1,
          Math.max(MIN_EFFECTIVE_ZOOM, (canvasWidth - gutter) / width)
        )
      : 1;
  const effectiveZoom = isPaged
    ? Math.min(maxZoom, Math.max(MIN_EFFECTIVE_ZOOM, fitZoom * userZoom))
    : 1;
  const isZoomed = isPaged && Math.abs(effectiveZoom - 1) > ZOOM_EPSILON;

  if (!isZoomed) {
    return {
      contentStyle: undefined,
      effectiveZoom: 1,
      fitZoom,
      isZoomed: false,
      scaledHeight: contentHeight,
      sizerStyle: undefined,
      unscaledWidth: width,
      zoom: userZoom,
    };
  }

  const minWidth =
    fitZoom < 1
      ? width + Math.floor(gutter / effectiveZoom)
      : width + PAGED_HORIZONTAL_PADDING;
  const unscaledWidth =
    canvasWidth > 0
      ? Math.max(
          userZoom <= 1 ? width : minWidth,
          Math.floor((canvasWidth - (userZoom <= 1 ? 0.5 : 0)) / effectiveZoom)
        )
      : width;
  const rawScaled = unscaledWidth * effectiveZoom;
  const scaledWidth =
    canvasWidth > 0 && userZoom <= 1 && rawScaled <= canvasWidth + 1
      ? Math.min(canvasWidth, Math.floor(rawScaled))
      : Math.ceil(rawScaled);
  const scaledHeight =
    contentHeight > 0 ? Math.ceil(contentHeight * effectiveZoom) : 0;

  return {
    contentStyle: {
      left: 0,
      position: 'absolute' as const,
      top: 0,
      transform: `scale(${effectiveZoom})`,
      transformOrigin: 'top left',
      width: `${unscaledWidth}px`,
    },
    effectiveZoom,
    fitZoom,
    isZoomed: true,
    scaledHeight,
    sizerStyle: {
      height: scaledHeight > 0 ? `${scaledHeight}px` : undefined,
      width: `max(100%, ${scaledWidth}px)`,
    },
    unscaledWidth,
    zoom: userZoom,
  };
};

// Hold the narrower scrollbar-adjusted canvas width when widening back by one
// scrollbar track would push scaled page height past viewport height and
// re-trigger the scrollbar in a Fit-zoom oscillation loop.
const resolveStableCanvasWidth = ({
  contentHeight,
  fitHorizontalGutter,
  fitToContainer,
  isPaged,
  maxZoom,
  minZoom,
  nextCanvasWidth,
  pageWidth,
  prevCanvasWidth,
  rawZoom,
  viewportHeight,
}: Readonly<{
  contentHeight: number;
  fitHorizontalGutter: number;
  fitToContainer: boolean;
  isPaged: boolean;
  maxZoom: number;
  minZoom: number;
  nextCanvasWidth: number;
  pageWidth: number;
  prevCanvasWidth: number;
  rawZoom: number;
  viewportHeight: number;
}>): number => {
  if (
    !isPaged ||
    !fitToContainer ||
    prevCanvasWidth <= 0 ||
    nextCanvasWidth <= prevCanvasWidth ||
    nextCanvasWidth - prevCanvasWidth > SCROLLBAR_HYSTERESIS_MAX_PX ||
    contentHeight <= 0 ||
    viewportHeight <= 0
  ) {
    return nextCanvasWidth;
  }

  const current = resolveZoomGeometry({
    canvasWidth: prevCanvasWidth,
    contentHeight,
    fitHorizontalGutter,
    fitToContainer,
    isPaged: true,
    maxZoom,
    minZoom,
    pageWidth,
    rawZoom,
  });

  if (current.scaledHeight > viewportHeight) {
    return nextCanvasWidth;
  }

  const expanded = resolveZoomGeometry({
    canvasWidth: nextCanvasWidth,
    contentHeight,
    fitHorizontalGutter,
    fitToContainer,
    isPaged: true,
    maxZoom,
    minZoom,
    pageWidth,
    rawZoom,
  });

  if (expanded.scaledHeight > viewportHeight) {
    return prevCanvasWidth;
  }

  return nextCanvasWidth;
};

/**
 * Manage responsive container-fit and user-selected zoom scaling for a
 * paginated Plate editor surface, returning measured sizer/content styles and
 * canvas/content refs without scrollbar fit-zoom oscillation.
 */
export function usePaginationZoom(
  options?: UsePaginationZoomOptions
): PaginationZoomState {
  const editor = useEditor();
  const layout = usePageLayout(options?.editableRef);
  const { max: maxZoom, min: minZoom } = resolveZoomBounds(
    options?.minZoom,
    options?.maxZoom
  );
  const fitToContainer = options?.fitToContainer ?? true;
  const fitHorizontalGutter =
    options?.fitHorizontalGutter ?? DEFAULT_FIT_HORIZONTAL_GUTTER;

  const isControlled = options?.zoom !== undefined;
  const [uncontrolledZoom, setUncontrolledZoom] = useState(() =>
    clampZoom(options?.defaultZoom ?? 1, minZoom, maxZoom)
  );
  const rawZoom = isControlled ? options.zoom : uncontrolledZoom;
  const clampedZoom = clampZoom(rawZoom, minZoom, maxZoom);

  const internalCanvasRef = useRef<HTMLDivElement>(null);
  const internalContentRef = useRef<HTMLDivElement>(null);
  const canvasRef = options?.canvasRef ?? internalCanvasRef;
  const contentRef = options?.contentRef ?? internalContentRef;

  const [size, setSize] = useState({ height: 0, width: 0 });
  const zoomRef = useRef(clampedZoom);
  const isControlledRef = useRef(isControlled);
  const onZoomChangeRef = useRef(options?.onZoomChange);

  useIsomorphicLayoutEffect(() => {
    zoomRef.current = clampedZoom;
    isControlledRef.current = isControlled;
    onZoomChangeRef.current = options?.onZoomChange;
  });

  const isPaged = layout !== null;
  const pageWidth =
    layout?.pages.reduce((max, item) => Math.max(max, item.width), 0) ||
    resolveFallbackPageWidth(
      layout?.settings ??
        (() => {
          const portal = editor.plugin(PaginationPlugin);
          return portal.installed ? portal.api.getPage() : null;
        })()
    );

  const geometry = resolveZoomGeometry({
    canvasWidth: size.width,
    contentHeight: size.height,
    fitHorizontalGutter,
    fitToContainer,
    isPaged,
    maxZoom,
    minZoom,
    pageWidth,
    rawZoom: clampedZoom,
  });

  useIsomorphicLayoutEffect(() => {
    const canvas = canvasRef.current;
    const content = contentRef.current;

    if (!canvas) return undefined;

    const update = () => {
      const measuredHeight = content?.offsetHeight ?? 0;
      const measuredWidth = canvas.clientWidth;
      const viewportHeight = canvas.clientHeight;

      setSize((prev) => {
        const stableWidth = resolveStableCanvasWidth({
          contentHeight: measuredHeight,
          fitHorizontalGutter,
          fitToContainer,
          isPaged,
          maxZoom,
          minZoom,
          nextCanvasWidth: measuredWidth,
          pageWidth,
          prevCanvasWidth: prev.width,
          rawZoom: zoomRef.current,
          viewportHeight,
        });

        if (prev.width === stableWidth && prev.height === measuredHeight) {
          return prev;
        }

        return { height: measuredHeight, width: stableWidth };
      });
    };

    const unsubscribe = observeElementResize([canvas, content], update);

    update();

    return unsubscribe;
  }, [
    canvasRef,
    contentRef,
    fitHorizontalGutter,
    fitToContainer,
    geometry.unscaledWidth,
    isPaged,
    layout?.pageCount,
    maxZoom,
    minZoom,
    pageWidth,
  ]);

  const setZoom = useCallback(
    (next: number | ((prev: number) => number)) => {
      const candidate =
        typeof next === 'function' ? next(zoomRef.current) : next;
      const resolved = clampZoom(candidate, minZoom, maxZoom);

      if (resolved === zoomRef.current) return;

      if (!isControlledRef.current) {
        zoomRef.current = resolved;
        setUncontrolledZoom(resolved);
      }
      onZoomChangeRef.current?.(resolved);
    },
    [maxZoom, minZoom]
  );

  return {
    canvasRef,
    contentRef,
    contentStyle: geometry.contentStyle,
    effectiveZoom: geometry.effectiveZoom,
    fitZoom: geometry.fitZoom,
    setZoom,
    sizerStyle: geometry.sizerStyle,
    zoom: geometry.zoom,
  };
}

/**
 * Subscribe to the 1-based page number currently occupying the largest visible
 * overlap in the enclosing scroll viewport, backed by live
 * `usePageBox({ pageIndex: 'visible' })`.
 *
 * Returns `null` when pagination is disabled, unmounted, or `enabled` is `false`.
 */
export function useVisiblePageNumber(
  options?: UseVisiblePageNumberOptions
): number | null {
  const enabled = options?.enabled ?? true;
  const layout = usePageLayout(options?.editableRef);
  const pageCount = layout?.pageCount ?? 0;
  const active = enabled && pageCount > 0;
  const box = usePageBox({
    editableRef: options?.editableRef,
    enabled: active,
    pageIndex: 'visible',
  });

  if (!active) return null;

  return Math.min(pageCount, Math.max(1, (box?.pageIndex ?? 0) + 1));
}
