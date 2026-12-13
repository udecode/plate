import type React from 'react';

import type { NodeKey } from '../../index';
import type { VirtualizedGridHost } from '../../react/viewport-bridge';
import type {
  LayoutIntrospector,
  PageFlowSource,
  PageInsertionBudget,
  PageLayoutPage,
  PageLayoutSnapshot,
  PagePlacedFootnote,
  PageRect,
  PageSectionSettings,
  PageSettings,
  PageSettingsSource,
} from '../index';
import type { PageBreakEntry } from '../slice-types.internal';

/** Props passed to page sheet, header, and footer renderers inside `PaginationSurface`. */
export type PaginationRenderPageProps = Readonly<{
  introspector?: LayoutIntrospector;
  page: PageLayoutPage;
  pageCount: number;
  section?: PageSectionSettings;
  sectionIndex: number;
  sectionPageIndex: number;
  settings: PageSettings;
}>;

/** Props passed to `renderFootnotes` for one page's footnote band above its footer. */
export type PaginationRenderFootnotesProps = Readonly<{
  footnotes: readonly PagePlacedFootnote[];
  introspector: LayoutIntrospector;
  page: PageLayoutPage;
  pageCount: number;
  rect: PageRect;
  section?: PageSectionSettings;
  sectionIndex: number;
  sectionPageIndex: number;
  settings: PageSettings;
}>;

/** Props for `PaginationSurface`, the zero-remount native-DOM pagination wrapper over `<EditorContent />`. */
export type PaginationSurfaceProps = Readonly<{
  budget?: PageInsertionBudget;
  children: React.ReactNode;
  className?: string;
  editableRef: React.RefObject<HTMLElement | null>;
  enabled?: boolean;
  flow?: PageFlowSource;
  page?: PageSettingsSource;
  pageGap?: number;
  renderFooter?: (props: PaginationRenderPageProps) => React.ReactNode;
  renderFootnotes?: (props: PaginationRenderFootnotesProps) => React.ReactNode;
  renderHeader?: (props: PaginationRenderPageProps) => React.ReactNode;
  renderPage?: (props: PaginationRenderPageProps) => React.ReactNode;
  style?: React.CSSProperties;
}>;

export type BlockMargins = Readonly<{
  marginBottom: number;
  marginTop: number;
}>;

export type PendingBreakMarginCheck = Readonly<{
  el: HTMLElement;
  existingBreak: PageBreakEntry;
  index: number;
  prevEl: HTMLElement;
  rawGap: number;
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
  virtualGridHost?: VirtualizedGridHost;
}>;

export type DesiredBreakRowMirrors = Readonly<{
  breakRowEl: HTMLTableRowElement;
  repeatHeaderCount: number;
}>;

export type DesiredTableMirrors = Readonly<{
  breakRows: readonly DesiredBreakRowMirrors[];
  sourceHeaderRows: readonly HTMLTableRowElement[];
  table: HTMLTableElement;
}>;

export type ScrollAnchor = Readonly<{
  container?: Node;
  el: HTMLElement;
  range?: Range;
  viewportOffset: number;
}>;

export type PagedScrollAlign = 'auto' | 'center' | 'end' | 'start';

export type PendingPagedScrollTo = {
  align: PagedScrollAlign;
  attemptsRemaining: number;
  index: number;
  key: NodeKey;
};

export type PagedScrollContext = Readonly<{
  currentScrollTop: number;
  scrollMargin: number;
  scrollScale: number;
  viewportHeight: number;
}>;

export type ScrollWindowMetrics = Readonly<{
  scrollTop: number;
  viewportHeight: number;
}>;

export const MAX_CONVERGENCE_PASSES = 6;
export const MAX_INCREMENTAL_DIRTY_INDICES = 256;
export const PAGE_OVERLAY_OVERSCAN = 2;
export const PAGE_OVERLAY_WINDOW_THRESHOLD = 16;
export const OBSERVED_VIEWPORT_BLOCK_OVERSCAN = 48;
export const MAX_SCROLL_TO_PATH_CORRECTIONS = 6;
export const SCROLL_CORRECTION_EPSILON_PX = 1;

export type PublishLayoutFn = (
  host: HTMLElement,
  next: PageLayoutSnapshot | null,
  nextIntrospector?:
    | import('../introspector.internal').InternalLayoutIntrospector
    | null
) => void;
