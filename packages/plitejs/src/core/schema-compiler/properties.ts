import type { EditorJsonValue } from '../../interfaces/json';
import type {
  PropertyValueDescriptor,
  SchemaPropertyKey,
  SchemaTarget,
} from '../../interfaces/schema';
import { getDefined } from '../../internal/get-defined';
import { jsonEqual } from '../change/json';
import { freezeMap } from '../freeze-collections';
import { canonicalJson, stableStringify } from './canonical';
import { matchesPropertyScalarKind } from './property-kind';
import { canonicalTarget, matchesCompiledSchemaTarget } from './targets';
import {
  assertName,
  type CompiledEditorSchema,
  type CompiledSchemaProperty,
  type CompiledSchemaPropertyLookup,
  type CompiledSchemaPropertyMergeStrategy,
  type CompiledSchemaTargetContext,
  compileFailure,
  type MutableProperty,
  propertyKeyLabel,
  RESERVED_PROPERTY_KEYS,
  type Source,
  type StructuralPropertyValueDescriptor,
  UNKNOWN_TYPE,
} from './types';

export const canonicalizePropertyValue = (
  descriptor: PropertyValueDescriptor,
  value: unknown,
  source: Source<unknown>
): EditorJsonValue => {
  let canonical!: EditorJsonValue;

  if (descriptor.kind === 'set') {
    if (!Array.isArray(value)) {
      compileFailure(
        'invalid-property-default',
        `Set property default at ${source.path} must be an array.`,
        [source],
        source.path
      );
    }
    const itemDescriptor = (
      descriptor as PropertyValueDescriptor & {
        item?: PropertyValueDescriptor;
      }
    ).item;

    if (!itemDescriptor) {
      compileFailure(
        'invalid-property-descriptor',
        `Set property at ${source.path} needs an item descriptor.`,
        [source],
        source.path
      );
    }
    const items = new Map<string, EditorJsonValue>();

    for (const item of value as readonly unknown[]) {
      const compiled = canonicalizePropertyValue(
        getDefined(itemDescriptor),
        item,
        source
      );

      items.set(stableStringify(compiled), compiled);
    }

    canonical = Object.freeze(
      [...items]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([, item]) => item)
    );
  } else {
    try {
      canonical = canonicalJson(value) as EditorJsonValue;
    } catch (error) {
      compileFailure(
        'invalid-property-default',
        `Schema property default at ${source.path} is not JSON: ${
          (error as Error).message
        }`,
        [source],
        source.path
      );
    }

    if (!matchesPropertyScalarKind(descriptor, canonical)) {
      compileFailure(
        'invalid-property-default',
        `Schema property default at ${source.path} does not match kind "${descriptor.kind}".`,
        [source],
        source.path
      );
    }
  }

  if (descriptor.validate) {
    let valid = false;

    try {
      valid = descriptor.validate(canonical);
    } catch (error) {
      compileFailure(
        'property-validation-failure',
        `Schema property validation at ${source.path} threw: ${
          (error as Error).message
        }`,
        [source],
        source.path
      );
    }
    if (!valid) {
      compileFailure(
        'property-validation-failure',
        `Schema property default at ${source.path} fails custom validation.`,
        [source],
        source.path
      );
    }
  }

  return canonical;
};

export const clonePropertyDescriptor = (
  descriptor: PropertyValueDescriptor,
  source: Source<unknown>,
  allowCounter = false
): PropertyValueDescriptor => {
  if (descriptor.kind === 'counter' && !allowCounter) {
    compileFailure(
      'invalid-property-descriptor',
      `Schema property at ${source.path} cannot use property.counter() outside record set fields.`,
      [source],
      source.path
    );
  }
  if (
    !['boolean', 'counter', 'enum', 'json', 'number', 'set', 'string'].includes(
      descriptor.kind
    ) ||
    typeof descriptor.omitDefault !== 'boolean' ||
    (descriptor.required !== undefined &&
      typeof descriptor.required !== 'boolean')
  ) {
    compileFailure(
      'invalid-property-descriptor',
      `Schema property at ${source.path} has an invalid value descriptor.`,
      [source],
      source.path
    );
  }

  const hasValidate = Object.hasOwn(descriptor, 'validate');
  const hasValidationVersion = Object.hasOwn(descriptor, 'validationVersion');
  const hasGenerate = Object.hasOwn(descriptor, 'generate');

  if (hasValidate !== hasValidationVersion) {
    compileFailure(
      'invalid-property-validation',
      `Schema property validation at ${source.path} must declare validate and validationVersion together.`,
      [source],
      source.path
    );
  }
  if (hasValidate) {
    if (typeof descriptor.validate !== 'function') {
      compileFailure(
        'invalid-property-validation',
        `Schema property validation at ${source.path} must provide a validator function.`,
        [source],
        source.path
      );
    }
    if (
      typeof descriptor.validationVersion !== 'number' ||
      !Number.isSafeInteger(descriptor.validationVersion) ||
      descriptor.validationVersion < 1
    ) {
      compileFailure(
        'invalid-property-validation',
        `Schema property validationVersion at ${source.path} must be a positive integer.`,
        [source],
        source.path
      );
    }
  }
  if (hasGenerate && typeof descriptor.generate !== 'function') {
    compileFailure(
      'invalid-property-generator',
      `Schema property generator at ${source.path} must be a function.`,
      [source],
      source.path
    );
  }

  let item: PropertyValueDescriptor | undefined;
  let values: readonly string[] | undefined;

  if (descriptor.kind === 'set') {
    const rawItem = (
      descriptor as PropertyValueDescriptor & {
        item?: PropertyValueDescriptor;
      }
    ).item;

    if (!rawItem) {
      compileFailure(
        'invalid-property-descriptor',
        `Set property at ${source.path} needs an item descriptor.`,
        [source],
        source.path
      );
    }
    item = clonePropertyDescriptor(getDefined(rawItem), source, false);
  } else if (descriptor.kind === 'enum') {
    const rawValues = (
      descriptor as PropertyValueDescriptor & {
        values?: readonly string[];
      }
    ).values;

    if (
      !Array.isArray(rawValues) ||
      rawValues.length === 0 ||
      rawValues.some(
        (value) => typeof value !== 'string' || value.length === 0
      ) ||
      new Set(rawValues).size !== rawValues.length
    ) {
      compileFailure(
        'invalid-property-descriptor',
        `Enum property at ${source.path} needs unique non-empty string values.`,
        [source],
        source.path
      );
    }
    values = Object.freeze([...getDefined(rawValues)]);
  }

  const hasDefault = Object.hasOwn(descriptor, 'default');
  let defaultValue: EditorJsonValue | undefined;

  if (hasDefault) {
    defaultValue = canonicalizePropertyValue(
      Object.freeze({
        ...descriptor,
        ...(descriptor.validate ? { validate: descriptor.validate } : {}),
        ...(item ? { item } : {}),
        ...(values ? { values } : {}),
      }),
      descriptor.default,
      source
    );
  }
  if (descriptor.omitDefault && !hasDefault) {
    compileFailure(
      'invalid-property-default',
      `Schema property at ${source.path} cannot omit a missing default.`,
      [source],
      source.path
    );
  }
  if (descriptor.required && (hasDefault || descriptor.omitDefault)) {
    compileFailure(
      'invalid-property-default',
      `Schema property at ${source.path} cannot combine required with default or omitDefault.`,
      [source],
      source.path
    );
  }
  if (
    hasGenerate &&
    (hasDefault || descriptor.omitDefault || descriptor.required)
  ) {
    compileFailure(
      'invalid-property-generator',
      `Schema property at ${source.path} cannot combine generate with default, omitDefault, or required.`,
      [source],
      source.path
    );
  }

  const cloned: Record<PropertyKey, unknown> = {
    ...(hasDefault ? { default: defaultValue } : {}),
    ...(item ? { item } : {}),
    kind: descriptor.kind,
    omitDefault: descriptor.omitDefault,
    required: descriptor.required ?? false,
    ...(hasValidationVersion
      ? { validationVersion: descriptor.validationVersion }
      : {}),
    ...(values ? { values } : {}),
  };

  if (descriptor.validate) {
    Object.defineProperty(cloned, 'validate', {
      enumerable: false,
      value: descriptor.validate,
    });
  }
  if (descriptor.generate) {
    Object.defineProperty(cloned, 'generate', {
      enumerable: false,
      value: descriptor.generate,
    });
  }

  return Object.freeze(cloned) as unknown as PropertyValueDescriptor;
};

export const unwrittenAs = (
  descriptor: PropertyValueDescriptor,
  value: unknown
) => {
  if (descriptor.generate !== undefined) return 'filled';
  if (
    !Object.hasOwn(descriptor, 'default') ||
    !jsonEqual(value, descriptor.default)
  ) {
    return null;
  }

  return descriptor.omitDefault ? 'left-out' : 'filled';
};

export const propertySelectorsOverlap = (
  left: SchemaPropertyKey,
  right: SchemaPropertyKey
) => {
  if (typeof left === 'string') {
    return typeof right === 'string'
      ? left === right
      : left.startsWith(right.prefix);
  }
  if (typeof right === 'string') return right.startsWith(left.prefix);

  return (
    left.prefix.startsWith(right.prefix) || right.prefix.startsWith(left.prefix)
  );
};

export const validatePropertyKey = (
  key: SchemaPropertyKey,
  placement: 'element' | 'text',
  source: Source<unknown>
) => {
  const reservedKeys =
    placement === 'element'
      ? [...RESERVED_PROPERTY_KEYS, 'id']
      : [...RESERVED_PROPERTY_KEYS];

  if (typeof key === 'string') {
    assertName(key, 'Schema property key', source);
    if (reservedKeys.includes(key)) {
      compileFailure(
        'reserved-property-key',
        `Schema ${placement} property at ${source.path} cannot claim reserved key "${key}".`,
        [source],
        source.path
      );
    }

    return key;
  }

  assertName(key.prefix, 'Schema property key prefix', source);
  const conflict = reservedKeys.find((reservedKey) =>
    reservedKey.startsWith(key.prefix)
  );

  if (conflict) {
    compileFailure(
      'reserved-property-key',
      `Schema ${placement} property prefix "${key.prefix}" claims reserved key "${conflict}".`,
      [source],
      source.path
    );
  }

  return Object.freeze({ kind: 'prefix' as const, prefix: key.prefix });
};

export const canonicalDescriptor = (
  descriptor: PropertyValueDescriptor | StructuralPropertyValueDescriptor
): unknown => ({
  ...(Object.hasOwn(descriptor, 'default')
    ? { default: canonicalJson(descriptor.default) }
    : {}),
  ...(descriptor.kind === 'set'
    ? {
        item: canonicalDescriptor(
          (
            descriptor as PropertyValueDescriptor & {
              item: PropertyValueDescriptor;
            }
          ).item
        ),
      }
    : {}),
  ...(descriptor.kind === 'enum'
    ? {
        values: (
          descriptor as PropertyValueDescriptor & {
            values: readonly string[];
          }
        ).values,
      }
    : {}),
  kind: descriptor.kind,
  ...(('generated' in descriptor && descriptor.generated) ||
  ('generate' in descriptor && descriptor.generate)
    ? { generated: true }
    : {}),
  omitDefault: descriptor.omitDefault,
  required: descriptor.required,
  ...(descriptor.validationVersion
    ? { validationVersion: descriptor.validationVersion }
    : {}),
});

export const compilePropertyLookup = (
  properties: readonly CompiledSchemaProperty[],
  placement: 'element' | 'text'
): CompiledSchemaPropertyLookup => {
  const exact = new Map<string, string[]>();
  const prefixes = new Map<string, string[]>();

  for (const property of properties) {
    if (property.placement !== placement) continue;
    const map = typeof property.key === 'string' ? exact : prefixes;
    const key =
      typeof property.key === 'string' ? property.key : property.key.prefix;
    const values = map.get(key) ?? [];

    values.push(property.id);
    map.set(key, values);
  }

  return Object.freeze({
    exact: freezeMap(
      new Map(
        [...exact]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, values]) => [key, Object.freeze(values.sort())] as const)
      )
    ),
    prefixes: Object.freeze(
      [...prefixes]
        .sort(
          ([left], [right]) =>
            right.length - left.length || left.localeCompare(right)
        )
        .map(([prefix, propertyIds]) =>
          Object.freeze({
            prefix,
            propertyIds: Object.freeze(propertyIds.sort()),
          })
        )
    ),
  });
};

export const resolveCompiledSchemaProperty = (
  schema: Pick<CompiledEditorSchema, 'elements' | 'properties'> & {
    reservedElementId?: CompiledSchemaProperty | null;
  },
  placement: 'element' | 'text',
  key: string,
  context: CompiledSchemaTargetContext
): CompiledSchemaProperty | null => {
  if (placement === 'element' && key === 'id' && schema.reservedElementId) {
    return schema.reservedElementId;
  }

  const forbidsContentMarks =
    placement === 'text' &&
    context.type !== undefined &&
    schema.elements.byType.get(context.type)?.behavior.contentMarks === false;
  const lookup = schema.properties.lookup[placement];
  for (const id of lookup.exact.get(key) ?? []) {
    const property = schema.properties.byId.get(id);

    if (
      property &&
      !(forbidsContentMarks && property.role === 'content') &&
      matchesCompiledSchemaTarget(schema, property.target, context)
    ) {
      return property;
    }
  }

  for (const { prefix, propertyIds } of lookup.prefixes) {
    if (!key.startsWith(prefix)) continue;

    for (const id of propertyIds) {
      const property = schema.properties.byId.get(id);

      if (
        property &&
        !(forbidsContentMarks && property.role === 'content') &&
        matchesCompiledSchemaTarget(schema, property.target, context)
      ) {
        return property;
      }
    }
  }

  return null;
};

export const getCompiledPropertyMergeStrategy = (
  schema: Pick<CompiledEditorSchema, 'elements' | 'properties'>,
  placement: 'element' | 'text',
  key: string,
  context: CompiledSchemaTargetContext
): CompiledSchemaPropertyMergeStrategy | null =>
  resolveCompiledSchemaProperty(schema, placement, key, context)?.merge ?? null;

export const schemaSetValuedResolver =
  (schema: Pick<CompiledEditorSchema, 'elements' | 'properties'>) =>
  (
    _node: unknown,
    key: string,
    context: Readonly<{
      ancestors: readonly string[];
      placement: 'element' | 'text';
      root: string | null;
      type: string;
    }>
  ): boolean =>
    getCompiledPropertyMergeStrategy(schema, context.placement, key, {
      ancestors: context.ancestors,
      root: context.root,
      type: context.type,
    }) === 'set';

const EMPTY_PROPERTY_CANDIDATES: readonly CompiledSchemaProperty[] =
  Object.freeze([]);
const RESERVED_ELEMENT_ID_CANDIDATES = new WeakMap<
  CompiledSchemaProperty,
  readonly CompiledSchemaProperty[]
>();
const PROPERTY_CANDIDATES_CACHE = new WeakMap<
  CompiledEditorSchema['properties'],
  Readonly<{
    element: Map<string, readonly CompiledSchemaProperty[]>;
    text: Map<string, readonly CompiledSchemaProperty[]>;
  }>
>();
const PROPERTY_CANDIDATES_CACHE_LIMIT = 256;

export const getCompiledPropertyCandidates = (
  schema: Pick<CompiledEditorSchema, 'properties'> & {
    reservedElementId?: CompiledSchemaProperty | null;
  },
  placement: 'element' | 'text',
  key: string
): readonly CompiledSchemaProperty[] => {
  if (placement === 'element' && key === 'id' && schema.reservedElementId) {
    let reserved = RESERVED_ELEMENT_ID_CANDIDATES.get(schema.reservedElementId);

    if (!reserved) {
      reserved = Object.freeze([schema.reservedElementId]);
      RESERVED_ELEMENT_ID_CANDIDATES.set(schema.reservedElementId, reserved);
    }

    return reserved;
  }

  let cache = PROPERTY_CANDIDATES_CACHE.get(schema.properties);

  if (!cache) {
    cache = { element: new Map(), text: new Map() };
    PROPERTY_CANDIDATES_CACHE.set(schema.properties, cache);
  }

  const placementCache = cache[placement];
  const cached = placementCache.get(key);

  if (cached !== undefined) return cached;

  const lookup = schema.properties.lookup[placement];
  const exactIds = lookup.exact.get(key);
  let candidates: CompiledSchemaProperty[] | undefined;

  if (exactIds) {
    for (const id of exactIds) {
      const property = schema.properties.byId.get(id);

      if (property) {
        candidates ??= [];
        candidates.push(property);
      }
    }
  }
  const { prefixes } = lookup;

  for (const entry of prefixes) {
    if (!key.startsWith(entry.prefix)) continue;
    for (const id of entry.propertyIds) {
      const property = schema.properties.byId.get(id);

      if (property) {
        candidates ??= [];
        candidates.push(property);
      }
    }
  }

  const result = candidates
    ? Object.freeze(candidates)
    : EMPTY_PROPERTY_CANDIDATES;

  if (placementCache.size < PROPERTY_CANDIDATES_CACHE_LIMIT) {
    placementCache.set(key, result);
  }

  return result;
};

const tracksPlacesBySchema = new WeakMap<object, boolean>();

/**
 * Whether some declaration's target can fail at one place where its node
 * can stand and hold at another, so moving the node can leave its value
 * where the key has no place. For each type the node can have (a text's is
 * its parent's, which an undeclared element can be where the schema
 * preserves one), the target's context atoms, `parent` and `root`, take
 * every truth assignment, and a target whose answer changes tracks places.
 * Atoms count as independent, so the answer errs toward tracking.
 *
 * @internal
 */
export const tracksPlaces = (
  schema: Pick<CompiledEditorSchema, 'elements' | 'properties' | 'unknown'>
): boolean => {
  const cached = tracksPlacesBySchema.get(schema);

  if (cached !== undefined) return cached;

  const types = [
    ...schema.elements.byType.keys(),
    ...(schema.unknown !== 'reject' ? [UNKNOWN_TYPE] : []),
  ];
  const atomsOf = (target: SchemaTarget, atoms: Set<string>) => {
    if (target.kind === 'and' || target.kind === 'or') {
      for (const child of target.targets) atomsOf(child, atoms);
    } else if (target.kind === 'not') {
      atomsOf(target.target, atoms);
    } else if (target.kind === 'parent' || target.kind === 'root') {
      atoms.add(canonicalTarget(target));
    }

    return atoms;
  };
  const holds = (
    target: SchemaTarget,
    type: string,
    truth: ReadonlyMap<string, boolean>
  ): boolean => {
    switch (target.kind) {
      case 'and': {
        return target.targets.every((child) => holds(child, type, truth));
      }
      case 'or': {
        return target.targets.some((child) => holds(child, type, truth));
      }
      case 'not': {
        return !holds(target.target, type, truth);
      }
      case 'type': {
        return target.type === type;
      }
      case 'types': {
        return target.types.includes(type);
      }
      case 'group': {
        return schema.elements.groups.get(target.group)?.has(type) ?? false;
      }
      default: {
        return getDefined(truth.get(canonicalTarget(target)));
      }
    }
  };
  const varies = (target: SchemaTarget, placement: 'element' | 'text') => {
    const atoms = [...atomsOf(target, new Set())];

    if (atoms.length > 12) return true;

    const answers = new Set<boolean>();

    for (const type of types) {
      for (let mask = 0; mask < 1 << atoms.length; mask += 1) {
        answers.add(
          holds(
            target,
            type,
            new Map(atoms.map((atom, bit) => [atom, (mask >> bit) % 2 === 1]))
          )
        );
      }
      // A text's type is its parent's, which changes with its place, so any
      // change across types counts; an element keeps its type.
      if (placement === 'element' && answers.size > 1) return true;
      if (placement === 'element') answers.clear();
    }

    return answers.size > 1;
  };
  const hasDisallowedContentMarks = [...schema.elements.byType.values()].some(
    (element) => !element.behavior.contentMarks
  );
  const hasAllowedContentMarks =
    schema.unknown !== 'reject' ||
    [...schema.elements.byType.values()].some(
      (element) =>
        (element.content?.allowsText ?? false) && element.behavior.contentMarks
    );
  const tracks = [...schema.properties.byId.values()].some(
    (property) =>
      (property.target !== null &&
        varies(property.target, property.placement)) ||
      (property.placement === 'text' &&
        property.role === 'content' &&
        hasDisallowedContentMarks &&
        hasAllowedContentMarks)
  );

  tracksPlacesBySchema.set(schema, tracks);

  return tracks;
};

const leftOutDefaultOf = ({ descriptor }: MutableProperty) =>
  unwrittenAs(descriptor, descriptor.default) === 'left-out'
    ? stableStringify(descriptor.default)
    : null;

export const assertPropertyAgreesAcrossPlaces = (
  properties: readonly MutableProperty[]
) => {
  properties.forEach((left, index) => {
    for (const right of properties.slice(index + 1)) {
      if (
        left.placement !== right.placement ||
        !propertySelectorsOverlap(left.key, right.key)
      ) {
        continue;
      }
      const keys = [...new Set([left.key, right.key].map(propertyKeyLabel))];
      const label = `${left.placement} property ${keys
        .map((key) => `"${key}"`)
        .join(' and ')}`;
      const owners = `in declarations from "${left.owner}" and "${right.owner}"`;

      if (left.lifecycle.split !== right.lifecycle.split) {
        compileFailure(
          'property-split-by-place',
          `Schema ${label} drops on a split in one place and keeps in another, ${owners}.`,
          [left.source, right.source],
          right.source.path
        );
      }
      if (left.lifecycle.unique || right.lifecycle.unique) {
        compileFailure(
          'property-unique-declared-twice',
          `Schema ${label} is unique, so it takes one declaration, but ${left.source.path} from "${left.owner}" and ${right.source.path} from "${right.owner}" both declare it.`,
          [left.source, right.source],
          right.source.path
        );
      }
      if (
        (left.exclusiveGroupIds.length > 0 ||
          right.exclusiveGroupIds.length > 0) &&
        leftOutDefaultOf(left) !== leftOutDefaultOf(right)
      ) {
        compileFailure(
          'exclusive-property-default-by-place',
          `Schema ${label} is an exclusive group member whose default differs by place, ${owners}.`,
          [left.source, right.source],
          right.source.path
        );
      }
    }
  });
};

type SetValuedResolver = ReturnType<typeof schemaSetValuedResolver>;

const registeredSetValuedResolvers = new WeakMap<object, SetValuedResolver>();

export const registerSetValuedResolver = (
  carrier: object,
  resolver: SetValuedResolver
): void => {
  registeredSetValuedResolvers.set(carrier, resolver);
};

export const getRegisteredSetValuedResolver = (
  carrier: object
): SetValuedResolver | undefined => registeredSetValuedResolvers.get(carrier);
