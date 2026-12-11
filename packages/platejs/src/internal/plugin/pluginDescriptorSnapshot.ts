import { isRuntimePlugin } from '../../facade';
import type { AnyBasePlugin, BasePluginInput } from '../../lib';
import { failInvariant } from '../failInvariant';
import {
  isLazyApiSafePlugin,
  markLazyApiSafePlugin,
  brandPluginDescriptor,
  freezePluginDataSnapshot,
  getPluginSchemaFamily,
  isImmutablePluginData,
  isNominalPluginDescriptor,
  isOpaquePluginSlotKey,
} from '../utils/mergePlugins';
import type { CompiledPlateModel } from './compilePlateModel';
import { getRenderOnlyStaticBaseDescriptor } from './pluginResolutionCache.internal';
import { snapshotPluginState } from './pluginStore';

type PluginDescriptorSnapshotContext = Readonly<{
  name: string;
  path: readonly PropertyKey[];
}>;

const appendPluginDescriptorPath = (
  context: PluginDescriptorSnapshotContext,
  key: PropertyKey
): PluginDescriptorSnapshotContext => ({
  name: context.name,
  path: [...context.path, key],
});

const formatPluginDescriptorPath = (path: readonly PropertyKey[]) =>
  path.reduce<string>((output, key) => {
    if (typeof key === 'number') return `${output}[${key}]`;
    if (typeof key === 'symbol') return `${output}[${String(key)}]`;

    return output ? `${output}.${key}` : key;
  }, '');

const createPluginDescriptorAccessorError = (
  context: PluginDescriptorSnapshotContext
) =>
  new Error(
    `Plate plugin "${
      context.name
    }" descriptor path "${formatPluginDescriptorPath(
      context.path
    )}" must be data-only. Accessor properties are not supported.`
  );

const opaqueNativeResourceFields = new Set<PropertyKey>([
  'contributions',
  'corrections',
  'effectTypes',
  'stateFields',
]);

const isOpaquePluginDescriptorResource = (
  context: PluginDescriptorSnapshotContext
) => {
  const { path } = context;
  const key = path.at(-1);
  const parent = path.at(-2);

  if (
    typeof key === 'number' &&
    (parent === 'dependencies' || parent === 'conflicts')
  ) {
    return true;
  }

  if (
    key === 'component' &&
    (path.length === 1 || path.at(-3) === 'override')
  ) {
    return true;
  }

  if (
    parent === 'slots' &&
    isOpaquePluginSlotKey(key ?? failInvariant('Expected value to be defined'))
  ) {
    return true;
  }
  if (parent === 'mark' && key === 'leafComponent') return true;
  if (
    typeof key === 'number' &&
    path.length === 2 &&
    opaqueNativeResourceFields.has(
      parent ?? failInvariant('Expected value to be defined')
    )
  ) {
    return true;
  }

  return false;
};

const snapshotPluginDescriptorValue = (
  value: unknown,
  snapshots: WeakMap<object, unknown>,
  context: PluginDescriptorSnapshotContext,
  publishedPlugins?: ReadonlyMap<string, AnyBasePlugin>
): unknown => {
  if (!value || typeof value !== 'object') return value;
  if (isRuntimePlugin(value) && !isNominalPluginDescriptor(value)) {
    return value;
  }
  if (isOpaquePluginDescriptorResource(context)) return value;
  if (isImmutablePluginData(value)) return value;
  if (isNominalPluginDescriptor(value)) {
    const published = publishedPlugins?.get(value.name);

    if (
      published &&
      getPluginSchemaFamily(value) === getPluginSchemaFamily(published)
    ) {
      return published;
    }
  }

  const existing = snapshots.get(value);

  if (existing !== undefined) return existing;
  if (Array.isArray(value)) {
    const isFrozen = Object.isFrozen(value);
    const snapshot: unknown[] = [];
    let inert = true;
    let unchanged = isFrozen;

    snapshots.set(value, snapshot);
    for (let index = 0; index < value.length; index++) {
      const rawChild = value[index];
      const child =
        !rawChild ||
        typeof rawChild !== 'object' ||
        isImmutablePluginData(rawChild)
          ? rawChild
          : snapshotPluginDescriptorValue(
              rawChild,
              snapshots,
              appendPluginDescriptorPath(context, index),
              publishedPlugins
            );

      snapshot.push(child);
      if (unchanged && child !== rawChild) unchanged = false;
      if (inert && !isImmutablePluginData(child)) inert = false;
    }

    if (unchanged && inert) {
      snapshots.set(value, value);

      return freezePluginDataSnapshot(value, true);
    }

    return freezePluginDataSnapshot(snapshot, inert);
  }

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) return value;

  const isPluginDescriptor = isNominalPluginDescriptor(value);
  const ownerContext = isPluginDescriptor
    ? { name: value.name, path: [] }
    : context;
  const isFrozen = !isPluginDescriptor && Object.isFrozen(value);
  const snapshot: Record<PropertyKey, unknown> = Object.create(prototype);
  let inert = !isPluginDescriptor;
  let unchanged = isFrozen;

  snapshots.set(value, snapshot);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor) continue;
    if (!Object.hasOwn(descriptor, 'value')) {
      throw createPluginDescriptorAccessorError(
        appendPluginDescriptorPath(ownerContext, key)
      );
    }

    const rawChild = descriptor.value;
    const child =
      isPluginDescriptor && key === 'initialState'
        ? snapshotPluginState(rawChild)
        : !rawChild ||
            typeof rawChild !== 'object' ||
            isImmutablePluginData(rawChild)
          ? rawChild
          : snapshotPluginDescriptorValue(
              rawChild,
              snapshots,
              appendPluginDescriptorPath(ownerContext, key),
              publishedPlugins
            );

    if (unchanged && child !== descriptor.value) unchanged = false;
    if (inert && !isImmutablePluginData(child)) inert = false;

    if (descriptor.enumerable && key !== '__proto__') {
      snapshot[key] = child;
    } else {
      Object.defineProperty(snapshot, key, {
        enumerable: descriptor.enumerable,
        value: child,
      });
    }
  }

  if (unchanged && inert) {
    snapshots.set(value, value);

    return freezePluginDataSnapshot(value, true);
  }

  if (isPluginDescriptor) {
    const branded = brandPluginDescriptor(Object.freeze(snapshot), value);

    if (isLazyApiSafePlugin(value)) {
      markLazyApiSafePlugin(branded);
    }

    return branded;
  }

  return freezePluginDataSnapshot(snapshot, inert);
};

/** Capture the immutable descriptor graph used by every Plate projection. */
export type PlatePluginSourceGroups = Readonly<{
  baseCore?: readonly BasePluginInput[];
  user?: readonly BasePluginInput[];
}>;

export type NormalizedPlatePluginSourceGroups = Readonly<{
  baseCore: readonly AnyBasePlugin[];
  user: readonly AnyBasePlugin[];
}>;

export type PlatePluginSourceInput =
  | PlatePluginSourceGroups
  | readonly BasePluginInput[];

const isPlatePluginSourceList = (
  sources: PlatePluginSourceInput
): sources is readonly BasePluginInput[] => Array.isArray(sources);

const asAnyBasePlugin = (plugin: BasePluginInput): AnyBasePlugin => {
  if (!isNominalPluginDescriptor(plugin)) {
    throw new Error(
      `Plate plugin source "${
        (plugin as { name: string }).name
      }" must be created by a Plate plugin builder.`
    );
  }

  return plugin as unknown as AnyBasePlugin;
};

const normalizePlatePluginSourceList = (
  plugins: readonly BasePluginInput[] | undefined
) => (plugins ?? []).map(asAnyBasePlugin);

export const normalizePlatePluginSources = (
  sources: PlatePluginSourceInput
): NormalizedPlatePluginSourceGroups => {
  if (isPlatePluginSourceList(sources)) {
    return {
      baseCore: [],
      user: normalizePlatePluginSourceList(sources),
    };
  }

  return {
    baseCore: normalizePlatePluginSourceList(sources.baseCore),
    user: normalizePlatePluginSourceList(sources.user),
  };
};

export const getPluginDependencies = (
  plugin: AnyBasePlugin
): readonly unknown[] => {
  const value = plugin.dependencies;

  return Array.isArray(value) ? value : [];
};

export const snapshotPlatePluginSources = (
  sources: PlatePluginSourceGroups
): NormalizedPlatePluginSourceGroups => {
  const normalized = normalizePlatePluginSources(sources);
  const snapshots = new WeakMap<object, unknown>();
  const trySnapshotRenderOnlyFrozenPlugin = (
    plugin: AnyBasePlugin,
    snapshotFn: (item: AnyBasePlugin) => AnyBasePlugin
  ): AnyBasePlugin | undefined => {
    const baseDescriptor = getRenderOnlyStaticBaseDescriptor(plugin);

    if (!baseDescriptor) return undefined;
    const baseSnapshot = snapshotFn(baseDescriptor);
    const pluginKeys = Reflect.ownKeys(plugin);
    const baseKeys = Reflect.ownKeys(baseSnapshot);

    if (pluginKeys.length !== baseKeys.length) return undefined;

    const prototype = Object.getPrototypeOf(plugin);

    if (prototype !== Object.prototype && prototype !== null) return undefined;

    const built: Record<PropertyKey, unknown> = Object.create(prototype);

    for (const key of pluginKeys) {
      const descriptor = Object.getOwnPropertyDescriptor(plugin, key);

      if (!descriptor) continue;
      if (!Object.hasOwn(descriptor, 'value')) {
        throw createPluginDescriptorAccessorError({
          name: plugin.name,
          path: [key],
        });
      }

      const rawValue = descriptor.value;
      let nextValue: unknown;

      if (key === 'configure' || key === 'extend' || key === 'component') {
        nextValue = rawValue;
      } else if (
        Object.hasOwn(baseDescriptor, key) &&
        Object.is(rawValue, Reflect.get(baseDescriptor, key))
      ) {
        const baseDesc = Object.getOwnPropertyDescriptor(baseSnapshot, key);

        if (!baseDesc || !Object.hasOwn(baseDesc, 'value')) return undefined;
        nextValue = baseDesc.value;
      } else {
        return undefined;
      }

      if (descriptor.enumerable && key !== '__proto__') {
        built[key] = nextValue;
      } else {
        Object.defineProperty(built, key, {
          enumerable: descriptor.enumerable,
          value: nextValue,
        });
      }
    }

    const branded = brandPluginDescriptor(
      Object.freeze(built),
      plugin
    ) as unknown as AnyBasePlugin;

    if (isLazyApiSafePlugin(plugin) || isLazyApiSafePlugin(baseDescriptor)) {
      markLazyApiSafePlugin(branded);
    }

    return branded;
  };
  const snapshot = (plugin: AnyBasePlugin): AnyBasePlugin => {
    if (Object.isFrozen(plugin)) {
      const cached = SNAPSHOT_FROZEN_PLUGIN_CACHE.get(plugin);

      if (cached) return cached;
      const fastBuilt = trySnapshotRenderOnlyFrozenPlugin(plugin, snapshot);
      const built =
        fastBuilt ??
        (snapshotPluginDescriptorValue(
          plugin,
          new WeakMap(),
          { name: plugin.name, path: [] },
          undefined
        ) as AnyBasePlugin);

      SNAPSHOT_FROZEN_PLUGIN_CACHE.set(plugin, built);

      return built;
    }

    return snapshotPluginDescriptorValue(
      plugin,
      snapshots,
      { name: plugin.name, path: [] },
      undefined
    ) as AnyBasePlugin;
  };

  return Object.freeze({
    baseCore: Object.freeze(normalized.baseCore.map(snapshot)),
    user: Object.freeze(normalized.user.map(snapshot)),
  });
};

export const collectPlatePluginSourceCandidates = (
  sourceInput: PlatePluginSourceInput
): readonly AnyBasePlugin[] => {
  const sources = normalizePlatePluginSources(sourceInput);
  const candidates: AnyBasePlugin[] = [];
  const visited = new WeakSet<object>();
  const queue: unknown[] = [...sources.baseCore, ...sources.user];

  for (const candidate of queue) {
    if (!candidate || typeof candidate !== 'object' || visited.has(candidate)) {
      continue;
    }
    visited.add(candidate);
    if (!isNominalPluginDescriptor(candidate)) continue;

    const plugin = candidate as AnyBasePlugin;

    candidates.push(plugin);
    queue.push(...getPluginDependencies(plugin));
  }

  return Object.freeze(candidates);
};

const SNAPSHOT_FROZEN_PLUGIN_CACHE = new WeakMap<
  AnyBasePlugin,
  AnyBasePlugin
>();

export const isSnapshotOfPluginDescriptor = (
  candidate: AnyBasePlugin,
  original: AnyBasePlugin
): boolean =>
  candidate === original ||
  SNAPSHOT_FROZEN_PLUGIN_CACHE.get(original) === candidate;

const publishPlatePluginDescriptors = (
  pluginList: readonly AnyBasePlugin[],
  model: CompiledPlateModel
): readonly AnyBasePlugin[] => {
  const publishedByName = new Map<string, AnyBasePlugin>();

  for (const plugin of pluginList) {
    const published = brandPluginDescriptor({} as AnyBasePlugin, plugin);

    if (isLazyApiSafePlugin(plugin)) {
      markLazyApiSafePlugin(published);
    }
    publishedByName.set(plugin.name, published);
  }

  const resolveTopologyReferences = (
    pluginName: string,
    key: 'conflicts' | 'dependencies',
    rawValue: unknown
  ) => {
    const references = Array.isArray(rawValue) ? rawValue : [];

    return Object.freeze(
      references.flatMap<AnyBasePlugin['dependencies'][number]>(
        (reference: unknown) => {
          if (
            isRuntimePlugin(reference) &&
            !isNominalPluginDescriptor(reference)
          ) {
            return [reference];
          }
          if (!isNominalPluginDescriptor(reference)) return [];
          const installed = publishedByName.get(reference.name);

          if (installed) return [installed];
          if (key === 'conflicts') return [reference];
          throw new Error(
            `Plate plugin "${pluginName}" lost installed dependency "${reference.name}" during publication.`
          );
        }
      )
    );
  };

  const assignPublishedProperty = (
    target: AnyBasePlugin,
    key: PropertyKey,
    enumerable: boolean | undefined,
    value: unknown
  ) => {
    if (enumerable && key !== '__proto__') {
      (target as unknown as Record<PropertyKey, unknown>)[key] = value;
    } else {
      Object.defineProperty(target, key, { enumerable, value });
    }
  };

  pluginList.forEach((plugin) => {
    const snapshots = new WeakMap<object, unknown>();
    const published =
      publishedByName.get(plugin.name) ??
      failInvariant('Expected value to be defined');

    for (const key of Reflect.ownKeys(plugin)) {
      const descriptor = Object.getOwnPropertyDescriptor(plugin, key);

      if (!descriptor) continue;
      if (!Object.hasOwn(descriptor, 'value')) {
        throw createPluginDescriptorAccessorError({
          name: plugin.name,
          path: [key],
        });
      }

      let value: unknown;

      if (key === 'dependencies' || key === 'conflicts') {
        value = resolveTopologyReferences(plugin.name, key, descriptor.value);
      } else if (key === 'initialState') {
        value = snapshotPluginState(descriptor.value);
      } else if (key === 'inject') {
        const rawInject = descriptor.value;
        const inject = (
          !rawInject ||
          typeof rawInject !== 'object' ||
          isImmutablePluginData(rawInject)
            ? rawInject
            : snapshotPluginDescriptorValue(
                rawInject,
                snapshots,
                { name: plugin.name, path: [key] },
                publishedByName
              )
        ) as AnyBasePlugin['inject'];
        const propertyKey = model.byName[plugin.name]?.propertyKey;

        value =
          propertyKey &&
          inject.nodeProps &&
          inject.nodeProps.nodeKey === undefined
            ? Object.freeze({
                ...inject,
                nodeProps: Object.freeze({
                  ...inject.nodeProps,
                  nodeKey: propertyKey,
                }),
              })
            : inject;
      } else {
        const rawValue = descriptor.value;

        value =
          !rawValue ||
          typeof rawValue !== 'object' ||
          isImmutablePluginData(rawValue)
            ? rawValue
            : snapshotPluginDescriptorValue(
                rawValue,
                snapshots,
                { name: plugin.name, path: [key] },
                publishedByName
              );
      }

      assignPublishedProperty(published, key, descriptor.enumerable, value);
    }

    Object.freeze(published);
  });

  const publishedPluginList = pluginList.map(
    (plugin) =>
      publishedByName.get(plugin.name) ??
      failInvariant('Expected value to be defined')
  );

  return Object.freeze(publishedPluginList);
};

export const resolvePublishedPluginList = (
  pluginList: readonly AnyBasePlugin[],
  publishedModel: CompiledPlateModel,
  existingPublishedPluginList?: readonly AnyBasePlugin[]
): readonly AnyBasePlugin[] =>
  existingPublishedPluginList ??
  publishPlatePluginDescriptors(pluginList, publishedModel);

export const publishDeltaPlatePluginDescriptors = (
  pluginList: readonly AnyBasePlugin[],
  model: CompiledPlateModel,
  basePublishedList: ReadonlyArray<AnyBasePlugin | null>,
  initialChangedIndices: readonly number[]
): Readonly<{
  pluginList: readonly AnyBasePlugin[];
  plugins: Readonly<Record<string, AnyBasePlugin>>;
}> => {
  const changedSet = new Set<number>(initialChangedIndices);
  const changedNames = new Set<string>();

  for (const index of initialChangedIndices) {
    changedNames.add(pluginList[index].name);
  }
  for (let i = 0; i < pluginList.length; i += 1) {
    if (!basePublishedList[i] && !changedSet.has(i)) {
      changedSet.add(i);
      changedNames.add(pluginList[i].name);
    }
  }
  let expanded = true;

  while (expanded) {
    expanded = false;
    for (let i = 0; i < pluginList.length; i += 1) {
      if (changedSet.has(i)) continue;
      const plugin = pluginList[i];
      const refsChanged =
        plugin.dependencies.some((ref) => changedNames.has(ref.name)) ||
        plugin.conflicts.some((ref) => changedNames.has(ref.name));

      if (refsChanged) {
        changedSet.add(i);
        changedNames.add(plugin.name);
        expanded = true;
      }
    }
  }

  const changedIndices = [...changedSet];
  const publishedByName = new Map<string, AnyBasePlugin>();
  const nextList = new Array<AnyBasePlugin>(pluginList.length);

  for (let i = 0; i < pluginList.length; i += 1) {
    const plugin = pluginList[i];
    const reused = !changedSet.has(i) ? basePublishedList[i] : null;

    if (reused) {
      publishedByName.set(plugin.name, reused);
      nextList[i] = reused;
    } else {
      const published = brandPluginDescriptor({} as AnyBasePlugin, plugin);

      if (isLazyApiSafePlugin(plugin)) {
        markLazyApiSafePlugin(published);
      }
      publishedByName.set(plugin.name, published);
      nextList[i] = published;
    }
  }

  for (const index of changedIndices) {
    const plugin = pluginList[index];
    const snapshots = new WeakMap<object, unknown>();
    const published = nextList[index];

    for (const key of Reflect.ownKeys(plugin)) {
      const descriptor = Object.getOwnPropertyDescriptor(plugin, key);

      if (!descriptor) continue;
      if (!Object.hasOwn(descriptor, 'value')) {
        throw createPluginDescriptorAccessorError({
          name: plugin.name,
          path: [key],
        });
      }

      let value: unknown;

      if (key === 'dependencies' || key === 'conflicts') {
        const references = Array.isArray(descriptor.value)
          ? descriptor.value
          : [];

        value = Object.freeze(
          references.flatMap<AnyBasePlugin['dependencies'][number]>(
            (reference: unknown) => {
              if (
                isRuntimePlugin(reference) &&
                !isNominalPluginDescriptor(reference)
              ) {
                return [reference];
              }
              if (!isNominalPluginDescriptor(reference)) return [];
              const installed = publishedByName.get(reference.name);

              if (installed) return [installed];
              if (key === 'conflicts') return [reference];
              throw new Error(
                `Plate plugin "${plugin.name}" lost installed dependency "${reference.name}" during publication.`
              );
            }
          )
        );
      } else if (key === 'initialState') {
        value = snapshotPluginState(descriptor.value);
      } else if (key === 'inject') {
        const rawInject = descriptor.value;
        const inject = (
          !rawInject ||
          typeof rawInject !== 'object' ||
          isImmutablePluginData(rawInject)
            ? rawInject
            : snapshotPluginDescriptorValue(
                rawInject,
                snapshots,
                { name: plugin.name, path: [key] },
                publishedByName
              )
        ) as AnyBasePlugin['inject'];
        const propertyKey = model.byName[plugin.name]?.propertyKey;

        value =
          propertyKey &&
          inject.nodeProps &&
          inject.nodeProps.nodeKey === undefined
            ? Object.freeze({
                ...inject,
                nodeProps: Object.freeze({
                  ...inject.nodeProps,
                  nodeKey: propertyKey,
                }),
              })
            : inject;
      } else {
        const rawValue = descriptor.value;

        value =
          !rawValue ||
          typeof rawValue !== 'object' ||
          isImmutablePluginData(rawValue)
            ? rawValue
            : snapshotPluginDescriptorValue(
                rawValue,
                snapshots,
                { name: plugin.name, path: [key] },
                publishedByName
              );
      }

      if (descriptor.enumerable && key !== '__proto__') {
        (published as unknown as Record<PropertyKey, unknown>)[key] = value;
      } else {
        Object.defineProperty(published, key, {
          enumerable: descriptor.enumerable,
          value,
        });
      }
    }

    Object.freeze(published);
  }

  const pluginsMap: Record<string, AnyBasePlugin> = Object.create(null);

  for (const p of nextList) {
    pluginsMap[p.name] = p;
  }

  return {
    pluginList: Object.freeze(nextList),
    plugins: Object.freeze(pluginsMap),
  };
};
