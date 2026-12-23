import {
  type Descendant,
  type Editor,
  type ElementNode,
  HtmlCodecPort,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Path,
  type TextNode,
} from '../core';
import { isFunction, isObj, isString } from '../core/plugin-utils';
import { decideInterchangeUrl } from '../interchange/url-policy';
import {
  escapeHtmlAttr,
  escapeHtmlText,
  isUnsafeCssValue,
  renderBasicNodeToHtml,
  SAFE_HTML_TAGS,
  sanitizeStyleString,
  sanitizeTag,
  sanitizeUrl,
  serializeAttrs,
  serializeStyle,
  VOID_TAGS,
} from './core-html';
import { compileHtmlToNodes, type HtmlCodecDescriptor } from './html-parse';
import { LEAF_MARK_TAGS } from './html-scan';

const CLIPBOARD_MARK_TAGS: ReadonlyArray<readonly [string, string]> = [
  ...LEAF_MARK_TAGS.filter(([k]) => k !== 'code'),
  ['code', 'code'],
  ['kbd', 'kbd'],
];

export const STYLE_MARK_CSS: ReadonlyArray<readonly [string, string]> = [
  ['fontSize', 'font-size'],
  ['color', 'color'],
  ['backgroundColor', 'background-color'],
  ['fontFamily', 'font-family'],
];

const INDENT_KEYS = [
  'indent',
  'indentStart',
  'indentEnd',
  'firstLineIndent',
  'listType',
] as const;

export const hasIndentProp = (node: Descendant) =>
  isElementNode(node) && INDENT_KEYS.some((k) => node[k] !== undefined);

const defineFormatsIdentity = <T>(formats: T): T => formats;

export function resolvePluginFormats(
  entry: Editor['kit']['pluginsOrdered'][number],
  extraCtx: Record<string, unknown>
): Record<string, unknown> | null {
  const raw = (entry.handle.spec as unknown as Record<string, unknown>).formats;
  if (typeof raw !== 'function') return isObj(raw) ? raw : null;
  try {
    const res = (raw as (ctx: Record<string, unknown>) => unknown)({
      defineFormats: defineFormatsIdentity,
      ...extraCtx,
    });
    return isObj(res) ? res : null;
  } catch {
    return null;
  }
}

export const formatCodecAttrs = (
  rawAttrs: Readonly<Record<string, unknown>> | undefined,
  options?: {
    readonly className?: string;
    readonly keepCodecAttrs?: boolean;
    readonly style?: unknown;
  }
): string => {
  const ordinary: Record<string, string | undefined> = {};
  const codecFields: Record<string, string> = {};
  if (isObj(rawAttrs) && !Array.isArray(rawAttrs)) {
    for (const [k, v] of Object.entries(rawAttrs)) {
      if (v == null || v === false || !isSafeObjectKey(k)) continue;
      const lower = k.toLowerCase();
      const isCodec =
        lower.startsWith('data-editor-html-') ||
        lower === 'data-editor-keep-with-next';
      if (
        !options?.keepCodecAttrs &&
        /^(?:data-authored|data-editor|data-slate-.*)$/i.test(k)
      ) {
        continue;
      }
      const str =
        typeof v === 'string' ||
        typeof v === 'number' ||
        typeof v === 'bigint' ||
        typeof v === 'symbol'
          ? String(v)
          : '';
      (options?.keepCodecAttrs && isCodec ? codecFields : ordinary)[k] = str;
    }
  }
  let styleObj: Record<string, string | number | undefined> | undefined;
  if (isString(options?.style) && options.style) {
    const safe = sanitizeStyleString(options.style);
    if (safe) {
      ordinary.style = ordinary.style ? `${ordinary.style};${safe}` : safe;
    }
  } else if (isObj(options?.style) && !Array.isArray(options.style)) {
    styleObj = options.style as Record<string, string | number | undefined>;
  }
  return serializeAttrs(
    ordinary,
    options?.className || undefined,
    styleObj,
    options?.keepCodecAttrs ? codecFields : undefined
  );
};

export const HTML_CONTENT_SENTINEL = Symbol('editor.html.content');

export class HtmlRootContent {
  readonly html: string;
  constructor(html: string) {
    this.html = html;
  }
}

export const renderEncodedDescriptor = (
  desc: unknown,
  childrenHtml: string,
  options?: {
    readonly defaultTag?: string;
    readonly extraAttrs?: Readonly<
      Record<string, boolean | string | undefined>
    >;
    readonly keepCodecAttrs?: boolean;
    readonly rawStrings?: boolean;
  }
): string | null => {
  if (desc == null || desc === false) return options?.rawStrings ? null : '';
  if (desc === HTML_CONTENT_SENTINEL) return childrenHtml;
  if (desc instanceof HtmlRootContent) return desc.html;
  if (typeof desc === 'string') {
    return options?.rawStrings ? desc : escapeHtmlText(desc);
  }
  const childOpts = options?.extraAttrs
    ? { ...options, extraAttrs: undefined }
    : options;
  if (Array.isArray(desc)) {
    return desc
      .map(
        (item) => renderEncodedDescriptor(item, childrenHtml, childOpts) ?? ''
      )
      .join('');
  }
  if (!isObj(desc)) return options?.rawStrings ? null : '';
  if (options?.rawStrings && isString(desc.html)) return desc.html;
  if (typeof desc.text === 'string' && typeof desc.tag !== 'string') {
    return escapeHtmlText(desc.text);
  }
  const rawTag =
    isString(desc.tag) && desc.tag ? desc.tag : options?.defaultTag;
  if (!rawTag) return options?.rawStrings ? null : '';
  const tag = options?.rawStrings
    ? sanitizeTag(rawTag, options.defaultTag ?? 'div')
    : rawTag.toLowerCase();
  if (!SAFE_HTML_TAGS.has(tag)) {
    return desc.children === HTML_CONTENT_SENTINEL ? childrenHtml : '';
  }
  const attrsStr = formatCodecAttrs(
    {
      ...options?.extraAttrs,
      ...(isObj(desc.attributes ?? desc.attrs)
        ? ((desc.attributes ?? desc.attrs) as Record<string, unknown>)
        : {}),
    },
    {
      className: isString(desc.className) ? desc.className : undefined,
      keepCodecAttrs: options?.keepCodecAttrs,
      style: desc.style,
    }
  );
  if (VOID_TAGS.has(tag)) return `<${tag}${attrsStr}>`;
  const inner =
    desc.children === undefined
      ? options?.rawStrings
        ? childrenHtml
        : ''
      : options?.rawStrings && isString(desc.children)
        ? desc.children
        : (renderEncodedDescriptor(desc.children, childrenHtml, childOpts) ??
          '');
  return `<${tag}${attrsStr}>${inner}</${tag}>`;
};

const wrapStandardLeafMarks = (
  leaf: TextNode,
  initialHtml: string,
  handled: ReadonlySet<string>
): string => {
  let inner = initialHtml;
  const rec = leaf as Record<string, unknown>;
  for (const [k, tag] of CLIPBOARD_MARK_TAGS) {
    if (!handled.has(k) && rec[k]) inner = `<${tag}>${inner}</${tag}>`;
  }
  if (
    !handled.has('script') &&
    (leaf.script === 'sub' || leaf.script === 'sup')
  ) {
    inner = `<${leaf.script}>${inner}</${leaf.script}>`;
  }
  const styles: string[] = [];
  for (const [k, cssProp] of STYLE_MARK_CSS) {
    if (handled.has(k)) continue;
    const val = rec[k];
    const cssVal =
      k === 'fontSize' && typeof val === 'number'
        ? `${val}px`
        : isString(val)
          ? val
          : '';
    if (cssVal && !isUnsafeCssValue(cssVal)) {
      styles.push(`${cssProp}: ${cssVal}`);
    }
  }
  return styles.length
    ? `<span style="${escapeHtmlAttr(styles.join('; '))}">${inner}</span>`
    : inner;
};

const plainTextOf = (node: Descendant): string =>
  isTextNode(node)
    ? node.text.replaceAll('\uFEFF', '')
    : node.children.map(plainTextOf).join('');

export const listKind = (
  el: ElementNode
): 'bulleted' | 'numbered' | 'task' | null => {
  if (
    el.listType === 'bulleted' ||
    el.listType === 'numbered' ||
    el.listType === 'task'
  ) {
    return el.listType;
  }
  if (typeof el.listStyleType === 'string' && el.listStyleType) {
    const t = el.listStyleType.toLowerCase();
    if (t === 'todo' || t === 'task') return 'task';
    return /^(?:disc|circle|square|bulleted)$/.test(t)
      ? 'bulleted'
      : 'numbered';
  }
  return null;
};

const isModernList = (node: Descendant): node is ElementNode =>
  isElementNode(node) && listKind(node) !== null;

export function serializeEditorNodesToHtml(
  editor: Editor,
  nodes: readonly Descendant[],
  basePath: Path = [],
  richOptions?: Readonly<{
    readonly renderFallback: (el: ElementNode, path: Path) => string;
    readonly serializeTable?: (
      el: ElementNode,
      path: Path,
      renderChildren: (
        children: readonly Descendant[],
        basePath: Path
      ) => string
    ) => string | null | undefined;
  }>
): string {
  const rich = Boolean(richOptions);
  const port = !basePath.length ? editor.getPort(HtmlCodecPort) : null;
  if (!rich && port) return port.serialize(nodes);
  const { kit } = editor;
  const htmlCodecs = kit.codecs.get('html');

  const encoders = new Map<string, HtmlCodecDescriptor>();
  for (const [k, v] of htmlCodecs ?? []) {
    if (isObj(v)) encoders.set(k, v);
  }
  if (rich) {
    for (const entry of kit.pluginsOrdered) {
      const spec = entry.handle.spec as unknown as Record<string, unknown>;
      const fmt = (resolvePluginFormats(entry, {
        plugins: kit.pluginsOrdered,
        schema: kit.schema,
      })?.html ?? spec.html) as HtmlCodecDescriptor | undefined;
      if (
        !isObj(fmt) ||
        (!isFunction(fmt.encode) && !isFunction(fmt.serialize))
      ) {
        continue;
      }
      const schemaRec = spec.schema as
        | { element?: { type?: string }; mark?: { key?: string } }
        | undefined;
      for (const k of [
        entry.handle.key,
        (spec.node as { type?: string } | undefined)?.type,
        schemaRec?.element?.type,
        schemaRec?.mark?.key,
      ]) {
        if (isString(k) && !encoders.has(k)) encoders.set(k, fmt);
      }
    }
  }

  const encodeProps = (
    node: Descendant,
    apply: (key: string, encoded: unknown) => void
  ) => {
    if (rich && isTextNode(node)) {
      for (const [k, v] of Object.entries(node)) {
        if (k === 'text' || v == null || v === false) continue;
        const enc = encoders.get(k);
        if (!enc || !isFunction(enc.encode)) continue;
        try {
          apply(k, enc.encode({ leaf: node, mark: k, node, value: v }));
        } catch {
          // Fall through
        }
      }
      return;
    }
    if (!htmlCodecs) return;
    const source = isTextNode(node)
      ? { leaf: node, marks: node }
      : { element: node, node };
    for (const [key, raw] of htmlCodecs) {
      const codec = raw as HtmlCodecDescriptor;
      if (!codec?.__isMark || !isFunction(codec.encode)) continue;
      const prop = codec.__key ?? key;
      const value = node[prop];
      if (value == null || value === false) continue;
      try {
        apply(prop, codec.encode({ ...source, preserve: () => {}, value }));
      } catch {
        // Ignore failing property encoder
      }
    }
  };

  const applyElProps = (n: ElementNode, html: string): string => {
    if (rich || !htmlCodecs || !html) return html;
    let extra = '';
    encodeProps(n, (_k, enc) => {
      if (isObj(enc)) {
        extra += formatCodecAttrs(
          (enc.attributes ?? enc.attrs) as Record<string, unknown> | undefined,
          {
            className: isString(enc.className) ? enc.className : undefined,
            style: enc.style,
          }
        );
      }
    });
    const idx = extra ? html.indexOf('>') : -1;
    return idx > 0 ? `${html.slice(0, idx)}${extra}${html.slice(idx)}` : html;
  };

  const renderElement = (n: ElementNode, path: Path): string => {
    const kids = (c: readonly Descendant[] = n.children, p: Path = path) =>
      renderList(c, p);
    const elCodec = encoders.get(n.type);
    if (elCodec && (rich || !elCodec.__isMark)) {
      const childrenHtml = kids();
      if (!rich && isFunction(elCodec.serialize)) {
        try {
          const res = elCodec.serialize(n, { childrenHtml });
          if (isString(res)) return applyElProps(n, res);
        } catch {
          // Fall through
        }
      }
      if (isFunction(elCodec.encode)) {
        try {
          const rendered = renderEncodedDescriptor(
            elCodec.encode({
              childrenHtml,
              content: childrenHtml,
              element: n,
              node: n,
              preserve: () => {},
              renderChildren: () => childrenHtml,
            }),
            childrenHtml,
            { defaultTag: rich ? undefined : 'div', rawStrings: true }
          );
          if (rendered !== null) return applyElProps(n, rendered);
        } catch {
          // Fall through
        }
      }
    }
    const tableHtml = richOptions?.serializeTable?.(n, path, kids);
    if (tableHtml != null) return tableHtml;

    const { type } = n;
    if (type === 'link' || type === 'a') {
      const dest = isString(n.url)
        ? decideInterchangeUrl('navigation', n.url)
        : null;
      const safeHref = dest?.ok ? dest.url : undefined;
      const extraAttrs = serializeAttrs({
        rel: rich && isString(n.rel) ? n.rel : undefined,
        target: isString(n.target) && n.target ? n.target : undefined,
        title: rich && isString(n.title) ? n.title : undefined,
      });
      const hrefAttr = safeHref ? ` href="${escapeHtmlAttr(safeHref)}"` : '';
      return applyElProps(n, `<a${hrefAttr}${extraAttrs}>${kids()}</a>`);
    }
    if (
      type === 'codeBlock' ||
      (rich && (type === 'code_block' || type === 'code-block'))
    ) {
      const text = plainTextOf(n);
      const trailing = text.match(/\n+$/)?.[0].length ?? 0;
      const lang =
        (isString(n.language) && n.language) ||
        (rich && isString(n.lang) && n.lang) ||
        undefined;
      return `<pre${serializeAttrs(undefined, undefined, undefined, {
        'data-editor-html-code-meta':
          !rich && isString(n.meta) ? n.meta : undefined,
        'data-editor-html-code-trailing-newlines':
          !rich || trailing > 0 ? String(trailing) : undefined,
        'data-editor-html-language': lang,
      })}><code>${rich ? kids() : escapeHtmlText(text)}</code></pre>`;
    }
    if (rich && /^(?:image|img|mediaEmbed|media_embed)$/.test(type)) {
      const isEmbed = type.startsWith('media');
      const src = sanitizeUrl(isString(n.url) ? n.url : '') || undefined;
      const w =
        typeof n.width === 'number' && Number.isFinite(n.width)
          ? `${n.width}px`
          : isString(n.width) && !isUnsafeCssValue(n.width)
            ? n.width
            : undefined;
      const body = isEmbed
        ? `<iframe${serializeAttrs({ src })}></iframe>`
        : `<img${serializeAttrs({
            alt: isString(n.alt) ? n.alt : '',
            height:
              typeof n.naturalHeight === 'number'
                ? String(n.naturalHeight)
                : undefined,
            src,
            width:
              typeof n.naturalWidth === 'number'
                ? String(n.naturalWidth)
                : undefined,
          })} />`;
      return `<figure${serializeAttrs(
        {
          class: isEmbed ? 'editor-media-embed' : 'editor-image',
          style: w ? serializeStyle({ width: w }) || undefined : undefined,
        },
        undefined,
        undefined,
        isEmbed
          ? {
              'data-editor-html-media-provider':
                isString(n.provider) && n.provider ? n.provider : undefined,
              'data-editor-html-media-source-url':
                isString(n.sourceUrl) && n.sourceUrl ? n.sourceUrl : undefined,
              'data-editor-html-media-url': src,
              'data-editor-html-media-width': w,
            }
          : undefined
      )}>${body}${plainTextOf(n) ? `<figcaption>${kids()}</figcaption>` : ''}</figure>`;
    }
    if (type === 'paragraph' || type === 'p') {
      return applyElProps(n, `<p>${kids()}</p>`);
    }
    if (richOptions) {
      if (type === 'heading' || /^h[1-6]$/.test(type)) {
        const level =
          type === 'heading'
            ? typeof n.level === 'number' && n.level >= 1 && n.level <= 6
              ? n.level
              : 1
            : Number(type[1]);
        return `<h${level}>${kids()}</h${level}>`;
      }
      if (type === 'blockquote' || type === 'block-quote') {
        return `<blockquote>${kids()}</blockquote>`;
      }
      return richOptions.renderFallback(n, path);
    }
    return renderBasicNodeToHtml(
      type === 'tableCell' && n.header === true
        ? { ...n, type: 'tableHeader' }
        : n,
      path,
      false,
      kit
    );
  };

  const renderList = (
    list: readonly Descendant[],
    parentPath: Path
  ): string => {
    const parts: string[] = [];
    for (let i = 0; i < list.length;) {
      const node = list[i];
      if (isTextNode(node)) {
        let inner = escapeHtmlText(
          rich ? node.text.replaceAll('\uFEFF', '') : node.text
        );
        const handled = new Set<string>();
        encodeProps(node, (key, encoded) => {
          const rendered = renderEncodedDescriptor(encoded, inner, {
            defaultTag: 'span',
            rawStrings: true,
          });
          if (rendered !== null) {
            inner = rendered;
            handled.add(key);
          }
        });
        parts.push(wrapStandardLeafMarks(node, inner, handled));
        i += 1;
        continue;
      }
      if (rich && port && hasIndentProp(node)) {
        const start = i;
        do {
          i += 1;
        } while (i < list.length && hasIndentProp(list[i]));
        parts.push(port.serialize(list.slice(start, i)));
        continue;
      }
      if (rich && isModernList(node)) {
        const listTag = listKind(node) === 'numbered' ? 'ol' : 'ul';
        const items: string[] = [];
        while (i < list.length && isModernList(list[i])) {
          const item = list[i] as ElementNode;
          const itemType = listKind(item) ?? 'bulleted';
          if ((itemType === 'numbered' ? 'ol' : 'ul') !== listTag) break;
          const num = (v: unknown) =>
            typeof v === 'number' ? String(v) : undefined;
          items.push(
            `<li${serializeAttrs(undefined, undefined, undefined, {
              'data-editor-html-checked':
                typeof item.checked === 'boolean'
                  ? String(item.checked)
                  : undefined,
              'data-editor-html-indent': num(item.indent),
              'data-editor-html-list-id': isString(item.listId)
                ? item.listId
                : undefined,
              'data-editor-html-list-start': num(item.listStart),
              'data-editor-html-list-style': isString(item.listStyle)
                ? item.listStyle
                : undefined,
              'data-editor-html-list-type': itemType,
            })}>${renderList(item.children, [...parentPath, i])}</li>`
          );
          i += 1;
        }
        parts.push(`<${listTag}>${items.join('')}</${listTag}>`);
        continue;
      }
      parts.push(renderElement(node, [...parentPath, i]));
      i += 1;
    }
    return parts.join('');
  };

  return renderList(nodes, basePath);
}

export function clipboardCodec(editor: Editor) {
  return {
    parse: (html: string): readonly Descendant[] => {
      const codec = editor.getPort(HtmlCodecPort);
      if (codec) return codec.parse(html);
      const { kit } = editor;
      const htmlCodecs = kit.codecs.get('html');
      const knownMarkKeys = new Set<string>(kit.pluginsByKey.keys());
      for (const k of htmlCodecs?.keys() ?? []) knownMarkKeys.add(k);
      return compileHtmlToNodes(html, {
        allowImages:
          kit.schema.nodes.has('img') ||
          kit.schema.nodes.has('image') ||
          kit.pluginsByKey.has('img') ||
          kit.pluginsByKey.has('image'),
        htmlCodecs,
        knownMarkKeys,
        schema: kit.schema,
      });
    },
    serialize: (nodes: readonly Descendant[]): string =>
      serializeEditorNodesToHtml(editor, nodes),
  };
}
