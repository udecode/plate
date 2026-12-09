import type { AnyBasePlugin, BasePlugins, Editor } from '../../lib';
import { createZustandStore } from '../../lib/libs/zustand';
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
  createPluginStore,
  setLazyPluginStore,
  snapshotPluginState,
} from './pluginStore';
import { isStaticResolvedPlugin } from './resolvePlugin';
import {
  isStaticResolvedPluginList,
  resolveAndSortPlugins,
} from './resolvePluginGraph';

const SNAPSHOTTED_STATIC_PLUGIN_LISTS = new WeakSet<object>();
const SNAPSHOTTED_STATIC_PLUGINS = new WeakSet<AnyBasePlugin>();

export {
  collectPlatePluginSourceCandidates,
  createPlateModelPublication,
  createPlateRuntimePlugins,
  snapshotPlatePluginSources,
};

const resolvePluginStores = (editor: Editor) => {
  getPlateRuntime(editor).pluginList.forEach((plugin) => {
    const state = plugin.initialState as Record<string, unknown>;
    const { selectors } = plugin;

    for (const key in selectors) {
      if (Object.hasOwn(selectors, key) && Object.hasOwn(state, key)) {
        throw new Error(
          `Plate plugin "${plugin.name}" defines "${key}" as both state and selector.`
        );
      }
    }

    setLazyPluginStore(
      editor,
      plugin,
      () => {
        const base = createZustandStore(
          snapshotPluginState(plugin.initialState),
          {
            name: plugin.name,
          }
        );

        return createPluginStore(editor, plugin, base, plugin.selectors);
      },
      plugin.initialState
    );
  });
};

const applyPluginsToEditor = (editor: Editor, plugins: BasePlugins) => {
  const runtime = getPlateRuntime(editor);
  const pluginsByName: Record<string, AnyBasePlugin> = Object.create(null);

  plugins.forEach((plugin) => {
    pluginsByName[plugin.name] = plugin;
  });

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
  sources: PlatePluginSourceInput = []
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
  const resolvedPlugins = resolveAndSortPlugins(editor, sources);

  if (
    !isStaticResolvedPluginList(resolvedPlugins) ||
    !SNAPSHOTTED_STATIC_PLUGIN_LISTS.has(resolvedPlugins)
  ) {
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
    if (isStaticResolvedPluginList(resolvedPlugins)) {
      SNAPSHOTTED_STATIC_PLUGIN_LISTS.add(resolvedPlugins);
    }
  }

  applyPluginsToEditor(editor, resolvedPlugins);

  resolvePluginStores(editor);

  return editor;
};
