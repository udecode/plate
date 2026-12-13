import type {
  EditorSchemaDeclaration,
  PropertyValueDescriptor,
  SchemaContent,
  SchemaContentRootInput,
  SchemaContentRule,
  SchemaElementProperty,
  SchemaProperty,
  SchemaTarget,
} from '../../interfaces/schema';
import { failInvariant } from '../../internal/fail-invariant';
import { getDefined } from '../../internal/get-defined';
import {
  isExplicitEditorSchemaDefinition,
  markExplicitEditorSchemaDefinition,
} from '../schema-definition';
import { hashSchemaIdentityString } from './canonical';
import { getCompiledSchemaPropertyId } from './targets';
import {
  defaultSplitOf,
  type EditorSchemaContributionRecord,
  overriddenPropertyIds,
} from './types';
import {
  assertSchemaDeclarationOwnership,
  createDerivedBaseSchemaRecord,
  isCompleteSchemaDeclaration,
} from './validation';

const DECLARATION_MAP_PARENT_KEYS = new Set([
  'elements',
  'fields',
  'mixins',
  'properties',
  'roots',
]);

const canonicalDeclaration = (
  value: unknown,
  key: string | null = null,
  ancestors = new Set<object>(),
  inValueData = false
): unknown => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'number' ||
    typeof value === 'string'
  ) {
    return value;
  }
  if (typeof value === 'function') return '[function]';
  if (typeof value !== 'object') return `[${typeof value}]`;
  if (ancestors.has(value)) return '[cycle]';

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const items = value.map((item) =>
        canonicalDeclaration(item, null, ancestors, inValueData)
      );

      if (
        !inValueData &&
        (key === 'extends' ||
          key === 'groups' ||
          key === 'properties' ||
          key === 'rules' ||
          key === 'targets' ||
          key === 'types')
      ) {
        return items.sort((left, right) =>
          JSON.stringify(left).localeCompare(JSON.stringify(right))
        );
      }

      return items;
    }

    const record = value as Readonly<Record<PropertyKey, unknown>>;
    const isRuntimeValidation = (property: PropertyKey) =>
      !inValueData &&
      property === 'validate' &&
      key !== 'references' &&
      typeof Object.getOwnPropertyDescriptor(record, property)?.value ===
        'function';
    const isChildValueData = (property: string) =>
      inValueData ||
      (property === 'default' &&
        (key === null || !DECLARATION_MAP_PARENT_KEYS.has(key)) &&
        (typeof record.kind === 'string' ||
          Object.hasOwn(record, 'allowed'))) ||
      (property === 'properties' &&
        (key === null || key === 'default' || key === 'element') &&
        (typeof record.type === 'string' ||
          typeof record.element === 'string' ||
          (typeof record.element === 'object' && record.element !== null)) &&
        !Array.isArray(record.properties));
    const result = Object.fromEntries(
      Object.keys(record)
        .filter((property) => !isRuntimeValidation(property))
        .sort()
        .map((property) => {
          const descriptor = Object.getOwnPropertyDescriptor(record, property);

          return [
            property,
            descriptor && Object.hasOwn(descriptor, 'value')
              ? canonicalDeclaration(
                  descriptor.value,
                  property,
                  ancestors,
                  isChildValueData(property)
                )
              : '[accessor]',
          ];
        })
    ) as Record<string, unknown>;
    const exceptionalKeys = Reflect.ownKeys(record)
      .filter((property) => {
        if (isRuntimeValidation(property)) return false;
        if (typeof property === 'symbol') return true;
        const descriptor = Object.getOwnPropertyDescriptor(record, property);

        return descriptor?.enumerable === false;
      })
      .map((property) => {
        const descriptor = Object.getOwnPropertyDescriptor(record, property);

        return {
          key: String(property),
          kind: typeof property === 'symbol' ? 'symbol' : 'non-enumerable',
          value:
            descriptor && Object.hasOwn(descriptor, 'value')
              ? canonicalDeclaration(descriptor.value, null, ancestors, true)
              : '[accessor]',
        };
      })
      .sort((left, right) =>
        `${left.kind}:${left.key}`.localeCompare(`${right.kind}:${right.key}`)
      );

    if (exceptionalKeys.length > 0) {
      result['\u0000schemaOwnKeys'] = exceptionalKeys;
    }
    const overriddenId = overriddenPropertyIds.get(record);

    if (overriddenId !== undefined) {
      result['\u0000overriddenPropertyId'] = overriddenId;
    }
    if (!inValueData && isExplicitEditorSchemaDefinition(record)) {
      result['\u0000explicitSchema'] = true;
    }

    if (
      !inValueData &&
      result.kind === 'set' &&
      Array.isArray(result.default)
    ) {
      result.default = [
        ...new Map(
          result.default.map((item) => [JSON.stringify(item), item] as const)
        ),
      ]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([, item]) => item);
    }

    return result;
  } finally {
    ancestors.delete(value);
  }
};

const SCHEMA_CONTRIBUTION_DECLARATION_KEYS = new WeakMap<object, string>();
const DEEPLY_FROZEN_DECLARATIONS = new WeakSet<object>();

export const isDeeplyFrozenDeclaration = (
  value: unknown,
  seen?: WeakSet<object>
): boolean => {
  if (value === null || typeof value !== 'object') return true;
  if (DEEPLY_FROZEN_DECLARATIONS.has(value)) return true;
  if (!Object.isFrozen(value)) return false;

  const visited = seen ?? new WeakSet<object>();

  if (visited.has(value)) return true;
  visited.add(value);

  for (const key of Reflect.ownKeys(value)) {
    const desc = Object.getOwnPropertyDescriptor(value, key);

    if (!desc) continue;
    if ('get' in desc || 'set' in desc) return false;
    if (
      desc.value !== null &&
      typeof desc.value === 'object' &&
      !isDeeplyFrozenDeclaration(desc.value, visited)
    ) {
      return false;
    }
  }

  if (!seen) DEEPLY_FROZEN_DECLARATIONS.add(value);

  return true;
};

const remapSchemaType = (type: string, renames: ReadonlyMap<string, string>) =>
  renames.get(type) ?? type;

const remapSchemaContentRule = (
  rule: SchemaContentRule,
  renames: ReadonlyMap<string, string>
): SchemaContentRule => {
  if (!rule || typeof rule !== 'object') return rule;

  switch (rule.kind) {
    case 'type': {
      return Object.freeze({
        kind: 'type' as const,
        type: remapSchemaType(rule.type, renames),
      });
    }
    case 'types': {
      return Object.freeze({
        kind: 'types' as const,
        types: Object.freeze(
          rule.types.map((type) => remapSchemaType(type, renames))
        ),
      });
    }
    case 'all':
    case 'any': {
      return Object.freeze({
        kind: rule.kind,
        rules: Object.freeze(
          rule.rules.map((child) => remapSchemaContentRule(child, renames))
        ),
      });
    }
    case 'not': {
      return Object.freeze({
        kind: 'not' as const,
        rule: remapSchemaContentRule(rule.rule, renames),
      });
    }
    case 'group':
    case 'open-blocks':
    case 'text': {
      return rule;
    }
  }

  return rule;
};

const remapSchemaContent = (
  content: SchemaContent,
  renames: ReadonlyMap<string, string>
): SchemaContent =>
  Object.freeze({
    ...content,
    allowed: remapSchemaContentRule(content.allowed, renames),
    ...(content.prefix
      ? {
          prefix: Object.freeze(
            content.prefix.map((slot) =>
              Object.freeze({
                ...slot,
                element:
                  typeof slot.element === 'string'
                    ? remapSchemaType(slot.element, renames)
                    : Object.freeze({
                        ...slot.element,
                        type: remapSchemaType(slot.element.type, renames),
                      }),
              })
            )
          ),
        }
      : {}),
    ...(content.default && content.default !== 'text'
      ? {
          default: Object.freeze({
            ...content.default,
            type: remapSchemaType(content.default.type, renames),
          }),
        }
      : {}),
  });

const remapSchemaTarget = (
  target: SchemaTarget,
  renames: ReadonlyMap<string, string>
): SchemaTarget => {
  switch (target.kind) {
    case 'type': {
      return Object.freeze({
        kind: 'type' as const,
        type: remapSchemaType(target.type, renames),
      });
    }
    case 'types': {
      return Object.freeze({
        kind: 'types' as const,
        types: Object.freeze(
          target.types.map((type) => remapSchemaType(type, renames))
        ),
      });
    }
    case 'and':
    case 'or': {
      return Object.freeze({
        kind: target.kind,
        targets: Object.freeze(
          target.targets.map((child) => remapSchemaTarget(child, renames))
        ),
      });
    }
    case 'not':
    case 'parent': {
      return Object.freeze({
        kind: target.kind,
        target: remapSchemaTarget(target.target, renames),
      });
    }
    case 'group':
    case 'root': {
      return target;
    }
  }

  return failInvariant('Unexpected schema target');
};

const remapSchemaContentRootInput = (
  input: SchemaContentRootInput,
  renames: ReadonlyMap<string, string>
): SchemaContentRootInput =>
  'allowed' in input
    ? remapSchemaContent(input, renames)
    : Object.freeze({
        ...input,
        content: remapSchemaContent(input.content, renames),
      });

type ElementOverridePatch = Readonly<{
  content?: SchemaContent;
  groups?: readonly string[];
  type?: string;
}>;

type PropertyOverridePatch = Readonly<{
  target?: SchemaTarget | null;
}>;

export const prepareEditorSchemaRecords = (
  records: readonly EditorSchemaContributionRecord[]
): readonly EditorSchemaContributionRecord[] => {
  const completeRecords = records.some(({ contribution }) =>
    isCompleteSchemaDeclaration(contribution)
  )
    ? records
    : Object.freeze([...records, createDerivedBaseSchemaRecord(records)]);
  const overrides = completeRecords.flatMap(({ contribution, pluginName }) =>
    (contribution.overrides ?? []).map((override) => ({
      pluginName,
      override,
    }))
  );

  if (overrides.length === 0) return completeRecords;

  const elementOwners = new Map<string, string>();

  for (const record of completeRecords) {
    for (const type of Object.keys(record.contribution.elements ?? {})) {
      elementOwners.set(`${record.pluginName}\u0000${type}`, type);
    }
  }

  const elementPatches = new Map<string, ElementOverridePatch>();
  const propertyPatches = new Map<string, PropertyOverridePatch>();
  const claimedFacets = new Map<string, string>();
  const claim = (key: string, pluginName: string) => {
    const known = claimedFacets.get(key);

    if (known) {
      throw new Error(
        `Schema override facet "${key}" is owned by both "${known}" and "${pluginName}".`
      );
    }
    claimedFacets.set(key, pluginName);
  };

  for (const { pluginName, override } of overrides) {
    if (override.kind === 'element') {
      const key = `${override.source}\u0000${override.element}`;

      if (!elementOwners.has(key)) {
        throw new Error(
          `Schema override from "${pluginName}" targets unknown element "${override.source}:${override.element}".`
        );
      }
      if (
        override.type !== undefined &&
        (typeof override.type !== 'string' || override.type.length === 0)
      ) {
        throw new Error(
          `Schema element type override from "${pluginName}" must be a non-empty string.`
        );
      }
      for (const facet of ['content', 'groups', 'type'] as const) {
        if (override[facet] !== undefined) {
          claim(
            `element:${override.source}:${override.element}:${facet}`,
            pluginName
          );
        }
      }
      elementPatches.set(
        key,
        Object.freeze({
          ...elementPatches.get(key),
          ...(override.content ? { content: override.content } : {}),
          ...(override.groups ? { groups: override.groups } : {}),
          ...(override.type !== undefined ? { type: override.type } : {}),
        })
      );
      continue;
    }

    const key = `${override.source}\u0000${override.id}`;

    for (const facet of ['target'] as const) {
      if (override[facet] !== undefined) {
        claim(
          `property:${override.source}:${override.id}:${facet}`,
          pluginName
        );
      }
    }
    propertyPatches.set(
      key,
      Object.freeze({
        ...propertyPatches.get(key),
        ...(override.target !== undefined ? { target: override.target } : {}),
      })
    );
  }

  const renames = new Map<string, string>();

  for (const [ownerKey, patch] of elementPatches) {
    if (patch.type === undefined) continue;
    const original = getDefined(elementOwners.get(ownerKey));
    renames.set(original, patch.type);
  }
  const finalTypes = new Map<string, string>();

  for (const [ownerKey, original] of elementOwners) {
    const finalType = renames.get(original) ?? original;
    const known = finalTypes.get(finalType);

    if (known && known !== ownerKey) {
      throw new Error(
        `Schema element type override produces duplicate final type "${finalType}".`
      );
    }
    finalTypes.set(finalType, ownerKey);
  }

  const usedPropertyPatches = new Set<string>();
  const prepared = completeRecords.map(({ contribution, pluginName }) => {
    const { overrides: _overrides, ...declaration } = contribution;
    const promotedProperties: SchemaElementProperty[] = [];
    const elements = Object.fromEntries(
      Object.entries(declaration.elements ?? {}).map(([type, element]) => {
        const patch = elementPatches.get(`${pluginName}\u0000${type}`);
        const finalType = patch?.type ?? type;
        const content = patch?.content ?? element.content;
        const propertyEntries = Object.entries(
          element.properties ?? {}
        ).flatMap(([key, descriptor]) => {
          const originalTarget = Object.freeze({
            kind: 'type' as const,
            type,
          });
          const id = getCompiledSchemaPropertyId({
            key,
            placement: 'element',
            target: originalTarget,
          });
          const patchKey = `${pluginName}\u0000${id}`;
          const propertyPatch = propertyPatches.get(patchKey);

          if (propertyPatch) usedPropertyPatches.add(patchKey);
          if (
            propertyPatch &&
            Object.hasOwn(propertyPatch, 'target') &&
            propertyPatch.target === null
          ) {
            throw new Error(
              `Schema property override "${pluginName}:${id}" cannot remove an element-property target.`
            );
          }
          const finalTarget = remapSchemaTarget(
            propertyPatch && Object.hasOwn(propertyPatch, 'target')
              ? getDefined(propertyPatch.target)
              : originalTarget,
            renames
          );
          const preparedDescriptor = Object.freeze(
            Object.create(
              Object.getPrototypeOf(descriptor),
              Object.getOwnPropertyDescriptors(descriptor)
            ) as PropertyValueDescriptor
          );

          if (propertyPatch || finalType !== type) {
            overriddenPropertyIds.set(preparedDescriptor, id);
          }
          if (finalTarget.kind === 'type' && finalTarget.type === finalType) {
            return [[key, preparedDescriptor] as const];
          }
          const promotedProperty = Object.freeze({
            copy: 'preserve' as const,
            key,
            landing: 'preserve' as const,
            placement: 'element' as const,
            role: 'content' as const,
            split: defaultSplitOf(preparedDescriptor),
            target: finalTarget,
            typeChange: 'drop' as const,
            value: preparedDescriptor,
          });

          overriddenPropertyIds.set(promotedProperty, id);
          promotedProperties.push(promotedProperty);

          return [];
        });
        const properties = element.properties
          ? Object.freeze(Object.fromEntries(propertyEntries))
          : undefined;

        return [
          finalType,
          Object.freeze({
            ...element,
            ...(properties ? { properties } : {}),
            ...(content
              ? { content: remapSchemaContent(content, renames) }
              : {}),
            ...(patch?.groups
              ? { groups: Object.freeze([...patch.groups]) }
              : {}),
            ...(element.contentRoots
              ? {
                  contentRoots: Object.freeze(
                    Object.fromEntries(
                      Object.entries(element.contentRoots).map(
                        ([slot, root]) => [
                          slot,
                          remapSchemaContentRootInput(root, renames),
                        ]
                      )
                    )
                  ),
                }
              : {}),
          }),
        ];
      })
    );
    const properties = [
      ...(declaration.properties ?? []).map((property) => {
        const id = getCompiledSchemaPropertyId(property);
        const patchKey = `${pluginName}\u0000${id}`;
        const patch = propertyPatches.get(patchKey);

        if (patch) usedPropertyPatches.add(patchKey);
        if (
          patch &&
          Object.hasOwn(patch, 'target') &&
          patch.target === null &&
          property.placement === 'element'
        ) {
          throw new Error(
            `Schema property override "${pluginName}:${id}" cannot remove an element-property target.`
          );
        }
        const target =
          patch && Object.hasOwn(patch, 'target')
            ? patch.target
            : property.target;

        const preparedProperty = {
          ...property,
          ...(target
            ? { target: remapSchemaTarget(target, renames) }
            : { target: undefined }),
        } as SchemaProperty;

        if (patch || getCompiledSchemaPropertyId(preparedProperty) !== id) {
          overriddenPropertyIds.set(preparedProperty, id);
        }

        return Object.freeze(preparedProperty);
      }),
      ...promotedProperties,
    ];

    const nextContribution = Object.freeze({
      ...declaration,
      ...(declaration.elements ? { elements: Object.freeze(elements) } : {}),
      ...(properties.length > 0
        ? { properties: Object.freeze(properties) }
        : {}),
      ...(declaration.contentRoots
        ? {
            contentRoots: Object.freeze(
              declaration.contentRoots.map((root) =>
                Object.freeze({
                  ...root,
                  content: remapSchemaContent(root.content, renames),
                  target: remapSchemaTarget(root.target, renames),
                })
              )
            ),
          }
        : {}),
      ...(declaration.root
        ? { root: remapSchemaContent(declaration.root, renames) }
        : {}),
      ...(declaration.roots
        ? {
            roots: Object.freeze(
              Object.fromEntries(
                Object.entries(declaration.roots).map(([name, root]) => [
                  name,
                  remapSchemaContent(root, renames),
                ])
              )
            ),
          }
        : {}),
    }) as EditorSchemaDeclaration;

    if (isExplicitEditorSchemaDefinition(contribution)) {
      markExplicitEditorSchemaDefinition(nextContribution);
    }

    return Object.freeze({
      contribution: nextContribution,
      pluginName,
    });
  });

  for (const key of propertyPatches.keys()) {
    if (!usedPropertyPatches.has(key)) {
      throw new Error(`Schema override targets unknown property "${key}".`);
    }
  }

  return Object.freeze(prepared);
};

const getSchemaContributionDeclarationKey = (
  contribution: EditorSchemaDeclaration
) => {
  const cacheable = isDeeplyFrozenDeclaration(contribution);

  if (cacheable) {
    const known = SCHEMA_CONTRIBUTION_DECLARATION_KEYS.get(contribution);

    if (known) return known;
  }
  const key = hashSchemaIdentityString(
    JSON.stringify(canonicalDeclaration(contribution))
  );

  if (cacheable) {
    SCHEMA_CONTRIBUTION_DECLARATION_KEYS.set(contribution, key);
  }

  return key;
};

export const getEditorSchemaDeclarationKey = (
  records: readonly EditorSchemaContributionRecord[]
) => {
  const prepared = prepareEditorSchemaRecords(records);

  assertSchemaDeclarationOwnership(prepared);
  const declarations = prepared
    .map(({ contribution, pluginName }) => ({
      contribution: getSchemaContributionDeclarationKey(contribution),
      pluginName,
    }))
    .sort(
      (left, right) =>
        left.contribution.localeCompare(right.contribution) ||
        left.pluginName.localeCompare(right.pluginName)
    );

  return `schema-declaration:${hashSchemaIdentityString(
    JSON.stringify(declarations)
  )}`;
};
