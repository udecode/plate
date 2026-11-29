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
  type PlatePluginSourceGroups,
  type PlatePluginSourceInput,
  snapshotPlatePluginSources,
} from './pluginDescriptorSnapshot';
import {
  clearPluginStores,
  createPluginStateSnapshot,
  createPluginStore,
  setPluginStore,
  snapshotPluginState,
} from './pluginStore';
import { resolveAndSortPlugins } from './resolvePluginGraph';

export type { PlatePluginSourceGroups };
export {
  collectPlatePluginSourceCandidates,
  createPlateModelPublication,
  createPlateRuntimePlugins,
  snapshotPlatePluginSources,
};

const resolvePluginStores = (editor: Editor) => {
  getPlateRuntime(editor).pluginList.forEach((plugin) => {
    const base = createZustandStore(snapshotPluginState(plugin.initialState), {
      mutative: true,
      name: plugin.name,
    });
    const store = createPluginStore(editor, plugin, base, plugin.selectors);

    setPluginStore(editor, plugin, store);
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
  const snapshotState = createPluginStateSnapshot();

  resolvedPlugins.forEach((plugin) => {
    plugin.initialState = snapshotState(plugin.initialState);
  });

  applyPluginsToEditor(editor, resolvedPlugins);

  resolvePluginStores(editor);

  return editor;
};
