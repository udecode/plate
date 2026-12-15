import {
  brandRuntimePluginDescriptor,
  type RuntimePluginReference,
} from '../../facade';
import type {
  ErasedPluginCallable,
  ErasedPluginConfigurationLayer,
} from '../../lib';

type NominalPluginReference = Readonly<{ name: string }>;

const pluginDescriptors = new WeakSet<object>();
/** @internal */
export type PluginDescriptorMetadata = Readonly<{
  baseDescriptor?: object;
  configured: boolean;
  configurationLayers: readonly ErasedPluginConfigurationLayer[];
  sourceReferences: readonly RuntimePluginReference[];
  htmlMappingContributions: ReadonlyArray<
    Readonly<{
      factory: ErasedPluginCallable;
      targetPlugin: string | null;
    }>
  >;
  resolved: boolean;
  stages: readonly ErasedPluginCallable[];
}>;

const pluginDescriptorMetadata = new WeakMap<
  object,
  PluginDescriptorMetadata
>();
const pluginSchemaFamilies = new WeakMap<object, object>();
const staticPluginStages = new WeakSet<ErasedPluginCallable>();

export const markStaticPluginStage = <T extends ErasedPluginCallable>(
  stage: T
): T => {
  staticPluginStages.add(stage);

  return stage;
};

export const isStaticPluginStage = (stage: ErasedPluginCallable): boolean =>
  staticPluginStages.has(stage);

const lazyApiSafePlugins = new WeakSet<object>();

export const markLazyApiSafePlugin = <T extends object>(plugin: T): T => {
  lazyApiSafePlugins.add(plugin);

  return plugin;
};

export const isLazyApiSafePlugin = (plugin: object): boolean =>
  lazyApiSafePlugins.has(plugin);
const htmlMappingSchemaFamilies = new WeakMap<
  (...args: never[]) => unknown,
  Readonly<{
    owner: object | null;
    target: object | null;
  }>
>();

const createPluginSchemaFamily = (): object => Object.freeze(() => {});

const opaquePluginSlotKeys = new Set<PropertyKey>([
  'afterContainer',
  'afterEditable',
  'afterNodeChildren',
  'beforeContainer',
  'beforeEditable',
  'caret',
  'wrapContent',
  'wrapNode',
  'wrapNodeChildren',
  'wrapRoot',
]);

export const isOpaquePluginSlotKey = (key: PropertyKey) =>
  opaquePluginSlotKeys.has(key);

const isObjectReference = (value: unknown): value is object =>
  (typeof value === 'object' && value !== null) || typeof value === 'function';

const getDataProperty = (value: object, key: PropertyKey) => {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);

  return descriptor && Object.hasOwn(descriptor, 'value')
    ? descriptor.value
    : undefined;
};

const collectOpaquePluginHostResources = (
  value: unknown,
  resources: WeakSet<object>,
  visited = new WeakSet<object>()
) => {
  if (!isObjectReference(value) || visited.has(value)) return;

  visited.add(value);
  const component = getDataProperty(value, 'component');

  if (isObjectReference(component)) resources.add(component);
  const render = getDataProperty(value, 'render');

  if (isObjectReference(render)) {
    const mark = getDataProperty(render, 'mark');
    const leafComponent = isObjectReference(mark)
      ? getDataProperty(mark, 'leafComponent')
      : undefined;

    if (isObjectReference(leafComponent)) resources.add(leafComponent);
  }
  const slots = getDataProperty(value, 'slots');

  if (isObjectReference(slots)) {
    opaquePluginSlotKeys.forEach((key) => {
      const resource = getDataProperty(slots, key);

      if (isObjectReference(resource)) resources.add(resource);
    });
  }

  const collectPluginRecord = (record: unknown) => {
    if (!isObjectReference(record)) return;

    Reflect.ownKeys(record).forEach((key) => {
      collectOpaquePluginHostResources(
        getDataProperty(record, key),
        resources,
        visited
      );
    });
  };
  const override = getDataProperty(value, 'override');

  if (isObjectReference(override)) {
    collectPluginRecord(override);
  }

  const inject = getDataProperty(value, 'inject');

  if (isObjectReference(inject)) {
    collectPluginRecord(getDataProperty(inject, 'parsers'));
  }

  const configurationLayers =
    pluginDescriptorMetadata.get(value)?.configurationLayers;

  if (Array.isArray(configurationLayers)) {
    configurationLayers.forEach((layer) => {
      if (!isObjectReference(layer)) return;

      collectOpaquePluginHostResources(
        getDataProperty(layer, 'value'),
        resources,
        visited
      );
    });
  }
};

export const brandPluginDescriptor = <T extends object>(
  value: T,
  familySource?: object
): T => {
  lockPluginSchema(value);
  pluginDescriptors.add(value);
  if (!pluginDescriptorMetadata.has(value)) {
    const sourceMetadata = familySource
      ? pluginDescriptorMetadata.get(familySource)
      : undefined;

    pluginDescriptorMetadata.set(
      value,
      Object.freeze(
        sourceMetadata && familySource
          ? {
              ...sourceMetadata,
              sourceReferences: sourceMetadata.sourceReferences.includes(
                familySource as RuntimePluginReference
              )
                ? sourceMetadata.sourceReferences
                : Object.freeze([
                    ...sourceMetadata.sourceReferences,
                    familySource as RuntimePluginReference,
                  ]),
            }
          : {
              configured: false,
              configurationLayers: Object.freeze([]),
              htmlMappingContributions: Object.freeze([]),
              resolved: false,
              sourceReferences: Object.freeze([]),
              stages: Object.freeze([]),
            }
      )
    );
  }
  const family = familySource
    ? pluginSchemaFamilies.get(familySource)
    : pluginSchemaFamilies.get(value);

  pluginSchemaFamilies.set(value, family ?? createPluginSchemaFamily());

  brandRuntimePluginDescriptor(
    value,
    familySource as RuntimePluginReference | undefined
  );

  return value;
};

export const getPluginDescriptorMetadata = (
  value: object
): PluginDescriptorMetadata => {
  const metadata = pluginDescriptorMetadata.get(value);

  if (!metadata) {
    throw new Error('Plate plugin metadata requires a nominal descriptor.');
  }

  return metadata;
};

export const setPluginDescriptorMetadata = (
  value: object,
  metadata: PluginDescriptorMetadata
) => {
  pluginDescriptorMetadata.set(value, Object.freeze(metadata));
};

export const getPluginSourceReferences = (value: object) =>
  getPluginDescriptorMetadata(value).sourceReferences;

export const isConfiguredPluginDescriptor = (value: object) =>
  pluginDescriptorMetadata.get(value)?.configured === true;

export const isResolvedPluginDescriptor = (value: object) =>
  pluginDescriptorMetadata.get(value)?.resolved === true;

export const getPluginSchemaFamily = (value: object): object | null =>
  pluginSchemaFamilies.get(value) ?? null;

const isPluginDescriptorSourceOf = (
  source: RuntimePluginReference,
  installed: RuntimePluginReference
) => {
  if (
    getPluginSourceReferences(installed).includes(source) ||
    getPluginSourceReferences(source).includes(installed)
  ) {
    return true;
  }

  const sourceMetadata = getPluginDescriptorMetadata(source);
  const installedStages = getPluginDescriptorMetadata(installed).stages;

  return (
    !sourceMetadata.configured &&
    !sourceMetadata.resolved &&
    sourceMetadata.stages.length <= installedStages.length &&
    sourceMetadata.stages.every(
      (stage, index) => stage === installedStages[index]
    )
  );
};

export const isPluginDescriptorOf = (
  descriptor: RuntimePluginReference,
  installed: RuntimePluginReference
) =>
  getPluginSchemaFamily(descriptor) === getPluginSchemaFamily(installed) &&
  (descriptor === installed ||
    isPluginDescriptorSourceOf(descriptor, installed));

export const registerHtmlMappingSchemaFamilies = <
  T extends (...args: never[]) => unknown,
>(
  factory: T,
  owner: object,
  target: object
): T => {
  htmlMappingSchemaFamilies.set(
    factory,
    Object.freeze({
      owner: getPluginSchemaFamily(owner),
      target: getPluginSchemaFamily(target),
    })
  );

  return factory;
};

export const getHtmlMappingSchemaFamilies = (
  factory: (...args: never[]) => unknown
) => htmlMappingSchemaFamilies.get(factory);

const hasStringIdentity = (value: object): value is NominalPluginReference => {
  const name = Object.getOwnPropertyDescriptor(value, 'name');

  return (
    !!name && Object.hasOwn(name, 'value') && typeof name.value === 'string'
  );
};

/** Return true when `value` is a nominal Plate plugin descriptor created by `definePlugin`. */
export const isNominalPluginDescriptor = (
  value: unknown
): value is NominalPluginReference =>
  typeof value === 'object' &&
  value !== null &&
  pluginDescriptors.has(value) &&
  hasStringIdentity(value);

export const isNominalPluginReference = (
  value: unknown
): value is NominalPluginReference => isNominalPluginDescriptor(value);

const immutablePluginData = new WeakSet<object>();

export const isImmutablePluginData = (value: unknown): boolean =>
  value === null || typeof value !== 'object' || immutablePluginData.has(value);

/** Reuse owned inert data; plugin references still need editor-local resolution. */
export const freezePluginDataSnapshot = <T extends object>(
  value: T,
  inert = Reflect.ownKeys(value).every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return (
      descriptor &&
      Object.hasOwn(descriptor, 'value') &&
      isImmutablePluginData(descriptor.value)
    );
  })
): T => {
  Object.freeze(value);
  if (inert) immutablePluginData.add(value);
  return value;
};

const cloneFrozenPluginDescriptor = <T>(
  value: T,
  context = { clones: new WeakMap<object, unknown>(), inert: true },
  track = true
): T => {
  context.inert = isImmutablePluginData(value);
  if (!value || typeof value !== 'object' || context.inert) return value;
  if (isNominalPluginDescriptor(value)) return value;
  if (Object.isFrozen(value) && isDeepFrozenDataValue(value)) {
    frozenDescriptorValues.add(value);

    return value;
  }

  const existing = context.clones.get(value);

  if (existing !== undefined) return existing as T;
  if (Array.isArray(value)) {
    const clone: unknown[] = [];
    context.clones.set(value, clone);
    let inert = true;
    for (const item of value) {
      // The array owns reuse; tracking every descendant duplicates that work.
      const child = cloneFrozenPluginDescriptor(item, context, false);
      clone.push(child);
      inert &&= context.inert;
    }
    context.inert = inert;
    return (
      track ? freezePluginDataSnapshot(clone, inert) : Object.freeze(clone)
    ) as T;
  }

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) return value;
  const clone: Record<PropertyKey, unknown> =
    prototype === null ? Object.create(null) : {};

  context.clones.set(value, clone);
  let inert = true;
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !Object.hasOwn(descriptor, 'value')) {
      context.inert = false;
      return value;
    }

    const child = cloneFrozenPluginDescriptor(descriptor.value, context, track);
    inert &&= context.inert;
    if (descriptor.enumerable && key !== '__proto__') {
      clone[key] = child;
    } else {
      Object.defineProperty(clone, key, {
        enumerable: descriptor.enumerable,
        value: child,
      });
    }
  }

  context.inert = inert;
  return (
    track ? freezePluginDataSnapshot(clone, inert) : Object.freeze(clone)
  ) as T;
};

const isDeepFrozenDataValue = (
  value: unknown,
  seen = new WeakSet<object>()
): boolean => {
  if (!value || typeof value !== 'object') return true;
  if (seen.has(value)) return true;

  const prototype = Object.getPrototypeOf(value);

  if (
    prototype !== Object.prototype &&
    prototype !== null &&
    !Array.isArray(value)
  ) {
    return true;
  }
  if (!Object.isFrozen(value)) return false;

  seen.add(value);

  return Reflect.ownKeys(value).every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    return (
      !!descriptor &&
      Object.hasOwn(descriptor, 'value') &&
      isDeepFrozenDataValue(descriptor.value, seen)
    );
  });
};

const frozenDescriptorValues = new WeakSet<object>();

export const freezePluginDescriptorValue = <T>(value: T): T => {
  if (
    value === null ||
    typeof value === 'function' ||
    typeof value !== 'object' ||
    frozenDescriptorValues.has(value)
  ) {
    return value;
  }
  if (isDeepFrozenDataValue(value)) {
    frozenDescriptorValues.add(value);

    return value;
  }

  const cloned = cloneFrozenPluginDescriptor(value);

  if (cloned !== null && typeof cloned === 'object') {
    frozenDescriptorValues.add(cloned);
  }

  return cloned;
};

function lockPluginSchema(value: object) {
  if (!Object.hasOwn(value, 'schema')) return;

  const descriptor = Object.getOwnPropertyDescriptor(value, 'schema');

  if (!descriptor || !Object.hasOwn(descriptor, 'value')) return;
  if (descriptor.configurable === false && descriptor.writable === false) {
    return;
  }

  Object.defineProperty(value, 'schema', {
    configurable: false,
    enumerable: descriptor.enumerable,
    value: freezePluginDescriptorValue(descriptor.value),
    writable: false,
  });
}

const mergeDefinedProperties = (
  base: unknown,
  source: unknown
): Record<PropertyKey, unknown> => {
  const merged = {
    ...((base ?? {}) as Record<PropertyKey, unknown>),
  };

  if (!source || typeof source !== 'object') return merged;

  for (const key of Reflect.ownKeys(source)) {
    const value = (source as Record<PropertyKey, unknown>)[key];

    if (value !== undefined) merged[key] = value;
  }

  return merged;
};

const isPlainMergeObject = (
  value: unknown
): value is Record<PropertyKey, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;

  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
};

const mergeShortcutMap = (
  baseShortcuts: Record<PropertyKey, unknown>,
  overrideShortcuts: Record<PropertyKey, unknown>
): Record<PropertyKey, unknown> => {
  const result = { ...baseShortcuts };

  for (const [name, srcEntry] of Object.entries(overrideShortcuts)) {
    if (srcEntry === undefined) {
      if (!(name in result)) result[name] = undefined;
      continue;
    }

    const baseEntry = result[name];

    if (!isPlainMergeObject(srcEntry) || !isPlainMergeObject(baseEntry)) {
      result[name] = srcEntry;
      continue;
    }

    const merged = mergeDefinedProperties(baseEntry, srcEntry);
    const replacesExecutable =
      (Object.hasOwn(srcEntry, 'handler') && srcEntry.handler !== undefined) ||
      (Object.hasOwn(srcEntry, 'target') && srcEntry.target !== undefined);

    if (replacesExecutable && !Object.hasOwn(srcEntry, 'readOnly')) {
      delete merged.readOnly;
    }

    result[name] = merged;
  }

  return result;
};

const mergePluginLayer = (
  target: Record<PropertyKey, unknown>,
  source: Record<PropertyKey, unknown>,
  getOpaqueHostResources: () => WeakSet<object>,
  topLevel: boolean
): Record<PropertyKey, unknown> => {
  const keys = Object.keys(source);

  if (keys.length === 0) return target;

  const result = { ...target };

  for (const key of keys) {
    const srcValue = source[key];

    if (srcValue === undefined) {
      if (!(key in result)) result[key] = undefined;
      continue;
    }

    const objValue = result[key];

    if (Array.isArray(srcValue)) {
      result[key] =
        topLevel && key === 'contributions' && Array.isArray(objValue)
          ? [...objValue, ...srcValue]
          : srcValue;
      continue;
    }
    if (topLevel && key === 'schema') {
      result[key] = srcValue;
      continue;
    }
    if (topLevel && key === 'initialState') {
      result[key] = mergeDefinedProperties(objValue, srcValue);
      continue;
    }
    if (
      topLevel &&
      key === 'shortcuts' &&
      isPlainMergeObject(srcValue) &&
      isPlainMergeObject(objValue)
    ) {
      result[key] = mergeShortcutMap(objValue, srcValue);
      continue;
    }
    if (
      isPlainMergeObject(srcValue) &&
      !isNominalPluginDescriptor(srcValue) &&
      isPlainMergeObject(objValue) &&
      !isNominalPluginDescriptor(objValue)
    ) {
      if (getOpaqueHostResources().has(srcValue)) {
        result[key] = srcValue;
        continue;
      }
      result[key] = mergePluginLayer(
        objValue,
        srcValue,
        getOpaqueHostResources,
        false
      );
      continue;
    }

    result[key] = srcValue;
  }

  return result;
};

export function mergePlugins<T>(basePlugin: T, ...sourcePlugins: unknown[]): T {
  const identitySources: object[] = [];

  if (isNominalPluginDescriptor(basePlugin)) identitySources.push(basePlugin);
  for (const src of sourcePlugins) {
    if (isNominalPluginDescriptor(src)) identitySources.push(src);
  }

  const preservesDescriptorIdentity = identitySources.length > 0;

  if (identitySources.length > 1) {
    const firstFamily = getPluginSchemaFamily(identitySources[0]);

    for (let i = 1; i < identitySources.length; i++) {
      if (getPluginSchemaFamily(identitySources[i]) !== firstFamily) {
        throw new Error(
          'Plate cannot merge plugin descriptors from different schema families.'
        );
      }
    }
  }

  let opaqueHostResources: WeakSet<object> | undefined;
  const getOpaqueHostResources = () => {
    if (!opaqueHostResources) {
      opaqueHostResources = new WeakSet<object>();
      collectOpaquePluginHostResources(basePlugin, opaqueHostResources);
      for (const src of sourcePlugins) {
        collectOpaquePluginHostResources(src, opaqueHostResources);
      }
    }

    return opaqueHostResources;
  };

  let merged: Record<PropertyKey, unknown> =
    basePlugin && typeof basePlugin === 'object'
      ? { ...(basePlugin as Record<PropertyKey, unknown>) }
      : {};

  for (const src of sourcePlugins) {
    if (src && typeof src === 'object') {
      merged = mergePluginLayer(
        merged,
        src as Record<PropertyKey, unknown>,
        getOpaqueHostResources,
        true
      );
    }
  }

  return preservesDescriptorIdentity
    ? (brandPluginDescriptor(merged, identitySources[0]) as T)
    : (merged as T);
}
