import {
  type Descendant,
  type DOMElementSpecHint,
  type DOMLeafSpecHint,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type TextNode,
} from '../core';
import type { DOMSpec, EditorDomElement, WidgetHoleHooks } from './types';

const HTML_TEXT_ESCAPE_RE = /[&<>]/;
const HTML_ATTR_ESCAPE_RE = /[&<>"']/;
const SAFE_TAG_RE = /^[a-z][a-z0-9-]*$/i;
const SAFE_ATTR_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_:-]*$/;
const SAFE_CSS_PROP_RE = /^(?:--[a-zA-Z0-9_-]+|[a-zA-Z][a-zA-Z0-9-]*)$/;
const UNSAFE_URL_SCHEME_RE =
  /^(?:javascript:|vbscript:|data:(?:text\/html|image\/svg\+xml|application\/xhtml\+xml|text\/xml|application\/xml)(?:[;,]|$))/i;
const UNSAFE_CSS_VALUE_RE =
  /(?:[;{}\\]|url\s*\(|expression\s*\(|javascript\s*:|vbscript\s*:|@import)/i;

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
const URL_ATTRS = new Set(['action', 'formaction', 'href', 'poster', 'src']);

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

export function sanitizeUrl(raw: string): string | null {
  const cleaned = stripAsciiControl(raw, 32);
  return UNSAFE_URL_SCHEME_RE.test(cleaned) ? null : raw;
}

export function isUnsafeCssValue(raw: string): boolean {
  return UNSAFE_CSS_VALUE_RE.test(stripAsciiControl(raw, 31));
}

export function sanitizeTag(tag: string, fallback = 'div'): string {
  if (!tag || !SAFE_TAG_RE.test(tag)) return fallback;
  const lower = tag.toLowerCase();
  return SAFE_HTML_TAGS.has(lower) ? lower : fallback;
}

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

export function serializeAttrs(
  attrs: Readonly<Record<string, string | undefined>> | undefined,
  className?: string,
  style?: Readonly<Record<string, string | number | undefined>>
): string {
  let out = '';
  if (className) {
    out += ` class="${escapeHtmlAttr(className)}"`;
  }
  const styleStr = serializeStyle(style);
  if (styleStr) {
    out += ` style="${escapeHtmlAttr(styleStr)}"`;
  }
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined) continue;
      const lower = k.toLowerCase();
      if (lower.startsWith('on') || !SAFE_ATTR_NAME_RE.test(k)) continue;
      if (URL_ATTRS.has(lower) && sanitizeUrl(v) === null) continue;
      out += ` ${k}="${escapeHtmlAttr(v)}"`;
    }
  }
  return out;
}

export function defaultElementSpec(el: ElementNode): DOMElementSpecHint {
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
    case 'td': {
      return {
        attrs: {
          ...(typeof el.colSpan === 'number' && el.colSpan > 1
            ? { colspan: String(el.colSpan) }
            : {}),
          ...(typeof el.rowSpan === 'number' && el.rowSpan > 1
            ? { rowspan: String(el.rowSpan) }
            : {}),
        },
        tag: 'td',
      };
    }
    case 'th': {
      return { tag: 'th' };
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
    case 'hr': {
      return { tag: 'hr', void: true };
    }
    default: {
      return { tag: 'div' };
    }
  }
}

export function renderLeafHtml(
  leaf: TextNode,
  path: Path,
  domSpec?: DOMSpec
): string {
  const rawText = leaf.text;
  let inner =
    rawText.length === 0
      ? '<br data-editor-br="true">'
      : escapeHtmlText(rawText);

  // Lane 2: DOM-owned semantic attribute spans (comments, suggestions, marks)
  const semanticAttrs: Record<string, string> = {};
  let hasSemantic = false;
  for (const key of Object.keys(leaf)) {
    if (key === 'text') continue;
    const val = leaf[key];
    if (val === undefined || val === false) continue;
    if (key.startsWith('comment_') && val === true) {
      semanticAttrs['data-comment-id'] = key.slice('comment_'.length);
      hasSemantic = true;
    } else if (key.startsWith('suggestion_') && val) {
      semanticAttrs['data-suggestion-id'] = key.slice('suggestion_'.length);
      hasSemantic = true;
    } else if (key === 'comment' && val === true) {
      semanticAttrs['data-comment'] = 'true';
      hasSemantic = true;
    } else if (key === 'suggestion' && val === true) {
      semanticAttrs['data-suggestion'] = 'true';
      hasSemantic = true;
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

  let customSpec: DOMLeafSpecHint | undefined;
  if (domSpec?.leaf) {
    customSpec = domSpec.leaf(leaf, leaf, path);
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
    inner = `<span data-editor-leaf="true"${serializeAttrs(mergedAttrs, customSpec?.className, mergedStyle)}>${inner}</span>`;
  }

  return inner;
}

export function renderNodeHtml(
  node: Descendant,
  path: Path,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  resolveKey?: (node: Descendant) => NodeKey
): string {
  if (isTextNode(node)) {
    return renderLeafHtml(node, path, domSpec);
  }
  const el = node;
  const spec = domSpec?.element
    ? domSpec.element(el, path)
    : defaultElementSpec(el);
  const tag = sanitizeTag(spec.tag, 'div');
  const isWidget =
    spec.widget === true || widgetHooks?.isWidgetElement?.(el, path) === true;
  const keyAttr =
    isWidget && resolveKey
      ? ` data-widget-key="${resolveKey(el)}" data-widget-path="${path.join(',')}"`
      : '';

  const attrs = serializeAttrs(
    {
      'data-editor-node': 'element',
      'data-node-type': el.type,
      ...(spec.void
        ? { contenteditable: 'false', 'data-editor-void': 'true' }
        : {}),
      ...spec.attrs,
    },
    spec.className,
    spec.style
  );

  if (VOID_TAGS.has(tag)) {
    return `<${tag}${attrs}${keyAttr}>`;
  }

  // Lane 4: Arbitrary-depth NodeKey widget hole (portal container + optional contentDOM)
  if (isWidget) {
    return `<${tag}${attrs}${keyAttr}><span data-widget-portal="true"></span></${tag}>`;
  }

  let childrenHtml = '';
  for (let i = 0; i < el.children.length; i += 1) {
    childrenHtml += renderNodeHtml(
      el.children[i],
      [...path, i],
      domSpec,
      widgetHooks,
      resolveKey
    );
  }
  return `<${tag}${attrs}>${childrenHtml}</${tag}>`;
}

export function createBlockElementFromHtml(
  doc: Document,
  node: Descendant,
  blockIndex: number,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  resolveKey?: (node: Descendant) => NodeKey
): EditorDomElement {
  const tpl = doc.createElement('div');
  tpl.innerHTML = renderNodeHtml(
    node,
    [blockIndex],
    domSpec,
    widgetHooks,
    resolveKey
  );
  const el = (tpl.firstElementChild ??
    doc.createElement('p')) as EditorDomElement;
  el.__edBlockIdx = blockIndex;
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
