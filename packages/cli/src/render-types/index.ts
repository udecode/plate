import type { EditorSchemaContract } from 'platejs/labs/compiler';

import { failInvariant } from '../internal/failInvariant';
import {
  JSON_VALUE_REF_PATTERN,
  propertyName,
  toPascalCase,
} from '../shared/type-format';
import { childrenType } from './content';
import {
  joinRenderedFields,
  type MaterializedProperties,
  mergeScopedPrefixProperties,
  mergeScopedProperties,
  renderPrefixProperties,
  renderProperties,
} from './properties';
import {
  type CompiledApplicationProperty,
  type CompiledPluginBinding,
  renderSchemaObjectSection,
} from './schema-object';
import { renderTextSection } from './text';

export {
  type ContractProperty,
  type ContractPropertyDescriptor,
  type MaterializedProperties,
  needsJsonMaterialization,
} from './properties';
export {
  type CompiledApplicationProperty,
  type CompiledPluginBinding,
} from './schema-object';

export const SCHEMA_TYPES_START_MARKER = '// plate-schema-types:start';
export const SCHEMA_TYPES_END_MARKER = '// plate-schema-types:end';

const RESERVED_GENERATED_TYPE_NAMES = [
  'Document',
  'EditorElement',
  'EditorText',
  'Schema',
  'Value',
] as const;

export type ElementBinding = Readonly<{
  baseName: string;
  name: string;
  type: string;
  typeName: string;
}>;

export const createBindings = (
  compiledBindings: readonly CompiledPluginBinding[],
  schema: EditorSchemaContract
): readonly ElementBinding[] => {
  const names = new Map(
    compiledBindings.flatMap(({ name, type }) =>
      type ? [[type, name] as const] : []
    )
  );
  const used = new Map<string, number>(
    RESERVED_GENERATED_TYPE_NAMES.map((name) => [name, 1])
  );

  return schema.elements.byType.map(({ type }) => {
    const name = names.get(type);

    if (!name) {
      throw new Error(
        `Compiled element type "${type}" has no Plate plugin owner.`
      );
    }
    const baseName = toPascalCase(name);
    const base = `${baseName}Element`;
    const count = used.get(base) ?? 0;

    used.set(base, count + 1);

    return Object.freeze({
      baseName: count === 0 ? baseName : `${baseName}${count + 1}`,
      name,
      type,
      typeName: count === 0 ? base : `${base}${count + 1}`,
    });
  });
};

export const renderGeneratedTypes = (
  header: string,
  schema: EditorSchemaContract,
  bindings: readonly ElementBinding[],
  properties: MaterializedProperties,
  compiledBindings: readonly CompiledPluginBinding[],
  applicationProperties: readonly CompiledApplicationProperty[],
  applicationName: string
): string => {
  const bindingByType = new Map(
    bindings.map((binding) => [binding.type, binding])
  );
  const elementByType = new Map(
    schema.elements.byType.map((element) => [element.type, element])
  );
  const propertyById = new Map(
    schema.properties.byId.map((property) => [property.id, property])
  );

  const { schemaApplicationTypeFields, schemaObjectSection } =
    renderSchemaObjectSection(
      schema,
      propertyById,
      properties,
      compiledBindings,
      applicationProperties,
      applicationName
    );

  const usedTypeNames = new Set<string>([
    ...RESERVED_GENERATED_TYPE_NAMES,
    ...bindings.map((binding) => binding.typeName),
  ]);
  const reserveTypeName = (candidate: string) => {
    let name = candidate;
    let suffix = 2;

    while (usedTypeNames.has(name)) {
      name = `${candidate}${suffix}`;
      suffix += 1;
    }
    usedTypeNames.add(name);

    return name;
  };

  const { textNameByElementType, textSection } = renderTextSection(
    schema,
    bindings,
    elementByType,
    propertyById,
    properties,
    reserveTypeName
  );

  const elementDeclarations = bindings
    .map((binding) => {
      const element =
        elementByType.get(binding.type) ??
        failInvariant('Expected value to be defined');
      const materializedPropertyIds = new Set(
        element.construction.materializedPropertyIds
      );
      const elementGroups = new Set(element.groups);
      const elementProps = element.propertyIds.flatMap((propertyId) => {
        const prop = propertyById.get(propertyId);

        return prop ? [prop] : [];
      });
      const persisted = mergeScopedProperties(
        elementProps,
        properties,
        { elementGroups, elementType: element.type },
        (property) =>
          property.descriptor.required ||
          (materializedPropertyIds.has(property.id) &&
            !property.descriptor.omitDefault)
      );
      const persistedPrefixes = mergeScopedPrefixProperties(
        elementProps,
        properties,
        { elementGroups, elementType: element.type }
      );
      const textName = textNameByElementType.get(element.type) ?? 'EditorText';
      const children = childrenType(element.content, bindingByType, textName);
      const childRootsType =
        element.contentRoots.length > 0
          ? `Readonly<{ ${element.contentRoots
              .map(([slot]) => `${propertyName(slot)}: string;`)
              .join(' ')} }>`
          : undefined;
      const builtInFields: Record<string, string> = {
        children,
        type: JSON.stringify(binding.type),
        ...(childRootsType ? { childRoots: childRootsType } : {}),
      };
      const fields = joinRenderedFields(
        renderProperties(persisted, '  '),
        renderPrefixProperties(
          persistedPrefixes,
          persisted,
          builtInFields,
          '  '
        )
      );
      const childRoots = childRootsType
        ? `\n  readonly childRoots: ${childRootsType};`
        : '';

      return `export interface ${binding.typeName} extends ElementNode {\n  readonly children: ${children};${childRoots}\n  readonly type: ${JSON.stringify(binding.type)};${fields ? `\n${fields}` : ''}\n}`;
    })
    .join('\n\n');

  const rootType = childrenType(
    schema.primaryRoot.content,
    bindingByType,
    'EditorText'
  );
  const namedRootTypes: string[] = [];
  const namedRootDeclarations = schema.roots
    .filter(
      (root): root is typeof root & Readonly<{ name: string }> =>
        typeof root.name === 'string'
    )
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((root) => {
      const rootTypeName = reserveTypeName(
        `${toPascalCase(root.name)}RootValue`
      );

      namedRootTypes.push(rootTypeName);

      return `export type ${rootTypeName} = ${childrenType(
        root.content,
        bindingByType,
        'EditorText'
      )};`;
    });
  const contentRootTypes: string[] = [];

  for (const element of schema.elements.byType) {
    for (const [, contentRoot] of element.contentRoots) {
      const rendered = childrenType(
        contentRoot.content,
        bindingByType,
        'EditorText'
      );

      if (rendered !== rootType && !contentRootTypes.includes(rendered)) {
        contentRootTypes.push(rendered);
      }
    }
  }
  const extraRootVariants = [...namedRootTypes, ...contentRootTypes];
  const documentType =
    extraRootVariants.length > 0
      ? `export type Document = Readonly<Omit<DocumentJSON, 'children' | 'roots'> & { readonly children: Value; readonly roots?: Readonly<Record<string, ${['Value', ...extraRootVariants].join(' | ')}>> }>;`
      : `export type Document = Readonly<Omit<DocumentJSON, 'children'> & { readonly children: Value }>;`;
  const elementUnion =
    bindings.map(({ typeName }) => typeName).join(' | ') || 'ElementNode';
  const schemaTypesBody = [
    textSection,
    elementDeclarations,
    [
      `export type EditorElement = ${elementUnion};`,
      `export type Value = ${rootType};`,
      documentType,
      ...namedRootDeclarations,
    ].join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n');

  const usesJsonValue =
    JSON_VALUE_REF_PATTERN.test(schemaTypesBody) ||
    JSON_VALUE_REF_PATTERN.test(schemaApplicationTypeFields);
  const coreTypeImports = [
    'DocumentJSON',
    'ElementNode',
    ...(usesJsonValue ? ['Json'] : []),
    'TextNode',
  ].join(', ');
  const propertyHandleSection = schemaApplicationTypeFields
    ? `export type SchemaPropertyHandle<\n  TKey,\n  TValue = unknown,\n  TPlacement extends 'element' | 'text' = 'element' | 'text',\n> = Readonly<{\n  readonly __valueType?: TValue;\n  readonly id: string;\n  readonly key: TKey;\n  readonly kind: 'schema-property';\n  readonly placement: TPlacement;\n}>;\n\n`
    : '';

  return `${header}\nimport type { ${coreTypeImports} } from 'platejs';\n\n${SCHEMA_TYPES_START_MARKER}\n${schemaTypesBody}\n${SCHEMA_TYPES_END_MARKER}\n\n${propertyHandleSection}${schemaObjectSection}`;
};
