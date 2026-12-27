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
  str,
  type Shape,
} from '../../../core/record-schema';
import {
  type DatabaseLimits,
  DatabaseModelError,
  type DatabaseParseResult,
  type DatabaseProperties,
  type DatabasePropertyAI,
  DATABASE_AUTOFILL_ACTIONS,
  DEFAULT_DATABASE_LIMITS,
  defaultStatusOptions,
  fail,
  isDatabaseKey,
  isPlainRecord,
  isStorableText,
  MAX_NAME_LENGTH,
  MAX_OPTIONS,
  MAX_TEXT_LENGTH,
  ok,
  OPTION_COLORS,
  parseName,
  type SchemaChange,
  type SelectOption,
  type SelectProperty,
  TITLE_ID,
  VALUE_TYPES,
  type ValueProperty,
} from './databaseTypes';

export const databaseKeyField = (error: string) =>
  field((raw, _, stored) =>
    isDatabaseKey(raw) && (stored || safeKey(raw)) ? ok(raw) : fail(error)
  );

const changeError = 'Expected a schema change object.';
function createDatabaseSchemas() {
  const propertyKey = databaseKeyField('Invalid property id.');
  const optionId = databaseKeyField('Invalid option id.');
  const color = enumOf(OPTION_COLORS, 'Invalid option color.');
  const name = field((raw, limits) => parseName(raw, limits.maxNameLength));
  const optionSchema = object<SelectOption>(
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
          : fail(error);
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

  const optionList = list(optionSchema, {
    error: 'Invalid property options.',
    limit: 'maxOptions',
    unique: (entry) => entry.id,
    duplicate: 'Duplicate option id.',
  });
  const propertySchema = object<ValueProperty>(
    {
      id: propertyKey,
      name,
      type: enumOf(VALUE_TYPES, 'Invalid property type.'),
      options: field((raw, limits, stored) =>
        optionList.parse(raw === undefined ? [] : raw, limits, stored)
      ),
      ai: field<DatabasePropertyAI | undefined>((raw, limits, stored) =>
        raw == null ? ok(undefined) : ai.parse(raw, limits, stored)
      ),
    },
    'Expected a property object.'
  );
  const propertyList = list(propertySchema, {
    error: 'Invalid properties list.',
    limit: 'maxProperties',
  });

  const change = <T extends object>(fields: Shape<T>) =>
    object(fields, changeError);
  const target = { propertyId: propertyKey };
  const targetOption = { ...target, optionId };
  const changes = {
    addProperty: change({ property: propertySchema }),
    renameProperty: change({ ...target, name }),
    deleteProperty: change(target),
    changeType: change({
      ...target,
      to: enumOf(VALUE_TYPES, 'Invalid target property type.'),
    }),
    moveProperty: change({
      ...target,
      index: int(0, Infinity, 'Invalid property index.'),
    }),
    addOption: change({ ...target, option: optionSchema }),
    updateOption: change({
      ...targetOption,
      color: optional(color),
      name: optional(name),
    }),
    deleteOption: change(targetOption),
    setPropertyAI: change({ ...target, ai: nullable(ai) }),
  } satisfies Shape<{
    [K in SchemaChange['type']]: Omit<
      Extract<SchemaChange, { type: K }>,
      'type'
    >;
  }>;
  return { propertyList, changes };
}
const { propertyList, changes } =
  /*#__PURE__*/
  createDatabaseSchemas();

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

  const rest = propertyList.parse(raw.slice(1), limits, true);
  if (!rest.ok) return rest;
  return ok([
    { id: TITLE_ID, name: titleName.value, type: 'title' },
    ...rest.value,
  ]);
}

/** Validate and normalize a raw `SchemaChange` mutation payload. */
export function parseSchemaChange(
  raw: unknown,
  limits: Pick<
    DatabaseLimits,
    'maxNameLength' | 'maxOptions'
  > = DEFAULT_DATABASE_LIMITS
): DatabaseParseResult<SchemaChange> {
  if (!isPlainRecord(raw) || typeof raw.type !== 'string' || !safeInput(raw)) {
    return fail(changeError);
  }
  if (!Object.hasOwn(changes, raw.type)) {
    return fail('Unknown schema change type.');
  }
  const type = raw.type as keyof typeof changes;
  const parsed = changes[type].parse(raw, limits, false);
  return parsed.ok ? ok({ ...parsed.value, type } as SchemaChange) : parsed;
}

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

/** Compute the inverse `SchemaChange` sequence that reverts `change` against `beforeProperties`. */
export function invertSchemaChange(
  beforeProperties: DatabaseProperties,
  change: SchemaChange
): readonly SchemaChange[] {
  if (change.type === 'addProperty') {
    return [{ propertyId: change.property.id, type: 'deleteProperty' }];
  }
  const { propertyId } = change;
  if (change.type === 'addOption') {
    return [{ optionId: change.option.id, propertyId, type: 'deleteOption' }];
  }
  if (change.type === 'renameProperty') {
    const prev = beforeProperties.find((p) => p.id === propertyId);
    return prev
      ? [{ name: prev.name, propertyId, type: 'renameProperty' }]
      : [];
  }

  const [, ...properties] = beforeProperties;
  const index = properties.findIndex((p) => p.id === propertyId);
  const property = properties[index];
  if (!property) return [];

  const move: SchemaChange = { index, propertyId, type: 'moveProperty' };
  const addOption = (option: SelectOption): SchemaChange => ({
    option,
    propertyId,
    type: 'addOption',
  });
  switch (change.type) {
    case 'deleteProperty': {
      const restore: SchemaChange = { property, type: 'addProperty' };
      return index < properties.length - 1 ? [restore, move] : [restore];
    }
    case 'moveProperty': {
      return [move];
    }
    case 'setPropertyAI': {
      return [{ ai: property.ai ?? null, propertyId, type: 'setPropertyAI' }];
    }
    case 'changeType': {
      return [
        { propertyId, to: property.type, type: 'changeType' },
        ...(isSelectProperty(property) ? property.options.map(addOption) : []),
      ];
    }
    case 'updateOption':
    case 'deleteOption': {
      if (!isSelectProperty(property)) return [];
      const { options } = property;
      const { optionId } = change;
      const at = options.findIndex((o) => o.id === optionId);
      if (at === -1) return [];
      if (change.type === 'updateOption') {
        const { color, name } = options[at];
        return [{ color, name, optionId, propertyId, type: 'updateOption' }];
      }
      // Options append, so replay the suffix to restore the deleted position.
      return [
        ...options.slice(at + 1).map((option): SchemaChange => ({
          optionId: option.id,
          propertyId,
          type: 'deleteOption',
        })),
        ...options.slice(at).map(addOption),
      ];
    }
    default: {
      return [];
    }
  }
}

/** Human-readable undo/redo label describing a `SchemaChange`. */
export function labelForSchemaChange(change: SchemaChange): string {
  switch (change.type) {
    case 'addProperty': {
      return 'Add property';
    }
    case 'renameProperty': {
      return 'Rename property';
    }
    case 'deleteProperty': {
      return 'Delete property';
    }
    case 'changeType': {
      return 'Change property type';
    }
    case 'moveProperty': {
      return 'Reorder property';
    }
    case 'addOption': {
      return 'Add option';
    }
    case 'updateOption': {
      return 'Update option';
    }
    case 'deleteOption': {
      return 'Delete option';
    }
    case 'setPropertyAI': {
      return 'Update property AI';
    }
    default: {
      return 'Update database';
    }
  }
}
