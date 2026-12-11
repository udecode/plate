import type {
  AnyEditor as Editor,
  PluginApiFactoryContext,
  PluginApiMap,
  PluginDefinitionInput,
  PluginPoint,
  PluginReference,
} from '../interfaces/editor';
import { getDefined } from '../internal/get-defined';
import { getEditorRuntimeOwner, getEditorRuntimeRoot } from './editor-runtime';
import {
  assertSynchronousLifecycleResult,
  CANONICAL_PLUGINS,
  getPluginState,
  isPlugin,
  PLUGIN_PORTAL_FACTORIES,
  type PluginPortalFactory,
  type PluginRecord,
  type PluginRuntimeDefinition,
  resolveInstalledPlugin,
} from './plugin-definition';
import { createPluginUpdateProxy } from './plugin-dispatch';
import {
  getConfiguredPluginRegistry,
  getPluginDescriptorAliases,
  getPluginRegistry,
  getRegistryContributions,
  type PluginRegistry,
  resolvePluginByDescriptor,
} from './plugin-registry';
import { toPublicRoot } from './public-root';

const PLUGIN_PORTAL_CANDIDATES = new WeakMap<
  object,
  ReadonlyMap<PluginReference, PluginPortalFactory>
>();
export const CANDIDATE_PLUGIN_APIS = new WeakMap<
  Editor,
  ReadonlyMap<PluginReference, PluginApiMap>
>();
export const CANDIDATE_PLUGIN_API_VALUES = new WeakMap<
  Editor,
  Map<string, unknown>
>();

export const createPluginApiFactoryContext = <TEditor extends Editor>(
  editor: TEditor,
  registry: PluginRegistry<TEditor>
) =>
  Object.freeze({
    editor: editor as PluginApiFactoryContext<TEditor>['editor'],
    getContributions: <TValue>(point: PluginPoint<TValue>) =>
      getRegistryContributions(registry, point),
    root: toPublicRoot(getEditorRuntimeRoot(editor)),
  }) satisfies PluginApiFactoryContext<TEditor>;

const LAZY_PLUGIN_API = Symbol.for('editor.plugin.lazyApi');
const MULTI_GROUP_API = Symbol.for('editor.plugin.multiGroupApi');
const FOLDED_KERNEL_MEMBERS = Symbol.for('editor.plugin.foldedMembers');
const FOLDED_MEMBER = Symbol.for('editor.plugin.foldedMember');

const assertPluginApiObject = (value: unknown, pluginName?: string) => {
  const label = pluginName
    ? `Editor plugin "${pluginName}" API`
    : 'Editor plugin API';

  assertSynchronousLifecycleResult(value, label);
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must return an object.`);
  }

  return value as Record<string, unknown>;
};

const unwrapLazyPluginApi = (value: unknown, pluginName?: string): unknown => {
  if (typeof value === 'object' && value !== null) {
    const materialize = Reflect.get(value, LAZY_PLUGIN_API);

    if (typeof materialize === 'function') {
      return assertPluginApiObject(materialize(), pluginName);
    }
  }

  return value;
};

export const resolvePluginApi = <TEditor extends Editor>(
  plugin: PluginRuntimeDefinition,
  context?: PluginApiFactoryContext<TEditor>
) => {
  if (plugin.api !== undefined && !context) {
    throw new Error(
      `Editor plugin "${plugin.name}" API factory requires a candidate context.`
    );
  }

  if (plugin.api === undefined) return Object.freeze({});
  const api = assertPluginApiObject(
    getDefined(plugin.api as PluginDefinitionInput<TEditor>['api'])(
      getDefined(context)
    ),
    plugin.name
  );

  if (Reflect.get(api, MULTI_GROUP_API) === true) {
    return Object.isFrozen(api) ? api : Object.freeze({ ...api });
  }

  return Object.freeze({
    [plugin.name]: Reflect.get(api, LAZY_PLUGIN_API)
      ? api
      : Object.freeze({ ...api }),
  });
};

type PluginPortalCandidateEntry = Readonly<{
  createPortal: PluginPortalFactory;
  descriptor: PluginReference;
  sources?: readonly PluginReference[];
}>;

const putPortalCandidate = (
  candidates: Map<PluginReference, PluginPortalFactory>,
  descriptor: PluginReference,
  createPortal: PluginPortalFactory
) => {
  const existing = candidates.get(descriptor);

  if (existing && existing !== createPortal) {
    throw new Error(
      `Editor plugin descriptor "${descriptor.name}" has multiple candidate portal owners.`
    );
  }
  candidates.set(descriptor, createPortal);
};

/** @internal */
export const withPluginPortalCandidates = <T>(
  editor: Editor,
  entries:
    | readonly PluginPortalCandidateEntry[]
    | ReadonlyMap<PluginReference, PluginPortalFactory>,
  run: () => T
): T => {
  const owner = getEditorRuntimeOwner(editor);
  const previous = PLUGIN_PORTAL_CANDIDATES.get(owner);
  let candidates: ReadonlyMap<PluginReference, PluginPortalFactory>;

  if (!Array.isArray(entries) && !previous) {
    candidates = entries as ReadonlyMap<PluginReference, PluginPortalFactory>;
  } else {
    const merged = new Map(previous);

    if (Array.isArray(entries)) {
      for (const entry of entries) {
        putPortalCandidate(merged, entry.descriptor, entry.createPortal);
        for (const source of entry.sources ?? []) {
          putPortalCandidate(merged, source, entry.createPortal);
        }
      }
    } else {
      for (const [descriptor, createPortal] of entries as ReadonlyMap<
        PluginReference,
        PluginPortalFactory
      >) {
        putPortalCandidate(merged, descriptor, createPortal);
      }
    }
    candidates = merged;
  }

  PLUGIN_PORTAL_CANDIDATES.set(owner, candidates);
  try {
    return run();
  } finally {
    if (previous) PLUGIN_PORTAL_CANDIDATES.set(owner, previous);
    else PLUGIN_PORTAL_CANDIDATES.delete(owner);
  }
};

const createPluginUpdatePortal = (
  editor: Editor,
  pluginName: string,
  expectedPlugin?: PluginReference
): unknown =>
  createPluginUpdateProxy({
    editor,
    resolveOwner: () => {
      if (
        expectedPlugin &&
        getCandidatePluginApi(editor, expectedPlugin) === undefined &&
        resolveInstalledPlugin(editor, expectedPlugin) === undefined
      ) {
        throw new Error(
          `Editor plugin "${pluginName}" descriptor is no longer installed.`
        );
      }

      return pluginName;
    },
  });

/** Associate an owner-specific portal projection with one nominal descriptor. */
export const setPluginPortalFactory = (
  descriptor: PluginReference,
  createPortal: PluginPortalFactory
) => {
  if (!isPlugin(descriptor)) {
    throw new Error(
      'Editor plugin portal factories require a shared nominal descriptor.'
    );
  }
  const existing = PLUGIN_PORTAL_FACTORIES.get(descriptor);

  if (existing && existing !== createPortal) {
    throw new Error(
      `Editor plugin descriptor "${descriptor.name}" has multiple portal owners.`
    );
  }
  PLUGIN_PORTAL_FACTORIES.set(descriptor, createPortal);
};

/**
 * Read an API map while a detached candidate is compiling.
 *
 * @internal
 */
export const getCandidatePluginApi = (
  editor: Editor,
  plugin: PluginReference
) => {
  if (!CANONICAL_PLUGINS.has(plugin)) return undefined;
  const apis = CANDIDATE_PLUGIN_APIS.get(getEditorRuntimeOwner(editor));

  if (!apis) return undefined;
  const direct = apis.get(plugin);

  if (direct !== undefined) return direct;
  const canonical = getPluginDescriptorAliases(editor)?.get(plugin);

  return canonical ? apis.get(canonical) : undefined;
};

/**
 * Read one API group resolved earlier in the active candidate.
 *
 * @internal
 */
export const getCandidateEditorApiValue = (
  editor: Editor,
  name: string
): unknown => {
  const owner = getEditorRuntimeOwner(editor);
  const indexed = CANDIDATE_PLUGIN_API_VALUES.get(owner);

  if (indexed) return unwrapLazyPluginApi(indexed.get(name), name);

  const candidateApis = CANDIDATE_PLUGIN_APIS.get(owner);

  if (!candidateApis) return undefined;
  for (const api of candidateApis.values()) {
    if (Object.hasOwn(api, name)) return unwrapLazyPluginApi(api[name], name);
  }

  return undefined;
};

const resolveEditorApiCapability = (capabilities: readonly unknown[]) => {
  if (capabilities.length === 1) {
    return unwrapLazyPluginApi(capabilities[0]);
  }

  const unwrapped = capabilities.map((capability) =>
    unwrapLazyPluginApi(capability)
  );

  if (
    unwrapped.every(
      (capability) =>
        typeof capability === 'object' &&
        capability !== null &&
        !Array.isArray(capability)
    )
  ) {
    return Object.freeze(Object.assign({}, ...unwrapped));
  }

  return unwrapped.at(-1);
};

/**
 * Resolve plugin APIs against a root-scoped editor view.
 *
 * @internal
 */
export const createEditorViewPluginApis = <TEditor extends Editor>(
  editor: TEditor,
  source: Editor
): Pick<TEditor, 'api' | 'plugin'> => {
  let cachedRegistry: PluginRegistry | undefined;
  let cachedConfiguredRegistry:
    | ReturnType<typeof getConfiguredPluginRegistry>
    | undefined;
  let cachedRecords: ReadonlyMap<string, PluginRecord> | undefined;
  let cachedConfigurationRevision = -1;
  let apiGroups = new Map<string, unknown[]>();
  let descriptorApis = new Map<PluginReference, PluginApiMap>();

  const refresh = () => {
    const registry = getPluginRegistry(source);
    const configuredRegistry = getConfiguredPluginRegistry(source);
    const { records } = getPluginState(getEditorRuntimeOwner(source));
    // Read the revision directly: building the compiled configuration sorts
    // every plugin, and plugin portals refresh on every lookup.
    const { configurationRevision } = configuredRegistry;

    if (
      registry === cachedRegistry &&
      configuredRegistry === cachedConfiguredRegistry &&
      records === cachedRecords &&
      configurationRevision === cachedConfigurationRevision
    ) {
      return;
    }

    const previousRegistry = cachedRegistry;
    const previousConfiguredRegistry = cachedConfiguredRegistry;
    const previousRecords = cachedRecords;
    const previousConfigurationRevision = cachedConfigurationRevision;
    const previousApiGroups = apiGroups;
    const previousDescriptorApis = descriptorApis;

    cachedRegistry = registry;
    cachedConfiguredRegistry = configuredRegistry;
    cachedRecords = records;
    cachedConfigurationRevision = configurationRevision;
    apiGroups = new Map();
    descriptorApis = new Map();

    try {
      for (const descriptor of registry.dependencyOrder) {
        if (registry.plugins.get(descriptor.name)?.descriptor !== descriptor) {
          continue;
        }
        const record = records.get(descriptor.name);

        if (!record || record.descriptor !== descriptor) continue;

        const pluginApi =
          record.definition.api === undefined
            ? {}
            : editor === record.editor && record.api !== null
              ? record.api
              : resolvePluginApi(
                  record.definition,
                  createPluginApiFactoryContext(
                    editor,
                    registry as PluginRegistry<TEditor>
                  )
                );

        descriptorApis.set(descriptor, pluginApi);
        const foldedMembers = Reflect.get(
          record.definition,
          FOLDED_KERNEL_MEMBERS
        );

        if (
          Array.isArray(foldedMembers) &&
          Reflect.get(pluginApi, MULTI_GROUP_API) === true
        ) {
          for (const member of foldedMembers as ReadonlyArray<{
            descriptor: PluginReference;
          }>) {
            descriptorApis.set(member.descriptor, pluginApi);
          }
        }

        for (const [name, value] of Object.entries(pluginApi)) {
          const values = apiGroups.get(name) ?? [];

          values.push(...(Array.isArray(value) ? value : [value]));
          apiGroups.set(name, values);
        }
      }
    } catch (error) {
      cachedRegistry = previousRegistry;
      cachedConfiguredRegistry = previousConfiguredRegistry;
      cachedRecords = previousRecords;
      cachedConfigurationRevision = previousConfigurationRevision;
      apiGroups = previousApiGroups;
      descriptorApis = previousDescriptorApis;
      throw error;
    }
  };
  const resolveValue = (installedName: string, installedApi: PluginApiMap) => {
    const capability = unwrapLazyPluginApi(
      installedApi[installedName],
      installedName
    );

    if (capability === undefined) {
      throw new Error(
        `Editor plugin "${installedName}" does not expose an API.`
      );
    }

    return capability;
  };
  const createPortal = (
    requested: PluginReference,
    enforceIdentity: boolean
  ) => {
    const candidatePortal = PLUGIN_PORTAL_CANDIDATES.get(
      getEditorRuntimeOwner(source)
    )?.get(requested);

    if (candidatePortal) {
      return candidatePortal(editor, requested);
    }
    const registered = resolvePluginByDescriptor(
      source,
      getPluginRegistry(source),
      requested
    );
    const record = registered
      ? getPluginState(getEditorRuntimeOwner(source)).records.get(
          registered.name
        )
      : undefined;

    if (record?.createPortal && record.descriptor === requested) {
      return record.createPortal(editor, requested);
    }
    const foldedPortal = registered
      ? (
          Reflect.get(registered, FOLDED_MEMBER) as
            | { createPortal?: PluginPortalFactory }
            | undefined
        )?.createPortal
      : undefined;

    if (foldedPortal && registered?.descriptor === requested) {
      return foldedPortal(editor, requested);
    }
    const authoredPortal = PLUGIN_PORTAL_FACTORIES.get(requested);

    if (authoredPortal) {
      return authoredPortal(editor, requested);
    }
    const installedName = requested.name;
    const installedAtCreation =
      getCandidatePluginApi(editor, requested) !== undefined ||
      resolveInstalledPlugin(source, requested) !== undefined;
    const update = createPluginUpdatePortal(
      editor,
      installedName,
      enforceIdentity ? requested : undefined
    );
    const assertCurrentDescriptor = () => {
      if (
        enforceIdentity &&
        getCandidatePluginApi(editor, requested) === undefined &&
        resolveInstalledPlugin(source, requested) === undefined
      ) {
        throw new Error(
          installedAtCreation
            ? `Editor plugin "${installedName}" descriptor is no longer installed.`
            : `Editor plugin "${installedName}" is not installed on this editor.`
        );
      }
    };

    return Object.freeze({
      get installed() {
        return (
          getCandidatePluginApi(editor, requested) !== undefined ||
          resolveInstalledPlugin(source, requested) !== undefined
        );
      },
      get api() {
        const candidateApi = getCandidatePluginApi(editor, requested);

        if (candidateApi) return resolveValue(installedName, candidateApi);

        assertCurrentDescriptor();
        refresh();
        const installed =
          getPluginRegistry(source).plugins.get(installedName)?.descriptor;

        if (!installed) {
          throw new Error(
            `Editor plugin "${installedName}" is not installed on this editor.`
          );
        }
        return resolveValue(installedName, descriptorApis.get(installed) ?? {});
      },
      get read() {
        assertCurrentDescriptor();
        const capability = Reflect.get(editor.read, installedName);

        if (capability === undefined) {
          throw new Error(
            `Editor plugin "${installedName}" does not expose read methods.`
          );
        }

        return capability;
      },
      get update() {
        assertCurrentDescriptor();
        return update;
      },
    });
  };
  const api = new Proxy(Object.create(null) as Record<string, unknown>, {
    get(_target, property) {
      if (typeof property !== 'string') return undefined;
      const candidateValue = getCandidateEditorApiValue(editor, property);

      if (candidateValue !== undefined) return candidateValue;

      refresh();
      const values = apiGroups.get(property);

      return values?.length ? resolveEditorApiCapability(values) : undefined;
    },
  }) as TEditor['api'];
  const pluginPortal = ((plugin: PluginReference) => {
    if (!isPlugin(plugin)) {
      throw new TypeError(
        'Editor plugin lookup requires a descriptor created by definePlugin.'
      );
    }

    return createPortal(plugin, true);
  }) as unknown as TEditor['plugin'];

  return Object.freeze({ api, plugin: pluginPortal });
};
