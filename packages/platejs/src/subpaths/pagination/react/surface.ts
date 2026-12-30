import React, {
  type CSSProperties,
  type ReactElement,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';

import { getPluginStore, hasPlugin } from '../../../core';
import {
  formatPaginationPrintCss,
  type PageFlowSource,
  type PageInsertionBudget,
  type PageLayoutSnapshot,
  resolveSectionPageMetrics,
} from '../../../pagination';
import { resolveFlowSource } from '../../../pagination/flow-source';
import type { PagedFlowIndex } from '../../../pagination/footnote-host';
import {
  buildInitialPageLayoutSnapshot,
  findVisiblePageRange,
  totalPagesHeight,
} from '../../../pagination/layout-adapter';
import { useOptionalEditor } from '../../../react/context';
import { clearEditablePaginationAttrs } from './dom-helpers';
import { attachPaginationController } from './layout-controller';
import { PaginationLayoutContext } from './pagination-layout.internal';
import {
  PaginationContext,
  publishHostLayoutState,
  sameLayoutIntrospector,
  samePageLayoutSnapshot,
} from './stores';
import { attachPaginationPrintStyle } from './stylesheets';
import {
  useChromeBandInsets,
  useFitContainerLayout,
  useMountedEditableHost,
  usePaginationSurfaceSettings,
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
  printPageRule = true,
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
  const hasTableRef = useRef(false);
  const hasChromeChildrenRef = useRef(false);
  const measuredHeightsRef = useRef<Map<string, number>>(new Map());
  const blockMarginsRef = useRef<Map<string, BlockMargins>>(new Map());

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
      nextIntro: InternalLayoutIntrospector | null = null
    ) => {
      publishHostLayoutState(host, next, nextIntro);
      if (editor && hasPlugin(editor, 'toc')) {
        const toc = getPluginStore(editor, 'toc');
        if (toc.get('layoutIntrospector') !== nextIntro) {
          toc.set({ layoutIntrospector: nextIntro });
        }
      }
      setSnapshot((p) => (samePageLayoutSnapshot(p, next) ? p : next));
      setIntrospector((p) =>
        sameLayoutIntrospector(p, nextIntro) ? p : nextIntro
      );
    },
    [editor]
  );

  const { internalHostRef: effectiveHostRef, mountedHost } =
    useMountedEditableHost({
      breakMarginSigRef,
      editableRef,
      editor,
      indexByKeyRef,
      publish,
      sliceStateRef,
      surfaceRef,
    });

  const pageCount = snapshot?.pageCount ?? 1;
  const pages = useMemo(() => snapshot?.pages ?? [], [snapshot?.pages]);
  const visiblePages = useMemo(() => {
    const range = findVisiblePageRange(
      pages,
      scrollWindow.scrollTop,
      scrollWindow.viewportHeight,
      PAGE_OVERLAY_OVERSCAN
    );
    return range.endIndex < range.startIndex
      ? []
      : pages.slice(range.startIndex, range.endIndex + 1);
  }, [pages, scrollWindow.scrollTop, scrollWindow.viewportHeight]);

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

  useIsomorphicLayoutEffect(() => {
    const editable = mountedHost;
    if (!editable) return undefined;
    if (!enabled) {
      clearEditablePaginationAttrs(editable);
      sliceStateRef.current = null;
      hasTableRef.current = false;
      hasChromeChildrenRef.current = false;
      breakMarginSigRef.current.clear();
      indexByKeyRef.current.clear();
      measuredHeightsRef.current.clear();
      blockMarginsRef.current.clear();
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
      publish,
      renderFootnotesRef,
      scrollWindowRef,
      setScrollWindow,
      settings,
      sliceStateRef,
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
    settings,
  ]);

  const printCss = useMemo(
    () => (enabled && printPageRule ? formatPaginationPrintCss(settings) : ''),
    [enabled, printPageRule, settings]
  );
  useIsomorphicLayoutEffect(() => {
    if (!printCss) return undefined;
    const ownerDoc =
      mountedHost?.ownerDocument ?? surfaceRef.current?.ownerDocument ?? null;
    return attachPaginationPrintStyle(ownerDoc, printCss);
  }, [mountedHost, printCss]);

  const totalHeight = totalPagesHeight(pages, metrics);
  const surfaceWidth = useMemo(
    () => pages.reduce((m, p) => Math.max(m, p.width), metrics.pageWidth),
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
        overflowAnchor: 'none',
        overflowX: fitToContainer ? 'clip' : 'auto',
        position: 'relative',
        width: '100%',
        ...style,
      }
    : { display: 'contents', ...style };

  const commonOverlay = {
    enabled,
    introspector,
    pageCount,
    settings,
    surfaceWidth,
    totalHeight,
    visiblePages,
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
    React.createElement(PageSurfacesOverlay, { ...commonOverlay, renderPage }),
    children,
    React.createElement(PageBreaksOverlay, {
      ...commonOverlay,
      breaksRef,
      effectivePageGap,
      printPageTops,
      renderFooter,
      renderFootnotes,
      renderHeader,
    })
  );

  const bodyElement = React.createElement(FitContainerShell, {
    ...fitLayout,
    fitToContainer,
    shellElement,
  });
  return React.createElement(
    PaginationLayoutContext.Provider,
    { value: contextValue },
    React.createElement(
      PaginationContext.Provider,
      { value: contextValue },
      bodyElement
    )
  );
}
