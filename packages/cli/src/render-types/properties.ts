import type { EditorSchemaContract } from 'platejs/labs/compiler';

import {
  escapeTemplateLiteralText,
  mergeTypeStrings,
  propertyName,
} from '../shared/type-format';
import type { NativeTypeProperties } from '../typescript';
import {
  evaluateTargetTruth,
  type TargetEvalContext,
  type TargetTruth,
} from './target-truth';

export type MaterializedProperties = Readonly<{
  byPropertyId: Readonly<
    Record<string, Readonly<{ optional: boolean; type: string }>>
  >;
}>;

export type ContractProperty =
  EditorSchemaContract['properties']['byId'][number];
export type ContractPropertyDescriptor = ContractProperty['descriptor'];

export const needsJsonMaterialization = (
  descriptor: ContractPropertyDescriptor
): boolean =>
  descriptor.kind === 'json' ||
  descriptor.kind === 'object' ||
  descriptor.kind === 'array' ||
  (descriptor.kind === 'set' &&
    (descriptor.item?.kind === 'json' ||
      descriptor.item?.kind === 'object' ||
      descriptor.item?.kind === 'array'));

export const propertyTypeFromContract = (
  descriptor: ContractPropertyDescriptor
): Readonly<{ optional: boolean; type: string }> => {
  let type: string;

  switch (descriptor.kind) {
    case 'boolean': {
      type = 'boolean';
      break;
    }
    case 'enum': {
      type =
        descriptor.values?.map((value) => JSON.stringify(value)).join(' | ') ||
        'string';
      break;
    }
    case 'array':
    case 'json':
    case 'object': {
      type = 'Json';
      break;
    }
    case 'number': {
      type = 'number';
      break;
    }
    case 'set': {
      type = `readonly (${descriptor.item ? propertyTypeFromContract(descriptor.item).type : 'unknown'})[]`;
      break;
    }
    case 'string': {
      type = 'string';
      break;
    }
    default: {
      type = 'unknown';
    }
  }

  return Object.freeze({ optional: !descriptor.required, type });
};

export const resolvePropertyType = (
  property: ContractProperty,
  properties: MaterializedProperties
): string =>
  (needsJsonMaterialization(property.descriptor)
    ? properties.byPropertyId[property.id]?.type
    : undefined) ?? propertyTypeFromContract(property.descriptor).type;

export const mergeScopedPrefixProperties = (
  candidates: readonly ContractProperty[],
  properties: MaterializedProperties,
  context: TargetEvalContext
): Readonly<Record<string, string>> => {
  const grouped = new Map<string, string[]>();

  for (const property of candidates) {
    if (typeof property.key === 'string') continue;
    const truth = evaluateTargetTruth(property.target, context);

    if (truth === 'never') continue;
    const type = resolvePropertyType(property, properties);
    const list = grouped.get(property.key.prefix) ?? [];

    list.push(type);
    grouped.set(property.key.prefix, list);
  }

  const resolved: Record<string, string> = {};

  for (const [prefix, types] of grouped) {
    resolved[prefix] = mergeTypeStrings(types);
  }

  return Object.freeze(resolved);
};

export const mergeScopedProperties = (
  candidates: readonly ContractProperty[],
  properties: MaterializedProperties,
  context: TargetEvalContext,
  isAlwaysPresentWhenMatched: (property: ContractProperty) => boolean
): NativeTypeProperties => {
  const grouped = new Map<
    string,
    Array<
      Readonly<{
        alwaysPresentWhenMatched: boolean;
        property: ContractProperty;
        truth: TargetTruth;
        type: string;
      }>
    >
  >();

  for (const property of candidates) {
    if (typeof property.key !== 'string') continue;
    const truth = evaluateTargetTruth(property.target, context);

    if (truth === 'never') continue;
    const type = resolvePropertyType(property, properties);
    const list = grouped.get(property.key) ?? [];

    list.push({
      alwaysPresentWhenMatched: isAlwaysPresentWhenMatched(property),
      property,
      truth,
      type,
    });
    grouped.set(property.key, list);
  }

  const resolved: Record<
    string,
    Readonly<{ optional: boolean; type: string }>
  > = {};

  for (const [key, items] of grouped) {
    const requiredItems = items.filter((item) => item.alwaysPresentWhenMatched);
    let alwaysPresent = requiredItems.some((item) => item.truth === 'always');

    if (!alwaysPresent && requiredItems.length > 1) {
      const targets = requiredItems.flatMap((item) =>
        item.property.target ? [item.property.target] : []
      );

      if (targets.length === requiredItems.length) {
        alwaysPresent =
          evaluateTargetTruth({ kind: 'or', targets }, context) === 'always';
      }
    }

    resolved[key] = Object.freeze({
      optional: !alwaysPresent,
      type: mergeTypeStrings(items.map((item) => item.type)),
    });
  }

  return Object.freeze(resolved);
};

export const renderProperties = (
  properties: NativeTypeProperties,
  indent: string
) =>
  Object.entries(properties)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(
      ([name, value]) =>
        `${indent}readonly ${propertyName(name)}${value.optional ? '?' : ''}: ${value.type};`
    )
    .join('\n');

export const renderPrefixProperties = (
  prefixProperties: Readonly<Record<string, string>>,
  exactProperties: NativeTypeProperties,
  builtInFields: Readonly<Record<string, string>>,
  indent: string
) => {
  const entries = Object.entries(prefixProperties).sort(([left], [right]) =>
    left.localeCompare(right)
  );

  if (entries.length === 0) return '';

  return entries
    .map(([prefix, rawType]) => {
      const types = [rawType];

      for (const [key, field] of Object.entries(exactProperties)) {
        if (!key.startsWith(prefix)) continue;
        types.push(field.type);
        if (field.optional) types.push('undefined');
      }
      for (const [key, fieldType] of Object.entries(builtInFields)) {
        if (key.startsWith(prefix)) types.push(fieldType);
      }
      for (const [otherPrefix, otherType] of entries) {
        if (otherPrefix !== prefix && otherPrefix.startsWith(prefix)) {
          types.push(otherType);
        }
      }

      return `${indent}readonly [key: \`${escapeTemplateLiteralText(prefix)}\${string}\`]: ${mergeTypeStrings(types)};`;
    })
    .join('\n');
};

export const joinRenderedFields = (...sections: readonly string[]) =>
  sections.filter(Boolean).join('\n');

export const renderExactReadonlyRecord = (
  fields: string,
  closingIndent = ''
) =>
  fields
    ? `Readonly<{\n${fields}\n${closingIndent}}>`
    : 'Readonly<Record<PropertyKey, never>>';
