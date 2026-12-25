import {
  type CSSProperties,
  type RefObject,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import type { ElementNode, NodeKey } from '../../../core';
import { nodeKey } from '../../../core';
import type {
  PageBlockLocation,
  PageLayoutSnapshot,
  PageRunningMarkerPolicy,
} from '../../../pagination';
import {
  usePaginationBlockLocation,
  usePaginationLayoutIntrospector,
  usePaginationLayoutSnapshot,
  useResolvedPaginationEditableRef,
} from '../../../react/pagination-layout.internal';
import { useOptionalEditor } from '../../../react/primitives';
import { observePaginationElementResize } from './resize-pool';
import {
  ALL_REF_WATCHERS,
  getHostLayoutStore,
  HOST_LAYOUT_STORES,
  PaginationContentNestingContext,
  PaginationContext,
  type RefWatcher,
  TableRowPageBreakContext,
} from './stores';
import {
  GET_NULL,
  GET_ZERO,
  NOOP,
  NOOP_SUBSCRIBE,
  type PaginationZoomState,
  type ReactLayoutIntrospector,
  useIsomorphicLayoutEffect,
  type UsePaginationZoomOptions,
  type UseVisiblePageNumberOptions,
} from './types';

/** Resolves the active editable element ref from explicit input, pagination, or editor context. */
export function useResolvedEditableRef(
  editableRef?: RefObject<HTMLElement | null>
): RefObject<HTMLElement | null> | undefined {
  return useResolvedPaginationEditableRef(editableRef);
}

/** Returns whether the component renders inside a PaginationContent container. */
export function useIsInsidePagination(): boolean {
  return useContext(PaginationContentNestingContext);
}

/** Subscribes to the latest computed pagination layout snapshot. */
export function usePageLayout(
  editableRef?: RefObject<HTMLElement | null>
): PageLayoutSnapshot | null {
  return usePaginationLayoutSnapshot<PageLayoutSnapshot>(editableRef);
}

/** Subscribes to the layout introspector for querying block page locations. */
export function useLayoutIntrospector(
  editableRef?: RefObject<HTMLElement | null>
): ReactLayoutIntrospector | null {
  return usePaginationLayoutIntrospector<ReactLayoutIntrospector>(editableRef);
}

/** Returns the paginated page index and slice location of a block key. */
export function usePageOfBlock(
  key?: NodeKey | string | null,
  editableRef?: RefObject<HTMLElement | null>
): PageBlockLocation | null {
  return usePaginationBlockLocation(key, editableRef);
}

/** Resolves the running header or footer marker text for a given page index. */
export function useRunningMarker(
  pageIndex?: number,
  kind?: string,
  policyOrOptions?:
    | PageRunningMarkerPolicy
    | Readonly<{
        editableRef?: RefObject<HTMLElement | null>;
        policy?: PageRunningMarkerPolicy;
      }>
): string | null {
  const ctx = useContext(PaginationContext);
  const editableRef =
    typeof policyOrOptions === 'object' && policyOrOptions !== null
      ? policyOrOptions.editableRef
      : undefined;
  const policy: PageRunningMarkerPolicy =
    typeof policyOrOptions === 'string'
      ? policyOrOptions
      : (policyOrOptions?.policy ?? 'last');
  const targetRef = useResolvedEditableRef(editableRef);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!kind || pageIndex === undefined || !targetRef) return NOOP;
      const watcher: RefWatcher = {
        kind: 'marker',
        listener: onStoreChange,
        ref: targetRef,
      };
      ALL_REF_WATCHERS.add(watcher);
      const host = targetRef.current;
      const store = host ? getHostLayoutStore(host) : null;
      store?.markerListeners.add(onStoreChange);

      return () => {
        ALL_REF_WATCHERS.delete(watcher);
        store?.markerListeners.delete(onStoreChange);
      };
    },
    [kind, pageIndex, targetRef]
  );

  const getSnapshot = useCallback((): string | null => {
    if (!kind || pageIndex === undefined) return null;
    const host = targetRef?.current;
    const intro = host
      ? (HOST_LAYOUT_STORES.get(host)?.introspector ?? null)
      : editableRef
        ? null
        : (ctx?.introspector ?? null);
    return intro ? intro.getRunningMarker(pageIndex, kind, policy) : null;
  }, [ctx?.introspector, editableRef, kind, pageIndex, policy, targetRef]);

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}

/** Returns the page break offset applied to a table row element during pagination. */
export function useTableRowPageBreak(element?: ElementNode): number {
  const store = useContext(TableRowPageBreakContext);
  const editor = useOptionalEditor();
  const rawKey = store && editor && element ? nodeKey(editor, element) : null;
  const key = rawKey !== null && rawKey !== undefined ? String(rawKey) : '';

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      store && key ? store.subscribe(key, onStoreChange) : NOOP_SUBSCRIBE(),
    [key, store]
  );

  const getSnapshot = useCallback(
    () => (store && key ? store.get(key) : 0),
    [key, store]
  );

  return useSyncExternalStore(subscribe, getSnapshot, GET_ZERO);
}

/** Manages zoom level, fit-to-container scaling, and viewport refs for paged views. */
export function usePaginationZoom(
  options?: UsePaginationZoomOptions
): PaginationZoomState {
  const ctx = useContext(PaginationContext);
  const layout = usePageLayout(options?.editableRef);
  const internalCanvasRef = useRef<HTMLDivElement | null>(null);
  const internalContentRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = options?.canvasRef ?? internalCanvasRef;
  const contentRef = options?.contentRef ?? internalContentRef;
  const minZoom = options?.minZoom ?? 0.5;
  const maxZoom = Math.max(minZoom, options?.maxZoom ?? 2);
  const fitGutter = options?.fitHorizontalGutter ?? 16;
  const fitToContainer = options?.fitToContainer ?? true;
  const [uncontrolledZoom, setUncontrolledZoom] = useState(() => {
    const def = options?.defaultZoom ?? 1;
    return Number.isFinite(def) ? Math.min(maxZoom, Math.max(minZoom, def)) : 1;
  });
  const [size, setSize] = useState({ height: 0, width: 0 });
  const rawZoom = options?.zoom ?? uncontrolledZoom;
  const zoom = Number.isFinite(rawZoom)
    ? Math.min(maxZoom, Math.max(minZoom, rawZoom))
    : 1;
  const onZoomChange = options?.onZoomChange;

  const isPaged = layout !== null || ctx?.enabled === true;
  const pageWidth =
    layout?.pages.reduce((max, item) => Math.max(max, item.width), 0) ||
    ctx?.metrics.pageWidth ||
    816;

  useIsomorphicLayoutEffect(() => {
    const canvas = canvasRef.current;
    const content = contentRef.current;
    if (!canvas && !content) return undefined;

    const update = () => {
      const nextWidth = canvas?.clientWidth ?? 0;
      const nextHeight = content?.offsetHeight ?? 0;
      setSize((prev) =>
        prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { height: nextHeight, width: nextWidth }
      );
    };

    if (typeof ResizeObserver === 'undefined') {
      update();
      return undefined;
    }

    const stopResize = observePaginationElementResize(
      [canvas, content],
      update
    );
    update();
    return stopResize;
  }, [canvasRef, contentRef, isPaged, layout?.pageCount, pageWidth]);

  const minEffectiveZoom = 0.2;
  const fitZoom =
    isPaged &&
    fitToContainer &&
    size.width > 0 &&
    size.width < pageWidth + fitGutter
      ? Math.min(
          1,
          Math.max(
            minEffectiveZoom,
            (size.width - fitGutter) / Math.max(1, pageWidth)
          )
        )
      : 1;
  const effectiveZoom = isPaged
    ? Math.min(maxZoom, Math.max(minEffectiveZoom, fitZoom * zoom))
    : 1;
  const isZoomed = isPaged && Math.abs(effectiveZoom - 1) > 1e-4;

  const setZoom = useCallback(
    (next: number | ((prev: number) => number)) => {
      const resolved = typeof next === 'function' ? next(zoom) : next;
      const clamped = Math.min(maxZoom, Math.max(minZoom, resolved));
      if (options?.zoom === undefined) {
        setUncontrolledZoom(clamped);
      }
      onZoomChange?.(clamped);
    },
    [maxZoom, minZoom, onZoomChange, options?.zoom, zoom]
  );

  const { contentStyle, sizerStyle } = useMemo(() => {
    if (!isZoomed) {
      return {
        contentStyle: undefined as CSSProperties | undefined,
        sizerStyle: undefined as CSSProperties | undefined,
      };
    }
    const minW =
      fitZoom < 1
        ? pageWidth + Math.floor(fitGutter / effectiveZoom)
        : pageWidth + 48;
    const unscaledWidth =
      size.width > 0
        ? Math.max(
            zoom <= 1 ? pageWidth : minW,
            Math.floor((size.width - (zoom <= 1 ? 0.5 : 0)) / effectiveZoom)
          )
        : pageWidth;
    const rawScaled = unscaledWidth * effectiveZoom;
    const scaledWidth =
      size.width > 0 && zoom <= 1 && rawScaled <= size.width + 1
        ? Math.min(size.width, Math.floor(rawScaled))
        : Math.ceil(rawScaled);
    const scaledHeight =
      size.height > 0 ? Math.ceil(size.height * effectiveZoom) : 0;

    return {
      contentStyle: {
        left: 0,
        position: 'absolute' as const,
        top: 0,
        transform: `scale(${effectiveZoom})`,
        transformOrigin: 'top left',
        width: `${unscaledWidth}px`,
      },
      sizerStyle: {
        height: scaledHeight > 0 ? `${scaledHeight}px` : undefined,
        width: `max(100%, ${scaledWidth}px)`,
      },
    };
  }, [
    effectiveZoom,
    fitGutter,
    fitZoom,
    isZoomed,
    pageWidth,
    size.height,
    size.width,
    zoom,
  ]);

  return {
    canvasRef,
    contentRef,
    contentStyle,
    effectiveZoom,
    fitZoom,
    setZoom,
    sizerStyle,
    zoom,
  };
}

/** Returns the 1-based page number currently visible in the pagination viewport. */
export function useVisiblePageNumber(
  options?: UseVisiblePageNumberOptions
): number | null {
  const ctx = useContext(PaginationContext);
  if (options?.enabled === false) return null;
  return ctx ? ctx.visiblePageNumber : null;
}
