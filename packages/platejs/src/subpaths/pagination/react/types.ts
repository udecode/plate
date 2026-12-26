import {
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
} from 'react';

import type { PagedFlowIndex } from '../../../features/footnote';
import type {
  PageFlowSource,
  PageInsertionBudget,
  PageLayoutPage,
  PageLayoutSnapshot,
  PagePlacedFootnote,
  PageRect,
  PageSectionSettings,
  PageSettings,
  PageSettingsSource,
  ResolvedPageMetrics,
} from '../../../pagination';
import type {
  DesiredTableMirrors as HeadlessDesiredTableMirrors,
  InternalLayoutIntrospector,
  MeasuredTableMeta as HeadlessMeasuredTableMeta,
  ReactLayoutIntrospector,
} from '../../../pagination/flow-types';
import type { ViewportRect } from '../../../react/primitives';

export {
  type BlockFlowHints,
  type BlockMargins,
  type FlowBlockItem,
  GET_NULL,
  GET_ZERO,
  type InternalLayoutIntrospector,
  MAX_CONVERGENCE_PASSES,
  MAX_INCREMENTAL_DIRTY_INDICES,
  NOOP,
  NOOP_SUBSCRIBE,
  type NormalizedFlowSnapshot,
  OBSERVED_VIEWPORT_BLOCK_OVERSCAN,
  PAGE_OVERLAY_OVERSCAN,
  type PageBreakEntry,
  type PageSliceState,
  type PaginationState,
  type PaginationViewState,
  type PendingPagedScrollTo,
  type ReactLayoutIntrospector,
  type ScrollWindowMetrics,
} from '../../../pagination/flow-types';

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
  visibleContentRect?: ViewportRect | null;
  visiblePageRect?: ViewportRect | null;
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
    fitToContainer?: boolean;
    flow?: PageFlowSource | PagedFlowIndex;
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
    flow?: PageFlowSource | PagedFlowIndex;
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

export type RowBreakStore = {
  clearAll: () => boolean;
  get: (key: string) => number;
  hasSubscribers: (key: string) => boolean;
  onKeySubscribed: (listener: (key: string) => void) => () => void;
  setAll: (next: ReadonlyMap<string, number>) => boolean;
  subscribe: (key: string, listener: () => void) => () => void;
};

export type DesiredTableMirrors = HeadlessDesiredTableMirrors<
  HTMLTableElement,
  HTMLTableRowElement
>;

export type MeasuredTableMeta = HeadlessMeasuredTableMeta<
  HTMLTableElement,
  HTMLTableRowElement
>;

export interface ComputedPaginationModel {
  readonly enabled: boolean;
  readonly hostRef: RefObject<HTMLElement | null>;
  readonly introspector: InternalLayoutIntrospector | null;
  readonly layout: PageLayoutSnapshot | null;
  readonly metrics: ResolvedPageMetrics;
  readonly settings: PageSettings;
  readonly surfaceRef: RefObject<HTMLDivElement | null>;
  readonly visiblePageNumber: number;
}

export const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;
