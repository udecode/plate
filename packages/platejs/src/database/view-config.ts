/** How a view of a table looks, and what it reads as a `ViewSpec`. */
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
} from '../core/record-schema';
import {
  type AggregateOp,
  type CellValue,
  columnId,
  type FieldPath,
  isStorableText,
  type PredicateIR,
  type ViewSpec,
} from './contract';
import { exactNumber } from './exact';
import {
  type BoardProperty,
  CALCULATION_OPERATORS_BY_TYPE,
  type CalculationOperator,
  CHART_AGGREGATES,
  CHART_TYPES,
  databaseKeyField,
  type DatabaseLayout,
  type DatabaseLimits,
  type DatabaseParseResult,
  type DatabaseProperties,
  type DatabaseProperty,
  type DatabaseView,
  DEFAULT_DATABASE_LIMITS,
  FILTER_MODES,
  FILTER_OPERATORS_BY_TYPE,
  type FilterOperator,
  type FilterRule,
  type GroupableProperty,
  isBoardProperty,
  isDate,
  isGroupableProperty,
  isReadOnlyPropertyType,
  isSelectProperty,
  MAX_NAME_LENGTH,
  MAX_TITLE_LENGTH,
  ok,
  parseCell,
  refuse,
  SORT_DIRECTIONS,
  type SortRule,
  TITLE_ID,
  type ViewConfig,
  type ViewConfigPatch,
} from './schema';

/** Minimum allowed column width in pixels. */
export const MIN_COLUMN_WIDTH = 80;
/** Maximum allowed column width in pixels. */
export const MAX_COLUMN_WIDTH = 640;
/** Default width in pixels for the title column. */
export const DEFAULT_TITLE_WIDTH = 256;
/** Default width in pixels for non-title columns. */
export const DEFAULT_COLUMN_WIDTH = 192;

/** Reads the name of a view. An empty one is null, and the view then shows the name of its layout. */
export function parseViewName(
  raw: unknown,
  maxLength = MAX_NAME_LENGTH
): DatabaseParseResult<string | null> {
  if (raw === null) return ok(null);
  if (typeof raw !== 'string') return refuse('Expected a string or null.');
  const name = raw.trim();
  return name.length <= maxLength && isStorableText(name)
    ? ok(name || null)
    : refuse('Invalid view name.');
}
/** Returns a blank view configuration with no filters, sorts, or overrides. */
export const emptyViewConfig = (): ViewConfig => ({
  calculations: {},
  columnWidths: {},
  filterMode: 'and',
  filters: [],
  hiddenProperties: [],
  sorts: [],
});
/** Clamps and rounds a column width to the allowed pixel range. */
export const clampColumnWidth = (width: number) =>
  Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(width)));

type Exists = (id: string) => boolean;
function createViewConfigSchema() {
  const filter = object<FilterRule>(
    {
      id: databaseKeyField('Invalid filter id.'),
      op: enumOf(
        Object.values(FILTER_OPERATORS_BY_TYPE).flat(),
        'Invalid filter operator.'
      ),
      propertyId: databaseKeyField('Invalid filter property.'),
      value: field<FilterRule['value']>((value, { maxTextLength = 0 }) => {
        if (value === undefined || value === null) return ok(value);
        if (typeof value === 'number' && Number.isFinite(value)) {
          return ok(value);
        }
        return typeof value === 'string' &&
          value.length <= maxTextLength &&
          isStorableText(value)
          ? ok(value)
          : refuse('Invalid filter value.');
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
    prune: (id: string | null | undefined, exists: Exists) =>
      id && exists(id) ? id : null,
  });
  const ref = ({ propertyId }: FilterRule | SortRule, exists: Exists) =>
    exists(propertyId);
  return record<ViewConfig, ViewConfigPatch>(
    {
      calculations: map<CalculationOperator>(
        databaseKeyField('Invalid calculation key.'),
        enumOf(
          Object.values(CALCULATION_OPERATORS_BY_TYPE).flat(),
          'Invalid calculation operator.'
        ),
        { error: 'Invalid calculations.', remove: 'none', tolerant: true }
      ),
      columnWidths: map(
        databaseKeyField('Invalid column width key.'),
        int(MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH, 'Invalid column width value.'),
        { error: 'Invalid column widths.', adjust: clampColumnWidth }
      ),
      filterMode: enumOf(FILTER_MODES, 'Invalid filter mode.'),
      filters: list(filter, {
        error: 'Invalid filters.',
        limit: 'maxFilters',
        ref,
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
        ref,
        unique: ({ propertyId }) => propertyId,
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

/** Reads what a host stored, as an object or as JSON. What does not fit gives an empty configuration. */
export function parseViewConfig(raw: unknown): ViewConfig {
  if (typeof raw !== 'string') return viewConfig.read(raw);
  try {
    return viewConfig.read(JSON.parse(raw));
  } catch {
    return emptyViewConfig();
  }
}
/** Reads a change that somebody sent. */
export const parseViewConfigPatch = (
  raw: unknown,
  limits: Pick<
    DatabaseLimits,
    'maxFilters' | 'maxProperties' | 'maxSorts' | 'maxTextLength'
  > = DEFAULT_DATABASE_LIMITS
): DatabaseParseResult<ViewConfigPatch> => viewConfig.patch(raw, limits);
/** With `properties`, it leaves out everything about a property that is gone. */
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
    if (!property || typeof value !== 'string') return !!property;
    const operators = CALCULATION_OPERATORS_BY_TYPE[property.type];
    return value !== 'none' && operators.some((op) => op === value);
  });
}

/** Partial update to a database view's layout, name, grouping, or config. */
export interface DatabaseViewPatch {
  readonly configPatch?: ViewConfigPatch;
  readonly groupBy?: string | null;
  readonly layout?: DatabaseLayout;
  readonly name?: string | null;
}
/** Applies a view patch and returns the updated database view. */
export const applyViewPatch = (
  view: DatabaseView,
  { configPatch, ...patch }: DatabaseViewPatch,
  properties?: DatabaseProperties
): DatabaseView => ({
  ...view,
  ...Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined)
  ),
  config: configPatch
    ? mergeViewConfig(view.config, configPatch, properties)
    : view.config,
});
/** The change that takes one back, made from the view right before it. */
export const invertViewPatch = (
  { config, groupBy, layout, name }: DatabaseView,
  patch: DatabaseViewPatch
): DatabaseViewPatch => ({
  ...(patch.configPatch && {
    configPatch: viewConfig.invert(config, patch.configPatch),
  }),
  ...(patch.groupBy !== undefined && { groupBy }),
  ...(patch.layout !== undefined && { layout }),
  ...(patch.name !== undefined && { name }),
});
const PATCH_LABELS: Readonly<
  Record<
    Exclude<keyof (DatabaseViewPatch & ViewConfigPatch), 'configPatch'>,
    string
  >
> = {
  layout: 'Change view layout',
  name: 'Rename view',
  groupBy: 'Change view grouping',
  filters: 'Update view filters',
  filterMode: 'Update view filters',
  sorts: 'Update view sorting',
  hiddenProperties: 'Toggle visible properties',
  columnWidths: 'Resize column',
  calculations: 'Update column calculation',
  datePropertyId: 'Change calendar date property',
  chartType: 'Update chart settings',
  chartAggregate: 'Update chart settings',
  chartGroupBy: 'Update chart settings',
  chartValueBy: 'Update chart settings',
};
/** What an undo menu calls a change of a view, and which later change continues it, such as a second one of one width. */
export function describeViewPatch(
  viewId: string,
  { configPatch = {}, ...patch }: DatabaseViewPatch
): Readonly<{ label: string; mergeKey?: string }> {
  const changed = Object.entries({ ...configPatch, ...patch }).filter(
    ([, value]) => value !== undefined
  );
  const names = Object.entries(PATCH_LABELS);
  const label =
    names.find(([name]) => changed.some(([key]) => key === name))?.[1] ??
    'Update view';
  const [only, other] = changed;
  if (!only || other) return { label };
  const [key, value] = only;
  const isMap = key === 'columnWidths' || key === 'calculations';
  const columns = isMap ? Object.keys(value ?? {}) : [''];
  return columns.length === 1
    ? { label, mergeKey: ['db:view', viewId, key, ...columns].join('\0') }
    : { label };
}

/** Returns the view name, falling back to its capitalized layout name. */
export const viewDisplayName = ({
  layout,
  name,
}: Pick<DatabaseView, 'layout' | 'name'>): string =>
  name?.trim() || `${layout[0].toUpperCase()}${layout.slice(1)}`;

const named = (properties: DatabaseProperties, id: string | null) =>
  properties.find((property) => property.id === id);
/** The property that makes the columns of a board. Without a choice, it is the first that can. */
export function boardProperty(
  properties: DatabaseProperties,
  { groupBy }: Pick<DatabaseView, 'groupBy'>
): BoardProperty | null {
  const chosen = named(properties, groupBy);
  if (isBoardProperty(chosen)) return chosen;
  return properties.find(isBoardProperty) ?? null;
}
/** The property that groups the rows. A calendar, a timeline and a chart have none. */
export function groupProperty(
  properties: DatabaseProperties,
  view: Pick<DatabaseView, 'groupBy' | 'layout'>
): GroupableProperty | null {
  if (view.layout === 'board') return boardProperty(properties, view);
  if (['calendar', 'chart', 'timeline'].includes(view.layout)) return null;
  const chosen = named(properties, view.groupBy);
  return isGroupableProperty(chosen) ? chosen : null;
}
type Configured = Pick<DatabaseView, 'config'>;
/** Returns properties not hidden in the given view configuration. */
export function visibleProperties(
  [title, ...values]: DatabaseProperties,
  { config }: Configured
): DatabaseProperties {
  const hidden = new Set(config.hiddenProperties);
  return [title, ...values.filter(({ id }) => !hidden.has(id))];
}
const own = <T>(values: Readonly<Record<string, T>>, id: string) =>
  Object.hasOwn(values, id) ? values[id] : undefined;
/** Returns the configured or default pixel width for a property column. */
export const columnWidth = (id: string, { config }: Configured): number =>
  own(config.columnWidths, id) ??
  (id === TITLE_ID ? DEFAULT_TITLE_WIDTH : DEFAULT_COLUMN_WIDTH);
/** Returns the footer calculation operator configured for a property column. */
export const columnCalculation = (
  id: string,
  { config }: Configured
): CalculationOperator => own(config.calculations, id) ?? 'none';
/** Where a property goes among all of them when it moves past the next one that shows. Null at the end. */
export function moveVisiblePropertyIndex(
  [, ...values]: DatabaseProperties,
  hiddenProperties: readonly string[],
  propertyId: string,
  direction: 'left' | 'right'
): number | null {
  const visible = values.filter(({ id }) => !hiddenProperties.includes(id));
  const at = visible.findIndex(({ id }) => id === propertyId);
  const neighbor = visible[at + (direction === 'left' ? -1 : 1)];
  return at === -1 || !neighbor ? null : values.indexOf(neighbor);
}

const WITHOUT_VALUE = new Set<FilterOperator>([
  'is_checked',
  'is_empty',
  'is_not_empty',
  'is_unchecked',
]);
/** Returns whether a filter operator requires a comparison value. */
export const filterNeedsValue = (op: FilterOperator) => !WITHOUT_VALUE.has(op);
/** Whether somebody still fills the rule in. It passes every row until then. */
const isIncomplete = ({ op, value }: FilterRule) =>
  filterNeedsValue(op) && String(value ?? '').trim() === '';
/** People also write a comma before the digits. */
const numberOf = (value: FilterRule['value']) =>
  exactNumber(String(value).trim().replaceAll(',', '.'));

const TRUE: PredicateIR = { kind: 'bool', value: true };
/** An unknown answer is false in a filter, but the negated operators keep empty cells. */
const orEmpty = (path: FieldPath, item: PredicateIR): PredicateIR => ({
  kind: 'or',
  items: [{ kind: 'null', op: 'isNull', path }, item],
});
/** One rule in the predicate language. An operator that the type does not have passes every row. */
function lowerRule(
  { op, value }: FilterRule,
  property: DatabaseProperty
): PredicateIR {
  const { id, type } = property;
  const path = [id];
  if (!FILTER_OPERATORS_BY_TYPE[type].includes(op)) return TRUE;
  if (op === 'is_checked' || op === 'is_unchecked') {
    return { kind: 'cmp', op: 'eq', path, value: op === 'is_checked' };
  }
  if (op === 'is_empty') return { kind: 'null', op: 'isNull', path };
  if (op === 'is_not_empty') return { kind: 'null', op: 'isNotNull', path };
  const isNegated = op === 'is_not' || op === 'not_contains';
  if (isSelectProperty(property)) {
    const option = property.options.find((each) => each.id === value);
    if (!option) return TRUE;
    const values = [option.id];
    const item = { kind: 'arr', op: 'hasAny', path, values } as const;
    return isNegated ? orEmpty(path, { kind: 'not', item }) : item;
  }
  const isTime = type === 'date' || isReadOnlyPropertyType(type);
  if (op === 'before' || op === 'after' || isTime) {
    const day = String(value);
    if (!isDate(day)) return TRUE;
    if (op === 'before' || op === 'after') {
      return { kind: 'date', op, path, value: day };
    }
    return {
      kind: 'and',
      items: [
        { kind: 'date', op: 'onOrAfter', path, value: day },
        { kind: 'date', op: 'onOrBefore', path, value: day },
      ],
    };
  }
  const text = String(value).trim();
  if (op === 'contains' || op === 'not_contains') {
    const item = {
      kind: 'str',
      op: 'contains',
      path,
      value: text,
      fold: true,
    } as const;
    return isNegated ? orEmpty(path, { kind: 'not', item }) : item;
  }
  if (op === 'is' || op === 'is_not') {
    const item = { kind: 'cmp', path, value: text, fold: true } as const;
    return isNegated
      ? orEmpty(path, { ...item, op: 'neq' })
      : { ...item, op: 'eq' };
  }
  const number = numberOf(value);
  if (number === null) return { kind: 'bool', value: op === 'neq' };
  const item: PredicateIR = { kind: 'cmp', op, path, value: number };
  return op === 'neq' ? orEmpty(path, item) : item;
}

/** The calculations that a live view keeps up to date by itself. */
const AGGREGATES: Partial<Record<CalculationOperator, AggregateOp>> = {
  average: 'avg',
  count_not_empty: 'count',
  max: 'max',
  median: 'median',
  min: 'min',
  sum: 'sum',
};
/** What a view reads, for `createViews`. What a person adds for themselves goes into `extra`. */
export function viewSpecFromConfig(
  view: Pick<DatabaseView, 'config' | 'groupBy' | 'layout'>,
  properties: DatabaseProperties,
  extra: Pick<ViewSpec, 'guard' | 'pinned' | 'search'> = {}
): ViewSpec {
  const { calculations, filterMode, filters, sorts } = view.config;
  const items = filters.flatMap((rule) => {
    const property = named(properties, rule.propertyId);
    return property && !isIncomplete(rule) ? [lowerRule(rule, property)] : [];
  });
  const groupBy = columnId(groupProperty(properties, view)?.id);
  return {
    ...extra,
    ...(items.length && { filter: { kind: filterMode, items } }),
    ...(groupBy && { groupBy }),
    sorts: sorts.flatMap(({ direction, propertyId }) => {
      const column = columnId(propertyId);
      return column ? [{ column, direction }] : [];
    }),
    aggregates: Object.entries(calculations).flatMap(([id, name]) => {
      const [column, op] = [columnId(id), AGGREGATES[name]];
      return column && op ? [{ column, op }] : [];
    }),
  };
}

/** The value that a new row needs to pass a rule. Null has to stay empty, and undefined says nothing. */
function valueFor(
  property: DatabaseProperty,
  { op, value }: FilterRule
): CellValue | null | undefined {
  if (op === 'is_checked') return true;
  if (op === 'is_unchecked') return null;
  const isMany = property.type === 'person' || property.type === 'multi-select';
  const isNumber = property.type === 'number';
  if (op !== (isNumber ? 'eq' : isMany ? 'contains' : 'is')) return undefined;
  if (property.type === 'title') {
    const isTitle =
      typeof value === 'string' &&
      value.length <= MAX_TITLE_LENGTH &&
      isStorableText(value);
    return isTitle ? value : undefined;
  }
  const isList = isMany || isBoardProperty(property);
  try {
    const input = isList ? [String(value).trim()] : value;
    return parseCell(property, isNumber ? numberOf(value) : input) ?? undefined;
  } catch {
    return undefined;
  }
}
/** What a new row starts with, so that the filters of the view show it. Rules that ask for two values say nothing. */
export function defaultRowValuesForFilters(
  properties: DatabaseProperties,
  { config: { filterMode, filters } }: Configured
): { cells: Record<string, CellValue>; title?: string } {
  if (filterMode !== 'and') return { cells: {} };
  const wanted = new Map<string, CellValue | null>();
  const conflicts = new Set<string>();
  for (const rule of filters) {
    const property = named(properties, rule.propertyId);
    if (!property || isIncomplete(rule)) continue;
    const { id, type } = property;
    const [before, value] = [wanted.get(id), valueFor(property, rule)];
    if (value === undefined) continue;
    if (before === undefined) wanted.set(id, value);
    else if (type === 'multi-select') {
      wanted.set(id, [...new Set([before, value].flat().map(String))]);
    } else if (JSON.stringify(before) !== JSON.stringify(value)) {
      conflicts.add(id);
    }
  }
  const { [TITLE_ID]: title, ...cells } = Object.fromEntries(
    [...wanted].flatMap(([id, value]) =>
      value === null || conflicts.has(id) ? [] : [[id, value] as const]
    )
  );
  return { cells, ...(typeof title === 'string' && { title }) };
}
