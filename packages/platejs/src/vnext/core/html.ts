import type {
  CompiledKit,
  DOMElementSpecHint,
  DOMLeafSpecHint,
} from './plugins';
import type { CompiledSchema } from './schema';
import type { Descendant, ElementNode, NodeKey, Path, TextNode } from './types';
import { isTextNode } from './types';

const HTML_TEXT_ESCAPE_RE = /[&<>]/;
const HTML_ATTR_ESCAPE_RE = /[&<>"']/;
const SAFE_TAG_RE = /^[a-z][a-z0-9-]*$/i;
const SAFE_ATTR_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_:-]*$/;
const SAFE_CSS_PROP_RE = /^(?:--[a-zA-Z0-9_-]+|[a-zA-Z][a-zA-Z0-9-]*)$/;
const URL_SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
const ALLOWED_URL_SCHEMES = new Set(['http', 'https', 'mailto', 'tel']);
const UNSAFE_CSS_VALUE_RE =
  /(?:[;{}\\]|url\s*\(|expression\s*\(|javascript\s*:|vbscript\s*:|@import|behavior\s*:|-moz-binding)/i;

const SAFE_HTML_TAGS = new Set([
  'a',
  'abbr',
  'article',
  'aside',
  'b',
  'bdi',
  'bdo',
  'blockquote',
  'br',
  'caption',
  'cite',
  'code',
  'col',
  'colgroup',
  'data',
  'dd',
  'del',
  'details',
  'div',
  'dl',
  'dt',
  'em',
  'figcaption',
  'figure',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'img',
  'ins',
  'kbd',
  'li',
  'mark',
  'ol',
  'p',
  'pre',
  'q',
  's',
  'section',
  'small',
  'span',
  'strong',
  'sub',
  'summary',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'time',
  'tr',
  'u',
  'ul',
  'wbr',
]);

const VOID_TAGS = new Set(['br', 'col', 'hr', 'img', 'wbr']);
const INLINE_CONTENT_TAGS = new Set([
  'a',
  'abbr',
  'b',
  'bdi',
  'bdo',
  'cite',
  'code',
  'del',
  'em',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'i',
  'ins',
  'kbd',
  'mark',
  'p',
  'q',
  's',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'time',
  'u',
]);

const URL_ATTRS = new Set([
  'action',
  'background',
  'cite',
  'data',
  'formaction',
  'href',
  'longdesc',
  'poster',
  'src',
  'srcdoc',
  'srcset',
  'usemap',
  'xlink:href',
]);

const stripAsciiControl = (raw: string, maxCode: number): string => {
  let out = '';
  let last = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= maxCode || code === 127) {
      if (i > last) out += raw.slice(last, i);
      last = i + 1;
    }
  }
  return last === 0 ? raw : out + raw.slice(last);
};

// Explicit URL scheme allowlist: http, https, mailto, tel, or safe relative URLs.
/** Validates a URL against the allowlist (http, https, mailto, tel, or relative). */
export function sanitizeUrl(raw: string): string | null {
  const cleaned = stripAsciiControl(raw, 32);
  if (cleaned.length === 0) return null;
  if (cleaned.startsWith('//')) return null;
  const schemeMatch = URL_SCHEME_RE.exec(cleaned);
  if (schemeMatch) {
    return ALLOWED_URL_SCHEMES.has(schemeMatch[1].toLowerCase()) ? raw : null;
  }
  if (
    cleaned.startsWith('/') ||
    cleaned.startsWith('#') ||
    cleaned.startsWith('?') ||
    cleaned.startsWith('./') ||
    cleaned.startsWith('../')
  ) {
    return raw;
  }
  const firstSep = cleaned.search(/[/?#]/);
  const head = firstSep === -1 ? cleaned : cleaned.slice(0, firstSep);
  if (head.includes(':')) return null;
  return raw;
}

/** Validates every candidate URL in an HTML srcset attribute. */
export function sanitizeSrcset(raw: string): string | null {
  const parts = raw.split(',');
  if (parts.length === 0) return null;
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const spaceIdx = trimmed.search(/\s/);
    const url = spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx);
    if (sanitizeUrl(url) === null) return null;
  }
  return raw;
}

/** Returns true when a CSS value contains script, URL, or injection tokens. */
export function isUnsafeCssValue(raw: string): boolean {
  return UNSAFE_CSS_VALUE_RE.test(stripAsciiControl(raw, 31));
}

/** Restricts an HTML tag name to the safe element allowlist. */
export function sanitizeTag(tag: string, fallback = 'div'): string {
  if (!tag || !SAFE_TAG_RE.test(tag)) return fallback;
  const lower = tag.toLowerCase();
  return SAFE_HTML_TAGS.has(lower) ? lower : fallback;
}

/** Escapes ampersands and angle brackets for HTML text content. */
export function escapeHtmlText(value: string): string {
  if (!HTML_TEXT_ESCAPE_RE.test(value)) return value;
  let out = '';
  let last = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value.charCodeAt(i);
    const rep =
      ch === 38 ? '&amp;' : ch === 60 ? '&lt;' : ch === 62 ? '&gt;' : null;
    if (rep !== null) {
      if (i > last) out += value.slice(last, i);
      out += rep;
      last = i + 1;
    }
  }
  return last === 0 ? value : out + value.slice(last);
}

/** Escapes special characters for safe double-quoted HTML attribute values. */
export function escapeHtmlAttr(value: string): string {
  if (!HTML_ATTR_ESCAPE_RE.test(value)) return value;
  let out = '';
  let last = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value.charCodeAt(i);
    const rep =
      ch === 38
        ? '&amp;'
        : ch === 34
          ? '&quot;'
          : ch === 39
            ? '&#39;'
            : ch === 60
              ? '&lt;'
              : ch === 62
                ? '&gt;'
                : null;
    if (rep !== null) {
      if (i > last) out += value.slice(last, i);
      out += rep;
      last = i + 1;
    }
  }
  return last === 0 ? value : out + value.slice(last);
}

const toKebab = (prop: string): string =>
  prop.startsWith('--')
    ? prop
    : prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);

/** Parses and sanitizes a raw inline CSS style string against an allowlist. */
export function sanitizeStyleString(raw: string): string {
  let out = '';
  for (const decl of raw.split(';')) {
    const colon = decl.indexOf(':');
    if (colon === -1) continue;
    const prop = decl.slice(0, colon).trim();
    const val = decl.slice(colon + 1).trim();
    if (!prop || !val) continue;
    if (!SAFE_CSS_PROP_RE.test(prop) || isUnsafeCssValue(val)) continue;
    out += `${prop}:${val};`;
  }
  return out;
}

/** Serializes a structured CSS style map into a sanitized inline style string. */
export function serializeStyle(
  style: Readonly<Record<string, string | number | undefined>> | undefined
): string {
  if (!style) return '';
  let out = '';
  for (const [key, val] of Object.entries(style)) {
    if (val === undefined || val === '') continue;
    const prop = toKebab(key);
    const strVal = String(val);
    if (!SAFE_CSS_PROP_RE.test(prop) || isUnsafeCssValue(strVal)) continue;
    out += `${prop}:${strVal};`;
  }
  return out;
}

/** Serializes sanitized HTML attributes, classes, styles, and protected attrs. */
export function serializeAttrs(
  attrs: Readonly<Record<string, string | undefined>> | undefined,
  className?: string,
  style?: Readonly<Record<string, string | number | undefined>>,
  protectedAttrs?: Readonly<Record<string, string | undefined>>
): string {
  const emitted = new Map<string, { readonly name: string; value: string }>();

  let mergedClass = className ?? '';
  let mergedStyle = serializeStyle(style);

  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined) continue;
      const lower = k.toLowerCase();
      if (lower.startsWith('on') || !SAFE_ATTR_NAME_RE.test(k)) continue;
      if (lower === 'class') {
        if (v) mergedClass = mergedClass ? `${mergedClass} ${v}` : v;
        continue;
      }
      if (lower === 'style') {
        const safeCss = sanitizeStyleString(v);
        if (safeCss) mergedStyle += safeCss;
        continue;
      }
      if (lower === 'srcdoc') continue;
      if (lower === 'srcset') {
        if (sanitizeSrcset(v) === null) continue;
      } else if (URL_ATTRS.has(lower) && sanitizeUrl(v) === null) {
        continue;
      }
      emitted.set(lower, { name: k, value: v });
    }
  }

  if (protectedAttrs) {
    for (const [k, v] of Object.entries(protectedAttrs)) {
      if (v === undefined) continue;
      const lower = k.toLowerCase();
      if (!SAFE_ATTR_NAME_RE.test(k)) continue;
      emitted.set(lower, { name: k, value: v });
    }
  }

  let out = '';
  if (mergedClass) {
    out += ` class="${escapeHtmlAttr(mergedClass)}"`;
  }
  if (mergedStyle) {
    out += ` style="${escapeHtmlAttr(mergedStyle)}"`;
  }
  for (const entry of emitted.values()) {
    out += ` ${entry.name}="${escapeHtmlAttr(entry.value)}"`;
  }
  return out;
}

/** Resolves the default safe HTML tag and attributes for a document element. */
export function defaultElementSpec(
  el: ElementNode,
  options?: {
    readonly insideInline?: boolean;
    readonly schema?: CompiledSchema;
  }
): DOMElementSpecHint {
  switch (el.type) {
    case 'paragraph':
    case 'p': {
      return { tag: 'p' };
    }
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6': {
      return { tag: el.type };
    }
    case 'heading': {
      const lvl = Math.min(6, Math.max(1, Number(el.level) || 1));
      return { tag: `h${lvl}` };
    }
    case 'blockquote': {
      return { tag: 'blockquote' };
    }
    case 'ul':
    case 'bulleted-list': {
      return { tag: 'ul' };
    }
    case 'ol':
    case 'numbered-list': {
      return { tag: 'ol' };
    }
    case 'li':
    case 'list-item': {
      return { tag: 'li' };
    }
    case 'code_block':
    case 'code-block': {
      return { tag: 'pre' };
    }
    case 'table': {
      return { tag: 'table' };
    }
    case 'tr': {
      return { tag: 'tr' };
    }
    case 'td':
    case 'th': {
      return {
        attrs: {
          ...(typeof el.colSpan === 'number' && el.colSpan > 1
            ? { colspan: String(Math.floor(el.colSpan)) }
            : {}),
          ...(typeof el.rowSpan === 'number' && el.rowSpan > 1
            ? { rowspan: String(Math.floor(el.rowSpan)) }
            : {}),
        },
        tag: el.type,
      };
    }
    case 'a':
    case 'link': {
      const href = typeof el.url === 'string' ? sanitizeUrl(el.url) : null;
      return {
        attrs: {
          'data-semantic-link': 'true',
          ...(href ? { href } : {}),
        },
        tag: 'a',
      };
    }
    case 'img':
    case 'image': {
      const src =
        typeof el.url === 'string'
          ? sanitizeUrl(el.url)
          : typeof el.src === 'string'
            ? sanitizeUrl(el.src)
            : null;
      return {
        attrs: {
          ...(src ? { src } : {}),
          ...(typeof el.alt === 'string' ? { alt: el.alt } : {}),
        },
        tag: 'img',
        void: true,
      };
    }
    case 'hr': {
      return { tag: 'hr', void: true };
    }
    default: {
      const isInline =
        options?.insideInline === true ||
        options?.schema?.isInline(el.type) === true;
      return {
        tag: isInline ? 'span' : 'div',
        ...(options?.schema?.isVoid(el.type) ? { void: true } : {}),
      };
    }
  }
}

/** Element and leaf HTML rendering callbacks shared by DOM and static renderers. */
export interface HtmlRenderSpec {
  readonly element?: (element: ElementNode, path: Path) => DOMElementSpecHint;
  readonly leaf?: (
    marks: Readonly<Record<string, unknown>>,
    text: TextNode,
    path: Path
  ) => DOMLeafSpecHint;
}

/** Configuration for unified sanitized HTML rendering in DOM or static mode. */
export interface UnifiedRenderOptions {
  readonly domSpec?: HtmlRenderSpec;
  readonly externalTextFallback?: (element: ElementNode) => string | undefined;
  readonly includeEditorAttrs?: boolean;
  readonly isWidgetElement?: (element: ElementNode, path: Path) => boolean;
  readonly kit?: CompiledKit;
  readonly resolveKey?: (node: Descendant) => NodeKey;
  readonly schema?: CompiledSchema;
}

/** Renders a text leaf with marks and semantic spans into sanitized HTML. */
export function renderLeafToHtml(
  leaf: TextNode,
  path: Path,
  options: {
    readonly domSpec?: HtmlRenderSpec;
    readonly emitEmptyBr?: boolean;
    readonly includeEditorAttrs?: boolean;
    readonly kit?: CompiledKit;
  } = {}
): string {
  const rawText = leaf.text;
  let inner =
    rawText.length === 0
      ? options.emitEmptyBr
        ? '<br data-editor-br="true">'
        : ''
      : escapeHtmlText(rawText);

  // Lane 2: DOM-owned semantic attribute spans (multi-id comments, suggestions, marks)
  const semanticAttrs: Record<string, string> = {};
  const commentIds: string[] = [];
  const suggestionIds: string[] = [];
  let hasSemantic = false;
  for (const key of Object.keys(leaf)) {
    if (key === 'text') continue;
    const val = leaf[key];
    if (val === undefined || val === false) continue;
    if (key.startsWith('comment_') && val === true) {
      commentIds.push(key.slice('comment_'.length));
      hasSemantic = true;
    } else if (key.startsWith('suggestion_') && val) {
      suggestionIds.push(key.slice('suggestion_'.length));
      hasSemantic = true;
    } else if (key === 'comment' && val === true) {
      semanticAttrs['data-comment'] = 'true';
      hasSemantic = true;
    } else if (key === 'suggestion' && val === true) {
      semanticAttrs['data-suggestion'] = 'true';
      hasSemantic = true;
    }
  }
  if (commentIds.length > 0) {
    semanticAttrs['data-comment'] = 'true';
    semanticAttrs['data-comment-id'] = commentIds[0];
    if (commentIds.length > 1) {
      semanticAttrs['data-comment-ids'] = commentIds.join(' ');
    }
  }
  if (suggestionIds.length > 0) {
    semanticAttrs['data-suggestion'] = 'true';
    semanticAttrs['data-suggestion-id'] = suggestionIds[0];
    if (suggestionIds.length > 1) {
      semanticAttrs['data-suggestion-ids'] = suggestionIds.join(' ');
    }
  }

  if (leaf.code) inner = `<code>${inner}</code>`;
  if (leaf.bold) inner = `<strong>${inner}</strong>`;
  if (leaf.italic) inner = `<em>${inner}</em>`;
  if (leaf.underline) inner = `<u>${inner}</u>`;
  if (leaf.strikethrough) inner = `<s>${inner}</s>`;
  if (leaf.superscript) inner = `<sup>${inner}</sup>`;
  if (leaf.subscript) inner = `<sub>${inner}</sub>`;
  if (leaf.highlight) inner = `<mark>${inner}</mark>`;

  const style: Record<string, string> = {};
  if (typeof leaf.color === 'string') style.color = leaf.color;
  if (typeof leaf.backgroundColor === 'string') {
    style.backgroundColor = leaf.backgroundColor;
  }

  const leafSpecFn = options.domSpec?.leaf ?? options.kit?.domLeafSpecs[0];
  let customSpec: DOMLeafSpecHint | undefined;
  if (leafSpecFn) {
    customSpec = leafSpecFn(leaf, leaf, path);
    if (customSpec.tags) {
      for (const t of customSpec.tags) {
        if (typeof t === 'string') {
          const safe = sanitizeTag(t, 'span');
          inner = `<${safe}>${inner}</${safe}>`;
        } else {
          const safe = sanitizeTag(t.tag, 'span');
          inner = `<${safe}${serializeAttrs(t.attrs, t.className, t.style)}>${inner}</${safe}>`;
        }
      }
    }
  }

  const hasCustomSpan =
    hasSemantic ||
    Object.keys(style).length > 0 ||
    Boolean(customSpec?.attrs || customSpec?.className || customSpec?.style);

  if (hasCustomSpan) {
    const mergedAttrs = { ...semanticAttrs, ...customSpec?.attrs };
    const mergedStyle = { ...style, ...customSpec?.style };
    const protectedAttrs = options.includeEditorAttrs
      ? { 'data-editor-leaf': 'true' }
      : undefined;
    inner = `<span${serializeAttrs(mergedAttrs, customSpec?.className, mergedStyle, protectedAttrs)}>${inner}</span>`;
  }

  return inner;
}

/** Renders a document node subtree into sanitized HTML for DOM or static output. */
export function renderNodeToHtml(
  node: Descendant,
  path: Path,
  options: UnifiedRenderOptions = {},
  insideInline = false,
  isSoleChild = false
): string {
  const includeEditorAttrs = options.includeEditorAttrs === true;
  if (isTextNode(node)) {
    return renderLeafToHtml(node, path, {
      domSpec: options.domSpec,
      emitEmptyBr: includeEditorAttrs && isSoleChild,
      includeEditorAttrs,
      kit: options.kit,
    });
  }

  const el = node;
  if (!includeEditorAttrs) {
    const externalFallback = options.externalTextFallback?.(el);
    if (externalFallback !== undefined) {
      return `<pre data-external-text="true">${escapeHtmlText(externalFallback)}</pre>`;
    }
  }

  const schema = options.schema ?? options.kit?.schema;
  const spec = options.domSpec?.element
    ? options.domSpec.element(el, path)
    : (options.kit?.domElementSpecs.get(el.type)?.(el, path) ??
      defaultElementSpec(el, { insideInline, schema }));

  const fallbackTag =
    insideInline || schema?.isInline(el.type) ? 'span' : 'div';
  const tag = sanitizeTag(spec.tag, fallbackTag);
  const childInsideInline = insideInline || INLINE_CONTENT_TAGS.has(tag);

  let childrenHtml = '';
  const soleChild = el.children.length === 1;
  for (let i = 0; i < el.children.length; i += 1) {
    childrenHtml += renderNodeToHtml(
      el.children[i],
      [...path, i],
      options,
      childInsideInline,
      soleChild
    );
  }

  if (!includeEditorAttrs) {
    const customStatic = options.kit?.renderStaticByType.get(el.type);
    if (customStatic) {
      return customStatic.render(el, childrenHtml, customStatic.options);
    }
  }

  const isWidget =
    includeEditorAttrs &&
    (spec.widget === true || options.isWidgetElement?.(el, path) === true);

  const isVoid = spec.void === true || schema?.isVoid(el.type) === true;

  const protectedAttrs: Record<string, string | undefined> = includeEditorAttrs
    ? {
        'data-editor-node': 'element',
        'data-node-type': el.type,
        ...(isVoid
          ? { contenteditable: 'false', 'data-editor-void': 'true' }
          : {}),
        ...(isWidget
          ? {
              contenteditable: 'false',
              ...(options.resolveKey
                ? {
                    'data-widget-key': String(options.resolveKey(el)),
                    'data-widget-path': path.join(','),
                  }
                : {}),
            }
          : {}),
      }
    : {};

  // Lane 4: Arbitrary-depth NodeKey widget hole (portal container + optional editable contentDOM)
  if (isWidget) {
    const hostTag = VOID_TAGS.has(tag) ? fallbackTag : tag;
    const attrs = serializeAttrs(
      spec.attrs,
      spec.className,
      spec.style,
      protectedAttrs
    );
    const hasEditableChildren = !isVoid && el.children.length > 0;
    const contentHtml = hasEditableChildren
      ? `<span data-widget-content="true" contenteditable="true">${childrenHtml}</span>`
      : '';
    return `<${hostTag}${attrs}><span data-widget-portal="true"></span>${contentHtml}</${hostTag}>`;
  }

  const attrs = serializeAttrs(
    spec.attrs,
    spec.className,
    spec.style,
    protectedAttrs
  );

  if (VOID_TAGS.has(tag)) {
    return `<${tag}${attrs}>`;
  }

  return `<${tag}${attrs}>${childrenHtml}</${tag}>`;
}
