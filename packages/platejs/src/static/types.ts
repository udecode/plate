import type { Editor } from '../core/editor-types';
import type { SchemaIdentityConfig } from '../core/schema';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  NodeKey,
  Path,
  Point,
  TextNode,
} from '../core/types';
import type { StaticKit } from './kit';

/** Options controlling static HTML serialization, widgets, attributes, and remote media. */
export interface SerializeStaticOptions {
  readonly editor?: Editor;
  readonly externalTextFallback?: (element: ElementNode) => string | undefined;
  readonly includeEditorAttrs?: boolean;
  readonly inertRemoteMedia?: boolean;
  readonly kit?: StaticKit;
  readonly plugins?: readonly unknown[];
  readonly presentation?: unknown;
  readonly readOnly?: boolean;
  readonly renderWidgetStatic?: (
    element: ElementNode,
    childrenHtml: string
  ) => string | undefined;
  readonly resolveKey?: (node: Descendant) => NodeKey;
  readonly root?: string;
  readonly widgetTypes?: ReadonlySet<string>;
}

/** Warning or error diagnostic emitted during static HTML rendering. */
export interface StaticHtmlDiagnostic {
  readonly code: string;
  readonly plugin?: string;
  readonly impact?: 'lossless' | 'lossy' | (string & {});
  readonly message: string;
  readonly severity: 'error' | 'warning';
}

/** Options for rendering a document or editor into static HTML with projections. */
interface StaticRenderOptions extends SerializeStaticOptions {
  /** Pass React DOM Server's renderer when static components use hooks. */
  readonly renderToStaticMarkup?: (element: StaticReactElement) => string;
  readonly includeInk?: boolean;
  readonly pretty?: boolean;
  readonly props?: Readonly<Record<string, unknown>> & {
    readonly document?: never;
    readonly editor?: never;
    readonly fragment?: never;
    readonly presentation?: never;
    readonly inertRemoteMedia?: never;
  };
  readonly projectDocument?: (
    doc: DocumentValue,
    projection: 'accepted' | 'proposed'
  ) => DocumentValue;
  readonly projection?: 'accepted' | 'proposed' | (string & {});
  readonly [key: string]: unknown;
}

/** Live editors supply their own plugins and schema. */
export interface RenderStaticHtmlOptions extends StaticRenderOptions {
  readonly document?: DocumentValue | readonly Descendant[];
  readonly plugins?: never;
  readonly schema?: never;
}

/** Detached renders take the document as their first argument. */
export interface RenderStaticHtmlDocumentOptions extends StaticRenderOptions {
  readonly document?: never;
  readonly plugins?: readonly unknown[];
  readonly schema?: SchemaIdentityConfig;
  readonly title?: string;
}

/** Rendered static HTML string paired with any rendering diagnostics. */
export interface StaticHtmlResult {
  readonly data: string;
  readonly diagnostics: readonly StaticHtmlDiagnostic[];
}

/** Inline style record accepted by static React element primitives. */
export type StaticStyleProperties =
  | Readonly<Record<string, string | number | undefined>>
  | object;

/** Minimal React-compatible element object produced by static renderers. */
export interface StaticReactElement<
  TProps = Record<string, unknown>,
  TType extends string = string,
> {
  readonly key: string | null;
  readonly props: TProps;
  readonly type: TType;
}

/** Renderable node type accepted as children in static React trees. */
export type StaticReactNode =
  | bigint
  | boolean
  | Iterable<StaticReactNode>
  | number
  | StaticReactElement<any, any>
  | string
  | null
  | undefined;

export type StaticReactChildInput =
  | Iterable<StaticReactChildInput>
  | PromiseLike<any>
  | StaticReactNode;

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

/** Props passed to static element components rendered by `EditorStatic`. */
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

/** Props passed to static text leaf components rendered by `EditorStatic`. */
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

/** Props passed to custom static leaf render callbacks. */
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

/** Props passed to custom static node wrapper callbacks around rendered elements. */
export interface RenderStaticNodeWrapperProps<TElement = ElementNode> {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly children?: StaticReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly element: UnwrapElementType<TElement>;
  readonly path: Path;
  readonly [key: string]: unknown;
}

/** Factory returning an optional wrapper component for a statically rendered element. */
export type RenderStaticNodeWrapper<TElement = ElementNode> = (
  props: RenderStaticNodeWrapperProps<TElement>
) =>
  | ((props: RenderStaticNodeWrapperProps<TElement>) => StaticReactNode)
  | undefined;

/** Props configuring the read-only `EditorStatic` React renderer. */
export interface EditorStaticProps {
  readonly includeStringSpan?: boolean;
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
  readonly kit?: StaticKit;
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

export type StaticDecoration = {
  at?: Path | Point;
  block?: boolean;
  from?: Path;
  key?: string;
  kind: 'widget' | 'replace';
  range?: { anchor: Point; focus: Point };
  render?: () => StaticReactNode;
  side?: number;
  to?: Path;
};

export type StaticInterval = {
  item: StaticDecoration;
  start: Point;
  end: Point;
};

export interface InlineAuthoredEntryLike {
  readonly author?: unknown;
  readonly authorId?: unknown;
  readonly before?: unknown;
  readonly key?: unknown;
  readonly kind?: unknown;
  readonly prev?: unknown;
  readonly type?: unknown;
  readonly userId?: unknown;
}
