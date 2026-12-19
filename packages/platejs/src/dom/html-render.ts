import {
  type CompiledKit,
  type CompiledSchema,
  defaultElementSpec,
  type Descendant,
  type Editor,
  type ElementNode,
  escapeHtmlAttr,
  escapeHtmlText,
  isElementNode,
  isTextNode,
  isUnsafeCssValue,
  type NodeKey,
  type Path,
  renderLeafToHtml,
  renderNodeToHtml,
  sanitizeHtmlFragment,
  sanitizeSrcset,
  sanitizeStyleString,
  sanitizeTag,
  sanitizeUrl,
  serializeAttrs,
  serializeStyle,
  type TextNode,
} from '../core';
import type { DOMSpec, EditorDomElement, WidgetHoleHooks } from './types';

export {
  defaultElementSpec,
  escapeHtmlAttr,
  escapeHtmlText,
  isUnsafeCssValue,
  sanitizeSrcset,
  sanitizeStyleString,
  sanitizeTag,
  sanitizeUrl,
  serializeAttrs,
  serializeStyle,
};

/** Renders a single text leaf into editor DOM HTML markup. */
export function renderLeafHtml(
  leaf: TextNode,
  path: Path,
  domSpec?: DOMSpec,
  emitEmptyBr = true
): string {
  return renderLeafToHtml(leaf, path, {
    domSpec,
    emitEmptyBr,
    includeEditorAttrs: true,
    wrapStringSpan: true,
  });
}

/** Renders a single document node into editor DOM HTML markup. */
export function renderNodeHtml(
  node: Descendant,
  path: Path,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  resolveKey?: (node: Descendant) => NodeKey,
  schema?: CompiledSchema,
  kit?: CompiledKit,
  readOnly?: boolean,
  insideInline = false,
  editor?: unknown
): string {
  const widgetTypes = widgetHooks?.widgetTypes?.();
  return renderNodeToHtml(
    node,
    path,
    {
      domSpec,
      editor,
      hasWidgetComponent: widgetHooks?.hasWidgetComponent,
      includeEditorAttrs: true,
      isWidgetElement:
        widgetTypes !== undefined ? undefined : widgetHooks?.isWidgetElement,
      kit,
      readOnly,
      renderWidgetStatic: widgetHooks?.renderWidgetStatic,
      resolveKey,
      sanitizeCustomHtml: sanitizeHtmlFragment,
      schema: schema ?? kit?.schema,
      widgetTypes,
      wrapStringSpan: true,
    },
    insideInline,
    false
  );
}

/** Renders a contiguous batch of top-level nodes into a single HTML string. */
export function renderNodesBatchHtml(
  nodes: readonly Descendant[],
  startIdx: number,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  resolveKey?: (node: Descendant) => NodeKey,
  schema?: CompiledSchema,
  kit?: CompiledKit,
  readOnly?: boolean,
  editor?: unknown
): string {
  const widgetTypes = widgetHooks?.widgetTypes?.();
  const renderOpts = {
    domSpec,
    editor,
    hasWidgetComponent: widgetHooks?.hasWidgetComponent,
    includeEditorAttrs: true,
    isWidgetElement:
      widgetTypes !== undefined ? undefined : widgetHooks?.isWidgetElement,
    kit,
    readOnly,
    renderWidgetStatic: widgetHooks?.renderWidgetStatic,
    resolveKey,
    sanitizeCustomHtml: sanitizeHtmlFragment,
    schema: schema ?? kit?.schema,
    widgetTypes,
    wrapStringSpan: true,
  };
  const sharedPath: number[] = [0];
  const hasCustom = Boolean(
    domSpec?.element ||
    domSpec?.leaf ||
    domSpec?.decorateTextLeaf ||
    renderOpts.isWidgetElement ||
    kit?.domElementSpecs.size ||
    kit?.domLeafSpecs.length ||
    kit?.injects.length
  );
  const parts = new Array<string>(nodes.length);
  for (let i = 0; i < nodes.length; i += 1) {
    sharedPath[0] = startIdx + i;
    parts[i] = renderNodeToHtml(
      nodes[i],
      hasCustom ? [startIdx + i] : sharedPath,
      renderOpts,
      false,
      false
    );
  }
  return parts.join('');
}

/** Attaches editor metadata properties onto a newly created block DOM element. */
export function hydrateNewBlockElement(
  el: EditorDomElement,
  node: Descendant,
  blockIndex: number | undefined,
  resolveKey?: (node: Descendant) => NodeKey
): EditorDomElement {
  if (blockIndex !== undefined) {
    el.__edBlockIdx = blockIndex;
  } else {
    el.__edBlockIdx = undefined;
  }
  el.__edNode = node;
  if (resolveKey) el.__edKey = resolveKey(node);
  if (
    isElementNode(node) &&
    node.children.length === 1 &&
    isTextNode(node.children[0]) &&
    el.childNodes.length === 1 &&
    el.firstChild?.nodeType === 3
  ) {
    el.__edTextNode = el.firstChild as globalThis.Text;
  }
  return el;
}

/** Parses an HTML fragment string into detached HTML elements. */
export function parseHtmlElements(doc: Document, html: string): HTMLElement[] {
  const tpl = doc.createElement('template');
  if ('content' in tpl && tpl.content) {
    tpl.innerHTML = html;
    return Array.from(tpl.content.children) as HTMLElement[];
  }
  const fallback = doc.createElement('div');
  fallback.innerHTML = html;
  return Array.from(fallback.children) as HTMLElement[];
}

/** Renders a node to HTML, parses it into a DOM element, and hydrates its metadata. */
export function createBlockElementFromHtml(
  doc: Document,
  node: Descendant,
  blockIndex: number | undefined,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  resolveKey?: (node: Descendant) => NodeKey,
  schema?: CompiledSchema,
  kit?: CompiledKit,
  path?: Path,
  readOnly?: boolean,
  insideInline = false,
  editor?: unknown
): EditorDomElement {
  const html = renderNodeHtml(
    node,
    path ?? (blockIndex !== undefined ? [blockIndex] : []),
    domSpec,
    widgetHooks,
    resolveKey,
    schema,
    kit,
    readOnly,
    insideInline,
    editor
  );
  const parsed = parseHtmlElements(doc, html);
  const el = (parsed[0] ?? doc.createElement('p')) as EditorDomElement;
  return hydrateNewBlockElement(el, node, blockIndex, resolveKey);
}

interface PluginHtmlFormatEncoder {
  readonly encode?: (ctx: Record<string, unknown>) => unknown;
  readonly serialize?: (node: unknown, ctx?: unknown) => unknown;
}

function collectPluginHtmlEncoders(
  editor: Editor
): ReadonlyMap<string, PluginHtmlFormatEncoder> {
  const encoders = new Map<string, PluginHtmlFormatEncoder>();
  const htmlCodecs = editor.kit.codecs.get('html');
  if (htmlCodecs) {
    for (const [key, codec] of htmlCodecs) {
      if (codec && typeof codec === 'object') {
        encoders.set(key, codec);
      }
    }
  }
  const defineFormats = <T>(spec: T): T => spec;
  for (const entry of editor.kit.pluginsOrdered) {
    const spec = entry.handle.spec as unknown as Record<string, unknown>;
    const rawFormats = spec.formats;
    let resolvedFormats: Record<string, unknown> | null = null;
    if (typeof rawFormats === 'function') {
      try {
        const res = (rawFormats as (ctx: Record<string, unknown>) => unknown)({
          defineFormats,
          plugins: editor.kit.pluginsOrdered,
          schema: editor.kit.schema,
        });
        if (res && typeof res === 'object') {
          resolvedFormats = res as Record<string, unknown>;
        }
      } catch {
        // Ignore failing format factories during clipboard serialization.
      }
    } else if (rawFormats && typeof rawFormats === 'object') {
      resolvedFormats = rawFormats as Record<string, unknown>;
    }
    const htmlFmt =
      (resolvedFormats?.html as PluginHtmlFormatEncoder | undefined) ??
      (spec.html as PluginHtmlFormatEncoder | undefined);
    if (
      htmlFmt &&
      typeof htmlFmt === 'object' &&
      (typeof htmlFmt.encode === 'function' ||
        typeof htmlFmt.serialize === 'function')
    ) {
      const schemaRec = spec.schema as
        | {
            readonly element?: { readonly type?: string };
            readonly mark?: { readonly key?: string };
          }
        | undefined;
      const nodeRec = spec.node as { readonly type?: string } | undefined;
      const keys = new Set<string>();
      if (typeof entry.handle.key === 'string') keys.add(entry.handle.key);
      if (typeof nodeRec?.type === 'string') keys.add(nodeRec.type);
      if (typeof schemaRec?.element?.type === 'string') {
        keys.add(schemaRec.element.type);
      }
      if (typeof schemaRec?.mark?.key === 'string') {
        keys.add(schemaRec.mark.key);
      }
      for (const k of keys) {
        if (!encoders.has(k)) encoders.set(k, htmlFmt);
      }
    }
  }
  return encoders;
}

function renderEncodedHtmlDescriptor(
  encoded: unknown,
  innerHtml: string
): string | null {
  if (typeof encoded === 'string') return encoded;
  if (!encoded || typeof encoded !== 'object') return null;
  const rec = encoded as {
    readonly attributes?: Readonly<Record<string, unknown>>;
    readonly attrs?: Readonly<Record<string, unknown>>;
    readonly className?: string;
    readonly html?: string;
    readonly style?: Readonly<Record<string, string | number>> | string;
    readonly tag?: string;
  };
  if (typeof rec.html === 'string') return rec.html;
  if (typeof rec.tag !== 'string' || !rec.tag) return null;
  const tag = sanitizeTag(rec.tag, 'span');
  const attrs: Record<string, string | undefined> = {};
  const rawAttrs = rec.attributes ?? rec.attrs;
  if (rawAttrs && typeof rawAttrs === 'object') {
    for (const [k, v] of Object.entries(rawAttrs)) {
      if (v === undefined || v === null || v === false) continue;
      attrs[k] =
        v === true
          ? ''
          : typeof v === 'string' ||
              typeof v === 'number' ||
              typeof v === 'bigint'
            ? String(v)
            : typeof v === 'symbol'
              ? v.toString()
              : JSON.stringify(v);
    }
  }
  if (typeof rec.className === 'string' && rec.className) {
    attrs.class = attrs.class
      ? `${attrs.class} ${rec.className}`
      : rec.className;
  }
  if (typeof rec.style === 'string' && rec.style) {
    const safeStyle = sanitizeStyleString(rec.style);
    if (safeStyle) {
      attrs.style = attrs.style ? `${attrs.style};${safeStyle}` : safeStyle;
    }
  } else if (rec.style && typeof rec.style === 'object') {
    const serialized = serializeStyle(rec.style);
    if (serialized) {
      attrs.style = attrs.style ? `${attrs.style};${serialized}` : serialized;
    }
  }
  const attrStr = serializeAttrs(attrs);
  if (tag === 'img' || tag === 'br' || tag === 'hr' || tag === 'col') {
    return `<${tag}${attrStr} />`;
  }
  return `<${tag}${attrStr}>${innerHtml}</${tag}>`;
}

function serializeClipboardLeafHtml(
  leaf: TextNode,
  encoders: ReadonlyMap<string, PluginHtmlFormatEncoder>
): string {
  let out = escapeHtmlText(leaf.text.replaceAll('\uFEFF', ''));
  for (const [k, v] of Object.entries(leaf)) {
    if (k === 'text' || v === undefined || v === null || v === false) continue;
    const enc = encoders.get(k);
    if (enc && typeof enc.encode === 'function') {
      try {
        const res = enc.encode({ leaf, mark: k, node: leaf, value: v });
        const wrapped = renderEncodedHtmlDescriptor(res, out);
        if (wrapped !== null) {
          out = wrapped;
          continue;
        }
      } catch {
        // Fall through to built-in mark serialization.
      }
    }
    if (k === 'code' && v) out = `<code>${out}</code>`;
    else if (k === 'bold' && v) out = `<strong>${out}</strong>`;
    else if (k === 'italic' && v) out = `<em>${out}</em>`;
    else if (k === 'underline' && v) out = `<u>${out}</u>`;
    else if (k === 'strikethrough' && v) out = `<s>${out}</s>`;
    else if (k === 'subscript' && v) out = `<sub>${out}</sub>`;
    else if (k === 'superscript' && v) out = `<sup>${out}</sup>`;
    else if (
      k === 'fontSize' &&
      (typeof v === 'string' || typeof v === 'number')
    ) {
      const cssVal = typeof v === 'number' ? `${v}px` : v;
      if (!isUnsafeCssValue(cssVal)) {
        out = `<span style="font-size: ${escapeHtmlAttr(cssVal)}">${out}</span>`;
      }
    } else if (k === 'color' && typeof v === 'string' && !isUnsafeCssValue(v)) {
      out = `<span style="color: ${escapeHtmlAttr(v)}">${out}</span>`;
    } else if (
      k === 'backgroundColor' &&
      typeof v === 'string' &&
      !isUnsafeCssValue(v)
    ) {
      out = `<span style="background-color: ${escapeHtmlAttr(v)}">${out}</span>`;
    }
  }
  return out;
}

function collectElementPlainText(node: Descendant): string {
  if (isTextNode(node)) return node.text.replaceAll('\uFEFF', '');
  return node.children.map(collectElementPlainText).join('');
}

function serializeTableBorderStyles(
  borders: unknown
): Readonly<Record<string, string>> {
  const styles: Record<string, string> = {};
  if (!borders || typeof borders !== 'object') return styles;
  for (const side of ['top', 'right', 'bottom', 'left'] as const) {
    const b = (borders as Record<string, unknown>)[side] as
      | {
          readonly color?: string;
          readonly style?: string;
          readonly width?: number;
        }
      | undefined;
    if (!b || typeof b !== 'object') continue;
    const width = typeof b.width === 'number' ? `${b.width}px` : '1px';
    const style = typeof b.style === 'string' ? b.style : 'solid';
    const color = typeof b.color === 'string' ? b.color : 'currentColor';
    const val = `${width} ${style} ${color}`;
    if (!isUnsafeCssValue(val)) {
      styles[`border-${side}`] = val;
    }
  }
  return styles;
}

function serializeClipboardElementHtml(
  editor: Editor,
  el: ElementNode,
  path: Path,
  encoders: ReadonlyMap<string, PluginHtmlFormatEncoder>
): string {
  const renderChildren = (children: readonly Descendant[], basePath: Path) =>
    serializeClipboardNodesList(editor, children, basePath, encoders);

  const enc = encoders.get(el.type);
  if (enc && typeof enc.encode === 'function') {
    try {
      const inner = renderChildren(el.children, path);
      const res = enc.encode({
        childrenHtml: inner,
        element: el,
        node: el,
        renderChildren: () => inner,
      });
      const rendered = renderEncodedHtmlDescriptor(res, inner);
      if (rendered !== null) return rendered;
    } catch {
      // Fall through to standard element serializers.
    }
  }

  const { type } = el;

  if (type === 'link' || type === 'a') {
    const rawUrl = typeof el.url === 'string' ? el.url : '';
    const safeUrl = sanitizeUrl(rawUrl) ?? '';
    const attrs: Record<string, string | undefined> = {
      href: safeUrl || undefined,
      rel: typeof el.rel === 'string' ? el.rel : undefined,
      target: typeof el.target === 'string' ? el.target : undefined,
      title: typeof el.title === 'string' ? el.title : undefined,
    };
    return `<a${serializeAttrs(attrs)}>${renderChildren(el.children, path)}</a>`;
  }

  if (type === 'table') {
    const styles: Record<string, string | number> = {};
    if (typeof el.marginLeft === 'number' && Number.isFinite(el.marginLeft)) {
      styles['margin-left'] = `${el.marginLeft}px`;
    }
    const styleStr = serializeStyle(styles);
    const tableAttrs = styleStr ? ` style="${escapeHtmlAttr(styleStr)}"` : '';
    let colgroup = '';
    if (Array.isArray(el.columnWidths) && el.columnWidths.length > 0) {
      const cols = (el.columnWidths as readonly unknown[])
        .map((w) => {
          if (typeof w === 'number' && Number.isFinite(w) && w > 0) {
            return `<col style="width: ${w}px" />`;
          }
          return '<col />';
        })
        .join('');
      colgroup = `<colgroup>${cols}</colgroup>`;
    }
    const rowsHtml = renderChildren(el.children, path);
    return `<table${tableAttrs}>${colgroup}<tbody>${rowsHtml}</tbody></table>`;
  }

  if (type === 'tableRow' || type === 'tr') {
    const styles: Record<string, string | number> = {};
    if (typeof el.height === 'number' && Number.isFinite(el.height)) {
      styles.height = `${el.height}px`;
    }
    const styleStr = serializeStyle(styles);
    const trAttrs = styleStr ? ` style="${escapeHtmlAttr(styleStr)}"` : '';
    return `<tr${trAttrs}>${renderChildren(el.children, path)}</tr>`;
  }

  if (type === 'tableCell' || type === 'td' || type === 'th') {
    const tag = type === 'th' || el.header === true ? 'th' : 'td';
    const styles: Record<string, string | number> = {
      ...serializeTableBorderStyles(el.borders),
    };
    if (
      typeof el.backgroundColor === 'string' &&
      !isUnsafeCssValue(el.backgroundColor)
    ) {
      styles['background-color'] = el.backgroundColor;
    }
    const attrs: Record<string, string | undefined> = {
      colspan:
        typeof el.colSpan === 'number' && el.colSpan > 1
          ? String(el.colSpan)
          : undefined,
      rowspan:
        typeof el.rowSpan === 'number' && el.rowSpan > 1
          ? String(el.rowSpan)
          : undefined,
      style: serializeStyle(styles) || undefined,
    };
    return `<${tag}${serializeAttrs(attrs)}>${renderChildren(el.children, path)}</${tag}>`;
  }

  if (type === 'codeBlock' || type === 'code_block' || type === 'code-block') {
    const rawText = collectElementPlainText(el);
    let trailingNewlines = 0;
    for (let i = rawText.length - 1; i >= 0 && rawText[i] === '\n'; i -= 1) {
      trailingNewlines += 1;
    }
    const protectedAttrs: Record<string, string | undefined> = {
      'data-editor-html-code-trailing-newlines':
        trailingNewlines > 0 ? String(trailingNewlines) : undefined,
      'data-editor-html-language':
        typeof el.language === 'string' && el.language
          ? el.language
          : typeof el.lang === 'string' && el.lang
            ? el.lang
            : undefined,
    };
    return `<pre${serializeAttrs(undefined, undefined, undefined, protectedAttrs)}><code>${renderChildren(el.children, path)}</code></pre>`;
  }

  if (type === 'image' || type === 'img') {
    const rawUrl = typeof el.url === 'string' ? el.url : '';
    const safeUrl = sanitizeUrl(rawUrl) ?? '';
    const alt = typeof el.alt === 'string' ? el.alt : '';
    const figStyles: Record<string, string | number> = {};
    if (typeof el.width === 'number' && Number.isFinite(el.width)) {
      figStyles.width = `${el.width}px`;
    } else if (typeof el.width === 'string' && !isUnsafeCssValue(el.width)) {
      figStyles.width = el.width;
    }
    const figAttrs: Record<string, string | undefined> = {
      class: 'editor-image',
      style: serializeStyle(figStyles) || undefined,
    };
    const imgAttrs: Record<string, string | undefined> = {
      alt,
      height:
        typeof el.naturalHeight === 'number'
          ? String(el.naturalHeight)
          : undefined,
      src: safeUrl || undefined,
      width:
        typeof el.naturalWidth === 'number'
          ? String(el.naturalWidth)
          : undefined,
    };
    const captionText = collectElementPlainText(el);
    const captionHtml = captionText
      ? `<figcaption>${renderChildren(el.children, path)}</figcaption>`
      : '';
    return `<figure${serializeAttrs(figAttrs)}><img${serializeAttrs(imgAttrs)} />${captionHtml}</figure>`;
  }

  if (type === 'mediaEmbed' || type === 'media_embed') {
    const rawUrl = typeof el.url === 'string' ? el.url : '';
    const safeUrl = sanitizeUrl(rawUrl) ?? '';
    const figStyles: Record<string, string | number> = {};
    if (typeof el.width === 'number' && Number.isFinite(el.width)) {
      figStyles.width = `${el.width}px`;
    } else if (typeof el.width === 'string' && !isUnsafeCssValue(el.width)) {
      figStyles.width = el.width;
    }
    const figAttrs: Record<string, string | undefined> = {
      class: 'editor-media-embed',
      style: serializeStyle(figStyles) || undefined,
    };
    const figProtectedAttrs: Record<string, string | undefined> = {
      'data-editor-html-media-provider':
        typeof el.provider === 'string' && el.provider
          ? el.provider
          : undefined,
      'data-editor-html-media-source-url':
        typeof el.sourceUrl === 'string' && el.sourceUrl
          ? el.sourceUrl
          : undefined,
    };
    const iframeAttrs: Record<string, string | undefined> = {
      src: safeUrl || undefined,
    };
    const captionText = collectElementPlainText(el);
    const captionHtml = captionText
      ? `<figcaption>${renderChildren(el.children, path)}</figcaption>`
      : '';
    return `<figure${serializeAttrs(figAttrs, undefined, undefined, figProtectedAttrs)}><iframe${serializeAttrs(iframeAttrs)}></iframe>${captionHtml}</figure>`;
  }

  if (type === 'paragraph' || type === 'p') {
    return `<p>${renderChildren(el.children, path)}</p>`;
  }

  if (type === 'heading' || /^h[1-6]$/.test(type)) {
    const level =
      type === 'heading' &&
      typeof el.level === 'number' &&
      el.level >= 1 &&
      el.level <= 6
        ? el.level
        : /^h[1-6]$/.test(type)
          ? Number(type[1])
          : 1;
    return `<h${level}>${renderChildren(el.children, path)}</h${level}>`;
  }

  if (type === 'blockquote' || type === 'block-quote') {
    return `<blockquote>${renderChildren(el.children, path)}</blockquote>`;
  }

  return renderNodeToHtml(el, path, {
    includeEditorAttrs: false,
    kit: editor.kit,
    sanitizeCustomHtml: sanitizeHtmlFragment,
    schema: editor.kit.schema,
  }).replaceAll('\uFEFF', '');
}

function isModernListBlock(node: Descendant): boolean {
  if (!isElementNode(node)) return false;
  return (
    typeof node.listType === 'string' || typeof node.listStyleType === 'string'
  );
}

function serializeClipboardNodesList(
  editor: Editor,
  nodes: readonly Descendant[],
  basePath: Path,
  encoders: ReadonlyMap<string, PluginHtmlFormatEncoder>
): string {
  const parts: string[] = [];
  let i = 0;
  while (i < nodes.length) {
    const node = nodes[i];
    if (isTextNode(node)) {
      parts.push(serializeClipboardLeafHtml(node, encoders));
      i += 1;
      continue;
    }
    if (isModernListBlock(node)) {
      const listType =
        typeof node.listType === 'string'
          ? node.listType
          : node.listStyleType === 'decimal'
            ? 'numbered'
            : 'bulleted';
      const listTag = listType === 'numbered' ? 'ol' : 'ul';
      const items: string[] = [];
      while (i < nodes.length && isModernListBlock(nodes[i])) {
        const item = nodes[i] as ElementNode;
        const itemListType =
          typeof item.listType === 'string'
            ? item.listType
            : item.listStyleType === 'decimal'
              ? 'numbered'
              : 'bulleted';
        const itemTag = itemListType === 'numbered' ? 'ol' : 'ul';
        if (itemTag !== listTag) break;
        const liProtectedAttrs: Record<string, string | undefined> = {
          'data-editor-html-checked':
            typeof item.checked === 'boolean'
              ? String(item.checked)
              : undefined,
          'data-editor-html-indent':
            typeof item.indent === 'number' ? String(item.indent) : undefined,
          'data-editor-html-list-id':
            typeof item.listId === 'string' ? item.listId : undefined,
          'data-editor-html-list-start':
            typeof item.listStart === 'number'
              ? String(item.listStart)
              : undefined,
          'data-editor-html-list-style':
            typeof item.listStyle === 'string' ? item.listStyle : undefined,
          'data-editor-html-list-type': itemListType,
        };
        const inner = serializeClipboardNodesList(
          editor,
          item.children,
          [...basePath, i],
          encoders
        );
        items.push(
          `<li${serializeAttrs(undefined, undefined, undefined, liProtectedAttrs)}>${inner}</li>`
        );
        i += 1;
      }
      parts.push(`<${listTag}>${items.join('')}</${listTag}>`);
      continue;
    }
    parts.push(
      serializeClipboardElementHtml(editor, node, [...basePath, i], encoders)
    );
    i += 1;
  }
  return parts.join('');
}

/**
 * Serializes clipboard slice nodes into standalone HTML using registered plugin HTML encoders
 * and rich Plate descriptors without escaping custom/table HTML.
 */
export function serializeClipboardSliceHtml(
  editor: Editor,
  nodes: readonly Descendant[],
  options?: { readonly inlineOnly?: boolean }
): string {
  const encoders = collectPluginHtmlEncoders(editor);
  if (
    options?.inlineOnly &&
    nodes.length === 1 &&
    isElementNode(nodes[0]) &&
    (nodes[0].type === 'paragraph' || nodes[0].type === 'p') &&
    !isModernListBlock(nodes[0])
  ) {
    return serializeClipboardNodesList(
      editor,
      nodes[0].children,
      [0],
      encoders
    );
  }
  return serializeClipboardNodesList(editor, nodes, [], encoders);
}

const OPENING_HTML_TAG_RE = /<([a-z][a-z0-9-]*)(\s[^>]*?)?(\s*\/?)>/i;

/**
 * Attaches `data-editor-fragment` metadata to clipboard HTML so browsers preserve it across
 * OS clipboard round-trips (using an inner `<span>` for inline fragments and first element for blocks).
 */
export function attachFragmentMetadataToHtml(
  html: string,
  encoded: string,
  formatKey = 'x-editor-fragment',
  inlineFragment = false
): string {
  const escapedEncoded = escapeHtmlAttr(encoded);
  const escapedFormat = escapeHtmlAttr(formatKey);
  const attrs = ` data-editor-fragment="${escapedEncoded}" data-editor-fragment-format="${escapedFormat}"`;
  if (inlineFragment) {
    return `<span${attrs}>${html}</span>`;
  }
  const match = OPENING_HTML_TAG_RE.exec(html);
  if (!match) {
    return `<span${attrs}>${html}</span>`;
  }
  const fullTag = match[0];
  const insertAt = fullTag.endsWith('/>')
    ? fullTag.length - 2
    : fullTag.length - 1;
  const marked = `${fullTag.slice(0, insertAt)}${attrs}${fullTag.slice(insertAt)}`;
  return `${html.slice(0, match.index)}${marked}${html.slice(match.index + fullTag.length)}`;
}
