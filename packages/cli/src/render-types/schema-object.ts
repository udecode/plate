import type { SchemaPropertyKey } from 'platejs';
import type { EditorSchemaContract } from 'platejs/compiler';

import { propertyName } from '../shared/type-format';
import {
  type ContractProperty,
  type MaterializedProperties,
  renderExactReadonlyRecord,
  resolvePropertyType,
} from './properties';

export type CompiledPluginBinding = Readonly<{
  key?: string;
  name: string;
  type?: string;
}>;

export type CompiledApplicationProperty = Readonly<{
  id: string;
  key: SchemaPropertyKey;
  localId: string;
}>;

const renderPropertyKeyType = (key: SchemaPropertyKey) =>
  typeof key === 'string'
    ? JSON.stringify(key)
    : `Readonly<{ readonly kind: 'prefix'; readonly prefix: ${JSON.stringify(key.prefix)} }>`;

const renderPropertyKeyValue = (key: SchemaPropertyKey) =>
  typeof key === 'string'
    ? JSON.stringify(key)
    : `Object.freeze({ kind: 'prefix' as const, prefix: ${JSON.stringify(key.prefix)} })`;

export const renderSchemaObjectSection = (
  schema: EditorSchemaContract,
  propertyById: ReadonlyMap<string, ContractProperty>,
  properties: MaterializedProperties,
  compiledBindings: readonly CompiledPluginBinding[],
  applicationProperties: readonly CompiledApplicationProperty[],
  applicationName: string
): Readonly<{
  schemaApplicationTypeFields: string;
  schemaObjectSection: string;
}> => {
  const getProperty = (propertyId: string) => {
    const property = propertyById.get(propertyId);

    if (!property) {
      throw new Error(
        `Generated property binding "${propertyId}" does not exist in the compiled schema.`
      );
    }

    return property;
  };

  const renderPropertyHandleType = (propertyId: string) => {
    const property = getProperty(propertyId);
    const type = resolvePropertyType(property, properties);

    return `SchemaPropertyHandle<${renderPropertyKeyType(property.key)}, ${type}, ${JSON.stringify(property.placement)}>`;
  };

  const renderPropertyHandleValue = (propertyId: string) => {
    const property = getProperty(propertyId);

    return `Object.freeze({ id: ${JSON.stringify(property.id)}, key: ${renderPropertyKeyValue(property.key)}, kind: 'schema-property' as const, placement: ${JSON.stringify(property.placement)} })`;
  };

  const applicationOwner = `schema:application:${applicationName}`;
  const resolvedApplicationProperties = applicationProperties.map(
    ({ id, localId }) => {
      const property = propertyById.get(id);

      if (!property || property.owner !== applicationOwner) {
        throw new Error(
          `Application property "${localId}" (${id}) does not exist in the compiled schema.`
        );
      }

      return Object.freeze({ localId, property });
    }
  );
  const schemaPluginBindings = compiledBindings.filter(
    (binding) => binding.type || binding.key
  );
  const schemaPluginTypeFields = schemaPluginBindings
    .map((binding) => {
      const identity = [
        binding.type ? `readonly type: ${JSON.stringify(binding.type)};` : '',
        binding.key ? `readonly key: ${JSON.stringify(binding.key)};` : '',
      ]
        .filter(Boolean)
        .join(' ');

      return `    readonly ${propertyName(binding.name)}: Readonly<{ ${identity} }>;`;
    })
    .join('\n');
  const schemaApplicationTypeFields = resolvedApplicationProperties
    .map(
      ({ localId, property }) =>
        `    readonly ${propertyName(localId)}: ${renderPropertyHandleType(property.id)};`
    )
    .join('\n');
  const schemaPluginValueFields = schemaPluginBindings
    .map((binding) => {
      const identity = [
        binding.type ? `type: ${JSON.stringify(binding.type)}` : '',
        binding.key ? `key: ${JSON.stringify(binding.key)}` : '',
      ]
        .filter(Boolean)
        .join(', ');

      return `    ${propertyName(binding.name)}: Object.freeze({ ${identity} }),`;
    })
    .join('\n');
  const schemaApplicationValueFields = resolvedApplicationProperties
    .map(
      ({ localId, property }) =>
        `    ${propertyName(localId)}: ${renderPropertyHandleValue(property.id)},`
    )
    .join('\n');

  const schemaObjectSection = `export type Schema = Readonly<{\n  readonly plugins: ${renderExactReadonlyRecord(schemaPluginTypeFields, '  ')};\n  readonly properties: ${renderExactReadonlyRecord(schemaApplicationTypeFields, '  ')};\n}>;\n\nexport const schema = Object.freeze({\n  plugins: Object.freeze({${schemaPluginValueFields ? `\n${schemaPluginValueFields}\n  ` : ''}}),\n  properties: Object.freeze({${schemaApplicationValueFields ? `\n${schemaApplicationValueFields}\n  ` : ''}}),\n}) satisfies Schema;\n`;

  return {
    schemaApplicationTypeFields,
    schemaObjectSection,
  };
};
