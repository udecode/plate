/** Structured payload carrying `kind`, `value` for the edge-safe engine. */
export type DecimalLikeValue = Readonly<{
  kind: 'decimal';
  value: string;
}>;

/** Structured payload carrying `address`, `country`, `kind`, `label`, `lat`, and more for the edge-safe engine. */
export type PlaceValue = Readonly<{
  address?: string;
  country?: string;
  kind: 'place';
  label: string;
  lat: number;
  lng: number;
  region?: string;
}>;

/** Discriminated union of 6 data source scalar value shapes in the edge-safe engine. */
export type DataSourceScalarValue =
  | DecimalLikeValue
  | PlaceValue
  | boolean
  | number
  | string
  | null;

/** Discriminated union of 2 data source cell value shapes in the edge-safe engine. */
export type DataSourceCellValue = DataSourceScalarValue | readonly string[];

/** Structured payload carrying `padLength`, `prefix`, `separator`, `startAt` for the edge-safe engine. */
export type AutoIdColumnConfig = Readonly<{
  padLength?: number;
  prefix: string;
  separator?: string;
  startAt?: number;
}>;

/** Structured payload carrying `nextNumber` for the edge-safe engine. */
export type AutoIdSequenceState = Readonly<{
  nextNumber: number;
}>;

/** Structured payload carrying `id`, `nextState`, `number` for the edge-safe engine. */
export type AutoIdAllocationResult = Readonly<{
  id: string;
  nextState: AutoIdSequenceState;
  number: number;
}>;

/** Allowed conditional color token values ('amber' | 'blue' | 'gray' | 'green' | 'pink' (7 variants)) in the edge-safe engine. */
export type ConditionalColorToken =
  | 'amber'
  | 'blue'
  | 'gray'
  | 'green'
  | 'pink'
  | 'purple'
  | 'red';

/** Allowed conditional color operator values ('contains' | 'eq' | 'gt' | 'gte' | 'in' (11 variants)) in the edge-safe engine. */
export type ConditionalColorOperator =
  | 'contains'
  | 'eq'
  | 'gt'
  | 'gte'
  | 'in'
  | 'is_empty'
  | 'is_not_empty'
  | 'lt'
  | 'lte'
  | 'neq'
  | 'not_contains';

/** Structured payload carrying `color`, `field`, `id`, `op`, `target`, and more for the edge-safe engine. */
export type ConditionalColorRule = Readonly<{
  color: ConditionalColorToken;
  field: string;
  id?: string;
  op: ConditionalColorOperator;
  target: 'cell' | 'row';
  targetField?: string;
  value?: DataSourceCellValue;
  values?: readonly DataSourceCellValue[];
}>;

/** Structured payload carrying `cellColors`, `rowColor` for the edge-safe engine. */
export type ConditionalColorResult = Readonly<{
  cellColors: Readonly<Record<string, ConditionalColorToken>>;
  rowColor: ConditionalColorToken | null;
}>;

/** Allowed autofill mode values ('classify' | 'custom' | 'extract' | 'summarize' | 'translate') in the edge-safe engine. */
export type AutofillMode =
  | 'classify'
  | 'custom'
  | 'extract'
  | 'summarize'
  | 'translate';

/** Allowed autofill output type values ('boolean' | 'number' | 'select' | 'tags' | 'text') in the edge-safe engine. */
export type AutofillOutputType =
  | 'boolean'
  | 'number'
  | 'select'
  | 'tags'
  | 'text';

/** Structured payload carrying `autoUpdate`, `id`, `maxOutputChars`, `maxOutputTokens`, `mode`, and more for the edge-safe engine. */
export type AutofillColumnSpec = Readonly<{
  autoUpdate?: boolean;
  id: string;
  maxOutputChars?: number;
  maxOutputTokens?: number;
  mode: AutofillMode;
  model?: string;
  name: string;
  options?: readonly string[];
  outputType: AutofillOutputType;
  prompt?: string;
  sourceFields: readonly string[];
  targetLanguage?: string;
}>;

/** Structured payload carrying `configRevision`, `error`, `inputHash`, `model`, `updatedAt` for the edge-safe engine. */
export type AutofillCellMeta = Readonly<{
  configRevision?: string;
  error?: string;
  inputHash: string;
  model?: string;
  updatedAt?: string;
}>;

/** Allowed autofill row state values ('empty' | 'error' | 'fresh' | 'stale') in the edge-safe engine. */
export type AutofillRowState = 'empty' | 'error' | 'fresh' | 'stale';

/** Structured payload carrying `column`, `delimiter`, `maxOutputChars`, `maxOutputTokens`, `rowId`, and more for the edge-safe engine. */
export type AutofillProviderRequest = Readonly<{
  column: AutofillColumnSpec;
  delimiter: string;
  maxOutputChars: number;
  maxOutputTokens: number;
  rowId: string;
  signal?: AbortSignal;
  sourceId: string;
  systemPrompt: string;
  userPrompt: string;
}>;

/** Structured payload carrying `completionChars`, `costMicros`, `model`, `output`, `promptChars` for the edge-safe engine. */
export type AutofillProviderResponse = Readonly<{
  completionChars?: number;
  costMicros?: number;
  model?: string;
  output: string;
  promptChars?: number;
}>;

/** Structured payload carrying `generate`, `id` for the edge-safe engine. */
export type AutofillProvider = Readonly<{
  generate: (
    request: AutofillProviderRequest
  ) => Promise<AutofillProviderResponse>;
  id: string;
}>;

/** Structured payload carrying `columnId`, `configRevision`, `inputHash`, `model`, `rowId`, and more for the edge-safe engine. */
export type AutofillPatch = Readonly<{
  columnId: string;
  configRevision: string;
  inputHash: string;
  model?: string;
  rowId: string;
  sourceId: string;
  value: DataSourceCellValue;
}>;

/** Structured payload carrying `code`, `rowId` for the edge-safe engine. */
export type AutofillFailure = Readonly<{
  code: string;
  rowId: string;
}>;

/** Structured payload carrying `completionChars`, `estimatedCostMicros`, `promptChars`, `rowsProcessed` for the edge-safe engine. */
export type AutofillUsageSummary = Readonly<{
  completionChars: number;
  estimatedCostMicros: number;
  promptChars: number;
  rowsProcessed: number;
}>;

/** Structured payload carrying `configRevision`, `inputHash`, `locked`, `rowId`, `state` for the edge-safe engine. */
export type AutofillPlanRow = Readonly<{
  configRevision: string;
  inputHash: string;
  locked: boolean;
  rowId: string;
  state: AutofillRowState;
}>;

/** Structured payload carrying `columnId`, `configRevision`, `eligibleRowIds`, `error`, `estimatedCostMicros`, and more for the edge-safe engine. */
export type AutofillColumnPlan = Readonly<{
  columnId: string;
  configRevision: string;
  eligibleRowIds: readonly string[];
  error?: string;
  estimatedCostMicros: number;
  estimatedPromptChars: number;
  ok: boolean;
  rows: readonly AutofillPlanRow[];
  skippedFreshRowIds: readonly string[];
  skippedLockedRowIds: readonly string[];
  sourceId: string;
}>;

/** Structured payload carrying `delimiterNonce`, `estimatedMicrosPer1kChars`, `maxConcurrency`, `maxRowsPerRun`, `nowIso`, and more for the edge-safe engine. */
export type AutofillRunOptions = Readonly<{
  delimiterNonce?: string;
  estimatedMicrosPer1kChars?: number;
  maxConcurrency?: number;
  maxRowsPerRun?: number;
  nowIso?: string;
  onlyStale?: boolean;
  rowIds?: readonly string[];
  signal?: AbortSignal;
}>;

/** Structured payload carrying `columnId`, `configRevision`, `error`, `failed`, `ok`, and more for the edge-safe engine. */
export type AutofillRunResult = Readonly<{
  columnId: string;
  configRevision: string;
  error?: string;
  failed: readonly AutofillFailure[];
  ok: boolean;
  patches: readonly AutofillPatch[];
  skippedFresh: readonly string[];
  skippedLocked: readonly string[];
  sourceId: string;
  usage: AutofillUsageSummary;
}>;

/** Allowed data source column kind values ('ai-autofill' | 'auto-id' | 'boolean' | 'date' | 'formula' (11 variants)) in the edge-safe engine. */
export type DataSourceColumnKind =
  | 'ai-autofill'
  | 'auto-id'
  | 'boolean'
  | 'date'
  | 'formula'
  | 'number'
  | 'place'
  | 'select'
  | 'tags'
  | 'text'
  | 'url';

/** Structured payload carrying `autoId`, `autofill`, `formula`, `id`, `kind`, and more for the edge-safe engine. */
export type DataSourceColumnDef = Readonly<{
  autoId?: AutoIdColumnConfig;
  autofill?: AutofillColumnSpec;
  formula?: string;
  id: string;
  kind: DataSourceColumnKind;
  name: string;
  options?: readonly string[];
}>;

/** Structured payload carrying `autofillMeta`, `cells`, `cloudSafe`, `id`, `locked`, and more for the edge-safe engine. */
export type DataSourceRow = Readonly<{
  autofillMeta?: Readonly<Record<string, AutofillCellMeta>>;
  cells: Readonly<Record<string, DataSourceCellValue>>;
  cloudSafe?: boolean;
  id: string;
  locked?: boolean;
  private?: boolean;
}>;

/** Structured payload carrying `cloudSafe`, `columns`, `id`, `name`, `private`, and more for the edge-safe engine. */
export type DataSourceDefinition = Readonly<{
  cloudSafe?: boolean;
  columns: readonly DataSourceColumnDef[];
  id: string;
  name: string;
  private?: boolean;
  rows: readonly DataSourceRow[];
  sequenceStates?: Readonly<Record<string, AutoIdSequenceState>>;
}>;

/** Structured payload carrying `field`, `op`, `value`, `values` for the edge-safe engine. */
export type LinkedViewFilterRule = Readonly<{
  field: string;
  op: ConditionalColorOperator;
  value?: DataSourceCellValue;
  values?: readonly DataSourceCellValue[];
}>;

/** Structured payload carrying `direction`, `field` for the edge-safe engine. */
export type LinkedViewSortRule = Readonly<{
  direction: 'asc' | 'desc';
  field: string;
}>;

/** Structured payload carrying `authorField`, `bodyField`, `coverField`, `maxExcerptChars`, `statusField`, and more for the edge-safe engine. */
export type FeedViewConfig = Readonly<{
  authorField?: string;
  bodyField?: string;
  coverField?: string;
  maxExcerptChars?: number;
  statusField?: string;
  tagsField?: string;
  timestampField?: string;
  titleField: string;
}>;

/** Structured payload carrying `clusterRadiusPx`, `colorField`, `height`, `labelField`, `latField`, and more for the edge-safe engine. */
export type MapViewConfig = Readonly<{
  clusterRadiusPx?: number;
  colorField?: string;
  height?: number;
  labelField?: string;
  latField?: string;
  lngField?: string;
  placeField?: string;
  width?: number;
}>;

/** Allowed dashboard metric agg values ('avg' | 'count' | 'max' | 'min' | 'sum') in the edge-safe engine. */
export type DashboardMetricAgg = 'avg' | 'count' | 'max' | 'min' | 'sum';

/** Allowed dashboard widget kind values ('bar_chart' | 'feed' | 'kpi' | 'map' | 'table') in the edge-safe engine. */
export type DashboardWidgetKind =
  | 'bar_chart'
  | 'feed'
  | 'kpi'
  | 'map'
  | 'table';

/** Structured payload carrying `agg`, `colSpan`, `columns`, `conditionalColor`, `feed`, and more for the edge-safe engine. */
export type DashboardWidgetSpec = Readonly<{
  agg?: DashboardMetricAgg;
  colSpan?: 3 | 4 | 6 | 8 | 12;
  columns?: readonly string[];
  conditionalColor?: readonly ConditionalColorRule[];
  feed?: FeedViewConfig;
  filters?: readonly LinkedViewFilterRule[];
  id: string;
  kind: DashboardWidgetKind;
  limit?: number;
  map?: MapViewConfig;
  maxBuckets?: number;
  sourceId: string;
  title: string;
  valueField?: string;
  xField?: string;
}>;

/** Structured payload carrying `widgets` for the edge-safe engine. */
export type DashboardViewConfig = Readonly<{
  widgets: readonly DashboardWidgetSpec[];
}>;

/** Allowed linked view type values ('board' | 'dashboard' | 'feed' | 'map' | 'table') in the edge-safe engine. */
export type LinkedViewType = 'board' | 'dashboard' | 'feed' | 'map' | 'table';

/** Structured payload carrying `conditionalColor`, `dashboard`, `feed`, `filters`, `groupBy`, and more for the edge-safe engine. */
export type LinkedViewTabSpec = Readonly<{
  conditionalColor?: readonly ConditionalColorRule[];
  dashboard?: DashboardViewConfig;
  feed?: FeedViewConfig;
  filters?: readonly LinkedViewFilterRule[];
  groupBy?: string;
  id: string;
  limit?: number;
  map?: MapViewConfig;
  name: string;
  sort?: readonly LinkedViewSortRule[];
  sourceIds: readonly string[];
  viewType: LinkedViewType;
  visibleColumns?: readonly string[];
}>;

/** Structured payload carrying `activeTabId`, `id`, `tabs`, `title` for the edge-safe engine. */
export type LinkedViewSpec = Readonly<{
  activeTabId?: string;
  id: string;
  tabs: readonly LinkedViewTabSpec[];
  title: string;
}>;

/** Structured payload carrying `autofillMeta`, `cells`, `color`, `locked`, `rowId`, and more for the edge-safe engine. */
export type ProjectedLinkedRow = Readonly<{
  autofillMeta?: Readonly<Record<string, AutofillCellMeta>>;
  cells: Readonly<Record<string, DataSourceCellValue>>;
  color: ConditionalColorResult;
  locked: boolean;
  rowId: string;
  rowKey: string;
  sourceId: string;
  sourceName: string;
}>;

/** Structured payload carrying `author`, `color`, `coverUrl`, `excerpt`, `rowId`, and more for the edge-safe engine. */
export type FeedItemProjection = Readonly<{
  author: string | null;
  color: ConditionalColorResult;
  coverUrl: string | null;
  excerpt: string;
  rowId: string;
  rowKey: string;
  sourceId: string;
  sourceName: string;
  status: string | null;
  tags: readonly string[];
  timestamp: string | null;
  title: string;
}>;

/** Structured payload carrying `color`, `label`, `lat`, `lng`, `place`, and more for the edge-safe engine. */
export type MapPinProjection = Readonly<{
  color: ConditionalColorToken;
  label: string;
  lat: number;
  lng: number;
  place: PlaceValue;
  rowId: string;
  rowKey: string;
  sourceId: string;
  sourceName: string;
  x: number;
  y: number;
}>;

/** Structured payload carrying `color`, `count`, `id`, `label`, `pins`, and more for the edge-safe engine. */
export type MapClusterProjection = Readonly<{
  color: ConditionalColorToken;
  count: number;
  id: string;
  label: string;
  pins: readonly MapPinProjection[];
  x: number;
  y: number;
}>;

/** Structured payload carrying `bounds`, `clusters`, `height`, `pins`, `unmappedRowKeys`, and more for the edge-safe engine. */
export type MapViewProjection = Readonly<{
  bounds: Readonly<{
    maxLat: number;
    maxLng: number;
    minLat: number;
    minLng: number;
  }> | null;
  clusters: readonly MapClusterProjection[];
  height: number;
  pins: readonly MapPinProjection[];
  unmappedRowKeys: readonly string[];
  width: number;
}>;

/** Structured payload carrying `count`, `key`, `label`, `value` for the edge-safe engine. */
export type DashboardBarBucket = Readonly<{
  count: number;
  key: string;
  label: string;
  value: number;
}>;

/** Discriminated union of 5 dashboard widget projection shapes in the edge-safe engine. */
export type DashboardWidgetProjection =
  | Readonly<{
      agg: DashboardMetricAgg;
      colSpan: 3 | 4 | 6 | 8 | 12;
      count: number;
      formattedValue: string;
      id: string;
      kind: 'kpi';
      sourceId: string;
      sourceName: string;
      title: string;
      value: number | null;
    }>
  | Readonly<{
      agg: DashboardMetricAgg;
      buckets: readonly DashboardBarBucket[];
      colSpan: 3 | 4 | 6 | 8 | 12;
      id: string;
      kind: 'bar_chart';
      maxValue: number;
      sourceId: string;
      sourceName: string;
      title: string;
      xField: string;
    }>
  | Readonly<{
      colSpan: 3 | 4 | 6 | 8 | 12;
      columns: readonly string[];
      id: string;
      kind: 'table';
      rows: readonly ProjectedLinkedRow[];
      sourceId: string;
      sourceName: string;
      title: string;
    }>
  | Readonly<{
      colSpan: 3 | 4 | 6 | 8 | 12;
      id: string;
      items: readonly FeedItemProjection[];
      kind: 'feed';
      sourceId: string;
      sourceName: string;
      title: string;
    }>
  | Readonly<{
      colSpan: 3 | 4 | 6 | 8 | 12;
      id: string;
      kind: 'map';
      map: MapViewProjection;
      sourceId: string;
      sourceName: string;
      title: string;
    }>;

/** Structured payload carrying `widgets` for the edge-safe engine. */
export type DashboardViewProjection = Readonly<{
  widgets: readonly DashboardWidgetProjection[];
}>;

/** Structured payload carrying `key`, `label`, `rows` for the edge-safe engine. */
export type LinkedViewBoardGroup = Readonly<{
  key: string;
  label: string;
  rows: readonly ProjectedLinkedRow[];
}>;

/** Structured payload carrying `conditionalColorFieldsBySource`, `fieldsBySource`, `filterFieldsBySource`, `sortFieldsBySource`, `sourceIds` for the edge-safe engine. */
export type LinkedViewDependencies = Readonly<{
  conditionalColorFieldsBySource: Readonly<Record<string, readonly string[]>>;
  fieldsBySource: Readonly<Record<string, readonly string[]>>;
  filterFieldsBySource: Readonly<Record<string, readonly string[]>>;
  sortFieldsBySource: Readonly<Record<string, readonly string[]>>;
  sourceIds: readonly string[];
}>;

/** Structured payload carrying `activeTab`, `boardGroups`, `columns`, `dashboard`, `feed`, and more for the edge-safe engine. */
export type LinkedViewResolution = Readonly<{
  activeTab: LinkedViewTabSpec;
  boardGroups?: readonly LinkedViewBoardGroup[];
  columns: readonly DataSourceColumnDef[];
  dashboard?: DashboardViewProjection;
  feed?: readonly FeedItemProjection[];
  map?: MapViewProjection;
  rows: readonly ProjectedLinkedRow[];
  sourcesUsed: ReadonlyArray<Readonly<{ id: string; name: string }>>;
  viewId: string;
}>;

/** Upper safety cap on autofill rows per run (200) in the edge-safe engine. */
export const MAX_AUTOFILL_ROWS_PER_RUN = 200;

/** Upper safety cap on autofill concurrency (8) in the edge-safe engine. */
export const MAX_AUTOFILL_CONCURRENCY = 8;

/** Upper safety cap on autofill output chars (4000) in the edge-safe engine. */
export const MAX_AUTOFILL_OUTPUT_CHARS = 4000;

/** Default autofill output chars (500) used when callers omit an override in the edge-safe engine. */
export const DEFAULT_AUTOFILL_OUTPUT_CHARS = 500;

/** Default autofill max tokens (256) used when callers omit an override in the edge-safe engine. */
export const DEFAULT_AUTOFILL_MAX_TOKENS = 256;

/** Upper safety cap on dashboard widgets (16) in the edge-safe engine. */
export const MAX_DASHBOARD_WIDGETS = 16;

/** Upper safety cap on map width (1600) in the edge-safe engine. */
export const MAX_MAP_WIDTH = 1600;

/** Upper safety cap on map height (1000) in the edge-safe engine. */
export const MAX_MAP_HEIGHT = 1000;

export const MAX_MERCATOR_LAT = 85.05112878;

const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Returns whether the given input satisfies the blocked field key check in the edge-safe engine. */
export function isBlockedFieldKey(key: string): boolean {
  return BLOCKED_KEYS.has(key);
}

/** Runs encode union row key from `sourceId`, `rowId` within the edge-safe engine. */
export function encodeUnionRowKey(sourceId: string, rowId: string): string {
  return JSON.stringify([sourceId, rowId]);
}

/** Runs decode union row key from `key` within the edge-safe engine. */
export function decodeUnionRowKey(
  key: string
): Readonly<{ rowId: string; sourceId: string }> | null {
  try {
    const parsed: unknown = JSON.parse(key);
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      typeof parsed[1] === 'string'
    ) {
      return { rowId: parsed[1], sourceId: parsed[0] };
    }
    return null;
  } catch {
    return null;
  }
}

export function canonicalStableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStableJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryVal]) => entryVal !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalStableJson(v)}`)
    .join(',')}}`;
}

/** Returns whether the given input satisfies the decimal like value check in the edge-safe engine. */
export function isDecimalLikeValue(value: unknown): value is DecimalLikeValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    (value as { kind?: unknown }).kind === 'decimal' &&
    typeof (value as { value?: unknown }).value === 'string'
  );
}

/** Returns whether the given input satisfies the place value check in the edge-safe engine. */
export function isPlaceValue(value: unknown): value is PlaceValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    candidate.kind === 'place' &&
    typeof candidate.lat === 'number' &&
    Number.isFinite(candidate.lat) &&
    candidate.lat >= -90 &&
    candidate.lat <= 90 &&
    typeof candidate.lng === 'number' &&
    Number.isFinite(candidate.lng) &&
    candidate.lng >= -180 &&
    candidate.lng <= 180 &&
    typeof candidate.label === 'string'
  );
}

/** Runs to numeric value from `value` within the edge-safe engine. */
export function toNumericValue(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (isDecimalLikeValue(value)) {
    const parsed = Number(value.value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Formats cell display from `value` into canonical display or wire text in the edge-safe engine. */
export function formatCellDisplay(
  value: DataSourceCellValue | undefined
): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) return value.join(', ');
  if (isDecimalLikeValue(value)) return value.value;
  if (isPlaceValue(value)) return value.label || `${value.lat}, ${value.lng}`;
  return '';
}

export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareCellValues(
  a: DataSourceCellValue | undefined,
  b: DataSourceCellValue | undefined
): number {
  const aEmpty = a === null || a === undefined || a === '';
  const bEmpty = b === null || b === undefined || b === '';
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;

  const numA = toNumericValue(a);
  const numB = toNumericValue(b);
  if (numA !== null && numB !== null) {
    return numA < numB ? -1 : numA > numB ? 1 : 0;
  }
  return compareCodeUnits(
    formatCellDisplay(a).toLowerCase(),
    formatCellDisplay(b).toLowerCase()
  );
}

// --- Auto-increment ID columns ---

/** Formats auto id from `config`, `num` into canonical display or wire text in the edge-safe engine. */
export function formatAutoId(config: AutoIdColumnConfig, num: number): string {
  if (!Number.isSafeInteger(num) || num < 1) {
    throw new RangeError('Auto-ID sequence number must be a positive integer.');
  }
  const pad = Math.max(1, Math.min(12, Math.floor(config.padLength ?? 3)));
  const sep = config.separator ?? '-';
  const prefix = config.prefix.trim();
  const digits = String(num).padStart(pad, '0');
  return prefix ? `${prefix}${sep}${digits}` : digits;
}

/** Parses and validates auto id number from `config`, `raw` for the edge-safe engine. */
export function parseAutoIdNumber(
  config: AutoIdColumnConfig,
  raw: unknown
): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const prefix = config.prefix.trim();
  const sep = config.separator ?? '-';
  const head = prefix ? `${prefix}${sep}` : '';
  if (head && !trimmed.startsWith(head)) return null;
  const rest = trimmed.slice(head.length);
  if (!/^\d+$/.test(rest)) return null;
  const parsed = Number.parseInt(rest, 10);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

/** Runs allocate auto id from `config`, `state`, `existingIds` within the edge-safe engine. */
export function allocateAutoId(
  config: AutoIdColumnConfig,
  state?: AutoIdSequenceState | null,
  existingIds?: readonly unknown[]
): AutoIdAllocationResult {
  const startAt = Math.max(1, Math.floor(config.startAt ?? 1));
  let watermark = Math.max(startAt, Math.floor(state?.nextNumber ?? startAt));
  if (existingIds) {
    for (const candidate of existingIds) {
      const parsed = parseAutoIdNumber(config, candidate);
      if (parsed !== null && parsed >= watermark) {
        watermark = parsed + 1;
      }
    }
  }
  return {
    id: formatAutoId(config, watermark),
    nextState: { nextNumber: watermark + 1 },
    number: watermark,
  };
}
