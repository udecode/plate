import { compileExtensions } from './extension';
import { EXTENSION_COMPILER, EXTENSION_NODE } from './extension-core';
import { type Reader, readStateOf } from './reader';

/** Ordering tier for facet values and command overrides (`highest > high > default > low > lowest`). */
export type Precedence = 'default' | 'high' | 'highest' | 'low' | 'lowest';

/** Opaque leaf extension node produced by `provide`, `override`, or `defineExtension`. */
export interface ExtensionNode {
  readonly [EXTENSION_NODE]: string;
}

/** Declarative editor extension value or nested array of extensions. */
export type Extension = ExtensionNode | readonly Extension[];

/** Typed facet token combining zero or more extension contributions into one value. */
export interface Facet<In, Out = readonly In[]> {
  readonly combine: (values: readonly In[]) => Out;
  readonly name: string;
}

export interface FacetExtensionNode<
  In = unknown,
  Out = unknown,
> extends ExtensionNode {
  readonly [EXTENSION_COMPILER]: typeof compileExtensions;
  readonly [EXTENSION_NODE]: 'facet';
  readonly facet: Facet<In, Out>;
  readonly precedence: Precedence;
  readonly value: In;
}

const defaultCombine = <In, Out>(values: readonly In[]): Out =>
  Object.freeze(values.slice()) as unknown as Out;

/** Defines a typed facet token. When `combine` is omitted, values collect into a frozen array. */
export function defineFacet<In, Out = readonly In[]>(
  name: string,
  combine?: (values: readonly In[]) => Out
): Facet<In, Out> {
  if (!name) throw new Error('Facet name cannot be empty.');
  return Object.freeze({
    combine: combine ?? defaultCombine,
    name,
  });
}

/** Contributes `value` to `facet` at the given precedence (`default` when omitted). */
export function provide<In, Out>(
  token: Facet<In, Out>,
  value: In,
  options?: { readonly precedence?: Precedence }
): ExtensionNode {
  return Object.freeze({
    [EXTENSION_COMPILER]: compileExtensions,
    [EXTENSION_NODE]: 'facet' as const,
    facet: token,
    precedence: options?.precedence ?? 'default',
    value,
  } satisfies FacetExtensionNode<In, Out>);
}

/** Reads the combined value of `token` from any `Reader` (`Editor`, `EditorView`, `Tx`, `EditorState`). */
export function facet<In, Out>(reader: Reader, token: Facet<In, Out>): Out {
  const { getFacet } = readStateOf(reader);
  return getFacet ? getFacet(token) : token.combine([]);
}
