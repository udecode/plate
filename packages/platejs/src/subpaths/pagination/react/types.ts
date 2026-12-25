import {
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
} from 'react';

import type { NodeKey } from '../../../core';
import type {
  PagedFlowBlockHint,
  PagedFlowIndex,
} from '../../../features/footnote';
import type {
  LayoutIntrospector,
  PageBlockLocation,
  PageFlowMarker,
  PageFlowSnapshot,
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
import type { ViewportRect } from '../../../react/primitives';

/** Layout introspector accepting string or NodeKey block lookups in React. */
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

export type InternalLayoutIntrospector = ReactLayoutIntrospector &
  Readonly<{
    _blockToPage: ReadonlyMap<string, PageBlockLocation>;
    _markersByPageAndKind: ReadonlyMap<string, readonly string[]>;
  }>;

export type RowBreakStore = {
  clearAll: () => boolean;
  get: (key: string) => number;
  hasSubscribers: (key: string) => boolean;
  onKeySubscribed: (listener: (key: string) => void) => () => void;
  setAll: (next: ReadonlyMap<string, number>) => boolean;
  subscribe: (key: string, listener: () => void) => () => void;
};

export type DesiredBreakRowMirrors = Readonly<{
  breakRowEl: HTMLTableRowElement;
  repeatHeaderCount: number;
}>;

export type DesiredTableMirrors = Readonly<{
  breakRows: readonly DesiredBreakRowMirrors[];
  sourceHeaderRows: readonly HTMLTableRowElement[];
  table: HTMLTableElement;
}>;

export type BlockFlowHints = Readonly<{
  keepLinesTogether?: boolean;
  keepWithNext?: boolean;
  pageBreakBefore?: boolean;
}>;

export type BlockMargins = Readonly<{
  marginBottom: number;
  marginTop: number;
}>;

export type PendingPagedScrollTo = {
  align: 'auto' | 'center' | 'end' | 'start';
  attemptsRemaining: number;
  index: number;
  key: string;
  scrollMarginTop: number;
};

export type ScrollWindowMetrics = Readonly<{
  scrollTop: number;
  viewportHeight: number;
}>;

export type MeasuredTableMeta = Readonly<{
  firstGroupHeight: number;
  firstRowOffset: number;
  groupStartRow: readonly number[];
  naturalHeight: number;
  pinnedHeaderRowCount: number;
  pinnedOpeningHeight: number;
  rowElements: readonly HTMLTableRowElement[];
  rowHeights: readonly number[];
  rowIndexByKey: ReadonlyMap<string, number>;
  rowKeys: ReadonlyArray<string | null>;
  table: HTMLTableElement;
  trailingPadding: number;
}>;

export type FlowBlockFootnote = Readonly<{
  height: number;
  id: string;
}>;

export type FlowBlockItem = BlockFlowHints & {
  collapsedMarginTop: number;
  footnotes?: readonly FlowBlockFootnote[];
  height: number;
  key: string;
  splittable?: boolean;
  trailingPadding?: number;
};

export type PageBreakEntry = Readonly<{
  appliedMarginTop: number;
  extraPush: number;
  index: number;
  key: string;
  pageIndex: number;
}>;

export type PageSliceState = {
  blockEndPages: number[];
  blockPages: number[];
  blockTops: number[];
  breaksByKey: Map<string, PageBreakEntry>;
  collapsedMargins: number[];
  flowFlags: number[];
  heights: number[];
  keys: string[];
  pages: PageLayoutPage[];
  placedInsertionPages: Map<string, number>;
  trailingPaddings: number[];
};

export type NormalizedFlowCitation = Readonly<{
  definitionKey: string;
  height?: number;
  id: string;
}>;

export type NormalizedFlowSnapshot = Readonly<{
  blockFootnotes: ReadonlyMap<string, readonly NormalizedFlowCitation[]>;
  blockHints: ReadonlyMap<string, PagedFlowBlockHint>;
  footnoteDefinitionKeys: ReadonlySet<string>;
  legacyFootnotes?: PageFlowSnapshot['footnotes'];
  markers: readonly PageFlowMarker[];
}>;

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

export const EPSILON = 0.5;
export const MAX_CONVERGENCE_PASSES = 3;
export const MAX_INCREMENTAL_DIRTY_INDICES = 256;
export const OBSERVED_VIEWPORT_BLOCK_OVERSCAN = 48;
export const PAGE_OVERLAY_OVERSCAN = 2;
export const PAGE_OVERLAY_WINDOW_THRESHOLD = 24;

export const NOOP = () => {};
export const NOOP_SUBSCRIBE = () => NOOP;
export const GET_ZERO = () => 0;
export const GET_NULL = () => null;

export const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;
