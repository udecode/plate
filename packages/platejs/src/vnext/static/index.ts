import {
  type CompiledKit,
  decodeHtmlEntities,
  defaultElementSpec,
  type Descendant,
  type DocumentValue,
  type DOMElementSpecHint,
  type Editor,
  type ElementNode,
  escapeHtmlAttr,
  isSafeObjectKey,
  type NodeKey,
  type Path,
  renderNodeToHtml,
  sanitizeHtmlFragment,
  sanitizeUrl,
  type TextNode,
} from '../core';

export interface SerializeStaticOptions {
  readonly externalTextFallback?: (element: ElementNode) => string | undefined;
  readonly includeEditorAttrs?: boolean;
  readonly inertRemoteMedia?: boolean;
  readonly kit?: CompiledKit;
  readonly renderWidgetStatic?: (
    element: ElementNode,
    childrenHtml: string
  ) => string | undefined;
  readonly resolveKey?: (node: Descendant) => NodeKey;
  readonly root?: string;
  readonly widgetTypes?: ReadonlySet<string>;
}

const REMOTE_MEDIA_URL_RE = /^(?:https?:|\/\/|\\\\)/iu;
const MEDIA_NODE_TYPES = new Set([
  'audio',
  'iframe',
  'image',
  'img',
  'source',
  'video',
]);

function isRemoteMediaUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return false;
  if (REMOTE_MEDIA_URL_RE.test(trimmed)) return true;
  if (trimmed.includes('&')) {
    const decoded = decodeHtmlEntities(trimmed).trim();
    if (REMOTE_MEDIA_URL_RE.test(decoded)) return true;
  }
  return false;
}

function splitSrcsetCandidates(
  raw: string
): Array<{ readonly candidate: string; readonly url: string }> {
  const out: Array<{ readonly candidate: string; readonly url: string }> = [];
  const n = raw.length;
  let i = 0;
  const isWs = (c: number) =>
    c === 32 || c === 9 || c === 10 || c === 12 || c === 13;

  while (i < n) {
    while (i < n && (isWs(raw.charCodeAt(i)) || raw.charCodeAt(i) === 44)) {
      i += 1;
    }
    if (i >= n) break;
    const urlStart = i;
    while (i < n && !isWs(raw.charCodeAt(i))) {
      i += 1;
    }
    let urlEnd = i;
    let endedWithComma = false;
    while (urlEnd > urlStart && raw.charCodeAt(urlEnd - 1) === 44) {
      urlEnd -= 1;
      endedWithComma = true;
    }
    const url = raw.slice(urlStart, urlEnd);
    let desc = '';
    if (!endedWithComma) {
      const descStart = i;
      while (i < n && raw.charCodeAt(i) !== 44) {
        i += 1;
      }
      desc = raw.slice(descStart, i).trim();
      if (i < n && raw.charCodeAt(i) === 44) {
        i += 1;
      }
    }
    if (url.length > 0) {
      out.push({
        candidate: desc.length > 0 ? `${url} ${desc}` : url,
        url,
      });
    }
  }
  return out;
}

function neutralizeSrcsetValue(raw: string): {
  readonly inert: string | null;
  readonly safe: string | null;
} {
  const candidates = splitSrcsetCandidates(raw);
  const safeParts: string[] = [];
  const inertParts: string[] = [];
  for (const item of candidates) {
    if (isRemoteMediaUrl(item.url)) {
      inertParts.push(item.candidate);
    } else if (sanitizeUrl(item.url) !== null) {
      safeParts.push(item.candidate);
    }
  }
  return {
    inert: inertParts.length > 0 ? inertParts.join(', ') : null,
    safe: safeParts.length > 0 ? safeParts.join(', ') : null,
  };
}

function neutralizeMediaAttrs(
  attrs: Readonly<Record<string, string | undefined>>
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [key, val] of Object.entries(attrs)) {
    if (val === undefined) continue;
    const lower = key.toLowerCase();
    if (lower === 'src' || lower === 'poster') {
      if (isRemoteMediaUrl(val)) {
        out[`data-inert-${lower}`] = val;
      } else {
        out[key] = val;
      }
    } else if (lower === 'srcset') {
      const { inert, safe } = neutralizeSrcsetValue(val);
      if (safe !== null) out[key] = safe;
      if (inert !== null) out['data-inert-srcset'] = inert;
    } else {
      out[key] = val;
    }
  }
  return out;
}

function resolveInertMediaElementSpec(
  el: ElementNode,
  path: Path,
  kit: CompiledKit | undefined
): DOMElementSpecHint {
  const kitFn = kit?.domElementSpecs.get(el.type);
  const base = kitFn
    ? kitFn(el, path)
    : defaultElementSpec(el, { schema: kit?.schema });

  let attrs: Record<string, string | undefined> | undefined = base.attrs
    ? { ...base.attrs }
    : undefined;

  if (MEDIA_NODE_TYPES.has(el.type)) {
    const rawSrc =
      typeof el.url === 'string'
        ? el.url
        : typeof el.src === 'string'
          ? el.src
          : undefined;
    const rawPoster = typeof el.poster === 'string' ? el.poster : undefined;
    const rawSrcset = typeof el.srcset === 'string' ? el.srcset : undefined;
    if (rawSrc !== undefined && attrs?.src === undefined) {
      attrs ??= {};
      attrs.src = rawSrc;
    }
    if (rawPoster !== undefined && attrs?.poster === undefined) {
      attrs ??= {};
      attrs.poster = rawPoster;
    }
    if (rawSrcset !== undefined && attrs?.srcset === undefined) {
      attrs ??= {};
      attrs.srcset = rawSrcset;
    }
  }

  if (!attrs) return base;
  return {
    ...base,
    attrs: neutralizeMediaAttrs(attrs),
  };
}

function neutralizeCustomMediaTagsHtml(html: string): string {
  return html.replace(
    /<(img|video|audio|source|iframe)\b([^>]*)>/giu,
    (fullTag, tagName: string, rawAttrs: string) => {
      if (!rawAttrs) return fullTag;
      const selfClosing = /\/\s*$/u.test(rawAttrs);
      const body = selfClosing ? rawAttrs.replace(/\/\s*$/u, '') : rawAttrs;
      const rewritten = body.replace(
        /(\s+)([a-zA-Z_][a-zA-Z0-9_:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu,
        (
          attrMatch,
          ws: string,
          attrName: string,
          dq: string | undefined,
          sq: string | undefined,
          uq: string | undefined
        ) => {
          const val = dq ?? sq ?? uq;
          if (val === undefined) return attrMatch;
          const lower = attrName.toLowerCase();
          if (lower === 'src' || lower === 'poster') {
            const decoded = decodeHtmlEntities(val);
            if (isRemoteMediaUrl(decoded)) {
              return `${ws}data-inert-${lower}="${escapeHtmlAttr(decoded)}"`;
            }
            return attrMatch;
          }
          if (lower === 'srcset') {
            const decoded = decodeHtmlEntities(val);
            const { inert, safe } = neutralizeSrcsetValue(decoded);
            if (inert === null) return attrMatch;
            let out = '';
            if (safe !== null) {
              out += `${ws}srcset="${escapeHtmlAttr(safe)}"`;
            }
            out += `${ws}data-inert-srcset="${escapeHtmlAttr(inert)}"`;
            return out;
          }
          return attrMatch;
        }
      );
      return `<${tagName}${rewritten}${selfClosing ? ' /' : ''}>`;
    }
  );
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
  let { kit } = options;
  let { resolveKey } = options;
  if (Array.isArray(source)) {
    nodes = source;
  } else if ('read' in source && 'kit' in source) {
    const ed = source as Editor;
    nodes = ed.read.children(options.root);
    kit ??= ed.kit;
    if (options.includeEditorAttrs && !resolveKey) {
      resolveKey = (n) =>
        ed.read.key(n, options.root) ?? (0 as unknown as NodeKey);
    }
  } else {
    const doc = source as DocumentValue;
    nodes =
      options.root !== undefined
        ? options.root.length > 0 &&
          isSafeObjectKey(options.root) &&
          doc.roots &&
          Object.hasOwn(doc.roots, options.root)
          ? doc.roots[options.root]
          : []
        : doc.children;
  }

  const inertRemoteMedia = options.inertRemoteMedia === true;
  const domSpec = inertRemoteMedia
    ? {
        element: (el: ElementNode, path: Path) =>
          resolveInertMediaElementSpec(el, path, kit),
      }
    : undefined;
  const sanitizeCustomHtml = inertRemoteMedia
    ? (raw: string) => neutralizeCustomMediaTagsHtml(sanitizeHtmlFragment(raw))
    : sanitizeHtmlFragment;

  let html = '';
  for (let i = 0; i < nodes.length; i += 1) {
    html += renderNodeToHtml(
      nodes[i],
      [i],
      {
        ...(domSpec ? { domSpec } : {}),
        externalTextFallback: options.externalTextFallback,
        includeEditorAttrs: options.includeEditorAttrs === true,
        kit,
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
  readonly fragment?: readonly Descendant[];
  readonly id?: string;
  readonly inertRemoteMedia?: boolean;
  readonly lang?: string;
  readonly presentation?: unknown;
  readonly role?: string;
  readonly style?: StaticStyleProperties;
  readonly title?: string;
  readonly value?: DocumentValue | readonly Descendant[];
  readonly [key: string]: unknown;
}

export function EditorStatic({
  className,
  document: docProp,
  editor,
  fragment,
  inertRemoteMedia,
  presentation: _presentation,
  value,
  ...props
}: EditorStaticProps): StaticReactElement {
  const source = editor ?? value ?? docProp ?? fragment;
  const html = source
    ? serializeToHtml(source, { inertRemoteMedia: inertRemoteMedia === true })
    : '';
  return createStaticElement('div', {
    ...props,
    ...(className !== undefined ? { className } : {}),
    dangerouslySetInnerHTML: { __html: html },
    'data-editor-static': 'true',
  });
}
