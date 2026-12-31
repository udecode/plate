import type {
  DecimalValue,
  FormulaLimits,
  FormulaScalar,
  LedgerSummaryKind,
  WorkspaceFileMeta,
} from './scalars';

/** Discriminated union of 5 record field value shapes in the records formula and workbook engine. */
export type RecordFieldValue =
  | DecimalValue
  | boolean
  | null
  | readonly string[]
  | string;

/** Structured payload carrying `file`, `id`, `properties` for the records formula and workbook engine. */
export type WorkspaceRecord = Readonly<{
  file: WorkspaceFileMeta;
  id: string;
  properties: Readonly<Record<string, RecordFieldValue>>;
}>;

/** Structured payload carrying `format`, `value` for the records formula and workbook engine. */
export type FrontmatterBlockInput = Readonly<{
  format: 'toml' | 'yaml';
  value: string;
}>;

/** Structured payload carrying `file`, `frontmatter`, `id`, `markdown` for the records formula and workbook engine. */
export type FrontmatterRecordInput = Readonly<{
  file?: Partial<WorkspaceFileMeta>;
  frontmatter?: FrontmatterBlockInput | null;
  id?: string;
  markdown?: string;
}>;

/** Structured payload carrying `diagnostics`, `record` for the records formula and workbook engine. */
export type WorkspaceRecordResult = Readonly<{
  diagnostics: readonly string[];
  record: WorkspaceRecord;
}>;

/** Discriminated union of 4 bases filter node shapes in the records formula and workbook engine. */
export type BasesFilterNode =
  | string
  | Readonly<{ and: readonly BasesFilterNode[] }>
  | Readonly<{ not: readonly BasesFilterNode[] }>
  | Readonly<{ or: readonly BasesFilterNode[] }>;

/** Structured payload carrying `direction`, `property` for the records formula and workbook engine. */
export type BasesSortRule = Readonly<{
  direction: 'asc' | 'desc';
  property: string;
}>;

/** Structured payload carrying `direction`, `property` for the records formula and workbook engine. */
export type BasesGroupBy = Readonly<{
  direction: 'asc' | 'desc';
  property: string;
}>;

/** Allowed bases view type values ('board' | 'calendar' | 'cards' | 'chart' | 'gallery' (9 variants)) in the records formula and workbook engine. */
export type BasesViewType =
  | 'board'
  | 'calendar'
  | 'cards'
  | 'chart'
  | 'gallery'
  | 'list'
  | 'pivot'
  | 'table'
  | 'timeline';

/** Allowed timeline dependency type values ('FF' | 'FS' | 'SF' | 'SS') in the records formula and workbook engine. */
export type TimelineDependencyType = 'FF' | 'FS' | 'SF' | 'SS';

/** Allowed timeline zoom scale values ('day' | 'month' | 'quarter' | 'week') in the records formula and workbook engine. */
export type TimelineZoomScale = 'day' | 'month' | 'quarter' | 'week';

/** Structured payload carrying `cascadeMode`, `colorField`, `dependencyField`, `endField`, `milestoneField`, and more for the records formula and workbook engine. */
export type BasesTimelineConfig = Readonly<{
  cascadeMode?: 'auto' | 'highlight';
  colorField?: string;
  dependencyField?: string;
  endField?: string;
  milestoneField?: string;
  startField?: string;
  today?: string;
  zoom?: TimelineZoomScale;
}>;

/** Structured payload carrying `anchorDate`, `dateField`, `endDateField`, `maxChipsPerDay`, `mode`, and more for the records formula and workbook engine. */
export type BasesCalendarConfig = Readonly<{
  anchorDate?: string;
  dateField?: string;
  endDateField?: string;
  maxChipsPerDay?: number;
  mode?: 'month' | 'week';
  month?: string;
  weekStart?: 'monday' | 'sunday';
}>;

/** Structured payload carrying `aspectRatio`, `coverField`, `fit` for the records formula and workbook engine. */
export type BasesGalleryConfig = Readonly<{
  aspectRatio?: '1:1' | '16:9' | '4:3';
  coverField?: string;
  fit?: 'contain' | 'cover';
}>;

/** Structured payload carrying `agg`, `colFields`, `maxCells`, `rowFields`, `showColTotals`, and more for the records formula and workbook engine. */
export type BasesPivotConfig = Readonly<{
  agg: LedgerSummaryKind;
  colFields?: readonly string[];
  maxCells?: number;
  rowFields: readonly string[];
  showColTotals?: boolean;
  showGrandTotal?: boolean;
  showRowTotals?: boolean;
  valueField?: string;
}>;

/** Allowed bases chart type values ('bar' | 'donut' | 'line') in the records formula and workbook engine. */
export type BasesChartType = 'bar' | 'donut' | 'line';

/** Structured payload carrying `agg`, `chartType`, `cumulative`, `horizontal`, `maxBuckets`, and more for the records formula and workbook engine. */
export type BasesChartConfig = Readonly<{
  agg: LedgerSummaryKind;
  chartType: BasesChartType;
  cumulative?: boolean;
  horizontal?: boolean;
  maxBuckets?: number;
  xField: string;
  yField?: string;
}>;

/** Structured payload carrying `displayName`, `format` for the records formula and workbook engine. */
export type BasesPropertyMeta = Readonly<{
  displayName?: string;
  format?: string;
}>;

/** Structured payload carrying `calendar`, `chart`, `filters`, `gallery`, `groupBy`, and more for the records formula and workbook engine. */
export type BasesViewSpec = Readonly<{
  calendar?: BasesCalendarConfig;
  chart?: BasesChartConfig;
  filters?: BasesFilterNode;
  gallery?: BasesGalleryConfig;
  groupBy?: BasesGroupBy;
  limit?: number;
  name: string;
  order?: readonly string[];
  pivot?: BasesPivotConfig;
  sort?: readonly BasesSortRule[];
  summaries?: Readonly<Record<string, string>>;
  timeline?: BasesTimelineConfig;
  type: BasesViewType;
}>;

/** Structured payload carrying `filters`, `formulas`, `properties`, `summaries`, `views` for the records formula and workbook engine. */
export type BasesQuerySpec = Readonly<{
  filters?: BasesFilterNode;
  formulas?: Readonly<Record<string, string>>;
  properties?: Readonly<Record<string, BasesPropertyMeta>>;
  summaries?: Readonly<Record<string, string>>;
  views: readonly BasesViewSpec[];
}>;

/** Structured payload carrying `diagnostics`, `ok`, `spec` for the records formula and workbook engine. */
export type BasesParseResult = Readonly<{
  diagnostics: readonly string[];
  ok: boolean;
  spec: BasesQuerySpec;
}>;

/** Structured payload carrying `currentRecord`, `explicitEmptyOrder`, `limits`, `precomputedFormulas`, `search`, and more for the records formula and workbook engine. */
export type BasesEvalOptions = Readonly<{
  currentRecord?: WorkspaceRecord | null;
  explicitEmptyOrder?: boolean;
  limits?: FormulaLimits;
  precomputedFormulas?: ReadonlyMap<
    WorkspaceRecord,
    Readonly<Record<string, FormulaScalar>>
  >;
  search?: string;
  searchFields?: readonly string[];
  viewName?: string;
}>;

/** Structured payload carrying `file`, `formulas`, `id`, `values` for the records formula and workbook engine. */
export type BasesEvaluatedRow = Readonly<{
  file: WorkspaceFileMeta;
  formulas: Readonly<Record<string, FormulaScalar>>;
  id: string;
  values: Readonly<Record<string, FormulaScalar>>;
}>;

/** Structured payload carrying `key`, `label`, `rows` for the records formula and workbook engine. */
export type BasesBoardGroup = Readonly<{
  key: string;
  label: string;
  rows: readonly BasesEvaluatedRow[];
}>;

/** Structured payload carrying `columns`, `columnLabels`, `diagnostics`, `groups`, `projectionRows`, and more for the records formula and workbook engine. */
export type BasesQueryResult = Readonly<{
  columns: readonly string[];
  columnLabels: Readonly<Record<string, string>>;
  diagnostics: readonly string[];
  groups: readonly BasesBoardGroup[];
  projectionRows?: readonly BasesEvaluatedRow[];
  rows: readonly BasesEvaluatedRow[];
  summaries: Readonly<Record<string, FormulaScalar>>;
  totalMatched: number;
  view: BasesViewSpec;
}>;
