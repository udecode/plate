import { readFileSync } from 'node:fs';

import type { EditorSchemaContract } from './compiler';
import { resolveHelperImportSpecifier } from './generate-bundle';
import {
  type CompiledApplicationProperty,
  type ContractProperty,
  type ElementBinding,
  type MaterializedProperties,
  needsJsonMaterialization,
} from './render-types';
import { NativeTypeScriptSession } from './typescript';

const propertyTypes = () =>
  readFileSync(
    new URL(
      import.meta.url.endsWith('.ts')
        ? './compiler/property-types.ts'
        : './compiler/property-types.d.ts',
      import.meta.url
    ),
    'utf-8'
  );

export type MaterializationRequest = Readonly<{
  applicationName: string;
  applicationProperties: readonly CompiledApplicationProperty[];
  bindings: readonly ElementBinding[];
  configPath?: string | null;
  entryPath: string;
  owners: readonly string[];
  pluginExportName: string;
  schema: EditorSchemaContract;
  schemaExportName?: string;
}>;

type MaterializationGroup = Readonly<{
  aliasName: string;
  properties: ReadonlyArray<
    Readonly<{
      key: string;
      propertyId: string;
    }>
  >;
  source: string;
}>;

const propertyIdentityKey = (property: ContractProperty) =>
  `${property.owner}\0${property.placement}\0${
    typeof property.key === 'string'
      ? `k:${property.key}`
      : `p:${property.key.prefix}`
  }`;

export const materializePropertyGroups = async (
  requests: readonly MaterializationRequest[],
  cwd: string,
  existingSession?: NativeTypeScriptSession
): Promise<readonly MaterializedProperties[]> => {
  const grouped = requests.map(
    ({
      applicationName,
      applicationProperties,
      bindings,
      configPath,
      entryPath,
      owners,
      pluginExportName,
      schema,
      schemaExportName,
    }) => {
      const bindingByType = new Map(
        bindings.map((binding, index) => [binding.type, { binding, index }])
      );
      const applicationPropertyById = new Map(
        applicationProperties.map((property) => [property.id, property])
      );
      const ownerIndexByName = new Map(
        owners.map((owner, index) => [owner, index])
      );
      const elementTypeIndex = new Map(
        schema.elements.byType.map((element, index) => [element.type, index])
      );
      const firstIdByIdentity = new Map<string, string>();
      const collidingIdentities = new Set<string>();

      for (const property of schema.properties.byId) {
        const identityKey = propertyIdentityKey(property);
        const firstId = firstIdByIdentity.get(identityKey);

        if (firstId === undefined) {
          firstIdByIdentity.set(identityKey, property.id);
        } else if (firstId !== property.id) {
          collidingIdentities.add(identityKey);
        }
      }
      let firstElementTypeByPropertyId: Map<string, string> | undefined;
      let firstTextParentByPropertyId: Map<string, string> | undefined;

      if (collidingIdentities.size > 0) {
        firstElementTypeByPropertyId = new Map();
        for (const element of schema.elements.byType) {
          for (const propertyId of element.propertyIds) {
            if (!firstElementTypeByPropertyId.has(propertyId)) {
              firstElementTypeByPropertyId.set(propertyId, element.type);
            }
          }
        }
        firstTextParentByPropertyId = new Map();
        for (const [parentType, propertyIds] of schema.properties
          .textAllowedByParentType) {
          for (const propertyId of propertyIds) {
            if (!firstTextParentByPropertyId.has(propertyId)) {
              firstTextParentByPropertyId.set(propertyId, parentType);
            }
          }
        }
      }

      const applicationOwner = `schema:application:${applicationName}`;
      const groupMap = new Map<
        string,
        {
          aliasName: string;
          properties: Array<{ key: string; propertyId: string }>;
          source: string;
        }
      >();

      schema.properties.byId.forEach((property) => {
        if (!needsJsonMaterialization(property.descriptor)) {
          return;
        }
        if (property.owner === applicationOwner && schemaExportName) {
          const match = applicationPropertyById.get(property.id);

          if (!match) return;
          const group = groupMap.get('application') ?? {
            aliasName: '__PlateApplication',
            properties: [],
            source: '__PlateProperties["application"]',
          };

          group.properties.push({
            key: match.localId,
            propertyId: property.id,
          });
          groupMap.set('application', group);
          return;
        }
        const isPrefix = typeof property.key !== 'string';
        const lookupKey =
          typeof property.key === 'string' ? property.key : property.key.prefix;
        const hasIdentityCollision = collidingIdentities.has(
          propertyIdentityKey(property)
        );
        const ownerIndex = ownerIndexByName.get(property.owner) ?? -1;
        let groupKey: string;
        let aliasName: string;
        let source: string;

        if (property.placement === 'element') {
          const elementType = hasIdentityCollision
            ? firstElementTypeByPropertyId?.get(property.id)
            : undefined;

          if (isPrefix) {
            if (elementType !== undefined) {
              const typeIndex = elementTypeIndex.get(elementType) ?? 0;

              groupKey = `elementPrefix:${elementType}`;
              aliasName = `__PlateElementPrefix${typeIndex}`;
              source = `__PlateElementPrefixes<${JSON.stringify(elementType)}>`;
            } else {
              groupKey = `ownerPrefix:${property.owner}`;
              aliasName = `__PlateOwnerPrefix${ownerIndex}`;
              source = `__PlateOwnerPrefixes<${JSON.stringify(property.owner)}>`;
            }
          } else {
            const bindingEntry =
              elementType !== undefined
                ? bindingByType.get(elementType)
                : undefined;

            if (bindingEntry) {
              groupKey = `element:${bindingEntry.binding.name}`;
              aliasName = `__PlateElement${bindingEntry.index}`;
              source = `__PlateProperties["elements"][${JSON.stringify(bindingEntry.binding.name)}]`;
            } else {
              groupKey = `owner:${property.owner}`;
              aliasName = `__PlateOwner${ownerIndex}`;
              source = `__PlateOwnerProperties<${JSON.stringify(property.owner)}>`;
            }
          }
        } else {
          const parentType = hasIdentityCollision
            ? firstTextParentByPropertyId?.get(property.id)
            : undefined;

          if (isPrefix) {
            if (parentType !== undefined) {
              const typeIndex = elementTypeIndex.get(parentType) ?? 0;

              groupKey = `textPrefixParent:${parentType}`;
              aliasName = `__PlateTextPrefixParent${typeIndex}`;
              source = `__PlateTextPrefixesByParent<${JSON.stringify(parentType)}>`;
            } else {
              groupKey = `textOwnerPrefix:${property.owner}`;
              aliasName = `__PlateTextOwnerPrefix${ownerIndex}`;
              source = `__PlateTextOwnerPrefixes<${JSON.stringify(property.owner)}>`;
            }
          } else if (parentType !== undefined) {
            const typeIndex = elementTypeIndex.get(parentType) ?? 0;

            groupKey = `textParent:${parentType}`;
            aliasName = `__PlateTextParent${typeIndex}`;
            source = `__PlateTextByParent<${JSON.stringify(parentType)}>`;
          } else {
            groupKey = `textOwner:${property.owner}`;
            aliasName = `__PlateTextOwner${ownerIndex}`;
            source = `__PlateTextOwnerProperties<${JSON.stringify(property.owner)}>`;
          }
        }
        const group = groupMap.get(groupKey) ?? {
          aliasName,
          properties: [],
          source,
        };

        group.properties.push({ key: lookupKey, propertyId: property.id });
        groupMap.set(groupKey, group);
      });
      const groups: MaterializationGroup[] = [...groupMap.values()];

      return {
        configPath,
        entryPath,
        groups,
        pluginExportName,
        schemaExportName,
      };
    }
  );
  const activeIndices = grouped.flatMap(({ groups }, index) =>
    groups.length > 0 ? [index] : []
  );

  if (activeIndices.length === 0) {
    return grouped.map(() =>
      Object.freeze({ byPropertyId: Object.freeze({}) })
    );
  }

  const session = existingSession ?? new NativeTypeScriptSession(cwd);
  const ownsSession = !existingSession;
  let prepared: ReadonlyArray<
    Readonly<{
      configPath?: string | null;
      groups: readonly MaterializationGroup[];
      helper: string;
      helperPath: string;
      nativeAliases: ReadonlyArray<
        Readonly<{
          name: string;
          position: number;
          propertyNames: readonly string[];
        }>
      >;
    }>
  >;

  try {
    prepared = activeIndices.map((requestIndex) => {
      const {
        configPath,
        entryPath,
        groups,
        pluginExportName,
        schemaExportName,
      } = grouped[requestIndex];
      const helperPath = session.helperPath(entryPath);
      const entryImport = resolveHelperImportSpecifier(helperPath, entryPath);
      const aliases = groups
        .map(({ aliasName, source }) => `type ${aliasName} = ${source};`)
        .join('\n');
      const schemaAlias = schemaExportName
        ? `type __PlateSchema = (typeof EditorModule)[${JSON.stringify(schemaExportName)}];`
        : undefined;
      const propertiesAlias = schemaExportName
        ? 'type __PlateProperties = EditorPropertyTypes<__PlatePlugins, __PlateSchema>;'
        : 'type __PlateProperties = EditorPropertyTypes<__PlatePlugins>;';
      const aliasSource = [
        `type __PlatePlugins = (typeof EditorModule)[${JSON.stringify(pluginExportName)}];`,
        ...(schemaAlias ? [schemaAlias] : []),
        propertiesAlias,
        'type __PlateOwnerProperties<N extends string> = N extends keyof __PlateProperties["owners"] ? __PlateProperties["owners"][N] : Readonly<Record<never, never>>;',
        'type __PlateOwnerPrefixes<N extends string> = N extends keyof __PlateProperties["ownerPrefixes"] ? __PlateProperties["ownerPrefixes"][N] : Readonly<Record<never, never>>;',
        'type __PlateElementPrefixes<T extends string> = T extends keyof __PlateProperties["elementPrefixes"] ? __PlateProperties["elementPrefixes"][T] : Readonly<Record<never, never>>;',
        'type __PlateTextOwnerProperties<N extends string> = N extends keyof __PlateProperties["textOwners"] ? __PlateProperties["textOwners"][N] : Readonly<Record<never, never>>;',
        'type __PlateTextOwnerPrefixes<N extends string> = N extends keyof __PlateProperties["textOwnerPrefixes"] ? __PlateProperties["textOwnerPrefixes"][N] : Readonly<Record<never, never>>;',
        'type __PlateTextByParent<T extends string> = T extends keyof __PlateProperties["textByParent"] ? __PlateProperties["textByParent"][T] : Readonly<Record<never, never>>;',
        'type __PlateTextPrefixesByParent<T extends string> = T extends keyof __PlateProperties["textPrefixesByParent"] ? __PlateProperties["textPrefixesByParent"][T] : Readonly<Record<never, never>>;',
        aliases,
      ].join('\n');
      const helper = `import type * as EditorModule from ${JSON.stringify(entryImport)};\n${propertyTypes()}\n${aliasSource}\n`;
      const nativeAliases = groups.map(({ aliasName, properties }) => ({
        name: aliasName,
        position: helper.indexOf(`type ${aliasName} =`) + 5,
        propertyNames: properties.map(({ key }) => key),
      }));

      return {
        configPath,
        groups,
        helper,
        helperPath,
        nativeAliases,
      };
    });
  } catch (error) {
    if (ownsSession) await session.close();
    throw error;
  }

  try {
    const materialized = await session.materialize(
      prepared.map(({ configPath, helper, helperPath, nativeAliases }) => ({
        aliases: nativeAliases,
        ...(configPath === undefined ? {} : { configPath }),
        path: helperPath,
        source: helper,
      }))
    );
    const activeByIndex = new Map<number, MaterializedProperties>(
      materialized.map(({ properties }, index) => {
        const request = prepared[index];

        return [
          activeIndices[index],
          Object.freeze({
            byPropertyId: Object.freeze(
              Object.fromEntries(
                request.groups.flatMap((group) =>
                  group.properties.flatMap(({ key, propertyId }) => {
                    const resolved = properties[group.aliasName]?.[key];

                    return resolved ? ([[propertyId, resolved]] as const) : [];
                  })
                )
              )
            ),
          }),
        ] as const;
      })
    );

    return grouped.map(
      (_, index) =>
        activeByIndex.get(index) ??
        Object.freeze({ byPropertyId: Object.freeze({}) })
    );
  } finally {
    if (ownsSession) await session.close();
  }
};
