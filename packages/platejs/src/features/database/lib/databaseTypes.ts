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

export const OPTION_COLOR_SET = new Set<string>(OPTION_COLORS);
export const VALUE_TYPE_SET = new Set<string>(VALUE_TYPES);
const DATABASE_LAYOUT_SET = new Set<string>(DATABASE_LAYOUTS);
export const CHART_TYPE_SET = new Set<string>(CHART_TYPES);
export const CHART_AGGREGATE_SET = new Set<string>(CHART_AGGREGATES);
export const FILTER_MODE_SET = new Set<string>(FILTER_MODES);
export const SORT_DIRECTION_SET = new Set<string>(SORT_DIRECTIONS);
export const FILTER_OPERATOR_SET = new Set<string>(FILTER_OPERATORS);
export const CALCULATION_OPERATOR_SET = new Set<string>(CALCULATION_OPERATORS);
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

export const AUTOFILL_ACTION_SET = new Set<string>(DATABASE_AUTOFILL_ACTIONS);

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

export const ok = <T>(value: T): DatabaseParseResult<T> => ({
  ok: true,
  value,
});
export const fail = (error: string): DatabaseParseResult<never> => ({
  error,
  ok: false,
});

export const isPlainRecord = (
  value: unknown
): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const parseName = (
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
