import {
  compareCellValues,
  compareCodeUnits,
  type ConditionalColorRule,
  type DashboardBarBucket,
  type DashboardMetricAgg,
  type DashboardViewConfig,
  type DashboardViewProjection,
  type DashboardWidgetProjection,
  type DataSourceColumnDef,
  type DataSourceDefinition,
  encodeUnionRowKey,
  type FeedItemProjection,
  type FeedViewConfig,
  formatCellDisplay,
  isBlockedFieldKey,
  type LinkedViewBoardGroup,
  type LinkedViewDependencies,
  type LinkedViewFilterRule,
  type LinkedViewResolution,
  type LinkedViewSortRule,
  type LinkedViewSpec,
  type MapViewConfig,
  MAX_DASHBOARD_WIDGETS,
  type ProjectedLinkedRow,
  toNumericValue,
} from './autofill-01';
import {
  evaluateConditionalColor,
  extractConditionalColorDependencies,
  matchesCondition,
  projectMapView,
  sanitizeHttpUrl,
} from './autofill-02';

// --- Multi-Source Linked Views, Feed, and Dashboard Projections ---

/** Extracts linked view dependencies from `viewSpec` for dependency or static analysis in the edge-safe engine. */
export function extractLinkedViewDependencies(
  viewSpec: LinkedViewSpec
): LinkedViewDependencies {
  const sourceSet = new Set<string>();
  const fieldsMap = new Map<string, Set<string>>();
  const colorMap = new Map<string, Set<string>>();
  const filterMap = new Map<string, Set<string>>();
  const sortMap = new Map<string, Set<string>>();

  const addField = (
    target: Map<string, Set<string>>,
    sourceId: string,
    field: string | undefined
  ) => {
    if (!field || isBlockedFieldKey(field)) return;
    let set = target.get(sourceId);
    if (!set) {
      set = new Set();
      target.set(sourceId, set);
    }
    set.add(field);
    let all = fieldsMap.get(sourceId);
    if (!all) {
      all = new Set();
      fieldsMap.set(sourceId, all);
    }
    all.add(field);
  };

  for (const tab of viewSpec.tabs) {
    for (const sourceId of tab.sourceIds) {
      sourceSet.add(sourceId);
      for (const col of tab.visibleColumns ?? []) {
        addField(fieldsMap, sourceId, col);
      }
      for (const f of tab.filters ?? []) {
        addField(filterMap, sourceId, f.field);
      }
      for (const s of tab.sort ?? []) {
        addField(sortMap, sourceId, s.field);
      }
      addField(fieldsMap, sourceId, tab.groupBy);
      for (const cf of extractConditionalColorDependencies(
        tab.conditionalColor
      )) {
        addField(colorMap, sourceId, cf);
      }
      if (tab.feed) {
        addField(fieldsMap, sourceId, tab.feed.titleField);
        addField(fieldsMap, sourceId, tab.feed.authorField);
        addField(fieldsMap, sourceId, tab.feed.bodyField);
        addField(fieldsMap, sourceId, tab.feed.coverField);
        addField(fieldsMap, sourceId, tab.feed.statusField);
        addField(fieldsMap, sourceId, tab.feed.tagsField);
        addField(fieldsMap, sourceId, tab.feed.timestampField);
      }
      if (tab.map) {
        addField(fieldsMap, sourceId, tab.map.placeField);
        addField(fieldsMap, sourceId, tab.map.latField);
        addField(fieldsMap, sourceId, tab.map.lngField);
        addField(fieldsMap, sourceId, tab.map.labelField);
        addField(fieldsMap, sourceId, tab.map.colorField);
      }
    }

    if (tab.dashboard) {
      for (const widget of tab.dashboard.widgets.slice(
        0,
        MAX_DASHBOARD_WIDGETS
      )) {
        sourceSet.add(widget.sourceId);
        addField(fieldsMap, widget.sourceId, widget.valueField);
        addField(fieldsMap, widget.sourceId, widget.xField);
        for (const col of widget.columns ?? []) {
          addField(fieldsMap, widget.sourceId, col);
        }
        for (const f of widget.filters ?? []) {
          addField(filterMap, widget.sourceId, f.field);
        }
        for (const cf of extractConditionalColorDependencies(
          widget.conditionalColor
        )) {
          addField(colorMap, widget.sourceId, cf);
        }
        if (widget.feed) {
          addField(fieldsMap, widget.sourceId, widget.feed.titleField);
          addField(fieldsMap, widget.sourceId, widget.feed.bodyField);
          addField(fieldsMap, widget.sourceId, widget.feed.authorField);
          addField(fieldsMap, widget.sourceId, widget.feed.timestampField);
          addField(fieldsMap, widget.sourceId, widget.feed.coverField);
          addField(fieldsMap, widget.sourceId, widget.feed.statusField);
          addField(fieldsMap, widget.sourceId, widget.feed.tagsField);
        }
        if (widget.map) {
          addField(fieldsMap, widget.sourceId, widget.map.placeField);
          addField(fieldsMap, widget.sourceId, widget.map.latField);
          addField(fieldsMap, widget.sourceId, widget.map.lngField);
          addField(fieldsMap, widget.sourceId, widget.map.labelField);
          addField(fieldsMap, widget.sourceId, widget.map.colorField);
        }
      }
    }
  }

  const mapToRecord = (m: Map<string, Set<string>>) => {
    const out: Record<string, readonly string[]> = {};
    for (const [k, v] of [...m.entries()].sort(([a], [b]) =>
      compareCodeUnits(a, b)
    )) {
      out[k] = [...v].sort(compareCodeUnits);
    }
    return out;
  };

  return {
    conditionalColorFieldsBySource: mapToRecord(colorMap),
    fieldsBySource: mapToRecord(fieldsMap),
    filterFieldsBySource: mapToRecord(filterMap),
    sortFieldsBySource: mapToRecord(sortMap),
    sourceIds: [...sourceSet].sort(compareCodeUnits),
  };
}

function projectRowsForTab(
  sources: readonly DataSourceDefinition[],
  sourceIds: readonly string[],
  filters?: readonly LinkedViewFilterRule[],
  sort?: readonly LinkedViewSortRule[],
  conditionalColor?: readonly ConditionalColorRule[],
  search?: string,
  limit?: number
): readonly ProjectedLinkedRow[] {
  const sourceById = new Map(sources.map((s) => [s.id, s]));
  const searchLower = search?.trim().toLowerCase() ?? '';
  const merged: ProjectedLinkedRow[] = [];

  for (const sourceId of sourceIds) {
    const source = sourceById.get(sourceId);
    if (!source) continue;
    for (const row of source.rows) {
      if (filters && filters.length > 0) {
        let ok = true;
        for (const rule of filters) {
          if (isBlockedFieldKey(rule.field)) {
            ok = false;
            break;
          }
          const cellVal = Object.hasOwn(row.cells, rule.field)
            ? row.cells[rule.field]
            : undefined;
          if (!matchesCondition(cellVal, rule.op, rule.value, rule.values)) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
      }

      if (searchLower) {
        const hay = Object.values(row.cells)
          .map((v) => formatCellDisplay(v).toLowerCase())
          .join(' ');
        if (!hay.includes(searchLower)) continue;
      }

      const color = evaluateConditionalColor(row.cells, conditionalColor);
      merged.push({
        ...(row.autofillMeta ? { autofillMeta: row.autofillMeta } : {}),
        cells: row.cells,
        color,
        locked: row.locked === true,
        rowId: row.id,
        rowKey: encodeUnionRowKey(source.id, row.id),
        sourceId: source.id,
        sourceName: source.name,
      });
    }
  }

  if (sort && sort.length > 0) {
    merged.sort((a, b) => {
      for (const rule of sort) {
        if (isBlockedFieldKey(rule.field)) continue;
        const cmp = compareCellValues(a.cells[rule.field], b.cells[rule.field]);
        if (cmp !== 0) {
          return rule.direction === 'desc' ? -cmp : cmp;
        }
      }
      return compareCodeUnits(a.rowKey, b.rowKey);
    });
  }

  if (typeof limit === 'number' && Number.isFinite(limit) && limit >= 0) {
    return merged.slice(0, Math.floor(limit));
  }
  return merged;
}

/** Projects feed view from `rows`, `config` into a view-ready structure for the edge-safe engine. */
export function projectFeedView(
  rows: readonly ProjectedLinkedRow[],
  config: FeedViewConfig
): readonly FeedItemProjection[] {
  const maxExcerpt = Math.max(
    40,
    Math.min(1000, Math.floor(config.maxExcerptChars ?? 220))
  );

  const items = rows.map((row): FeedItemProjection => {
    const title = formatCellDisplay(row.cells[config.titleField]) || row.rowId;
    const rawBody = config.bodyField
      ? formatCellDisplay(row.cells[config.bodyField])
      : '';
    const excerpt =
      rawBody.length > maxExcerpt
        ? `${rawBody.slice(0, maxExcerpt - 1).trimEnd()}...`
        : rawBody;
    const author = config.authorField
      ? formatCellDisplay(row.cells[config.authorField]) || null
      : null;
    const timestamp = config.timestampField
      ? formatCellDisplay(row.cells[config.timestampField]) || null
      : null;
    const status = config.statusField
      ? formatCellDisplay(row.cells[config.statusField]) || null
      : null;
    const coverUrl = config.coverField
      ? sanitizeHttpUrl(row.cells[config.coverField])
      : null;
    const rawTags = config.tagsField ? row.cells[config.tagsField] : undefined;
    const tags = Array.isArray(rawTags)
      ? rawTags.filter(
          (item): item is string =>
            typeof item === 'string' && item.trim().length > 0
        )
      : typeof rawTags === 'string' && rawTags.trim()
        ? rawTags
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean)
        : [];

    return {
      author,
      color: row.color,
      coverUrl,
      excerpt,
      rowId: row.rowId,
      rowKey: row.rowKey,
      sourceId: row.sourceId,
      sourceName: row.sourceName,
      status,
      tags,
      timestamp,
      title,
    };
  });

  if (config.timestampField) {
    items.sort((a, b) =>
      compareCodeUnits(b.timestamp ?? '', a.timestamp ?? '')
    );
  }

  return items;
}

function computeAggregateMetric(
  rows: readonly ProjectedLinkedRow[],
  agg: DashboardMetricAgg,
  valueField?: string
): number | null {
  if (agg === 'count') return rows.length;
  if (!valueField) return null;
  const nums: number[] = [];
  for (const row of rows) {
    const num = toNumericValue(row.cells[valueField]);
    if (num !== null) nums.push(num);
  }
  if (nums.length === 0) return null;
  if (agg === 'sum') {
    return (
      Math.round(nums.reduce((acc, n) => acc + n, 0) * 1_000_000) / 1_000_000
    );
  }
  if (agg === 'avg') {
    return (
      Math.round((nums.reduce((acc, n) => acc + n, 0) / nums.length) * 100) /
      100
    );
  }
  if (agg === 'min') {
    let min = nums[0];
    for (let i = 1; i < nums.length; i += 1) {
      if (nums[i] < min) min = nums[i];
    }
    return min;
  }
  let max = nums[0];
  for (let i = 1; i < nums.length; i += 1) {
    if (nums[i] > max) max = nums[i];
  }
  return max;
}

/** Projects dashboard view from `sources`, `config` into a view-ready structure for the edge-safe engine. */
export function projectDashboardView(
  sources: readonly DataSourceDefinition[],
  config: DashboardViewConfig
): DashboardViewProjection {
  const sourceById = new Map(sources.map((s) => [s.id, s]));
  const widgets: DashboardWidgetProjection[] = [];

  for (const widget of config.widgets.slice(0, MAX_DASHBOARD_WIDGETS)) {
    const source = sourceById.get(widget.sourceId);
    if (!source) continue;
    const colSpan = widget.colSpan ?? 6;
    const rows = projectRowsForTab(
      [source],
      [source.id],
      widget.filters,
      undefined,
      widget.conditionalColor,
      undefined,
      widget.kind === 'kpi' || widget.kind === 'bar_chart'
        ? undefined
        : widget.limit
    );

    if (widget.kind === 'kpi') {
      const agg = widget.agg ?? 'count';
      const value = computeAggregateMetric(rows, agg, widget.valueField);
      widgets.push({
        agg,
        colSpan,
        count: rows.length,
        formattedValue: value === null ? '-' : String(value),
        id: widget.id,
        kind: 'kpi',
        sourceId: source.id,
        sourceName: source.name,
        title: widget.title,
        value,
      });
      continue;
    }

    if (widget.kind === 'bar_chart') {
      const agg = widget.agg ?? 'count';
      const xField = widget.xField ?? source.columns[0]?.id ?? 'id';
      const maxBuckets = Math.max(
        1,
        Math.min(24, Math.floor(widget.maxBuckets ?? 8))
      );
      const grouped = new Map<string, ProjectedLinkedRow[]>();
      for (const row of rows) {
        const key = formatCellDisplay(row.cells[xField]) || '(Empty)';
        const list = grouped.get(key) ?? [];
        list.push(row);
        grouped.set(key, list);
      }
      const buckets: DashboardBarBucket[] = [...grouped.entries()]
        .map(([key, bucketRows]) => ({
          count: bucketRows.length,
          key,
          label: key,
          value:
            computeAggregateMetric(bucketRows, agg, widget.valueField) ?? 0,
        }))
        .sort((a, b) =>
          b.value !== a.value
            ? b.value - a.value
            : compareCodeUnits(a.key, b.key)
        )
        .slice(0, maxBuckets);
      const maxValue = buckets.reduce(
        (m, b) => Math.max(m, Math.abs(b.value)),
        0
      );
      widgets.push({
        agg,
        buckets,
        colSpan,
        id: widget.id,
        kind: 'bar_chart',
        maxValue,
        sourceId: source.id,
        sourceName: source.name,
        title: widget.title,
        xField,
      });
      continue;
    }

    if (widget.kind === 'table') {
      const columns =
        widget.columns && widget.columns.length > 0
          ? widget.columns
          : source.columns.map((c) => c.id);
      widgets.push({
        colSpan,
        columns,
        id: widget.id,
        kind: 'table',
        rows,
        sourceId: source.id,
        sourceName: source.name,
        title: widget.title,
      });
      continue;
    }

    if (widget.kind === 'feed') {
      const feedConfig: FeedViewConfig = widget.feed ?? {
        titleField: source.columns[0]?.id ?? 'title',
      };
      widgets.push({
        colSpan,
        id: widget.id,
        items: projectFeedView(rows, feedConfig),
        kind: 'feed',
        sourceId: source.id,
        sourceName: source.name,
        title: widget.title,
      });
      continue;
    }

    if (widget.kind === 'map') {
      const mapConfig: MapViewConfig = widget.map ?? {
        height: 280,
        placeField:
          source.columns.find((c) => c.kind === 'place')?.id ?? 'place',
        width: 560,
      };
      widgets.push({
        colSpan,
        id: widget.id,
        kind: 'map',
        map: projectMapView(rows, mapConfig),
        sourceId: source.id,
        sourceName: source.name,
        title: widget.title,
      });
    }
  }

  return { widgets };
}

/** Runs resolve linked view from `sources`, `viewSpec`, `options` within the edge-safe engine. */
export function resolveLinkedView(
  sources: readonly DataSourceDefinition[],
  viewSpec: LinkedViewSpec,
  options?: Readonly<{ activeTabId?: string; search?: string }>
): LinkedViewResolution {
  const activeTab = viewSpec.tabs.find(
    (t) => t.id === (options?.activeTabId ?? viewSpec.activeTabId)
  ) ??
    viewSpec.tabs[0] ?? {
      id: 'default',
      name: 'Table',
      sourceIds: sources[0] ? [sources[0].id] : [],
      viewType: 'table' as const,
    };

  const sourceById = new Map(sources.map((s) => [s.id, s]));
  const sourcesUsed: Array<{ id: string; name: string }> = [];
  const columnsById = new Map<string, DataSourceColumnDef>();
  for (const sourceId of activeTab.sourceIds) {
    const src = sourceById.get(sourceId);
    if (!src) continue;
    sourcesUsed.push({ id: src.id, name: src.name });
    for (const col of src.columns) {
      if (!columnsById.has(col.id)) {
        columnsById.set(col.id, col);
      }
    }
  }

  const allColumns = [...columnsById.values()];
  const columns =
    activeTab.visibleColumns && activeTab.visibleColumns.length > 0
      ? activeTab.visibleColumns
          .map((id) => columnsById.get(id))
          .filter((c): c is DataSourceColumnDef => Boolean(c))
      : allColumns;

  const rows = projectRowsForTab(
    sources,
    activeTab.sourceIds,
    activeTab.filters,
    activeTab.sort,
    activeTab.conditionalColor,
    options?.search,
    activeTab.limit
  );

  let boardGroups: readonly LinkedViewBoardGroup[] | undefined;
  if (activeTab.viewType === 'board') {
    const groupField =
      activeTab.groupBy ??
      allColumns.find((c) => c.kind === 'select')?.id ??
      allColumns[0]?.id ??
      'status';
    const grouped = new Map<string, ProjectedLinkedRow[]>();
    for (const row of rows) {
      const label = formatCellDisplay(row.cells[groupField]) || 'Uncategorized';
      const list = grouped.get(label) ?? [];
      list.push(row);
      grouped.set(label, list);
    }
    boardGroups = [...grouped.entries()].map(([key, groupRows]) => ({
      key,
      label: key,
      rows: groupRows,
    }));
  }

  const feed =
    activeTab.viewType === 'feed'
      ? projectFeedView(
          rows,
          activeTab.feed ?? { titleField: allColumns[0]?.id ?? 'title' }
        )
      : undefined;

  const map =
    activeTab.viewType === 'map'
      ? projectMapView(
          rows,
          activeTab.map ?? {
            placeField:
              allColumns.find((c) => c.kind === 'place')?.id ?? 'place',
          }
        )
      : undefined;

  const dashboard =
    activeTab.viewType === 'dashboard' && activeTab.dashboard
      ? projectDashboardView(sources, activeTab.dashboard)
      : undefined;

  return {
    activeTab,
    ...(boardGroups ? { boardGroups } : {}),
    columns,
    ...(dashboard ? { dashboard } : {}),
    ...(feed ? { feed } : {}),
    ...(map ? { map } : {}),
    rows,
    sourcesUsed,
    viewId: viewSpec.id,
  };
}
