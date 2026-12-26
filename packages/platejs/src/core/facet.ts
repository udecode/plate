import { type CompiledPlugins, PLUGIN_NODE } from './plugin-core';
import { type Reader, readStateOf } from './read-state';

export const FACET_RUNNER =
  /*#__PURE__*/
  Symbol('platejs.facetRunner');

let nextFacetSlot = 0;

/** Returns total allocated facet slots for dense array sizing. */
export const getFacetSlotCount = (): number => nextFacetSlot;

/** Ordering tier for facet values and command overrides (`highest > high > default > low > lowest`). */
export type Precedence = 'default' | 'high' | 'highest' | 'low' | 'lowest';

/** Opaque leaf plugin node produced by `provide`, `override`, or `definePlugin`. */
export interface PluginNode {
  readonly [PLUGIN_NODE]: string;
  readonly key?: string;
}

/** Declarative editor plugin value or nested array of plugins. */
export type Plugin = PluginNode | readonly Plugin[];

/** Typed facet token combining zero or more plugin contributions into one value. */
export interface Facet<In, Out = readonly In[]> {
  readonly combine: (values: readonly In[], compiled?: CompiledPlugins) => Out;
  readonly id?: number;
  readonly name: string;
  readonly validate?: (values: readonly In[], compiled: unknown) => void;
}

export interface FacetPluginNode<
  In = unknown,
  Out = unknown,
> extends PluginNode {
  readonly [PLUGIN_NODE]: 'facet';
  readonly facet: Facet<In, Out>;
  readonly precedence: Precedence;
  readonly value: In;
}

function defaultCombine<In, Out>(values: readonly In[]): Out {
  return Object.freeze(values.slice()) as unknown as Out;
}

/** Defines a typed facet token with a dense flat-slot index. */
export function defineFacet<In, Out = readonly In[]>(
  name: string,
  combine?: (values: readonly In[], compiled?: CompiledPlugins) => Out,
  validate?: (values: readonly In[], compiled: unknown) => void
): Facet<In, Out> {
  if (!name) throw new Error('Empty facet name.');
  const id = nextFacetSlot;
  nextFacetSlot += 1;
  return Object.freeze({
    combine: combine ?? defaultCombine,
    id,
    name,
    validate,
  });
}

export function defineRunnerFacet<In, Out = readonly In[]>(
  name: string,
  runner: (...args: any[]) => unknown,
  combine?: (values: readonly In[], compiled?: CompiledPlugins) => Out
): Facet<In, Out> {
  const id = nextFacetSlot;
  nextFacetSlot += 1;
  return Object.freeze({
    [FACET_RUNNER]: runner,
    combine: combine ?? defaultCombine,
    id,
    name,
  });
}

type StoreVal<T> = T extends (...args: any[]) => infer R ? R : T;
type StoreHint<In, V> = In extends {
  readonly initialState?: unknown;
  readonly key: string;
}
  ? {
      readonly __storeState?: V extends { readonly initialState: infer S }
        ? StoreVal<S>
        : never;
      readonly __storeViewState?: V extends {
        readonly initialViewState: infer VS;
      }
        ? StoreVal<VS>
        : never;
    }
  : unknown;

/** Contributes `value` to `facet` at the given precedence (`default` when omitted). */
export function provide<In, Out, V extends In = In>(
  token: Facet<In, Out>,
  value: V,
  options?: { readonly precedence?: Precedence }
): PluginNode & StoreHint<In, V> {
  return Object.freeze({
    [PLUGIN_NODE]: 'facet' as const,
    facet: token,
    precedence: options?.precedence ?? 'default',
    value,
  } satisfies FacetPluginNode<In, Out>);
}

/** Reads the combined value of `token` from any `Reader` (`Editor`, `EditorView`, `Tx`, `EditorState`). */
export function facet<In, Out>(reader: Reader, token: Facet<In, Out>): Out {
  const { getFacet } = readStateOf(reader);
  return getFacet ? getFacet(token) : token.combine([]);
}
