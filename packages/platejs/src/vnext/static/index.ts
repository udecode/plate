import {
  type CompiledKit,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  isSafeObjectKey,
  type NodeKey,
  type Path,
  renderNodeToHtml,
  sanitizeHtmlFragment,
  type TextNode,
} from '../core';

export interface SerializeStaticOptions {
  readonly externalTextFallback?: (element: ElementNode) => string | undefined;
  readonly includeEditorAttrs?: boolean;
  readonly inertRemoteMedia?: boolean;
  readonly kit?: CompiledKit;
  readonly readOnly?: boolean;
  readonly renderWidgetStatic?: (
    element: ElementNode,
    childrenHtml: string
  ) => string | undefined;
  readonly resolveKey?: (node: Descendant) => NodeKey;
  readonly root?: string;
  readonly widgetTypes?: ReadonlySet<string>;
}

/**
 * 100% DOM-free and React-free static HTML serializer sharing the single
 * sanitized HTML renderer in Layer 0 (`core/html.ts`).
 */
export function serializeToHtml(
  source: Editor | DocumentValue | readonly Descendant[],
  options: SerializeStaticOptions = {}
): string {
  let nodes: readonly Descendant[];
  let { kit, readOnly, resolveKey } = options;
  if (Array.isArray(source)) {
    nodes = source;
  } else if ('read' in source && 'kit' in source) {
    const ed = source as Editor;
    nodes = ed.read.children(options.root);
    kit ??= ed.kit;
    readOnly ??= ed.read.readOnly();
    if (options.includeEditorAttrs && !resolveKey) {
      resolveKey = (n) =>
        ed.read.key(n, options.root) ?? (0 as unknown as NodeKey);
    }
  } else {
    const doc = source as DocumentValue;
    const normRoot =
      options.root === undefined || options.root === 'main'
        ? undefined
        : options.root;
    nodes =
      normRoot !== undefined
        ? normRoot.length > 0 &&
          isSafeObjectKey(normRoot) &&
          doc.roots &&
          Object.hasOwn(doc.roots, normRoot)
          ? doc.roots[normRoot]
          : []
        : doc.children;
  }

  const inertRemoteMedia = options.inertRemoteMedia === true;
  const sanitizeCustomHtml = inertRemoteMedia
    ? (raw: string) => sanitizeHtmlFragment(raw, { inertRemoteMedia: true })
    : sanitizeHtmlFragment;

  let html = '';
  for (let i = 0; i < nodes.length; i += 1) {
    html += renderNodeToHtml(
      nodes[i],
      [i],
      {
        externalTextFallback: options.externalTextFallback,
        includeEditorAttrs: options.includeEditorAttrs === true,
        inertRemoteMedia,
        kit,
        readOnly,
        renderWidgetStatic: options.renderWidgetStatic,
        resolveKey,
        sanitizeCustomHtml,
        widgetTypes: options.widgetTypes,
      },
      false,
      false
    );
  }
  return html;
}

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

// Pure React 19 element descriptor constructed with zero runtime or type React imports
// so Layer 2 `vnext/static` stays strictly React-free and DOM-free in neutral bundles.
const REACT_ELEMENT_TYPE = Symbol.for('react.transitional.element');

export type StaticStyleProperties =
  | Readonly<Record<string, string | number | undefined>>
  | object;

export interface StaticReactElement<
  TProps = Record<string, unknown>,
  TType extends string = string,
> {
  readonly key: string | null;
  readonly props: TProps;
  readonly type: TType;
}

export type StaticReactNode =
  | bigint
  | boolean
  | Iterable<StaticReactNode>
  | number
  | StaticReactElement<any, any>
  | string
  | null
  | undefined;

type StaticReactChildInput =
  | Iterable<StaticReactChildInput>
  | PromiseLike<any>
  | StaticReactNode;

function createStaticElement(
  type: string,
  props: Record<string, unknown>,
  children?: unknown
): StaticReactElement {
  return {
    $$typeof: REACT_ELEMENT_TYPE,
    key: null,
    props: children !== undefined ? { ...props, children } : props,
    type,
  } as unknown as StaticReactElement;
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
  readonly as?: string;
  readonly attributes: any;
  readonly children?: StaticReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly element: UnwrapElementType<TElement>;
  readonly path: Path;
  readonly plugin?: TPlugin;
  readonly slots: any;
  readonly style?: StaticStyleProperties;
}

export function EditorElement<TElement = ElementNode, TPlugin = unknown>({
  as = 'div',
  attributes,
  children,
  className,
  style,
}: {
  readonly as?: string;
  readonly attributes?: any;
  readonly children?: StaticReactChildInput;
  readonly className?: string;
  readonly editor?: Editor;
  readonly element?: UnwrapElementType<TElement>;
  readonly path?: Path;
  readonly plugin?: TPlugin;
  readonly slots?: any;
  readonly style?: StaticStyleProperties;
  readonly [key: string]: unknown;
}): StaticReactElement {
  return createStaticElement(
    as,
    {
      ...attributes,
      ...(className !== undefined ? { className } : {}),
      ...(style !== undefined ? { style } : {}),
    },
    children
  );
}

export interface EditorLeafProps<TText = TextNode, TPlugin = unknown> {
  readonly as?: string;
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly children?: StaticReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly leaf: UnwrapTextType<TText>;
  readonly plugin?: TPlugin;
  readonly style?: StaticStyleProperties;
  readonly text?: UnwrapTextType<TText>;
  readonly [key: string]: unknown;
}

export function EditorLeaf<TText = TextNode, TPlugin = unknown>({
  as = 'span',
  attributes,
  children,
  className,
  style,
}: EditorLeafProps<TText, TPlugin>): StaticReactElement {
  return createStaticElement(
    as,
    {
      ...attributes,
      ...(className !== undefined ? { className } : {}),
      ...(style !== undefined ? { style } : {}),
    },
    children
  );
}

export interface StaticRenderLeafProps<
  TText extends TextNode = TextNode,
  TLeaf extends TextNode = TText,
> {
  readonly attributes: Readonly<{
    className?: string;
    'data-editor-leaf'?: true;
    style?: StaticStyleProperties;
    [key: string]: unknown;
  }>;
  readonly children?: StaticReactNode;
  readonly leaf: TLeaf;
  readonly leafPosition?: Readonly<{
    end: number;
    isFirst?: boolean;
    isLast?: boolean;
    start: number;
  }>;
  readonly path?: Path;
  readonly text: TText;
}

export interface RenderStaticNodeWrapperProps<TElement = ElementNode> {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly children?: StaticReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly element: UnwrapElementType<TElement>;
  readonly path: Path;
  readonly [key: string]: unknown;
}

export type RenderStaticNodeWrapper<TElement = ElementNode> = (
  props: RenderStaticNodeWrapperProps<TElement>
) =>
  | ((props: RenderStaticNodeWrapperProps<TElement>) => StaticReactNode)
  | undefined;

export interface EditorStaticProps {
  readonly children?: StaticReactNode;
  readonly className?: string;
  readonly dir?: string;
  readonly document?: DocumentValue | readonly Descendant[];
  readonly editor?: Editor;
  readonly externalTextFallback?: SerializeStaticOptions['externalTextFallback'];
  readonly fragment?: readonly Descendant[];
  readonly id?: string;
  readonly includeEditorAttrs?: boolean;
  readonly inertRemoteMedia?: boolean;
  readonly kit?: CompiledKit;
  readonly lang?: string;
  readonly presentation?: unknown;
  readonly readOnly?: boolean;
  readonly renderWidgetStatic?: SerializeStaticOptions['renderWidgetStatic'];
  readonly resolveKey?: SerializeStaticOptions['resolveKey'];
  readonly role?: string;
  readonly root?: string;
  readonly style?: StaticStyleProperties;
  readonly title?: string;
  readonly value?: DocumentValue | readonly Descendant[];
  readonly widgetTypes?: ReadonlySet<string>;
  readonly [key: string]: unknown;
}

export function EditorStatic({
  children: _children,
  className,
  document: docProp,
  editor,
  externalTextFallback,
  fragment,
  includeEditorAttrs,
  inertRemoteMedia,
  kit,
  presentation: _presentation,
  readOnly,
  renderWidgetStatic,
  resolveKey,
  root,
  value,
  widgetTypes,
  ...props
}: EditorStaticProps): StaticReactElement {
  const source = editor ?? value ?? docProp ?? fragment;
  const html = source
    ? serializeToHtml(source, {
        externalTextFallback,
        includeEditorAttrs,
        inertRemoteMedia: inertRemoteMedia === true,
        kit,
        readOnly,
        renderWidgetStatic,
        resolveKey,
        root,
        widgetTypes,
      })
    : '';
  return createStaticElement('div', {
    ...props,
    ...(className !== undefined ? { className } : {}),
    dangerouslySetInnerHTML: { __html: html },
    'data-editor-static': 'true',
  });
}
