import React, {
  createContext,
  type CSSProperties,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  definePlugin,
  type Descendant,
  type Editor,
  isElementNode,
  type NodeKey,
} from '../../../core';
import {
  DEFAULT_PAGE_GAP,
  DEFAULT_PAGE_SETTINGS,
  type LayoutIntrospector,
  normalizePageMargins,
  type PageBlockLocation,
  type PageFlowSnapshot,
  type PageFlowSource,
  type PageInsertionBudget,
  type PageLayoutPage,
  type PageLayoutSnapshot,
  type PagePlacedFootnote,
  type PageRect,
  type PageRunningMarkerPolicy,
  type PageSectionSettings,
  type PageSettings,
  type PageSettingsSource,
  paginateBlocks,
  type ResolvedPageMetrics,
  resolvePageMetrics,
} from '../../../pagination';
import {
  type ReactPluginConfigOptions,
  type ReactPluginHandle,
  toReactPlugin,
  useEditorSelector,
  useOptionalEditor,
  type ViewportRect,
} from '../../react';

export { normalizePageMargins };

export type ReactLayoutIntrospector = Omit<
  LayoutIntrospector,
  'getPageOfBlock'
> &
  Readonly<{
    getPageOfBlock: (key: NodeKey | string) => PageBlockLocation | null;
  }>;

/** Configurable defaults for `PaginationPlugin` via `.configure({ initialState })`. */
export type PaginationState = Readonly<{
  enabled: boolean;
  page: PageSettings;
  pageGap: number;
}>;

/** Per-view presentation overrides for `PaginationPlugin`. */
export type PaginationViewState = {
  enabled: boolean | null;
  pageGap: number | null;
};

const ReactPaginationBase = definePlugin({
  api: ({ state }) => ({
    getEnabled: (): boolean => state.get('enabled'),
    getPage: (): PageSettings => state.get('page'),
    getPageGap: (): number => state.get('pageGap'),
    setEnabled: (enabled: boolean): void => {
      state.set('enabled', enabled);
    },
    setPage: (page: PageSettings): void => {
      state.set('page', page);
    },
    setPageGap: (pageGap: number): void => {
      state.set('pageGap', pageGap);
    },
  }),
  key: 'pagination',
  stateFields: () => ({
    enabled: true,
    page: DEFAULT_PAGE_SETTINGS,
    pageGap: DEFAULT_PAGE_GAP,
  }),
});

export interface PaginationReactPluginConfigOptions extends ReactPluginConfigOptions {
  readonly initialState?: Partial<PaginationState>;
}

export type PaginationReactPluginHandle = Omit<
  ReactPluginHandle<typeof ReactPaginationBase>,
  'configure'
> & {
  readonly __nodeType?: (typeof ReactPaginationBase)['__nodeType'];
  readonly base: typeof ReactPaginationBase;
  readonly configure: (
    config: PaginationReactPluginConfigOptions
  ) => ReturnType<ReactPluginHandle<typeof ReactPaginationBase>['configure']>;
  readonly defaultOptions: (typeof ReactPaginationBase)['defaultOptions'];
  readonly extend: ReactPluginHandle<typeof ReactPaginationBase>['extend'];
  readonly key: (typeof ReactPaginationBase)['key'];
  readonly name: (typeof ReactPaginationBase)['key'];
  readonly of: (typeof ReactPaginationBase)['of'];
  readonly spec: (typeof ReactPaginationBase)['spec'];
};

export const PaginationPlugin: PaginationReactPluginHandle =
  toReactPlugin(ReactPaginationBase);

/** Rendered margin thickness on each side of a page in viewport CSS pixels. */
export type PageBoxMargins = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;

/** Reactive viewport geometry for one page's rendered sheet and content box. */
export type PageBox = Readonly<{
  clipRect: ViewportRect | null;
  contentRect: ViewportRect;
  effectiveScale: number;
  margins: PageBoxMargins;
  mode: 'paged' | 'pageless';
  pageIndex: number;
  pageRect: ViewportRect;
  scaleX: number;
  scaleY: number;
  trapped: boolean;
}>;

/** Options for `usePageBox`. */
export type UsePageBoxOptions = Readonly<{
  editableRef?: RefObject<HTMLElement | null>;
  enabled?: boolean;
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
  anchor?: PageOverlayAnchor;
  children: ReactNode | ((box: PageBox) => ReactNode);
  className?: string;
  dataSlot?: string;
  editableRef?: RefObject<HTMLElement | null>;
  enabled?: boolean;
  pageIndex?: number | 'active' | 'visible';
  style?: CSSProperties;
}> &
  Readonly<Record<`data-${string}`, string | undefined>>;

/** Props passed to `renderPage`, `renderHeader`, and `renderFooter`. */
export type PaginationRenderPageProps = Readonly<{
  introspector?: ReactLayoutIntrospector;
  page: PageLayoutPage;
  pageCount: number;
  pageIndex?: number;
  section?: PageSectionSettings;
  sectionIndex: number;
  sectionPageIndex: number;
  settings: PageSettings;
}>;

/** Props passed to `renderFootnotes` for one page's footnote band above its footer. */
export type PaginationRenderFootnotesProps = Readonly<{
  footnotes: readonly PagePlacedFootnote[];
  introspector: ReactLayoutIntrospector;
  page: PageLayoutPage;
  pageCount: number;
  rect: PageRect;
  section?: PageSectionSettings;
  sectionIndex: number;
  sectionPageIndex: number;
  settings: PageSettings;
}>;

/** Props for `PaginationSurface`, rendering paged sheet containers around editor content. */
export type PaginationSurfaceProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  'children'
> &
  Readonly<{
    readonly [dataAttr: `data-${string}`]: unknown;
    budget?: PageInsertionBudget;
    children?: ReactNode;
    className?: string;
    editableRef?: RefObject<HTMLElement | null>;
    enabled?: boolean;
    flow?: PageFlowSource;
    page?: PageSettingsSource;
    pageGap?: number;
    renderFooter?: (props: PaginationRenderPageProps) => ReactNode;
    renderFootnotes?: (props: PaginationRenderFootnotesProps) => ReactNode;
    renderHeader?: (props: PaginationRenderPageProps) => ReactNode;
    renderPage?: (props: PaginationRenderPageProps) => ReactNode;
    style?: CSSProperties;
  }>;

/** Props for `PaginationContent`, the `slots.wrapContent` wrapper of `PaginationPlugin`. */
export type PaginationContentProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  'children'
> &
  Readonly<{
    readonly [dataAttr: `data-${string}`]: unknown;
    budget?: PageInsertionBudget;
    children?: ReactNode;
    className?: string;
    enabled?: boolean;
    fitToContainer?: boolean;
    flow?: PageFlowSource;
    matchRoot?: (root: string) => boolean;
    page?: PageSettingsSource;
    renderFooter?: (props: PaginationRenderPageProps) => ReactNode;
    renderFootnotes?: (props: PaginationRenderFootnotesProps) => ReactNode;
    renderHeader?: (props: PaginationRenderPageProps) => ReactNode;
    renderPage?: (props: PaginationRenderPageProps) => ReactNode;
    style?: CSSProperties;
  }>;

/** Options for `usePaginationZoom`. */
export type UsePaginationZoomOptions = Readonly<{
  canvasRef?: RefObject<HTMLDivElement | null>;
  contentRef?: RefObject<HTMLDivElement | null>;
  defaultZoom?: number;
  editableRef?: RefObject<HTMLElement | null>;
  fitHorizontalGutter?: number;
  fitToContainer?: boolean;
  maxZoom?: number;
  minZoom?: number;
  onZoomChange?: (zoom: number) => void;
  zoom?: number;
}>;

/** Live responsive zoom layout and controls for a paginated Plate surface. */
export type PaginationZoomState = Readonly<{
  canvasRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  contentStyle: CSSProperties | undefined;
  effectiveZoom: number;
  fitZoom: number;
  setZoom: (zoom: number | ((prev: number) => number)) => void;
  sizerStyle: CSSProperties | undefined;
  zoom: number;
}>;

/** Options for `useVisiblePageNumber`. */
export type UseVisiblePageNumberOptions = Readonly<{
  editableRef?: RefObject<HTMLElement | null>;
  enabled?: boolean;
}>;

interface ComputedPaginationModel {
  readonly enabled: boolean;
  readonly introspector: ReactLayoutIntrospector;
  readonly layout: PageLayoutSnapshot;
  readonly metrics: ResolvedPageMetrics;
  readonly settings: PageSettings;
  readonly surfaceRef: RefObject<HTMLDivElement | null>;
  readonly visiblePageNumber: number;
}

const PaginationContext = createContext<ComputedPaginationModel | null>(null);

function resolvePageSettingsSource(
  source: PageSettingsSource | undefined,
  fallback: PageSettings
): PageSettings {
  if (!source) return fallback;
  const resolved = typeof source === 'function' ? source() : source;
  return resolved ?? fallback;
}

function resolveFlowSource(
  source: PageFlowSource | undefined
): PageFlowSnapshot | null {
  if (!source) return null;
  return (typeof source === 'function' ? source() : source) ?? null;
}

function readPaginationPluginState(editor: Editor | null): PaginationState {
  if (!editor) {
    return {
      enabled: true,
      page: DEFAULT_PAGE_SETTINGS,
      pageGap: DEFAULT_PAGE_GAP,
    };
  }
  try {
    const { api } = editor.use(ReactPaginationBase);
    return {
      enabled: api.getEnabled(),
      page: api.getPage(),
      pageGap: api.getPageGap(),
    };
  } catch {
    return {
      enabled: true,
      page: DEFAULT_PAGE_SETTINGS,
      pageGap: DEFAULT_PAGE_GAP,
    };
  }
}

function buildPaginationSnapshot(
  blocks: readonly Descendant[],
  editor: Editor | null,
  settings: PageSettings,
  pageGap: number,
  flowSnapshot: PageFlowSnapshot | null
): {
  readonly introspector: ReactLayoutIntrospector;
  readonly layout: PageLayoutSnapshot;
  readonly metrics: ResolvedPageMetrics;
} {
  const metrics = resolvePageMetrics(settings, pageGap);
  const slices = paginateBlocks(blocks, {
    charsPerLine: Math.max(20, Math.floor(metrics.contentWidth / 8)),
    lineHeightPx: 24,
    pageHeightPx: metrics.contentHeight,
  });

  const blockToPage = new Map<string, PageBlockLocation>();
  const pageCount = Math.max(1, slices.length);
  const startAt = settings.pageNumbering?.startAt ?? 1;
  const showOnFirst = settings.pageNumbering?.showOnFirstPage ?? true;

  const displayNumberFor = (pageIndex: number): number | null => {
    if (pageIndex < 0 || pageIndex >= pageCount) return null;
    if (pageIndex === 0 && !showOnFirst) return null;
    return startAt + pageIndex;
  };

  for (const slice of slices) {
    const disp = displayNumberFor(slice.pageIndex);
    for (let idx = slice.startBlock; idx < slice.endBlock; idx += 1) {
      const loc: PageBlockLocation = Object.freeze({
        displayPageNumber: disp,
        endDisplayPageNumber: disp,
        endPageIndex: slice.pageIndex,
        pageIndex: slice.pageIndex,
        sectionIndex: 0,
        sectionPageIndex: slice.pageIndex,
      });
      const node = blocks[idx];
      if (isElementNode(node) && typeof node.id === 'string' && node.id) {
        blockToPage.set(node.id, loc);
      }
      if (editor) {
        const key = editor.read.key([idx]);
        if (key !== null) blockToPage.set(String(key), loc);
      }
      blockToPage.set(String(idx), loc);
    }
  }

  const footnotesByPage = new Map<number, PagePlacedFootnote[]>();
  if (flowSnapshot?.footnotes) {
    for (const fn of flowSnapshot.footnotes) {
      const loc = fn.originBlockKey
        ? blockToPage.get(fn.originBlockKey)
        : undefined;
      const pIdx = loc?.pageIndex ?? 0;
      let list = footnotesByPage.get(pIdx);
      if (!list) {
        list = [];
        footnotesByPage.set(pIdx, list);
      }
      list.push({
        height: fn.height ?? 24,
        id: fn.id,
        originBlockKey: fn.originBlockKey ?? '0',
      });
    }
  }

  const pages: PageLayoutPage[] = [];
  for (let i = 0; i < pageCount; i += 1) {
    const top = i * metrics.pageStride;
    const contentRect: PageRect = Object.freeze({
      height: metrics.contentHeight,
      left: metrics.margins.left,
      top: metrics.margins.top,
      width: metrics.contentWidth,
    });
    const pageFootnotes = footnotesByPage.get(i);
    const footnoteHeight = pageFootnotes
      ? pageFootnotes.reduce((sum, item) => sum + item.height, 0)
      : 0;
    const footnoteRect: PageRect | undefined =
      pageFootnotes && pageFootnotes.length > 0
        ? Object.freeze({
            height: footnoteHeight,
            left: metrics.margins.left,
            top: metrics.pageHeight - metrics.margins.bottom - footnoteHeight,
            width: metrics.contentWidth,
          })
        : undefined;
    pages.push(
      Object.freeze({
        bodyRect: contentRect,
        contentRect,
        ...(footnoteRect ? { footnoteRect } : {}),
        ...(pageFootnotes ? { footnotes: Object.freeze(pageFootnotes) } : {}),
        height: metrics.pageHeight,
        index: i,
        sectionIndex: 0,
        sectionPageIndex: i,
        top,
        width: metrics.pageWidth,
      })
    );
  }

  const markersByPageAndKind = new Map<string, string[]>();
  if (flowSnapshot?.markers) {
    for (const marker of flowSnapshot.markers) {
      const loc = blockToPage.get(marker.blockKey);
      const pIdx = loc?.pageIndex ?? 0;
      const mapKey = `${pIdx}:${marker.kind}`;
      let list = markersByPageAndKind.get(mapKey);
      if (!list) {
        list = [];
        markersByPageAndKind.set(mapKey, list);
      }
      list.push(marker.value);
    }
  }

  const introspector: ReactLayoutIntrospector = Object.freeze({
    converged: true,
    getDisplayPageNumber: displayNumberFor,
    getPageOfBlock: (key: NodeKey | string) =>
      blockToPage.get(String(key)) ?? null,
    getRunningMarker: (
      pageIndex: number,
      kind: string,
      policy: PageRunningMarkerPolicy = 'last'
    ) => {
      for (let p = pageIndex; p >= 0; p -= 1) {
        const list = markersByPageAndKind.get(`${p}:${kind}`);
        if (list && list.length > 0) {
          return policy === 'first' ? list[0] : (list.at(-1) ?? null);
        }
      }
      return null;
    },
    iterations: 1,
    pageCount,
  });

  const layout: PageLayoutSnapshot = Object.freeze({
    converged: true,
    iterations: 1,
    pageCount,
    pageGap: metrics.pageGap,
    pages: Object.freeze(pages),
    settled: true,
    settings,
  });

  return { introspector, layout, metrics };
}

export function PaginationSurface({
  budget: _budget,
  children,
  className,
  editableRef: _editableRef,
  enabled: enabledProp,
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
  const [visiblePageNumber, setVisiblePageNumber] = useState(1);

  const pluginState = useEditorSelector((ed) => readPaginationPluginState(ed));
  const blocks = useEditorSelector((ed) => ed.read.children());

  const enabled = enabledProp ?? pluginState.enabled;
  const settings = resolvePageSettingsSource(pageProp, pluginState.page);
  const pageGap = pageGapProp ?? pluginState.pageGap;
  const flowSnapshot = resolveFlowSource(flow);

  const { introspector, layout, metrics } = useMemo(
    () =>
      buildPaginationSnapshot(blocks, editor, settings, pageGap, flowSnapshot),
    [blocks, editor, flowSnapshot, pageGap, settings]
  );

  useEffect(() => {
    if (!enabled) return undefined;
    const el = surfaceRef.current;
    if (!el || typeof window === 'undefined') return undefined;
    const updateVisiblePage = () => {
      const rect = el.getBoundingClientRect();
      const offset = Math.max(0, -rect.top);
      const pageIdx = Math.min(
        layout.pageCount - 1,
        Math.max(0, Math.floor(offset / Math.max(1, metrics.pageStride)))
      );
      setVisiblePageNumber(
        introspector.getDisplayPageNumber(pageIdx) ?? pageIdx + 1
      );
    };
    const rafId =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(updateVisiblePage)
        : null;
    window.addEventListener('scroll', updateVisiblePage, { passive: true });
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      window.removeEventListener('scroll', updateVisiblePage);
    };
  }, [enabled, introspector, layout.pageCount, metrics.pageStride]);

  const effectiveVisiblePageNumber = enabled ? visiblePageNumber : 1;

  const contextValue = useMemo<ComputedPaginationModel>(
    () => ({
      enabled,
      introspector,
      layout,
      metrics,
      settings,
      surfaceRef,
      visiblePageNumber: effectiveVisiblePageNumber,
    }),
    [
      enabled,
      effectiveVisiblePageNumber,
      introspector,
      layout,
      metrics,
      settings,
    ]
  );

  const surfaceStyle: CSSProperties = {
    ...(enabled
      ? {
          minHeight:
            layout.pageCount * metrics.pageHeight +
            Math.max(0, layout.pageCount - 1) * metrics.pageGap,
          position: 'relative',
          width: metrics.pageWidth,
        }
      : {}),
    ...style,
  };

  const pageSheets = enabled
    ? layout.pages.map((page) => {
        const renderProps: PaginationRenderPageProps = {
          introspector,
          page,
          pageCount: layout.pageCount,
          pageIndex: page.index,
          section: settings.sections?.[page.sectionIndex],
          sectionIndex: page.sectionIndex,
          sectionPageIndex: page.sectionPageIndex,
          settings,
        };
        const header = renderHeader?.(renderProps);
        const footer = renderFooter?.(renderProps);
        const footnotes =
          renderFootnotes && page.footnotes && page.footnoteRect
            ? renderFootnotes({
                footnotes: page.footnotes,
                introspector,
                page,
                pageCount: layout.pageCount,
                rect: page.footnoteRect,
                section: settings.sections?.[page.sectionIndex],
                sectionIndex: page.sectionIndex,
                sectionPageIndex: page.sectionPageIndex,
                settings,
              })
            : null;
        const customPage = renderPage?.(renderProps);
        return React.createElement(
          'div',
          {
            'aria-hidden': 'true',
            'data-page-index': String(page.index),
            'data-pagination-page': 'true',
            key: `page-${page.index}`,
            style: {
              height: page.height,
              left: 0,
              pointerEvents: 'none',
              position: 'absolute',
              top: page.top,
              width: page.width,
            },
          },
          customPage ?? null,
          header
            ? React.createElement(
                'div',
                {
                  'data-page-header': 'true',
                  style: { height: metrics.margins.top },
                },
                header
              )
            : null,
          footnotes
            ? React.createElement(
                'div',
                { 'data-page-footnotes': 'true' },
                footnotes
              )
            : null,
          footer
            ? React.createElement(
                'div',
                {
                  'data-page-footer': 'true',
                  style: { height: metrics.margins.bottom },
                },
                footer
              )
            : null
        );
      })
    : null;

  return React.createElement(
    PaginationContext.Provider,
    { value: contextValue },
    React.createElement(
      'div',
      {
        ...props,
        className,
        'data-page-count': String(layout.pageCount),
        'data-pagination-mode': enabled ? 'paged' : 'pageless',
        'data-pagination-surface': 'true',
        ref: surfaceRef,
        style: surfaceStyle,
      },
      pageSheets
        ? React.createElement(
            'div',
            { 'data-pagination-pages': 'true' },
            pageSheets
          )
        : null,
      React.createElement(
        'div',
        {
          'data-pagination-body': 'true',
          style: enabled
            ? {
                paddingBottom: metrics.margins.bottom,
                paddingLeft: metrics.margins.left,
                paddingRight: metrics.margins.right,
                paddingTop: metrics.margins.top,
                position: 'relative',
              }
            : undefined,
        },
        children
      )
    )
  );
}

export function PaginationContent({
  budget,
  children,
  className,
  enabled,
  fitToContainer: _fitToContainer,
  flow,
  matchRoot: _matchRoot,
  page,
  renderFooter,
  renderFootnotes,
  renderHeader,
  renderPage,
  style,
  ...props
}: PaginationContentProps): ReactElement {
  return React.createElement(
    PaginationSurface,
    {
      ...props,
      budget,
      className,
      'data-pagination-content': 'true',
      enabled,
      flow,
      page,
      renderFooter,
      renderFootnotes,
      renderHeader,
      renderPage,
      style,
    },
    children
  );
}

export function PageOverlay({
  anchor = 'page',
  children,
  className,
  dataSlot = 'page-overlay',
  editableRef,
  enabled = true,
  pageIndex,
  style,
}: PageOverlayProps): ReactElement | null {
  const box = usePageBox({ editableRef, enabled, pageIndex });
  if (!enabled) return null;
  if (typeof children === 'function') {
    if (!box) return null;
    const content = children(box);
    if (content === null || content === undefined) return null;
    const rect =
      anchor === 'content' || anchor === 'visible-content'
        ? box.contentRect
        : box.pageRect;
    return React.createElement(
      'div',
      {
        className,
        'data-page-overlay': 'true',
        'data-page-overlay-anchor': anchor,
        'data-slot': dataSlot,
        style: {
          height: rect.height,
          left: rect.left,
          position: 'fixed',
          top: rect.top,
          width: rect.width,
          ...style,
        },
      },
      content
    );
  }
  return React.createElement(
    'div',
    {
      className,
      'data-page-overlay': 'true',
      'data-page-overlay-anchor': anchor,
      'data-slot': dataSlot,
      style,
    },
    children
  );
}

export function useIsInsidePagination(): boolean {
  const ctx = useContext(PaginationContext);
  return ctx !== null && ctx.enabled;
}

export function useLayoutIntrospector(
  _editableRef?: RefObject<HTMLElement | null>
): ReactLayoutIntrospector | null {
  const ctx = useContext(PaginationContext);
  const editor = useOptionalEditor();
  const pluginState = useEditorSelector((ed) => readPaginationPluginState(ed));
  const blocks = useEditorSelector((ed) => ed.read.children());

  return useMemo(() => {
    if (ctx) return ctx.introspector;
    if (!editor) return null;
    return buildPaginationSnapshot(
      blocks,
      editor,
      pluginState.page,
      pluginState.pageGap,
      null
    ).introspector;
  }, [blocks, ctx, editor, pluginState.page, pluginState.pageGap]);
}

export function usePageBox(options?: UsePageBoxOptions): PageBox | null {
  const ctx = useContext(PaginationContext);
  const enabled = options?.enabled ?? true;
  const pageIndexSpec = options?.pageIndex ?? 'visible';
  const editableEl =
    options?.editableRef?.current ?? ctx?.surfaceRef.current ?? null;

  return useMemo(() => {
    if (!enabled || !ctx) return null;
    const resolvedIndex =
      typeof pageIndexSpec === 'number'
        ? Math.max(0, Math.min(ctx.layout.pageCount - 1, pageIndexSpec))
        : Math.max(
            0,
            Math.min(ctx.layout.pageCount - 1, ctx.visiblePageNumber - 1)
          );
    const page = ctx.layout.pages[resolvedIndex] ?? ctx.layout.pages[0];
    if (!page) return null;
    const domRect = editableEl?.getBoundingClientRect();
    const baseLeft = domRect?.left ?? 0;
    const baseTop = (domRect?.top ?? 0) + page.top;
    const pageRect: ViewportRect = {
      bottom: baseTop + page.height,
      height: page.height,
      left: baseLeft,
      right: baseLeft + page.width,
      top: baseTop,
      width: page.width,
      x: baseLeft,
      y: baseTop,
    };
    const contentRect: ViewportRect = {
      bottom: baseTop + page.contentRect.top + page.contentRect.height,
      height: page.contentRect.height,
      left: baseLeft + page.contentRect.left,
      right: baseLeft + page.contentRect.left + page.contentRect.width,
      top: baseTop + page.contentRect.top,
      width: page.contentRect.width,
      x: baseLeft + page.contentRect.left,
      y: baseTop + page.contentRect.top,
    };
    return Object.freeze({
      clipRect: pageRect,
      contentRect,
      effectiveScale: 1,
      margins: ctx.metrics.margins,
      mode: ctx.enabled ? ('paged' as const) : ('pageless' as const),
      pageIndex: page.index,
      pageRect,
      scaleX: 1,
      scaleY: 1,
      trapped: false,
    });
  }, [ctx, editableEl, enabled, pageIndexSpec]);
}

export function usePageLayout(
  _editableRef?: RefObject<HTMLElement | null>
): PageLayoutSnapshot | null {
  const ctx = useContext(PaginationContext);
  const editor = useOptionalEditor();
  const pluginState = useEditorSelector((ed) => readPaginationPluginState(ed));
  const blocks = useEditorSelector((ed) => ed.read.children());

  return useMemo(() => {
    if (ctx) return ctx.layout;
    if (!editor) return null;
    return buildPaginationSnapshot(
      blocks,
      editor,
      pluginState.page,
      pluginState.pageGap,
      null
    ).layout;
  }, [blocks, ctx, editor, pluginState.page, pluginState.pageGap]);
}

export function usePageOfBlock(
  key?: NodeKey | string | null,
  editableRef?: RefObject<HTMLElement | null>
): PageBlockLocation | null {
  const introspector = useLayoutIntrospector(editableRef);
  return useMemo(() => {
    if (key === undefined || key === null || !introspector) return null;
    return introspector.getPageOfBlock(key);
  }, [introspector, key]);
}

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
  const editableRef =
    typeof policyOrOptions === 'object' && policyOrOptions !== null
      ? policyOrOptions.editableRef
      : undefined;
  const policy: PageRunningMarkerPolicy =
    typeof policyOrOptions === 'string'
      ? policyOrOptions
      : (policyOrOptions?.policy ?? 'last');
  const introspector = useLayoutIntrospector(editableRef);
  return useMemo(() => {
    if (pageIndex === undefined || !kind || !introspector) return null;
    return introspector.getRunningMarker(pageIndex, kind, policy);
  }, [introspector, kind, pageIndex, policy]);
}

export function useTableRowPageBreak(): boolean {
  const ctx = useContext(PaginationContext);
  return useEditorSelector((ed) => {
    if (!ctx?.enabled) return false;
    const sel = ed.read.selection();
    if (!sel || !('anchor' in sel) || !sel.anchor) return false;
    for (let depth = sel.anchor.path.length; depth >= 1; depth -= 1) {
      const node = ed.read.node(sel.anchor.path.slice(0, depth));
      if (isElementNode(node) && node.type === 'tr') return true;
    }
    return false;
  });
}

export function usePaginationZoom(
  options?: UsePaginationZoomOptions
): PaginationZoomState {
  const ctx = useContext(PaginationContext);
  const internalCanvasRef = useRef<HTMLDivElement | null>(null);
  const internalContentRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = options?.canvasRef ?? internalCanvasRef;
  const contentRef = options?.contentRef ?? internalContentRef;
  const minZoom = options?.minZoom ?? 0.5;
  const maxZoom = options?.maxZoom ?? 2;
  const fitGutter = options?.fitHorizontalGutter ?? 32;
  const fitToContainer = options?.fitToContainer ?? false;
  const [uncontrolledZoom, setUncontrolledZoom] = useState(
    options?.defaultZoom ?? 1
  );
  const [fitZoom, setFitZoom] = useState(1);
  const zoom = options?.zoom ?? uncontrolledZoom;
  const onZoomChange = options?.onZoomChange;

  const pageWidth = ctx?.metrics.pageWidth ?? 816;

  useEffect(() => {
    if (!fitToContainer || typeof window === 'undefined') return undefined;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const compute = () => {
      const available = Math.max(100, canvas.clientWidth - fitGutter * 2);
      const ratio = Math.min(maxZoom, Math.max(minZoom, available / pageWidth));
      setFitZoom(Number(ratio.toFixed(4)));
    };
    const rafId =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(compute)
        : null;
    window.addEventListener('resize', compute, { passive: true });
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      window.removeEventListener('resize', compute);
    };
  }, [canvasRef, fitGutter, fitToContainer, maxZoom, minZoom, pageWidth]);

  const resolvedFitZoom = fitToContainer ? fitZoom : 1;
  const effectiveZoom = fitToContainer ? Math.min(zoom, resolvedFitZoom) : zoom;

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

  const contentStyle = useMemo<CSSProperties | undefined>(
    () =>
      effectiveZoom === 1
        ? undefined
        : {
            transform: `scale(${effectiveZoom})`,
            transformOrigin: 'top center',
          },
    [effectiveZoom]
  );

  const sizerStyle = useMemo<CSSProperties | undefined>(
    () =>
      effectiveZoom === 1
        ? undefined
        : {
            width: Math.round(pageWidth * effectiveZoom),
          },
    [effectiveZoom, pageWidth]
  );

  return {
    canvasRef,
    contentRef,
    contentStyle,
    effectiveZoom,
    fitZoom: resolvedFitZoom,
    setZoom,
    sizerStyle,
    zoom,
  };
}

export function useVisiblePageNumber(
  options?: UseVisiblePageNumberOptions
): number | null {
  const ctx = useContext(PaginationContext);
  if (options?.enabled === false) return null;
  return ctx ? ctx.visiblePageNumber : null;
}
