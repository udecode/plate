import { getOrInit } from './plugin-utils';
import type { CompiledKit } from './plugins';

const resolveProperty = Symbol('resolvePluginProperty');
const pluginPrototypes = new WeakMap<CompiledKit, Map<object, object>>();

export function withPluginProperties<T extends object>(
  surface: T,
  resolve: (key: string) => unknown
): T {
  return Object.defineProperty(surface, resolveProperty, {
    get: () => resolve,
  });
}

/** Rebinding the prototype also drops getters for plugins removed from a kit. */
export function refreshPluginProperties<T extends object | null | undefined>(
  surface: T,
  kit: CompiledKit
): T {
  if (!surface || !Object.hasOwn(surface, resolveProperty)) return surface;
  const base =
    typeof surface === 'function'
      ? Object.getPrototypeOf(withPluginProperties)
      : Object.prototype;
  const prototypes = getOrInit(
    pluginPrototypes,
    kit,
    () => new Map<object, object>()
  );
  const prototype = getOrInit(prototypes, base, () => {
    const next = Object.create(base) as object;
    for (const key of kit.pluginsByKey.keys()) {
      if (key in base || key === 'then' || key === 'toJSON') continue;
      Object.defineProperty(next, key, {
        get(this: { [resolveProperty]: (name: string) => unknown }) {
          return this[resolveProperty](key);
        },
      });
    }
    return next;
  });
  Object.setPrototypeOf(surface, prototype);
  return surface;
}
