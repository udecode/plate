import {
  AUTOFILL_ACTION_SET,
  type DatabaseAutofillAction,
  type DatabaseLimits,
  DatabaseModelError,
  type DatabaseParseResult,
  type DatabaseProperties,
  type DatabasePropertyAI,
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
  OPTION_COLOR_SET,
  type OptionColor,
  parseName,
  type SchemaChange,
  type SelectOption,
  type SelectProperty,
  TITLE_ID,
  VALUE_TYPE_SET,
  type ValueProperty,
  type ValueType,
} from './databaseTypes';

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

const hasSelectOptions = (prop: ValueProperty): boolean =>
  prop.type === 'select' ||
  prop.type === 'multi-select' ||
  prop.type === 'status';

/** Compute the inverse `SchemaChange` sequence that reverts `change` against `beforeProperties`. */
export function invertSchemaChange(
  beforeProperties: DatabaseProperties,
  change: SchemaChange
): readonly SchemaChange[] {
  const valueProps = beforeProperties.filter(
    (p): p is ValueProperty => p.type !== 'title'
  );

  switch (change.type) {
    case 'addProperty': {
      return [{ propertyId: change.property.id, type: 'deleteProperty' }];
    }

    case 'renameProperty': {
      const prev = beforeProperties.find((p) => p.id === change.propertyId);
      return prev
        ? [{ name: prev.name, propertyId: prev.id, type: 'renameProperty' }]
        : [];
    }

    case 'deleteProperty': {
      const idx = valueProps.findIndex((p) => p.id === change.propertyId);
      const prev = idx !== -1 ? valueProps[idx] : undefined;
      if (!prev) return [];
      const restore: SchemaChange[] = [{ property: prev, type: 'addProperty' }];
      if (idx < valueProps.length - 1) {
        restore.push({ index: idx, propertyId: prev.id, type: 'moveProperty' });
      }
      return restore;
    }

    case 'changeType': {
      const prev = valueProps.find((p) => p.id === change.propertyId);
      if (!prev) return [];
      const steps: SchemaChange[] = [
        { propertyId: prev.id, to: prev.type, type: 'changeType' },
      ];
      if (hasSelectOptions(prev)) {
        for (const option of prev.options) {
          steps.push({ option, propertyId: prev.id, type: 'addOption' });
        }
      }
      return steps;
    }

    case 'moveProperty': {
      const idx = valueProps.findIndex((p) => p.id === change.propertyId);
      return idx !== -1
        ? [{ index: idx, propertyId: change.propertyId, type: 'moveProperty' }]
        : [];
    }

    case 'addOption': {
      return [
        {
          optionId: change.option.id,
          propertyId: change.propertyId,
          type: 'deleteOption',
        },
      ];
    }

    case 'updateOption': {
      const prop = valueProps.find((p) => p.id === change.propertyId);
      const prevOpt =
        prop && hasSelectOptions(prop)
          ? prop.options.find((o) => o.id === change.optionId)
          : undefined;
      return prevOpt
        ? [
            {
              color: prevOpt.color,
              name: prevOpt.name,
              optionId: prevOpt.id,
              propertyId: change.propertyId,
              type: 'updateOption',
            },
          ]
        : [];
    }

    case 'deleteOption': {
      const prop = valueProps.find((p) => p.id === change.propertyId);
      if (!prop || !hasSelectOptions(prop)) return [];
      const idx = prop.options.findIndex((o) => o.id === change.optionId);
      if (idx === -1) return [];
      const trailing = prop.options.slice(idx + 1);
      return [
        ...trailing.map((option): SchemaChange => ({
          optionId: option.id,
          propertyId: change.propertyId,
          type: 'deleteOption',
        })),
        {
          option: prop.options[idx],
          propertyId: change.propertyId,
          type: 'addOption',
        },
        ...trailing.map((option): SchemaChange => ({
          option,
          propertyId: change.propertyId,
          type: 'addOption',
        })),
      ];
    }

    case 'setPropertyAI': {
      const prev = valueProps.find((p) => p.id === change.propertyId);
      return prev
        ? [
            {
              ai: prev.ai ?? null,
              propertyId: prev.id,
              type: 'setPropertyAI',
            },
          ]
        : [];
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
