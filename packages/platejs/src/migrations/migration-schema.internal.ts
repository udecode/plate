import {
  type CompiledPlugins,
  compilePlugins,
  compileSchema,
  computeSchemaFingerprint,
  type Plugin,
  type SchemaIdentity,
  schemaFacet,
} from '../core';
import { defineBuiltinPlugin } from '../core/plugin';
import { EMPTY_COMPILED_PLUGINS } from '../core/plugin-core';
import { collectSchemaContributions } from '../core/validate';
import { isPlainRecord } from './migration-envelope.internal';
import { createFitDocument } from './migration-schema-fit.internal';
import {
  flattenMigrationPlugins,
  getPluginRefKey,
} from './migration-schema-parse.internal';
import { registerMigrationPlugins } from './migration-schema-register.internal';
import type {
  CompiledMigrationProperty,
  CompiledMigrationSchema,
  MigrationSchemaConfig,
  MigrationSchemaIndex,
  TextPropertyLookup,
} from './migration-schema-types.internal';
import {
  createAssertDocument,
  createLandTextPropertiesAt,
  createSchemaQueries,
  createVerifyCompatiblePersistedLoad,
} from './migration-schema-validate.internal';

export {
  deriveDocumentValue,
  fingerprintEditorDocumentValue,
  isTextSelection,
  readDocumentRootChildren,
  type Value,
} from './migration-envelope.internal';
export type {
  CompiledMigrationProperty,
  CompiledMigrationSchema,
  CompiledModelBinding,
  MigrationSchemaConfig,
} from './migration-schema-types.internal';
export {
  computeDocumentChange,
  mapDetachedSelectionThroughChange,
  type StructuralDocumentChange,
} from './migration-selection-map.internal';

const collectPluginElementTypes = (
  plugins: readonly unknown[] | undefined
): string[] => {
  const seenKeys = new Set<string>();
  const elementTypes: string[] = [];

  const visit = (item: unknown): void => {
    if (!item) return;
    if (Array.isArray(item)) {
      for (const child of item) visit(child);

      return;
    }
    if (typeof item !== 'object') return;
    const rec = item as Record<string, unknown>;
    const handle =
      rec.handle && typeof rec.handle === 'object'
        ? (rec.handle as Record<string, unknown>)
        : rec;
    const spec =
      handle.spec && typeof handle.spec === 'object'
        ? (handle.spec as Record<string, unknown>)
        : handle;
    const key = typeof spec.key === 'string' ? spec.key : '';

    if (key.length > 0) {
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
    }
    if (Array.isArray(spec.dependencies)) {
      for (const dep of spec.dependencies) visit(dep);
    }
    const rawElement =
      isPlainRecord(spec.schema) && isPlainRecord(spec.schema.element)
        ? spec.schema.element
        : null;
    const rawNode = isPlainRecord(spec.node) ? spec.node : null;

    if (!rawNode && !rawElement) return;
    const elType =
      typeof rawElement?.type === 'string' && rawElement.type.length > 0
        ? rawElement.type
        : typeof rawNode?.type === 'string' && rawNode.type.length > 0
          ? rawNode.type
          : key;

    if (elType.length > 0) elementTypes.push(elType);
  };

  visit(plugins);

  return elementTypes;
};

export const computeMigrationSchemaFingerprint = (options: {
  readonly compiledPlugins?: CompiledPlugins;
  readonly elementTypes?: readonly string[];
  readonly plugins?: readonly unknown[];
  readonly schemaConfig?: Readonly<{
    fingerprint?: string;
    id?: string;
    root?: unknown;
    unknown?: 'preserve' | 'reject';
    version?: number;
  }>;
}): string => {
  const { compiledPlugins, elementTypes, plugins, schemaConfig } = options;

  if (plugins && plugins.length > 0) {
    try {
      const compiled =
        compiledPlugins ?? compilePlugins(plugins as readonly Plugin[]);
      const collected = collectSchemaContributions(
        compiled.getFacet(schemaFacet),
        schemaConfig,
        compiled.pluginKeys,
        compiled.pluginOptions
      );
      const fp = compileSchema(
        collected.defs,
        collected.schemaConfig,
        collected.aliases
      ).identity().fingerprint;

      if (fp !== undefined) return fp;
    } catch {
      // Fall back to lightweight element-type fingerprint for non-plugin inputs.
    }
  }

  return computeSchemaFingerprint(
    elementTypes ?? collectPluginElementTypes(plugins),
    schemaConfig
  );
};

const parseElementTypeOverrides = (
  schemaConfig?: MigrationSchemaConfig
): Map<string, string> => {
  const map = new Map<string, string>();

  if (!Array.isArray(schemaConfig?.overrides)) return map;

  for (const rawOverride of schemaConfig.overrides) {
    if (!isPlainRecord(rawOverride) || rawOverride.kind !== 'override') {
      continue;
    }
    const args = Array.isArray(rawOverride.args) ? rawOverride.args : [];
    const targetKey = getPluginRefKey(args[0]);
    const elPatch =
      isPlainRecord(args[1]) && isPlainRecord(args[1].element)
        ? args[1].element
        : null;

    if (
      targetKey &&
      typeof elPatch?.type === 'string' &&
      elPatch.type.length > 0
    ) {
      map.set(targetKey, elPatch.type);
    }
  }

  return map;
};

const buildTextPropertyLookup = (
  textProperties: readonly CompiledMigrationProperty[]
): TextPropertyLookup => {
  const exact = new Map<string, CompiledMigrationProperty[]>();
  const prefixes: Array<{ prefix: string; propertyIds: string[] }> = [];

  for (const prop of textProperties) {
    if (typeof prop.key === 'string') {
      const list = exact.get(prop.key) ?? [];

      list.push(prop);
      exact.set(prop.key, list);
    } else {
      const { prefix } = prop.key;
      const existing = prefixes.find((entry) => entry.prefix === prefix);

      if (existing) existing.propertyIds.push(prop.id);
      else prefixes.push({ prefix, propertyIds: [prop.id] });
    }
  }

  return { exact, prefixes };
};

const DEFAULT_SHORTHAND_PLUGIN_KEYS =
  'paragraph heading blockquote codeBlock link horizontalRule callout columnGroup column date details detailsSummary footnote footnoteDefinition image video audio file mediaEmbed mention table tableRow tableCell toc equation inlineEquation script indent list textAlign lineHeight color backgroundColor fontFamily fontSize bold italic underline strikethrough code highlight kbd'.split(
    ' '
  );

let defaultShorthandPlugins: readonly Plugin[] | undefined;

export const getDefaultShorthandPlugins = (): readonly Plugin[] =>
  (defaultShorthandPlugins ??= DEFAULT_SHORTHAND_PLUGIN_KEYS.map((key) =>
    defineBuiltinPlugin({ build: () => [], key })
  ));

export const compileMigrationSchema = (
  plugins: readonly unknown[] | undefined,
  schemaConfig?: MigrationSchemaConfig
): CompiledMigrationSchema => {
  const unknownPolicy: 'preserve' | 'reject' =
    schemaConfig?.unknown === 'reject' ? 'reject' : 'preserve';
  const compiledPlugins =
    plugins && plugins.length > 0
      ? compilePlugins(plugins as readonly Plugin[])
      : EMPTY_COMPILED_PLUGINS;
  const hasAuthored = compiledPlugins.pluginKeys.has('authored');
  const flattened = flattenMigrationPlugins(compiledPlugins, plugins);
  const overrides = parseElementTypeOverrides(schemaConfig);
  const registered = registerMigrationPlugins(
    flattened,
    overrides,
    schemaConfig
  );
  const elementTypeList = [...registered.elements.keys()];
  const textPropertyLookup = buildTextPropertyLookup(registered.textProperties);

  const identityConfig = schemaConfig
    ? {
        ...(schemaConfig.fingerprint !== undefined
          ? { fingerprint: schemaConfig.fingerprint }
          : {}),
        ...(schemaConfig.id !== undefined ? { id: schemaConfig.id } : {}),
        ...(schemaConfig.root !== undefined ? { root: schemaConfig.root } : {}),
        ...(schemaConfig.unknown !== undefined
          ? { unknown: schemaConfig.unknown }
          : {}),
        ...(schemaConfig.version !== undefined
          ? { version: schemaConfig.version }
          : {}),
      }
    : undefined;

  const computedFingerprint =
    schemaConfig?.fingerprint ??
    computeMigrationSchemaFingerprint({
      compiledPlugins,
      elementTypes: elementTypeList,
      plugins,
      schemaConfig: identityConfig,
    });

  const schemaIdentity: SchemaIdentity =
    schemaConfig?.id && typeof schemaConfig.version === 'number'
      ? Object.freeze({
          fingerprint: computedFingerprint,
          id: schemaConfig.id,
          kind: 'named' as const,
          version: schemaConfig.version,
        })
      : Object.freeze({
          fingerprint: computedFingerprint,
          kind: 'derived' as const,
        });

  const index: MigrationSchemaIndex = {
    elementProperties: registered.elementProperties,
    elements: registered.elements,
    recordSets: registered.recordSets,
    schemaConfig,
    schemaIdentity,
    textProperties: registered.textProperties,
    unknownPolicy,
  };

  const queries = createSchemaQueries(index);
  const assertDocument = createAssertDocument(index, queries.queryProperty);
  const fitDocumentInternal = createFitDocument(index, queries, assertDocument);

  return {
    assertDocument,
    element: (type) => registered.elements.get(type),
    fitDocument: (doc, opts) => fitDocumentInternal(doc, opts).document,
    fitDocumentAndMapPositions: (doc, opts) => fitDocumentInternal(doc, opts),
    fitDocumentWithReport: (doc, opts) => {
      const res = fitDocumentInternal(doc, opts);

      return { document: res.document, repairs: res.repairs };
    },
    getVocabulary: () => ({ elements: elementTypeList }),
    hasAuthored,
    identity: () => schemaIdentity,
    isInline: queries.isInline,
    isOpaqueUnknownElement: queries.isOpaqueUnknownElement,
    isVoid: queries.isVoid,
    landTextPropertiesAt: createLandTextPropertiesAt(
      index,
      queries.queryProperty
    ),
    modelBindings: registered.modelBindings,
    property: queries.propertyFn,
    textPropertyLookup,
    unknownPolicy,
    verifyCompatiblePersistedLoad:
      createVerifyCompatiblePersistedLoad(assertDocument),
  };
};
