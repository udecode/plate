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

export interface StaticDecoration {
  readonly at?: Path | Point;
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly attrs?: Readonly<Record<string, unknown>>;
  readonly block?: boolean;
  readonly className?: string;
  readonly from?: Path;
  readonly key?: string;
  readonly kind: 'replace' | 'widget';
  readonly range?: { readonly anchor: Point; readonly focus: Point };
  readonly render?: unknown;
  readonly side?: number;
  readonly to?: Path;
}

export interface StaticInterval {
  readonly end: Point;
  readonly item: StaticDecoration;
  readonly start: Point;
}

export interface SerializeStaticOptions {
  readonly editor?: Editor;
  readonly externalTextFallback?: (el: ElementNode) => string | undefined;
  readonly includeEditorAttrs?: boolean;
  readonly inertRemoteMedia?: boolean;
  readonly kit?: unknown;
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

export interface StaticHtmlDiagnostic {
  readonly code: string;
  readonly impact?: 'lossless' | 'lossy' | (string & {});
  readonly message: string;
  readonly plugin?: string;
  readonly severity: 'error' | 'warning';
}
export interface StaticHtmlResult {
  readonly data: string;
  readonly diagnostics: readonly StaticHtmlDiagnostic[];
}
type StyleProp = Readonly<Record<string, string | number | undefined>> | object;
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
export type StaticReactChildInput =
  | Iterable<StaticReactChildInput>
  | PromiseLike<any>
  | StaticReactNode;
type Unwrap<T, B> = T extends { readonly __nodeType?: infer N }
  ? N extends B
    ? B extends N
      ? any
      : N
    : any
  : T extends B
    ? B extends T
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
  readonly element: Unwrap<TElement, ElementNode>;
  readonly path: Path;
  readonly plugin?: TPlugin;
  readonly slots: any;
  readonly style?: StyleProp;
}

/** Props passed to static text leaf components rendered by `EditorStatic`. */
export interface EditorLeafProps<TText = TextNode, TPlugin = unknown> {
  readonly as?: string;
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly children?: StaticReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly leaf: Unwrap<TText, TextNode>;
  readonly plugin?: TPlugin;
  readonly style?: StyleProp;
  readonly text?: Unwrap<TText, TextNode>;
  readonly [key: string]: unknown;
}

interface BaseOpts {
  readonly component?: unknown;
  readonly editor?: Editor;
  readonly externalTextFallback?: (el: ElementNode) => string | undefined;
  readonly includeEditorAttrs?: boolean;
  readonly includeInk?: boolean;
  readonly inertRemoteMedia?: boolean;
  readonly kit?: unknown;
  readonly presentation?: unknown;
  readonly projectDocument?: (
    doc: DocumentValue,
    projection: 'accepted' | 'proposed'
  ) => DocumentValue;
  readonly projection?: 'accepted' | 'proposed' | (string & {});
  readonly props?: Readonly<Record<string, unknown>> & {
    readonly document?: never;
    readonly editor?: never;
    readonly fragment?: never;
    readonly inertRemoteMedia?: never;
    readonly presentation?: never;
  };
  readonly renderToStaticMarkup?: (element: StaticReactElement) => string;
  readonly renderWidgetStatic?: (
    element: ElementNode,
    childrenHtml: string
  ) => string | undefined;
  readonly root?: string;
  readonly [key: string]: unknown;
}

/** Options for rendering a live editor via `renderStaticHtml`. */
export interface RenderStaticHtmlOptions extends BaseOpts {
  readonly document?: DocumentValue | readonly Descendant[];
  readonly plugins?: never;
  readonly schema?: never;
}
/** Options for rendering a detached document or node list via `renderStaticHtml`. */
export interface RenderStaticHtmlDocumentOptions extends BaseOpts {
  readonly document?: never;
  readonly plugins?: readonly unknown[];
  readonly schema?: SchemaIdentityConfig;
  readonly title?: string;
}

/** Props configuring the read-only `EditorStatic` React renderer. */
export interface EditorStaticProps extends BaseOpts {
  readonly children?: StaticReactNode;
  readonly className?: string;
  readonly dir?: string;
  readonly document?: DocumentValue | readonly Descendant[];
  readonly fragment?: readonly Descendant[];
  readonly id?: string;
  readonly includeStringSpan?: boolean;
  readonly lang?: string;
  readonly role?: string;
  readonly style?: StyleProp;
  readonly title?: string;
  readonly value?: DocumentValue | readonly Descendant[];
}
