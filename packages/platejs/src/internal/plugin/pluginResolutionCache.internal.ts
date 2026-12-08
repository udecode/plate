import type { RuntimePluginReference } from '../../facade';
import type { Editor } from '../../lib/editor';
import { assertNoPrepareDocument } from '../../lib/plugin/assertNoPrepareDocument.internal';
import type { AnyBasePlugin } from '../../lib/plugin/BasePlugin';
import {
  getPluginDescriptorMetadata,
  getPluginSourceReferences,
  isNominalPluginDescriptor,
  isStaticPluginStage,
  setPluginDescriptorMetadata,
} from '../utils/mergePlugins';
import type { ResolvedPluginConfiguration } from './resolvePlugin';

export type CachedResolvedPluginResult = Readonly<{
  configurations: readonly ResolvedPluginConfiguration[];
  plugin: AnyBasePlugin;
}>;

export const STATIC_RESOLVED_PLUGIN_CACHE = new WeakMap<
  object,
  CachedResolvedPluginResult
>();

export const STATIC_PREFIX_PLUGIN_CACHE = new WeakMap<
  object,
  Readonly<{
    plugin: AnyBasePlugin;
    stageCount: number;
  }>
>();

export const RENDER_ONLY_CONFIG_KEYS = new Set<PropertyKey>([
  'component',
  'decorate',
  'render',
  'shortcuts',
  'slots',
]);

const RENDER_ONLY_BASE_PLUGIN = new WeakMap<object, AnyBasePlugin>();
const STATIC_RESOLVED_PLUGINS = new WeakSet<AnyBasePlugin>();

export const markStaticResolvedPlugin = (plugin: AnyBasePlugin) => {
  STATIC_RESOLVED_PLUGINS.add(plugin);
};

export const isStaticResolvedPlugin = (plugin: AnyBasePlugin): boolean =>
  STATIC_RESOLVED_PLUGINS.has(plugin);

export const isStaticPluginDescriptor = (
  descriptor: AnyBasePlugin
): boolean => {
  if (!Object.isFrozen(descriptor) || !isNominalPluginDescriptor(descriptor)) {
    return false;
  }
  const metadata = getPluginDescriptorMetadata(descriptor);

  return (
    metadata.stages.every(isStaticPluginStage) &&
    metadata.configurationLayers.every((layer) => layer.kind !== 'context')
  );
};

export const getRenderOnlyBasePlugin = (
  plugin: AnyBasePlugin
): AnyBasePlugin | undefined => RENDER_ONLY_BASE_PLUGIN.get(plugin);

export type PublishedBaseDescriptorEntry = Readonly<{
  enumerable: boolean | undefined;
  isRenderKey: boolean;
  isTopologyKey: boolean;
  key: PropertyKey;
  value: unknown;
}>;

const PUBLISHED_BASE_DESCRIPTOR_ENTRIES = new WeakMap<
  AnyBasePlugin,
  readonly PublishedBaseDescriptorEntry[]
>();

export const getPublishedBaseDescriptorEntries = (
  basePublished: AnyBasePlugin,
  renderOnlySnapshotKeys: ReadonlySet<PropertyKey>
): readonly PublishedBaseDescriptorEntry[] => {
  let entries = PUBLISHED_BASE_DESCRIPTOR_ENTRIES.get(basePublished);

  if (entries) return entries;

  const keys = Reflect.ownKeys(basePublished);
  const built: PublishedBaseDescriptorEntry[] = [];

  for (const key of keys) {
    const desc = Object.getOwnPropertyDescriptor(basePublished, key);

    if (!desc) continue;
    built.push({
      enumerable: desc.enumerable,
      isRenderKey: renderOnlySnapshotKeys.has(key),
      isTopologyKey: key === 'dependencies' || key === 'conflicts',
      key,
      value: desc.value,
    });
  }
  entries = built;
  PUBLISHED_BASE_DESCRIPTOR_ENTRIES.set(basePublished, entries);

  return entries;
};

export const markRenderOnlyBasePlugin = (
  plugin: AnyBasePlugin,
  base: AnyBasePlugin
): void => {
  if (plugin !== base) {
    RENDER_ONLY_BASE_PLUGIN.set(plugin, base);
  }
};

const isObjectRecord = (
  value: unknown
): value is Record<PropertyKey, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasMatchingBaseDescriptor = (
  descriptor: AnyBasePlugin,
  baseDescriptor: AnyBasePlugin
) => {
  const descriptorMeta = getPluginDescriptorMetadata(descriptor);
  const baseMeta = getPluginDescriptorMetadata(baseDescriptor);

  return (
    baseDescriptor !== descriptor &&
    baseDescriptor.name === descriptor.name &&
    isStaticPluginDescriptor(baseDescriptor) &&
    baseMeta.configurationLayers.length === 0 &&
    baseMeta.stages.length === descriptorMeta.stages.length &&
    baseMeta.stages.every(
      (stage, index) => stage === descriptorMeta.stages[index]
    ) &&
    descriptorMeta.configurationLayers.length > 0 &&
    baseDescriptor.dependencies.length === descriptor.dependencies.length &&
    baseDescriptor.dependencies.every(
      (dep, index) => dep === descriptor.dependencies[index]
    ) &&
    baseDescriptor.conflicts.length === descriptor.conflicts.length &&
    baseDescriptor.conflicts.every(
      (conflict, index) => conflict === descriptor.conflicts[index]
    ) &&
    descriptorMeta.configurationLayers.every(
      (layer) =>
        layer.kind === 'object' &&
        isObjectRecord(layer.value) &&
        Reflect.ownKeys(layer.value).every((key) =>
          RENDER_ONLY_CONFIG_KEYS.has(key)
        )
    )
  );
};

export const getRenderOnlyStaticBaseDescriptor = (
  descriptor: AnyBasePlugin
): AnyBasePlugin | undefined => {
  const descriptorMeta = getPluginDescriptorMetadata(descriptor);
  const baseDescriptor = descriptorMeta.baseDescriptor as
    | AnyBasePlugin
    | undefined;

  if (
    !baseDescriptor ||
    !hasMatchingBaseDescriptor(descriptor, baseDescriptor)
  ) {
    return undefined;
  }

  return baseDescriptor;
};

export const tryResolveRenderOnlyConfiguredPlugin = <P extends AnyBasePlugin>(
  editor: Editor,
  descriptor: P,
  resolveBase: (
    editor: Editor,
    base: AnyBasePlugin
  ) => CachedResolvedPluginResult,
  reapply: <Q extends AnyBasePlugin>(
    editor: Editor,
    plugin: Q,
    configurations: readonly ResolvedPluginConfiguration[]
  ) => Q,
  assertConfiguredInputRules: (value: unknown) => void
): Readonly<{
  configurations: readonly ResolvedPluginConfiguration[];
  plugin: P;
}> | null => {
  const descriptorMeta = getPluginDescriptorMetadata(descriptor);
  const baseDescriptor = descriptorMeta.baseDescriptor as
    | AnyBasePlugin
    | undefined;

  if (
    !baseDescriptor ||
    !hasMatchingBaseDescriptor(descriptor, baseDescriptor)
  ) {
    return null;
  }

  const baseResolved = resolveBase(editor, baseDescriptor);

  if (!STATIC_RESOLVED_PLUGIN_CACHE.has(baseDescriptor)) {
    return null;
  }

  const configurations: ResolvedPluginConfiguration[] = [];

  for (const layer of descriptorMeta.configurationLayers) {
    const { value } = layer;

    if (!isObjectRecord(value)) {
      throw new Error(
        `Plate plugin "${descriptor.name}" configuration must resolve to an object.`
      );
    }
    assertNoPrepareDocument(value);
    if (Object.hasOwn(value, 'inputRules')) {
      assertConfiguredInputRules(value.inputRules);
    }
    configurations.push({ ...value });
  }

  const configured = reapply(editor, baseResolved.plugin as P, configurations);
  const configuredMeta = getPluginDescriptorMetadata(configured);

  setPluginDescriptorMetadata(configured, {
    ...configuredMeta,
    sourceReferences: Object.freeze([
      ...descriptorMeta.sourceReferences,
      baseResolved.plugin,
    ]),
  });
  markRenderOnlyBasePlugin(configured, baseResolved.plugin);
  markStaticResolvedPlugin(configured);
  const result = Object.freeze({
    configurations: Object.freeze(configurations),
    plugin: configured,
  });

  STATIC_RESOLVED_PLUGIN_CACHE.set(descriptor, result);

  return result;
};

export const collectRenderOnlyDescriptorAliases = (
  pluginList: readonly AnyBasePlugin[],
  dynamicIndices: readonly number[]
): ReadonlyMap<RuntimePluginReference, RuntimePluginReference> | undefined => {
  const dynamicSet =
    dynamicIndices.length > 0 ? new Set(dynamicIndices) : undefined;
  let aliases: Map<RuntimePluginReference, RuntimePluginReference> | undefined;

  for (let i = 0; i < pluginList.length; i += 1) {
    if (dynamicSet?.has(i)) continue;
    const plugin = pluginList[i];
    const renderBase = getRenderOnlyBasePlugin(plugin);

    if (!renderBase || plugin.on !== renderBase.on) continue;
    aliases ??= new Map();
    const target: RuntimePluginReference = renderBase;
    const baseRefs = new Set<RuntimePluginReference>(
      getPluginSourceReferences(renderBase)
    );

    aliases.set(plugin, target);
    for (const ref of getPluginSourceReferences(plugin)) {
      if (ref !== target && !baseRefs.has(ref)) {
        aliases.set(ref, target);
      }
    }
  }

  return aliases;
};
