import type {
  DocumentJSON,
  Editor,
  ElementNode,
  NodeJSON,
  NodeKey,
  TextNode,
} from '../core';

export type StaticPath = readonly number[];

export type StaticPoint = Readonly<{
  offset: number;
  path: StaticPath;
  root?: string;
}>;

export type StaticSchemaConfig = Readonly<{
  readonly root?: unknown;
  readonly [key: string]: unknown;
}>;

export interface StaticDecoration {
  readonly at?: StaticPath | StaticPoint;
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly attrs?: Readonly<Record<string, unknown>>;
  readonly block?: boolean;
  readonly className?: string;
  readonly from?: StaticPath;
  readonly key?: string;
  readonly kind: 'replace' | 'widget';
  readonly range?: {
    readonly anchor: StaticPoint;
    readonly focus: StaticPoint;
  };
  readonly render?: unknown;
  readonly side?: number;
  readonly to?: StaticPath;
}

export interface StaticInterval {
  readonly end: StaticPoint;
  readonly item: StaticDecoration;
  readonly start: StaticPoint;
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
  readonly resolveKey?: (node: NodeJSON) => NodeKey;
  readonly root?: string;
  readonly widgetTypes?: ReadonlySet<string>;
}

/** Diagnostic emitted while rendering static HTML output. */
export interface StaticHtmlDiagnostic {
  readonly code: string;
  readonly impact?: 'lossless' | 'lossy' | (string & {});
  readonly message: string;
  readonly plugin?: string;
  readonly severity: 'error' | 'warning';
}

/** Serialized static HTML string paired with any render diagnostics. */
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

/** Light React node union emitted by `EditorStatic` without requiring React DOM. */
export type StaticReactNode =
  | bigint
  | boolean
  | Iterable<StaticReactNode>
  | number
  | StaticReactElement
  | string
  | null
  | undefined;

export type StaticReactChildInput =
  | Iterable<StaticReactChildInput>
  | PromiseLike<unknown>
  | StaticReactNode;

type Unwrap<T, B> = T extends { readonly __nodeType?: infer N }
  ? N extends B
    ? B extends N
      ? B
      : N
    : B
  : T extends B
    ? B extends T
      ? B
      : T
    : B;

/** Props passed to static element components rendered by `EditorStatic`. */
export interface EditorElementProps<TElement = ElementNode, TPlugin = unknown> {
  readonly as?: string;
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly children?: StaticReactNode;
  readonly className?: string;
  readonly editor: Editor;
  readonly element: Unwrap<TElement, ElementNode>;
  readonly nodeKey?: NodeKey;
  readonly path: StaticPath;
  readonly plugin?: TPlugin;
  readonly slots: Readonly<Record<string, unknown>>;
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
  /**
   * Lays the ink of the rendered document over its blocks. It needs
   * `InkExportPlugin` from `platejs/ink/export`, and throws without it.
   */
  readonly includeInk?: boolean;
  readonly inertRemoteMedia?: boolean;
  readonly kit?: unknown;
  readonly presentation?: unknown;
  readonly projectDocument?: (
    doc: DocumentJSON,
    projection: 'accepted' | 'proposed'
  ) => DocumentJSON;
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
  readonly document?: DocumentJSON | readonly NodeJSON[];
  readonly plugins?: never;
  readonly schema?: never;
}

/** Options for rendering a detached document or node list via `renderStaticHtml`. */
export interface RenderStaticHtmlDocumentOptions extends BaseOpts {
  readonly document?: never;
  readonly plugins?: readonly unknown[];
  readonly schema?: StaticSchemaConfig;
  readonly title?: string;
}

/** Props configuring the read-only `EditorStatic` React renderer. */
export interface EditorStaticProps extends BaseOpts {
  readonly children?: StaticReactNode;
  readonly className?: string;
  readonly dir?: string;
  readonly document?: DocumentJSON | readonly NodeJSON[];
  readonly fragment?: readonly NodeJSON[];
  readonly id?: string;
  readonly includeStringSpan?: boolean;
  readonly lang?: string;
  readonly role?: string;
  readonly style?: StyleProp;
  readonly title?: string;
  readonly value?: DocumentJSON | readonly NodeJSON[];
}
