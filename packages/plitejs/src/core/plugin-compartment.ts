import type {
  PluginDependencyContractReference,
  PluginInput,
  PluginReference,
} from '../interfaces/editor';
import type { SchemaPluginsOf } from '../interfaces/schema';
import { definePlugin } from './plugin-definition';
import type { EditorSchemaPluginProvider } from './schema-source.internal';

declare const PLUGIN_COMPARTMENT: unique symbol;

const PLUGIN_COMPARTMENTS = new WeakSet<object>();
const PLUGIN_COMPARTMENT_INPUTS = new WeakMap<object, PluginInput>();
const PLUGIN_COMPARTMENT_OWNERS = new WeakMap<object, PluginCompartment>();

/**
 * Nominal plugin descriptor binding one compartment key to a replaceable plugin
 * input. Replaceable capabilities stay out of the editor's guaranteed static
 * groups and are read through `editor.plugin(...)` or `tx.plugins.has(...)`,
 * while initial schema declarations still feed `initialValue` inference.
 */
export type PluginCompartmentValue<
  TKey extends string,
  TInput extends PluginInput,
> = PluginDependencyContractReference<
  Readonly<{
    direct: Readonly<{ name: `compartment:${TKey}` }>;
    installed: never;
  }>
> &
  PluginReference &
  EditorSchemaPluginProvider<() => SchemaPluginsOf<TInput>> & {
    name: `compartment:${TKey}`;
  };

/**
 * Nominal handle for a replaceable plugin region created by
 * `definePluginCompartment`.
 */
export type PluginCompartment<TKey extends string = string> = Readonly<{
  readonly [PLUGIN_COMPARTMENT]: true;
  key: TKey;
  of: <const TInput extends PluginInput>(
    input: TInput
  ) => PluginCompartmentValue<TKey, TInput>;
}>;

/**
 * Check whether a value is a nominal compartment created by
 * `definePluginCompartment`.
 *
 * @internal
 */
export const isPluginCompartment = (
  value: unknown
): value is PluginCompartment =>
  typeof value === 'object' && value !== null && PLUGIN_COMPARTMENTS.has(value);

/**
 * Read the configured input owned by a nominal compartment descriptor.
 *
 * @internal
 */
export const getPluginCompartmentInput = (
  plugin: PluginReference
): PluginInput | undefined => PLUGIN_COMPARTMENT_INPUTS.get(plugin);

/**
 * Read the compartment handle that minted a compartment descriptor.
 *
 * @internal
 */
export const getPluginCompartmentOwner = (
  plugin: PluginReference
): PluginCompartment | undefined => PLUGIN_COMPARTMENT_OWNERS.get(plugin);

/**
 * Define a named plugin compartment that can be replaced as one atomic unit
 * inside an update via `tx.plugins.reconfigure`.
 */
export const definePluginCompartment = <const TKey extends string>(
  key: TKey
): PluginCompartment<TKey> => {
  if (!key) throw new Error('Editor plugin compartment key cannot be empty.');
  const values = new WeakMap<object, PluginReference>();

  const compartment = Object.freeze({
    key,
    of<const TInput extends PluginInput>(input: TInput) {
      const known = values.get(input);

      if (known) {
        return known as unknown as PluginCompartmentValue<TKey, TInput>;
      }
      const plugin = definePlugin(`compartment:${key}`, {});

      PLUGIN_COMPARTMENT_INPUTS.set(plugin, input);
      PLUGIN_COMPARTMENT_OWNERS.set(
        plugin,
        compartment as unknown as PluginCompartment
      );
      values.set(input, plugin);

      return plugin as unknown as PluginCompartmentValue<TKey, TInput>;
    },
  }) as unknown as PluginCompartment<TKey>;

  PLUGIN_COMPARTMENTS.add(compartment);

  return compartment;
};
