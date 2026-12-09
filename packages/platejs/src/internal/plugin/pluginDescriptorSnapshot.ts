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

    return brandPluginDescriptor(
      Object.freeze(built),
      plugin
    ) as unknown as AnyBasePlugin;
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

  const result = Object.freeze({
    baseCore: Object.freeze(normalized.baseCore.map(snapshot)),
    user: Object.freeze(normalized.user.map(snapshot)),
  });

  if (trieNode) {
    trieNode.value = result;
  }

  return result;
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

type PublishedDescriptorsTrieNode = {
  byBindings?: WeakMap<object, readonly AnyBasePlugin[]>;
  children?: WeakMap<object, PublishedDescriptorsTrieNode>;
};

const PUBLISHED_DESCRIPTORS_TRIE_ROOT: PublishedDescriptorsTrieNode = {};

const PUBLISHED_DESCRIPTORS_CACHE = new WeakMap<
  readonly AnyBasePlugin[],
  WeakMap<object, readonly AnyBasePlugin[]>
>();

type CachedSinglePublishedPlugin = Readonly<{
  hasSelfRef: boolean;
  propertyKey: string | null | undefined;
  published: AnyBasePlugin;
}>;

type PublishedSinglePluginTrieNode = {
  children?: WeakMap<object, PublishedSinglePluginTrieNode>;
  entries?: CachedSinglePublishedPlugin[];
};

type PublishedSinglePluginRefList = Readonly<{
  key: string;
  names: readonly string[];
}>;

type PublishedSinglePluginCacheBucket = {
  byRefNames: Map<string, PublishedSinglePluginTrieNode>;
  refNameLists: PublishedSinglePluginRefList[];
};

const UNINSTALLED_PLUGIN_REF_KEY = Object.freeze({});

const PUBLISHED_SINGLE_PLUGIN_CACHE = new WeakMap<
  AnyBasePlugin,
  PublishedSinglePluginCacheBucket
>();

const lookupSinglePublishedEntry = (
  node: PublishedSinglePluginTrieNode | undefined,
  propertyKey: string | null | undefined
): AnyBasePlugin | undefined => {
  const entries = node?.entries;

  if (!entries) return undefined;
  for (const candidate of entries) {
    if (!candidate.hasSelfRef && candidate.propertyKey === propertyKey) {
      return candidate.published;
    }
  }

  return undefined;
};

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

  let trieNode = PUBLISHED_DESCRIPTORS_TRIE_ROOT;

  for (const plugin of pluginList) {
    let { children } = trieNode;

    if (!children) {
      children = new WeakMap();
      trieNode.children = children;
    }
    let next = children.get(plugin);

    if (!next) {
      next = {};
      children.set(plugin, next);
    }
    trieNode = next;
  }

  const trieCached = trieNode.byBindings?.get(model.bindings);

  if (trieCached) return trieCached;

  const publishedByName = new Map<string, AnyBasePlugin>();
  const reusedNames = new Set<string>();

  // Pass 1a: reuse cached single-plugin snapshots that have zero cross-plugin references.
  for (const plugin of pluginList) {
    const propertyKey = model.byName[plugin.name]?.propertyKey;
    const hit = lookupSinglePublishedEntry(
      PUBLISHED_SINGLE_PLUGIN_CACHE.get(plugin)?.byRefNames.get(''),
      propertyKey
    );

    if (hit) {
      publishedByName.set(plugin.name, hit);
      reusedNames.add(plugin.name);
    } else {
      publishedByName.set(
        plugin.name,
        brandPluginDescriptor({} as AnyBasePlugin, plugin)
      );
    }
  }

  // Pass 1b: fixed-point reuse for cached plugins whose referenced plugins are all already reused.
  let promoted = true;

  while (promoted) {
    promoted = false;
    for (const plugin of pluginList) {
      if (reusedNames.has(plugin.name)) continue;
      const bucket = PUBLISHED_SINGLE_PLUGIN_CACHE.get(plugin);

      if (!bucket || bucket.refNameLists.length === 0) continue;
      const propertyKey = model.byName[plugin.name]?.propertyKey;

      for (const { key: refNamesKey, names: refNames } of bucket.refNameLists) {
        if (refNames.length === 0) continue;
        let node = bucket.byRefNames.get(refNamesKey);

        if (!node) continue;
        let allMatched = true;

        for (const refName of refNames) {
          const refPublished = publishedByName.get(refName);

          if (refPublished !== undefined && !reusedNames.has(refName)) {
            allMatched = false;
            break;
          }
          node = node.children?.get(refPublished ?? UNINSTALLED_PLUGIN_REF_KEY);
          if (!node) {
            allMatched = false;
            break;
          }
        }
        if (!allMatched) continue;
        const hit = lookupSinglePublishedEntry(node, propertyKey);

        if (hit) {
          publishedByName.set(plugin.name, hit);
          reusedNames.add(plugin.name);
          promoted = true;
          break;
        }
      }
    }
  }

  const resolveTopologyReferences = (
    pluginName: string,
    key: 'conflicts' | 'dependencies',
    rawValue: unknown,
    lookup: ReadonlyMap<string, AnyBasePlugin>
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
          const installed = lookup.get(reference.name);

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
    if (reusedNames.has(plugin.name)) return;
    const snapshots = new WeakMap<object, unknown>();
    const published =
      publishedByName.get(plugin.name) ??
      failInvariant('Expected value to be defined');
    const trackedRefs = new Map<string, AnyBasePlugin | undefined>();
    let hasSelfRef = false;
    const trackingPublishedByName: ReadonlyMap<string, AnyBasePlugin> = {
      [Symbol.iterator]: () => publishedByName[Symbol.iterator](),
      entries: () => publishedByName.entries(),
      forEach: (cb, thisArg) => publishedByName.forEach(cb, thisArg),
      get: (name: string) => {
        const result = publishedByName.get(name);

        if (name === plugin.name) {
          hasSelfRef = true;
        } else if (!trackedRefs.has(name)) {
          trackedRefs.set(name, result);
        }

        return result;
      },
      has: (name: string) => publishedByName.has(name),
      keys: () => publishedByName.keys(),
      size: publishedByName.size,
      values: () => publishedByName.values(),
    };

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
        value = resolveTopologyReferences(
          plugin.name,
          key,
          descriptor.value,
          trackingPublishedByName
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
                trackingPublishedByName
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
                trackingPublishedByName
              );
      }

      assignPublishedProperty(published, key, descriptor.enumerable, value);
    }

    Object.freeze(published);

    if (!hasSelfRef) {
      const refNames = Object.freeze([...trackedRefs.keys()].sort());
      const refNamesKey = refNames.join('\0');
      let bucket = PUBLISHED_SINGLE_PLUGIN_CACHE.get(plugin);

      if (!bucket) {
        bucket = { byRefNames: new Map(), refNameLists: [] };
        PUBLISHED_SINGLE_PLUGIN_CACHE.set(plugin, bucket);
      }
      let refTrieNode = bucket.byRefNames.get(refNamesKey);

      if (!refTrieNode && bucket.refNameLists.length < 8) {
        refTrieNode = {};
        bucket.byRefNames.set(refNamesKey, refTrieNode);
        bucket.refNameLists.push({ key: refNamesKey, names: refNames });
      }
      if (refTrieNode) {
        let currentNode: PublishedSinglePluginTrieNode = refTrieNode;

        for (const refName of refNames) {
          let { children } = currentNode;

          if (!children) {
            children = new WeakMap();
            currentNode.children = children;
          }
          const key = trackedRefs.get(refName) ?? UNINSTALLED_PLUGIN_REF_KEY;
          let next = children.get(key);

          if (!next) {
            next = {};
            children.set(key, next);
          }
          currentNode = next;
        }
        const entry: CachedSinglePublishedPlugin = Object.freeze({
          hasSelfRef,
          propertyKey: model.byName[plugin.name]?.propertyKey,
          published,
        });

        if (currentNode.entries) {
          if (currentNode.entries.length < 4) currentNode.entries.push(entry);
        } else {
          currentNode.entries = [entry];
        }
      }
    }
  });

  const publishedPluginList = pluginList.map(
    (plugin) =>
      publishedByName.get(plugin.name) ??
      failInvariant('Expected value to be defined')
  );

  const frozenList = Object.freeze(publishedPluginList);

  trieNode.byBindings ??= new WeakMap();
  trieNode.byBindings.set(model.bindings, frozenList);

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
