import { isRuntimePlugin } from '../../facade';
import type { AnyBasePlugin, BasePluginInput } from '../../lib';
import { failInvariant } from '../failInvariant';
import {
  brandPluginDescriptor,
  freezePluginDataSnapshot,
  getPluginSchemaFamily,
  isImmutablePluginData,
  isNominalPluginDescriptor,
  isOpaquePluginSlotKey,
} from '../utils/mergePlugins';
import type { CompiledPlateModel } from './compilePlateModel';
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

  return isPluginDescriptor
    ? brandPluginDescriptor(Object.freeze(snapshot), value)
    : freezePluginDataSnapshot(snapshot, inert);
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

type PluginSourceTrieNode = {
  children?: WeakMap<object, PluginSourceTrieNode>;
  value?: NormalizedPlatePluginSourceGroups;
};

const SOURCE_SNAPSHOT_TRIE_ROOT: PluginSourceTrieNode = {};
const SOURCE_CANDIDATES_CACHE = new WeakMap<
  NormalizedPlatePluginSourceGroups,
  readonly AnyBasePlugin[]
>();

export const collectPlatePluginSourceCandidates = (
  sourceInput: PlatePluginSourceInput
) => {
  if (!Array.isArray(sourceInput)) {
    const cached = SOURCE_CANDIDATES_CACHE.get(
      sourceInput as NormalizedPlatePluginSourceGroups
    );

    if (cached) return cached;
  }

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

  if (!Array.isArray(sourceInput)) {
    const frozen = Object.freeze(candidates);
    SOURCE_CANDIDATES_CACHE.set(
      sourceInput as NormalizedPlatePluginSourceGroups,
      frozen
    );
    return frozen;
  }

  return candidates;
};

const SOURCE_SEPARATOR_KEY = {};

export const snapshotPlatePluginSources = (
  sources: PlatePluginSourceGroups
): NormalizedPlatePluginSourceGroups => {
  const normalized = normalizePlatePluginSources(sources);
  let canCache = true;

  for (const plugin of normalized.baseCore) {
    if (!Object.isFrozen(plugin)) {
      canCache = false;
      break;
    }
  }
  if (canCache) {
    for (const plugin of normalized.user) {
      if (!Object.isFrozen(plugin)) {
        canCache = false;
        break;
      }
    }
  }

  let trieNode: PluginSourceTrieNode | undefined;

  if (canCache) {
    let currentNode = SOURCE_SNAPSHOT_TRIE_ROOT;
    const step = (key: object) => {
      let { children } = currentNode;

      if (!children) {
        children = new WeakMap();
        currentNode.children = children;
      }
      let next = children.get(key);

      if (!next) {
        next = {};
        children.set(key, next);
      }
      currentNode = next;
    };

    for (const plugin of normalized.baseCore) step(plugin);
    step(SOURCE_SEPARATOR_KEY);
    for (const plugin of normalized.user) step(plugin);

    trieNode = currentNode;
    if (trieNode.value) return trieNode.value;
  }

  const snapshots = new WeakMap<object, unknown>();
  const snapshot = (plugin: AnyBasePlugin) =>
    snapshotPluginDescriptorValue(
      plugin,
      snapshots,
      { name: plugin.name, path: [] },
      undefined
    ) as AnyBasePlugin;

  const result = Object.freeze({
    baseCore: Object.freeze(normalized.baseCore.map(snapshot)),
    user: Object.freeze(normalized.user.map(snapshot)),
  });

  if (trieNode) {
    trieNode.value = result;
  }

  return result;
};

const PUBLISHED_DESCRIPTORS_CACHE = new WeakMap<
  readonly AnyBasePlugin[],
  WeakMap<object, readonly AnyBasePlugin[]>
>();

export const publishPlatePluginDescriptors = (
  pluginList: readonly AnyBasePlugin[],
  model: CompiledPlateModel
): readonly AnyBasePlugin[] => {
  const canCache = Object.isFrozen(pluginList);

  if (canCache) {
    const cached = PUBLISHED_DESCRIPTORS_CACHE.get(pluginList)?.get(
      model.bindings
    );

    if (cached) return cached;
  }

  const publishedByName = new Map<string, AnyBasePlugin>();

  pluginList.forEach((plugin) => {
    publishedByName.set(
      plugin.name,
      brandPluginDescriptor({} as AnyBasePlugin, plugin)
    );
  });

  const snapshots = new WeakMap<object, unknown>();

  pluginList.forEach((plugin) => {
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
  });

  const publishedPluginList = pluginList.map(
    (plugin) =>
      publishedByName.get(plugin.name) ??
      failInvariant('Expected value to be defined')
  );

  publishedPluginList.forEach(Object.freeze);

  const frozenList = Object.freeze(publishedPluginList);

  if (canCache) {
    let byBindings = PUBLISHED_DESCRIPTORS_CACHE.get(pluginList);

    if (!byBindings) {
      byBindings = new WeakMap();
      PUBLISHED_DESCRIPTORS_CACHE.set(pluginList, byBindings);
    }
    byBindings.set(model.bindings, frozenList);
  }

  return frozenList;
};
