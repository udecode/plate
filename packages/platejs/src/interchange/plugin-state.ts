import { type CompiledPlugins, pluginStoreFacet } from '../core';

/** The state that a plugin starts with in an editor, for a conversion without one. */
export const startingPluginState = (
  plugins: CompiledPlugins,
  key: string
): Readonly<Record<string, unknown>> => {
  const initial = plugins.getFacet(pluginStoreFacet).get(key)?.initialState;

  return (
    (typeof initial === 'function'
      ? initial(plugins.pluginOptions.get(key))
      : initial) ?? {}
  );
};
