import type { NodeKey } from '../core';
import type {
  LayoutIntrospector,
  PageBlockLocation,
  PageFlowMarker,
  PageFlowSnapshot,
  PageLayoutPage,
  PageSettings,
} from './page-settings';
import type { FlowLineBox, FlowSolverResult, FlowSolverTable } from './solver';

export type PaginationFlowBlockHint = Readonly<{
  columnBreakBefore?: boolean;
  columnSpan?: 'all' | 'none';
  footnotes?: ReadonlyArray<
    Readonly<{ definitionKey: string; id?: string; originTextOffset?: number }>
  >;
  keepLinesTogether?: boolean;
  keepWithNext?: boolean;
  layoutDependent?: boolean;
  markers?: ReadonlyArray<Readonly<{ kind: string; value: string }>>;
  pageBreakAfter?: boolean;
  pageBreakBefore?: boolean;
}>;
export type PaginationFlowIndex<
  TSnapshot = Readonly<{
    blocks: ReadonlyMap<string, PaginationFlowBlockHint>;
    footnoteDefinitionKeys?: ReadonlySet<string>;
  }>,
> = Readonly<{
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
    _blockEndPages: readonly number[];
    _blockPages: readonly number[];
    _keys: readonly string[];
    _markersByPageAndKind: ReadonlyMap<string, readonly string[]>;
    _pages: readonly PageLayoutPage[];
    _placedInsertionPages: ReadonlyMap<string, number>;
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
  widowControl?: boolean;
}>;
export type BlockMargins = Readonly<{
  marginBottom: number;
  marginTop: number;
}>;
export type ScrollWindowMetrics = Readonly<{
  scrollTop: number;
  viewportHeight: number;
}>;
export type MeasuredTableMeta<
  TTable = unknown,
  TRow = unknown,
> = FlowSolverTable &
  Readonly<{
    naturalHeight: number;
    rowElements: readonly TRow[];
    rowIndexByKey: ReadonlyMap<string, number>;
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
  syntheticLineHeight?: number;
  table?: FlowSolverTable;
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
  items?: readonly FlowBlockItem[];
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
  originOffset?: number;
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
