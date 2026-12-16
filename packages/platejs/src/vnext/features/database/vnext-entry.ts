import {
  type DefaultTreeAdapterTypes,
  defaultTreeAdapter,
  parse as parseHtml,
} from 'parse5';

import {
  definePlugin,
  type Editor,
  type ElementNode,
  escapeHtmlAttr,
  pluginNodeType,
} from '../../core';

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
/** Supported visual layout mode for a database view. */
export type DatabaseLayout = (typeof DATABASE_LAYOUTS)[number];

/** Discriminated success or error result returned by runtime database parsers. */
export type DatabaseParseResult<T> =
  | { ok: true; value: T }
  | { error: string; ok: false };

const BASE58_ALPHABET =
  '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_LEN = BASE58_ALPHABET.length;
const BASE58_LIMIT = Math.floor(256 / BASE58_LEN) * BASE58_LEN;

function generateBase58Id(length = 16): string {
  const cryptoObj = globalThis.crypto;
  let out = '';
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const buf = new Uint8Array(length * 2);
    while (out.length < length) {
      cryptoObj.getRandomValues(buf);
      for (let i = 0; i < buf.length && out.length < length; i += 1) {
        const byte = buf[i];
        if (byte < BASE58_LIMIT) {
          out += BASE58_ALPHABET[byte % BASE58_LEN];
        }
      }
    }
    return out;
  }
  while (out.length < length) {
    out += BASE58_ALPHABET[Math.floor(Math.random() * BASE58_LEN)];
  }
  return out;
}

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
export const isReadOnlyPropertyType = (type: ValueType | 'title'): boolean =>
  type === 'created-time' || type === 'edited-time';

/** Mint a URL-safe 16-character base58 identifier valid for keys and new rows. */
export const createDatabaseKey = (): string => generateBase58Id(16);

/** Default starter options for newly created `status` properties. */
export const defaultStatusOptions = (): SelectOption[] => [
  { color: 'gray', id: createDatabaseKey(), name: 'Not started' },
  { color: 'blue', id: createDatabaseKey(), name: 'In progress' },
  { color: 'green', id: createDatabaseKey(), name: 'Done' },
];

/** Check whether a value is a valid property, option, filter, or config key. */
export const isDatabaseKey = (value: unknown): value is string =>
  typeof value === 'string' &&
  value !== '__proto__' &&
  DATABASE_KEY_REGEX.test(value);

/** Check whether a value is a valid 16-character base58 new-row identifier. */
export const isDatabaseNewRowId = (value: unknown): value is string =>
  typeof value === 'string' && DATABASE_NEW_ROW_ID_REGEX.test(value);

/** Check whether a string contains no disallowed control characters or lone surrogates. */
export const isStorableText = (value: string): boolean =>
  !value.includes('\u0000') && value.isWellFormed();

/** Reserved property ID for the primary title column present in every database. */
export const TITLE_ID = 'title' as const;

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

/** Saved database view definition with layout, ordering position, optional grouping, and config. */
export type DatabaseView = {
  config: ViewConfig;
  groupBy: string | null;
  id: string;
  layout: DatabaseLayout;
  name: string | null;
  position: number;
};

/** Partial update for a database view's name, layout, grouping property, or config. */
export type DatabaseViewPatch = {
  configPatch?: ViewConfigPatch;
  groupBy?: string | null;
  layout?: DatabaseLayout;
  name?: string | null;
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

const ok = <T>(value: T): DatabaseParseResult<T> => ({
  ok: true,
  value,
});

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

/** Optional new rows, schema options, and write source metadata attached to a database cell write. */
export type DatabaseAdditions = {
  added?: DatabaseRowValues[];
  options?: AddOption[];
  source?: 'autofill' | 'user';
};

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

export interface DatabaseColumn {
  readonly id: string;
  readonly name: string;
  readonly type: 'checkbox' | 'date' | 'number' | 'select' | 'text';
}

export interface DatabaseElementNode extends ElementNode {
  readonly databaseId: string;
  readonly type: 'database';
  readonly viewId?: string;
}

/** Mutation callbacks exposed to database views by a persistence adapter. */
export type DatabaseEdit = {
  archiveRows: (rowIds: readonly string[]) => Promise<boolean>;
  changeSchema: (change: SchemaChange) => boolean;
  createView: (input: {
    layout: DatabaseLayout;
    groupBy?: string | null;
    name?: string | null;
  }) => Promise<DatabaseView | null>;
  deleteView: (viewId: string) => Promise<boolean>;
  duplicateRows: (rowIds: readonly string[]) => Promise<string[]>;
  duplicateView: (viewId: string) => Promise<DatabaseView | null>;
  reorderRows: (rowId: string, afterRowId: string | null) => void;
  reorderViews: (viewIds: readonly string[]) => void;
  setView: (viewId: string, patch: DatabaseViewPatch) => void;
  write: (rows: DatabaseRowValues[], additions?: DatabaseAdditions) => boolean;
  writeAndReorder?: (
    rows: DatabaseRowValues[],
    reorder: { afterRowId: string | null; rowId: string },
    additions?: DatabaseAdditions
  ) => boolean;
  createRowFromTemplate?: (
    templateId: string,
    overrides?: {
      cells?: Record<string, Cell | null>;
      title?: string | null;
    }
  ) => Promise<string | null>;
  createTemplate?: (input: {
    name: string;
    cells?: Record<string, Cell | null>;
    icon?: string | null;
    isDefault?: boolean;
  }) => Promise<DatabaseRowTemplate | null>;
  deleteTemplate?: (templateId: string) => Promise<boolean>;
  updateTemplate?: (
    templateId: string,
    patch: {
      cells?: Record<string, Cell | null>;
      icon?: string | null;
      isDefault?: boolean;
      name?: string;
    }
  ) => Promise<DatabaseRowTemplate | null>;
};

/** Recorded database write step stored on editor history for undo and redo replay. */
export type DatabaseWriteStep = {
  added: DatabaseRowValues[];
  after: DatabaseRowValues[];
  before: DatabaseRowValues[] | null;
  databaseId: string;
  target: 'after' | 'before';
  writeId: string;
  reorder?: {
    afterRowId: string | null;
    beforeAfterRowId: string | null;
    rowId: string;
  };
  seq?: number;
  unanswered?: boolean;
};

/** Resolved loading, error, missing, or ready state returned by a database data hook. */
export type DatabaseData =
  | { status: 'loading' | 'missing' }
  | { retry: () => void; status: 'error' }
  | {
      database: DatabaseSnapshot;
      edit: DatabaseEdit | null;
      openPage: (pageId: string) => void;
      saving: boolean;
      status: 'ready';
      autoUpdating?: Readonly<Record<string, readonly string[]>>;
      isLinked?: boolean;
      isPage?: boolean;
      onSelectRouteView?: (viewId: string) => void;
      routeViewId?: string | null;
    };

export type BaseDatabasePluginState = {
  aiAutofill: DatabaseAutofillAdapter | null;
  exportBaseUrl: string | null;
  exportSnapshots: Readonly<Record<string, DatabaseSnapshot>> | null;
};

export interface BaseDatabasePluginOptions {
  readonly component?: unknown;
  readonly initialState?: Partial<BaseDatabasePluginState>;
  readonly slots?: Readonly<Record<string, unknown>>;
  readonly [key: string]: unknown;
}

/** Editor history effect that replays database row and cell writes on undo and redo. */
export const databaseWriteEffect = Object.freeze({
  history: 'session' as const,
  invert: (step: DatabaseWriteStep): DatabaseWriteStep => ({
    ...step,
    target: step.target === 'after' ? 'before' : 'after',
  }),
  key: 'database.write' as const,
});

const defaultDatabaseOptions: BaseDatabasePluginOptions = {};

export const BaseDatabasePlugin = definePlugin({
  __nodeType: pluginNodeType<DatabaseElementNode>(),
  api: ({ editor }) => {
    const ed = editor;
    return {
      getRow: (tableId: string, rowId: string) =>
        ed.read.record(`db:${tableId}`, rowId) as DatabaseRow | undefined,
      listRows: (tableId: string): DatabaseRow[] => {
        const recs = ed.read.records();
        const colKey = `db:${tableId}`;
        const col = Object.hasOwn(recs, colKey) ? recs[colKey] : {};
        return Object.values(col) as DatabaseRow[];
      },
    };
  },
  commands: ({ editor }) => {
    const ed = editor;
    return {
      deleteRow: (tableId: string, rowId: string) => {
        ed.tx((tx) => {
          tx.deleteRecord(`db:${tableId}`, rowId);
        });
      },
      upsertRow: (
        tableId: string,
        rowId: string,
        cells: Readonly<Record<string, unknown>>
      ) => {
        ed.tx((tx) => {
          tx.setRecord(`db:${tableId}`, rowId, {
            cells,
            id: rowId,
          });
        });
      },
    };
  },
  key: 'database',
  node: { type: 'database', void: true },
  options: defaultDatabaseOptions,
  renderStatic: (node) => {
    const { databaseId, id } = node as Record<string, unknown>;
    const resolved =
      typeof databaseId === 'string'
        ? databaseId
        : typeof id === 'string'
          ? id
          : '';
    return `<section data-database-id="${escapeHtmlAttr(resolved)}"></section>`;
  },
  stateFields: (): BaseDatabasePluginState => ({
    aiAutofill: null,
    exportBaseUrl: null,
    exportSnapshots: null,
  }),
});

export { BaseDatabasePlugin as DatabasePlugin };

/** Prefix attached to replay tags generated for database undo and redo. */
export const DATABASE_REPLAY_TAG_PREFIX = 'undo:';

/** Check whether an editor history entry contains a write effect for the given database. */
export function isDatabaseHistoryEntry(
  entry: unknown,
  databaseId?: string
): boolean {
  if (typeof entry !== 'object' || entry === null) return false;
  const candidate = entry as {
    effects?: ReadonlyArray<{
      type?: unknown;
      value?: { databaseId?: unknown };
    }>;
    tag?: unknown;
  };
  if (Array.isArray(candidate.effects)) {
    return candidate.effects.some(
      (effect) =>
        (effect.type === databaseWriteEffect ||
          (typeof effect.type === 'object' &&
            effect.type !== null &&
            (effect.type as { key?: unknown }).key === 'database.write')) &&
        (databaseId === undefined || effect.value?.databaseId === databaseId)
    );
  }
  if (
    typeof candidate.tag === 'string' &&
    candidate.tag.startsWith(DATABASE_REPLAY_TAG_PREFIX)
  ) {
    return databaseId === undefined || candidate.tag.includes(databaseId);
  }
  return false;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isDate = (value: string): boolean => {
  if (!DATE_RE.test(value)) return false;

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

function applyRowValues(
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

function appendRows(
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

function writeTooBig(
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

function parseSelectOption(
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

function parseValueProperty(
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

/** Create the default initial database property list (`Name` title column). */
export const initialProperties = (titleName = 'Name'): DatabaseProperties => [
  { id: TITLE_ID, name: titleName, type: 'title' },
];

/** Type guard checking whether a property is a `select`, `multi-select`, or `status` column. */
export const isSelectProperty = (
  property: DatabaseProperties[number] | undefined
): property is SelectProperty =>
  property?.type === 'select' ||
  property?.type === 'multi-select' ||
  property?.type === 'status';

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
        void _removed;

        return replaceProperty(properties, rest);
      }

      return replaceProperty(properties, { ...currentProp, ai: change.ai });
    }
    default: {
      throw new DatabaseModelError('Unknown schema change.');
    }
  }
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
export const clampColumnWidth = (width: number): number =>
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
export const viewDisplayName = (
  view: Pick<DatabaseView, 'layout' | 'name'>
): string => view.name?.trim() || LAYOUT_DISPLAY_NAMES[view.layout] || 'Table';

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

function updateDatabaseSnapshotView(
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

function addDatabaseSnapshotView(
  snapshot: DatabaseSnapshot,
  view: DatabaseView
): DatabaseSnapshot {
  return {
    ...snapshot,
    views: [...snapshot.views, view],
  };
}

function removeDatabaseSnapshotView(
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

function reorderDatabaseSnapshotViews(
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

function reorderDatabaseSnapshotRows(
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

function archiveDatabaseSnapshotRows(
  snapshot: DatabaseSnapshot,
  rowIds: readonly string[]
): DatabaseSnapshot {
  const removing = new Set(rowIds);

  return {
    ...snapshot,
    rows: snapshot.rows.filter((row) => !removing.has(row.id)),
  };
}

const VALUE_LESS_OPS = new Set<FilterOperator>([
  'is_checked',
  'is_empty',
  'is_not_empty',
  'is_unchecked',
]);

/** Check whether a `FilterOperator` requires a comparison value input. */
export const filterNeedsValue = (op: FilterOperator): boolean =>
  !VALUE_LESS_OPS.has(op);

const normalizeText = (value: string | null): string =>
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

  for (let i = 1; i < properties.length; i += 1) {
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

const minMaxNumbers = (
  values: readonly number[]
): { max: number; min: number } => {
  let min = values[0];
  let max = values[0];
  for (let i = 1; i < values.length; i += 1) {
    const value = values[i];
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return { max, min };
};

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
      const { min } = minMaxNumbers(numbers);

      return { formatted: formatNumberResult(min), value: min };
    }
    case 'max': {
      if (property.type !== 'number' || numbers.length === 0) {
        return { formatted: '', value: null };
      }
      const { max } = minMaxNumbers(numbers);

      return { formatted: formatNumberResult(max), value: max };
    }
    case 'range': {
      if (property.type !== 'number' || numbers.length === 0) {
        return { formatted: '', value: null };
      }
      const { max, min } = minMaxNumbers(numbers);
      const range = max - min;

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

const escapeMarkdownCell = (value: string): string =>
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

/** Column metadata required to map between visible grid indices and database properties. */
export type GridColumn = { id: string; toggles: boolean };

/** Current visible row IDs and column metadata of a database table grid. */
export type GridShape = {
  columns: readonly GridColumn[];
  editable: boolean;
  limit: number;
  rowIds: readonly string[];
};

/** Row and column coordinate of a single cell inside a database table grid. */
export type GridCell = { columnId: string; rowId: string | null };

/** Keyboard event subset consumed by `gridCommand`. */
export type GridKey = {
  altKey: boolean;
  ctrlKey: boolean;
  key: string;
  metaKey: boolean;
  shiftKey: boolean;
};

/** Anchor and focus cell coordinates describing a rectangular grid selection. */
export type GridRange = { anchor: GridCell; focus: GridCell; rows: boolean };

/** Normalized inclusive row and column index bounds for a grid range. */
export type GridBounds = {
  bottom: number;
  left: number;
  right: number;
  top: number;
};

/** Discriminated navigation, editing, selection, or clipboard command returned by `gridCommand`. */
export type GridCommand =
  | { cell: GridCell; limit: number; type: 'move' }
  | { limit: number; range: GridRange; type: 'extend' }
  | { range: GridRange; type: 'select' }
  | { bounds: GridBounds; type: 'clear' }
  | { bounds: GridBounds; type: 'fill' }
  | { bounds: GridBounds | null; cut: boolean; type: 'copy' }
  | { text: string | null; type: 'edit' }
  | { type: 'toggle' }
  | { type: 'openMenu' }
  | { type: 'openRow' }
  | { to: 'block' | 'next' | 'previous'; type: 'leave' };

const TABLE_PAGE_SIZE = 50;

function extendRange(
  shape: GridShape,
  cell: GridCell,
  key: GridKey,
  range: GridRange | null
): GridCommand | null {
  if (cell.rowId === null) return null;

  const anchor = range?.anchor ?? cell;
  const from = range?.focus ?? cell;
  const move = gridCommand(shape, from, { ...key, shiftKey: false });

  if (move?.type !== 'move') return null;

  const rows = range?.rows ?? false;
  const focus = {
    columnId: rows ? from.columnId : move.cell.columnId,
    rowId: move.cell.rowId ?? shape.rowIds[0],
  };

  return { limit: move.limit, range: { anchor, focus, rows }, type: 'extend' };
}

/** Return normalized inclusive row and column bounds for a `GridRange`. */
export function rangeBounds(
  shape: GridShape,
  range: GridRange | null
): GridBounds | null {
  if (!range) return null;

  const column = (cell: GridCell) =>
    shape.columns.findIndex((candidate) => candidate.id === cell.columnId);
  const row = (cell: GridCell) =>
    cell.rowId === null ? -1 : shape.rowIds.indexOf(cell.rowId);
  const ends = [range.anchor, range.focus];
  const columns = ends.map(column);
  const rows = ends.map(row);

  if ([...columns, ...rows].some((index) => index < 0)) return null;

  return {
    bottom: Math.max(...rows),
    left: range.rows ? 0 : Math.min(...columns),
    right: range.rows ? shape.columns.length - 1 : Math.max(...columns),
    top: Math.min(...rows),
  };
}

/** Translate a keyboard event on a table grid cell into a structured `GridCommand`. */
export function gridCommand(
  shape: GridShape,
  cell: GridCell,
  key: GridKey,
  range: GridRange | null = null
): GridCommand | null {
  const mod = key.metaKey || key.ctrlKey;
  const lastColumn = shape.columns.length - 1;

  if (key.altKey && key.key.startsWith('Arrow')) return null;
  if (key.shiftKey && key.key.startsWith('Arrow')) {
    return extendRange(shape, cell, key, range);
  }
  if (mod && !key.shiftKey && !key.altKey && key.key.toLowerCase() === 'a') {
    const rendered = Math.min(shape.limit, shape.rowIds.length);

    if (rendered === 0) return null;

    return {
      range: {
        anchor: { columnId: shape.columns[0].id, rowId: shape.rowIds[0] },
        focus: {
          columnId: shape.columns[lastColumn].id,
          rowId: shape.rowIds[rendered - 1],
        },
        rows: false,
      },
      type: 'select',
    };
  }

  let columnIndex = shape.columns.findIndex(
    (column) => column.id === cell.columnId
  );
  let rowIndex = cell.rowId === null ? -1 : shape.rowIds.indexOf(cell.rowId);

  if (columnIndex < 0 || (cell.rowId !== null && rowIndex < 0)) return null;

  const target =
    rangeBounds(shape, range) ??
    (cell.rowId === null
      ? null
      : {
          bottom: rowIndex,
          left: columnIndex,
          right: columnIndex,
          top: rowIndex,
        });
  const letter = key.key.toLowerCase();

  if (mod && !key.shiftKey && !key.altKey) {
    if (letter === 'c' || letter === 'x') {
      return {
        bounds: target,
        cut: letter === 'x' && target !== null && shape.editable,
        type: 'copy',
      };
    }
    if (letter === 'd') {
      return target && shape.editable ? { bounds: target, type: 'fill' } : null;
    }
  }

  let { limit } = shape;
  const renderedRows = Math.min(limit, shape.rowIds.length);

  switch (key.key) {
    case 'ArrowLeft': {
      columnIndex = mod ? 0 : Math.max(0, columnIndex - 1);
      break;
    }
    case 'ArrowRight': {
      columnIndex = mod ? lastColumn : Math.min(lastColumn, columnIndex + 1);
      break;
    }
    case 'ArrowUp': {
      rowIndex = mod ? -1 : Math.max(-1, rowIndex - 1);
      break;
    }
    case 'ArrowDown': {
      if (mod) {
        rowIndex = renderedRows - 1;
      } else if (rowIndex < shape.rowIds.length - 1) {
        rowIndex += 1;
        if (rowIndex >= limit) limit += TABLE_PAGE_SIZE;
      }
      break;
    }
    case 'Home':
    case 'End': {
      columnIndex = key.key === 'Home' ? 0 : lastColumn;
      break;
    }
    case 'Tab': {
      if (mod || key.altKey) return null;
      columnIndex += key.shiftKey ? -1 : 1;
      if (columnIndex < 0) {
        columnIndex = lastColumn;
        rowIndex -= 1;
      } else if (columnIndex > lastColumn) {
        columnIndex = 0;
        rowIndex += 1;
      }
      if (rowIndex < -1) return { to: 'previous', type: 'leave' };
      if (rowIndex >= renderedRows) return { to: 'next', type: 'leave' };
      break;
    }
    case 'Backspace':
    case 'Delete': {
      if (key.altKey || !target || !shape.editable) return null;

      return { bounds: target, type: 'clear' };
    }
    case 'Escape': {
      if (cell.rowId === null || range?.rows) {
        return { to: 'block', type: 'leave' };
      }

      return {
        range: {
          anchor: {
            columnId: shape.columns[0].id,
            rowId: range?.anchor.rowId ?? cell.rowId,
          },
          focus: {
            columnId: shape.columns[lastColumn].id,
            rowId: range?.focus.rowId ?? cell.rowId,
          },
          rows: true,
        },
        type: 'select',
      };
    }
    case 'Enter': {
      if (key.altKey || key.shiftKey) return null;
      if (mod) return cell.rowId === null ? null : { type: 'openRow' };
      if (!shape.editable) return null;
      if (cell.rowId === null) return { type: 'openMenu' };
      return shape.columns[columnIndex].toggles
        ? { type: 'toggle' }
        : { text: null, type: 'edit' };
    }
    default: {
      const text =
        key.key === 'Process' ? '' : key.key.length === 1 ? key.key : null;

      if (text === null || !shape.editable || cell.rowId === null || mod) {
        return null;
      }
      if (shape.columns[columnIndex].toggles) {
        return key.key === ' ' ? { type: 'toggle' } : null;
      }
      return { text, type: 'edit' };
    }
  }

  return {
    cell: {
      columnId: shape.columns[columnIndex].id,
      rowId: shape.rowIds[rowIndex] ?? null,
    },
    limit,
    type: 'move',
  };
}

/** Return the initial focusable cell for a grid shape. */
export function startCell(
  shape: GridShape,
  remembered: GridCell | null
): GridCell {
  if (
    remembered &&
    shape.columns.some((column) => column.id === remembered.columnId)
  ) {
    const rowIndex =
      remembered.rowId === null ? -1 : shape.rowIds.indexOf(remembered.rowId);

    if (
      remembered.rowId === null ||
      (rowIndex >= 0 && rowIndex < shape.limit)
    ) {
      return remembered;
    }
  }

  return { columnId: shape.columns[0].id, rowId: shape.rowIds[0] ?? null };
}

/** Clamp or resolve a previously focused grid cell against the current grid shape. */
export function repairCell(
  before: GridShape,
  after: GridShape,
  cell: GridCell | null
): { cell: GridCell | null; limit: number } {
  if (cell === null) return { cell: null, limit: after.limit };

  let { columnId, rowId } = cell;

  if (!after.columns.some((column) => column.id === columnId)) {
    const oldIndex = before.columns.findIndex(
      (column) => column.id === columnId
    );
    const nextIndex = Math.min(Math.max(oldIndex, 0), after.columns.length - 1);

    columnId = after.columns[nextIndex].id;
  }
  if (rowId !== null && !after.rowIds.includes(rowId)) {
    const oldIndex = before.rowIds.indexOf(rowId);
    const nextIndex = Math.min(Math.max(oldIndex, 0), after.rowIds.length - 1);

    rowId = after.rowIds[nextIndex] ?? null;
  }

  const rowIndex = rowId === null ? -1 : after.rowIds.indexOf(rowId);
  let { limit } = after;

  if (rowIndex >= limit) {
    limit +=
      Math.ceil((rowIndex + 1 - limit) / TABLE_PAGE_SIZE) * TABLE_PAGE_SIZE;
  }

  return { cell: { columnId, rowId }, limit };
}

/** Clamp or resolve a previously selected grid range against the current grid shape. */
export function repairRange(
  before: GridShape,
  after: GridShape,
  range: GridRange | null
): GridRange | null {
  if (!range) return null;

  const anchor = repairCell(before, after, range.anchor).cell;
  const focus = repairCell(before, after, range.focus).cell;

  if (anchor?.rowId == null || focus?.rowId == null) return null;

  return { anchor, focus, rows: range.rows };
}

type WriteSource = Pick<DatabaseSnapshot, 'properties' | 'rows'>;

function rowWrite(
  row: DatabaseRow,
  columns: Array<WriteSource['properties'][number]>,
  source: DatabaseRow | null
): DatabaseRowValues[] {
  const write: DatabaseRowValues = { rowId: row.id };

  for (const property of columns) {
    if (property.type === 'title') {
      const title = source?.title ?? null;

      if ((row.title ?? null) !== title) write.title = title;
    } else {
      const cell = source?.cells[property.id] ?? null;

      if (
        JSON.stringify(row.cells[property.id] ?? null) !== JSON.stringify(cell)
      ) {
        write.cells = { ...write.cells, [property.id]: cell };
      }
    }
  }

  return write.title === undefined && write.cells === undefined ? [] : [write];
}

/** Build row writes that clear every editable cell inside a grid range. */
export function clearWrites(
  { properties, rows }: WriteSource,
  bounds: GridBounds
): DatabaseRowValues[] {
  const columns = properties.slice(bounds.left, bounds.right + 1);

  return rows
    .slice(bounds.top, bounds.bottom + 1)
    .flatMap((row) => rowWrite(row, columns, null));
}

/** Build row writes that copy the anchor cells across a target fill range. */
export function fillWrites(
  { properties, rows }: WriteSource,
  bounds: GridBounds
): DatabaseRowValues[] {
  const columns = properties.slice(bounds.left, bounds.right + 1);
  const from = bounds.bottom > bounds.top ? bounds.top : bounds.top - 1;
  const source = rows[from];

  if (!source) return [];

  return rows
    .slice(from + 1, bounds.bottom + 1)
    .flatMap((row) => rowWrite(row, columns, source));
}

const DATABASE_CELLS_MIME = 'application/x-database-cells';

/** Typed value decoded from clipboard HTML, TSV, or custom database cell payloads. */
export type PasteValue = boolean | number | string | readonly string[] | null;

type ClipboardProperty = DatabaseProperties[number];
type ClipboardTable = {
  properties: DatabaseProperties;
  rows: readonly DatabaseRow[];
};

const isPasteValue = (value: unknown): value is PasteValue => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return true;
  }
  if (typeof value === 'number') return Number.isFinite(value);

  return (
    Array.isArray(value) && value.every((entry) => typeof entry === 'string')
  );
};

function parseCellsPayload(raw: unknown): PasteValue[][] | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const { rows } = raw as { rows?: unknown };
  if (!Array.isArray(rows) || rows.length === 0) return null;

  const parsed: PasteValue[][] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || !row.every(isPasteValue)) return null;
    parsed.push(row);
  }

  return parsed;
}

function cellValue(row: DatabaseRow, property: ClipboardProperty): PasteValue {
  if (property.type === 'title') return row.title || null;

  const view = readCell(property, row.cells[property.id], row);

  switch (view.type) {
    case 'files':
    case 'person': {
      return view.value.length > 0 ? view.value : null;
    }
    case 'multi-select': {
      return view.value.length > 0
        ? view.value.map((option) => option.name)
        : null;
    }
    case 'select':
    case 'status': {
      return view.value ? [view.value.name] : null;
    }
    default: {
      return view.value;
    }
  }
}

function valueText(value: PasteValue): string {
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value;

  return value.join(', ');
}

const tsvField = (text: string): string =>
  /[\t\n\r"]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;

const escapeHtml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/** Serialize a selected database grid range into custom MIME, HTML table, and TSV strings. */
export function copyCells(
  { properties, rows }: ClipboardTable,
  bounds: GridBounds
): Record<string, string> {
  const columns = properties.slice(bounds.left, bounds.right + 1);
  const values = rows
    .slice(bounds.top, bounds.bottom + 1)
    .map((row) => columns.map((property) => cellValue(row, property)));
  const texts = values.map((row) => row.map(valueText));

  return {
    [DATABASE_CELLS_MIME]: JSON.stringify({ rows: values }),
    'text/html': `<table><tbody>${texts
      .map(
        (row) =>
          `<tr>${row
            .map(
              (text) => `<td>${escapeHtml(text).replaceAll('\n', '<br>')}</td>`
            )
            .join('')}</tr>`
      )
      .join('')}</tbody></table>`,
    'text/plain': texts.map((row) => row.map(tsvField).join('\t')).join('\n'),
  };
}

function splitTsv(text: string, quotes: boolean): string[][] | null {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let index = 0;

  const endField = () => {
    row.push(field);
    field = '';
  };

  while (index < text.length) {
    if (quotes && field === '' && text[index] === '"') {
      index += 1;

      for (;;) {
        if (index >= text.length) return null;
        if (text[index] !== '"') {
          field += text[index];
          index += 1;
        } else if (text[index + 1] === '"') {
          field += '"';
          index += 2;
        } else {
          index += 1;
          break;
        }
      }
      if (index < text.length && text[index] !== '\t' && text[index] !== '\n') {
        return null;
      }
      continue;
    }

    const char = text[index];

    index += 1;
    if (char === '\t') {
      endField();
    } else if (char === '\n') {
      endField();
      rows.push(row);
      row = [];
    } else {
      field += char;
    }
  }
  if (field !== '' || row.length > 0) {
    endField();
    rows.push(row);
  }

  return rows;
}

function parseTsv(text: string): string[][] {
  const normalized = text.replace(/\r\n?/g, '\n');

  return splitTsv(normalized, true) ?? splitTsv(normalized, false) ?? [];
}

function findFirstTable(
  node: DefaultTreeAdapterTypes.ParentNode
): DefaultTreeAdapterTypes.Element | null {
  for (const child of node.childNodes) {
    if (defaultTreeAdapter.isElementNode(child)) {
      if (child.tagName === 'table') return child;
      const found = findFirstTable(child);
      if (found) return found;
    }
  }

  return null;
}

function collectDirectTableRows(
  node: DefaultTreeAdapterTypes.Element,
  out: DefaultTreeAdapterTypes.Element[]
): void {
  for (const child of node.childNodes) {
    if (!defaultTreeAdapter.isElementNode(child)) continue;
    if (child.tagName === 'table') continue;
    if (child.tagName === 'tr') {
      out.push(child);
    } else {
      collectDirectTableRows(child, out);
    }
  }
}

function extractCellRawText(node: DefaultTreeAdapterTypes.Element): string {
  let text = '';

  for (const child of node.childNodes) {
    if (defaultTreeAdapter.isTextNode(child)) {
      text += child.value.replace(/\s+/g, ' ');
    } else if (defaultTreeAdapter.isElementNode(child)) {
      if (child.tagName === 'br') {
        text += '\n';
      } else {
        text += extractCellRawText(child);
      }
    }
  }

  return text;
}

function formatHtmlCell(cell: DefaultTreeAdapterTypes.Element): string {
  return extractCellRawText(cell)
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim();
}

function parseHtmlTable(html: string): string[][] | null {
  const doc = parseHtml(html);
  const table = findFirstTable(doc);

  if (!table) return null;

  const trs: DefaultTreeAdapterTypes.Element[] = [];
  collectDirectTableRows(table, trs);

  const rows = trs
    .map((tr) =>
      tr.childNodes
        .filter(
          (child): child is DefaultTreeAdapterTypes.Element =>
            defaultTreeAdapter.isElementNode(child) &&
            (child.tagName === 'td' || child.tagName === 'th')
        )
        .map(formatHtmlCell)
    )
    .filter((row) => row.length > 0);

  return rows.length > 0 ? rows : null;
}

/** Minimal clipboard reader interface matching `DataTransfer.getData`. */
export type ClipboardSource = { getData: (type: string) => string };

/** Read a 2D matrix of typed paste values from custom database MIME, HTML table, or TSV clipboard data. */
export function readPaste(data: ClipboardSource): PasteValue[][] | null {
  const payload = data.getData(DATABASE_CELLS_MIME);

  if (payload) {
    try {
      const parsed = parseCellsPayload(JSON.parse(payload));

      if (parsed) return parsed;
    } catch {
      // Ignore malformed custom MIME payloads and fall through to HTML/TSV.
    }
  }

  const html = data.getData('text/html');

  if (html) {
    const table = parseHtmlTable(html);

    if (table) return table;
  }

  const text = data.getData('text/plain');
  const rows = text ? parseTsv(text) : [];

  return rows.length > 0 ? rows : null;
}

const storable = (text: string): string =>
  text.replaceAll('\u0000', '').toWellFormed();

const NUMBER_RE = /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i;
const GROUPED_RE = /^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/;
const CHECKED_VALUES = new Set([
  '1',
  'checked',
  'on',
  'true',
  'x',
  'y',
  'yes',
  '☑',
  '✓',
  '✔',
]);

const pad2 = (value: number): string => String(value).padStart(2, '0');

function parseDate(text: string): string | null {
  const trimmed = text.trim();
  const iso = trimmed.slice(0, 10);

  if (isDate(iso) && /^$|^[T ]/.test(trimmed.slice(10))) {
    return iso;
  }
  if (!/[a-z/]/i.test(trimmed)) return null;

  const time = Date.parse(trimmed);

  if (Number.isNaN(time)) return null;

  const date = new Date(time);

  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** Computed row updates, new rows, and select option additions for a clipboard paste. */
export type PastePlan = {
  added: DatabaseRowValues[];
  options: AddOption[];
  rows: DatabaseRowValues[];
};

/** Compute cell edits, appended rows, and new select options for pasting a matrix at a grid range. */
export function pastePlan(
  { properties, rows }: ClipboardTable,
  target: GridBounds,
  clip: ReadonlyArray<readonly PasteValue[]>,
  newId: () => string
): PastePlan {
  const optionLists = new Map<string, SelectOption[]>();
  const options: AddOption[] = [];

  const resolveOptionIds = (
    property: ValueProperty,
    names: readonly string[]
  ) => {
    const list = optionLists.get(property.id) ?? [...property.options];

    optionLists.set(property.id, list);

    const ids: string[] = [];

    for (const raw of names) {
      const name = storable(
        raw.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH)
      ).trim();

      if (!name) continue;

      let option =
        list.find((candidate) => candidate.name === name) ??
        list.find(
          (candidate) => candidate.name.toLowerCase() === name.toLowerCase()
        );

      if (!option) {
        if (list.length >= MAX_OPTIONS) continue;

        option = {
          color: OPTION_COLORS[list.length % OPTION_COLORS.length],
          id: newId(),
          name,
        };
        list.push(option);
        options.push({ option, propertyId: property.id, type: 'addOption' });
      }
      if (!ids.includes(option.id)) ids.push(option.id);
    }

    return ids;
  };

  const toCell = (property: ValueProperty, value: PasteValue): Cell | null => {
    if (value === null) return null;

    const text = valueText(value);

    switch (property.type) {
      case 'checkbox': {
        if (typeof value === 'boolean') return value || null;
        if (typeof value === 'number') return value !== 0 || null;

        return CHECKED_VALUES.has(text.trim().toLowerCase()) || null;
      }
      case 'created-time':
      case 'edited-time': {
        return null;
      }
      case 'date': {
        return typeof value === 'string' ? parseDate(value) : null;
      }
      case 'files':
      case 'person': {
        const items = (Array.isArray(value) ? value : text.split(','))
          .map((entry) =>
            storable(
              entry
                .trim()
                .slice(
                  0,
                  property.type === 'person' ? MAX_NAME_LENGTH : MAX_TEXT_LENGTH
                )
            )
          )
          .filter(Boolean);
        const deduped = [...new Set(items)].slice(
          0,
          property.type === 'person' ? 50 : 20
        );

        return deduped.length > 0 ? deduped : null;
      }
      case 'multi-select':
      case 'select':
      case 'status': {
        const isSingle =
          property.type === 'select' || property.type === 'status';
        const names =
          typeof value === 'object'
            ? value
            : isSingle
              ? [text]
              : text.split(',');
        const ids = resolveOptionIds(
          property,
          isSingle ? names.slice(0, 1) : names
        );

        return ids.length > 0 ? ids : null;
      }
      case 'number': {
        if (typeof value === 'number') return value;

        const trimmed = text.trim();
        const compact = GROUPED_RE.test(trimmed)
          ? trimmed.replaceAll(',', '')
          : trimmed;

        return NUMBER_RE.test(compact) && Number.isFinite(Number(compact))
          ? Number(compact)
          : null;
      }
      case 'text':
      case 'url': {
        return storable(text.slice(0, MAX_TEXT_LENGTH)) || null;
      }
      default: {
        return null;
      }
    }
  };

  const single = clip.length === 1 && clip[0].length === 1;
  const height = single ? target.bottom - target.top + 1 : clip.length;
  let maxClipRowLength = 0;
  for (const row of clip) {
    if (row.length > maxClipRowLength) maxClipRowLength = row.length;
  }
  const width = single ? target.right - target.left + 1 : maxClipRowLength;
  const plan: PastePlan = { added: [], options, rows: [] };

  for (let rowOffset = 0; rowOffset < height; rowOffset += 1) {
    const existing = rows[target.top + rowOffset];
    const change: DatabaseRowValues = { rowId: existing?.id ?? newId() };
    const cells: Record<string, Cell | null> = {};

    for (let columnOffset = 0; columnOffset < width; columnOffset += 1) {
      const property = properties[target.left + columnOffset];
      const value = single
        ? clip[0][0]
        : (clip[rowOffset][columnOffset] ?? null);

      if (!property) break;
      if (property.type === 'title') {
        const title =
          storable(valueText(value).slice(0, MAX_TITLE_LENGTH)) || null;

        if (!existing || (existing.title || null) !== title) {
          change.title = title;
        }
        continue;
      }
      if (isReadOnlyPropertyType(property.type)) continue;

      const cell = toCell(property, value);

      if (
        existing
          ? JSON.stringify(existing.cells[property.id] ?? null) !==
            JSON.stringify(cell)
          : cell !== null
      ) {
        cells[property.id] = cell;
      }
    }

    if (Object.keys(cells).length > 0) change.cells = cells;
    if (!existing) plan.added.push(change);
    else if (change.title !== undefined || change.cells) plan.rows.push(change);
  }

  return plan;
}

type EffectReplayResult<T> =
  | { status: 'applied'; value: T }
  | { reason?: string; status: 'blocked' }
  | { cascade?: false; reason?: string; status: 'skipped' };

type EffectReplayContext<T> = {
  firstWrite?: Promise<EffectReplayResult<T>>;
};

/** Replay outcome compatible with `HistoryCoordinatorAction` callbacks. */
export type DatabaseHistoryActionStatus = 'applied' | 'blocked' | 'skipped';

/** Deadline state exposed to `createAction` undo and redo callbacks. */
export type DatabaseHistoryActionContext = Readonly<{
  isTimedOut: () => boolean;
}>;

/** Input for creating a taint-tracked undo/redo database action. */
export type DatabaseHistoryActionInput = Readonly<{
  databaseId: string;
  forward?: Promise<boolean> | (() => Promise<boolean>);
  keys: readonly string[];
  label: string;
  mergeKey?: string;
  mergeWindowMs?: number;
  redo: (
    signal: AbortSignal,
    context: DatabaseHistoryActionContext
  ) => Promise<DatabaseHistoryActionStatus | undefined> | Promise<void>;
  scopeKey?: string;
  undo: (
    signal: AbortSignal,
    context: DatabaseHistoryActionContext
  ) => Promise<DatabaseHistoryActionStatus | undefined> | Promise<void>;
}>;

const REPLAY_TIMEOUT_MS = 10_000;
const REPLAY_ABORT_MS = 30_000;

/** Payload sent to persist a database undo or redo replay step. */
export type DatabaseReplayRequest = {
  databaseId: string;
  expect?: DatabaseRowValues[];
  reorder?: { afterRowId: string | null; rowId: string };
  replayTag?: string;
  restore?: DatabaseRowValues[];
  rows?: DatabaseRowValues[];
  trash?: DatabaseRowValues[];
};

/** Classified persistence failure returned by `classifyError`. */
export type DatabaseHistoryError =
  | { kind: 'blocked' | 'conflict' | 'error' | 'not_found'; reason?: string }
  | { kind: 'unanswered' };

export type DatabaseReplayError = Error & { readonly code?: string };

/** Persistence callbacks and timeouts for `createDatabaseHistory`. */
export type DatabaseHistoryOptions = {
  apply: (request: DatabaseReplayRequest) => void;
  classifyError: (error: unknown) => DatabaseHistoryError;
  isOnline: () => boolean;
  notify: (message: string) => void;
  queue: <T>(databaseId: string, task: () => Promise<T>) => Promise<T>;
  send: (req: DatabaseReplayRequest, signal: AbortSignal) => Promise<unknown>;
  abortMs?: number;
  timeoutMs?: number;
};

/** Controller coordinating database writes with editor undo and redo history. */
export type DatabaseHistory = ReturnType<typeof createDatabaseHistory>;

const HISTORY_MSG: Record<string, string> = {
  conflict: 'someone else changed it',
  not_found: 'the row or database is no longer available',
  overlap: 'someone else changed the same cells',
  queue: 'an earlier change is still saving',
  save: 'the save did not answer',
  send: 'the request did not answer',
  unsaved: 'the change was not saved',
};

let nextHistorySeq = 1;

const stepKeys = (
  { added, after, databaseId: db }: DatabaseWriteStep,
  w?: boolean
) => [
  ...added.map((a) => `r:${db}\0${a.rowId}`),
  ...(w ? [] : added.map((a) => `c:${db}\0${a.rowId}`)),
  ...after.flatMap(({ cells, rowId, title }) => {
    const r = `${db}\0${rowId}`;
    const keys = Object.keys(cells ?? {}).map((col) => `f:${r}\0${col}`);
    if (title !== undefined) keys.push(`t:${r}`);
    if (keys.length) keys.push(`${w ? 'c' : 'r'}:${r}`);
    return keys;
  }),
];

const buildReplayRequest = (step: DatabaseWriteStep): DatabaseReplayRequest => {
  const undo = step.target === 'before';
  const before = step.before ?? [];
  const [rows, expect] = undo ? [before, step.after] : [step.after, before];
  const req: DatabaseReplayRequest = { databaseId: step.databaseId };
  if (rows.length) req.rows = rows;
  if (expect.length) req.expect = expect;
  if (step.added.length) {
    req.replayTag = `${DATABASE_REPLAY_TAG_PREFIX}${step.writeId}`;
    req[undo ? 'trash' : 'restore'] = step.added;
  }
  if (
    step.reorder &&
    !(undo && step.added.some((row) => row.rowId === step.reorder?.rowId))
  ) {
    req.reorder = {
      afterRowId: undo
        ? step.reorder.beforeAfterRowId
        : step.reorder.afterRowId,
      rowId: step.reorder.rowId,
    };
  }
  return req;
};

const historyErrMsg = (c: DatabaseHistoryError): string =>
  ('reason' in c && c.reason?.trim()) || '';

/** Create a history controller that records and replays database writes on editor undo/redo. */
export function createDatabaseHistory(opt: DatabaseHistoryOptions) {
  const { abortMs = REPLAY_ABORT_MS, timeoutMs = REPLAY_TIMEOUT_MS } = opt;
  const taint = new Map<string, number>();
  const pending = new Map<string, number>();
  const listeners = new Set<() => void>();

  const markTainted = (keys: readonly string[], mark: number) => {
    for (const k of keys) {
      if (mark > (taint.get(k) ?? 0)) taint.set(k, mark);
    }
  };
  const taintHit = (keys: readonly string[], seq: number) => {
    const hit = Math.max(0, ...keys.map((k) => taint.get(k) ?? 0));
    return hit && hit >= seq ? hit : 0;
  };
  const notifySkip = (verb: 'redone' | 'undone', cause: string) => {
    const reason = cause.trim() || 'Could not save the database.';
    opt.notify(`Skipped a change that can no longer be ${verb}: ${reason}`);
    return reason;
  };
  const bump = (id: string, delta: number) => {
    const n = (pending.get(id) ?? 0) + delta;
    if (n) pending.set(id, n);
    else pending.delete(id);
    for (const fn of listeners) fn();
  };
  const runGuarded = async <T>(cfg: {
    databaseId: string;
    keys: () => readonly string[];
    onOffline: () => T;
    onTimeout: () => T;
    prepare?: () => Promise<T | null>;
    run: (signal: AbortSignal, isTimedOut: () => boolean) => Promise<T>;
    seq: number;
    skip: (cause: string, mark?: number) => T;
  }): Promise<T> => {
    const checkReady = () => {
      const hit = taintHit(cfg.keys(), cfg.seq);
      if (hit) return cfg.skip(HISTORY_MSG.overlap, hit);
      return opt.isOnline() ? null : cfg.onOffline();
    };
    const early = checkReady();
    if (early !== null) return early;

    const deadline = Date.now() + timeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let started = false;
    let timedOutResult: T | null = null;
    const ac = new AbortController();
    const isTimedOut = () => timedOutResult !== null || Date.now() >= deadline;
    const giveUp = () => {
      if (timedOutResult === null) {
        if (!started) ac.abort();
        timedOutResult = cfg.onTimeout();
      }
      return timedOutResult;
    };

    let pendingReleased = false;
    const releasePending = () => {
      if (pendingReleased) return;
      pendingReleased = true;
      bump(cfg.databaseId, -1);
    };

    const runQueued = async (): Promise<T> => {
      if (isTimedOut()) return giveUp();
      if (cfg.prepare) {
        const prepared = await cfg.prepare();
        const settled = timedOutResult ?? prepared;
        if (settled !== null) return settled;
      }
      if (isTimedOut()) return giveUp();
      const ready = checkReady();
      if (ready !== null) return ready;

      started = true;
      const abortTimer = setTimeout(() => ac.abort(), abortMs);
      try {
        const result = await cfg.run(ac.signal, isTimedOut);
        return timedOutResult ?? result;
      } catch (error) {
        if (timedOutResult !== null) return timedOutResult;
        const c = opt.classifyError(error);
        return cfg.skip(historyErrMsg(c) || HISTORY_MSG[c.kind] || '');
      } finally {
        clearTimeout(abortTimer);
        releasePending();
      }
    };

    bump(cfg.databaseId, 1);
    let queuedSettled = false;
    const queued = opt.queue(cfg.databaseId, runQueued).finally(() => {
      queuedSettled = true;
    });
    try {
      const limit = new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(giveUp()), timeoutMs);
      });
      return await Promise.race([limit, queued]);
    } finally {
      clearTimeout(timer);
      if (!started || queuedSettled) releasePending();
    }
  };

  const replayWrite = async (
    initial: DatabaseWriteStep,
    { firstWrite }: EffectReplayContext<DatabaseWriteStep>
  ): Promise<EffectReplayResult<DatabaseWriteStep>> => {
    let step = initial;
    const mark = nextHistorySeq;
    let phase = step.before === null && firstWrite ? 'save' : 'queue';
    let applied: DatabaseReplayRequest | null = null;
    const saved = firstWrite?.catch(() => null);
    void saved?.then(() => void (phase = phase === 'save' ? 'queue' : phase));
    const skipStep = (cause: string, taintMark = mark, cascade?: false) => {
      markTainted(stepKeys(step, true), taintMark);
      const reason = notifySkip(
        step.target === 'before' ? 'undone' : 'redone',
        cause
      );
      return cascade === false
        ? { cascade, reason, status: 'skipped' as const }
        : { reason, status: 'skipped' as const };
    };

    const res = await runGuarded<EffectReplayResult<DatabaseWriteStep>>({
      databaseId: step.databaseId,
      keys: () => stepKeys(step),
      onOffline: () => skipStep('offline'),
      onTimeout: () => skipStep(HISTORY_MSG[phase], mark, false),
      prepare:
        step.before === null
          ? async () => {
              const first = await saved;
              if (first && first.status !== 'applied') {
                return { reason: first.reason ?? 'skipped', status: 'skipped' };
              }
              const b =
                first && !first.value.unanswered ? first.value.before : null;
              if (b === null) return skipStep(HISTORY_MSG.unsaved);
              step = {
                ...step,
                before: b,
                ...(first?.value.reorder
                  ? { reorder: first.value.reorder }
                  : { reorder: undefined }),
              };
              return null;
            }
          : undefined,
      run: async (signal) => {
        const req = buildReplayRequest(step);
        phase = 'send';
        await opt.send(req, signal);
        applied = req;
        return { status: 'applied', value: step };
      },
      seq: step.seq ?? 0,
      skip: skipStep,
    });

    if (applied && res.status === 'applied') {
      try {
        opt.apply(applied);
      } catch {
        // ignore optimistic cache errors
      }
    }
    return res;
  };

  const createAction = (input: DatabaseHistoryActionInput) => {
    nextHistorySeq += 1;
    const seq = nextHistorySeq;
    const runSide = (
      direction: 'redo' | 'undo',
      run: DatabaseHistoryActionInput['undo']
    ): Promise<DatabaseHistoryActionStatus> => {
      const mark = nextHistorySeq;
      const verb = direction === 'undo' ? 'undone' : 'redone';
      const skipAction = (cause: string, taintMark = mark) => {
        markTainted(input.keys, taintMark);
        notifySkip(verb, cause);
        return 'skipped' as const;
      };

      const { forward } = input;
      return runGuarded<DatabaseHistoryActionStatus>({
        databaseId: input.databaseId,
        keys: () => input.keys,
        onOffline: () => {
          notifySkip(verb, 'offline');
          return 'blocked';
        },
        onTimeout: () => skipAction(HISTORY_MSG.send),
        prepare: forward
          ? async () => {
              const p = typeof forward === 'function' ? forward() : forward;
              return (await p.catch(() => false)) ? null : 'skipped';
            }
          : undefined,
        run: async (signal, isTimedOut) => {
          const status = (await run(signal, { isTimedOut })) ?? 'applied';
          if (status === 'skipped' && !isTimedOut()) {
            markTainted(input.keys, mark);
          }
          return status;
        },
        seq,
        skip: skipAction,
      });
    };

    return {
      label: input.label,
      ...(input.mergeKey ? { mergeKey: input.mergeKey } : {}),
      ...(input.mergeWindowMs !== undefined
        ? { mergeWindowMs: input.mergeWindowMs }
        : {}),
      redo: () => runSide('redo', input.redo),
      ...(input.scopeKey ? { scopeKey: input.scopeKey } : {}),
      undo: () => runSide('undo', input.undo),
    };
  };

  return {
    createAction,
    isReplaying: (databaseId: string) => pending.has(databaseId),
    record: (input: {
      editor: Editor;
      save: () => Promise<{
        old: DatabaseRowValues[];
        reorderFailed?: boolean;
      }>;
      step: DatabaseWriteStep;
    }) => {
      nextHistorySeq += 1;
      const rec: DatabaseWriteStep = { ...input.step, seq: nextHistorySeq };
      const firstWrite: Promise<EffectReplayResult<DatabaseWriteStep>> = input
        .save()
        .then(
          ({ old, reorderFailed }) => {
            const { reorder, ...rest } = rec;
            return {
              status: 'applied',
              value: {
                ...rest,
                before: old,
                ...(!reorderFailed && reorder ? { reorder } : {}),
              },
            };
          },
          (error: unknown) => {
            const c = opt.classifyError(error);
            return c.kind !== 'error' && c.kind !== 'unanswered'
              ? { reason: historyErrMsg(c) || c.kind, status: 'blocked' }
              : { status: 'applied', value: { ...rec, unanswered: true } };
          }
        );
      const historyApi = input.editor.api.history as
        | {
            record?: (
              effect: typeof databaseWriteEffect,
              step: DatabaseWriteStep,
              options?: {
                firstWrite: Promise<EffectReplayResult<DatabaseWriteStep>>;
              }
            ) => void;
          }
        | undefined;
      historyApi?.record?.(databaseWriteEffect, rec, { firstWrite });
    },
    replayWrite,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}

/** Apply row updates, additions, removals, restores, and optional reorder to a snapshot. */
export function applySnapshotRowWrite(
  database: DatabaseSnapshot,
  input: {
    added?: readonly DatabaseRowValues[];
    reorder?: { afterRowId: string | null; rowId: string };
    restore?: readonly DatabaseRowValues[];
    rows?: readonly DatabaseRowValues[];
    trash?: readonly DatabaseRowValues[];
  },
  now = new Date()
): DatabaseSnapshot {
  const { properties } = database;
  const trashed = input.trash?.length
    ? new Set(input.trash.map((row) => row.rowId))
    : null;
  const baseRows = trashed
    ? database.rows.filter((row) => !trashed.has(row.id))
    : database.rows;
  const updatedRows = input.rows?.length
    ? applyRowValues(properties, baseRows, input.rows, now)
    : baseRows;
  const toAppend = [...(input.added ?? []), ...(input.restore ?? [])];
  const rows = toAppend.length
    ? appendRows(properties, updatedRows, toAppend, now)
    : updatedRows;
  const next = { ...database, rows };

  return input.reorder
    ? reorderDatabaseSnapshotRows(
        next,
        input.reorder.rowId,
        input.reorder.afterRowId
      )
    : next;
}

export function applyDatabaseRowWrite(
  database: DatabaseSnapshot,
  rows: readonly DatabaseRowValues[],
  additions?: DatabaseAdditions,
  reorder?: { afterRowId: string | null; rowId: string },
  now = new Date()
): DatabaseSnapshot {
  let { properties } = database;
  if (additions?.options) {
    for (const opt of additions.options) {
      properties = applySchemaChange(properties, opt);
    }
  }
  return applySnapshotRowWrite(
    { ...database, properties },
    {
      added: additions?.added,
      reorder,
      rows,
    },
    now
  );
}

/** Row/cell persistence request passed to `DatabaseRuntimeTransport.write`. */
export type DatabaseRuntimeWriteInput = Omit<
  DatabaseReplayRequest,
  'reorder'
> & {
  newRows?: DatabaseRowValues[];
};

/** Previous cell values returned by `DatabaseRuntimeTransport.write` for undo. */
export type DatabaseRuntimeWriteResult = {
  old: DatabaseRowValues[];
};

/** Receipt returned by `DatabaseRuntimeTransport.changeSchema`. */
export type DatabaseRuntimeSchemaChangeResult = {
  deletedCells?: Array<{ rowId: string; value: Cell }>;
};

/** Receipt returned by `DatabaseRuntimeTransport.archiveRows`. */
export type DatabaseRuntimeArchiveResult = {
  batchId?: string | null;
  rowIds: string[];
};

/** Receipt returned by `DatabaseRuntimeTransport.restoreRows`. */
export type DatabaseRuntimeRestoreResult = {
  rowIds: string[];
};

/** Optional row-template persistence capability for `DatabaseRuntimeTransport`. */
export type DatabaseRuntimeTemplateTransport = {
  create: (
    input: {
      databaseId: string;
      name: string;
      cells?: Record<string, Cell | null>;
      icon?: string | null;
      isDefault?: boolean;
    },
    signal: AbortSignal
  ) => Promise<{ template: DatabaseRowTemplate }>;
  createRow: (
    input: {
      databaseId: string;
      templateId: string;
      cells?: Record<string, Cell | null>;
      title?: string | null;
    },
    signal: AbortSignal
  ) => Promise<{ rowId: string }>;
  delete: (
    input: { databaseId: string; templateId: string },
    signal: AbortSignal
  ) => Promise<unknown>;
  restore: (
    input: { databaseId: string; isDefault: boolean; templateId: string },
    signal: AbortSignal
  ) => Promise<{ template: DatabaseRowTemplate }>;
  update: (
    input: {
      databaseId: string;
      templateId: string;
      cells?: Record<string, Cell | null>;
      icon?: string | null;
      isDefault?: boolean;
      name?: string;
    },
    signal: AbortSignal
  ) => Promise<{ template: DatabaseRowTemplate }>;
};

/** Persistence transport for `createDatabaseRuntime`. */
export type DatabaseRuntimeTransport = {
  archiveRows: (
    input: { databaseId: string; rowIds: string[] },
    signal: AbortSignal
  ) => Promise<DatabaseRuntimeArchiveResult>;
  changeSchema: (
    input: {
      change: SchemaChange;
      databaseId: string;
      restoreCells?: Array<{ rowId: string; value: Cell }>;
    },
    signal: AbortSignal
  ) => Promise<DatabaseRuntimeSchemaChangeResult>;
  createView: (
    input: {
      databaseId: string;
      layout: DatabaseLayout;
      configPatch?: ViewConfigPatch;
      groupBy?: string | null;
      id?: string;
      name?: string | null;
    },
    signal: AbortSignal
  ) => Promise<{ view: DatabaseView }>;
  deleteView: (
    input: { databaseId: string; viewId: string },
    signal: AbortSignal
  ) => Promise<unknown>;
  duplicateRows: (
    input: { databaseId: string; rowIds: string[] },
    signal: AbortSignal
  ) => Promise<{ createdIds: string[] }>;
  duplicateView: (
    input: { databaseId: string; viewId: string },
    signal: AbortSignal
  ) => Promise<{ view: DatabaseView }>;
  reorderRows: (
    input: { afterRowId: string | null; databaseId: string; rowId: string },
    signal: AbortSignal
  ) => Promise<unknown>;
  reorderViews: (
    input: { databaseId: string; viewIds: string[] },
    signal: AbortSignal
  ) => Promise<unknown>;
  restoreRows: (
    input: { batchId?: string; databaseId: string; rowIds: string[] },
    signal: AbortSignal
  ) => Promise<DatabaseRuntimeRestoreResult>;
  updateView: (
    input: DatabaseViewPatch & { databaseId: string; viewId: string },
    signal: AbortSignal
  ) => Promise<unknown>;
  write: (
    input: DatabaseRuntimeWriteInput,
    signal: AbortSignal
  ) => Promise<DatabaseRuntimeWriteResult>;
  beforeRequest?: (databaseId: string) => Promise<void> | void;
  templates?: DatabaseRuntimeTemplateTransport;
};

/** Metadata describing secondary caches affected by a database reload. */
export type DatabaseRuntimeReloadOptions = {
  includeTrash?: boolean;
  rowIds?: readonly string[];
};

/** Structural coordinator contract compatible with `platejs/history`'s `HistoryCoordinator`. */
export type DatabaseRuntimeHistory = {
  record: (action: ReturnType<DatabaseHistory['createAction']>) => string;
  remove: (id: string) => unknown;
};

/** Configuration for `createDatabaseRuntime`. */
export type DatabaseRuntimeOptions = {
  getSnapshot: (databaseId: string) => DatabaseSnapshot | null | undefined;
  patchSnapshot: (
    databaseId: string,
    update: (database: DatabaseSnapshot) => DatabaseSnapshot,
    options?: { cancelRefetch?: boolean }
  ) => void;
  reload: (databaseId: string, options?: DatabaseRuntimeReloadOptions) => void;
  transport: DatabaseRuntimeTransport | Record<string, unknown>;
  abortMs?: number;
  autofill?: {
    adapter: DatabaseAutofillAdapter;
    debounceMs?: number;
    getModel?: () => string | undefined;
    maxBurstReruns?: number;
    onError?: (
      error: unknown,
      context: { databaseId: string; propertyId: string }
    ) => void;
    prepareRows?: (
      databaseId: string,
      rowIds: readonly string[]
    ) => Promise<void>;
  };
  classifyError?: (error: unknown) => DatabaseHistoryError;
  history?: DatabaseRuntimeHistory;
  isOnline?: () => boolean;
  notify?: (message: string) => void;
  onArchived?: (event: {
    actionId: string | null;
    databaseId: string;
    rowIds: readonly string[];
  }) => void;
  onRowsPatched?: (
    databaseId: string,
    rows: readonly DatabaseRowValues[]
  ) => void;
  timeoutMs?: number;
};

/** Editor and optional history scope bound to a `DatabaseEdit` instance. */
export type DatabaseRuntimeEditContext = {
  editor: Editor;
  scopeKey?: () => string | undefined;
};

/** Optional row-page auto-update binding for `DatabaseRuntime.bindEditor`. */
export type DatabaseRuntimeBindEditorOptions = {
  databaseId?: string;
  pageId?: string | null;
};

/** Headless per-store controller coordinating database persistence, undo/redo, and auto-update. */
export type DatabaseRuntime = {
  bindEditor: (
    editor: Editor,
    options?: DatabaseRuntimeBindEditorOptions
  ) => () => void;
  createEdit: (
    databaseId: string,
    context: DatabaseRuntimeEditContext
  ) => DatabaseEdit;
  dispose: () => void;
  getAutoUpdating: (
    databaseId: string
  ) => Readonly<Record<string, readonly string[]>>;
  isSaving: (databaseId: string) => boolean;
  schedulePageEdit: (databaseId: string, rowId: string) => void;
  subscribe: (listener: () => void) => () => void;
};

const EMPTY_AUTO_UPDATING: Readonly<Record<string, readonly string[]>> =
  Object.freeze({});

export function createDatabaseRuntime(
  options?: DatabaseRuntimeOptions
): DatabaseRuntime {
  const listeners = new Set<() => void>();
  const boundEditors = new Map<Editor, () => void>();
  const savingCounts = new Map<string, number>();
  const autoUpdating = new Map<
    string,
    Readonly<Record<string, readonly string[]>>
  >();
  const scheduledEdits = new Map<string, Set<string>>();

  const notify = () => {
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const patchDb = (
    databaseId: string,
    updater: (db: DatabaseSnapshot) => DatabaseSnapshot
  ): DatabaseSnapshot | null => {
    const current = options?.getSnapshot(databaseId);
    if (!current) return null;
    let updated: DatabaseSnapshot = current;
    options?.patchSnapshot(databaseId, (db) => {
      updated = updater(db);
      return updated;
    });
    notify();
    return updated;
  };

  return {
    bindEditor: (editor, bindOptions) => {
      const existing = boundEditors.get(editor);
      if (existing) existing();
      const unsub = editor.subscribe(() => {
        if (bindOptions?.databaseId) {
          notify();
        }
      });
      const cleanup = () => {
        unsub();
        boundEditors.delete(editor);
      };
      boundEditors.set(editor, cleanup);
      return cleanup;
    },
    createEdit: (databaseId, _context): DatabaseEdit => {
      void _context;
      return {
        archiveRows: (rowIds) => {
          if (rowIds.length === 0) return Promise.resolve(false);
          const res = patchDb(databaseId, (db) =>
            archiveDatabaseSnapshotRows(db, rowIds)
          );
          options?.reload(databaseId, { rowIds });
          return Promise.resolve(res !== null);
        },
        changeSchema: (change) => {
          const res = patchDb(databaseId, (db) => {
            const properties = applySchemaChange(db.properties, change);
            const nextViews = db.views.map((view) => {
              const updated = updateDatabaseSnapshotView(
                { ...db, properties },
                view.id,
                { configPatch: {} }
              ).views.find((candidate) => candidate.id === view.id);
              return updated ?? view;
            });
            return {
              ...db,
              properties,
              views: [nextViews[0], ...nextViews.slice(1)],
            };
          });
          return res !== null;
        },
        createRowFromTemplate: (templateId, overrides) => {
          const snapshot = options?.getSnapshot(databaseId);
          const tpl = snapshot?.templates?.find((t) => t.id === templateId);
          if (!snapshot || !tpl) return Promise.resolve(null);
          const rowId = createDatabaseKey();
          const mergedCells: Record<string, Cell | null> = {
            ...tpl.cells,
            ...overrides?.cells,
          };
          const now = new Date();
          const newRow: DatabaseRow = {
            canOpen: true,
            cells: parseStoredCells(snapshot.properties, mergedCells),
            createdAt: now,
            icon: tpl.icon,
            id: rowId,
            title:
              (overrides?.title !== undefined ? overrides.title : tpl.name) ||
              null,
            updatedAt: now,
          };
          patchDb(databaseId, (db) => ({
            ...db,
            rows: [...db.rows, newRow],
          }));
          return Promise.resolve(rowId);
        },
        createTemplate: (input) => {
          const snapshot = options?.getSnapshot(databaseId);
          if (!snapshot) return Promise.resolve(null);
          const tpl: DatabaseRowTemplate = {
            cells: parseStoredCells(snapshot.properties, input.cells ?? {}),
            icon: input.icon ?? null,
            id: createDatabaseKey(),
            ...(input.isDefault ? { isDefault: true } : {}),
            name: input.name,
          };
          const res = patchDb(databaseId, (db) => {
            const prev = db.templates ?? [];
            const normalized = tpl.isDefault
              ? prev.map((t) => ({ ...t, isDefault: false }))
              : prev;
            return {
              ...db,
              templates: [...normalized, tpl],
            };
          });
          return Promise.resolve(res ? tpl : null);
        },
        createView: (input) => {
          const snapshot = options?.getSnapshot(databaseId);
          if (!snapshot || snapshot.views.length >= MAX_VIEWS) {
            return Promise.resolve(null);
          }
          const view: DatabaseView = {
            config: emptyViewConfig(),
            groupBy: input.groupBy ?? null,
            id: createDatabaseKey(),
            layout: input.layout,
            name: input.name ?? null,
            position: snapshot.views.length,
          };
          patchDb(databaseId, (db) => addDatabaseSnapshotView(db, view));
          return Promise.resolve(view);
        },
        deleteTemplate: (templateId) => {
          const snapshot = options?.getSnapshot(databaseId);
          if (!snapshot?.templates?.some((t) => t.id === templateId)) {
            return Promise.resolve(false);
          }
          patchDb(databaseId, (db) => ({
            ...db,
            templates: (db.templates ?? []).filter((t) => t.id !== templateId),
          }));
          return Promise.resolve(true);
        },
        deleteView: (viewId) => {
          const snapshot = options?.getSnapshot(databaseId);
          if (!snapshot || snapshot.views.length <= 1) {
            return Promise.resolve(false);
          }
          const next = removeDatabaseSnapshotView(snapshot, viewId);
          if (next === snapshot) return Promise.resolve(false);
          patchDb(databaseId, (db) => removeDatabaseSnapshotView(db, viewId));
          return Promise.resolve(true);
        },
        duplicateRows: (rowIds) => {
          const snapshot = options?.getSnapshot(databaseId);
          if (!snapshot || rowIds.length === 0) return Promise.resolve([]);
          const idSet = new Set(rowIds);
          const createdIds: string[] = [];
          const now = new Date();
          patchDb(databaseId, (db) => {
            const nextRows: DatabaseRow[] = [];
            for (const row of db.rows) {
              nextRows.push(row);
              if (idSet.has(row.id)) {
                const dupId = createDatabaseKey();
                createdIds.push(dupId);
                nextRows.push({
                  ...row,
                  cells: { ...row.cells },
                  createdAt: now,
                  id: dupId,
                  updatedAt: now,
                });
              }
            }
            return { ...db, rows: nextRows };
          });
          return Promise.resolve(createdIds);
        },
        duplicateView: (viewId) => {
          const snapshot = options?.getSnapshot(databaseId);
          const source = snapshot?.views.find((v) => v.id === viewId);
          if (!snapshot || !source || snapshot.views.length >= MAX_VIEWS) {
            return Promise.resolve(null);
          }
          const cloned: DatabaseView = {
            ...source,
            config: {
              ...source.config,
              calculations: { ...source.config.calculations },
              columnWidths: { ...source.config.columnWidths },
              filters: source.config.filters.map((rule) => ({
                ...rule,
                id: createDatabaseKey(),
              })),
              hiddenProperties: [...source.config.hiddenProperties],
              sorts: source.config.sorts.map((sort) => ({ ...sort })),
            },
            id: createDatabaseKey(),
            name: source.name ? `${source.name} copy` : null,
            position: snapshot.views.length,
          };
          patchDb(databaseId, (db) => addDatabaseSnapshotView(db, cloned));
          return Promise.resolve(cloned);
        },
        reorderRows: (rowId, afterRowId) => {
          patchDb(databaseId, (db) =>
            reorderDatabaseSnapshotRows(db, rowId, afterRowId)
          );
        },
        reorderViews: (viewIds) => {
          patchDb(databaseId, (db) =>
            reorderDatabaseSnapshotViews(db, viewIds)
          );
        },
        setView: (viewId, patch) => {
          patchDb(databaseId, (db) =>
            updateDatabaseSnapshotView(db, viewId, patch)
          );
        },
        updateTemplate: (templateId, patch) => {
          let updatedTpl: DatabaseRowTemplate | null = null;
          patchDb(databaseId, (db) => {
            const current = db.templates ?? [];
            const nextTemplates = current.map((tpl) => {
              if (tpl.id !== templateId) {
                return patch.isDefault ? { ...tpl, isDefault: false } : tpl;
              }
              updatedTpl = {
                ...tpl,
                ...(patch.cells !== undefined
                  ? {
                      cells: parseStoredCells(db.properties, {
                        ...tpl.cells,
                        ...patch.cells,
                      }),
                    }
                  : {}),
                ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
                ...(patch.isDefault !== undefined
                  ? { isDefault: patch.isDefault }
                  : {}),
                ...(patch.name !== undefined ? { name: patch.name } : {}),
              };
              return updatedTpl;
            });
            return { ...db, templates: nextTemplates };
          });
          return Promise.resolve(updatedTpl);
        },
        write: (rows, additions) => {
          if (
            rows.length === 0 &&
            (additions?.added?.length ?? 0) === 0 &&
            (additions?.options?.length ?? 0) === 0
          ) {
            return false;
          }
          const res = patchDb(databaseId, (db) =>
            applyDatabaseRowWrite(db, rows, additions)
          );
          return res !== null;
        },
        writeAndReorder: (rows, reorder, additions) => {
          const res = patchDb(databaseId, (db) =>
            applyDatabaseRowWrite(db, rows, additions, reorder)
          );
          return res !== null;
        },
      };
    },
    dispose: () => {
      for (const cleanup of [...boundEditors.values()]) {
        cleanup();
      }
      boundEditors.clear();
      savingCounts.clear();
      autoUpdating.clear();
      scheduledEdits.clear();
      listeners.clear();
    },
    getAutoUpdating: (databaseId) =>
      autoUpdating.get(databaseId) ?? EMPTY_AUTO_UPDATING,
    isSaving: (databaseId) => (savingCounts.get(databaseId) ?? 0) > 0,
    schedulePageEdit: (databaseId, rowId) => {
      let set = scheduledEdits.get(databaseId);
      if (!set) {
        set = new Set();
        scheduledEdits.set(databaseId, set);
      }
      set.add(rowId);
      notify();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Structured error thrown by `MemoryDatabaseStore` for conflicts, missing records, or invalid writes. */
export class MemoryDatabaseStoreError extends Error {
  readonly code: 'CONFLICT' | 'INVALID' | 'NOT_FOUND';

  constructor(code: 'CONFLICT' | 'INVALID' | 'NOT_FOUND', message: string) {
    super(message);
    this.code = code;
    this.name = 'MemoryDatabaseStoreError';
  }
}

/** In-memory database repository supporting schema, view, row, and conflict-checked replay operations. */
export type MemoryDatabaseStore = {
  archiveRows: (databaseId: string, rowIds: readonly string[]) => boolean;
  changeSchema: (databaseId: string, change: SchemaChange) => boolean;
  classifyError: (error: unknown) => DatabaseHistoryError;
  createRowFromTemplate: (
    databaseId: string,
    templateId: string,
    overrides?: {
      cells?: Record<string, Cell | null>;
      title?: string | null;
    }
  ) => string | null;
  createTemplate: (
    databaseId: string,
    input: {
      name: string;
      cells?: Record<string, Cell | null>;
      icon?: string | null;
      isDefault?: boolean;
    }
  ) => DatabaseRowTemplate | null;
  createView: (
    databaseId: string,
    input: {
      layout: DatabaseLayout;
      groupBy?: string | null;
      name?: string | null;
    }
  ) => DatabaseView | null;
  deleteTemplate: (databaseId: string, templateId: string) => boolean;
  deleteView: (databaseId: string, viewId: string) => boolean;
  duplicateRows: (databaseId: string, rowIds: readonly string[]) => string[];
  duplicateView: (databaseId: string, viewId: string) => DatabaseView | null;
  getSnapshot: (databaseId: string) => DatabaseSnapshot | null;
  listSnapshots: () => readonly DatabaseSummary[];
  reorderRows: (
    databaseId: string,
    rowId: string,
    afterRowId: string | null
  ) => void;
  reorderViews: (databaseId: string, viewIds: readonly string[]) => void;
  replay: (request: DatabaseReplayRequest) => void;
  setSnapshot: (snapshot: DatabaseSnapshot) => void;
  setView: (
    databaseId: string,
    viewId: string,
    patch: DatabaseViewPatch
  ) => void;
  subscribe: (listener: () => void) => () => void;
  updateTemplate: (
    databaseId: string,
    templateId: string,
    patch: {
      cells?: Record<string, Cell | null>;
      icon?: string | null;
      isDefault?: boolean;
      name?: string;
    }
  ) => DatabaseRowTemplate | null;
  write: (
    databaseId: string,
    rows: readonly DatabaseRowValues[],
    additions?: DatabaseAdditions,
    reorder?: { afterRowId: string | null; rowId: string }
  ) => { old: DatabaseRowValues[] };
};

function validateRowValues(
  properties: DatabaseProperties,
  values: DatabaseRowValues
): DatabaseRowValues {
  let { title } = values;
  if (title !== undefined && title !== null) {
    if (
      typeof title !== 'string' ||
      title.length > MAX_TITLE_LENGTH ||
      !isStorableText(title)
    ) {
      throw new MemoryDatabaseStoreError('INVALID', 'Invalid row title.');
    }
    title ||= null;
  }

  let validatedCells: Record<string, Cell | null> | undefined;
  if (values.cells !== undefined) {
    const byId = new Map<string, ValueProperty>();
    for (let index = 1; index < properties.length; index += 1) {
      const property = properties[index];
      if (property.type !== 'title') byId.set(property.id, property);
    }

    validatedCells = {};
    for (const [key, raw] of Object.entries(values.cells)) {
      const property = byId.get(key);
      if (!property) {
        throw new MemoryDatabaseStoreError('INVALID', 'Unknown property.');
      }
      validatedCells[key] = parseCell(property, raw);
    }
  }

  return {
    rowId: values.rowId,
    ...(title !== undefined ? { title } : {}),
    ...(validatedCells !== undefined ? { cells: validatedCells } : {}),
  };
}

function rowMatchesExpect(
  row: DatabaseRow,
  expected: DatabaseRowValues
): boolean {
  if (
    expected.title !== undefined &&
    (row.title ?? null) !== (expected.title || null)
  ) {
    return false;
  }
  if (expected.cells) {
    for (const [key, value] of Object.entries(expected.cells)) {
      const current = row.cells[key] ?? null;
      const target =
        value === '' || (Array.isArray(value) && value.length === 0)
          ? null
          : value;
      if (JSON.stringify(current) !== JSON.stringify(target)) {
        return false;
      }
    }
  }

  return true;
}

/**
 * Validated in-memory database store implementing full schema, view, row,
 * and conflict-checked undo/redo replay semantics without a backend.
 */
export function createMemoryDatabaseStore(
  initial: readonly DatabaseSnapshot[] = []
): MemoryDatabaseStore {
  const snapshots = new Map<string, DatabaseSnapshot>();
  const trashedRows = new Map<string, Map<string, DatabaseRow>>();
  const listeners = new Set<() => void>();

  for (const snapshot of initial) {
    snapshots.set(snapshot.id, snapshot);
  }

  const emit = () => {
    for (const listener of listeners) listener();
  };

  const commit = (next: DatabaseSnapshot) => {
    snapshots.set(next.id, next);
    emit();
  };

  return {
    archiveRows: (databaseId, rowIds) => {
      const current = snapshots.get(databaseId);
      if (!current) return false;
      const uniqueIds = [...new Set(rowIds)];
      if (uniqueIds.length === 0) return false;

      const trashBucket =
        trashedRows.get(databaseId) ?? new Map<string, DatabaseRow>();
      trashedRows.set(databaseId, trashBucket);
      for (const row of current.rows) {
        if (uniqueIds.includes(row.id)) trashBucket.set(row.id, row);
      }

      commit(archiveDatabaseSnapshotRows(current, uniqueIds));

      return true;
    },
    changeSchema: (databaseId, change) => {
      const current = snapshots.get(databaseId);
      if (!current) return false;

      const properties = applySchemaChange(current.properties, change);
      const nextViews = current.views.map((view) => {
        const updated = updateDatabaseSnapshotView(
          { ...current, properties },
          view.id,
          { configPatch: {} }
        ).views.find((candidate) => candidate.id === view.id);

        return updated ?? view;
      });

      commit({
        ...current,
        properties,
        views: [nextViews[0], ...nextViews.slice(1)],
      });

      return true;
    },
    classifyError: (error) => {
      if (error instanceof MemoryDatabaseStoreError) {
        if (error.code === 'NOT_FOUND') {
          return { kind: 'not_found', reason: error.message };
        }
        if (error.code === 'CONFLICT') {
          return { kind: 'conflict', reason: error.message };
        }

        return { kind: 'blocked', reason: error.message };
      }
      if (error instanceof DatabaseModelError) {
        return { kind: 'blocked', reason: error.message };
      }

      return { kind: 'error' };
    },
    createRowFromTemplate: (databaseId, templateId, overrides) => {
      const current = snapshots.get(databaseId);
      if (!current) return null;
      const template = current.templates?.find(
        (candidate) => candidate.id === templateId
      );
      if (!template) return null;

      const rowId = createDatabaseKey();
      const mergedCells: Record<string, Cell | null> = {
        ...template.cells,
        ...overrides?.cells,
      };
      const title =
        overrides?.title !== undefined ? overrides.title : template.name;
      const now = new Date();
      const created: DatabaseRow = {
        canOpen: true,
        cells: parseStoredCells(current.properties, mergedCells),
        createdAt: now,
        icon: template.icon,
        id: rowId,
        title: title || null,
        updatedAt: now,
      };

      commit({ ...current, rows: [...current.rows, created] });

      return rowId;
    },
    createTemplate: (databaseId, input) => {
      const current = snapshots.get(databaseId);
      if (!current) return null;
      const name = input.name.trim().slice(0, MAX_NAME_LENGTH);
      if (!name || !isStorableText(name)) return null;

      const existing = current.templates ?? [];
      const created: DatabaseRowTemplate = {
        cells: parseStoredCells(current.properties, input.cells ?? {}),
        icon: input.icon ?? null,
        id: createDatabaseKey(),
        ...(input.isDefault ? { isDefault: true } : {}),
        name,
      };
      const nextTemplates = input.isDefault
        ? [...existing.map((tpl) => ({ ...tpl, isDefault: false })), created]
        : [...existing, created];

      commit({ ...current, templates: nextTemplates });

      return created;
    },
    createView: (databaseId, input) => {
      const current = snapshots.get(databaseId);
      if (!current || current.views.length >= MAX_VIEWS) return null;

      const view: DatabaseView = {
        config: emptyViewConfig(),
        groupBy: input.groupBy ?? null,
        id: createDatabaseKey(),
        layout: input.layout,
        name: input.name ?? null,
        position: current.views.length,
      };
      commit(addDatabaseSnapshotView(current, view));

      return view;
    },
    deleteTemplate: (databaseId, templateId) => {
      const current = snapshots.get(databaseId);
      if (!current?.templates?.some((tpl) => tpl.id === templateId)) {
        return false;
      }

      commit({
        ...current,
        templates: current.templates.filter((tpl) => tpl.id !== templateId),
      });

      return true;
    },
    deleteView: (databaseId, viewId) => {
      const current = snapshots.get(databaseId);
      if (!current || current.views.length <= 1) return false;

      const next = removeDatabaseSnapshotView(current, viewId);
      if (next === current) return false;
      commit(next);

      return true;
    },
    duplicateRows: (databaseId, rowIds) => {
      const current = snapshots.get(databaseId);
      if (!current) return [];
      const uniqueIds = [...new Set(rowIds)];
      if (uniqueIds.length === 0) return [];

      const byId = new Map(current.rows.map((row) => [row.id, row]));
      const now = new Date();
      const created: DatabaseRow[] = [];
      for (const id of uniqueIds) {
        const source = byId.get(id);
        if (!source) continue;
        created.push({
          ...source,
          cells: { ...source.cells },
          createdAt: now,
          id: createDatabaseKey(),
          updatedAt: now,
        });
      }
      if (created.length === 0) return [];

      commit({ ...current, rows: [...current.rows, ...created] });

      return created.map((row) => row.id);
    },
    duplicateView: (databaseId, viewId) => {
      const current = snapshots.get(databaseId);
      if (!current || current.views.length >= MAX_VIEWS) return null;
      const source = current.views.find((view) => view.id === viewId);
      if (!source) return null;

      const view: DatabaseView = {
        ...source,
        config: {
          calculations: { ...source.config.calculations },
          ...(source.config.chartAggregate !== undefined
            ? { chartAggregate: source.config.chartAggregate }
            : {}),
          ...(source.config.chartGroupBy !== undefined
            ? { chartGroupBy: source.config.chartGroupBy }
            : {}),
          ...(source.config.chartType !== undefined
            ? { chartType: source.config.chartType }
            : {}),
          ...(source.config.chartValueBy !== undefined
            ? { chartValueBy: source.config.chartValueBy }
            : {}),
          columnWidths: { ...source.config.columnWidths },
          ...(source.config.datePropertyId !== undefined
            ? { datePropertyId: source.config.datePropertyId }
            : {}),
          filterMode: source.config.filterMode,
          filters: source.config.filters.map((rule) => ({
            ...rule,
            id: createDatabaseKey(),
          })),
          hiddenProperties: [...source.config.hiddenProperties],
          sorts: source.config.sorts.map((sort) => ({ ...sort })),
        },
        id: createDatabaseKey(),
        name: source.name ? `${source.name} copy` : null,
        position: current.views.length,
      };
      commit(addDatabaseSnapshotView(current, view));

      return view;
    },
    getSnapshot: (databaseId) => snapshots.get(databaseId) ?? null,
    listSnapshots: () =>
      [...snapshots.values()].map((snapshot) => ({
        icon: snapshot.icon,
        id: snapshot.id,
        title: snapshot.title,
        views: snapshot.views.map((view) => ({
          id: view.id,
          layout: view.layout,
          name: view.name,
        })),
      })),
    reorderRows: (databaseId, rowId, afterRowId) => {
      const current = snapshots.get(databaseId);
      if (!current) return;

      const next = reorderDatabaseSnapshotRows(current, rowId, afterRowId);
      if (next !== current) commit(next);
    },
    reorderViews: (databaseId, viewIds) => {
      const current = snapshots.get(databaseId);
      if (!current) return;

      const next = reorderDatabaseSnapshotViews(current, viewIds);
      if (next !== current) commit(next);
    },
    replay: (request) => {
      const current = snapshots.get(request.databaseId);
      if (!current) {
        throw new MemoryDatabaseStoreError(
          'NOT_FOUND',
          'Database is no longer available.'
        );
      }

      const byId = new Map(current.rows.map((row) => [row.id, row]));

      if (request.expect) {
        for (const expected of request.expect) {
          const existing = byId.get(expected.rowId);
          if (!existing) {
            throw new MemoryDatabaseStoreError(
              'NOT_FOUND',
              'Row is no longer available.'
            );
          }
          if (!rowMatchesExpect(existing, expected)) {
            throw new MemoryDatabaseStoreError(
              'CONFLICT',
              'someone else changed the same cells'
            );
          }
        }
      }

      const validatedUpdates = (request.rows ?? []).map((change) => {
        if (!byId.has(change.rowId)) {
          throw new MemoryDatabaseStoreError(
            'NOT_FOUND',
            'Row is no longer available.'
          );
        }

        return validateRowValues(current.properties, change);
      });

      const trashIds = new Set((request.trash ?? []).map((row) => row.rowId));
      for (const trashRow of request.trash ?? []) {
        const existing = byId.get(trashRow.rowId);
        if (!existing) {
          throw new MemoryDatabaseStoreError(
            'NOT_FOUND',
            'Row is no longer available.'
          );
        }
        if (!rowMatchesExpect(existing, trashRow)) {
          throw new MemoryDatabaseStoreError(
            'CONFLICT',
            'someone else changed the added row'
          );
        }
      }

      const validatedRestore = (request.restore ?? []).map((row) =>
        validateRowValues(current.properties, row)
      );

      const trashBucket =
        trashedRows.get(request.databaseId) ?? new Map<string, DatabaseRow>();
      trashedRows.set(request.databaseId, trashBucket);
      for (const id of trashIds) {
        const row = byId.get(id);
        if (row) trashBucket.set(id, row);
      }

      const now = new Date();
      for (const restored of validatedRestore) {
        trashBucket.delete(restored.rowId);
      }

      const { reorder } = request;
      const updatedSnapshot = applySnapshotRowWrite(
        current,
        {
          restore: validatedRestore,
          rows: validatedUpdates,
          trash: request.trash,
        },
        now
      );
      const canReorder =
        reorder !== undefined &&
        updatedSnapshot.rows.some((row) => row.id === reorder.rowId) &&
        (reorder.afterRowId === null ||
          updatedSnapshot.rows.some((row) => row.id === reorder.afterRowId));
      commit(
        canReorder
          ? reorderDatabaseSnapshotRows(
              updatedSnapshot,
              reorder.rowId,
              reorder.afterRowId
            )
          : updatedSnapshot
      );
    },
    setSnapshot: (snapshot) => {
      commit(snapshot);
    },
    setView: (databaseId, viewId, patch) => {
      const current = snapshots.get(databaseId);
      if (!current) return;

      commit(updateDatabaseSnapshotView(current, viewId, patch));
    },
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    updateTemplate: (databaseId, templateId, patch) => {
      const current = snapshots.get(databaseId);
      const existing = current?.templates ?? [];
      const target = existing.find((tpl) => tpl.id === templateId);
      if (!current || !target) return null;

      const nextName =
        patch.name !== undefined
          ? patch.name.trim().slice(0, MAX_NAME_LENGTH)
          : target.name;
      if (!nextName || !isStorableText(nextName)) return null;

      const updated: DatabaseRowTemplate = {
        ...target,
        ...(patch.cells !== undefined
          ? {
              cells: parseStoredCells(current.properties, {
                ...target.cells,
                ...patch.cells,
              }),
            }
          : {}),
        ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
        ...(patch.isDefault !== undefined
          ? { isDefault: patch.isDefault }
          : {}),
        name: nextName,
      };
      const nextTemplates = existing.map((tpl) => {
        if (tpl.id === templateId) return updated;
        if (patch.isDefault === true) return { ...tpl, isDefault: false };

        return tpl;
      });

      commit({ ...current, templates: nextTemplates });

      return updated;
    },
    write: (
      databaseId,
      rows,
      { added = [], options = [] } = {},
      reorder?: { afterRowId: string | null; rowId: string }
    ) => {
      const current = snapshots.get(databaseId);
      if (!current) {
        throw new MemoryDatabaseStoreError(
          'NOT_FOUND',
          'Database is no longer available.'
        );
      }

      if (writeTooBig(databaseId, current.rows, rows, added)) {
        throw new MemoryDatabaseStoreError(
          'INVALID',
          'Too much to change at once.'
        );
      }

      let nextProperties = current.properties;
      for (const optionChange of options) {
        nextProperties = applySchemaChange(nextProperties, optionChange);
      }

      const existingById = new Map(current.rows.map((row) => [row.id, row]));
      const seenWriteIds = new Set<string>();
      const validatedRows: DatabaseRowValues[] = [];
      const oldValues: DatabaseRowValues[] = [];

      for (const change of rows) {
        if (seenWriteIds.has(change.rowId)) {
          throw new MemoryDatabaseStoreError('INVALID', 'Duplicate row write.');
        }
        seenWriteIds.add(change.rowId);

        const existing = existingById.get(change.rowId);
        if (!existing) {
          throw new MemoryDatabaseStoreError(
            'NOT_FOUND',
            'Row is no longer available.'
          );
        }

        const validated = validateRowValues(nextProperties, change);
        validatedRows.push(validated);
        oldValues.push({
          rowId: change.rowId,
          ...(validated.title !== undefined
            ? { title: existing.title ?? null }
            : {}),
          ...(validated.cells
            ? {
                cells: Object.fromEntries(
                  Object.keys(validated.cells).map((key) => [
                    key,
                    existing.cells[key] ?? null,
                  ])
                ),
              }
            : {}),
        });
      }

      const seenAddedIds = new Set<string>();
      const validatedAdded: DatabaseRowValues[] = [];

      for (const addedRow of added) {
        if (
          existingById.has(addedRow.rowId) ||
          seenAddedIds.has(addedRow.rowId)
        ) {
          throw new MemoryDatabaseStoreError(
            'INVALID',
            'Duplicate row identifier.'
          );
        }
        seenAddedIds.add(addedRow.rowId);
        validatedAdded.push(validateRowValues(nextProperties, addedRow));
      }

      const now = new Date();
      const updatedRows = appendRows(
        nextProperties,
        applyRowValues(nextProperties, current.rows, validatedRows, now),
        validatedAdded,
        now
      );

      const nextSnapshot = {
        ...current,
        properties: nextProperties,
        rows: updatedRows,
      };
      commit(
        reorder
          ? reorderDatabaseSnapshotRows(
              nextSnapshot,
              reorder.rowId,
              reorder.afterRowId
            )
          : nextSnapshot
      );

      return { old: oldValues };
    },
  };
}
