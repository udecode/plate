import { type CompiledPlugins, pluginStoreFacet } from '../core';

/** The state that a plugin starts with in an editor, for a conversion without one. */
export const startingPluginState = (
  plugins: CompiledPlugins,
  key: string
): Readonly<Record<string, unknown>> => {
  const merged: Record<string, unknown> = {};
  const specs = plugins.getFacet(pluginStoreFacet);
  const opts = plugins.options.get(key) ?? {};
  for (let i = specs.length - 1; i >= 0; i -= 1) {
    const spec = specs[i];
    if (spec.key !== key || !spec.initialState) continue;
    const raw =
      typeof spec.initialState === 'function'
        ? spec.initialState(opts)
        : spec.initialState;
    if (raw && typeof raw === 'object') Object.assign(merged, raw);
  }
  return merged;
};
