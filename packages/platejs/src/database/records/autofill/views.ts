import { clampCount, compareCodeUnits, pushTo } from '../records/aggregation';
import { sanitizeHttpUrl } from './autofill';
import {
  cellOf,
  compareCells,
  encodeUnionRowKey,
  foldCell,
  formatCellDisplay,
  isBlockedFieldKey,
  toNumericValue,
  type DataSourceCells,
  type DataSourceCellValue,
} from './cells';
import {
  evaluateConditionalColor,
  extractConditionalColorDependencies,
  matchesCondition,
  type ConditionalColorOperator,
  type ConditionalColorResult,
  type ConditionalColorRule,
} from './colors';
import {
  projectMapView,
  type MapViewConfig,
  type MapViewProjection,
} from './map';
import type {
  AutofillCellMeta,
  DataSourceColumnDef,
  DataSourceDefinition,
} from './sources';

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

/** Structured payload carrying `count`, `key`, `label`, `value` for the edge-safe engine. */
export type DashboardBarBucket = Readonly<{
  count: number;
  key: string;
  label: string;
  value: number;
}>;

/** Discriminated union of 5 dashboard widget projection shapes in the edge-safe engine. */
export type DashboardWidgetProjection = Readonly<{
  colSpan: 3 | 4 | 6 | 8 | 12;
  id: string;
  sourceId: string;
  sourceName: string;
  title: string;
}> &
  (
    | Readonly<{
        agg: DashboardMetricAgg;
        buckets: readonly DashboardBarBucket[];
        kind: 'bar_chart';
        maxValue: number;
        xField: string;
      }>
    | Readonly<{
        agg: DashboardMetricAgg;
        count: number;
        formattedValue: string;
        kind: 'kpi';
        value: number | null;
      }>
    | Readonly<{
        columns: readonly string[];
        kind: 'table';
        rows: readonly ProjectedLinkedRow[];
      }>
    | Readonly<{ items: readonly FeedItemProjection[]; kind: 'feed' }>
    | Readonly<{ kind: 'map'; map: MapViewProjection }>
  );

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

/** Upper safety cap on dashboard widgets (16) in the edge-safe engine. */
export const MAX_DASHBOARD_WIDGETS = 16;

/** The fields that a feed or a map reads. The rest of its config says how it looks. */
const fieldsOf = (config: FeedViewConfig | MapViewConfig | undefined) =>
  Object.entries(config ?? {}).flatMap(([key, field]) =>
    key.endsWith('Field') && typeof field === 'string' ? field : []
  );
/** Extracts linked view dependencies from `viewSpec` for dependency or static analysis in the edge-safe engine. */
export function extractLinkedViewDependencies({
  tabs,
}: LinkedViewSpec): LinkedViewDependencies {
  const sources = new Set<string>();
  const all = new Map<string, string[]>();
  const colors = new Map<string, string[]>();
  const filters = new Map<string, string[]>();
  const sorts = new Map<string, string[]>();
  const add = (
    sourceId: string,
    fields: ReadonlyArray<string | undefined>,
    target?: Map<string, string[]>
  ) => {
    for (const field of fields) {
      if (!field || isBlockedFieldKey(field)) continue;
      pushTo(all, sourceId, field);
      if (target) pushTo(target, sourceId, field);
    }
  };
  const addView = (
    sourceId: string,
    view: DashboardWidgetSpec | LinkedViewTabSpec
  ) => {
    sources.add(sourceId);
    add(sourceId, [...fieldsOf(view.feed), ...fieldsOf(view.map)]);
    add(sourceId, view.filters?.map(({ field }) => field) ?? [], filters);
    const painted = extractConditionalColorDependencies(view.conditionalColor);
    add(sourceId, painted, colors);
  };
  for (const tab of tabs) {
    for (const sourceId of tab.sourceIds) {
      addView(sourceId, tab);
      add(sourceId, [...(tab.visibleColumns ?? []), tab.groupBy]);
      add(sourceId, tab.sort?.map(({ field }) => field) ?? [], sorts);
    }
    const widgets = tab.dashboard?.widgets.slice(0, MAX_DASHBOARD_WIDGETS);
    for (const widget of widgets ?? []) {
      const { columns = [], sourceId, valueField, xField } = widget;
      addView(sourceId, widget);
      add(sourceId, [...columns, valueField, xField]);
    }
  }
  const sorted = (names: Iterable<string>) =>
    [...new Set(names)].sort(compareCodeUnits);
  const bySource = (fields: ReadonlyMap<string, readonly string[]>) =>
    Object.fromEntries(
      sorted(fields.keys()).map((id) => [id, sorted(fields.get(id) ?? [])])
    );
  return {
    conditionalColorFieldsBySource: bySource(colors),
    fieldsBySource: bySource(all),
    filterFieldsBySource: bySource(filters),
    sortFieldsBySource: bySource(sorts),
    sourceIds: sorted(sources),
  };
}

/** The rows of a view. Empty cells go to the end, or to the start when it sorts down. */
function projectRows(
  sources: readonly DataSourceDefinition[],
  view: Pick<
    LinkedViewTabSpec,
    'conditionalColor' | 'filters' | 'limit' | 'sort'
  >,
  search = ''
): readonly ProjectedLinkedRow[] {
  const query = search.trim().toLowerCase();
  const isMatch = (cells: DataSourceCells) =>
    (view.filters ?? []).every(
      ({ field, op, value, values }) =>
        !isBlockedFieldKey(field) &&
        matchesCondition(cellOf(cells, field), op, value, values)
    ) &&
    (!query || Object.values(cells).map(foldCell).join(' ').includes(query));
  const rows = sources.flatMap((source) =>
    source.rows
      .filter(({ cells }) => isMatch(cells))
      .map(({ autofillMeta, cells, id, locked }): ProjectedLinkedRow => ({
        ...(autofillMeta ? { autofillMeta } : {}),
        cells,
        color: evaluateConditionalColor(cells, view.conditionalColor),
        locked: locked === true,
        rowId: id,
        rowKey: encodeUnionRowKey(source.id, id),
        sourceId: source.id,
        sourceName: source.name,
      }))
  );
  const rules = view.sort?.filter(({ field }) => !isBlockedFieldKey(field));
  const isBlank = (value: DataSourceCellValue | undefined) =>
    (value ?? '') === '';
  if (view.sort?.length) {
    rows.sort((a, b) => {
      for (const { direction, field } of rules ?? []) {
        const [x, y] = [cellOf(a.cells, field), cellOf(b.cells, field)];
        const side =
          isBlank(x) || isBlank(y)
            ? Number(isBlank(x)) - Number(isBlank(y))
            : compareCells(x, y);
        if (side !== 0) return direction === 'desc' ? -side : side;
      }
      return compareCodeUnits(a.rowKey, b.rowKey);
    });
  }
  const { limit = -1 } = view;
  return Number.isFinite(limit) && limit >= 0 ? rows.slice(0, limit) : rows;
}

/** Projects feed view from `rows`, `config` into a view-ready structure for the edge-safe engine. */
export function projectFeedView(
  rows: readonly ProjectedLinkedRow[],
  config: FeedViewConfig
): readonly FeedItemProjection[] {
  const maxChars = clampCount(config.maxExcerptChars, 40, 1000, 220);
  const items = rows.map(
    ({ cells, color, rowId, rowKey, sourceId, sourceName }) => {
      const textOf = (field: string | undefined) =>
        formatCellDisplay(cellOf(cells, field)) || null;
      const body = textOf(config.bodyField) ?? '';
      const tags = cellOf(cells, config.tagsField);
      const isList = Array.isArray(tags);
      const names: readonly unknown[] = isList
        ? tags
        : typeof tags === 'string'
          ? tags.split(',').map((tag) => tag.trim())
          : [];
      return {
        author: textOf(config.authorField),
        color,
        coverUrl: sanitizeHttpUrl(cellOf(cells, config.coverField)),
        excerpt:
          body.length > maxChars
            ? `${body.slice(0, maxChars - 1).trimEnd()}...`
            : body,
        rowId,
        rowKey,
        sourceId,
        sourceName,
        status: textOf(config.statusField),
        tags: names.filter(
          (name): name is string => typeof name === 'string' && !!name.trim()
        ),
        timestamp: textOf(config.timestampField),
        title: textOf(config.titleField) ?? rowId,
      };
    }
  );
  return config.timestampField
    ? items.sort((a, b) =>
        compareCodeUnits(b.timestamp ?? '', a.timestamp ?? '')
      )
    : items;
}

function aggregate(
  rows: readonly ProjectedLinkedRow[],
  agg: DashboardMetricAgg,
  field: string | undefined
): number | null {
  if (agg === 'count') return rows.length;
  const numbers = rows.flatMap(
    ({ cells }) => toNumericValue(cellOf(cells, field)) ?? []
  );
  if (numbers.length === 0) return null;
  if (agg === 'max') return numbers.reduce((a, b) => Math.max(a, b));
  if (agg === 'min') return numbers.reduce((a, b) => Math.min(a, b));
  const sum = numbers.reduce((a, b) => a + b, 0);
  return agg === 'sum'
    ? Math.round(sum * 1e6) / 1e6
    : Math.round((sum / numbers.length) * 100) / 100;
}
const groupRows = (
  rows: readonly ProjectedLinkedRow[],
  field: string,
  blank: string
) => {
  const groups = new Map<string, ProjectedLinkedRow[]>();
  for (const row of rows) {
    pushTo(groups, formatCellDisplay(cellOf(row.cells, field)) || blank, row);
  }
  return [...groups];
};
const placeFieldOf = (columns: readonly DataSourceColumnDef[]): string =>
  columns.find(({ kind }) => kind === 'place')?.id ?? 'place';

function projectWidget(
  widget: DashboardWidgetSpec,
  source: DataSourceDefinition
): DashboardWidgetProjection {
  const { agg = 'count', colSpan = 6, id, kind, title, valueField } = widget;
  const base = {
    colSpan,
    id,
    sourceId: source.id,
    sourceName: source.name,
    title,
  };
  const isMetric = kind === 'kpi' || kind === 'bar_chart';
  const { conditionalColor, filters } = widget;
  const limit = isMetric ? undefined : widget.limit;
  const rows = projectRows([source], { conditionalColor, filters, limit });
  const [firstColumn] = source.columns;
  switch (kind) {
    case 'kpi': {
      const value = aggregate(rows, agg, valueField);
      const formattedValue = String(value ?? '-');
      return { ...base, agg, count: rows.length, formattedValue, kind, value };
    }
    case 'bar_chart': {
      const xField = widget.xField ?? firstColumn?.id ?? 'id';
      const buckets = groupRows(rows, xField, '(Empty)')
        .map(([key, group]) => ({
          count: group.length,
          key,
          label: key,
          value: aggregate(group, agg, valueField) ?? 0,
        }))
        .sort((a, b) => b.value - a.value || compareCodeUnits(a.key, b.key))
        .slice(0, clampCount(widget.maxBuckets, 1, 24, 8));
      const maxValue = buckets.reduce(
        (max, { value }) => Math.max(max, Math.abs(value)),
        0
      );
      return { ...base, agg, buckets, kind, maxValue, xField };
    }
    case 'table': {
      const columns = widget.columns?.length
        ? widget.columns
        : source.columns.map((column) => column.id);
      return { ...base, columns, kind, rows };
    }
    case 'feed': {
      const feed = widget.feed ?? { titleField: firstColumn?.id ?? 'title' };
      return { ...base, items: projectFeedView(rows, feed), kind };
    }
    default: {
      const placeField = placeFieldOf(source.columns);
      const map = widget.map ?? { height: 280, placeField, width: 560 };
      return { ...base, kind, map: projectMapView(rows, map) };
    }
  }
}
/** Projects dashboard view from `sources`, `config` into a view-ready structure for the edge-safe engine. */
export function projectDashboardView(
  sources: readonly DataSourceDefinition[],
  { widgets }: DashboardViewConfig
): DashboardViewProjection {
  const byId = new Map(sources.map((source) => [source.id, source]));
  return {
    widgets: widgets.slice(0, MAX_DASHBOARD_WIDGETS).flatMap((widget) => {
      const source = byId.get(widget.sourceId);
      return source ? projectWidget(widget, source) : [];
    }),
  };
}

/** Runs resolve linked view from `sources`, `viewSpec`, `options` within the edge-safe engine. */
export function resolveLinkedView(
  sources: readonly DataSourceDefinition[],
  viewSpec: LinkedViewSpec,
  options: Readonly<{ activeTabId?: string; search?: string }> = {}
): LinkedViewResolution {
  const tabId = options.activeTabId ?? viewSpec.activeTabId;
  const activeTab: LinkedViewTabSpec = viewSpec.tabs.find(
    ({ id }) => id === tabId
  ) ??
    viewSpec.tabs[0] ?? {
      id: 'default',
      name: 'Table',
      sourceIds: sources.slice(0, 1).map(({ id }) => id),
      viewType: 'table',
    };
  const { dashboard, groupBy, viewType, visibleColumns } = activeTab;
  const byId = new Map(sources.map((source) => [source.id, source]));
  const used = activeTab.sourceIds.flatMap((id) => byId.get(id) ?? []);
  const columnsById = new Map<string, DataSourceColumnDef>();
  for (const column of used.flatMap(({ columns }) => columns)) {
    if (!columnsById.has(column.id)) columnsById.set(column.id, column);
  }
  const all = [...columnsById.values()];
  const rows = projectRows(used, activeTab, options.search);
  const groupField =
    groupBy ??
    all.find(({ kind }) => kind === 'select')?.id ??
    all[0]?.id ??
    'status';
  return {
    activeTab,
    ...(viewType === 'board'
      ? {
          boardGroups: groupRows(rows, groupField, 'Uncategorized').map(
            ([key, group]) => ({ key, label: key, rows: group })
          ),
        }
      : {}),
    columns: visibleColumns?.length
      ? visibleColumns.flatMap((id) => columnsById.get(id) ?? [])
      : all,
    ...(viewType === 'dashboard' && dashboard
      ? { dashboard: projectDashboardView(sources, dashboard) }
      : {}),
    ...(viewType === 'feed'
      ? {
          feed: projectFeedView(
            rows,
            activeTab.feed ?? { titleField: all[0]?.id ?? 'title' }
          ),
        }
      : {}),
    ...(viewType === 'map'
      ? {
          map: projectMapView(
            rows,
            activeTab.map ?? { placeField: placeFieldOf(all) }
          ),
        }
      : {}),
    rows,
    sourcesUsed: used.map(({ id, name }) => ({ id, name })),
    viewId: viewSpec.id,
  };
}
