import React, {
  type CSSProperties,
  type ReactElement,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';

import type { PagedFlowIndex } from '../../../features/footnote';
import {
  type PageFlowSource,
  type PageInsertionBudget,
  type PageLayoutSnapshot,
  resolveSectionPageMetrics,
} from '../../../pagination';
import { resolveFlowSource } from '../../../pagination/flow-source';
import {
  buildInitialPageLayoutSnapshot,
  findVisiblePageRange,
  totalPagesHeight,
} from '../../../pagination/page-geometry';
import { PaginationViewportBridgeContext } from '../../../react/pagination-bridge';
import { PaginationLayoutContext } from '../../../react/pagination-layout.internal';
import { useOptionalEditor } from '../../../react/primitives';
import { clearEditablePaginationAttrs } from './dom-helpers';
import { attachPaginationController } from './layout-controller';
import {
  createRowBreakStore,
  PaginationContext,
  publishHostLayoutState,
  sameLayoutIntrospector,
  samePageLayoutSnapshot,
  TableRowPageBreakContext,
} from './stores';
import {
  useChromeBandInsets,
  useFitContainerLayout,
  useMountedEditableHost,
  usePaginationSurfaceSettings,
  useVirtualizedPaginationBridge,
} from './surface-hooks';
import {
  FitContainerShell,
  PageBreaksOverlay,
  PageSurfacesOverlay,
} from './surface-overlays';
import {
  type BlockMargins,
  type ComputedPaginationModel,
  type InternalLayoutIntrospector,
  type NormalizedFlowSnapshot,
  PAGE_OVERLAY_OVERSCAN,
  type PageSliceState,
  type PaginationSurfaceProps,
  type PendingPagedScrollTo,
  type ScrollWindowMetrics,
  useIsomorphicLayoutEffect,
} from './types';

/** Renders the paged document surface, page frames, and margin overlays. */
export function PaginationSurface({
  budget,
  children,
  className,
  editableRef,
  enabled: enabledProp,
  fitToContainer = false,
  flow,
  page: pageProp,
  pageGap: pageGapProp,
  renderFooter,
  renderFootnotes,
  renderHeader,
  renderPage,
  style,
  ...props
}: PaginationSurfaceProps): ReactElement {
  const editor = useOptionalEditor();
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const breaksRef = useRef<HTMLDivElement | null>(null);
  const reactId = useId();
  const pagedId = useMemo(
    () => `p-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`,
    [reactId]
  );

  const { enabled, pageGap, settings } = usePaginationSurfaceSettings(
    editor,
    enabledProp,
    pageGapProp,
    pageProp
  );

  const hasChromeBands = Boolean(renderHeader || renderFooter);
  const hasFootnotesRenderer = Boolean(renderFootnotes);
  const flowSnapshot = resolveFlowSource(flow, editor);
  const rowBreakStore = useMemo(() => createRowBreakStore(), []);

  const flowPropRef = useRef<PageFlowSource | PagedFlowIndex | undefined>(flow);
  const flowSnapshotRef = useRef<NormalizedFlowSnapshot | null>(flowSnapshot);
  const budgetRef = useRef<PageInsertionBudget | undefined>(budget);
  const renderFootnotesRef = useRef(renderFootnotes);
  useIsomorphicLayoutEffect(() => {
    flowPropRef.current = flow;
    flowSnapshotRef.current = flowSnapshot;
    budgetRef.current = budget;
    renderFootnotesRef.current = renderFootnotes;
  }, [budget, flow, flowSnapshot, renderFootnotes]);

  const sliceStateRef = useRef<PageSliceState | null>(null);
  const breakMarginSigRef = useRef<Map<string, string>>(new Map());
  const indexByKeyRef = useRef<Map<string, number>>(new Map());
  const hasTableRef = useRef<boolean>(false);
  const hasChromeChildrenRef = useRef<boolean>(false);
  const measuredHeightsRef = useRef<Map<string, number>>(new Map());
  const blockMarginsRef = useRef<Map<string, BlockMargins>>(new Map());
  const pendingScrollToRef = useRef<PendingPagedScrollTo | null>(null);
  const virtualizedSyncRef = useRef<(() => void) | null>(null);
  const virtualConvergenceRef = useRef(0);

  const [scrollWindow, setScrollWindow] = useState<ScrollWindowMetrics>({
    scrollTop: 0,
    viewportHeight: 1200,
  });
  const scrollWindowRef = useRef<ScrollWindowMetrics>(scrollWindow);
  useIsomorphicLayoutEffect(() => {
    scrollWindowRef.current = scrollWindow;
  }, [scrollWindow]);

  const [snapshot, setSnapshot] = useState<PageLayoutSnapshot | null>(() =>
    enabled ? buildInitialPageLayoutSnapshot(1, settings, pageGap) : null
  );
  const [introspector, setIntrospector] =
    useState<InternalLayoutIntrospector | null>(null);

  const publish = useCallback(
    (
      host: HTMLElement,
      next: PageLayoutSnapshot | null,
      nextIntrospector: InternalLayoutIntrospector | null = null
    ) => {
      publishHostLayoutState(host, next, nextIntrospector);
      setSnapshot((prev) => (samePageLayoutSnapshot(prev, next) ? prev : next));
      setIntrospector((prev) =>
        sameLayoutIntrospector(prev, nextIntrospector) ? prev : nextIntrospector
      );
    },
    []
  );

  const { internalHostRef: effectiveHostRef, mountedHost } =
    useMountedEditableHost({
      breakMarginSigRef,
      editableRef,
      editor,
      indexByKeyRef,
      publish,
      rowBreakStore,
      sliceStateRef,
      surfaceRef,
    });

  const pageCount = snapshot?.pageCount ?? 1;
  const pages = useMemo(() => snapshot?.pages ?? [], [snapshot?.pages]);

  const visiblePageRange = useMemo(
    () =>
      findVisiblePageRange(
        pages,
        scrollWindow.scrollTop,
        scrollWindow.viewportHeight,
        PAGE_OVERLAY_OVERSCAN
      ),
    [pages, scrollWindow.scrollTop, scrollWindow.viewportHeight]
  );

  const visiblePages = useMemo(
    () =>
      visiblePageRange.endIndex < visiblePageRange.startIndex
        ? []
        : pages.slice(
            visiblePageRange.startIndex,
            visiblePageRange.endIndex + 1
          ),
    [pages, visiblePageRange.endIndex, visiblePageRange.startIndex]
  );

  const chromeInsets = useChromeBandInsets({
    breaksRef,
    editableRef,
    editor,
    enabled,
    hasChromeBands,
    mountedHost,
    settings,
    visiblePages,
  });

  const metrics = useMemo(
    () =>
      resolveSectionPageMetrics(
        settings,
        0,
        pageGap,
        enabled && hasChromeBands ? chromeInsets : undefined
      ),
    [chromeInsets, enabled, hasChromeBands, pageGap, settings]
  );

  const {
    hasVirtualizedChild,
    paginationBridge,
    syncPagedPlanSnapshot,
    virtualizedChildRef,
    virtualizedScrollElement,
  } = useVirtualizedPaginationBridge({
    editableRef,
    editor,
    enabled,
    measuredHeightsRef,
    metrics,
    mountedHost,
    pendingScrollToRef,
    scrollWindow,
    scrollWindowRef,
    setScrollWindow,
    sliceStateRef,
    virtualizedSyncRef,
  });

  // Main imperative pagination controller.
  useIsomorphicLayoutEffect(() => {
    const editable = mountedHost;
    if (!editable) return undefined;

    if (!enabled) {
      clearEditablePaginationAttrs(editable);
      sliceStateRef.current = null;
      hasTableRef.current = false;
      hasChromeChildrenRef.current = false;
      pendingScrollToRef.current = null;
      breakMarginSigRef.current.clear();
      indexByKeyRef.current.clear();
      rowBreakStore.clearAll();
      publish(editable, null, null);
      return undefined;
    }

    return attachPaginationController({
      blockMarginsRef,
      breakMarginSigRef,
      budgetRef,
      editable,
      editor,
      flowPropRef,
      flowSnapshotRef,
      hasChromeChildrenRef,
      hasTableRef,
      indexByKeyRef,
      measuredHeightsRef,
      metrics,
      pagedId,
      pageGap,
      pendingScrollToRef,
      publish,
      renderFootnotesRef,
      rowBreakStore,
      scrollWindowRef,
      setScrollWindow,
      settings,
      sliceStateRef,
      syncPagedPlanSnapshot,
      virtualConvergenceRef,
      virtualizedChildRef,
      virtualizedScrollElement,
      virtualizedSyncRef,
    });
  }, [
    editor,
    enabled,
    flow,
    hasFootnotesRenderer,
    metrics,
    mountedHost,
    pageGap,
    pagedId,
    publish,
    rowBreakStore,
    settings,
    syncPagedPlanSnapshot,
    virtualizedChildRef,
    virtualizedScrollElement,
  ]);

  const totalHeight = totalPagesHeight(pages, metrics);
  const surfaceWidth = useMemo(
    () =>
      pages.reduce(
        (maxWidth, pageItem) => Math.max(maxWidth, pageItem.width),
        metrics.pageWidth
      ),
    [metrics.pageWidth, pages]
  );
  const effectivePageGap = snapshot?.pageGap ?? metrics.pageGap;

  const fitLayout = useFitContainerLayout(
    fitToContainer,
    enabled,
    snapshot,
    surfaceWidth,
    totalHeight,
    pageCount
  );

  const visiblePageNumber = useMemo(() => {
    if (!enabled) return 1;
    const idx = Math.min(
      Math.max(0, pageCount - 1),
      Math.max(
        0,
        Math.floor(
          Math.max(0, scrollWindow.scrollTop) / Math.max(1, metrics.pageStride)
        )
      )
    );
    return introspector?.getDisplayPageNumber(idx) ?? idx + 1;
  }, [
    enabled,
    introspector,
    metrics.pageStride,
    pageCount,
    scrollWindow.scrollTop,
  ]);

  const printPageTops = useMemo(() => {
    const tops: number[] = new Array(pages.length);
    let cursor = 0;
    for (let i = 0; i < pages.length; i += 1) {
      tops[i] = cursor;
      cursor += pages[i]?.contentRect.height ?? 0;
    }
    return tops;
  }, [pages]);

  const hasRenderedFootnotes = Boolean(
    enabled &&
    renderFootnotes &&
    pages.some((p) => p.footnotes && p.footnotes.length > 0)
  );

  const contextValue = useMemo<ComputedPaginationModel>(
    () => ({
      enabled,
      hostRef: effectiveHostRef,
      introspector,
      layout: snapshot,
      metrics,
      settings,
      surfaceRef,
      visiblePageNumber,
    }),
    [
      effectiveHostRef,
      enabled,
      introspector,
      metrics,
      settings,
      snapshot,
      visiblePageNumber,
    ]
  );

  const shellStyle: CSSProperties = enabled
    ? {
        minHeight: totalHeight,
        ...(hasVirtualizedChild ? { overflowAnchor: 'none' as const } : {}),
        overflowX: fitToContainer ? 'clip' : 'auto',
        position: 'relative',
        width: '100%',
        ...style,
      }
    : {
        display: 'contents',
        ...style,
      };

  const shellElement = React.createElement(
    'div',
    {
      ...props,
      className,
      'data-editor-has-footnotes': hasRenderedFootnotes ? 'true' : undefined,
      'data-editor-paged': enabled ? 'true' : undefined,
      'data-editor-pagination-shell': 'true',
      ref: surfaceRef,
      style: shellStyle,
    },
    React.createElement(PageSurfacesOverlay, {
      enabled,
      introspector,
      pageCount,
      renderPage,
      settings,
      surfaceWidth,
      totalHeight,
      visiblePages,
    }),
    React.createElement(
      PaginationViewportBridgeContext.Provider,
      { value: paginationBridge },
      children
    ),
    React.createElement(PageBreaksOverlay, {
      breaksRef,
      effectivePageGap,
      enabled,
      introspector,
      pageCount,
      printPageTops,
      renderFooter,
      renderFootnotes,
      renderHeader,
      settings,
      surfaceWidth,
      totalHeight,
      visiblePages,
    })
  );

  const bodyElement = React.createElement(FitContainerShell, {
    ...fitLayout,
    fitToContainer,
    shellElement,
  });

  return React.createElement(
    TableRowPageBreakContext.Provider,
    { value: rowBreakStore },
    React.createElement(
      PaginationLayoutContext.Provider,
      { value: contextValue },
      React.createElement(
        PaginationContext.Provider,
        { value: contextValue },
        bodyElement
      )
    )
  );
}
