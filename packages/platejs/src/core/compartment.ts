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
  if (!key) {
    throw new Error('Editor plugin compartment key cannot be empty.');
  }
  const cache = new WeakMap<object, PluginCompartmentValue<TKey, any>>();
  const compartmentKey = `compartment:${key}` as const;

  return Object.freeze({
    key,
    of<const TInput = Plugin>(
      input: TInput
    ): PluginCompartmentValue<TKey, TInput> {
      if (typeof input === 'object' && input !== null) {
        const cached = cache.get(input);
        if (cached) return cached as PluginCompartmentValue<TKey, TInput>;
      }
      const descriptor = definePlugin({
        key: compartmentKey,
        options: { input },
        build: ({ options }) =>
          options.input ? [options.input as Plugin] : [],
      }) as unknown as PluginCompartmentValue<TKey, TInput>;
      if (typeof input === 'object' && input !== null) {
        cache.set(input, descriptor);
      }
      return descriptor;
    },
  });
}

/** Priority tier for static and dynamic facet slot contributions. */
export type FacetPrecedence = 'default' | 'fallback' | 'high' | 'low';

/** Lightweight facet slot token supporting static values and compartment reconfiguration. */
export interface FacetSlot<TIn, TOut = readonly TIn[]> {
  readonly combine: (values: readonly TIn[]) => TOut;
  readonly key: string;
  readonly of: (
    value: TIn,
    prec?: FacetPrecedence
  ) => Readonly<{
    readonly facet: FacetSlot<TIn, TOut>;
    readonly prec: FacetPrecedence;
    readonly value: TIn;
  }>;
  readonly static: boolean;
}

/** Defines a typed static or dynamic facet slot for plugin configuration. */
export function defineFacetSlot<TIn, TOut = readonly TIn[]>(spec: {
  readonly combine?: (values: readonly TIn[]) => TOut;
  readonly key: string;
  readonly static?: boolean;
}): FacetSlot<TIn, TOut> {
  const combine =
    spec.combine ?? ((values: readonly TIn[]) => values as unknown as TOut);
  const slot: FacetSlot<TIn, TOut> = Object.freeze({
    combine,
    key: spec.key,
    of: (value: TIn, prec: FacetPrecedence = 'default') =>
      Object.freeze({ facet: slot, prec, value }),
    static: spec.static ?? false,
  });
  return slot;
}
