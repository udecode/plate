import {
  type CompiledPlugins,
  compilePlugins,
  compileSchema,
  type Plugin,
  schemaFacet,
} from '../core';
import { EditorSchemaValidationError } from '../core/schema';
import type { EditorSchemaContractIdentity } from '../core/schema-targets';
import { collectSchemaContributions } from '../core/validate';
import {
  type ContentCompileEnv,
  compileContentProgram,
  compileElementContracts,
} from './content';
import {
  collectContractProperties,
  type ElementMeta,
  isRecord,
  type RawPluginElementDraft,
} from './properties';
import type {
  CompiledPluginBinding,
  EditorSchemaContract,
  EditorSchemaContractEntry,
  EditorSchemaContractRoot,
} from './types';

export interface SchemaConfigInput {
  readonly id?: string;
  readonly overrides?: readonly unknown[];
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly root?: unknown;
  readonly unknown?: 'preserve' | 'reject';
  readonly version?: number;
  readonly [key: string]: unknown;
}

const STRUCTURAL_SUBBLOCK_TYPES =
  /*#__PURE__*/
  new Set([
    'column',
    'summary',
    'tableCell',
    'tableHeader',
    'tableRow',
    'td',
    'th',
    'tr',
  ]);

export function buildContractFromPlugins(
  plugins: readonly Plugin[],
  schemaConfig?: SchemaConfigInput
): {
  readonly bindings: readonly CompiledPluginBinding[];
  readonly contract: EditorSchemaContract;
  readonly plugins: CompiledPlugins;
} {
  if (schemaConfig?.root !== undefined) {
    const rawRoot = schemaConfig.root;
    const hasPrefixWithoutMin =
      isRecord(rawRoot) &&
      Array.isArray(rawRoot.prefix) &&
      rawRoot.prefix.length > 0 &&
      rawRoot.min === undefined;
    if (
      !isRecord(rawRoot) ||
      (!hasPrefixWithoutMin &&
        (typeof rawRoot.min !== 'number' ||
          !Number.isSafeInteger(rawRoot.min) ||
          rawRoot.min < 1))
    ) {
      throw new Error(
        'Editor application schema root min must be a positive integer.'
      );
    }
  }

  const compiledPlugins = compilePlugins(plugins);
  const schemaItems = compiledPlugins.getFacet(schemaFacet);
  const collected = collectSchemaContributions(
    schemaItems,
    schemaConfig && typeof schemaConfig === 'object' ? schemaConfig : undefined,
    compiledPlugins.pluginKeys,
    compiledPlugins.pluginOptions
  );
  if (collected.authoringError) {
    throw new EditorSchemaValidationError(collected.authoringError);
  }
  const compiledSchema = compileSchema(
    collected.defs,
    collected.schemaConfig,
    collected.aliases
  );
  const unknownPolicy: 'preserve' | 'reject' =
    schemaConfig?.unknown === 'reject' ? 'reject' : 'preserve';

  const effectiveSchemas = new Map<string, Record<string, unknown>>();
  const rawNodesByPlugin = new Map<string, Record<string, unknown>>();
  const mergeSchemaFor = (key: string, patch: Record<string, unknown>) => {
    const prev = effectiveSchemas.get(key) ?? {};
    const next = { ...prev, ...patch };
    if (isRecord(prev.properties) && isRecord(patch.properties)) {
      next.properties = { ...prev.properties, ...patch.properties };
    }
    effectiveSchemas.set(key, next);
  };
  for (const item of schemaItems) {
    if (item.kind === 'node') {
      const pKey = item.pluginKey ?? item.node.type;
      rawNodesByPlugin.set(
        pKey,
        item.node as unknown as Record<string, unknown>
      );
    } else if (item.kind === 'mark') {
      mergeSchemaFor(item.key, { mark: { key: item.key, ...item.schema } });
    } else if (item.kind === 'property') {
      mergeSchemaFor(item.pluginKey ?? item.key, {
        properties: {
          [item.key]: {
            ...item.property,
            key: item.key,
            placement: item.placement ?? 'element',
          },
        },
      });
    } else if (item.kind === 'raw') {
      const pKey = item.pluginKey ?? '<schema>';
      let raw: Record<string, unknown> | null = null;
      if (typeof item.schema === 'function') {
        try {
          const opts = compiledPlugins.pluginOptions.get(pKey) ?? {};
          const res = (
            item.schema as (ctx: Record<string, unknown>) => unknown
          )({
            initialState: isRecord(opts.initialState) ? opts.initialState : {},
            name: pKey,
            options: opts,
            plugins: {
              blockContent: () => ({ allowed: { kind: 'openBlocks' } }),
              inlineContent: () => ({ allowed: { kind: 'inline' } }),
              options: (k: string) => compiledPlugins.pluginOptions.get(k),
              targetType: (k: string) =>
                compiledPlugins.pluginKeys.has(k)
                  ? (collected.aliases.get(k) ?? k)
                  : undefined,
            },
            targetElementTypes: Array.isArray(opts.targetPlugins)
              ? opts.targetPlugins.map((p: unknown) =>
                  typeof p === 'string'
                    ? p
                    : isRecord(p) && typeof p.key === 'string'
                      ? (collected.aliases.get(p.key) ?? p.key)
                      : ''
                )
              : [],
          });
          raw = isRecord(res) ? res : null;
        } catch {
          raw = null;
        }
      } else if (isRecord(item.schema)) {
        raw = item.schema;
      }
      if (raw) mergeSchemaFor(pKey, raw);
    }
  }

  const elementDrafts: RawPluginElementDraft[] = [];
  const declaredTypes = new Set<string>();
  const pluginElementType = new Map<string, string>();
  let hasParagraph = false;

  const pluginOrder = new Set<string>([
    ...compiledPlugins.pluginOrder,
    ...effectiveSchemas.keys(),
    ...rawNodesByPlugin.keys(),
  ]);
  for (const pluginKey of pluginOrder) {
    const effSchema = effectiveSchemas.get(pluginKey);
    const rawElement =
      effSchema && isRecord(effSchema.element) ? effSchema.element : null;
    const rawNode = rawNodesByPlugin.get(pluginKey) ?? null;
    const declare = (
      type: string,
      element: Record<string, unknown> | null,
      node: Record<string, unknown> | null
    ) => {
      if (declaredTypes.has(type)) return;
      if (type === 'paragraph') hasParagraph = true;
      declaredTypes.add(type);
      if (!pluginElementType.has(pluginKey)) {
        pluginElementType.set(pluginKey, type);
      }
      elementDrafts.push({
        pluginName: pluginKey,
        rawElement: element,
        rawNode: node,
        type,
      });
    };
    if (rawElement || rawNode) {
      declare(
        typeof rawElement?.type === 'string'
          ? rawElement.type
          : typeof rawNode?.type === 'string'
            ? rawNode.type
            : pluginKey,
        rawElement,
        rawNode
      );
    }
    if (isRecord(effSchema?.elements)) {
      for (const [type, element] of Object.entries(effSchema.elements)) {
        if (isRecord(element)) declare(type, element, null);
      }
    }
  }

  if (!hasParagraph) {
    declaredTypes.add('paragraph');
    pluginElementType.set('paragraph', 'paragraph');
    elementDrafts.push({
      pluginName: 'paragraph',
      rawElement: {
        content: {
          allowed: {
            kind: 'any',
            rules: [
              { kind: 'text' },
              { group: 'inline', kind: 'group', open: true },
            ],
          },
          default: 'text',
          min: 1,
        },
        type: 'paragraph',
      },
      rawNode: null,
      type: 'paragraph',
    });
  }

  const allElementTypes: string[] = [];
  const blockElementTypes: string[] = [];
  const groupsAccumulator = new Map<string, Set<string>>();
  const elementMetaMap = new Map<string, ElementMeta>();

  for (const draft of elementDrafts) {
    const rawEl = draft.rawElement;
    const { rawNode } = draft;
    const rawVoid = rawEl?.void ?? rawNode?.void;
    const isVoid = rawVoid === true || typeof rawVoid === 'string';
    const isInline =
      rawEl?.inline === true ||
      rawNode?.inline === true ||
      rawVoid === 'inline' ||
      rawVoid === 'markable-inline';
    const voidKind: 'block' | 'inline' | null = isVoid
      ? isInline
        ? 'inline'
        : 'block'
      : null;

    const isStructuralSubblock =
      rawEl?.blockContent !== true &&
      rawNode?.blockContent !== true &&
      STRUCTURAL_SUBBLOCK_TYPES.has(draft.type);
    const isBlockContent =
      !isInline &&
      !isStructuralSubblock &&
      rawEl?.blockContent !== false &&
      rawNode?.blockContent !== false;
    const groupSet = new Set<string>();
    if (isInline) groupSet.add('inline');
    else if (isBlockContent) groupSet.add('block');
    if (Array.isArray(rawEl?.groups)) {
      for (const g of rawEl.groups) {
        if (typeof g === 'string' && g.length > 0) groupSet.add(g);
      }
    }
    if (typeof rawNode?.group === 'string' && rawNode.group.length > 0) {
      for (const group of rawNode.group.split(/\s+/)) {
        if (group) groupSet.add(group);
      }
    }
    const groups = [...groupSet].sort();
    for (const g of groups) {
      const set = groupsAccumulator.get(g) ?? new Set<string>();
      set.add(draft.type);
      groupsAccumulator.set(g, set);
    }

    allElementTypes.push(draft.type);
    if (isBlockContent) blockElementTypes.push(draft.type);
    elementMetaMap.set(draft.type, {
      groups,
      inline: isInline,
      isVoid,
      voidKind,
    });
  }

  allElementTypes.sort();
  blockElementTypes.sort();

  const groupsMap = new Map<string, readonly string[]>();
  const contractGroups: Array<EditorSchemaContractEntry<readonly string[]>> =
    [];
  for (const groupKey of [...groupsAccumulator.keys()].sort()) {
    const types = [...(groupsAccumulator.get(groupKey) ?? [])].sort();
    groupsMap.set(groupKey, types);
    contractGroups.push({ key: groupKey, value: types });
  }

  const compileEnv: ContentCompileEnv = {
    allElementTypes,
    blockElementTypes,
    groupsMap,
    unknownPolicy,
  };

  const applicationName =
    typeof schemaConfig?.id === 'string' && schemaConfig.id.length > 0
      ? schemaConfig.id
      : 'editor';
  const {
    elementMaterializedIds,
    elementPropertyIds,
    pluginPropertyKey,
    propertiesById,
  } = collectContractProperties({
    applicationOwner: `schema:application:${applicationName}`,
    applicationProperties:
      schemaConfig && isRecord(schemaConfig.properties)
        ? schemaConfig.properties
        : undefined,
    effectiveSchemas,
    elementDrafts,
    elementMetaMap,
    pluginOrder,
  });

  const { byType, textAllowedByParentType } = compileElementContracts({
    compileEnv,
    compiledSchema,
    elementDrafts,
    elementMaterializedIds,
    elementMetaMap,
    elementPropertyIds,
    propertiesById,
  });

  const defaultRootBlock = blockElementTypes.includes('paragraph')
    ? 'paragraph'
    : blockElementTypes[0];
  const primaryRoot: EditorSchemaContractRoot =
    schemaConfig && isRecord(schemaConfig.root)
      ? {
          content: compileContentProgram(schemaConfig.root, compileEnv),
          name: null,
        }
      : {
          content: {
            allowedElementTypes: blockElementTypes,
            allowsText: false,
            allowsUnknownElements: unknownPolicy === 'preserve',
            defaultPlan: defaultRootBlock
              ? { kind: 'element', type: defaultRootBlock }
              : null,
            max: null,
            min: 1,
          },
          name: null,
        };

  const namedRootsMap = new Map<string, EditorSchemaContractRoot>();
  for (const pluginKey of pluginOrder) {
    const effSchema = effectiveSchemas.get(pluginKey);
    if (!effSchema || !isRecord(effSchema.roots)) continue;
    for (const [rootName, rawRootContent] of Object.entries(effSchema.roots)) {
      namedRootsMap.set(rootName, {
        content: compileContentProgram(rawRootContent, compileEnv),
        name: rootName,
      });
    }
  }
  const roots: EditorSchemaContractRoot[] = [
    primaryRoot,
    ...[...namedRootsMap.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, rootEntry]) => rootEntry),
  ];

  const bindings: CompiledPluginBinding[] = [];
  const seenBindingNames = new Set<string>();
  for (const name of compiledPlugins.pluginOrder) {
    if (seenBindingNames.has(name)) continue;
    seenBindingNames.add(name);
    const type = pluginElementType.get(name);
    const key = pluginPropertyKey.get(name);
    if (type !== undefined || key !== undefined) {
      bindings.push(
        Object.freeze({
          ...(key !== undefined ? { key } : {}),
          name,
          ...(type !== undefined ? { type } : {}),
        })
      );
    }
  }
  if (
    !seenBindingNames.has('paragraph') &&
    pluginElementType.has('paragraph')
  ) {
    bindings.push(Object.freeze({ name: 'paragraph', type: 'paragraph' }));
  }

  const schemaIdentity = compiledSchema.identity();
  const { fingerprint } = schemaIdentity;
  const identity: EditorSchemaContractIdentity =
    typeof schemaConfig?.id === 'string' &&
    schemaConfig.id.length > 0 &&
    typeof schemaConfig.version === 'number'
      ? {
          fingerprint,
          id: schemaConfig.id,
          kind: 'named',
          version: schemaConfig.version,
        }
      : {
          ...(schemaIdentity.elements
            ? { elements: schemaIdentity.elements }
            : {}),
          fingerprint,
          id: 'default',
          kind: 'derived',
          version: 1,
        };

  const contract: EditorSchemaContract = {
    elements: { byType, groups: contractGroups },
    fingerprint: fingerprint ?? '',
    formatVersion: 1,
    identity,
    primaryRoot,
    properties: { byId: propertiesById, textAllowedByParentType },
    roots,
    storageRevision: 4,
    unknown: unknownPolicy,
    version: 1,
  };

  return {
    bindings: Object.freeze(bindings),
    contract,
    plugins: compiledPlugins,
  };
}
