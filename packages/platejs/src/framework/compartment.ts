import { definePlugin as _defineCorePlugin } from '../core/define-plugin';
import type { PluginCompartmentValue } from './editor-types';

/** Creates a keyed compartment factory for dynamically reconfigurable plugins. */
export function definePluginCompartment<const TKey extends string>(
  key: TKey
): Readonly<{
  readonly key: TKey;
  readonly of: <const TInput = import('../core').AnyPlugin>(
    input: TInput
  ) => PluginCompartmentValue<TKey, TInput>;
}> {
  if (!key) {
    throw new Error('Editor plugin compartment key cannot be empty.');
  }
  const cache = new WeakMap<object, PluginCompartmentValue<TKey, any>>();
  const compartmentKey = `compartment:${key}` as const;

  return Object.freeze({
    key,
    of<const TInput = import('../core').AnyPlugin>(
      input: TInput
    ): PluginCompartmentValue<TKey, TInput> {
      if (typeof input === 'object' && input !== null) {
        const cached = cache.get(input);
        if (cached) return cached as PluginCompartmentValue<TKey, TInput>;
      }
      const descriptor = _defineCorePlugin({
        key: compartmentKey,
        options: { input },
      }) as unknown as PluginCompartmentValue<TKey, TInput>;
      if (typeof input === 'object' && input !== null) {
        cache.set(input, descriptor);
      }
      return descriptor;
    },
  });
}
