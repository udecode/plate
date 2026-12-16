import React, {
  type CSSProperties,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useCallback,
  useMemo,
  useRef,
  useState,
} from 'react';

import { definePlugin, type NodeKey } from '../../../core';
import {
  DEFAULT_PAGE_SETTINGS,
  type LayoutIntrospector,
  normalizePageMargins,
  type PageBlockLocation,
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
} from '../../../pagination';
import {
  type ReactPluginConfigOptions,
  type ReactPluginHandle,
  toReactPlugin,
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
    getPage: (): PageSettings => state.get('page'),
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
    pageGap: 24,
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

/** Props for `PaginationContent`, the `slots.wrapContent` wrapper of `PaginationPlugin`. */
export type PaginationContentProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  'children'
> &
  Readonly<{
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

export function PageOverlay({
  anchor: _anchor,
  children,
  className,
  dataSlot = 'page-overlay',
  editableRef: _editableRef,
  enabled = true,
  pageIndex: _pageIndex,
  style,
}: PageOverlayProps): ReactElement | null {
  if (!enabled || typeof children === 'function') return null;
  return React.createElement(
    'div',
    { className, 'data-page-overlay': 'true', 'data-slot': dataSlot, style },
    children
  );
}

export function PaginationContent({
  budget: _budget,
  children,
  className,
  enabled: _enabled,
  fitToContainer: _fitToContainer,
  flow: _flow,
  matchRoot: _matchRoot,
  page: _page,
  renderFooter: _renderFooter,
  renderFootnotes: _renderFootnotes,
  renderHeader: _renderHeader,
  renderPage: _renderPage,
  style,
  ...props
}: PaginationContentProps): ReactElement {
  return React.createElement(
    'div',
    { ...props, className, 'data-pagination-content': 'true', style },
    children
  );
}

const DEFAULT_PAGE_LAYOUT_SNAPSHOT: PageLayoutSnapshot = Object.freeze({
  converged: true,
  iterations: 1,
  pageCount: 1,
  pageGap: 24,
  pages: Object.freeze([]),
  settled: true,
  settings: DEFAULT_PAGE_SETTINGS,
});

export function useIsInsidePagination(): boolean {
  return useState(false)[0];
}

export function useLayoutIntrospector(
  _editableRef?: RefObject<HTMLElement | null>
): ReactLayoutIntrospector | null {
  return useState<ReactLayoutIntrospector | null>(null)[0];
}

export function usePageBox(_options?: UsePageBoxOptions): PageBox | null {
  return useState<PageBox | null>(null)[0];
}

export function usePageLayout(
  _editableRef?: RefObject<HTMLElement | null>
): PageLayoutSnapshot | null {
  return useMemo(() => DEFAULT_PAGE_LAYOUT_SNAPSHOT, []);
}

export function usePageOfBlock(
  _key?: NodeKey | string | null,
  _editableRef?: RefObject<HTMLElement | null>
): PageBlockLocation | null {
  return useState<PageBlockLocation | null>(null)[0];
}

export function useRunningMarker(
  _pageIndex?: number,
  _kind?: string,
  _policyOrOptions?:
    | PageRunningMarkerPolicy
    | Readonly<{
        editableRef?: RefObject<HTMLElement | null>;
        policy?: PageRunningMarkerPolicy;
      }>
): string | null {
  return useState<string | null>(null)[0];
}

export function useTableRowPageBreak(): boolean {
  return useState(false)[0];
}

export function usePaginationZoom(
  options?: UsePaginationZoomOptions
): PaginationZoomState {
  const internalCanvasRef = useRef<HTMLDivElement | null>(null);
  const internalContentRef = useRef<HTMLDivElement | null>(null);
  const minZoom = options?.minZoom ?? 0.5;
  const maxZoom = options?.maxZoom ?? 2;
  const [uncontrolledZoom, setUncontrolledZoom] = useState(
    options?.defaultZoom ?? 1
  );
  const zoom = options?.zoom ?? uncontrolledZoom;
  const onZoomChange = options?.onZoomChange;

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

  return {
    canvasRef: options?.canvasRef ?? internalCanvasRef,
    contentRef: options?.contentRef ?? internalContentRef,
    contentStyle: undefined,
    effectiveZoom: zoom,
    fitZoom: 1,
    setZoom,
    sizerStyle: undefined,
    zoom,
  };
}

export function useVisiblePageNumber(
  _options?: UseVisiblePageNumberOptions
): number | null {
  return useState<number | null>(1)[0];
}
