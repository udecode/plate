import type { AnyBasePlugin, BasePlugins, Editor } from '../../lib';
import { getPlateModelPublication, getPlateRuntime } from './compilePlateModel';
import { createMutableResolvedInputRulesMeta } from './compilePluginInputMaps';
import {
  createMutablePlatePluginCache,
  createPlateModelPublication,
} from './createPlateModelPublication';
import { createPlateRuntimePlugins } from './createPlateRuntimePlugins';
import { setPlateRuntimeCandidate } from './plateRuntime';
import {
  collectPlatePluginSourceCandidates,
  type PlatePluginSourceInput,
  snapshotPlatePluginSources,
} from './pluginDescriptorSnapshot';
import {
  clearPluginStores,
  createPluginStateSnapshot,
  setLazyPluginStoreMap,
} from './pluginStore';
import { isStaticResolvedPlugin } from './resolvePlugin';
import {
  isStaticResolvedPluginList,
  resolveAndSortPlugins,
} from './resolvePluginGraph';

const SNAPSHOTTED_STATIC_PLUGIN_LISTS = new WeakSet<object>();
const SNAPSHOTTED_STATIC_PLUGINS = new WeakSet<AnyBasePlugin>();
const STATIC_PLUGINS_BY_NAME = new WeakMap<
  object,
  Record<string, AnyBasePlugin>
>();
const VERIFIED_STATIC_PLUGIN_STORES = new WeakSet<object>();

export {
  collectPlatePluginSourceCandidates,
  createPlateModelPublication,
  createPlateRuntimePlugins,
  snapshotPlatePluginSources,
};

const resolvePluginStores = (editor: Editor, isStaticList: boolean) => {
  const runtime = getPlateRuntime(editor);
  const { pluginList, plugins } = runtime;

  if (!isStaticList || !VERIFIED_STATIC_PLUGIN_STORES.has(pluginList)) {
    for (const plugin of pluginList) {
      const state = plugin.initialState as Record<string, unknown>;
      const { selectors } = plugin;

      for (const key in selectors) {
        if (Object.hasOwn(selectors, key) && Object.hasOwn(state, key)) {
          throw new Error(
            `Plate plugin "${plugin.name}" defines "${key}" as both state and selector.`
          );
        }
      }
    }
    if (isStaticList) {
      VERIFIED_STATIC_PLUGIN_STORES.add(pluginList);
    }
  }

  setLazyPluginStoreMap(editor, plugins);
};

const applyPluginsToEditor = (
  editor: Editor,
  plugins: BasePlugins,
  isStaticList: boolean
) => {
  const runtime = getPlateRuntime(editor);
  let pluginsByName = isStaticList
    ? STATIC_PLUGINS_BY_NAME.get(plugins)
    : undefined;

  if (!pluginsByName) {
    pluginsByName = Object.create(null) as Record<string, AnyBasePlugin>;
    for (const plugin of plugins) {
      pluginsByName[plugin.name] = plugin;
    }
    if (isStaticList) {
      Object.freeze(pluginsByName);
      STATIC_PLUGINS_BY_NAME.set(plugins, pluginsByName);
    }
  }

  setPlateRuntimeCandidate(editor, {
    ...runtime,
    pluginList: plugins,
    plugins: pluginsByName,
  });
};

/**
 * Initialize and configure the editor's plugin system. This function sets up
 * the editor's plugins, resolving core and custom plugins, and applying any
 * overrides specified in the plugins.
 */
export const resolvePlugins = (
  editor: Editor,
  sources: PlatePluginSourceInput = [],
  precomputedCandidates?: readonly AnyBasePlugin[]
) => {
  if (getPlateModelPublication(editor)) {
    throw new Error(
      'Plate plugins are fixed after model publication. Configure plugin `initialState` before creating the editor.'
    );
  }

  clearPluginStores(editor);
  const pluginCache = createMutablePlatePluginCache();

  setPlateRuntimeCandidate(editor, {
    genericElementToggles: Object.freeze([]),
    inputRules: createMutableResolvedInputRulesMeta(),
    pluginCache,
    pluginList: [],
    plugins: Object.create(null),
    shortcutTable: [],
    shortcuts: Object.create(null),
    updateMethods: Object.freeze(Object.create(null)),
  });
  const resolvedPlugins = resolveAndSortPlugins(
    editor,
    sources,
    precomputedCandidates
  );
  const isStaticList = isStaticResolvedPluginList(resolvedPlugins);

  if (!isStaticList || !SNAPSHOTTED_STATIC_PLUGIN_LISTS.has(resolvedPlugins)) {
    const snapshotState = createPluginStateSnapshot();

    resolvedPlugins.forEach((plugin) => {
      if (
        isStaticResolvedPlugin(plugin) &&
        SNAPSHOTTED_STATIC_PLUGINS.has(plugin)
      ) {
        return;
      }
      plugin.initialState = snapshotState(plugin.initialState);
      if (isStaticResolvedPlugin(plugin)) {
        SNAPSHOTTED_STATIC_PLUGINS.add(plugin);
      }
    });
    if (isStaticList) {
      SNAPSHOTTED_STATIC_PLUGIN_LISTS.add(resolvedPlugins);
    }
  }

  applyPluginsToEditor(editor, resolvedPlugins, isStaticList);

  resolvePluginStores(editor, isStaticList);

  return editor;
};
