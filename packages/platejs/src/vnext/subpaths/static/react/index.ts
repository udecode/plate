import React, {
  type CSSProperties,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
} from 'react';

import type {
  Descendant,
  DocumentValue,
  Editor,
  ElementNode,
  Path,
  TextNode,
} from '../../../core';
import { type SerializeStaticOptions, serializeToHtml } from '../../../static';

export { type SerializeStaticOptions, serializeToHtml };

export interface StaticHtmlDiagnostic {
  readonly code: string;
  readonly impact?: 'lossless' | 'lossy' | (string & {});
  readonly message: string;
  readonly severity: 'error' | 'warning';
}

export interface RenderStaticHtmlOptions extends SerializeStaticOptions {
  readonly pretty?: boolean;
  readonly [key: string]: unknown;
}

export interface RenderStaticHtmlDocumentOptions extends RenderStaticHtmlOptions {
  readonly title?: string;
}

export interface StaticHtmlResult {
  readonly data: string;
  readonly diagnostics: readonly StaticHtmlDiagnostic[];
}

export function renderStaticHtml(
  source: Editor | DocumentValue | readonly Descendant[],
  options?: RenderStaticHtmlOptions
): Promise<StaticHtmlResult> {
  return Promise.resolve({
    data: serializeToHtml(source, options),
    diagnostics: [],
  });
}

type UnwrapElementType<T> = T extends { readonly __nodeType?: infer N }
  ? N extends ElementNode
    ? ElementNode extends N
      ? any
      : N
    : any
  : T extends ElementNode
    ? ElementNode extends T
      ? any
      : T
    : any;

type UnwrapTextType<T> = T extends { readonly __nodeType?: infer N }
  ? N extends TextNode
    ? TextNode extends N
      ? any
      : N
    : any
  : T extends TextNode
    ? TextNode extends T
      ? any
      : T
    : any;

export interface EditorElementProps<TElement = ElementNode, TPlugin = unknown> {
  readonly as?: keyof React.JSX.IntrinsicElements | (string & {});
  readonly attributes: any;
  readonly children?: ReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly element: UnwrapElementType<TElement>;
  readonly path: Path;
  readonly plugin?: TPlugin;
  readonly slots: any;
  readonly style?: CSSProperties;
}

export function EditorElement<TElement = ElementNode, TPlugin = unknown>({
  as = 'div',
  attributes,
  children,
  className,
  style,
}: {
  readonly as?: keyof React.JSX.IntrinsicElements | (string & {});
  readonly attributes?: any;
  readonly children?: ReactNode;
  readonly className?: string;
  readonly editor?: Editor;
  readonly element?: UnwrapElementType<TElement>;
  readonly path?: Path;
  readonly plugin?: TPlugin;
  readonly slots?: any;
  readonly style?: CSSProperties;
  readonly [key: string]: unknown;
}): ReactElement {
  return React.createElement(
    as,
    {
      ...attributes,
      className,
      style,
    },
    children
  );
}

export interface EditorLeafProps<TText = TextNode, TPlugin = unknown> {
  readonly as?: keyof React.JSX.IntrinsicElements;
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly children?: ReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly leaf: UnwrapTextType<TText>;
  readonly plugin?: TPlugin;
  readonly style?: CSSProperties;
  readonly text?: UnwrapTextType<TText>;
  readonly [key: string]: unknown;
}

export function EditorLeaf<TText = TextNode, TPlugin = unknown>({
  as = 'span',
  attributes,
  children,
  className,
  style,
}: EditorLeafProps<TText, TPlugin>): ReactElement {
  return React.createElement(
    as as string,
    {
      ...attributes,
      className,
      style,
    },
    children
  );
}

export interface RenderStaticNodeWrapperProps<TElement = ElementNode> {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly children?: ReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly element: UnwrapElementType<TElement>;
  readonly path: Path;
  readonly [key: string]: unknown;
}

export type RenderStaticNodeWrapper<TElement = ElementNode> = (
  props: RenderStaticNodeWrapperProps<TElement>
) => ((props: RenderStaticNodeWrapperProps<TElement>) => ReactNode) | undefined;

export interface EditorStaticProps extends HTMLAttributes<HTMLDivElement> {
  readonly document?: any;
  readonly editor?: Editor;
  readonly fragment?: any;
  readonly inertRemoteMedia?: boolean;
  readonly presentation?: any;
  readonly value?: DocumentValue | readonly Descendant[];
  readonly [key: string]: unknown;
}

export function EditorStatic({
  className,
  editor,
  value,
  ...props
}: EditorStaticProps): ReactElement {
  const html = editor
    ? serializeToHtml(editor)
    : value
      ? serializeToHtml(value)
      : '';
  return React.createElement('div', {
    ...props,
    className,
    dangerouslySetInnerHTML: { __html: html },
    'data-editor-static': 'true',
  });
}
