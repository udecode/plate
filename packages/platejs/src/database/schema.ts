/** What a table is as a page: its properties, views, people and templates, and what its cells may hold. */
import { customAlphabet } from '../core/nanoid';
import { isPlainObj } from '../core/plugin-utils';
import {
  bool,
  enumOf,
  field,
  int,
  list,
  nullable,
  object,
  optional,
  safeInput,
  safeKey,
  type Shape,
  str,
} from '../core/record-schema';
import {
  type CellValue,
  type ColumnSpec,
  columnId,
  type DatabaseId,
  isStorableText,
  type RecordMeta,
  type RecordOp,
  type RecordRow,
  type RowId,
  type TableSchema,
} from './contract';
import { exactNumber, isWire, textOfNumber } from './exact';

/** Allowed badge colors for select and status options. */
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
/** Supported non-title property types in a database model. */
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
/** Supported layout modes for a database view. */
export const DATABASE_LAYOUTS = [
  'table',
  'board',
  'gallery',
  'list',
  'calendar',
  'timeline',
  'chart',
] as const;
/** Supported chart visualization types for chart views. */
export const CHART_TYPES = ['bar', 'donut', 'line'] as const;
/** Supported aggregation modes for chart views. */
export const CHART_AGGREGATES = ['count', 'sum', 'average'] as const;
/** Built-in AI autofill actions available for database properties. */
export const DATABASE_AUTOFILL_ACTIONS = [
  'summarize',
  'key-info',
  'keywords',
  'translate',
  'custom',
] as const;
/** Default target language used by the translate autofill action. */
export const DEFAULT_AUTOFILL_LANGUAGE = 'Spanish';
export const FILTER_MODES = ['and', 'or'] as const;
export const SORT_DIRECTIONS = ['asc', 'desc'] as const;

/** Maximum number of non-title properties allowed in a database. */
export const MAX_PROPERTIES = 50;
/** Maximum number of options allowed on a select or status property. */
export const MAX_OPTIONS = 100;
/** Maximum character length for property, option, and view names. */
export const MAX_NAME_LENGTH = 100;
/** Maximum character length for text cell values and AI prompts. */
export const MAX_TEXT_LENGTH = 2000;
/** Maximum character length for a row title. */
export const MAX_TITLE_LENGTH = 256;
/** Maximum number of views allowed in a database. */
export const MAX_VIEWS = 20;
/** Maximum number of filter rules allowed in a view. */
export const MAX_FILTERS = 20;
/** Maximum number of sort rules allowed in a view. */
export const MAX_SORTS = 10;
/** Values, bytes and new rows in one write. */
export const MAX_WRITE_CELLS = 10_000;
/** Maximum serialized byte size allowed in a single write request. */
export const MAX_WRITE_BYTES = 2 * 1024 * 1024;
/** Maximum number of new rows allowed in a single write request. */
export const MAX_NEW_ROWS = 100;
export const MAX_FILES = 20;
export const MAX_PEOPLE = 50;
/** Default validation and capacity limits for a database. */
export const DEFAULT_DATABASE_LIMITS = {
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
} as const;
/** Configurable validation and capacity limits for a database. */
export type DatabaseLimits = Readonly<
  Record<keyof typeof DEFAULT_DATABASE_LIMITS, number>
>;

/** Color name for a select or status option. */
export type OptionColor = (typeof OPTION_COLORS)[number];
/** Property type for non-title columns in a database model. */
export type ValueType = (typeof VALUE_TYPES)[number];
/** Layout mode of a database view. */
export type DatabaseLayout = (typeof DATABASE_LAYOUTS)[number];
/** Chart type for a chart database view. */
export type ChartType = (typeof CHART_TYPES)[number];
/** Aggregation function for a chart database view. */
export type ChartAggregate = (typeof CHART_AGGREGATES)[number];
/** AI autofill action configured on a database property. */
export type DatabaseAutofillAction = (typeof DATABASE_AUTOFILL_ACTIONS)[number];
/** Boolean combinator for joining filter rules in a view. */
export type FilterMode = (typeof FILTER_MODES)[number];
/** Sort order direction for a view sort rule. */
export type SortDirection = (typeof SORT_DIRECTIONS)[number];

const TEXT_FILTERS = [
  'contains',
  'not_contains',
  'is',
  'is_not',
  'is_empty',
  'is_not_empty',
] as const;
const LIST_FILTERS = [
  'contains',
  'not_contains',
  'is_empty',
  'is_not_empty',
] as const;
const OPTION_FILTERS = ['is', 'is_not', 'is_empty', 'is_not_empty'] as const;
const TIME_FILTERS = ['is', 'before', 'after'] as const;
const DATE_FILTERS = [...TIME_FILTERS, 'is_empty', 'is_not_empty'] as const;
const CHECK_FILTERS = ['is_checked', 'is_unchecked'] as const;
const NUMBER_FILTERS = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'is_empty',
  'is_not_empty',
] as const;
/** Filter operator supported across database property types. */
export type FilterOperator = (
  | typeof CHECK_FILTERS
  | typeof DATE_FILTERS
  | typeof NUMBER_FILTERS
  | typeof TEXT_FILTERS
)[number];
/** The operators that a filter offers for each type, the first one first. */
export const FILTER_OPERATORS_BY_TYPE: Readonly<
  Record<'title' | ValueType, readonly FilterOperator[]>
> = {
  checkbox: CHECK_FILTERS,
  'created-time': TIME_FILTERS,
  date: DATE_FILTERS,
  'edited-time': TIME_FILTERS,
  files: LIST_FILTERS,
  'multi-select': LIST_FILTERS,
  number: NUMBER_FILTERS,
  person: LIST_FILTERS,
  select: OPTION_FILTERS,
  status: OPTION_FILTERS,
  text: TEXT_FILTERS,
  title: TEXT_FILTERS,
  url: TEXT_FILTERS,
};

const COUNTS = [
  'none',
  'count_all',
  'count_values',
  'count_unique',
  'count_empty',
  'count_not_empty',
  'percent_empty',
  'percent_not_empty',
] as const;
const TIME_CALCULATIONS = [...COUNTS, 'earliest_date', 'latest_date'] as const;
const CHECK_CALCULATIONS = [
  'none',
  'count_all',
  'checked',
  'unchecked',
  'percent_checked',
  'percent_unchecked',
] as const;
const NUMBER_CALCULATIONS = [
  ...COUNTS,
  'sum',
  'average',
  'median',
  'min',
  'max',
  'range',
] as const;
/** Footer calculation operator supported across database property types. */
export type CalculationOperator = (
  | typeof CHECK_CALCULATIONS
  | typeof NUMBER_CALCULATIONS
  | typeof TIME_CALCULATIONS
)[number];
/** What the foot of a column can say, by the type of the column. */
export const CALCULATION_OPERATORS_BY_TYPE: Readonly<
  Record<'title' | ValueType, readonly CalculationOperator[]>
> = {
  checkbox: CHECK_CALCULATIONS,
  'created-time': TIME_CALCULATIONS,
  date: TIME_CALCULATIONS,
  'edited-time': TIME_CALCULATIONS,
  files: COUNTS,
  'multi-select': COUNTS,
  number: NUMBER_CALCULATIONS,
  person: COUNTS,
  select: COUNTS,
  status: COUNTS,
  text: COUNTS,
  title: COUNTS,
  url: COUNTS,
};

/** The property that is always there and always first. Its value is the title of the page of a row. */
export const TITLE_ID = 'title';
/** Named and colored option for a select, multi-select, or status property. */
export interface SelectOption {
  readonly id: string;
  readonly name: string;
  readonly color: OptionColor;
}
/** Required first property representing each row's title. */
export interface TitleProperty {
  readonly id: typeof TITLE_ID;
  readonly name: string;
  readonly type: 'title';
}
/** AI autofill configuration attached to a database property. */
export interface DatabasePropertyAI {
  readonly action: DatabaseAutofillAction;
  readonly autoUpdate?: boolean;
  readonly prompt?: string;
  readonly targetLanguage?: string;
}
/** Non-title property definition in a database model. */
export interface ValueProperty {
  readonly id: string;
  readonly name: string;
  readonly type: ValueType;
  /** They stay when the type changes to one without options, so that changing it back restores them. */
  readonly options: readonly SelectOption[];
  readonly ai?: DatabasePropertyAI;
}
type Typed<T extends ValueType> = ValueProperty & Readonly<{ type: T }>;
/** Property whose values come from a list of SelectOption items. */
export type SelectProperty = Typed<'multi-select' | 'select' | 'status'>;
/** What can make the columns of a board. */
export type BoardProperty = Typed<'select' | 'status'>;
/** What can group the rows of the other layouts. */
export type GroupableProperty = Typed<
  'checkbox' | 'person' | 'select' | 'status'
>;
/** Ordered tuple of database properties starting with the title property. */
export type DatabaseProperties = readonly [TitleProperty, ...ValueProperty[]];
/** Any property in a database model, either title or value. */
export type DatabaseProperty = DatabaseProperties[number];

/** Single filter condition configured on a database view. */
export interface FilterRule {
  readonly id: string;
  readonly op: FilterOperator;
  readonly propertyId: string;
  readonly value?: number | string | null;
}
/** Single sort criterion configured on a database view. */
export interface SortRule {
  readonly direction: SortDirection;
  readonly propertyId: string;
}
interface ViewSettings {
  readonly chartAggregate?: ChartAggregate;
  readonly chartGroupBy?: string | null;
  readonly chartType?: ChartType;
  readonly chartValueBy?: string | null;
  /** What a calendar or a timeline reads. */
  readonly datePropertyId?: string | null;
}
interface ViewRules {
  readonly filterMode: FilterMode;
  readonly filters: readonly FilterRule[];
  readonly hiddenProperties: readonly string[];
  readonly sorts: readonly SortRule[];
}
/** Persisted display, filter, sort, width, and calculation settings for a view. */
export interface ViewConfig extends ViewRules, ViewSettings {
  readonly calculations: Readonly<Record<string, CalculationOperator>>;
  /** In pixels, by property. */
  readonly columnWidths: Readonly<Record<string, number>>;
}
/** What changes in a view. Null takes one calculation or one width away. */
export interface ViewConfigPatch extends Partial<ViewRules>, ViewSettings {
  readonly calculations?: Readonly<Record<string, CalculationOperator | null>>;
  readonly columnWidths?: Readonly<Record<string, number | null>>;
}
/** Saved view definition within a database model. */
export interface DatabaseView {
  readonly id: string;
  readonly name: string | null;
  readonly layout: DatabaseLayout;
  readonly groupBy: string | null;
  readonly position: number;
  readonly config: ViewConfig;
}
/** Person entry available for person properties in a database. */
export interface DatabasePerson {
  readonly id: string;
  readonly name: string;
  readonly image?: string | null;
}
/** Reusable template providing default metadata and cell values for new rows. */
export interface DatabaseRowTemplate {
  readonly id: string;
  readonly name: string;
  readonly icon: string | null;
  readonly cells: RecordRow['cells'];
  readonly isDefault?: boolean;
}
/** Everything that a page shows of a table besides its rows. */
export interface DatabaseModel {
  readonly title: string | null;
  readonly icon: string | null;
  readonly role: 'editor' | 'owner' | 'reader';
  readonly properties: DatabaseProperties;
  readonly views: readonly [DatabaseView, ...DatabaseView[]];
  readonly people?: readonly DatabasePerson[];
  readonly templates?: readonly DatabaseRowTemplate[];
  readonly parentDocumentId?: string | null;
}
/** A table that a linked view can show. */
export interface DatabaseSummary {
  readonly id: DatabaseId;
  readonly title: string | null;
  readonly icon: string | null;
  readonly views: ReadonlyArray<Pick<DatabaseView, 'id' | 'layout' | 'name'>>;
}

type OfProperty = Readonly<{ propertyId: string }>;
type OfOption = OfProperty & Readonly<{ optionId: string }>;
/** Discriminated union of mutations applied to database properties and options. */
export type SchemaChange =
  | Readonly<{ type: 'addProperty'; property: ValueProperty }>
  | (OfProperty & Readonly<{ type: 'renameProperty'; name: string }>)
  | (OfProperty & Readonly<{ type: 'deleteProperty' }>)
  | (OfProperty & Readonly<{ type: 'changeType'; to: ValueType }>)
  | (OfProperty & Readonly<{ type: 'moveProperty'; index: number }>)
  | (OfProperty & Readonly<{ type: 'addOption'; option: SelectOption }>)
  | (OfOption &
      Readonly<{ type: 'updateOption'; color?: OptionColor; name?: string }>)
  | (OfOption & Readonly<{ type: 'deleteOption' }>)
  | (OfProperty &
      Readonly<{ type: 'setPropertyAI'; ai: DatabasePropertyAI | null }>);
/** An option that a column needs before the values that name it fit. */
export type AddOption = Extract<SchemaChange, { type: 'addOption' }>;

/** A change or a value that the table does not allow. */
export class DatabaseModelError extends Error {
  override name = 'DatabaseModelError';
}
/** Success or error result returned by database schema and config parsers. */
export type DatabaseParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };
export const ok = <T>(value: T): DatabaseParseResult<T> => ({
  ok: true,
  value,
});
export const refuse = (error: string): DatabaseParseResult<never> => ({
  ok: false,
  error,
});

const newKey = customAlphabet(
  '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz',
  16
);
/** An id for a row, a property, an option, a filter or a view. */
export const createDatabaseKey = (): string => newKey();
/** Returns whether a value is a valid database entity key. */
export const isDatabaseKey = (value: unknown): value is string =>
  typeof value === 'string' &&
  value !== '__proto__' &&
  /^[\w-]{1,32}$/.test(value);
/** Whether a client may name a new row like this. */
export const isDatabaseNewRowId = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{16}$/.test(value);
/** Returns whether a value is a supported database layout name. */
export const isDatabaseLayout = (value: unknown): value is DatabaseLayout =>
  DATABASE_LAYOUTS.some((layout) => layout === value);
/** Returns whether a property type is system-managed and read-only. */
export const isReadOnlyPropertyType = (type: DatabaseProperty['type']) =>
  type === 'created-time' || type === 'edited-time';

type MaybeProperty = DatabaseProperty | undefined;
/** Returns whether a property can be used as board columns. */
export const isBoardProperty = (
  property: MaybeProperty
): property is BoardProperty =>
  property?.type === 'select' || property?.type === 'status';
/** Returns whether a property holds select options. */
export const isSelectProperty = (
  property: MaybeProperty
): property is SelectProperty =>
  isBoardProperty(property) || property?.type === 'multi-select';
/** Returns whether rows can be grouped by the given property. */
export const isGroupableProperty = (
  property: MaybeProperty
): property is GroupableProperty =>
  isBoardProperty(property) ||
  property?.type === 'person' ||
  property?.type === 'checkbox';

/** Creates the default Not started, In progress, and Done status options. */
export const defaultStatusOptions = (): SelectOption[] => [
  { color: 'gray', id: createDatabaseKey(), name: 'Not started' },
  { color: 'blue', id: createDatabaseKey(), name: 'In progress' },
  { color: 'green', id: createDatabaseKey(), name: 'Done' },
];
/** Creates the initial property list containing only the title property. */
export const initialProperties = (name = 'Name'): DatabaseProperties => [
  { id: TITLE_ID, name, type: 'title' },
];
/** The columns of a table. A property with an id that no column can have is left out. */
export const tableSchemaOf = (
  id: DatabaseId,
  properties: readonly DatabaseProperty[]
): TableSchema => ({
  id,
  columns: properties.flatMap((property): ColumnSpec[] => {
    const column = columnId(property.id);
    if (!column) return [];
    const { name, type } = property;
    const options = type === 'title' ? [] : property.options;
    return [{ id: column, name, type, ...(options.length && { options }) }];
  }),
});
/** The metadata of a source for a table that is a page. */
export const recordMetaOf = (
  id: DatabaseId,
  model: DatabaseModel
): RecordMeta => ({ schema: tableSchemaOf(id, model.properties), model });

function parseName(
  raw: unknown,
  maxLength = MAX_NAME_LENGTH
): DatabaseParseResult<string> {
  if (typeof raw !== 'string') return refuse('Expected a string name.');
  const name = raw.trim();
  if (!name || name.length > maxLength) {
    return refuse('Name length is out of range.');
  }
  return isStorableText(name)
    ? ok(name)
    : refuse('Name contains invalid text.');
}
export const databaseKeyField = (error: string) =>
  field((raw, _, stored) =>
    isDatabaseKey(raw) && (stored || safeKey(raw)) ? ok(raw) : refuse(error)
  );
const NO_CHANGE = 'Expected a schema change object.';
function createDatabaseSchemas() {
  const propertyId = databaseKeyField('Invalid property id.');
  const optionId = databaseKeyField('Invalid option id.');
  const color = enumOf(OPTION_COLORS, 'Invalid option color.');
  const name = field((raw, limits) => parseName(raw, limits.maxNameLength));
  const option = object<SelectOption>(
    { color, id: optionId, name },
    'Expected an option object.'
  );
  const aiText = (max: number, error: string) => {
    const text = str(max, error);
    return optional(
      field((raw, limits, stored) => {
        const result = text.parse(raw, limits, stored);
        return result.ok && isStorableText(result.value)
          ? ok(result.value.trim() || undefined)
          : refuse(error);
      })
    );
  };
  const autoUpdate = bool('Invalid AI auto-update flag.');
  const ai = object<DatabasePropertyAI>(
    {
      action: enumOf(DATABASE_AUTOFILL_ACTIONS, 'Invalid AI autofill action.'),
      prompt: aiText(MAX_TEXT_LENGTH, 'Invalid AI prompt.'),
      targetLanguage: aiText(MAX_NAME_LENGTH, 'Invalid AI target language.'),
      autoUpdate: optional(
        field<boolean | undefined>((raw, limits, stored) =>
          raw === false ? ok(undefined) : autoUpdate.parse(raw, limits, stored)
        )
      ),
    },
    'Expected an AI config object.'
  );
  const options = list(option, {
    error: 'Invalid property options.',
    limit: 'maxOptions',
    unique: (entry) => entry.id,
    duplicate: 'Duplicate option id.',
  });
  const property = object<ValueProperty>(
    {
      id: propertyId,
      name,
      type: enumOf(VALUE_TYPES, 'Invalid property type.'),
      options: field((raw, limits, stored) =>
        options.parse(raw === undefined ? [] : raw, limits, stored)
      ),
      ai: field<DatabasePropertyAI | undefined>((raw, limits, stored) =>
        raw == null ? ok(undefined) : ai.parse(raw, limits, stored)
      ),
    },
    'Expected a property object.'
  );
  const properties = list(property, {
    error: 'Invalid properties list.',
    limit: 'maxProperties',
  });
  const change = <T extends object>(fields: Shape<T>) =>
    object(fields, NO_CHANGE);
  const changes = {
    addProperty: change({ property }),
    renameProperty: change({ propertyId, name }),
    deleteProperty: change({ propertyId }),
    changeType: change({
      propertyId,
      to: enumOf(VALUE_TYPES, 'Invalid target property type.'),
    }),
    moveProperty: change({
      propertyId,
      index: int(0, Infinity, 'Invalid property index.'),
    }),
    addOption: change({ propertyId, option }),
    updateOption: change({
      propertyId,
      optionId,
      color: optional(color),
      name: optional(name),
    }),
    deleteOption: change({ propertyId, optionId }),
    setPropertyAI: change({ propertyId, ai: nullable(ai) }),
  } satisfies Shape<{
    [K in SchemaChange['type']]: Omit<
      Extract<SchemaChange, { type: K }>,
      'type'
    >;
  }>;
  return { properties, changes };
}
const schemas =
  /*#__PURE__*/
  createDatabaseSchemas();

type Limits = Pick<
  DatabaseLimits,
  'maxNameLength' | 'maxOptions' | 'maxProperties'
>;
/** Reads the properties that a host stored. */
export function parseDatabaseProperties(
  raw: unknown,
  limits: Limits = DEFAULT_DATABASE_LIMITS
): DatabaseParseResult<DatabaseProperties> {
  if (!Array.isArray(raw) || raw.length > limits.maxProperties + 1) {
    return refuse('Invalid properties list.');
  }
  const [first, ...rest]: unknown[] = raw;
  if (!isPlainObj(first) || first.id !== TITLE_ID || first.type !== 'title') {
    return refuse('First property must be the title property.');
  }
  const name = parseName(first.name, limits.maxNameLength);
  if (!name.ok) return name;
  const values = schemas.properties.parse(rest, limits, true);
  return values.ok
    ? ok([{ id: TITLE_ID, name: name.value, type: 'title' }, ...values.value])
    : values;
}
/** Reads a change that somebody sent. */
export function parseSchemaChange(
  raw: unknown,
  limits: Limits = DEFAULT_DATABASE_LIMITS
): DatabaseParseResult<SchemaChange> {
  if (!isPlainObj(raw) || typeof raw.type !== 'string' || !safeInput(raw)) {
    return refuse(NO_CHANGE);
  }
  if (!Object.hasOwn(schemas.changes, raw.type)) {
    return refuse('Unknown schema change type.');
  }
  const type = raw.type as SchemaChange['type'];
  const parsed = schemas.changes[type].parse(raw, limits, false);
  return parsed.ok ? ok({ ...parsed.value, type } as SchemaChange) : parsed;
}

const valuePropertyOf = (
  [, ...values]: DatabaseProperties,
  id: string
): ValueProperty | undefined => values.find((property) => property.id === id);
/** The properties after a change. The same change again gives the same ones. Throws for one that does not fit. */
export function applySchemaChange(
  properties: DatabaseProperties,
  change: SchemaChange,
  limits: Limits = DEFAULT_DATABASE_LIMITS
): DatabaseProperties {
  const [title, ...values] = properties;
  if (change.type === 'addProperty') {
    const { property } = change;
    if (properties.some(({ id }) => id === property.id)) return properties;
    if (properties.length > limits.maxProperties) {
      throw new DatabaseModelError('Too many properties.');
    }
    return [...properties, property];
  }
  const { propertyId } = change;
  if (change.type === 'renameProperty' && propertyId === TITLE_ID) {
    return [{ ...title, name: change.name }, ...values];
  }
  if (change.type === 'deleteProperty') {
    if (propertyId === TITLE_ID) {
      throw new DatabaseModelError('The title cannot be deleted.');
    }
    return [title, ...values.filter(({ id }) => id !== propertyId)];
  }
  const property = valuePropertyOf(properties, propertyId);
  if (!property) throw new DatabaseModelError('Unknown property.');
  const replace = (next: ValueProperty): DatabaseProperties => [
    title,
    ...values.map((each) => (each === property ? next : each)),
  ];
  switch (change.type) {
    case 'renameProperty': {
      return replace({ ...property, name: change.name });
    }
    case 'changeType': {
      const isBare = change.to === 'status' && !property.options.length;
      const options = isBare ? defaultStatusOptions() : property.options;
      return replace({ ...property, options, type: change.to });
    }
    case 'moveProperty': {
      const others = values.filter((each) => each !== property);
      others.splice(change.index, 0, property);
      return [title, ...others];
    }
    case 'setPropertyAI': {
      const { ai: _, ...rest } = property;
      return replace(change.ai ? { ...rest, ai: change.ai } : rest);
    }
    default: {
      if (!isSelectProperty(property)) {
        throw new DatabaseModelError('The property has no options.');
      }
      const options = changeOptions(property.options, change);
      if (options.length > limits.maxOptions) {
        throw new DatabaseModelError('Too many options.');
      }
      return replace({ ...property, options });
    }
  }
}
function changeOptions(
  options: readonly SelectOption[],
  change: Extract<
    SchemaChange,
    { type: 'addOption' | 'deleteOption' | 'updateOption' }
  >
): readonly SelectOption[] {
  if (change.type === 'addOption') {
    const { option } = change;
    return options.some(({ id }) => id === option.id)
      ? options
      : [...options, option];
  }
  const { optionId } = change;
  if (change.type === 'deleteOption') {
    return options.filter(({ id }) => id !== optionId);
  }
  if (!options.some(({ id }) => id === optionId)) {
    throw new DatabaseModelError('Unknown option.');
  }
  return options.map((option) => {
    if (option.id !== optionId) return option;
    const { color = option.color, name = option.name } = change;
    return { ...option, color, name };
  });
}
/** The changes that take one back, made from the properties right before it. */
export function invertSchemaChange(
  before: DatabaseProperties,
  change: SchemaChange
): readonly SchemaChange[] {
  if (change.type === 'addProperty') {
    return [{ propertyId: change.property.id, type: 'deleteProperty' }];
  }
  const { propertyId, type } = change;
  if (type === 'addOption') {
    return [{ optionId: change.option.id, propertyId, type: 'deleteOption' }];
  }
  if (type === 'renameProperty') {
    const name = before.find(({ id }) => id === propertyId)?.name;
    return name === undefined ? [] : [{ name, propertyId, type }];
  }
  const property = valuePropertyOf(before, propertyId);
  if (!property) return [];
  const addOption = (option: SelectOption): SchemaChange => ({
    option,
    propertyId,
    type: 'addOption',
  });
  const index = before.indexOf(property) - 1;
  const move: SchemaChange = { index, propertyId, type: 'moveProperty' };
  const { ai = null, type: to } = property;
  const options = isSelectProperty(property) ? property.options : [];
  if (type === 'deleteProperty') {
    return [{ property, type: 'addProperty' }, move];
  }
  if (type === 'moveProperty') return [move];
  if (type === 'setPropertyAI') return [{ ai, propertyId, type }];
  if (type === 'changeType') {
    return [{ propertyId, to, type }, ...options.map(addOption)];
  }
  const { optionId } = change;
  const at = options.findIndex(({ id }) => id === optionId);
  const option = options[at];
  if (!option) return [];
  if (type === 'updateOption') {
    const { color, name } = option;
    return [{ color, name, optionId, propertyId, type }];
  }
  // An option goes in at the end, so those behind it have to come again.
  return [
    ...options
      .slice(at + 1)
      .map(({ id }): SchemaChange => ({ optionId: id, propertyId, type })),
    ...options.slice(at).map(addOption),
  ];
}
const CHANGE_LABELS: Readonly<Record<SchemaChange['type'], string>> = {
  addOption: 'Add option',
  addProperty: 'Add property',
  changeType: 'Change property type',
  deleteOption: 'Delete option',
  deleteProperty: 'Delete property',
  moveProperty: 'Reorder property',
  renameProperty: 'Rename property',
  setPropertyAI: 'Update property AI',
  updateOption: 'Update option',
};
/** What an undo menu calls the change. */
export const labelForSchemaChange = ({ type }: SchemaChange): string =>
  CHANGE_LABELS[type];

/** Whether the text is a day of the calendar, such as `2026-12-31`. */
export function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
}
/** What a cell shows. */
export type CellView =
  | Readonly<{ type: 'checkbox'; value: boolean }>
  | Readonly<{
      type: 'created-time' | 'date' | 'edited-time' | 'text' | 'url';
      value: string | null;
    }>
  | Readonly<{ type: 'files' | 'person'; value: readonly string[] }>
  | Readonly<{ type: 'multi-select'; value: readonly SelectOption[] }>
  /** `value` is the nearest double, and `text` has every digit. */
  | Readonly<{ type: 'number'; value: number | null; text: string }>
  | Readonly<{ type: 'select' | 'status'; value: SelectOption | null }>;
type MaybeCell = CellValue | null | undefined;
const listOf = (cell: MaybeCell): readonly string[] =>
  Array.isArray(cell) ? cell : [];
/** Reads a cell as the type of its column. What does not fit the type is empty. */
export function readCell(
  property: ValueProperty,
  cell: MaybeCell,
  row?: Pick<RecordRow, 'createdAt' | 'updatedAt'>
): CellView {
  const { options, type } = property;
  switch (type) {
    case 'checkbox': {
      return { type, value: cell === true };
    }
    case 'created-time':
    case 'edited-time': {
      const time = type === 'created-time' ? row?.createdAt : row?.updatedAt;
      return { type, value: time || null };
    }
    case 'date': {
      const isDay = typeof cell === 'string' && isDate(cell);
      return { type, value: isDay ? cell : null };
    }
    case 'files':
    case 'person': {
      return { type, value: listOf(cell).filter((item) => item.trim()) };
    }
    case 'multi-select': {
      const ids = listOf(cell);
      return { type, value: options.filter(({ id }) => ids.includes(id)) };
    }
    case 'number': {
      const isNumber = isWire(cell) || Number.isFinite(cell);
      if (!isNumber) return { type, value: null, text: '' };
      const number = isWire(cell) ? cell : Number(cell);
      return {
        type,
        value: Number(isWire(number) ? number.value : number),
        text: textOfNumber(number),
      };
    }
    case 'select':
    case 'status': {
      const known = listOf(cell).flatMap(
        (id) => options.find((option) => option.id === id) ?? []
      );
      return { type, value: known[0] ?? null };
    }
    default: {
      return { type, value: typeof cell === 'string' ? cell : null };
    }
  }
}
/** The value that a column stores for an input. Null for an empty one. Throws for one that does not fit. */
export function parseCell(
  property: ValueProperty,
  input: unknown,
  maxTextLength = MAX_TEXT_LENGTH
): CellValue | null {
  const { type } = property;
  if (isReadOnlyPropertyType(type)) {
    throw new DatabaseModelError(`${type} is read-only.`);
  }
  if (input === null || input === '') return null;
  const check = (isValid: boolean) => {
    if (!isValid) throw new DatabaseModelError(`Not a ${type} value.`);
  };
  const isText = (item: unknown, maxLength: number): item is string =>
    typeof item === 'string' &&
    item.length <= maxLength &&
    isStorableText(item);
  const texts = (maxItems: number, maxLength: number): readonly string[] => {
    const items: unknown[] = Array.isArray(input) ? input : [];
    const valid = items.filter((item) => isText(item, maxLength));
    check(Array.isArray(input) && items.length <= maxItems);
    check(valid.length === items.length);
    return valid;
  };
  const listOrNull = (items: readonly string[]) =>
    items.length ? items : null;
  switch (type) {
    case 'checkbox': {
      check(typeof input === 'boolean');
      return input === true || null;
    }
    case 'date': {
      if (typeof input !== 'string' || !isDate(input)) {
        throw new DatabaseModelError(`Not a ${type} value.`);
      }
      return input;
    }
    case 'files':
    case 'person': {
      const items =
        type === 'files'
          ? texts(MAX_FILES, maxTextLength)
          : texts(MAX_PEOPLE, MAX_NAME_LENGTH);
      const names = items.map((item) => item.trim());
      check(names.every(Boolean));
      return listOrNull([...new Set(names)]);
    }
    case 'multi-select':
    case 'select':
    case 'status': {
      const ids = texts(type === 'multi-select' ? Infinity : 1, Infinity);
      const known = new Set(property.options.map(({ id }) => id));
      check(
        new Set(ids).size === ids.length && ids.every((id) => known.has(id))
      );
      return listOrNull(ids);
    }
    case 'number': {
      const number = isWire(input) ? exactNumber(input.value) : input;
      if (isWire(number)) return number;
      check(Number.isFinite(number));
      return Number(number) + 0;
    }
    default: {
      if (!isText(input, maxTextLength)) {
        throw new DatabaseModelError(`Not a ${type} value.`);
      }
      return input;
    }
  }
}
const fits = (type: ValueType, cell: unknown): cell is CellValue => {
  if (type === 'checkbox') return cell === true;
  if (type === 'number') return isWire(cell) || Number.isFinite(cell);
  if (isReadOnlyPropertyType(type)) return false;
  return type === 'text' || type === 'url' || type === 'date'
    ? typeof cell === 'string'
    : Array.isArray(cell) && cell.every((id) => typeof id === 'string');
};
/** The cells of a stored row that its columns can hold. Ids of deleted options stay, so that an undo finds them. */
export function parseStoredCells(
  [, ...values]: DatabaseProperties,
  raw: unknown
): RecordRow['cells'] {
  if (!isPlainObj(raw)) return {};
  return Object.fromEntries(
    values.flatMap(({ id, type }) => {
      const cell = Object.hasOwn(raw, id) ? raw[id] : undefined;
      return fits(type, cell) ? [[id, cell]] : [];
    })
  );
}
/** The address of a link that is safe to open. Null for every other text. */
export function linkHref(value: string | null): string | null {
  const url = value ? URL.parse(value) : null;
  return url && ['http:', 'https:', 'mailto:'].includes(url.protocol)
    ? value
    : null;
}

/** What a model is told to do with a column. */
export function formatDatabaseAutofillPrompt({
  action,
  prompt,
  targetLanguage = DEFAULT_AUTOFILL_LANGUAGE,
}: DatabasePropertyAI): string | undefined {
  if (action !== 'translate') return prompt;
  const task = `Translate into ${targetLanguage}.`;
  return prompt ? `${task} ${prompt}` : task;
}
/** Turns what a model answered for one column into operations. Only rows that were asked for, and that nobody changed since, get a value. */
export function applyDatabaseAutofillResult(
  now: Readonly<{
    properties: DatabaseProperties;
    rows: ReadonlyMap<RowId, RecordRow>;
  }>,
  asked: Readonly<{ propertyId: string; rows: readonly RecordRow[] }>,
  answer: Readonly<{
    cells: ReadonlyArray<Readonly<{ rowId: string; value: unknown }>>;
    options?: readonly AddOption[];
  }>
): { options: AddOption[]; ops: RecordOp[] } {
  const { propertyId } = asked;
  const options: AddOption[] = [];
  let { properties } = now;
  for (const raw of answer.options ?? []) {
    const parsed = parseSchemaChange(raw);
    if (!parsed.ok || parsed.value.type !== 'addOption') continue;
    if (parsed.value.propertyId !== propertyId) continue;
    try {
      properties = applySchemaChange(properties, parsed.value);
      options.push(parsed.value);
    } catch {
      // The column takes no more options, so the values that need this one are left out below.
    }
  }
  const property = valuePropertyOf(properties, propertyId);
  if (!property) return { options: [], ops: [] };
  const open = new Map<string, RecordRow>(
    asked.rows.map((row) => [row.id, row])
  );
  const ops = answer.cells.flatMap(({ rowId, value }): RecordOp[] => {
    const before = open.get(rowId);
    const row = before && now.rows.get(before.id);
    open.delete(rowId);
    if (!row) return [];
    const [was, is] = [before, row].map(({ cells }) =>
      JSON.stringify(cells[propertyId] ?? null)
    );
    if (was !== is) return [];
    try {
      const cell = parseCell(property, value);
      if (JSON.stringify(cell) === is) return [];
      return [
        {
          kind: 'set',
          row: row.id,
          cells: { [propertyId]: cell },
          expect: { [propertyId]: row.cells[propertyId] ?? null },
        },
      ];
    } catch {
      return [];
    }
  });
  return { options, ops };
}
