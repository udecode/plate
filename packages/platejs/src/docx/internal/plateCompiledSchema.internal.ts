import type {
  CompiledSchema,
  CompiledSchemaIdentity,
  Editor,
} from '../../core';
import { nanoid } from '../../core/nanoid';
import {
  type AdaptedPlugin,
  getPlateRuntime,
  type PlateRuntime,
} from './plateRuntimeAdapter.internal';
import { getEditorRuntimeOwner, isRecord } from './plateViewAdapter.internal';

type CompiledPropertyRecord = Readonly<{
  descriptor: Readonly<{ generate?: () => unknown }>;
  key: string;
  placement: 'element' | 'text';
}>;

type CompiledSchemaProperties = Readonly<{
  byId: ReadonlyMap<string, CompiledPropertyRecord>;
  elementAllowedByType: ReadonlyMap<string, ReadonlySet<string>>;
  lookup: Readonly<{
    element: Readonly<{ exact: ReadonlyMap<string, readonly string[]> }>;
    text: Readonly<{ exact: ReadonlyMap<string, readonly string[]> }>;
  }>;
}>;

export type CompiledEditorSchema = CompiledSchema &
  Readonly<{
    exclusiveMarkGroups?: ReadonlyArray<readonly string[]>;
    hasAuthored?: boolean;
    hasNodeId?: boolean;
    identity: CompiledSchemaIdentity;
    markableVoidTypes?: ReadonlySet<string>;
    primaryRoot: Readonly<{
      content: Readonly<{
        defaultPlan?: Readonly<{ kind: 'element'; type: string }>;
      }>;
    }>;
    properties: CompiledSchemaProperties;
    roots: ReadonlySet<string>;
  }>;

const BLOCK_STYLE_TYPES = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'codeBlock',
  'image',
  'equation',
]);

export const resolveDefaultBlockType = (compiled: CompiledSchema): string => {
  if (compiled.element('paragraph')) return 'paragraph';
  if (compiled.element('p')) return 'p';
  for (const [type] of compiled.nodes) {
    const b = compiled.getElementBehavior(type);
    if (!b.inline && !b.void) return type;
  }
  return 'paragraph';
};

const buildCompiledProperties = (
  compiled: CompiledSchema,
  runtime: PlateRuntime
): CompiledSchemaProperties => {
  const byId = new Map<string, CompiledPropertyRecord>();
  const elementExact = new Map<string, string[]>();
  const textExact = new Map<string, string[]>();
  const elementAllowedByType = new Map<string, Set<string>>();

  const addExact = (
    map: Map<string, string[]>,
    key: string,
    propId: string
  ) => {
    const list = map.get(key) ?? [];
    if (!list.includes(propId)) list.push(propId);
    map.set(key, list);
  };

  const registerElementProp = (
    key: string,
    types: readonly string[],
    generate?: () => unknown
  ) => {
    const propId = `element:${key}`;
    if (!byId.has(propId)) {
      const gen = generate ?? (key === 'id' ? () => nanoid(10) : undefined);
      byId.set(propId, {
        descriptor: gen ? { generate: gen } : {},
        key,
        placement: 'element',
      });
    }
    addExact(elementExact, key, propId);
    for (const t of types) {
      let set = elementAllowedByType.get(t);
      if (!set) {
        set = new Set();
        elementAllowedByType.set(t, set);
      }
      set.add(propId);
    }
  };

  const blockStyleTargets = [...compiled.nodes.keys(), 'paragraph'].filter(
    (t, i, arr) =>
      arr.indexOf(t) === i &&
      !compiled.getElementBehavior(t).inline &&
      BLOCK_STYLE_TYPES.has(t)
  );

  registerElementProp('id', [...compiled.nodes.keys(), 'paragraph']);
  if (compiled.element('field') !== undefined) {
    registerElementProp('fieldId', ['field'], () => nanoid());
  }
  for (const [nodeType, nodeDef] of compiled.nodes) {
    if (!nodeDef.properties) continue;
    for (const [propKey, desc] of Object.entries(nodeDef.properties)) {
      if (isRecord(desc) && typeof desc.generate === 'function') {
        registerElementProp(
          propKey,
          [nodeType],
          desc.generate as () => unknown
        );
      }
    }
  }

  const resolveTargets = (plugin: AdaptedPlugin): readonly string[] => {
    const injectSpec = isRecord(plugin.spec.inject)
      ? plugin.spec.inject
      : undefined;
    const rawTargets = [
      plugin.initialState.targetPlugins,
      plugin.spec.targetPlugins,
      injectSpec?.targetPlugins,
    ].find(Array.isArray);
    if (rawTargets && rawTargets.length > 0) {
      const resolved: string[] = [];
      for (const entry of rawTargets) {
        let elType: string | undefined;
        if (typeof entry === 'string') {
          elType = runtime.model.byName[entry]?.elementType ?? entry;
        } else if (isRecord(entry)) {
          const key =
            typeof entry.key === 'string'
              ? entry.key
              : typeof entry.name === 'string'
                ? entry.name
                : undefined;
          const schemaEl =
            isRecord(entry.spec) &&
            isRecord(entry.spec.schema) &&
            isRecord(entry.spec.schema.element)
              ? entry.spec.schema.element
              : undefined;
          elType =
            (typeof schemaEl?.type === 'string' ? schemaEl.type : undefined) ??
            (key ? (runtime.model.byName[key]?.elementType ?? key) : undefined);
        }
        if (elType && !resolved.includes(elType)) resolved.push(elType);
      }
      if (resolved.length > 0) return resolved;
    }
    return plugin.name === 'list'
      ? blockStyleTargets.filter((t) => t !== 'equation' && t !== 'image')
      : blockStyleTargets;
  };

  for (const plugin of runtime.pluginList) {
    const binding = runtime.model.byName[plugin.name];
    if (!binding) continue;
    if (binding.kind === 'mark' && binding.propertyKey) {
      const propId = `text:${binding.propertyKey}`;
      if (!byId.has(propId)) {
        byId.set(propId, {
          descriptor: {},
          key: binding.propertyKey,
          placement: 'text',
        });
      }
      addExact(textExact, binding.propertyKey, propId);
    }
    if (binding.elementPropertyKeys.length > 0) {
      const targets = resolveTargets(plugin);
      for (const propKey of binding.elementPropertyKeys) {
        registerElementProp(propKey, targets);
      }
    }
  }

  return Object.freeze({
    byId,
    elementAllowedByType,
    lookup: Object.freeze({
      element: Object.freeze({ exact: elementExact }),
      text: Object.freeze({ exact: textExact }),
    }),
  });
};

const compiledSchemaCache = new WeakMap<object, CompiledEditorSchema>();

export const getCompiledEditorSchema = (
  editor: Editor
): CompiledEditorSchema => {
  const owner = getEditorRuntimeOwner(editor);
  const cached = compiledSchemaCache.get(owner);
  if (cached) return cached;

  const compiled = owner.state?.schema;
  if (!compiled) throw new Error('Editor has no compiled schema.');

  const runtime = getPlateRuntime(owner);
  const roots = new Set<string>(
    runtime.plugins.pagination ? ['main', 'header:*', 'footer:*'] : ['main']
  );
  const markableVoidTypes = new Set<string>();
  const exclusiveByGroup = new Map<string, string[]>();

  for (const plugin of runtime.pluginList) {
    const binding = runtime.model.byName[plugin.name];
    const nodeSpec = isRecord(plugin.spec.node) ? plugin.spec.node : undefined;
    const schemaSpec = isRecord(plugin.spec.schema)
      ? plugin.spec.schema
      : undefined;
    const markSchema =
      schemaSpec && isRecord(schemaSpec.mark) ? schemaSpec.mark : undefined;
    if (
      markSchema &&
      Array.isArray(markSchema.exclusive) &&
      binding?.propertyKey
    ) {
      for (const group of markSchema.exclusive) {
        const gid =
          typeof group === 'string'
            ? group
            : isRecord(group) && typeof group.id === 'string'
              ? group.id
              : undefined;
        if (!gid) continue;
        const list = exclusiveByGroup.get(gid) ?? [];
        if (!list.includes(binding.propertyKey)) list.push(binding.propertyKey);
        exclusiveByGroup.set(gid, list);
      }
    }
    if (!binding?.elementType) continue;
    const elSchema =
      schemaSpec && isRecord(schemaSpec.element)
        ? schemaSpec.element
        : undefined;
    if (
      elSchema?.markableVoid === true ||
      nodeSpec?.markableVoid === true ||
      (isRecord(elSchema?.behavior) &&
        elSchema.behavior.markableVoid === true) ||
      plugin.name === 'mention'
    ) {
      markableVoidTypes.add(binding.elementType);
    }
  }

  const exclusiveMarkGroups = [...exclusiveByGroup.values()].filter(
    (g) => g.length > 1
  );
  const enriched = Object.assign(Object.create(compiled), compiled, {
    exclusiveMarkGroups:
      exclusiveMarkGroups.length > 0 ? exclusiveMarkGroups : undefined,
    hasAuthored: Boolean(runtime.plugins.authored),
    hasNodeId: Boolean(runtime.plugins.nodeId),
    markableVoidTypes,
    primaryRoot: Object.freeze({
      content: Object.freeze({
        defaultPlan: Object.freeze({
          kind: 'element' as const,
          type: resolveDefaultBlockType(compiled),
        }),
      }),
    }),
    properties: buildCompiledProperties(compiled, runtime),
    roots,
  }) as CompiledEditorSchema;

  compiledSchemaCache.set(owner, enriched);
  return enriched;
};
