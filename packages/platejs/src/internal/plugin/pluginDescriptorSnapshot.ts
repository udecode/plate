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
import {
  getPublishedBaseDescriptorEntries,
  getRenderOnlyBasePlugin,
  getRenderOnlyStaticBaseDescriptor,
} from './pluginResolutionCache.internal';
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

const RENDER_ONLY_SNAPSHOT_KEYS = new Set<PropertyKey>([
  'component',
  'decorate',
  'render',
  'shortcuts',
  'slots',
]);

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
  referencedEntries: ReadonlyArray<
    readonly [string, AnyBasePlugin | undefined]
  >;
  valueReferencedEntries: ReadonlyArray<
    readonly [string, AnyBasePlugin | undefined]
  >;
}>;

const PUBLISHED_SINGLE_PLUGIN_CACHE = new WeakMap<
  AnyBasePlugin,
  CachedSinglePublishedPlugin[]
>();

const PUBLISHED_RENDER_BASE_CACHE = new WeakMap<
  AnyBasePlugin,
  CachedSinglePublishedPlugin[]
>();

const RENDER_ONLY_OMITTED = Symbol('renderOnlyOmitted');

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
    const candidates = PUBLISHED_SINGLE_PLUGIN_CACHE.get(plugin);
    let hit: AnyBasePlugin | undefined;

    if (candidates) {
      for (const candidate of candidates) {
        if (
          !candidate.hasSelfRef &&
          candidate.propertyKey === propertyKey &&
          candidate.referencedEntries.length === 0
        ) {
          hit = candidate.published;
          break;
        }
      }
    }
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
      const propertyKey = model.byName[plugin.name]?.propertyKey;
      const candidates = PUBLISHED_SINGLE_PLUGIN_CACHE.get(plugin);

      if (!candidates) continue;
      for (const candidate of candidates) {
        if (
          !candidate.hasSelfRef &&
          candidate.propertyKey === propertyKey &&
          candidate.referencedEntries.every(
            ([refName, refPublished]) =>
              (refPublished === undefined && !publishedByName.has(refName)) ||
              (reusedNames.has(refName) &&
                publishedByName.get(refName) === refPublished)
          )
        ) {
          publishedByName.set(plugin.name, candidate.published);
          reusedNames.add(plugin.name);
          promoted = true;
          break;
        }
      }
    }
  }

  const findMatchingCachedPublished = (
    source: AnyBasePlugin,
    propertyKey: string | null | undefined
  ): AnyBasePlugin | undefined => {
    for (const cache of [
      PUBLISHED_SINGLE_PLUGIN_CACHE,
      PUBLISHED_RENDER_BASE_CACHE,
    ]) {
      const candidates = cache.get(source);

      if (!candidates) continue;
      for (const candidate of candidates) {
        if (
          !candidate.hasSelfRef &&
          candidate.propertyKey === propertyKey &&
          candidate.valueReferencedEntries.every(
            ([refName, refPublished]) =>
              (refPublished === undefined && !publishedByName.has(refName)) ||
              (reusedNames.has(refName) &&
                publishedByName.get(refName) === refPublished)
          )
        ) {
          return candidate.published;
        }
      }
    }

    return undefined;
  };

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

  const hasOnlyRenderKeyDiff = (
    plugin: AnyBasePlugin,
    renderBase: AnyBasePlugin,
    expectedKeyCount: number
  ) => {
    const pluginKeys = Reflect.ownKeys(plugin);

    if (pluginKeys.length !== expectedKeyCount) return false;
    for (const key of pluginKeys) {
      if (
        !RENDER_ONLY_SNAPSHOT_KEYS.has(key) &&
        (!Object.hasOwn(renderBase, key) ||
          Reflect.get(plugin, key) !== Reflect.get(renderBase, key))
      ) {
        return false;
      }
    }

    return true;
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

  const snapshots = new WeakMap<object, unknown>();

  pluginList.forEach((plugin) => {
    if (reusedNames.has(plugin.name)) return;
    const published =
      publishedByName.get(plugin.name) ??
      failInvariant('Expected value to be defined');
    const renderBase = getRenderOnlyBasePlugin(plugin);

    if (renderBase) {
      const basePublished = findMatchingCachedPublished(
        renderBase,
        model.byName[plugin.name]?.propertyKey
      );

      if (basePublished) {
        const baseEntries = getPublishedBaseDescriptorEntries(
          basePublished,
          RENDER_ONLY_SNAPSHOT_KEYS
        );

        if (hasOnlyRenderKeyDiff(plugin, renderBase, baseEntries.length)) {
          for (const entry of baseEntries) {
            const { key } = entry;
            let nextValue: unknown;

            if (entry.isTopologyKey) {
              nextValue = resolveTopologyReferences(
                plugin.name,
                key as 'conflicts' | 'dependencies',
                Reflect.get(plugin, key),
                publishedByName
              );
            } else if (
              entry.isRenderKey &&
              (Reflect.get(plugin, key) !== Reflect.get(renderBase, key) ||
                entry.value === RENDER_ONLY_OMITTED)
            ) {
              const rawValue = Reflect.get(plugin, key);

              nextValue =
                key === 'component' ||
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
            } else {
              nextValue = entry.value;
            }

            assignPublishedProperty(
              published,
              key,
              entry.enumerable,
              nextValue
            );
          }
          Object.freeze(published);

          return;
        }
      }
    }
    const trackedRefs = new Map<string, AnyBasePlugin | undefined>();
    const trackedValueRefs = new Map<string, AnyBasePlugin | undefined>();
    let hasSelfRef = false;
    const createTrackingLookup = (
      recordValueRef: boolean
    ): ReadonlyMap<string, AnyBasePlugin> => ({
      [Symbol.iterator]: () => publishedByName[Symbol.iterator](),
      entries: () => publishedByName.entries(),
      forEach: (cb, thisArg) => publishedByName.forEach(cb, thisArg),
      get: (name: string) => {
        const result = publishedByName.get(name);

        if (name === plugin.name) {
          hasSelfRef = true;
        } else {
          if (!trackedRefs.has(name)) {
            trackedRefs.set(name, result);
          }
          if (recordValueRef && !trackedValueRefs.has(name)) {
            trackedValueRefs.set(name, result);
          }
        }

        return result;
      },
      has: (name: string) => publishedByName.has(name),
      keys: () => publishedByName.keys(),
      size: publishedByName.size,
      values: () => publishedByName.values(),
    });
    const trackingTopologyPublishedByName = createTrackingLookup(false);
    const trackingPublishedByName = createTrackingLookup(true);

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
          trackingTopologyPublishedByName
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

    const entry: CachedSinglePublishedPlugin = Object.freeze({
      hasSelfRef,
      propertyKey: model.byName[plugin.name]?.propertyKey,
      published,
      referencedEntries: Object.freeze([...trackedRefs.entries()]),
      valueReferencedEntries: Object.freeze([...trackedValueRefs.entries()]),
    });

    if (
      renderBase &&
      hasOnlyRenderKeyDiff(
        plugin,
        renderBase,
        Reflect.ownKeys(renderBase).length
      )
    ) {
      const template = brandPluginDescriptor({} as AnyBasePlugin, renderBase);

      for (const key of Reflect.ownKeys(published)) {
        const desc = Object.getOwnPropertyDescriptor(published, key);

        if (!desc) continue;
        const value =
          RENDER_ONLY_SNAPSHOT_KEYS.has(key) &&
          Reflect.get(plugin, key) !== Reflect.get(renderBase, key)
            ? RENDER_ONLY_OMITTED
            : desc.value;

        assignPublishedProperty(template, key, desc.enumerable, value);
      }
      Object.freeze(template);
      const templateEntry: CachedSinglePublishedPlugin = Object.freeze({
        hasSelfRef,
        propertyKey: model.byName[plugin.name]?.propertyKey,
        published: template,
        referencedEntries: entry.referencedEntries,
        valueReferencedEntries: entry.valueReferencedEntries,
      });
      const renderList = PUBLISHED_RENDER_BASE_CACHE.get(renderBase);

      if (renderList) {
        if (renderList.length < 4) renderList.push(templateEntry);
      } else {
        PUBLISHED_RENDER_BASE_CACHE.set(renderBase, [templateEntry]);
      }
    }
    const list = PUBLISHED_SINGLE_PLUGIN_CACHE.get(plugin);

    if (list) {
      if (list.length < 4) list.push(entry);
    } else {
      PUBLISHED_SINGLE_PLUGIN_CACHE.set(plugin, [entry]);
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
