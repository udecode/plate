import type { CompiledPlugins } from './plugin';
import { compiledOf, type Reader } from './reader';

/** Where a value goes among the others: `highest` first, `lowest` last. */
export type Precedence = 'highest' | 'high' | 'default' | 'low' | 'lowest';

/** Something plugins add values to. `combine` makes one value of them, in the order of their precedence. */
export interface Facet<In, Out = readonly In[]> {
  readonly name: string;
  combine(values: readonly In[], plugins: CompiledPlugins): Out;
  /** What comes along with the first value, such as the code that reads them. An app that gives no value never loads it. */
  readonly brings?: (() => Plugin) | undefined;
}
/** Atomic facet provision node emitted by `provide(...)`. */
export interface FacetNode {
  readonly kind: 'facet';
  readonly facet: Facet<unknown, unknown>;
  readonly value: unknown;
  readonly precedence: Precedence;
}
/** Unconfigured plugin definition node emitted by `definePlugin(...)`. */
export interface DefinitionNode {
  readonly kind: 'plugin';
  readonly key: string;
}
/** Configured plugin node created by calling `.configure(...)` on a plugin. */
export interface ConfiguredNode {
  readonly kind: 'configured';
  readonly key: string;
  readonly plugin: DefinitionNode;
  readonly options: Readonly<Record<string, unknown>>;
}
/** Union of single plugin graph nodes accepted by `compilePlugins`. */
export type PluginNode = FacetNode | DefinitionNode | ConfiguredNode;
/** What an editor takes: a plugin, a value for a facet, or a list of them. */
export type Plugin = PluginNode | readonly Plugin[];

/** Makes a facet. Without `combine` its value is the list. */
export const defineFacet = <In, Out = readonly In[]>(
  name: string,
  combine: (values: readonly In[], plugins: CompiledPlugins) => Out = (
    values
  ) => values as unknown as Out,
  brings?: () => Plugin
): Facet<In, Out> => Object.freeze({ name, combine, brings });

/** Adds a value to a facet. One that several plugins bring along counts once. */
export const provide = <In, Out, const V extends In = In>(
  facet: Facet<In, Out>,
  value: V,
  options?: Readonly<{ precedence?: Precedence }>
): FacetNode & Readonly<{ __value?: V }> =>
  Object.freeze({
    kind: 'facet',
    facet,
    value,
    precedence: options?.precedence ?? 'default',
  });

/** Reads what the plugins of an editor gave a facet. */
export const facet = <In, Out>(reader: Reader, token: Facet<In, Out>): Out =>
  compiledOf(reader).getFacet(token);
