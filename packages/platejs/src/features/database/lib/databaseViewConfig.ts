import {
  CALCULATION_OPERATOR_SET,
  CALCULATION_OPERATORS_BY_TYPE,
  type CalculationOperator,
  type ChartAggregate,
  CHART_AGGREGATE_SET,
  type ChartType,
  CHART_TYPE_SET,
  type DatabaseLayout,
  type DatabaseLimits,
  type DatabaseParseResult,
  type DatabaseProperties,
  type DatabaseSnapshot,
  type DatabaseView,
  DEFAULT_COLUMN_WIDTH,
  DEFAULT_DATABASE_LIMITS,
  DEFAULT_TITLE_WIDTH,
  fail,
  type FilterMode,
  FILTER_MODE_SET,
  type FilterOperator,
  FILTER_OPERATOR_SET,
  type FilterRule,
  isDatabaseKey,
  isPlainRecord,
  isStorableText,
  MAX_COLUMN_WIDTH,
  MAX_FILTERS,
  MAX_NAME_LENGTH,
  MAX_PROPERTIES,
  MAX_SORTS,
  MAX_TEXT_LENGTH,
  MIN_COLUMN_WIDTH,
  ok,
  type SortDirection,
  SORT_DIRECTION_SET,
  type SortRule,
  TITLE_ID,
  type ValueProperty,
  type ViewConfig,
  type ViewConfigPatch,
} from './databaseTypes';

function parseFilterRule(
  raw: unknown,
  maxTextLength = MAX_TEXT_LENGTH
): DatabaseParseResult<FilterRule> {
  if (!isPlainRecord(raw)) return fail('Expected a filter rule object.');
  if (!isDatabaseKey(raw.id)) return fail('Invalid filter id.');
  if (typeof raw.op !== 'string' || !FILTER_OPERATOR_SET.has(raw.op)) {
    return fail('Invalid filter operator.');
  }
  if (!isDatabaseKey(raw.propertyId)) return fail('Invalid filter property.');

  const { value: rawValue } = raw;
  let value: number | string | null | undefined;
  if (rawValue !== undefined) {
    if (rawValue === null) {
      value = null;
    } else if (typeof rawValue === 'number') {
      if (!Number.isFinite(rawValue)) return fail('Invalid filter number.');
      value = rawValue;
    } else if (typeof rawValue === 'string') {
      if (rawValue.length > maxTextLength || !isStorableText(rawValue)) {
        return fail('Invalid filter text.');
      }
      value = rawValue;
    } else {
      return fail('Invalid filter value.');
    }
  }

  return ok({
    id: raw.id,
    op: raw.op as FilterOperator,
    propertyId: raw.propertyId,
    ...(raw.value !== undefined ? { value } : {}),
  });
}

function parseSortRule(raw: unknown): DatabaseParseResult<SortRule> {
  if (!isPlainRecord(raw)) return fail('Expected a sort rule object.');
  if (
    typeof raw.direction !== 'string' ||
    !SORT_DIRECTION_SET.has(raw.direction)
  ) {
    return fail('Invalid sort direction.');
  }
  if (!isDatabaseKey(raw.propertyId)) return fail('Invalid sort property.');

  return ok({
    direction: raw.direction as SortDirection,
    propertyId: raw.propertyId,
  });
}

const isValidColumnWidth = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= MIN_COLUMN_WIDTH &&
  value <= MAX_COLUMN_WIDTH;

/** Validate, trim, and normalize a raw database view name (`""` becomes `null`). */
export function parseViewName(
  raw: unknown,
  maxNameLength = MAX_NAME_LENGTH
): DatabaseParseResult<string | null> {
  if (raw === null) return ok(null);
  if (typeof raw !== 'string') return fail('Expected a string or null.');
  const trimmed = raw.trim();
  if (trimmed.length > maxNameLength || !isStorableText(trimmed)) {
    return fail('Invalid view name.');
  }

  return ok(trimmed.length > 0 ? trimmed : null);
}

/** Return a fresh empty `ViewConfig` with default `and` filter mode. */
export const emptyViewConfig = (): ViewConfig => ({
  calculations: {},
  columnWidths: {},
  filterMode: 'and',
  filters: [],
  hiddenProperties: [],
  sorts: [],
});

/** Round and clamp a pixel width to `[MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH]`. */
export const clampColumnWidth = (width: number) =>
  Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(width)));

function parseCalculationsRecord(
  raw: unknown
): Record<string, CalculationOperator> {
  if (!isPlainRecord(raw)) return {};

  const result: Record<string, CalculationOperator> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (
      isDatabaseKey(key) &&
      typeof value === 'string' &&
      value !== 'none' &&
      CALCULATION_OPERATOR_SET.has(value)
    ) {
      result[key] = value as CalculationOperator;
    }
  }

  return result;
}

/** Parse a stored JSON string or object into a sanitized `ViewConfig` without dropping valid fields. */
export function parseViewConfig(raw: unknown): ViewConfig {
  let value = raw;

  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return emptyViewConfig();
    }
  }

  if (!isPlainRecord(value)) return emptyViewConfig();

  const columnWidths: Record<string, number> = {};
  if (value.columnWidths !== undefined) {
    if (!isPlainRecord(value.columnWidths)) return emptyViewConfig();
    for (const [key, width] of Object.entries(value.columnWidths)) {
      if (!isDatabaseKey(key) || !isValidColumnWidth(width)) {
        return emptyViewConfig();
      }
      columnWidths[key] = width;
    }
  }

  let filterMode: FilterMode = 'and';
  if (value.filterMode !== undefined) {
    if (
      typeof value.filterMode !== 'string' ||
      !FILTER_MODE_SET.has(value.filterMode)
    ) {
      return emptyViewConfig();
    }
    filterMode = value.filterMode as FilterMode;
  }

  const filters: FilterRule[] = [];
  if (value.filters !== undefined) {
    if (!Array.isArray(value.filters) || value.filters.length > MAX_FILTERS) {
      return emptyViewConfig();
    }
    for (const entry of value.filters) {
      const parsed = parseFilterRule(entry);
      if (!parsed.ok) return emptyViewConfig();
      filters.push(parsed.value);
    }
  }

  const hiddenProperties: string[] = [];
  if (value.hiddenProperties !== undefined) {
    if (
      !Array.isArray(value.hiddenProperties) ||
      value.hiddenProperties.length > MAX_PROPERTIES
    ) {
      return emptyViewConfig();
    }
    const seen = new Set<string>();
    for (const id of value.hiddenProperties) {
      if (!isDatabaseKey(id)) return emptyViewConfig();
      if (id !== TITLE_ID && !seen.has(id)) {
        seen.add(id);
        hiddenProperties.push(id);
      }
    }
  }

  const sorts: SortRule[] = [];
  if (value.sorts !== undefined) {
    if (!Array.isArray(value.sorts) || value.sorts.length > MAX_SORTS) {
      return emptyViewConfig();
    }
    const seen = new Set<string>();
    for (const entry of value.sorts) {
      const parsed = parseSortRule(entry);
      if (!parsed.ok || seen.has(parsed.value.propertyId)) {
        return emptyViewConfig();
      }
      seen.add(parsed.value.propertyId);
      sorts.push(parsed.value);
    }
  }

  // Parse calculations per entry so an unrecognized or stale operator never
  // discards saved filters, sorts, widths, or hidden columns.
  const calculations = parseCalculationsRecord(value.calculations);

  const datePropertyId =
    value.datePropertyId === null
      ? null
      : isDatabaseKey(value.datePropertyId)
        ? value.datePropertyId
        : undefined;
  const chartType =
    typeof value.chartType === 'string' && CHART_TYPE_SET.has(value.chartType)
      ? (value.chartType as ChartType)
      : undefined;
  const chartAggregate =
    typeof value.chartAggregate === 'string' &&
    CHART_AGGREGATE_SET.has(value.chartAggregate)
      ? (value.chartAggregate as ChartAggregate)
      : undefined;
  const chartGroupBy =
    value.chartGroupBy === null
      ? null
      : isDatabaseKey(value.chartGroupBy)
        ? value.chartGroupBy
        : undefined;
  const chartValueBy =
    value.chartValueBy === null
      ? null
      : isDatabaseKey(value.chartValueBy)
        ? value.chartValueBy
        : undefined;

  return {
    calculations,
    ...(chartAggregate !== undefined ? { chartAggregate } : {}),
    ...(chartGroupBy !== undefined ? { chartGroupBy } : {}),
    ...(chartType !== undefined ? { chartType } : {}),
    ...(chartValueBy !== undefined ? { chartValueBy } : {}),
    columnWidths,
    ...(datePropertyId !== undefined ? { datePropertyId } : {}),
    filterMode,
    filters,
    hiddenProperties,
    sorts,
  };
}

/** Validate and normalize a raw `ViewConfigPatch` payload. */
export function parseViewConfigPatch(
  raw: unknown,
  limits: Pick<
    DatabaseLimits,
    'maxFilters' | 'maxProperties' | 'maxSorts' | 'maxTextLength'
  > = DEFAULT_DATABASE_LIMITS
): DatabaseParseResult<ViewConfigPatch> {
  if (!isPlainRecord(raw)) return fail('Expected a view config patch object.');

  const patch: ViewConfigPatch = {};

  if (raw.calculations !== undefined) {
    if (!isPlainRecord(raw.calculations)) return fail('Invalid calculations.');
    const calculations: Record<string, CalculationOperator | null> = {};
    for (const [key, op] of Object.entries(raw.calculations)) {
      if (!isDatabaseKey(key)) return fail('Invalid calculation key.');
      if (op === null) {
        calculations[key] = null;
      } else if (typeof op === 'string' && CALCULATION_OPERATOR_SET.has(op)) {
        calculations[key] = op as CalculationOperator;
      } else {
        return fail('Invalid calculation operator.');
      }
    }
    patch.calculations = calculations;
  }

  if (raw.columnWidths !== undefined) {
    if (!isPlainRecord(raw.columnWidths)) return fail('Invalid column widths.');
    const columnWidths: Record<string, number | null> = {};
    for (const [key, width] of Object.entries(raw.columnWidths)) {
      if (!isDatabaseKey(key)) return fail('Invalid column width key.');
      if (width === null) {
        columnWidths[key] = null;
      } else if (isValidColumnWidth(width)) {
        columnWidths[key] = width;
      } else {
        return fail('Invalid column width value.');
      }
    }
    patch.columnWidths = columnWidths;
  }

  if (raw.filterMode !== undefined) {
    if (
      typeof raw.filterMode !== 'string' ||
      !FILTER_MODE_SET.has(raw.filterMode)
    ) {
      return fail('Invalid filter mode.');
    }
    patch.filterMode = raw.filterMode as FilterMode;
  }

  if (raw.filters !== undefined) {
    if (!Array.isArray(raw.filters) || raw.filters.length > limits.maxFilters) {
      return fail('Invalid filters.');
    }
    const filters: FilterRule[] = [];
    for (const entry of raw.filters) {
      const parsed = parseFilterRule(entry, limits.maxTextLength);
      if (!parsed.ok) return parsed;
      filters.push(parsed.value);
    }
    patch.filters = filters;
  }

  if (raw.hiddenProperties !== undefined) {
    if (
      !Array.isArray(raw.hiddenProperties) ||
      raw.hiddenProperties.length > limits.maxProperties
    ) {
      return fail('Invalid hidden properties.');
    }
    const hiddenProperties: string[] = [];
    for (const id of raw.hiddenProperties) {
      if (!isDatabaseKey(id)) return fail('Invalid hidden property id.');
      hiddenProperties.push(id);
    }
    patch.hiddenProperties = hiddenProperties;
  }

  if (raw.sorts !== undefined) {
    if (!Array.isArray(raw.sorts) || raw.sorts.length > limits.maxSorts) {
      return fail('Invalid sorts.');
    }
    const sorts: SortRule[] = [];
    const seen = new Set<string>();
    for (const entry of raw.sorts) {
      const parsed = parseSortRule(entry);
      if (!parsed.ok) return parsed;
      if (seen.has(parsed.value.propertyId)) {
        return fail('Duplicate sort property.');
      }
      seen.add(parsed.value.propertyId);
      sorts.push(parsed.value);
    }
    patch.sorts = sorts;
  }

  if (raw.datePropertyId !== undefined) {
    if (raw.datePropertyId !== null && !isDatabaseKey(raw.datePropertyId)) {
      return fail('Invalid date property id.');
    }
    patch.datePropertyId = raw.datePropertyId;
  }

  if (raw.chartType !== undefined) {
    if (
      typeof raw.chartType !== 'string' ||
      !CHART_TYPE_SET.has(raw.chartType)
    ) {
      return fail('Invalid chart type.');
    }
    patch.chartType = raw.chartType as ChartType;
  }

  if (raw.chartAggregate !== undefined) {
    if (
      typeof raw.chartAggregate !== 'string' ||
      !CHART_AGGREGATE_SET.has(raw.chartAggregate)
    ) {
      return fail('Invalid chart aggregate.');
    }
    patch.chartAggregate = raw.chartAggregate as ChartAggregate;
  }

  if (raw.chartGroupBy !== undefined) {
    if (raw.chartGroupBy !== null && !isDatabaseKey(raw.chartGroupBy)) {
      return fail('Invalid chart group property id.');
    }
    patch.chartGroupBy = raw.chartGroupBy;
  }

  if (raw.chartValueBy !== undefined) {
    if (raw.chartValueBy !== null && !isDatabaseKey(raw.chartValueBy)) {
      return fail('Invalid chart value property id.');
    }
    patch.chartValueBy = raw.chartValueBy;
  }

  return ok(patch);
}

/** Merge a `ViewConfigPatch` into an existing `ViewConfig`, pruning deleted properties. */
export function mergeViewConfig(
  current: ViewConfig,
  patch: ViewConfigPatch,
  properties?: DatabaseProperties
): ViewConfig {
  const nextWidths: Record<string, number> = { ...current.columnWidths };

  if (patch.columnWidths) {
    for (const [key, width] of Object.entries(patch.columnWidths)) {
      if (!isDatabaseKey(key)) continue;
      if (width === null) {
        delete nextWidths[key];
      } else {
        nextWidths[key] = clampColumnWidth(width);
      }
    }
  }

  const nextCalculations: Record<string, CalculationOperator> = {
    ...current.calculations,
  };

  if (patch.calculations) {
    for (const [key, op] of Object.entries(patch.calculations)) {
      if (!isDatabaseKey(key)) continue;
      if (op === null || op === 'none') {
        delete nextCalculations[key];
      } else if (CALCULATION_OPERATOR_SET.has(op)) {
        nextCalculations[key] = op;
      }
    }
  }

  const nextHidden = patch.hiddenProperties
    ? [...new Set(patch.hiddenProperties.filter((id) => id !== TITLE_ID))]
    : [...current.hiddenProperties];

  const nextDatePropertyId =
    patch.datePropertyId !== undefined
      ? patch.datePropertyId
      : current.datePropertyId;
  const nextChartType =
    patch.chartType !== undefined ? patch.chartType : current.chartType;
  const nextChartAggregate =
    patch.chartAggregate !== undefined
      ? patch.chartAggregate
      : current.chartAggregate;
  const nextChartGroupBy =
    patch.chartGroupBy !== undefined
      ? patch.chartGroupBy
      : current.chartGroupBy;
  const nextChartValueBy =
    patch.chartValueBy !== undefined
      ? patch.chartValueBy
      : current.chartValueBy;

  let merged: ViewConfig = {
    calculations: nextCalculations,
    ...(nextChartAggregate !== undefined
      ? { chartAggregate: nextChartAggregate }
      : {}),
    ...(nextChartGroupBy !== undefined
      ? { chartGroupBy: nextChartGroupBy }
      : {}),
    ...(nextChartType !== undefined ? { chartType: nextChartType } : {}),
    ...(nextChartValueBy !== undefined
      ? { chartValueBy: nextChartValueBy }
      : {}),
    columnWidths: nextWidths,
    ...(nextDatePropertyId !== undefined
      ? { datePropertyId: nextDatePropertyId }
      : {}),
    filterMode: patch.filterMode ?? current.filterMode,
    filters: patch.filters ?? current.filters,
    hiddenProperties: nextHidden,
    sorts: patch.sorts ?? current.sorts,
  };

  if (properties) {
    const byId = new Map(properties.map((property) => [property.id, property]));
    const prunedWidths: Record<string, number> = {};
    const prunedCalculations: Record<string, CalculationOperator> = {};

    for (const [key, width] of Object.entries(merged.columnWidths)) {
      if (byId.has(key)) prunedWidths[key] = width;
    }

    for (const [key, op] of Object.entries(merged.calculations)) {
      const property = byId.get(key);
      if (
        property &&
        op !== 'none' &&
        CALCULATION_OPERATORS_BY_TYPE[property.type].includes(op)
      ) {
        prunedCalculations[key] = op;
      }
    }

    const validDatePropertyId =
      merged.datePropertyId && byId.has(merged.datePropertyId)
        ? merged.datePropertyId
        : merged.datePropertyId === null
          ? null
          : undefined;
    const validChartGroupBy =
      merged.chartGroupBy && byId.has(merged.chartGroupBy)
        ? merged.chartGroupBy
        : merged.chartGroupBy === null
          ? null
          : undefined;
    const validChartValueBy =
      merged.chartValueBy && byId.has(merged.chartValueBy)
        ? merged.chartValueBy
        : merged.chartValueBy === null
          ? null
          : undefined;

    merged = {
      ...merged,
      calculations: prunedCalculations,
      ...(validChartGroupBy !== undefined
        ? { chartGroupBy: validChartGroupBy }
        : { chartGroupBy: null }),
      ...(validChartValueBy !== undefined
        ? { chartValueBy: validChartValueBy }
        : { chartValueBy: null }),
      columnWidths: prunedWidths,
      ...(validDatePropertyId !== undefined
        ? { datePropertyId: validDatePropertyId }
        : { datePropertyId: null }),
      filters: merged.filters.filter((rule) => byId.has(rule.propertyId)),
      hiddenProperties: merged.hiddenProperties.filter(
        (id) => id !== TITLE_ID && byId.has(id)
      ),
      sorts: merged.sorts.filter((rule) => byId.has(rule.propertyId)),
    };
  }

  return merged;
}

const LAYOUT_DISPLAY_NAMES: Readonly<Record<DatabaseLayout, string>> = {
  board: 'Board',
  calendar: 'Calendar',
  chart: 'Chart',
  gallery: 'Gallery',
  list: 'List',
  table: 'Table',
  timeline: 'Timeline',
};

/** Return a view's trimmed name or its default layout label. */
export const viewDisplayName = (view: Pick<DatabaseView, 'layout' | 'name'>) =>
  view.name?.trim() || LAYOUT_DISPLAY_NAMES[view.layout] || 'Table';

/** Property eligible to drive Board view columns (`select` or `status`). */
export type BoardProperty = ValueProperty & { type: 'select' | 'status' };

/** Property eligible to group rows in Table, List, Gallery, or Board views. */
export type GroupableProperty = ValueProperty & {
  type: 'checkbox' | 'person' | 'select' | 'status';
};

/** Type guard checking whether a property can drive Board columns (`select` or `status`). */
export const isBoardProperty = (
  property: DatabaseProperties[number] | undefined
): property is BoardProperty =>
  property?.type === 'select' || property?.type === 'status';

/** Type guard checking whether a property can group rows in Table, List, or Gallery views. */
export const isGroupableProperty = (
  property: DatabaseProperties[number] | undefined
): property is GroupableProperty =>
  property?.type === 'select' ||
  property?.type === 'status' ||
  property?.type === 'person' ||
  property?.type === 'checkbox';

/** Resolve the active select/status property used to group a board view. */
export function boardProperty(
  properties: DatabaseProperties,
  view: Pick<DatabaseView, 'groupBy'>
): BoardProperty | null {
  const exact = properties.find((candidate) => candidate.id === view.groupBy);

  if (isBoardProperty(exact)) return exact;

  return properties.find(isBoardProperty) ?? null;
}

/** Resolve the active grouping property for Table, List, Gallery, or Board views when `view.groupBy` is set. */
export function groupableProperty(
  properties: DatabaseProperties,
  view: Pick<DatabaseView, 'groupBy'>
): GroupableProperty | null {
  if (!view.groupBy) return null;
  const exact = properties.find((candidate) => candidate.id === view.groupBy);

  return isGroupableProperty(exact) ? exact : null;
}

/** Return properties visible in a view after removing hidden property IDs. */
export function visibleProperties(
  properties: DatabaseProperties,
  view: Pick<DatabaseView, 'config'>
): DatabaseProperties {
  if (view.config.hiddenProperties.length === 0) return properties;

  const hidden = new Set(view.config.hiddenProperties);
  const [title, ...rest] = properties;

  return [title, ...rest.filter((property) => !hidden.has(property.id))];
}

/** Resolve the rendered pixel width for a property from a view's `columnWidths` map. */
export function columnWidth(
  propertyId: string,
  view: Pick<DatabaseView, 'config'>
): number {
  const widths = view.config.columnWidths;

  if (Object.hasOwn(widths, propertyId)) {
    const stored = widths[propertyId];
    if (typeof stored === 'number') return stored;
  }

  return propertyId === TITLE_ID ? DEFAULT_TITLE_WIDTH : DEFAULT_COLUMN_WIDTH;
}

/** Compute the configured footer summary for a property from a view's `calculations` map. */
export function columnCalculation(
  propertyId: string,
  view: Pick<DatabaseView, 'config'>
): CalculationOperator {
  const { calculations } = view.config;

  if (calculations && Object.hasOwn(calculations, propertyId)) {
    return calculations[propertyId] ?? 'none';
  }

  return 'none';
}

/** Translate a drag-reorder between visible column indices into a schema property index. */
export function moveVisiblePropertyIndex(
  properties: DatabaseProperties,
  hiddenProperties: readonly string[],
  propertyId: string,
  direction: 'left' | 'right'
): number | null {
  const [, ...values] = properties;
  const hidden = new Set(hiddenProperties);
  const visible = values.filter((property) => !hidden.has(property.id));
  const visibleIndex = visible.findIndex(
    (property) => property.id === propertyId
  );

  if (visibleIndex === -1) return null;

  const neighbor = visible[visibleIndex + (direction === 'left' ? -1 : 1)];

  if (!neighbor) return null;

  return values.findIndex((property) => property.id === neighbor.id);
}

/** Partial update for a database view's name, layout, grouping property, or config. */
export type DatabaseViewPatch = {
  configPatch?: ViewConfigPatch;
  groupBy?: string | null;
  layout?: DatabaseLayout;
  name?: string | null;
};

/** Immutably patch a single view inside a `DatabaseSnapshot`. */
export function updateDatabaseSnapshotView(
  snapshot: DatabaseSnapshot,
  viewId: string,
  viewPatch: DatabaseViewPatch
): DatabaseSnapshot {
  const nextViews = snapshot.views.map((view) =>
    view.id === viewId
      ? {
          ...view,
          config: viewPatch.configPatch
            ? mergeViewConfig(
                view.config,
                viewPatch.configPatch,
                snapshot.properties
              )
            : view.config,
          groupBy:
            viewPatch.groupBy === undefined ? view.groupBy : viewPatch.groupBy,
          layout: viewPatch.layout ?? view.layout,
          name: viewPatch.name === undefined ? view.name : viewPatch.name,
        }
      : view
  );

  return {
    ...snapshot,
    views: [nextViews[0], ...nextViews.slice(1)],
  };
}

/** Immutably append a view to a `DatabaseSnapshot`. */
export function addDatabaseSnapshotView(
  snapshot: DatabaseSnapshot,
  view: DatabaseView
): DatabaseSnapshot {
  return {
    ...snapshot,
    views: [...snapshot.views, view],
  };
}

/** Immutably remove a view from a `DatabaseSnapshot` while keeping at least one view. */
export function removeDatabaseSnapshotView(
  snapshot: DatabaseSnapshot,
  viewId: string
): DatabaseSnapshot {
  const remaining = snapshot.views.filter((view) => view.id !== viewId);

  if (remaining.length === 0) return snapshot;

  return {
    ...snapshot,
    views: [remaining[0], ...remaining.slice(1)],
  };
}

/** Immutably reorder views in a `DatabaseSnapshot` and renumber their positions. */
export function reorderDatabaseSnapshotViews(
  snapshot: DatabaseSnapshot,
  viewIds: readonly string[]
): DatabaseSnapshot {
  const byId = new Map(snapshot.views.map((view) => [view.id, view]));
  const next = viewIds
    .map((id) => byId.get(id))
    .filter((view): view is DatabaseView => Boolean(view));
  const rest = snapshot.views.filter((view) => !viewIds.includes(view.id));
  const ordered = [...next, ...rest].map((view, position) => ({
    ...view,
    position,
  }));

  if (ordered.length === 0) return snapshot;

  return {
    ...snapshot,
    views: [ordered[0], ...ordered.slice(1)],
  };
}

/** Immutably move a row after `afterRowId` (or to the start when `null`) in a `DatabaseSnapshot`. */
export function reorderDatabaseSnapshotRows(
  snapshot: DatabaseSnapshot,
  rowId: string,
  afterRowId: string | null
): DatabaseSnapshot {
  if (rowId === afterRowId) return snapshot;

  const source = snapshot.rows.find((row) => row.id === rowId);
  if (!source) return snapshot;

  const remaining = snapshot.rows.filter((row) => row.id !== rowId);
  const insertAt =
    afterRowId === null
      ? 0
      : remaining.findIndex((row) => row.id === afterRowId) + 1;

  if (afterRowId !== null && insertAt === 0) return snapshot;

  return {
    ...snapshot,
    rows: [
      ...remaining.slice(0, insertAt),
      source,
      ...remaining.slice(insertAt),
    ],
  };
}

/** Immutably filter archived row IDs out of a `DatabaseSnapshot`. */
export function archiveDatabaseSnapshotRows(
  snapshot: DatabaseSnapshot,
  rowIds: readonly string[]
): DatabaseSnapshot {
  const removing = new Set(rowIds);

  return {
    ...snapshot,
    rows: snapshot.rows.filter((row) => !removing.has(row.id)),
  };
}

const invertRecordPatch = <V>(
  before: Readonly<Record<string, V>> | undefined,
  patch: Readonly<Record<string, V | null>>
): Record<string, V | null> => {
  const inverse: Record<string, V | null> = {};
  for (const key of Object.keys(patch)) {
    inverse[key] =
      before && Object.hasOwn(before, key) ? (before[key] ?? null) : null;
  }
  return inverse;
};

const VIEW_CONFIG_DEFAULTS = {
  chartAggregate: 'count',
  chartGroupBy: null,
  chartType: 'bar',
  chartValueBy: null,
  datePropertyId: null,
} as const;

/** Compute the inverse `ViewConfigPatch` that restores `beforeConfig` for fields touched by `patch`. */
function invertViewConfigPatch(
  beforeConfig: ViewConfig,
  patch: ViewConfigPatch
): ViewConfigPatch {
  const inverse: ViewConfigPatch = {};
  if (patch.calculations !== undefined) {
    inverse.calculations = invertRecordPatch(
      beforeConfig.calculations,
      patch.calculations
    );
  }
  if (patch.columnWidths !== undefined) {
    inverse.columnWidths = invertRecordPatch(
      beforeConfig.columnWidths,
      patch.columnWidths
    );
  }
  for (const key of [
    'chartAggregate',
    'chartGroupBy',
    'chartType',
    'chartValueBy',
    'datePropertyId',
    'filterMode',
    'filters',
    'hiddenProperties',
    'sorts',
  ] as const) {
    if (patch[key] !== undefined) {
      (inverse as Record<string, unknown>)[key] =
        beforeConfig[key] ??
        (key in VIEW_CONFIG_DEFAULTS
          ? VIEW_CONFIG_DEFAULTS[key as keyof typeof VIEW_CONFIG_DEFAULTS]
          : undefined);
    }
  }
  return inverse;
}

/** Compute the inverse `DatabaseViewPatch` that reverts `patch` against `beforeView`. */
export function invertViewPatch(
  beforeView: DatabaseView,
  patch: DatabaseViewPatch
): DatabaseViewPatch {
  return {
    ...(patch.configPatch !== undefined
      ? {
          configPatch: invertViewConfigPatch(
            beforeView.config,
            patch.configPatch
          ),
        }
      : {}),
    ...(patch.groupBy !== undefined ? { groupBy: beforeView.groupBy } : {}),
    ...(patch.layout !== undefined ? { layout: beforeView.layout } : {}),
    ...(patch.name !== undefined ? { name: beforeView.name } : {}),
  };
}

/** Human-readable undo/redo label describing a `DatabaseViewPatch`. */
export function labelForViewPatch(patch: DatabaseViewPatch): string {
  if (patch.layout !== undefined) return 'Change view layout';
  if (patch.name !== undefined) return 'Rename view';
  if (patch.groupBy !== undefined) return 'Change view grouping';
  const cfg = patch.configPatch;
  if (cfg?.filters !== undefined || cfg?.filterMode !== undefined) {
    return 'Update view filters';
  }
  if (cfg?.sorts !== undefined) return 'Update view sorting';
  if (cfg?.hiddenProperties !== undefined) return 'Toggle visible properties';
  if (cfg?.columnWidths !== undefined) return 'Resize column';
  if (cfg?.calculations !== undefined) return 'Update column calculation';
  if (cfg?.datePropertyId !== undefined) return 'Change calendar date property';
  if (
    cfg?.chartType !== undefined ||
    cfg?.chartAggregate !== undefined ||
    cfg?.chartGroupBy !== undefined ||
    cfg?.chartValueBy !== undefined
  ) {
    return 'Update chart settings';
  }
  return 'Update view';
}

/** Strict single-field coalescing key for `setView`; omits multi-field/multi-column patches. */
export function viewPatchMergeKey(
  databaseId: string,
  viewId: string,
  patch: DatabaseViewPatch
): string | undefined {
  const topKeys = (
    ['layout', 'name', 'groupBy', 'configPatch'] as const
  ).filter((k) => patch[k] !== undefined);
  if (topKeys.length !== 1) return undefined;
  const [top] = topKeys;
  if (top !== 'configPatch') return `db:view:${databaseId}\0${viewId}\0${top}`;
  const cfg = patch.configPatch;
  const cfgKeys = cfg
    ? (Object.keys(cfg) as Array<keyof ViewConfigPatch>).filter(
        (k) => cfg[k] !== undefined
      )
    : [];
  if (cfgKeys.length !== 1) return undefined;
  const [cfgKey] = cfgKeys;
  if (cfgKey === 'columnWidths' || cfgKey === 'calculations') {
    const recKeys = cfg?.[cfgKey] ? Object.keys(cfg[cfgKey]) : [];
    return recKeys.length === 1
      ? `db:view:${databaseId}\0${viewId}\0config:${cfgKey}\0${recKeys[0]}`
      : undefined;
  }
  return `db:view:${databaseId}\0${viewId}\0config:${cfgKey}`;
}

/** Convert a full `ViewConfig` snapshot into a `ViewConfigPatch` for view restoration. */
export function viewConfigToPatch(config: ViewConfig): ViewConfigPatch {
  return {
    ...(config.calculations ? { calculations: config.calculations } : {}),
    ...(config.chartAggregate ? { chartAggregate: config.chartAggregate } : {}),
    ...(config.chartGroupBy !== undefined
      ? { chartGroupBy: config.chartGroupBy }
      : {}),
    ...(config.chartType ? { chartType: config.chartType } : {}),
    ...(config.chartValueBy !== undefined
      ? { chartValueBy: config.chartValueBy }
      : {}),
    ...(config.columnWidths ? { columnWidths: config.columnWidths } : {}),
    ...(config.datePropertyId !== undefined
      ? { datePropertyId: config.datePropertyId }
      : {}),
    filterMode: config.filterMode,
    filters: config.filters,
    hiddenProperties: config.hiddenProperties,
    sorts: config.sorts,
  };
}
