import React from 'react';

import type {
  Element,
  ElementOf,
  Path,
  Text,
  TextOf,
  EditorSchemaSource,
} from '../../facade';
import { isHtmlVoidElementTag } from '../../internal/plugin/defaultElementTag';
import { mergeNodeAttributes } from '../../internal/plugin/mergeNodeAttributes.internal';
import type {
  AnyBasePluginDefinition,
  BasePluginContext,
  BasePluginDefinition,
  ElementWith,
  PluginReference,
  RenderElementProps,
  SchemaPropertySource,
  StaticRenderLeafProps as RenderLeafProps,
  RenderTextProps,
} from '../../lib';
import type { InternalPluginDefinitionOf } from '../../lib/plugin/pluginDefinitionLookup.internal';
import type { UnknownObject } from '../../lib/types/UnknownObject';
import type { EditableElementSlots } from '../internal/plite-react';

type NodeAttributeProps = {
  attributes: UnknownObject & {
    className?: string;
    'data-editor-inline'?: boolean;
    style?: React.CSSProperties;
  };
  className?: string;
  style?: React.CSSProperties;
};

type MergedNodeAttributes<E extends HTMLElement> = UnknownObject & {
  className?: string;
  ref?: React.Ref<E>;
  style?: React.CSSProperties;
};

const assignRef = <E extends HTMLElement>(
  target: React.Ref<E>,
  value: E | null
) => {
  if (typeof target === 'function') {
    return target(value);
  }
  if (target && typeof target === 'object') {
    target.current = value;
  }

  return undefined;
};

const mergeNodeRefs = <E extends HTMLElement>(
  ref: React.Ref<E> | undefined,
  attributeRef: React.Ref<E> | undefined
): React.Ref<E> | undefined => {
  if (!attributeRef) return ref;
  if (!ref || ref === attributeRef) return attributeRef;

  return (value: E | null) => {
    const cleanupA = assignRef(ref, value);
    const cleanupB = assignRef(attributeRef, value);

    if (typeof cleanupA === 'function' || typeof cleanupB === 'function') {
      return () => {
        if (typeof cleanupA === 'function') cleanupA();
        else assignRef(ref, null);
        if (typeof cleanupB === 'function') cleanupB();
        else assignRef(attributeRef, null);
      };
    }

    return undefined;
  };
};

const getNodeAttributes = <E extends HTMLElement>(
  props: NodeAttributeProps,
  ref?: React.Ref<E>
): MergedNodeAttributes<E> => {
  const mergedRef = mergeNodeRefs(
    ref,
    (props.attributes as { ref?: React.Ref<E> }).ref
  );
  const merged = mergeNodeAttributes(props.attributes, {
    className: props.className,
    style: props.style as UnknownObject | undefined,
  }) as MergedNodeAttributes<E>;

  if (mergedRef !== undefined) {
    merged.ref = mergedRef;
  }

  return merged;
};

type NodePropsDescriptor = EditorSchemaSource & PluginReference;

type ElementPropsNode<TPlugin extends NodePropsDescriptor> = Extract<
  ElementOf<TPlugin>,
  Element
>;

type ElementPropsConfig<TPlugin extends NodePropsDescriptor> =
  InternalPluginDefinitionOf<TPlugin>;

type TextPropsNode<TPlugin extends NodePropsDescriptor> = Extract<
  TextOf<TPlugin>,
  Text
>;

type TextPropsConfig<TPlugin extends NodePropsDescriptor> =
  InternalPluginDefinitionOf<TPlugin>;

type ElementRenderProps<
  N extends Element = Element,
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> = EditorNodeProps<C> &
  Omit<RenderElementProps<N>, 'slots'> & {
    attributes: UnknownObject;
    path: Path;
    slots: Omit<EditableElementSlots, 'contentRoot'> &
      Pick<RenderElementProps<N>['slots'], 'contentRoot'>;
  };

/**
 * Props for the static element component owned by a plugin descriptor,
 * optionally narrowed with element properties contributed by `TContributors`.
 */
export type EditorElementProps<
  TPlugin extends NodePropsDescriptor,
  TContributors extends SchemaPropertySource = never,
> = TPlugin extends NodePropsDescriptor
  ? ElementRenderProps<
      [TContributors] extends [never]
        ? ElementPropsNode<TPlugin>
        : ElementPropsNode<TPlugin> & ElementWith<TContributors>,
      ElementPropsConfig<TPlugin>
    >
  : never;

type EditorNodeProps<C extends AnyBasePluginDefinition = BasePluginDefinition> =
  Omit<BasePluginContext<C>, 'slots'> & {
    /** Merged with `attributes.ref`. */
    ref?: React.Ref<HTMLElement>;
  };

type EditorHTMLProps<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
  T extends keyof HTMLElementTagNameMap = 'div',
> = EditorNodeProps<C> & {
  /** HTML attributes to pass to the underlying HTML element. */
  attributes: React.PropsWithoutRef<React.JSX.IntrinsicElements[T]> &
    UnknownObject;
  as?: T;
  /** Class to be merged with `attributes.className`. */
  className?: string;
  /** Style to be merged with `attributes.style`. */
  style?: React.CSSProperties;
};

export const EditorElement = function EditorElement({
  as: Tag = 'div',
  children,
  ref,
  ...props
}: Omit<RenderElementProps, 'attributes' | 'path'> &
  Pick<EditorNodeProps<any>, 'ref'> & {
    attributes: React.PropsWithoutRef<React.JSX.IntrinsicElements['div']> &
      UnknownObject;
    as?: 'div';
    className?: string;
    path?: Path;
    style?: React.CSSProperties;
  }) {
  const attributes = getNodeAttributes<HTMLDivElement>(
    props,
    ref as React.Ref<HTMLDivElement>
  );
  const style = attributes['data-editor-inline']
    ? attributes.style
    : ({
        position: 'relative',
        ...attributes.style,
      } as React.CSSProperties);

  if (isHtmlVoidElementTag(Tag)) {
    return (
      <div
        data-editor-node="element"
        data-editor-inline={attributes['data-editor-inline']}
        {...attributes}
        style={style}
      >
        <Tag />
        {children}
      </div>
    );
  }

  return (
    <Tag
      data-editor-node="element"
      data-editor-inline={attributes['data-editor-inline']}
      {...attributes}
      style={style}
    >
      {children}
    </Tag>
  );
} as {
  <
    N extends Element = Element,
    C extends AnyBasePluginDefinition = BasePluginDefinition,
    T extends keyof HTMLElementTagNameMap = 'div',
  >(
    props: Omit<RenderElementProps<N>, 'attributes' | 'path'> &
      Pick<EditorNodeProps<C>, 'ref'> & {
        attributes: React.PropsWithoutRef<React.JSX.IntrinsicElements[T]> &
          UnknownObject;
        as?: T;
        className?: string;
        path?: Path;
        style?: React.CSSProperties;
      }
  ): React.ReactElement;
  <T extends keyof HTMLElementTagNameMap = 'div'>(
    props: Omit<RenderElementProps, 'attributes' | 'path'> &
      Pick<EditorNodeProps<never>, 'ref'> & {
        attributes: React.PropsWithoutRef<React.JSX.IntrinsicElements[T]> &
          UnknownObject;
        as?: T;
        className?: string;
        path?: Path;
        style?: React.CSSProperties;
      }
  ): React.ReactElement;
};

/** Props for the static text component owned by a plugin descriptor. */
export type EditorTextProps<TPlugin extends NodePropsDescriptor> =
  TPlugin extends NodePropsDescriptor
    ? EditorNodeProps<TextPropsConfig<TPlugin>> &
        RenderTextProps<TextPropsNode<TPlugin>> & {
          attributes: UnknownObject;
        }
    : never;

export const EditorText = function EditorText({
  as: Tag = 'span',
  children,
  ref,
  ...props
}: (EditorNodeProps<any> &
  RenderTextProps & {
    attributes: UnknownObject;
  }) &
  EditorHTMLProps<any, 'span'>) {
  const attributes = getNodeAttributes(props, ref);

  return <Tag {...attributes}>{children}</Tag>;
} as <
  N extends Text = Text,
  C extends AnyBasePluginDefinition = BasePluginDefinition,
  T extends keyof HTMLElementTagNameMap = 'span',
>(
  props: (EditorNodeProps<C> &
    RenderTextProps<N> & {
      attributes: UnknownObject;
    }) &
    EditorHTMLProps<C, T>
) => React.ReactElement;

type LeafRenderProps<
  N extends Text = Text,
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> = EditorNodeProps<C> &
  RenderLeafProps<N, N> & {
    attributes: UnknownObject;
    inset?: boolean;
  };

/** Props for the static leaf component owned by a plugin descriptor. */
export type EditorLeafProps<TPlugin extends NodePropsDescriptor> =
  TPlugin extends NodePropsDescriptor
    ? LeafRenderProps<TextPropsNode<TPlugin>, TextPropsConfig<TPlugin>>
    : never;

const NonBreakingSpace = () => (
  <span style={{ fontSize: 0, lineHeight: 0 }} contentEditable={false}>
    {String.fromCodePoint(160)}
  </span>
);

export const EditorLeaf = function EditorLeaf({
  as: Tag = 'span',
  children,
  inset,
  ref,
  ...props
}: (EditorNodeProps<any> &
  RenderLeafProps<Text, Text> & {
    attributes: UnknownObject;
    inset?: boolean;
  }) &
  EditorHTMLProps<any, 'span'>) {
  const attributes = getNodeAttributes(props, ref);

  if (inset) {
    return (
      <>
        <NonBreakingSpace />
        <Tag {...attributes}>
          {children}
          <NonBreakingSpace />
        </Tag>
      </>
    );
  }

  return <Tag {...attributes}>{children}</Tag>;
} as <
  N extends Text = Text,
  C extends AnyBasePluginDefinition = BasePluginDefinition,
  T extends keyof HTMLElementTagNameMap = 'span',
>({
  className,
  ...props
}: (EditorNodeProps<C> &
  RenderLeafProps<N, N> & {
    attributes: UnknownObject;
    inset?: boolean;
  }) &
  EditorHTMLProps<C, T>) => React.ReactElement;
