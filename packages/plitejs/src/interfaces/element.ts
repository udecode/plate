import type {
  EditorSchemaPluginProvider,
  SchemaElementInNode,
} from '../core/schema-source.internal';
import { isEditor as editorIsEditor } from '../editor/is-editor';
import { isObject } from '../utils/is-object';
import type { BaseEditor, EditorNodeTypeProvider } from './editor';
import type { Ancestor, Descendant } from './node';
import type { Path } from './path';
import type {
  EditorSchemaSource,
  SchemaElementFor,
  SchemaElementTypes,
} from './schema';
import { TextApi } from './text';

/**
 * `Element` objects are nodes in a document that contain other
 * element nodes or text nodes. They can be either "blocks" or "inlines"
 * depending on the editor's configuration.
 */
export interface Element {
  readonly children: readonly Descendant[];
  readonly id?: string;
  readonly type: string;
  readonly [key: string]: unknown;
}

/** Stored element returned by editor readers, always carrying its reserved string `id`. */
export type ReadElement<T = Element> = T extends Element
  ? T & Readonly<{ id: string }>
  : T;

/** Stored descendant returned by editor readers, typing elements with a required string `id`. */
export type ReadDescendant<T = Descendant> = T extends Element
  ? ReadElement<T>
  : T;

export type ElementIn<V extends readonly unknown[]> = ElementOf<V[number]>;

type ElementOfVariant<N> = Element extends N
  ? Element
  : N extends EditorNodeTypeProvider<infer TElementFactory, any>
    ? Extract<ReturnType<TElementFactory>, Element>
    : N extends BaseEditor<infer V, any>
      ? ElementOf<V[number]>
      : N extends EditorSchemaPluginProvider<infer TSchemaFactory>
        ? SchemaElementFor<
            ReturnType<TSchemaFactory>,
            SchemaElementTypes<ReturnType<TSchemaFactory>>
          >
        : N extends EditorSchemaSource
          ? SchemaElementFor<N, SchemaElementTypes<N>>
          : N extends { getChildren: () => infer V }
            ? V extends ReadonlyArray<infer Child>
              ? Extract<Child, Element> | ElementOf<Child>
              : never
            : [SchemaElementInNode<N>] extends [never]
              ? N extends Element
                ?
                    | N
                    | Extract<N['children'][number], Element>
                    | ElementOf<N['children'][number]>
                : never
              : SchemaElementInNode<N>;

/** Element union inferred from an editor, schema, plugin, or node, optionally narrowed to `TType`. */
export type ElementOf<N, TType extends string = never> = N extends unknown
  ? [TType] extends [never]
    ? ElementOfVariant<N>
    : Extract<ElementOfVariant<N>, { readonly type: TType }>
  : never;

export type ElementOrTextOf<E> = ElementOf<E> | import('./text').TextOf<E>;

export type ElementOrTextIn<V extends readonly unknown[]> =
  | ElementIn<V>
  | import('./text').TextIn<V>;

export interface ElementIsElementOptions {
  deep?: boolean;
}

export interface ElementInterface {
  /**
   * Check if a value implements the 'Ancestor' interface.
   */
  isAncestor: (
    value: unknown,
    options?: ElementIsElementOptions
  ) => value is Ancestor;

  /**
   * Check if a value implements the `Element` interface.
   */
  isElement: (
    value: unknown,
    options?: ElementIsElementOptions
  ) => value is Element;

  /**
   * Check if a value is an array of `Element` objects.
   */
  isElementList: (
    value: unknown,
    options?: ElementIsElementOptions
  ) => value is readonly Element[];

  /**
   * Check if a set of props is a partial of Element.
   */
  isElementProps: <T extends Element = Element>(
    props: unknown
  ) => props is Partial<T>;

  /**
   * Check if a value implements the `Element` interface and has elementKey with selected value.
   * Default it check to `type` key value
   */
  isElementType: (
    value: unknown,
    elementVal: string,
    elementKey?: string
  ) => value is Element;

  /**
   * Check if an element matches set of properties.
   *
   * Note: this checks custom properties, and it does not ensure that any
   * children are equivalent.
   */
  matches: <T extends Element = Element>(
    element: T,
    props: Partial<T>
  ) => boolean;
}

/**
 * Shared the function with isElementType utility
 */
const isNodeListValue = (value: unknown, deep = false): boolean =>
  Array.isArray(value) &&
  value.every(
    (val) =>
      TextApi.isText(val) ||
      isElement(val, { deep }) ||
      editorIsEditor(val, { deep })
  );

const isElement = (
  value: unknown,
  options?: ElementIsElementOptions
): value is Element => {
  if (typeof value !== 'object' || value === null) return false;

  const record = value as Record<string, unknown>;

  if (typeof record.type !== 'string') return false;
  if (
    (typeof record.read === 'function' &&
      typeof record.update === 'function') ||
    (typeof record.insertText === 'function' && 'selection' in record)
  ) {
    return false;
  }

  return options?.deep
    ? isNodeListValue(record.children)
    : Array.isArray(record.children);
};

export const ElementApi: Readonly<ElementInterface> = Object.freeze({
  isAncestor(
    value: unknown,
    { deep = false }: ElementIsElementOptions = {}
  ): value is Ancestor {
    return isObject(value) && isNodeListValue(value.children, deep);
  },

  isElement,

  isElementList(
    value: unknown,
    { deep = false }: ElementIsElementOptions = {}
  ): value is readonly Element[] {
    return (
      Array.isArray(value) &&
      value.every((val) => ElementApi.isElement(val, { deep }))
    );
  },

  isElementProps<T extends Element = Element>(
    props: unknown
  ): props is Partial<T> {
    return (props as Partial<Element>).children !== undefined;
  },

  isElementType: (
    value: unknown,
    elementVal: string,
    elementKey = 'type'
  ): value is Element =>
    isElement(value) &&
    (value as unknown as Record<string, unknown>)[elementKey] === elementVal,

  matches<T extends Element = Element>(element: T, props: Partial<T>): boolean {
    for (const key in props) {
      if (key === 'children') {
        continue;
      }

      if (element[key as keyof Descendant] !== props[key as keyof Descendant]) {
        return false;
      }
    }

    return true;
  },
});

/**
 * `ElementEntry` objects refer to an `Element` and the `Path` where it can be
 * found inside a root node.
 */
export type ElementEntry<N = Element> = readonly [ElementOf<N>, Path];
