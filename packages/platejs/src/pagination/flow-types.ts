import type { NodeKey } from '../core';
import type {
  LayoutIntrospector,
  PageBlockLocation,
  PageFlowMarker,
  PageFlowSnapshot,
  PageLayoutPage,
  PageSettings,
} from './page-settings';
import type { FlowLineBox, FlowSolverResult } from './solver';

type PaginationFlowFootnoteCitation = Readonly<{
  definitionKey: string;
  id?: string;
  originTextOffset?: number;
}>;

type PaginationFlowMarker = Readonly<{
  kind: string;
  value: string;
}>;

export type PaginationFlowBlockHint = Readonly<{
  columnBreakBefore?: boolean;
  columnSpan?: 'all' | 'none';
  footnotes?: readonly PaginationFlowFootnoteCitation[];
  keepLinesTogether?: boolean;
  keepWithNext?: boolean;
  layoutDependent?: boolean;
  markers?: readonly PaginationFlowMarker[];
  pageBreakAfter?: boolean;
  pageBreakBefore?: boolean;
}>;

type PaginationFlowSnapshot = Readonly<{
  blocks: ReadonlyMap<string, PaginationFlowBlockHint>;
  footnoteDefinitionKeys?: ReadonlySet<string>;
}>;

export type PaginationFlowIndex<TSnapshot = PaginationFlowSnapshot> = Readonly<{
  compute: (ctx: any, arg?: any) => TSnapshot;
  equals?: (prev: any, next: any) => boolean;
  name: string;
}>;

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

export type InternalLayoutIntrospector = ReactLayoutIntrospector &
  Readonly<{
    _blockToPage: ReadonlyMap<string, PageBlockLocation>;
    _markersByPageAndKind: ReadonlyMap<string, readonly string[]>;
  }>;

export type DesiredBreakRowMirrors<TRow = unknown> = Readonly<{
  breakRowEl: TRow;
  repeatHeaderCount: number;
}>;

export type DesiredTableMirrors<TTable = unknown, TRow = unknown> = Readonly<{
  breakRows: ReadonlyArray<DesiredBreakRowMirrors<TRow>>;
  sourceHeaderRows: readonly TRow[];
  table: TTable;
}>;

export type BlockFlowHints = Readonly<{
  keepLinesTogether?: boolean;
  keepWithNext?: boolean;
  pageBreakAfter?: boolean;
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

export type MeasuredTableMeta<TTable = unknown, TRow = unknown> = Readonly<{
  firstGroupHeight: number;
  firstRowOffset: number;
  groupStartRow: readonly number[];
  naturalHeight: number;
  pinnedHeaderRowCount: number;
  pinnedOpeningHeight: number;
  rowElements: readonly TRow[];
  rowHeights: readonly number[];
  rowIndexByKey: ReadonlyMap<string, number>;
  rowKeys: ReadonlyArray<string | null>;
  table: TTable;
  trailingPadding: number;
}>;

export type FlowBlockFootnote = Readonly<{
  height: number;
  id: string;
  originOffset?: number;
}>;

export type FlowBlockItem = BlockFlowHints & {
  collapsedMarginTop: number;
  columnBreakBefore?: boolean;
  columnSpan?: 'all' | 'none';
  containerPadBottom?: number;
  containerPadTop?: number;
  footnotes?: readonly FlowBlockFootnote[];
  height: number;
  key: string;
  lines?: readonly FlowLineBox[];
  sectionIndex?: number;
  splittable?: boolean;
  trailingPadding?: number;
  widowControl?: boolean;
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
  solverResult?: FlowSolverResult;
  trailingPaddings: number[];
};

export type NormalizedFlowCitation = Readonly<{
  definitionKey: string;
  height?: number;
  id: string;
}>;

export type NormalizedFlowSnapshot = Readonly<{
  blockFootnotes: ReadonlyMap<string, readonly NormalizedFlowCitation[]>;
  blockHints: ReadonlyMap<string, PaginationFlowBlockHint>;
  footnoteDefinitionKeys: ReadonlySet<string>;
  legacyFootnotes?: PageFlowSnapshot['footnotes'];
  markers: readonly PageFlowMarker[];
}>;

export const EPSILON = 0.5;
export const MAX_CONVERGENCE_PASSES = 3;
export const MAX_INCREMENTAL_DIRTY_INDICES = 256;
export const OBSERVED_VIEWPORT_BLOCK_OVERSCAN = 48;
export const PAGE_OVERLAY_OVERSCAN = 2;
export const PAGE_OVERLAY_WINDOW_THRESHOLD = 24;

export const NOOP = () => {};
export const GET_NULL = () => null;
