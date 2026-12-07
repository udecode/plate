import { customAlphabet } from 'nanoid';

/** Supported palette keys for select and multi-select option pills. */
export const OPTION_COLORS = [
  'gray',
  'brown',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink',
  'red',
] as const;

/** Supported non-title database property types. */
export const VALUE_TYPES = [
  'text',
  'number',
  'select',
  'multi-select',
  'status',
  'date',
  'person',
  'files',
  'checkbox',
  'url',
  'created-time',
  'edited-time',
] as const;

/** Supported visual layout modes for a database view. */
export const DATABASE_LAYOUTS = [
  'table',
  'board',
  'gallery',
  'list',
  'calendar',
  'timeline',
  'chart',
] as const;

/** Supported chart rendering modes for a chart database view. */
export const CHART_TYPES = ['bar', 'donut', 'line'] as const;

/** Supported aggregation modes for a chart database view. */
export const CHART_AGGREGATES = ['count', 'sum', 'average'] as const;

/** Default maximum number of non-title properties in a database. */
export const MAX_PROPERTIES = 50;
/** Default maximum number of options per select or multi-select property. */
export const MAX_OPTIONS = 100;
/** Default maximum character length for property, option, and view names. */
export const MAX_NAME_LENGTH = 100;
/** Default maximum character length for text and URL cell values. */
export const MAX_TEXT_LENGTH = 2000;
/** Default maximum number of cell and title values mutated in one write. */
export const MAX_WRITE_CELLS = 10_000;
/** Default maximum serialized byte size for a single database write payload. */
export const MAX_WRITE_BYTES = 2 * 1024 * 1024;
/** Default maximum number of rows created, trashed, or restored in one write. */
export const MAX_NEW_ROWS = 100;
/** Default maximum character length for a row title. */
export const MAX_TITLE_LENGTH = 256;
/** Default maximum number of views allowed on a single database. */
export const MAX_VIEWS = 20;
/** Default maximum number of filter rules in a single view. */
export const MAX_FILTERS = 20;
/** Default maximum number of sort rules in a single view. */
export const MAX_SORTS = 10;
/** Minimum persisted column width in pixels. */
export const MIN_COLUMN_WIDTH = 80;
/** Maximum persisted column width in pixels. */
export const MAX_COLUMN_WIDTH = 640;
/** Default width in pixels for the primary title column. */
export const DEFAULT_TITLE_WIDTH = 256;
/** Default width in pixels for non-title columns. */
export const DEFAULT_COLUMN_WIDTH = 192;

/** Configurable schema, payload, and view size limits for database validation. */
export type DatabaseLimits = {
  maxFilters: number;
  maxNameLength: number;
  maxNewRows: number;
  maxOptions: number;
  maxProperties: number;
  maxSorts: number;
  maxTextLength: number;
  maxTitleLength: number;
  maxViews: number;
  maxWriteBytes: number;
  maxWriteCells: number;
};

/** Default `DatabaseLimits` used when callers omit custom bounds. */
export const DEFAULT_DATABASE_LIMITS: Readonly<DatabaseLimits> = {
  maxFilters: MAX_FILTERS,
  maxNameLength: MAX_NAME_LENGTH,
  maxNewRows: MAX_NEW_ROWS,
  maxOptions: MAX_OPTIONS,
  maxProperties: MAX_PROPERTIES,
  maxSorts: MAX_SORTS,
  maxTextLength: MAX_TEXT_LENGTH,
  maxTitleLength: MAX_TITLE_LENGTH,
  maxViews: MAX_VIEWS,
  maxWriteBytes: MAX_WRITE_BYTES,
  maxWriteCells: MAX_WRITE_CELLS,
};

/** Supported boolean combinators for combining view filter rules (`and` or `or`). */
export const FILTER_MODES = ['and', 'or'] as const;
/** Supported sort ordering directions (`asc` or `desc`). */
export const SORT_DIRECTIONS = ['asc', 'desc'] as const;
/** All supported filter comparison operators. */
export const FILTER_OPERATORS = [
  'contains',
  'not_contains',
  'is',
  'is_not',
  'is_empty',
  'is_not_empty',
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'is_checked',
  'is_unchecked',
  'before',
  'after',
] as const;

/** All supported column footer summary calculation operators. */
export const CALCULATION_OPERATORS = [
  'none',
  'count_all',
  'count_values',
  'count_unique',
  'count_empty',
  'count_not_empty',
  'percent_empty',
  'percent_not_empty',
  'sum',
  'average',
  'median',
  'min',
  'max',
  'range',
  'checked',
  'unchecked',
  'percent_checked',
  'percent_unchecked',
  'earliest_date',
  'latest_date',
] as const;

/** Boolean combinator applied across a view's filter rules. */
export type FilterMode = (typeof FILTER_MODES)[number];
/** Sort ordering direction (`asc` or `desc`). */
export type SortDirection = (typeof SORT_DIRECTIONS)[number];
/** Union of supported filter comparison operators. */
export type FilterOperator = (typeof FILTER_OPERATORS)[number];
/** Union of supported column footer summary calculation operators. */
export type CalculationOperator = (typeof CALCULATION_OPERATORS)[number];
/** Union of supported select option color keys. */
export type OptionColor = (typeof OPTION_COLORS)[number];
/** Union of supported non-title database property types. */
export type ValueType = (typeof VALUE_TYPES)[number];
/** Property type discriminator for option-backed columns (`select`, `multi-select`, or `status`). */
export type SelectType = 'multi-select' | 'select' | 'status';
/** Chart visual mode for chart views. */
export type ChartType = (typeof CHART_TYPES)[number];
/** Chart aggregation operator for chart views. */
export type ChartAggregate = (typeof CHART_AGGREGATES)[number];

/** Discriminated success or error result returned by runtime database parsers. */
export type DatabaseParseResult<T> =
  | { ok: true; value: T }
  | { error: string; ok: false };

const BASE58_ALPHABET =
  '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const generateBase58Id = customAlphabet(BASE58_ALPHABET, 16);

const DATABASE_KEY_REGEX = /^[\w-]{1,32}$/;
const DATABASE_NEW_ROW_ID_REGEX = /^[1-9A-HJ-NP-Za-km-z]{16}$/;

const OPTION_COLOR_SET = new Set<string>(OPTION_COLORS);
const VALUE_TYPE_SET = new Set<string>(VALUE_TYPES);
const DATABASE_LAYOUT_SET = new Set<string>(DATABASE_LAYOUTS);
const CHART_TYPE_SET = new Set<string>(CHART_TYPES);
const CHART_AGGREGATE_SET = new Set<string>(CHART_AGGREGATES);
const FILTER_MODE_SET = new Set<string>(FILTER_MODES);
const SORT_DIRECTION_SET = new Set<string>(SORT_DIRECTIONS);
const FILTER_OPERATOR_SET = new Set<string>(FILTER_OPERATORS);
const CALCULATION_OPERATOR_SET = new Set<string>(CALCULATION_OPERATORS);
/** Supported AI autofill preset actions for database properties. */
export const DATABASE_AUTOFILL_ACTIONS = [
  'summarize',
  'key-info',
  'keywords',
  'translate',
  'custom',
] as const;

/** Requested AI autofill mode for a target property. */
export type DatabaseAutofillAction = (typeof DATABASE_AUTOFILL_ACTIONS)[number];

/** Default target language used when a `translate` rule omits one. */
export const DEFAULT_AUTOFILL_LANGUAGE = 'Spanish';

const AUTOFILL_ACTION_SET = new Set<string>(DATABASE_AUTOFILL_ACTIONS);

/** Check whether a raw value is a supported `DatabaseLayout`. */
export const isDatabaseLayout = (value: unknown): value is DatabaseLayout =>
  typeof value === 'string' && DATABASE_LAYOUT_SET.has(value);

/** Check whether a property type is computed from row metadata and read-only. */
export const isReadOnlyPropertyType = (type: ValueType): boolean =>
  type === 'created-time' || type === 'edited-time';

/** Default starter options for newly created `status` properties. */
export const defaultStatusOptions = (): SelectOption[] => [
  { color: 'gray', id: createDatabaseKey(), name: 'Not started' },
  { color: 'blue', id: createDatabaseKey(), name: 'In progress' },
  { color: 'green', id: createDatabaseKey(), name: 'Done' },
];

/** Mint a URL-safe 16-character base58 identifier valid for keys and new rows. */
export const createDatabaseKey = (): string => generateBase58Id();

/** Check whether a value is a valid property, option, filter, or config key. */
export const isDatabaseKey = (value: unknown): value is string =>
  typeof value === 'string' &&
  value !== '__proto__' &&
  DATABASE_KEY_REGEX.test(value);

/** Check whether a value is a valid 16-character base58 new-row identifier. */
export const isDatabaseNewRowId = (value: unknown): value is string =>
  typeof value === 'string' && DATABASE_NEW_ROW_ID_REGEX.test(value);

/** Check whether a string contains no disallowed control characters or lone surrogates. */
export const isStorableText = (value: string) =>
  !value.includes('\u0000') && value.isWellFormed();

/** Reserved property ID for the primary title column present in every database. */
export const TITLE_ID = 'title';

/** Named, colored choice belonging to a select or multi-select property. */
export type SelectOption = {
  color: OptionColor;
  id: string;
  name: string;
};

/** Primary title property definition anchored at index 0 of `DatabaseProperties`. */
export type TitleProperty = {
  id: typeof TITLE_ID;
  name: string;
  type: 'title';
};

/** Optional AI autofill configuration stored on a database property. */
export type DatabasePropertyAI = {
  action: DatabaseAutofillAction;
  autoUpdate?: boolean;
  prompt?: string;
  targetLanguage?: string;
};

/** Union of all non-title database property definitions. */
export type ValueProperty = {
  id: string;
  name: string;
  options: readonly SelectOption[];
  type: ValueType;
  ai?: DatabasePropertyAI;
};

/** Database property definition carrying an ordered list of `SelectOption` values. */
export type SelectProperty = ValueProperty & { type: SelectType };
/** Ordered database schema tuple starting with the `TitleProperty` followed by value properties. */
export type DatabaseProperties = readonly [TitleProperty, ...ValueProperty[]];

/** Stored non-empty value for a non-title database cell. */
export type Cell = number | string | true | readonly string[];
/** Map of property ID to stored `Cell` value on a database row. */
export type Cells = Readonly<Record<string, Cell>>;

/** Sparse row mutation targeting a row's title and/or specific cell keys. */
export type DatabaseRowValues = {
  rowId: string;
  cells?: Record<string, Cell | null>;
  title?: string | null;
};

/** Formatted display representation of a single database cell. */
export type CellView =
  | { type: 'checkbox'; value: boolean }
  | {
      type: 'created-time' | 'date' | 'edited-time' | 'text' | 'url';
      value: string | null;
    }
  | { type: 'files' | 'person'; value: readonly string[] }
  | { type: 'multi-select'; value: readonly SelectOption[] }
  | { type: 'number'; value: number | null }
  | { type: 'select' | 'status'; value: SelectOption | null };

/** Map of property type to the filter operators valid for that column. */
export const FILTER_OPERATORS_BY_TYPE: Readonly<
  Record<'title' | ValueType, readonly FilterOperator[]>
> = {
  checkbox: ['is_checked', 'is_unchecked'],
  'created-time': ['is', 'before', 'after'],
  date: ['is', 'before', 'after', 'is_empty', 'is_not_empty'],
  'edited-time': ['is', 'before', 'after'],
  files: ['contains', 'not_contains', 'is_empty', 'is_not_empty'],
  'multi-select': ['contains', 'not_contains', 'is_empty', 'is_not_empty'],
  number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'is_empty', 'is_not_empty'],
  person: ['contains', 'not_contains', 'is_empty', 'is_not_empty'],
  select: ['is', 'is_not', 'is_empty', 'is_not_empty'],
  status: ['is', 'is_not', 'is_empty', 'is_not_empty'],
  text: [
    'contains',
    'not_contains',
    'is',
    'is_not',
    'is_empty',
    'is_not_empty',
  ],
  title: [
    'contains',
    'not_contains',
    'is',
    'is_not',
    'is_empty',
    'is_not_empty',
  ],
  url: ['contains', 'not_contains', 'is', 'is_not', 'is_empty', 'is_not_empty'],
};

const BASE_CALCULATIONS: readonly CalculationOperator[] = [
  'none',
  'count_all',
  'count_values',
  'count_unique',
  'count_empty',
  'count_not_empty',
  'percent_empty',
  'percent_not_empty',
];

/** Map of property type to the summary calculation operators valid for that column. */
export const CALCULATION_OPERATORS_BY_TYPE: Readonly<
  Record<'title' | ValueType, readonly CalculationOperator[]>
> = {
  checkbox: [
    'none',
    'count_all',
    'checked',
    'unchecked',
    'percent_checked',
    'percent_unchecked',
  ],
  'created-time': [...BASE_CALCULATIONS, 'earliest_date', 'latest_date'],
  date: [...BASE_CALCULATIONS, 'earliest_date', 'latest_date'],
  'edited-time': [...BASE_CALCULATIONS, 'earliest_date', 'latest_date'],
  files: BASE_CALCULATIONS,
  'multi-select': BASE_CALCULATIONS,
  number: [
    ...BASE_CALCULATIONS,
    'sum',
    'average',
    'median',
    'min',
    'max',
    'range',
  ],
  person: BASE_CALCULATIONS,
  select: BASE_CALCULATIONS,
  status: BASE_CALCULATIONS,
  text: BASE_CALCULATIONS,
  title: BASE_CALCULATIONS,
  url: BASE_CALCULATIONS,
};

/** Single predicate filtering rows by a property, operator, and optional target value. */
export type FilterRule = {
  id: string;
  op: FilterOperator;
  propertyId: string;
  value?: number | string | null;
};

/** Single ordering rule sorting rows by a property and direction. */
export type SortRule = {
  direction: SortDirection;
  propertyId: string;
};

/** Map of property ID to selected footer `CalculationOperator`. */
export type ColumnCalculations = Readonly<Record<string, CalculationOperator>>;

/** Persisted per-view configuration for filters, sorts, widths, hidden columns, calculations, and chart/date settings. */
export type ViewConfig = {
  calculations: ColumnCalculations;
  columnWidths: Record<string, number>;
  filterMode: FilterMode;
  filters: readonly FilterRule[];
  hiddenProperties: readonly string[];
  sorts: readonly SortRule[];
  chartAggregate?: ChartAggregate;
  chartGroupBy?: string | null;
  chartType?: ChartType;
  chartValueBy?: string | null;
  datePropertyId?: string | null;
};

/** Partial update applied to a `ViewConfig` via `mergeViewConfig`. */
export type ViewConfigPatch = {
  calculations?: Record<string, CalculationOperator | null>;
  chartAggregate?: ChartAggregate;
  chartGroupBy?: string | null;
  chartType?: ChartType;
  chartValueBy?: string | null;
  columnWidths?: Record<string, number | null>;
  datePropertyId?: string | null;
  filterMode?: FilterMode;
  filters?: readonly FilterRule[];
  hiddenProperties?: readonly string[];
  sorts?: readonly SortRule[];
};

/** Supported visual layout mode for a database view. */
export type DatabaseLayout = (typeof DATABASE_LAYOUTS)[number];

/** Saved database view definition with layout, ordering position, optional grouping, and config. */
export type DatabaseView = {
  config: ViewConfig;
  groupBy: string | null;
  id: string;
  layout: DatabaseLayout;
  name: string | null;
  position: number;
};

/** Workspace person candidate shown in `person` property pickers. */
export type DatabasePerson = {
  id: string;
  name: string;
  image?: string | null;
};

/** Reusable row template stored on a database for `+ New` split-menu creation. */
export type DatabaseRowTemplate = {
  cells: Cells;
  icon: string | null;
  id: string;
  name: string;
  isDefault?: boolean;
};

/** Compact summary of an available database for linked-view source pickers. */
export type DatabaseSummary = {
  icon: string | null;
  id: string;
  title: string | null;
  views: ReadonlyArray<{
    id: string;
    layout: DatabaseLayout;
    name: string | null;
  }>;
};

/** Single record in a database snapshot with title, cells, and timestamps. */
export type DatabaseRow = {
  canOpen: boolean;
  cells: Cells;
  createdAt: Date;
  icon: string | null;
  id: string;
  title: string | null;
  updatedAt: Date;
};

/** Complete point-in-time read model of a database's properties, views, rows, templates, and caller role. */
export type DatabaseSnapshot = {
  icon: string | null;
  id: string;
  properties: DatabaseProperties;
  role: 'editor' | 'owner' | 'reader';
  rows: readonly DatabaseRow[];
  title: string | null;
  views: readonly [DatabaseView, ...DatabaseView[]];
  parentDocumentId?: string | null;
  people?: readonly DatabasePerson[];
  templates?: readonly DatabaseRowTemplate[];
};

/** Discriminated schema mutation for adding, renaming, reordering, deleting, or editing properties and options. */
export type SchemaChange =
  | { property: ValueProperty; type: 'addProperty' }
  | { name: string; propertyId: string; type: 'renameProperty' }
  | { propertyId: string; type: 'deleteProperty' }
  | { propertyId: string; to: ValueType; type: 'changeType' }
  | { index: number; propertyId: string; type: 'moveProperty' }
  | { option: SelectOption; propertyId: string; type: 'addOption' }
  | {
      optionId: string;
      propertyId: string;
      type: 'updateOption';
      color?: OptionColor;
      name?: string;
    }
  | { optionId: string; propertyId: string; type: 'deleteOption' }
  | {
      ai: DatabasePropertyAI | null;
      propertyId: string;
      type: 'setPropertyAI';
    };

/** Schema option addition needed before writing pasted select or multi-select values. */
export type AddOption = Extract<SchemaChange, { type: 'addOption' }>;

/** Validation error thrown when a schema change or cell write violates database invariants. */
export class DatabaseModelError extends Error {
  override name = 'DatabaseModelError';
}

const ok = <T>(value: T): DatabaseParseResult<T> => ({ ok: true, value });
const fail = (error: string): DatabaseParseResult<never> => ({
  error,
  ok: false,
});

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseName = (
  raw: unknown,
  maxLength = MAX_NAME_LENGTH
): DatabaseParseResult<string> => {
  if (typeof raw !== 'string') return fail('Expected a string name.');
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    return fail('Name length is out of range.');
  }
  if (!isStorableText(trimmed)) return fail('Name contains invalid text.');

  return ok(trimmed);
};

/** Validate and normalize a raw `SelectOption` value without external schema libraries. */
export function parseSelectOption(
  raw: unknown,
  maxNameLength = MAX_NAME_LENGTH
): DatabaseParseResult<SelectOption> {
  if (!isPlainRecord(raw)) return fail('Expected an option object.');
  if (typeof raw.color !== 'string' || !OPTION_COLOR_SET.has(raw.color)) {
    return fail('Invalid option color.');
  }
  if (!isDatabaseKey(raw.id)) return fail('Invalid option id.');
  const parsedName = parseName(raw.name, maxNameLength);
  if (!parsedName.ok) return parsedName;

  return ok({
    color: raw.color as OptionColor,
    id: raw.id,
    name: parsedName.value,
  });
}

function parsePropertyAI(
  raw: unknown,
  maxTextLength = MAX_TEXT_LENGTH
): DatabaseParseResult<DatabasePropertyAI> {
  if (!isPlainRecord(raw)) return fail('Expected an AI config object.');
  if (typeof raw.action !== 'string' || !AUTOFILL_ACTION_SET.has(raw.action)) {
    return fail('Invalid AI autofill action.');
  }

  let prompt: string | undefined;
  if (raw.prompt !== undefined) {
    if (
      typeof raw.prompt !== 'string' ||
      raw.prompt.length > maxTextLength ||
      !isStorableText(raw.prompt)
    ) {
      return fail('Invalid AI prompt.');
    }
    const trimmed = raw.prompt.trim();
    if (trimmed.length > 0) prompt = trimmed;
  }

  let targetLanguage: string | undefined;
  if (raw.targetLanguage !== undefined) {
    if (
      typeof raw.targetLanguage !== 'string' ||
      raw.targetLanguage.length > MAX_NAME_LENGTH ||
      !isStorableText(raw.targetLanguage)
    ) {
      return fail('Invalid AI target language.');
    }
    const trimmed = raw.targetLanguage.trim();
    if (trimmed.length > 0) targetLanguage = trimmed;
  }

  let autoUpdate: true | undefined;
  if (raw.autoUpdate !== undefined) {
    if (typeof raw.autoUpdate !== 'boolean') {
      return fail('Invalid AI auto-update flag.');
    }
    if (raw.autoUpdate) autoUpdate = true;
  }

  return ok({
    action: raw.action as DatabaseAutofillAction,
    ...(autoUpdate ? { autoUpdate } : {}),
    ...(prompt !== undefined ? { prompt } : {}),
    ...(targetLanguage !== undefined ? { targetLanguage } : {}),
  });
}

/** Validate and normalize a raw non-title `ValueProperty`, defaulting missing `options` to `[]`. */
export function parseValueProperty(
  raw: unknown,
  limits: Pick<
    DatabaseLimits,
    'maxNameLength' | 'maxOptions'
  > = DEFAULT_DATABASE_LIMITS
): DatabaseParseResult<ValueProperty> {
  if (!isPlainRecord(raw)) return fail('Expected a property object.');
  if (!isDatabaseKey(raw.id)) return fail('Invalid property id.');
  const parsedName = parseName(raw.name, limits.maxNameLength);
  if (!parsedName.ok) return parsedName;
  if (typeof raw.type !== 'string' || !VALUE_TYPE_SET.has(raw.type)) {
    return fail('Invalid property type.');
  }

  const options: SelectOption[] = [];

  if (raw.options !== undefined) {
    if (!Array.isArray(raw.options) || raw.options.length > limits.maxOptions) {
      return fail('Invalid property options.');
    }
    const seen = new Set<string>();
    for (const entry of raw.options) {
      const parsedOption = parseSelectOption(entry, limits.maxNameLength);
      if (!parsedOption.ok) return parsedOption;
      if (seen.has(parsedOption.value.id)) {
        return fail('Duplicate option id.');
      }
      seen.add(parsedOption.value.id);
      options.push(parsedOption.value);
    }
  }

  let ai: DatabasePropertyAI | undefined;
  if (raw.ai !== undefined && raw.ai !== null) {
    const parsedAI = parsePropertyAI(raw.ai);
    if (!parsedAI.ok) return parsedAI;
    ai = parsedAI.value;
  }

  return ok({
    ...(ai ? { ai } : {}),
    id: raw.id,
    name: parsedName.value,
    options,
    type: raw.type as ValueType,
  });
}

/** Validate and normalize a raw `DatabaseProperties` array starting with the title column. */
export function parseDatabaseProperties(
  raw: unknown,
  limits: Pick<
    DatabaseLimits,
    'maxNameLength' | 'maxOptions' | 'maxProperties'
  > = DEFAULT_DATABASE_LIMITS
): DatabaseParseResult<DatabaseProperties> {
  if (
    !Array.isArray(raw) ||
    raw.length === 0 ||
    raw.length > limits.maxProperties + 1
  ) {
    return fail('Invalid properties list.');
  }
  const first = raw[0];
  if (
    !isPlainRecord(first) ||
    first.id !== TITLE_ID ||
    first.type !== 'title'
  ) {
    return fail('First property must be the title property.');
  }
  const titleName = parseName(first.name, limits.maxNameLength);
  if (!titleName.ok) return titleName;

  const rest: ValueProperty[] = [];
  for (let index = 1; index < raw.length; index += 1) {
    const parsedProperty = parseValueProperty(raw[index], limits);
    if (!parsedProperty.ok) return parsedProperty;
    rest.push(parsedProperty.value);
  }

  return ok([{ id: TITLE_ID, name: titleName.value, type: 'title' }, ...rest]);
}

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

/** Validate and normalize a raw `SchemaChange` mutation payload. */
export function parseSchemaChange(
  raw: unknown,
  limits: Pick<
    DatabaseLimits,
    'maxNameLength' | 'maxOptions'
  > = DEFAULT_DATABASE_LIMITS
): DatabaseParseResult<SchemaChange> {
  if (!isPlainRecord(raw) || typeof raw.type !== 'string') {
    return fail('Expected a schema change object.');
  }

  switch (raw.type) {
    case 'addProperty': {
      const property = parseValueProperty(raw.property, limits);
      if (!property.ok) return property;

      return ok({ property: property.value, type: 'addProperty' });
    }
    case 'renameProperty': {
      if (!isDatabaseKey(raw.propertyId)) return fail('Invalid property id.');
      const parsedName = parseName(raw.name, limits.maxNameLength);
      if (!parsedName.ok) return parsedName;

      return ok({
        name: parsedName.value,
        propertyId: raw.propertyId,
        type: 'renameProperty',
      });
    }
    case 'deleteProperty': {
      if (!isDatabaseKey(raw.propertyId)) return fail('Invalid property id.');

      return ok({ propertyId: raw.propertyId, type: 'deleteProperty' });
    }
    case 'changeType': {
      if (!isDatabaseKey(raw.propertyId)) return fail('Invalid property id.');
      if (typeof raw.to !== 'string' || !VALUE_TYPE_SET.has(raw.to)) {
        return fail('Invalid target property type.');
      }

      return ok({
        propertyId: raw.propertyId,
        to: raw.to as ValueType,
        type: 'changeType',
      });
    }
    case 'moveProperty': {
      if (!isDatabaseKey(raw.propertyId)) return fail('Invalid property id.');
      if (
        typeof raw.index !== 'number' ||
        !Number.isInteger(raw.index) ||
        raw.index < 0
      ) {
        return fail('Invalid property index.');
      }

      return ok({
        index: raw.index,
        propertyId: raw.propertyId,
        type: 'moveProperty',
      });
    }
    case 'addOption': {
      if (!isDatabaseKey(raw.propertyId)) return fail('Invalid property id.');
      const option = parseSelectOption(raw.option, limits.maxNameLength);
      if (!option.ok) return option;

      return ok({
        option: option.value,
        propertyId: raw.propertyId,
        type: 'addOption',
      });
    }
    case 'updateOption': {
      if (!isDatabaseKey(raw.propertyId)) return fail('Invalid property id.');
      if (!isDatabaseKey(raw.optionId)) return fail('Invalid option id.');

      let color: OptionColor | undefined;
      if (raw.color !== undefined) {
        if (typeof raw.color !== 'string' || !OPTION_COLOR_SET.has(raw.color)) {
          return fail('Invalid option color.');
        }
        color = raw.color as OptionColor;
      }

      let nextName: string | undefined;
      if (raw.name !== undefined) {
        const parsedName = parseName(raw.name, limits.maxNameLength);
        if (!parsedName.ok) return parsedName;
        nextName = parsedName.value;
      }

      return ok({
        ...(color !== undefined ? { color } : {}),
        ...(nextName !== undefined ? { name: nextName } : {}),
        optionId: raw.optionId,
        propertyId: raw.propertyId,
        type: 'updateOption',
      });
    }
    case 'deleteOption': {
      if (!isDatabaseKey(raw.propertyId)) return fail('Invalid property id.');
      if (!isDatabaseKey(raw.optionId)) return fail('Invalid option id.');

      return ok({
        optionId: raw.optionId,
        propertyId: raw.propertyId,
        type: 'deleteOption',
      });
    }
    case 'setPropertyAI': {
      if (!isDatabaseKey(raw.propertyId)) return fail('Invalid property id.');
      if (raw.ai === null) {
        return ok({
          ai: null,
          propertyId: raw.propertyId,
          type: 'setPropertyAI',
        });
      }
      const parsedAI = parsePropertyAI(raw.ai);
      if (!parsedAI.ok) return parsedAI;

      return ok({
        ai: parsedAI.value,
        propertyId: raw.propertyId,
        type: 'setPropertyAI',
      });
    }
    default: {
      return fail('Unknown schema change type.');
    }
  }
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

/** Create the default initial database property list (`Name` title column). */
export const initialProperties = (titleName = 'Name'): DatabaseProperties => [
  { id: TITLE_ID, name: titleName, type: 'title' },
];

/** Type guard checking whether a property is a `select`, `multi-select`, or `status` column. */
export const isSelectProperty = (
  property: ValueProperty
): property is SelectProperty =>
  property.type === 'select' ||
  property.type === 'multi-select' ||
  property.type === 'status';

const findValueProperty = (
  properties: DatabaseProperties,
  propertyId: string
): ValueProperty => {
  const property = properties.find(
    (candidate): candidate is ValueProperty =>
      candidate.type !== 'title' && candidate.id === propertyId
  );

  if (!property) throw new DatabaseModelError('Unknown property.');

  return property;
};

const replaceProperty = (
  [title, ...rest]: DatabaseProperties,
  next: ValueProperty
): DatabaseProperties => [
  title,
  ...rest.map((property) => (property.id === next.id ? next : property)),
];

const withOptions = (
  properties: DatabaseProperties,
  propertyId: string,
  update: (options: readonly SelectOption[]) => readonly SelectOption[],
  maxOptions = MAX_OPTIONS
): DatabaseProperties => {
  const property = findValueProperty(properties, propertyId);

  if (!isSelectProperty(property)) {
    throw new DatabaseModelError('The property has no options.');
  }

  const options = update(property.options);

  if (options.length > maxOptions) {
    throw new DatabaseModelError('Too many options.');
  }

  return replaceProperty(properties, { ...property, options: [...options] });
};

/** Apply a `SchemaChange` immutably to `DatabaseProperties`, throwing `DatabaseModelError` on violations. */
export function applySchemaChange(
  properties: DatabaseProperties,
  change: SchemaChange,
  limits: Pick<
    DatabaseLimits,
    'maxOptions' | 'maxProperties'
  > = DEFAULT_DATABASE_LIMITS
): DatabaseProperties {
  switch (change.type) {
    case 'addProperty': {
      if (properties.some((property) => property.id === change.property.id)) {
        return properties;
      }
      if (properties.length > limits.maxProperties) {
        throw new DatabaseModelError('Too many properties.');
      }

      return [...properties, change.property];
    }
    case 'renameProperty': {
      if (change.propertyId === TITLE_ID) {
        const [title, ...rest] = properties;

        return [{ ...title, name: change.name }, ...rest];
      }

      return replaceProperty(properties, {
        ...findValueProperty(properties, change.propertyId),
        name: change.name,
      });
    }
    case 'deleteProperty': {
      if (change.propertyId === TITLE_ID) {
        throw new DatabaseModelError('The title cannot be deleted.');
      }

      const [title, ...rest] = properties;

      return [
        title,
        ...rest.filter((property) => property.id !== change.propertyId),
      ];
    }
    case 'changeType': {
      const currentProp = findValueProperty(properties, change.propertyId);
      const nextOptions =
        change.to === 'status' && currentProp.options.length === 0
          ? defaultStatusOptions()
          : currentProp.options;

      return replaceProperty(properties, {
        ...currentProp,
        options: nextOptions,
        type: change.to,
      });
    }
    case 'moveProperty': {
      const property = findValueProperty(properties, change.propertyId);
      const [title, ...rest] = properties;
      const others = rest.filter((candidate) => candidate.id !== property.id);

      others.splice(Math.min(change.index, others.length), 0, property);

      return [title, ...others];
    }
    case 'addOption': {
      return withOptions(
        properties,
        change.propertyId,
        (options) =>
          options.some((option) => option.id === change.option.id)
            ? options
            : [...options, change.option],
        limits.maxOptions
      );
    }
    case 'updateOption': {
      return withOptions(
        properties,
        change.propertyId,
        (options) => {
          if (!options.some((option) => option.id === change.optionId)) {
            throw new DatabaseModelError('Unknown option.');
          }

          return options.map((option) =>
            option.id === change.optionId
              ? {
                  ...option,
                  color: change.color ?? option.color,
                  name: change.name ?? option.name,
                }
              : option
          );
        },
        limits.maxOptions
      );
    }
    case 'deleteOption': {
      return withOptions(
        properties,
        change.propertyId,
        (options) => options.filter((option) => option.id !== change.optionId),
        limits.maxOptions
      );
    }
    case 'setPropertyAI': {
      const currentProp = findValueProperty(properties, change.propertyId);
      if (change.ai === null) {
        const { ai: _removed, ...rest } = currentProp;

        return replaceProperty(properties, rest);
      }

      return replaceProperty(properties, { ...currentProp, ai: change.ai });
    }
    default: {
      throw new DatabaseModelError('Unknown schema change.');
    }
  }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Check whether a string is a valid calendar `YYYY-MM-DD` ISO date. */
export const isDate = (value: string) => {
  if (!DATE.test(value)) return false;

  const time = Date.parse(`${value}T00:00:00Z`);

  return (
    !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value
  );
};

const optionIds = (cell: Cell | undefined): readonly string[] =>
  Array.isArray(cell) ? cell : [];

const toIsoTimestampString = (date: Date): string =>
  Number.isNaN(date.getTime()) ? '' : date.toISOString();

const stringArray = (cell: Cell | undefined): readonly string[] =>
  Array.isArray(cell) ? cell.filter((item) => item.trim().length > 0) : [];

/** Resolve a row's cell for a property into a display-ready `CellView`. */
export function readCell(
  property: ValueProperty,
  cell: Cell | undefined,
  row?: Pick<DatabaseRow, 'createdAt' | 'updatedAt'>
): CellView {
  switch (property.type) {
    case 'checkbox': {
      return { type: 'checkbox', value: cell === true };
    }
    case 'created-time': {
      return {
        type: 'created-time',
        value: row ? toIsoTimestampString(row.createdAt) || null : null,
      };
    }
    case 'date': {
      return {
        type: 'date',
        value: typeof cell === 'string' && isDate(cell) ? cell : null,
      };
    }
    case 'edited-time': {
      return {
        type: 'edited-time',
        value: row ? toIsoTimestampString(row.updatedAt) || null : null,
      };
    }
    case 'files':
    case 'person': {
      return {
        type: property.type,
        value: stringArray(cell),
      };
    }
    case 'multi-select': {
      const ids = optionIds(cell);

      return {
        type: 'multi-select',
        value: property.options.filter((option) => ids.includes(option.id)),
      };
    }
    case 'number': {
      return {
        type: 'number',
        value: typeof cell === 'number' && Number.isFinite(cell) ? cell : null,
      };
    }
    case 'select':
    case 'status': {
      const value = optionIds(cell)
        .map((id) => property.options.find((option) => option.id === id))
        .find((option) => option !== undefined);

      return { type: property.type, value: value ?? null };
    }
    case 'text':
    case 'url': {
      return {
        type: property.type,
        value: typeof cell === 'string' ? cell : null,
      };
    }
    default: {
      return { type: 'text', value: null };
    }
  }
}

/** Validate and canonicalize a cell write against its property schema, returning `null` for empty values. */
export function parseCell(
  property: ValueProperty,
  input: unknown,
  maxTextLength = MAX_TEXT_LENGTH
): Cell | null {
  if (input === null || input === '') return null;

  function failCell(): never {
    throw new DatabaseModelError(`Not a ${property.type} value.`);
  }

  switch (property.type) {
    case 'checkbox': {
      if (typeof input !== 'boolean') failCell();

      return input || null;
    }
    case 'created-time':
    case 'edited-time': {
      throw new DatabaseModelError(`${property.type} is read-only.`);
    }
    case 'date': {
      if (typeof input !== 'string' || !isDate(input)) failCell();

      return input;
    }
    case 'files': {
      if (
        !Array.isArray(input) ||
        input.length > 20 ||
        !input.every(
          (entry): entry is string =>
            typeof entry === 'string' &&
            entry.trim().length > 0 &&
            entry.length <= maxTextLength &&
            isStorableText(entry)
        )
      ) {
        failCell();
      }
      const deduped = [...new Set(input.map((entry) => entry.trim()))];

      return deduped.length === 0 ? null : deduped;
    }
    case 'multi-select':
    case 'select':
    case 'status': {
      const known = new Set(property.options.map((option) => option.id));

      if (
        !Array.isArray(input) ||
        !input.every(
          (id): id is string => typeof id === 'string' && known.has(id)
        ) ||
        ((property.type === 'select' || property.type === 'status') &&
          input.length > 1) ||
        new Set(input).size !== input.length
      ) {
        failCell();
      }

      return input.length === 0 ? null : input;
    }
    case 'number': {
      if (typeof input !== 'number' || !Number.isFinite(input)) failCell();

      return input === 0 ? 0 : input;
    }
    case 'person': {
      if (
        !Array.isArray(input) ||
        input.length > 50 ||
        !input.every(
          (entry): entry is string =>
            typeof entry === 'string' &&
            entry.trim().length > 0 &&
            entry.length <= MAX_NAME_LENGTH &&
            isStorableText(entry)
        )
      ) {
        failCell();
      }
      const deduped = [...new Set(input.map((entry) => entry.trim()))];

      return deduped.length === 0 ? null : deduped;
    }
    case 'text':
    case 'url': {
      if (
        typeof input !== 'string' ||
        input.length > maxTextLength ||
        !isStorableText(input)
      ) {
        failCell();
      }

      return input;
    }
    default: {
      throw new DatabaseModelError('Unknown property type.');
    }
  }
}

const storedFits = (type: ValueType, cell: unknown): cell is Cell => {
  switch (type) {
    case 'checkbox': {
      return cell === true;
    }
    case 'created-time':
    case 'edited-time': {
      return false;
    }
    case 'number': {
      return typeof cell === 'number' && Number.isFinite(cell);
    }
    case 'files':
    case 'multi-select':
    case 'person':
    case 'select':
    case 'status': {
      return Array.isArray(cell) && cell.every((id) => typeof id === 'string');
    }
    case 'date':
    case 'text':
    case 'url': {
      return typeof cell === 'string';
    }
    default: {
      return false;
    }
  }
};

/** Read a stored row's cell map against the current schema while preserving deleted select option IDs. */
export function parseStoredCells(
  [, ...columns]: DatabaseProperties,
  value: unknown
): Cells {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};

  const stored = new Map(Object.entries(value));

  return Object.fromEntries(
    columns.flatMap((property) => {
      const cell = stored.get(property.id);

      return storedFits(property.type, cell) ? [[property.id, cell]] : [];
    })
  );
}

/** Apply sparse `DatabaseRowValues` updates immutably onto an existing row list. */
export function applyRowValues(
  properties: DatabaseProperties,
  rows: readonly DatabaseRow[],
  changes: readonly DatabaseRowValues[],
  now = new Date()
): DatabaseRow[] {
  const byId = new Map(changes.map((change) => [change.rowId, change]));

  return rows.map((row) => {
    const change = byId.get(row.id);

    if (!change) return row;

    const cells: Record<string, unknown> = { ...row.cells };

    for (const [key, value] of Object.entries(change.cells ?? {})) {
      if (
        value === null ||
        value === '' ||
        (Array.isArray(value) && value.length === 0)
      ) {
        delete cells[key];
      } else {
        cells[key] = value;
      }
    }

    return {
      ...row,
      cells: parseStoredCells(properties, cells),
      ...(change.title !== undefined ? { title: change.title || null } : {}),
      updatedAt: now,
    };
  });
}

/** Append newly created `DatabaseRowValues` entries immutably onto a row list. */
export function appendRows(
  properties: DatabaseProperties,
  rows: readonly DatabaseRow[],
  added: readonly DatabaseRowValues[],
  now = new Date()
): DatabaseRow[] {
  const known = new Set(rows.map((row) => row.id));
  const seenAdded = new Set<string>();
  const dedupedAdded: DatabaseRowValues[] = [];

  for (const row of added) {
    if (known.has(row.rowId) || seenAdded.has(row.rowId)) continue;
    seenAdded.add(row.rowId);
    dedupedAdded.push(row);
  }

  const blank = dedupedAdded.map((row): DatabaseRow => ({
    canOpen: true,
    cells: {},
    createdAt: now,
    icon: null,
    id: row.rowId,
    title: null,
    updatedAt: now,
  }));

  return [...rows, ...applyRowValues(properties, blank, dedupedAdded, now)];
}

/** Check whether a batch of row updates and additions exceeds cell count or serialized byte limits. */
export function writeTooBig(
  databaseId: string,
  rows: readonly DatabaseRow[],
  writes: readonly DatabaseRowValues[],
  added: readonly DatabaseRowValues[] = [],
  limits: Pick<
    DatabaseLimits,
    'maxNewRows' | 'maxWriteBytes' | 'maxWriteCells'
  > = DEFAULT_DATABASE_LIMITS
): boolean {
  const byId = new Map(rows.map((row) => [row.id, row]));
  let count = 0;
  const before = writes.map(({ cells, rowId, title }) => {
    const row = byId.get(rowId);

    count += Number(title !== undefined) + Object.keys(cells ?? {}).length;

    return {
      rowId,
      ...(title !== undefined ? { title: row?.title ?? null } : {}),
      ...(cells
        ? {
            cells: Object.fromEntries(
              Object.keys(cells).map((key) => [key, row?.cells[key] ?? null])
            ),
          }
        : {}),
    };
  });

  for (const { cells, title } of added) {
    count += Number(title !== undefined) + Object.keys(cells ?? {}).length;
  }

  const undo = JSON.stringify({
    databaseId,
    expect: writes,
    newRows: [],
    rows: before,
    ...(added.length ? { restore: added } : {}),
  });

  return (
    added.length > limits.maxNewRows ||
    count > limits.maxWriteCells ||
    new TextEncoder().encode(undo).length > limits.maxWriteBytes
  );
}

const LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/** Normalize a user-entered URL into a safe `http:`/`https:`/`mailto:` href, or `null` if unsafe. */
export function linkHref(value: string | null): string | null {
  if (!value) return null;

  try {
    return LINK_PROTOCOLS.has(new URL(value).protocol) ? value : null;
  } catch {
    return null;
  }
}

/** Select or status property eligible to group rows in a board view. */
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

const VALUE_LESS_OPS = new Set<FilterOperator>([
  'is_checked',
  'is_empty',
  'is_not_empty',
  'is_unchecked',
]);

/** Check whether a `FilterOperator` requires a comparison value input. */
export const filterNeedsValue = (op: FilterOperator) => !VALUE_LESS_OPS.has(op);

const normalizeText = (value: string | null) =>
  value ? value.trim().toLowerCase() : '';

const isIncompleteFilter = (rule: FilterRule): boolean => {
  if (!filterNeedsValue(rule.op)) return false;
  if (rule.value === undefined || rule.value === null) return true;
  if (typeof rule.value === 'string' && rule.value.trim() === '') return true;

  return false;
};

function matchesFilter(
  row: DatabaseRow,
  property: DatabaseProperties[number],
  rule: FilterRule
): boolean {
  if (isIncompleteFilter(rule)) return true;

  if (property.type === 'title') {
    const raw = row.title?.trim() ?? '';
    const empty = raw.length === 0;
    const text = raw.toLowerCase();
    const target =
      typeof rule.value === 'string' ? rule.value.trim().toLowerCase() : '';

    switch (rule.op) {
      case 'is_empty': {
        return empty;
      }
      case 'is_not_empty': {
        return !empty;
      }
      case 'contains': {
        return !empty && text.includes(target);
      }
      case 'not_contains': {
        return empty || !text.includes(target);
      }
      case 'is': {
        return !empty && text === target;
      }
      case 'is_not': {
        return empty || text !== target;
      }
      default: {
        return true;
      }
    }
  }

  const cell = readCell(property, row.cells[property.id], row);

  switch (cell.type) {
    case 'text':
    case 'url': {
      const empty = cell.value === null || cell.value.trim().length === 0;
      const text = normalizeText(cell.value);
      const target =
        typeof rule.value === 'string' ? rule.value.trim().toLowerCase() : '';

      switch (rule.op) {
        case 'is_empty': {
          return empty;
        }
        case 'is_not_empty': {
          return !empty;
        }
        case 'contains': {
          return !empty && text.includes(target);
        }
        case 'not_contains': {
          return empty || !text.includes(target);
        }
        case 'is': {
          return !empty && text === target;
        }
        case 'is_not': {
          return empty || text !== target;
        }
        default: {
          return true;
        }
      }
    }
    case 'number': {
      const { value } = cell;
      const target =
        typeof rule.value === 'number'
          ? rule.value
          : typeof rule.value === 'string' && rule.value.trim() !== ''
            ? Number(rule.value.replaceAll(',', '.'))
            : Number.NaN;

      switch (rule.op) {
        case 'is_empty': {
          return value === null;
        }
        case 'is_not_empty': {
          return value !== null;
        }
        case 'eq': {
          return value !== null && Number.isFinite(target) && value === target;
        }
        case 'neq': {
          return value === null || !Number.isFinite(target) || value !== target;
        }
        case 'gt': {
          return value !== null && Number.isFinite(target) && value > target;
        }
        case 'gte': {
          return value !== null && Number.isFinite(target) && value >= target;
        }
        case 'lt': {
          return value !== null && Number.isFinite(target) && value < target;
        }
        case 'lte': {
          return value !== null && Number.isFinite(target) && value <= target;
        }
        default: {
          return true;
        }
      }
    }
    case 'select':
    case 'status': {
      const id = cell.value?.id ?? null;
      const target = typeof rule.value === 'string' ? rule.value : '';

      if (
        (rule.op === 'is' || rule.op === 'is_not') &&
        !property.options.some((option) => option.id === target)
      ) {
        return true;
      }

      switch (rule.op) {
        case 'is_empty': {
          return id === null;
        }
        case 'is_not_empty': {
          return id !== null;
        }
        case 'is': {
          return id === target;
        }
        case 'is_not': {
          return id !== target;
        }
        default: {
          return true;
        }
      }
    }
    case 'files':
    case 'person': {
      const items = cell.value.map((entry) => entry.toLowerCase());
      const target =
        typeof rule.value === 'string' ? rule.value.trim().toLowerCase() : '';

      switch (rule.op) {
        case 'is_empty': {
          return items.length === 0;
        }
        case 'is_not_empty': {
          return items.length > 0;
        }
        case 'contains': {
          return items.some((entry) => entry.includes(target));
        }
        case 'not_contains': {
          return !items.some((entry) => entry.includes(target));
        }
        default: {
          return true;
        }
      }
    }
    case 'multi-select': {
      const ids = cell.value.map((option) => option.id);
      const target = typeof rule.value === 'string' ? rule.value : '';

      if (
        (rule.op === 'contains' || rule.op === 'not_contains') &&
        !property.options.some((option) => option.id === target)
      ) {
        return true;
      }

      switch (rule.op) {
        case 'is_empty': {
          return ids.length === 0;
        }
        case 'is_not_empty': {
          return ids.length > 0;
        }
        case 'contains': {
          return ids.includes(target);
        }
        case 'not_contains': {
          return !ids.includes(target);
        }
        default: {
          return true;
        }
      }
    }
    case 'checkbox': {
      switch (rule.op) {
        case 'is_checked': {
          return cell.value;
        }
        case 'is_unchecked': {
          return !cell.value;
        }
        default: {
          return true;
        }
      }
    }
    case 'created-time':
    case 'date':
    case 'edited-time': {
      const value = cell.value ? cell.value.slice(0, 10) : null;
      const target =
        typeof rule.value === 'string' && isDate(rule.value)
          ? rule.value
          : null;

      switch (rule.op) {
        case 'is_empty': {
          return value === null;
        }
        case 'is_not_empty': {
          return value !== null;
        }
        case 'is': {
          return target === null ? true : value === target;
        }
        case 'before': {
          return target === null ? true : value !== null && value < target;
        }
        case 'after': {
          return target === null ? true : value !== null && value > target;
        }
        default: {
          return true;
        }
      }
    }
    default: {
      return true;
    }
  }
}

function rowSearchText(
  row: DatabaseRow,
  properties: DatabaseProperties
): string {
  const parts: string[] = [];

  if (row.title) parts.push(row.title);

  for (let i = 1; i < properties.length; i++) {
    const property = properties[i];
    if (property.type === 'title') continue;

    const cell = readCell(property, row.cells[property.id], row);

    switch (cell.type) {
      case 'created-time':
      case 'date':
      case 'edited-time':
      case 'text':
      case 'url': {
        if (cell.value) parts.push(cell.value);
        break;
      }
      case 'files':
      case 'person': {
        for (const entry of cell.value) parts.push(entry);
        break;
      }
      case 'number': {
        if (cell.value !== null) parts.push(String(cell.value));
        break;
      }
      case 'select':
      case 'status': {
        if (cell.value) parts.push(cell.value.name);
        break;
      }
      case 'multi-select': {
        for (const option of cell.value) parts.push(option.name);
        break;
      }
      case 'checkbox': {
        break;
      }
    }
  }

  return parts.join('\n').toLowerCase();
}

function compareByProperty(
  a: DatabaseRow,
  b: DatabaseRow,
  property: DatabaseProperties[number],
  direction: SortDirection
): number {
  const dir = direction === 'asc' ? 1 : -1;

  if (property.type === 'title') {
    const av = a.title?.trim() ?? '';
    const bv = b.title?.trim() ?? '';
    if (!av && !bv) return 0;
    if (!av) return 1;
    if (!bv) return -1;

    return av.localeCompare(bv, undefined, { sensitivity: 'base' }) * dir;
  }

  const ac = readCell(property, a.cells[property.id], a);
  const bc = readCell(property, b.cells[property.id], b);

  if (ac.type === 'checkbox' && bc.type === 'checkbox') {
    if (ac.value === bc.value) return 0;

    return (ac.value ? 1 : -1) * dir;
  }

  if (ac.type === 'number' && bc.type === 'number') {
    if (ac.value === null && bc.value === null) return 0;
    if (ac.value === null) return 1;
    if (bc.value === null) return -1;

    return (ac.value - bc.value) * dir;
  }

  if (
    (ac.type === 'select' && bc.type === 'select') ||
    (ac.type === 'status' && bc.type === 'status')
  ) {
    const ai = ac.value
      ? property.options.findIndex((o) => o.id === ac.value?.id)
      : -1;
    const bi = bc.value
      ? property.options.findIndex((o) => o.id === bc.value?.id)
      : -1;
    if (ai === -1 && bi === -1) return 0;
    if (ai === -1) return 1;
    if (bi === -1) return -1;

    return (ai - bi) * dir;
  }

  if (ac.type === 'multi-select' && bc.type === 'multi-select') {
    const ai = ac.value[0]
      ? property.options.findIndex((o) => o.id === ac.value[0]?.id)
      : -1;
    const bi = bc.value[0]
      ? property.options.findIndex((o) => o.id === bc.value[0]?.id)
      : -1;
    if (ai === -1 && bi === -1) return 0;
    if (ai === -1) return 1;
    if (bi === -1) return -1;

    return (ai - bi) * dir;
  }

  if (
    (ac.type === 'person' && bc.type === 'person') ||
    (ac.type === 'files' && bc.type === 'files')
  ) {
    const av = ac.value.join(', ');
    const bv = bc.value.join(', ');
    if (!av && !bv) return 0;
    if (!av) return 1;
    if (!bv) return -1;

    return av.localeCompare(bv, undefined, { sensitivity: 'base' }) * dir;
  }

  if (
    (ac.type === 'date' && bc.type === 'date') ||
    (ac.type === 'created-time' && bc.type === 'created-time') ||
    (ac.type === 'edited-time' && bc.type === 'edited-time') ||
    (ac.type === 'text' && bc.type === 'text') ||
    (ac.type === 'url' && bc.type === 'url')
  ) {
    const av = ac.value?.trim() ?? '';
    const bv = bc.value?.trim() ?? '';
    if (!av && !bv) return 0;
    if (!av) return 1;
    if (!bv) return -1;

    if (
      ac.type === 'date' ||
      ac.type === 'created-time' ||
      ac.type === 'edited-time'
    ) {
      return (av < bv ? -1 : av > bv ? 1 : 0) * dir;
    }

    return av.localeCompare(bv, undefined, { sensitivity: 'base' }) * dir;
  }

  return 0;
}

/** Filter and sort database rows using a view's rules and optional search text. */
export function applyViewQuery(
  rows: readonly DatabaseRow[],
  properties: DatabaseProperties,
  view: Pick<DatabaseView, 'config'>,
  options?: {
    pinnedRowIds?: ReadonlySet<string>;
    searchQuery?: string;
  }
): readonly DatabaseRow[] {
  const byId = new Map(properties.map((property) => [property.id, property]));
  const activeFilters = view.config.filters.filter((rule) => {
    const property = byId.get(rule.propertyId);

    return property !== undefined && !isIncompleteFilter(rule);
  });
  const activeSorts = view.config.sorts.filter((rule) =>
    byId.has(rule.propertyId)
  );
  const query = options?.searchQuery?.trim().toLowerCase() ?? '';
  const pinned = options?.pinnedRowIds;

  let result: readonly DatabaseRow[] = rows;

  if (activeFilters.length > 0 || query.length > 0) {
    result = rows.filter((row) => {
      if (pinned?.has(row.id)) return true;

      if (activeFilters.length > 0) {
        const matches =
          view.config.filterMode === 'or'
            ? activeFilters.some((rule) => {
                const property = byId.get(rule.propertyId);

                return property ? matchesFilter(row, property, rule) : false;
              })
            : activeFilters.every((rule) => {
                const property = byId.get(rule.propertyId);

                return property ? matchesFilter(row, property, rule) : true;
              });

        if (!matches) return false;
      }

      if (query.length > 0 && !rowSearchText(row, properties).includes(query)) {
        return false;
      }

      return true;
    });
  }

  if (activeSorts.length === 0) return result;

  const baseOrder = new Map(rows.map((row, index) => [row.id, index]));

  return [...result].sort((a, b) => {
    for (const sort of activeSorts) {
      const property = byId.get(sort.propertyId);
      if (!property) continue;

      const delta = compareByProperty(a, b, property, sort.direction);

      if (delta !== 0) return delta;
    }

    return (baseOrder.get(a.id) ?? 0) - (baseOrder.get(b.id) ?? 0);
  });
}

/** Derive initial row title and cell values that satisfy active equality filters when adding a row. */
export function defaultRowValuesForFilters(
  properties: DatabaseProperties,
  view: Pick<DatabaseView, 'config'>
): { cells: Record<string, Cell>; title?: string } {
  if (view.config.filterMode !== 'and') return { cells: {} };

  const byId = new Map(properties.map((property) => [property.id, property]));
  const cells: Record<string, Cell> = {};
  const conflicted = new Set<string>();
  let title: string | undefined;
  let titleConflict = false;

  for (const rule of view.config.filters) {
    if (isIncompleteFilter(rule)) continue;

    const property = byId.get(rule.propertyId);
    if (!property) continue;

    if (property.type === 'title') {
      if (
        rule.op === 'is' &&
        typeof rule.value === 'string' &&
        rule.value.trim().length > 0 &&
        rule.value.length <= MAX_TITLE_LENGTH &&
        isStorableText(rule.value)
      ) {
        if (title !== undefined && title !== rule.value) {
          titleConflict = true;
        } else {
          title = rule.value;
        }
      }
      continue;
    }

    let candidate: Cell | null = null;

    switch (property.type) {
      case 'text':
      case 'url': {
        if (rule.op === 'is' && typeof rule.value === 'string') {
          try {
            candidate = parseCell(property, rule.value);
          } catch {
            candidate = null;
          }
        }
        break;
      }
      case 'number': {
        if (rule.op === 'eq') {
          const num =
            typeof rule.value === 'number'
              ? rule.value
              : typeof rule.value === 'string'
                ? Number(rule.value.replaceAll(',', '.'))
                : Number.NaN;
          if (Number.isFinite(num)) candidate = num === 0 ? 0 : num;
        }
        break;
      }
      case 'date': {
        if (
          rule.op === 'is' &&
          typeof rule.value === 'string' &&
          isDate(rule.value)
        ) {
          candidate = rule.value;
        }
        break;
      }
      case 'checkbox': {
        if (rule.op === 'is_checked') candidate = true;
        if (rule.op === 'is_unchecked' && cells[property.id] === true) {
          conflicted.add(property.id);
        }
        break;
      }
      case 'select':
      case 'status': {
        if (
          rule.op === 'is' &&
          typeof rule.value === 'string' &&
          property.options.some((option) => option.id === rule.value)
        ) {
          candidate = [rule.value];
        }
        break;
      }
      case 'person': {
        if (
          rule.op === 'contains' &&
          typeof rule.value === 'string' &&
          rule.value.trim().length > 0
        ) {
          candidate = [rule.value.trim()];
        }
        break;
      }
      case 'multi-select': {
        if (
          rule.op === 'contains' &&
          typeof rule.value === 'string' &&
          property.options.some((option) => option.id === rule.value)
        ) {
          const existing = Array.isArray(cells[property.id])
            ? (cells[property.id] as readonly string[])
            : [];
          candidate = existing.includes(rule.value)
            ? existing
            : [...existing, rule.value];
        }
        break;
      }
      case 'created-time':
      case 'edited-time':
      case 'files': {
        break;
      }
    }

    if (candidate === null) continue;

    if (property.type === 'multi-select') {
      cells[property.id] = candidate;
    } else if (
      property.id in cells &&
      JSON.stringify(cells[property.id]) !== JSON.stringify(candidate)
    ) {
      conflicted.add(property.id);
    } else {
      cells[property.id] = candidate;
    }
  }

  for (const id of conflicted) delete cells[id];

  return titleConflict || title === undefined ? { cells } : { cells, title };
}

/** Single lane of a board view holding its option key, label, color, and grouped rows. */
export type BoardColumn = {
  option: SelectOption | null;
  rows: readonly DatabaseRow[];
};

/** Partition rows into ordered `BoardColumn` lanes for a grouping select or status property. */
export function groupRows(
  rows: readonly DatabaseRow[],
  property: BoardProperty
): readonly BoardColumn[] {
  const byOption = new Map<string | null, DatabaseRow[]>([[null, []]]);

  for (const option of property.options) byOption.set(option.id, []);
  for (const row of rows) {
    const cell = readCell(property, row.cells[property.id], row);
    const optionId =
      cell.type === 'select' || cell.type === 'status'
        ? (cell.value?.id ?? null)
        : null;

    byOption.get(optionId)?.push(row);
  }

  return [null, ...property.options].map((option) => ({
    option,
    rows: byOption.get(option?.id ?? null) ?? [],
  }));
}

/** Named collapsible group produced by `groupRowsByProperty` for Table, List, and Gallery views. */
export type DatabaseRowGroup = {
  key: string | null;
  label: string;
  rows: readonly DatabaseRow[];
  valueForNewRow: Cell | null;
  color?: OptionColor;
  option?: SelectOption | null;
};

/** Partition rows into ordered collapsible groups for `select`, `status`, `person`, or `checkbox` properties. */
export function groupRowsByProperty(
  rows: readonly DatabaseRow[],
  property: GroupableProperty
): readonly DatabaseRowGroup[] {
  if (isBoardProperty(property)) {
    const columns = groupRows(rows, property);

    return [
      ...columns
        .filter((col) => col.option !== null)
        .map((col) => ({
          color: col.option?.color,
          key: col.option?.id ?? null,
          label: col.option?.name ?? `No ${property.name}`,
          option: col.option,
          rows: col.rows,
          valueForNewRow: col.option ? ([col.option.id] as const) : null,
        })),
      ...columns
        .filter((col) => col.option === null && col.rows.length > 0)
        .map((col) => ({
          key: null,
          label: `No ${property.name}`,
          option: null,
          rows: col.rows,
          valueForNewRow: null,
        })),
    ];
  }

  if (property.type === 'checkbox') {
    const checked: DatabaseRow[] = [];
    const unchecked: DatabaseRow[] = [];
    for (const row of rows) {
      if (readCell(property, row.cells[property.id], row).value === true) {
        checked.push(row);
      } else {
        unchecked.push(row);
      }
    }

    return [
      {
        color: 'green',
        key: 'checked',
        label: 'Checked',
        rows: checked,
        valueForNewRow: true,
      },
      {
        color: 'gray',
        key: 'unchecked',
        label: 'Unchecked',
        rows: unchecked,
        valueForNewRow: null,
      },
    ];
  }

  const byPerson = new Map<string, DatabaseRow[]>();
  const unassigned: DatabaseRow[] = [];

  for (const row of rows) {
    const cell = readCell(property, row.cells[property.id], row);
    const people = cell.type === 'person' ? cell.value : [];
    if (people.length === 0) {
      unassigned.push(row);
    } else {
      const lead = people[0];
      const bucket = byPerson.get(lead) ?? [];
      bucket.push(row);
      byPerson.set(lead, bucket);
    }
  }

  const groups: DatabaseRowGroup[] = [...byPerson.entries()]
    .sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    .map(([person, bucket]) => ({
      color: 'blue' as const,
      key: person,
      label: person,
      rows: bucket,
      valueForNewRow: [person] as const,
    }));

  if (unassigned.length > 0 || groups.length === 0) {
    groups.push({
      color: 'gray',
      key: null,
      label: `No ${property.name}`,
      rows: unassigned,
      valueForNewRow: null,
    });
  }

  return groups;
}

/** Formatted summary label and numeric value produced by `calculateColumn`. */
export type ColumnCalculationResult = {
  formatted: string;
  value: number | string | null;
};

const formatNumberResult = (value: number): string =>
  Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));

const formatPercent = (
  part: number,
  total: number
): ColumnCalculationResult => {
  if (total === 0) return { formatted: '0%', value: 0 };
  const pct = Math.round((part / total) * 100);

  return { formatted: `${pct}%`, value: pct };
};

/** Compute a single column summary calculation across a list of rows. */
export function calculateColumn(
  rows: readonly DatabaseRow[],
  property: DatabaseProperties[number],
  operator: CalculationOperator
): ColumnCalculationResult {
  if (operator === 'none') return { formatted: '', value: null };
  if (operator === 'count_all') {
    return { formatted: String(rows.length), value: rows.length };
  }

  const total = rows.length;

  if (property.type === 'checkbox') {
    let checked = 0;
    for (const row of rows) {
      if (readCell(property, row.cells[property.id]).value === true) {
        checked += 1;
      }
    }
    const unchecked = total - checked;

    switch (operator) {
      case 'checked': {
        return { formatted: String(checked), value: checked };
      }
      case 'unchecked': {
        return { formatted: String(unchecked), value: unchecked };
      }
      case 'percent_checked': {
        return formatPercent(checked, total);
      }
      case 'percent_unchecked': {
        return formatPercent(unchecked, total);
      }
      default: {
        return { formatted: '', value: null };
      }
    }
  }

  let nonEmpty = 0;
  let valueCount = 0;
  const uniqueKeys = new Set<string>();
  const numbers: number[] = [];
  const dates: string[] = [];

  for (const row of rows) {
    if (property.type === 'title') {
      const text = row.title?.trim() ?? '';
      if (text.length > 0) {
        nonEmpty += 1;
        valueCount += 1;
        uniqueKeys.add(text);
      }
      continue;
    }

    const cell = readCell(property, row.cells[property.id], row);

    switch (cell.type) {
      case 'text':
      case 'url': {
        const text = cell.value?.trim() ?? '';
        if (text.length > 0) {
          nonEmpty += 1;
          valueCount += 1;
          uniqueKeys.add(text);
        }
        break;
      }
      case 'created-time':
      case 'date':
      case 'edited-time': {
        if (cell.value !== null) {
          const day = cell.value.slice(0, 10);
          nonEmpty += 1;
          valueCount += 1;
          uniqueKeys.add(day);
          dates.push(day);
        }
        break;
      }
      case 'number': {
        if (cell.value !== null) {
          nonEmpty += 1;
          valueCount += 1;
          uniqueKeys.add(String(cell.value));
          numbers.push(cell.value);
        }
        break;
      }
      case 'select':
      case 'status': {
        if (cell.value !== null) {
          nonEmpty += 1;
          valueCount += 1;
          uniqueKeys.add(cell.value.id);
        }
        break;
      }
      case 'multi-select': {
        if (cell.value.length > 0) {
          nonEmpty += 1;
          valueCount += cell.value.length;
          for (const option of cell.value) uniqueKeys.add(option.id);
        }
        break;
      }
      case 'files':
      case 'person': {
        if (cell.value.length > 0) {
          nonEmpty += 1;
          valueCount += cell.value.length;
          for (const entry of cell.value) uniqueKeys.add(entry);
        }
        break;
      }
      case 'checkbox': {
        break;
      }
    }
  }

  const empty = total - nonEmpty;

  switch (operator) {
    case 'count_values': {
      return { formatted: String(valueCount), value: valueCount };
    }
    case 'count_unique': {
      return { formatted: String(uniqueKeys.size), value: uniqueKeys.size };
    }
    case 'count_empty': {
      return { formatted: String(empty), value: empty };
    }
    case 'count_not_empty': {
      return { formatted: String(nonEmpty), value: nonEmpty };
    }
    case 'percent_empty': {
      return formatPercent(empty, total);
    }
    case 'percent_not_empty': {
      return formatPercent(nonEmpty, total);
    }
    case 'sum': {
      if (property.type !== 'number' || numbers.length === 0) {
        return { formatted: '', value: null };
      }
      const sum = numbers.reduce((acc, n) => acc + n, 0);

      return { formatted: formatNumberResult(sum), value: sum };
    }
    case 'average': {
      if (property.type !== 'number' || numbers.length === 0) {
        return { formatted: '', value: null };
      }
      const avg = numbers.reduce((acc, n) => acc + n, 0) / numbers.length;

      return { formatted: formatNumberResult(avg), value: avg };
    }
    case 'median': {
      if (property.type !== 'number' || numbers.length === 0) {
        return { formatted: '', value: null };
      }
      const sorted = [...numbers].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const median =
        sorted.length % 2 === 1
          ? sorted[mid]
          : (sorted[mid - 1] + sorted[mid]) / 2;

      return { formatted: formatNumberResult(median), value: median };
    }
    case 'min': {
      if (property.type !== 'number' || numbers.length === 0) {
        return { formatted: '', value: null };
      }
      const min = Math.min(...numbers);

      return { formatted: formatNumberResult(min), value: min };
    }
    case 'max': {
      if (property.type !== 'number' || numbers.length === 0) {
        return { formatted: '', value: null };
      }
      const max = Math.max(...numbers);

      return { formatted: formatNumberResult(max), value: max };
    }
    case 'range': {
      if (property.type !== 'number' || numbers.length === 0) {
        return { formatted: '', value: null };
      }
      const range = Math.max(...numbers) - Math.min(...numbers);

      return { formatted: formatNumberResult(range), value: range };
    }
    case 'earliest_date': {
      if (
        (property.type !== 'date' &&
          property.type !== 'created-time' &&
          property.type !== 'edited-time') ||
        dates.length === 0
      ) {
        return { formatted: '', value: null };
      }
      const earliest = dates.reduce((a, b) => (a < b ? a : b));

      return { formatted: earliest, value: earliest };
    }
    case 'latest_date': {
      if (
        (property.type !== 'date' &&
          property.type !== 'created-time' &&
          property.type !== 'edited-time') ||
        dates.length === 0
      ) {
        return { formatted: '', value: null };
      }
      const latest = dates.reduce((a, b) => (a > b ? a : b));

      return { formatted: latest, value: latest };
    }
    default: {
      return { formatted: '', value: null };
    }
  }
}

/** Plain string column headers and cell rows prepared for HTML, Markdown, CSV, or DOCX export. */
export type DatabaseExportTable = {
  columns: readonly string[];
  rows: ReadonlyArray<readonly string[]>;
  title: string;
};

const formatExportCell = (
  property: DatabaseProperties[number],
  row: DatabaseRow
): string => {
  if (property.type === 'title') return row.title?.trim() || 'Untitled';

  const cell = readCell(property, row.cells[property.id], row);

  switch (cell.type) {
    case 'checkbox': {
      return cell.value ? 'Yes' : '';
    }
    case 'created-time':
    case 'edited-time': {
      return cell.value ? cell.value.slice(0, 10) : '';
    }
    case 'date': {
      return cell.value ?? '';
    }
    case 'files':
    case 'person': {
      return cell.value.join(', ');
    }
    case 'multi-select': {
      return cell.value.map((option) => option.name).join(', ');
    }
    case 'number': {
      return cell.value === null ? '' : String(cell.value);
    }
    case 'select':
    case 'status': {
      return cell.value?.name ?? '';
    }
    case 'text':
    case 'url': {
      return cell.value ?? '';
    }
    default: {
      return '';
    }
  }
};

/** Project a `DatabaseSnapshot` and optional view into a flat `DatabaseExportTable`. */
export function buildDatabaseExportTable(
  snapshot: DatabaseSnapshot,
  viewId?: string | null,
  maxRows?: number
): DatabaseExportTable {
  const view =
    (viewId ? snapshot.views.find((v) => v.id === viewId) : undefined) ??
    snapshot.views[0];
  const hidden = new Set(view.config.hiddenProperties);
  const visible = snapshot.properties.filter(
    (property) => property.type === 'title' || !hidden.has(property.id)
  );
  const queried = applyViewQuery(snapshot.rows, snapshot.properties, view);
  const sliced = maxRows !== undefined ? queried.slice(0, maxRows) : queried;

  return {
    columns: visible.map((property) => property.name),
    rows: sliced.map((row) =>
      visible.map((property) => formatExportCell(property, row))
    ),
    title: snapshot.title?.trim() || 'Database',
  };
}

const escapeMarkdownCell = (value: string) =>
  value.replaceAll('|', '\\|').replaceAll(/\r?\n/g, ' ').trim();

/** Render a `DatabaseSnapshot` as a GitHub-flavored Markdown table with optional row limit. */
export function formatDatabaseMarkdown(
  snapshot: DatabaseSnapshot,
  viewId?: string | null,
  maxRows = 100
): string {
  const table = buildDatabaseExportTable(snapshot, viewId, maxRows);
  const header = `| ${table.columns.map(escapeMarkdownCell).join(' | ')} |`;
  const divider = `| ${table.columns.map(() => '---').join(' | ')} |`;
  const body = table.rows.map(
    (cells) => `| ${cells.map(escapeMarkdownCell).join(' | ')} |`
  );

  return [`### ${table.title}`, '', header, divider, ...body].join('\n');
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

/** Format the effective instruction prompt sent to a `DatabaseAutofillAdapter`. */
export function formatDatabaseAutofillPrompt(
  ai: DatabasePropertyAI
): string | undefined {
  if (ai.action !== 'translate') return ai.prompt;

  const language = ai.targetLanguage ?? DEFAULT_AUTOFILL_LANGUAGE;

  return ai.prompt
    ? `Translate into ${language}. ${ai.prompt}`
    : `Translate into ${language}.`;
}

/** Scoped input passed to a `DatabaseAutofillAdapter` for one target property and row subset. */
export type DatabaseAutofillInput = {
  action: DatabaseAutofillAction;
  database: DatabaseSnapshot;
  propertyId: string;
  rowIds: readonly string[];
  model?: string;
  prompt?: string;
  signal?: AbortSignal;
  targetLanguage?: string;
};

/** Single proposed cell value returned by a `DatabaseAutofillAdapter` for a row. */
export type DatabaseAutofillCellResult = {
  rowId: string;
  value: Cell | null;
};

/** Proposed option additions and cell values returned by a `DatabaseAutofillAdapter`. */
export type DatabaseAutofillResult = {
  cells: readonly DatabaseAutofillCellResult[];
  options?: readonly AddOption[];
};

/** Pluggable transport-agnostic AI autofill function configured on `BaseDatabasePlugin`. */
export type DatabaseAutofillAdapter = {
  run: (input: DatabaseAutofillInput) => Promise<DatabaseAutofillResult>;
};

/**
 * Scope an AI autofill response strictly to the requested property and rows,
 * skipping any row whose cell changed since the autofill run started.
 */
export function applyDatabaseAutofillResult(
  current: DatabaseSnapshot,
  input: Pick<DatabaseAutofillInput, 'database' | 'propertyId' | 'rowIds'>,
  result: DatabaseAutofillResult
): { options: AddOption[]; rows: DatabaseRowValues[] } {
  const property = current.properties.find(
    (candidate): candidate is ValueProperty =>
      candidate.type !== 'title' && candidate.id === input.propertyId
  );

  if (!property) return { options: [], rows: [] };

  const scopedOptions: AddOption[] = [];
  let nextProperties = current.properties;

  if (isSelectProperty(property) && result.options?.length) {
    for (const optionChange of result.options) {
      if (optionChange.propertyId !== property.id) continue;
      const parsed = parseSchemaChange(optionChange);
      if (!parsed.ok || parsed.value.type !== 'addOption') continue;
      try {
        nextProperties = applySchemaChange(nextProperties, parsed.value);
        scopedOptions.push(parsed.value);
      } catch {
        // Skip options that exceed limits or conflict with schema laws.
      }
    }
  }

  const effectiveProperty = nextProperties.find(
    (candidate): candidate is ValueProperty =>
      candidate.type !== 'title' && candidate.id === property.id
  );
  if (!effectiveProperty) return { options: [], rows: [] };

  const allowedRowIds = new Set(input.rowIds);
  const beforeRows = new Map(input.database.rows.map((row) => [row.id, row]));
  const currentRows = new Map(current.rows.map((row) => [row.id, row]));
  const rows: DatabaseRowValues[] = [];
  const seen = new Set<string>();

  for (const item of result.cells) {
    if (!allowedRowIds.has(item.rowId) || seen.has(item.rowId)) continue;
    seen.add(item.rowId);

    const beforeRow = beforeRows.get(item.rowId);
    const currentRow = currentRows.get(item.rowId);
    if (!beforeRow || !currentRow) continue;

    const beforeValue = beforeRow.cells[property.id] ?? null;
    const currentValue = currentRow.cells[property.id] ?? null;

    // Guard against late async responses overwriting a manual edit.
    if (JSON.stringify(beforeValue) !== JSON.stringify(currentValue)) continue;

    let validated: Cell | null;
    try {
      validated = parseCell(effectiveProperty, item.value);
    } catch {
      continue;
    }

    if (JSON.stringify(currentValue) === JSON.stringify(validated)) continue;

    rows.push({
      cells: { [property.id]: validated },
      rowId: item.rowId,
    });
  }

  return { options: scopedOptions, rows };
}
