import type { SchemaPropertyKey } from 'platejs';
import type { EditorSchemaContract } from 'platejs/compiler';

import { failInvariant } from '../internal/failInvariant';
import {
  EDITOR_JSON_VALUE_REF_PATTERN,
  propertyName,
  toPascalCase,
} from '../shared/type-format';
import { childrenType } from './content';
import {
  joinRenderedFields,
  type MaterializedProperties,
  mergeScopedPrefixProperties,
  mergeScopedProperties,
  renderExactReadonlyRecord,
  renderPrefixProperties,
  renderProperties,
  resolvePropertyType,
} from './properties';

export {
  type ContractProperty,
  type ContractPropertyDescriptor,
  type MaterializedProperties,
  needsJsonMaterialization,
} from './properties';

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
  const textAllowedByParentType = new Map(
    schema.properties.textAllowedByParentType
  );
  const textAllowedSetByParentType = new Map(
    schema.properties.textAllowedByParentType.map(([type, ids]) => [
      type,
      new Set(ids),
    ])
  );
  const getProperty = (propertyId: string) => {
    const property = propertyById.get(propertyId);

    if (!property) {
      throw new Error(
        `Generated property binding "${propertyId}" does not exist in the compiled schema.`
      );
    }

    return property;
  };
  const renderPropertyKeyType = (key: SchemaPropertyKey) =>
    typeof key === 'string'
      ? JSON.stringify(key)
      : `Readonly<{ readonly kind: 'prefix'; readonly prefix: ${JSON.stringify(key.prefix)} }>`;
  const renderPropertyKeyValue = (key: SchemaPropertyKey) =>
    typeof key === 'string'
      ? JSON.stringify(key)
      : `Object.freeze({ kind: 'prefix' as const, prefix: ${JSON.stringify(key.prefix)} })`;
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

  const textAllowingElementTypes = schema.elements.byType
    .filter((element) => element.content?.allowsText)
    .map((element) => element.type);
  const isAllowedOnAllTextParents = (propertyId: string) =>
    textAllowingElementTypes.length > 0 &&
    textAllowingElementTypes.every(
      (type) => textAllowedSetByParentType.get(type)?.has(propertyId) ?? false
    );
  const allTextProperties = schema.properties.byId.filter(
    (property) => property.placement === 'text'
  );
  const resolvedEditorTextProperties = mergeScopedProperties(
    allTextProperties,
    properties,
    {},
    (property) =>
      Boolean(property.descriptor.required) &&
      isAllowedOnAllTextParents(property.id)
  );
  const resolvedEditorTextPrefixes = mergeScopedPrefixProperties(
    allTextProperties,
    properties,
    {}
  );
  const editorTextFields = joinRenderedFields(
    renderProperties(resolvedEditorTextProperties, '  '),
    renderPrefixProperties(
      resolvedEditorTextPrefixes,
      resolvedEditorTextProperties,
      { text: 'string' },
      '  '
    )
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

  const allExactTextKeys = Object.keys(resolvedEditorTextProperties).sort();
  const allTextPrefixes = Object.keys(resolvedEditorTextPrefixes).sort();
  const narrowedTextDeclarations: string[] = [];
  const textNameByElementType = new Map<string, string>();

  for (const binding of bindings) {
    const element =
      elementByType.get(binding.type) ??
      failInvariant('Expected value to be defined');

    if (!element.content?.allowsText) continue;
    const allowedIds = textAllowedByParentType.get(element.type) ?? [];
    const allowedTextProps = allowedIds.flatMap((id) => {
      const prop = propertyById.get(id);

      return prop && prop.placement === 'text' ? [prop] : [];
    });
    const elementGroups = new Set(element.groups);
    const parentTextProps = mergeScopedProperties(
      allowedTextProps,
      properties,
      { elementGroups, elementType: element.type },
      (property) => Boolean(property.descriptor.required)
    );
    const parentTextPrefixes = mergeScopedPrefixProperties(
      allowedTextProps,
      properties,
      { elementGroups, elementType: element.type }
    );
    const allowedParentPrefixes = Object.keys(parentTextPrefixes);
    const disallowedKeys = allExactTextKeys.filter(
      (key) =>
        !(key in parentTextProps) &&
        !allowedParentPrefixes.some((prefix) => key.startsWith(prefix))
    );
    const disallowedPrefixes = allTextPrefixes.filter(
      (prefix) =>
        !(prefix in parentTextPrefixes) &&
        !allowedParentPrefixes.some((allowed) => prefix.startsWith(allowed))
    );
    const narrowedTextProps: Record<
      string,
      Readonly<{ optional: boolean; type: string }>
    > = { ...parentTextProps };

    for (const key of disallowedKeys) {
      narrowedTextProps[key] = Object.freeze({ optional: true, type: 'never' });
    }
    const narrowedTextPrefixes: Record<string, string> = {
      ...parentTextPrefixes,
    };

    for (const prefix of disallowedPrefixes) {
      narrowedTextPrefixes[prefix] = 'never';
    }
    const parentTextFields = joinRenderedFields(
      renderProperties(narrowedTextProps, '  '),
      renderPrefixProperties(
        narrowedTextPrefixes,
        narrowedTextProps,
        { text: 'string' },
        '  '
      )
    );

    if (
      disallowedKeys.length === 0 &&
      disallowedPrefixes.length === 0 &&
      parentTextFields === editorTextFields
    ) {
      textNameByElementType.set(element.type, 'EditorText');
    } else {
      const textTypeName = reserveTypeName(`${binding.baseName}Text`);

      textNameByElementType.set(element.type, textTypeName);
      narrowedTextDeclarations.push(
        `export interface ${textTypeName} extends TextNode {\n  readonly text: string;${parentTextFields ? `\n${parentTextFields}` : ''}\n}`
      );
    }
  }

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
      ? `export type Document = EditorDocumentValue<Value, Readonly<Record<string, ${['Value', ...extraRootVariants].join(' | ')}>>>;`
      : 'export type Document = EditorDocumentValue<Value>;';
  const elementUnion =
    bindings.map(({ typeName }) => typeName).join(' | ') || 'ElementNode';
  const textSection = [
    `export interface EditorText extends TextNode {\n  readonly text: string;${editorTextFields ? `\n${editorTextFields}` : ''}\n}`,
    ...narrowedTextDeclarations,
  ].join('\n\n');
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

  const schemaObjectSection = `export type Schema = Readonly<{\n  readonly plugins: ${renderExactReadonlyRecord(schemaPluginTypeFields, '  ')};\n  readonly properties: ${renderExactReadonlyRecord(schemaApplicationTypeFields, '  ')};\n}>;\n\nexport const schema = Object.freeze({\n  plugins: Object.freeze({${schemaPluginValueFields ? `\n${schemaPluginValueFields}\n  ` : ''}}),\n  properties: Object.freeze({${schemaApplicationValueFields ? `\n${schemaApplicationValueFields}\n  ` : ''}}),\n}) satisfies Schema;\n`;
  const usesEditorJsonValue =
    EDITOR_JSON_VALUE_REF_PATTERN.test(schemaTypesBody) ||
    EDITOR_JSON_VALUE_REF_PATTERN.test(schemaApplicationTypeFields);
  const coreTypeImports = [
    'EditorDocumentValue',
    ...(usesEditorJsonValue ? ['EditorJsonValue'] : []),
    'ElementNode',
    // Plugin bindings emit only invariant type/key identities. Application
    // properties are the sole generated SchemaPropertyHandle surface.
    ...(schemaApplicationTypeFields ? ['SchemaPropertyHandle'] : []),
    'TextNode',
  ].join(', ');

  return `${header}\nimport type { ${coreTypeImports} } from 'platejs';\n\n${SCHEMA_TYPES_START_MARKER}\n${schemaTypesBody}\n${SCHEMA_TYPES_END_MARKER}\n\n${schemaObjectSection}`;
};
