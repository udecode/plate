import type { EditorSchemaContract } from 'platejs/labs/compiler';

import { failInvariant } from '../internal/failInvariant';
import type { ElementBinding } from './index';
import {
  type ContractProperty,
  joinRenderedFields,
  type MaterializedProperties,
  mergeScopedPrefixProperties,
  mergeScopedProperties,
  renderPrefixProperties,
  renderProperties,
} from './properties';

type ContractElement = EditorSchemaContract['elements']['byType'][number];

export const renderTextSection = (
  schema: EditorSchemaContract,
  bindings: readonly ElementBinding[],
  elementByType: ReadonlyMap<string, ContractElement>,
  propertyById: ReadonlyMap<string, ContractProperty>,
  properties: MaterializedProperties,
  reserveTypeName: (candidate: string) => string
): Readonly<{
  textNameByElementType: ReadonlyMap<string, string>;
  textSection: string;
}> => {
  const textAllowedByParentType = new Map(
    schema.properties.textAllowedByParentType
  );
  const textAllowedSetByParentType = new Map(
    schema.properties.textAllowedByParentType.map(([type, ids]) => [
      type,
      new Set(ids),
    ])
  );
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

  const textSection = [
    `export interface EditorText extends TextNode {\n  readonly text: string;${editorTextFields ? `\n${editorTextFields}` : ''}\n}`,
    ...narrowedTextDeclarations,
  ].join('\n\n');

  return { textNameByElementType, textSection };
};
