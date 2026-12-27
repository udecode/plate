import {
  enumOf,
  field,
  int,
  list,
  map,
  nullable,
  object,
  optional,
  record,
} from '../../../core/record-schema';
import { databaseKeyField } from './databaseSchema';
import {
  CALCULATION_OPERATORS,
  CALCULATION_OPERATORS_BY_TYPE,
  type CalculationOperator,
  CHART_AGGREGATES,
  CHART_TYPES,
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
  FILTER_MODES,
  FILTER_OPERATORS,
  type FilterRule,
  isStorableText,
  MAX_COLUMN_WIDTH,
  MAX_NAME_LENGTH,
  MIN_COLUMN_WIDTH,
  ok,
  SORT_DIRECTIONS,
  type SortRule,
  TITLE_ID,
  type ValueProperty,
  type ViewConfig,
  type ViewConfigPatch,
} from './databaseTypes';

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

function createViewConfigSchema() {
  const filter = object<FilterRule>(
    {
      id: databaseKeyField('Invalid filter id.'),
      op: enumOf(FILTER_OPERATORS, 'Invalid filter operator.'),
      propertyId: databaseKeyField('Invalid filter property.'),
      value: field<FilterRule['value']>((value, limits) => {
        if (value === undefined || value === null) return ok(value);
        if (typeof value === 'number') {
          return Number.isFinite(value)
            ? ok(value)
            : fail('Invalid filter number.');
        }
        if (typeof value !== 'string') return fail('Invalid filter value.');
        return value.length <= limits.maxTextLength && isStorableText(value)
          ? ok(value)
          : fail('Invalid filter text.');
      }),
    },
    'Expected a filter rule object.'
  );

  const sort = object<SortRule>(
    {
      direction: enumOf(SORT_DIRECTIONS, 'Invalid sort direction.'),
      propertyId: databaseKeyField('Invalid sort property.'),
    },
    'Expected a sort rule object.'
  );

  const propertyRef = (error: string) => ({
    ...optional(nullable(databaseKeyField(error)), null),
    prune: (id: string | null | undefined, exists: (id: string) => boolean) =>
      id && exists(id) ? id : null,
  });

  const byProperty = (
    rule: FilterRule | SortRule,
    exists: (id: string) => boolean
  ) => exists(rule.propertyId);

  return record<ViewConfig, ViewConfigPatch>(
    {
      calculations: map(
        databaseKeyField('Invalid calculation key.'),
        enumOf(CALCULATION_OPERATORS, 'Invalid calculation operator.'),
        {
          error: 'Invalid calculations.',
          remove: 'none',
          tolerant: true,
        }
      ),
      columnWidths: map(
        databaseKeyField('Invalid column width key.'),
        int(MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH, 'Invalid column width value.'),
        {
          error: 'Invalid column widths.',
          adjust: clampColumnWidth,
        }
      ),
      filterMode: enumOf(FILTER_MODES, 'Invalid filter mode.'),
      filters: list(filter, {
        error: 'Invalid filters.',
        limit: 'maxFilters',
        ref: byProperty,
      }),
      hiddenProperties: list(databaseKeyField('Invalid hidden property id.'), {
        error: 'Invalid hidden properties.',
        limit: 'maxProperties',
        normalize: (ids) => [...new Set(ids.filter((id) => id !== TITLE_ID))],
        ref: (id, exists) => id !== TITLE_ID && exists(id),
      }),
      sorts: list(sort, {
        error: 'Invalid sorts.',
        limit: 'maxSorts',
        ref: byProperty,
        unique: (rule) => rule.propertyId,
        duplicate: 'Duplicate sort property.',
      }),
      datePropertyId: propertyRef('Invalid date property id.'),
      chartType: optional(enumOf(CHART_TYPES, 'Invalid chart type.'), 'bar'),
      chartAggregate: optional(
        enumOf(CHART_AGGREGATES, 'Invalid chart aggregate.'),
        'count'
      ),
      chartGroupBy: propertyRef('Invalid chart group property id.'),
      chartValueBy: propertyRef('Invalid chart value property id.'),
    },
    emptyViewConfig,
    'Expected a view config patch object.',
    DEFAULT_DATABASE_LIMITS
  );
}

const viewConfig =
  /*#__PURE__*/
  createViewConfigSchema();

/** Parse a stored JSON string or object into a sanitized `ViewConfig`. */
export function parseViewConfig(raw: unknown): ViewConfig {
  if (typeof raw !== 'string') return viewConfig.read(raw);
  try {
    return viewConfig.read(JSON.parse(raw));
  } catch {
    return emptyViewConfig();
  }
}

/** Validate and normalize a raw `ViewConfigPatch` payload. */
export function parseViewConfigPatch(
  raw: unknown,
  limits: Pick<
    DatabaseLimits,
    'maxFilters' | 'maxProperties' | 'maxSorts' | 'maxTextLength'
  > = DEFAULT_DATABASE_LIMITS
): DatabaseParseResult<ViewConfigPatch> {
  return viewConfig.patch(raw, limits);
}

/** Merge a `ViewConfigPatch` into an existing `ViewConfig`, pruning deleted properties. */
export function mergeViewConfig(
  current: ViewConfig,
  patch: ViewConfigPatch,
  properties?: DatabaseProperties
): ViewConfig {
  const merged = viewConfig.merge(current, patch);
  if (!properties) return merged;
  const byId = new Map(properties.map((property) => [property.id, property]));
  return viewConfig.prune(merged, (id, value) => {
    const property = byId.get(id);
    if (!property) return false;
    return (
      typeof value !== 'string' ||
      (value !== 'none' &&
        CALCULATION_OPERATORS_BY_TYPE[property.type].some((op) => op === value))
    );
  });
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

/** Compute the inverse `DatabaseViewPatch` that reverts `patch` against `beforeView`. */
export function invertViewPatch(
  beforeView: DatabaseView,
  patch: DatabaseViewPatch
): DatabaseViewPatch {
  return {
    ...(patch.configPatch !== undefined
      ? {
          configPatch: viewConfig.invert(beforeView.config, patch.configPatch),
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
  return viewConfig.merge(config, {});
}
