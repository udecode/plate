import type { Plugin } from './facet';
import { definePlugin } from './plugin';
import type { PluginCompartmentValue } from './public-types';

/** Creates a keyed compartment factory for dynamically reconfigurable plugins. */
export function definePluginCompartment<const TKey extends string>(
  key: TKey
): Readonly<{
  readonly key: TKey;
  readonly of: <const TInput = Plugin>(
    input: TInput
  ) => PluginCompartmentValue<TKey, TInput>;
}> {
  if (!key) throw new Error('Editor plugin compartment key cannot be empty.');
  const cache = new WeakMap<object, PluginCompartmentValue<TKey, any>>();
  const cKey = `compartment:${key}` as const;
  return Object.freeze({
    key,
    of<const TInput = Plugin>(input: TInput) {
      const obj = typeof input === 'object' && input !== null ? input : null;
      const hit = obj && cache.get(obj);
      if (hit) return hit as PluginCompartmentValue<TKey, TInput>;
      const desc = definePlugin({
        key: cKey,
        options: { input },
        build: ({ options }) =>
          options.input ? [options.input as Plugin] : [],
      }) as unknown as PluginCompartmentValue<TKey, TInput>;
      if (obj) cache.set(obj, desc);
      return desc;
    },
  });
}
