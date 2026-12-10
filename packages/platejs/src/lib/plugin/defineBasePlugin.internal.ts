import { isRuntimePlugin, setPluginPortalFactory } from '../../facade';
import { isFunction } from '../../internal/utils/isFunction';
import {
  brandPluginDescriptor,
  freezePluginDescriptorValue,
  getPluginDescriptorMetadata,
  isConfiguredPluginDescriptor,
  isLazyApiSafePlugin,
  isNominalPluginDescriptor,
  markLazyApiSafePlugin,
  markStaticPluginStage,
  mergePlugins,
  setPluginDescriptorMetadata,
} from '../../internal/utils/mergePlugins';
import { assertNoPrepareDocument } from './assertNoPrepareDocument.internal';
import type { AnyBasePlugin, AnyBasePluginContext } from './BasePlugin';
import { createPlatePluginPortal } from './createPluginContext.internal';
import type { PluginReference } from './PluginDefinition';

const PLUGIN_NAME_PATTERN = /^[a-z][A-Za-z0-9]*$/;

export const PLATE_PLUGIN_EXTEND_KEYS: ReadonlySet<string> = new Set([
  'activate',
  'api',
  'commands',
  'conflicts',
  'contributions',
  'corrections',
  'dataTransferFormats',
  'decorate',
  'editOnly',
  'effectTypes',
  'enabled',
  'formats',
  'initialState',
  'initialViewState',
  'inject',
  'inputRules',
  'on',
  'override',
  'read',
  'readMiddleware',
  'render',
  'rules',
  'selectors',
  'shortcuts',
  'slots',
  'stateFields',
  'targetPlugins',
  'update',
  'validate',
]);

const PLATE_PLUGIN_DEFINITION_KEYS: ReadonlySet<string> = new Set([
  ...PLATE_PLUGIN_EXTEND_KEYS,
  'component',
  'dependencies',
  'name',
  'schema',
]);

const PLATE_PLUGIN_CONFIGURE_KEYS: ReadonlySet<string> = new Set([
  'component',
  'decorate',
  'editOnly',
  'enabled',
  'initialState',
  'inject',
  'inputRules',
  'on',
  'override',
  'render',
  'rules',
  'selectors',
  'shortcuts',
  'slots',
  'targetPlugins',
]);

const isRawPliteDescriptor = (value: unknown) =>
  isRuntimePlugin(value) && !isNominalPluginDescriptor(value);

export const assertAllowedPluginKeys = (
  value: object,
  allowed: ReadonlySet<string>,
  surface: string
) => {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      throw new TypeError(
        `${surface} does not support unknown field "${key}".`
      );
    }
  }
};

type MutableBasePlugin = AnyBasePlugin & {
  targetPlugins: ReadonlyArray<PluginReference | string>;
};

type PluginRecord = Record<PropertyKey, unknown> & {
  name?: unknown;
};

const isObjectRecord = (value: unknown): value is PluginRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const assertInputRules = (value: PluginRecord) => {
  if (
    Object.hasOwn(value, 'inputRules') &&
    value.inputRules !== undefined &&
    !Array.isArray(value.inputRules)
  ) {
    throw new Error('inputRules must be an array of explicit rule instances.');
  }
};

const assertDataTransferFormats = (value: PluginRecord) => {
  if (
    Object.hasOwn(value, 'dataTransferFormats') &&
    value.dataTransferFormats !== null &&
    value.dataTransferFormats !== undefined &&
    !Array.isArray(value.dataTransferFormats)
  ) {
    throw new Error(
      'Plate plugin `dataTransferFormats` must be a static array. Read captured plugin state inside each operation callback.'
    );
  }
};

const assertBaseDefinition: (
  value: unknown
) => asserts value is PluginRecord = (value) => {
  if (!isObjectRecord(value)) {
    throw new Error('Plate plugin definitions must be objects.');
  }
  if (typeof value.name !== 'string' || value.name.length === 0) {
    throw new Error('Plate plugins require a non-empty `name`.');
  }
  assertNoPrepareDocument(value);
  if (Object.hasOwn(value, 'key') || Object.hasOwn(value, 'type')) {
    throw new Error(
      'Plate plugins do not support top-level `key` or `type`; declare persisted identity inside `schema`.'
    );
  }

  if (Object.hasOwn(value, 'node')) {
    throw new Error(
      'Plate plugin `node` is unsupported. Use top-level `schema` and `render`.'
    );
  }
  if (Object.hasOwn(value, 'api') && typeof value.api !== 'function') {
    throw new Error('Plate plugin `api` must be a context factory.');
  }
  assertInputRules(value);
  assertDataTransferFormats(value);
  assertAllowedPluginKeys(
    value,
    PLATE_PLUGIN_DEFINITION_KEYS,
    `Plate plugin "${value.name}"`
  );
};

const assertExtendObject = (value: object) => {
  assertNoPrepareDocument(value);
  assertInputRules(value as PluginRecord);
  assertDataTransferFormats(value as PluginRecord);

  if (Object.hasOwn(value, 'component')) {
    throw new Error(
      'Plate plugin .extend() cannot define `component`; declare the default in the constructor or replace it through terminal .configure({ component }).'
    );
  }

  if (
    Object.hasOwn(value, 'api') &&
    typeof Reflect.get(value, 'api') !== 'function'
  ) {
    throw new Error('Plate plugin `api` must be a context factory.');
  }

  for (const field of [
    'dependencies',
    'key',
    'name',
    'schema',
    'type',
  ] as const) {
    if (Object.hasOwn(value, field)) {
      throw new Error(
        `Plate plugin .extend() cannot define \`${field}\`; declare model identity and dependencies in the constructor.`
      );
    }
  }

  assertAllowedPluginKeys(
    value,
    PLATE_PLUGIN_EXTEND_KEYS,
    'Plate plugin .extend()'
  );
};

const assertConfigureObject = (value: object) => {
  assertNoPrepareDocument(value);
  assertInputRules(value as PluginRecord);

  for (const field of [
    'activate',
    'api',
    'dataTransferFormats',
    'formats',
    'commands',
    'conflicts',
    'contributions',
    'corrections',
    'dependencies',
    'effectTypes',
    'key',
    'name',
    'read',
    'readMiddleware',
    'schema',
    'stateFields',
    'type',
    'update',
    'validate',
  ] as const) {
    if (Object.hasOwn(value, field)) {
      throw new Error(
        `Plate plugin .configure() cannot define \`${field}\`; use .extend() for author capabilities.`
      );
    }
  }

  assertAllowedPluginKeys(
    value,
    PLATE_PLUGIN_CONFIGURE_KEYS,
    'Plate plugin .configure()'
  );
};

const normalizeConfiguration = (configuration: PluginRecord) => {
  assertConfigureObject(configuration);

  return configuration;
};

const snapshotConfiguration = (configuration: object) => {
  const snapshot: Record<PropertyKey, unknown> = {};

  for (const key of Reflect.ownKeys(configuration)) {
    snapshot[key] = freezePluginDescriptorValue(
      Reflect.get(configuration, key)
    );
  }

  return Object.freeze(snapshot);
};

const createInitialStage = (definition: PluginRecord) => {
  const { api, dataTransferFormats, formats, initialState, read, update } =
    definition;
  const contextualInitialState =
    typeof initialState === 'function' ? initialState : undefined;

  if (
    api === undefined &&
    dataTransferFormats === undefined &&
    formats === undefined &&
    contextualInitialState === undefined &&
    read === undefined &&
    update === undefined
  ) {
    return [];
  }

  const stage = (context: AnyBasePluginContext) => ({
    ...(api !== undefined
      ? {
          api,
        }
      : {}),
    ...(dataTransferFormats !== undefined
      ? {
          dataTransferFormats,
        }
      : {}),
    ...(formats !== undefined ? { formats } : {}),
    ...(contextualInitialState
      ? {
          initialState: Reflect.apply(contextualInitialState, undefined, [
            context,
          ]),
        }
      : {}),
    ...(read !== undefined ? { read } : {}),
    ...(update !== undefined ? { update } : {}),
  });

  if (contextualInitialState === undefined) {
    markStaticPluginStage(stage);
  }

  return [stage] as const;
};

const attachPluginMethods = (
  source: MutableBasePlugin,
  familySource?: object
): MutableBasePlugin => {
  const plugin = source;
  const recreate = (next: MutableBasePlugin) =>
    attachPluginMethods(
      brandPluginDescriptor(next, familySource ?? plugin),
      familySource ?? plugin
    );
  const assertAuthoringOpen = (method: string) => {
    if (!isConfiguredPluginDescriptor(plugin)) return;

    throw new Error(
      `Plate plugin '${plugin.name}' is already configured. Call .${method}() before .configure().`
    );
  };

  Reflect.set(plugin, 'configure', (input: unknown) => {
    assertAuthoringOpen('configure');
    const next = { ...plugin } as MutableBasePlugin;
    const metadata = getPluginDescriptorMetadata(plugin);

    if (isFunction(input)) {
      setPluginDescriptorMetadata(next, {
        ...metadata,
        baseDescriptor: metadata.baseDescriptor ?? plugin,
        configured: true,
        configurationLayers: [
          ...metadata.configurationLayers,
          Object.freeze({
            kind: 'context' as const,
            value: (context: AnyBasePluginContext) => {
              const configuration = Reflect.apply(input, undefined, [context]);

              if (!isObjectRecord(configuration)) {
                throw new Error(
                  'Plate plugin .configure() callbacks must return an object.'
                );
              }
              return normalizeConfiguration(configuration);
            },
          }),
        ],
        sourceReferences: Object.freeze([...metadata.sourceReferences, plugin]),
      });
    } else {
      if (!isObjectRecord(input)) {
        throw new Error('Plate plugin .configure() values must be objects.');
      }
      const configuration = normalizeConfiguration(input);
      setPluginDescriptorMetadata(next, {
        ...metadata,
        baseDescriptor: metadata.baseDescriptor ?? plugin,
        configured: true,
        configurationLayers: [
          ...metadata.configurationLayers,
          Object.freeze({
            kind: 'object' as const,
            value: snapshotConfiguration(configuration),
          }),
        ],
        sourceReferences: Object.freeze([...metadata.sourceReferences, plugin]),
      });
    }

    const configured = recreate(next);

    if (isLazyApiSafePlugin(branded)) {
      markLazyApiSafePlugin(configured);
    }

    return configured;
  });

  Reflect.set(plugin, 'extend', (input: unknown) => {
    assertAuthoringOpen('extend');
    const next = { ...plugin } as MutableBasePlugin;
    const metadata = getPluginDescriptorMetadata(plugin);

    if (isFunction(input)) {
      setPluginDescriptorMetadata(next, {
        ...metadata,
        sourceReferences: Object.freeze([...metadata.sourceReferences, plugin]),
        stages: [
          ...metadata.stages,
          (context: AnyBasePluginContext) => {
            const contribution = Reflect.apply(input, undefined, [context]);

            if (!isObjectRecord(contribution)) {
              throw new Error(
                'Plate plugin .extend() callbacks must return an object.'
              );
            }
            assertNoPrepareDocument(contribution);
            if (!isRawPliteDescriptor(contribution)) {
              assertExtendObject(contribution);
            }

            return contribution;
          },
        ],
      });
    } else {
      if (!isObjectRecord(input)) {
        throw new Error('Plate plugin .extend() values must be objects.');
      }

      assertNoPrepareDocument(input);

      if (!isRawPliteDescriptor(input)) assertExtendObject(input);

      const contribution = freezePluginDescriptorValue(input);
      const staticStage = () => contribution;

      markStaticPluginStage(staticStage);

      setPluginDescriptorMetadata(next, {
        ...metadata,
        sourceReferences: Object.freeze([...metadata.sourceReferences, plugin]),
        stages: [...metadata.stages, staticStage],
      });
    }

    return recreate(next);
  });

  const branded = Object.freeze(
    brandPluginDescriptor(plugin, familySource)
  ) as MutableBasePlugin;

  setPluginPortalFactory(branded, createPlatePluginPortal);

  return branded;
};

const defineBasePluginRuntime = (definition: unknown): MutableBasePlugin => {
  assertBaseDefinition(definition);
  const normalizedDefinition = definition;

  const {
    api: _api,
    dataTransferFormats: _dataTransferFormats,
    formats: _formats,
    initialState,
    read: _read,
    update: _update,
    ...staticDefinition
  } = normalizedDefinition;
  const name = normalizedDefinition.name as string;
  const plugin = mergePlugins(
    {
      name,
      conflicts: [],
      dependencies: [],
      initialState: {},
      inject: {},
      inputRules: [],
      on: {},
      override: {},
      render: {},
      rules: {},
      schema: null,
      selectors: {},
      shortcuts: {},
      slots: {},
      targetPlugins: [],
    },
    {
      ...staticDefinition,
      ...(initialState === undefined || typeof initialState === 'function'
        ? {}
        : { initialState }),
    }
  ) as unknown as MutableBasePlugin;

  setPluginDescriptorMetadata(plugin, {
    configured: false,
    configurationLayers: Object.freeze([]),
    htmlMappingContributions: Object.freeze([]),
    resolved: false,
    sourceReferences: Object.freeze([]),
    stages: createInitialStage(normalizedDefinition),
  });

  plugin.targetPlugins = Object.freeze([...plugin.targetPlugins]);

  return attachPluginMethods(plugin);
};

export function createBasePlugin(
  name: string,
  definition: unknown
): AnyBasePlugin {
  if (typeof name !== 'string' || name.length === 0) {
    throw new Error('Plate plugins require a non-empty name.');
  }
  if (!PLUGIN_NAME_PATTERN.test(name)) {
    throw new Error(
      `Plate plugin name "${name}" must be a human-readable camelCase identifier.`
    );
  }
  if (!isObjectRecord(definition)) {
    throw new Error('Plate plugin definitions must be objects.');
  }
  if (Object.hasOwn(definition, 'name')) {
    throw new Error(
      'Plate plugin identity is positional. Remove `name` from the definition.'
    );
  }

  return defineBasePluginRuntime({ ...definition, name });
}
