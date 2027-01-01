import {
  type EditorSchema,
  type ElementNode,
  safeUrl,
  type TextNode,
} from '../../core';
import { hasAsciiControl, words } from '../../core/render-values';

export function isSafeObjectKey(key: string): boolean {
  return key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

export const SIDES = ['top', 'right', 'bottom', 'left'] as const;
export const VOID_TAGS: ReadonlySet<string> =
  /*#__PURE__*/
  words('area base br col embed hr img input link meta param source track wbr');

export const SAFE_HTML_TAGS: ReadonlySet<string> =
  /*#__PURE__*/
  words(
    'a abbr address article aside audio b bdi bdo blockquote br caption cite code col colgroup data dd del details dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr i img input ins kbd label li main mark meter nav ol optgroup option output p picture pre progress q rp rt ruby s samp section small source span strong sub summary sup table tbody td tfoot th thead time tr track u ul var video wbr'
  );

export const INLINE_CONTENT_TAGS: ReadonlySet<string> =
  /*#__PURE__*/
  words(
    'a abbr b bdi bdo br cite code data del dfn em i img ins kbd label mark q rp rt ruby s samp small span strong sub sup time u var wbr'
  );

export const BLOCK_PHRASING_TAGS: ReadonlySet<string> =
  /*#__PURE__*/
  words('h1 h2 h3 h4 h5 h6 p pre summary');

export const LEAF_MARK_TAGS: ReadonlyArray<readonly [string, string]> = [
  ['kbd', 'kbd'],
  ['bold', 'strong'],
  ['italic', 'em'],
  ['underline', 'u'],
  ['strikethrough', 's'],
  ['code', 'code'],
  ['superscript', 'sup'],
  ['subscript', 'sub'],
  ['highlight', 'mark'],
];

const BAD_ATTR_RE =
  /^(?:on.*|srcdoc|contenteditable|is|formaction|xmlns|xlink:href)$/i;
const URL_ATTR_RE = /^(?:href|src|action|poster|cite|background|data|srcset)$/i;
const DATA_IMAGE_RE =
  /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,[A-Za-z0-9+/=\s]+$/i;
const UNSAFE_CSS_RE =
  /(?:url\s*\(|image-set\s*\(|expression\s*\(|@import\b|javascript:|vbscript:|behavior\s*:|-moz-binding\s*:|<!--|-->|<\s*\/?\s*style\b)/i;

export const SAFE_ATTR_NAME_RE = /^[a-z_][\w:.-]*$/i;

export const URL_ATTRS: ReadonlySet<string> =
  /*#__PURE__*/
  words(
    'action background cite data formaction href poster src srcset xlink:href'
  );

export function sanitizeSrcset(value: string): string | null {
  return sanitizeUrlAttrValue('srcset', value);
}

const DEFAULT_TAG_BY_TYPE: Readonly<Record<string, string>> = {
  a: 'a',
  blockquote: 'blockquote',
  code_block: 'pre',
  codeBlock: 'pre',
  details: 'details',
  figcaption: 'figcaption',
  figure: 'figure',
  h1: 'h1',
  h2: 'h2',
  h3: 'h3',
  h4: 'h4',
  h5: 'h5',
  h6: 'h6',
  horizontalRule: 'hr',
  hr: 'hr',
  image: 'img',
  img: 'img',
  li: 'li',
  link: 'a',
  ol: 'ol',
  p: 'p',
  paragraph: 'p',
  pre: 'pre',
  summary: 'summary',
  table: 'table',
  tableCell: 'td',
  tableHeader: 'th',
  tableRow: 'tr',
  tbody: 'tbody',
  td: 'td',
  tfoot: 'tfoot',
  th: 'th',
  thead: 'thead',
  tr: 'tr',
  ul: 'ul',
};

export function defaultElementSpec(
  node: ElementNode,
  options?: Readonly<{
    includeEditorAttrs?: boolean;
    insideInline?: boolean;
    schema?: EditorSchema;
  }>
): Readonly<{ tag: string }> {
  const { type } = node;
  if (type === 'heading') {
    const lvl =
      typeof node.level === 'number' && node.level >= 1 && node.level <= 6
        ? Math.floor(node.level)
        : 1;
    return { tag: `h${lvl}` };
  }
  const mapped = DEFAULT_TAG_BY_TYPE[type];
  if (mapped) return { tag: mapped };
  if (options?.insideInline || options?.schema?.nodes.get(type)?.inline) {
    return { tag: 'span' };
  }
  return { tag: 'div' };
}

export function isPlainTextLeaf(leaf: TextNode): boolean {
  for (const key of Object.keys(leaf)) {
    if (key !== 'text' && leaf[key] !== undefined && leaf[key] !== false) {
      return false;
    }
  }
  return true;
}

export function sanitizeTag(tag: unknown, fallback = 'div'): string {
  if (typeof tag !== 'string') return fallback;
  const lower = tag.trim().toLowerCase();
  return SAFE_HTML_TAGS.has(lower) ? lower : fallback;
}

export function sanitizeUrl(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (DATA_IMAGE_RE.test(trimmed)) return trimmed;
  return safeUrl(trimmed);
}

export function sanitizeUrlAttrValue(
  attrName: string,
  value: string
): string | null {
  const lower = attrName.toLowerCase();
  if (lower === 'srcset') {
    const kept: string[] = [];
    for (const part of value.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const ws = /\s/.exec(trimmed);
      const url = ws ? trimmed.slice(0, ws.index) : trimmed;
      const desc = ws ? trimmed.slice(ws.index + ws[0].length).trim() : '';
      const safe = sanitizeUrl(url);
      if (safe) kept.push(desc ? `${safe} ${desc}` : safe);
    }
    return kept.length > 0 ? kept.join(', ') : null;
  }
  return sanitizeUrl(value);
}

export function isUnsafeCssValue(value: unknown): boolean {
  if (typeof value !== 'string') return true;
  return isUnsafeStyleAttr(value);
}

export function isUnsafeStyleAttr(style: string): boolean {
  return (
    hasAsciiControl(style.replace(/[\t\n\r]/g, '')) || UNSAFE_CSS_RE.test(style)
  );
}

export type SanitizedAttrTransform = (
  lowerName: string,
  value: string,
  setAttr: (name: string, value: string) => void
) => boolean;

export interface SanitizedAttrsResult {
  readonly attrs: Map<
    string,
    { readonly name: string; readonly value: string }
  >;
  readonly className: string;
  readonly style: string;
}

export function resolveSanitizedAttrs(
  attrs: Readonly<Record<string, string | undefined>> | undefined,
  className?: string,
  style?: Readonly<Record<string, string | number | undefined>>,
  protectedAttrs?: Readonly<Record<string, string | undefined>>,
  urlTransform?: SanitizedAttrTransform
): SanitizedAttrsResult {
  const out = new Map<
    string,
    { readonly name: string; readonly value: string }
  >();
  const classes: string[] = [];
  const styles: string[] = [];

  const setAttr = (name: string, value: string) => {
    out.set(name.toLowerCase(), { name, value });
  };

  if (attrs) {
    for (const [rawName, rawValue] of Object.entries(attrs)) {
      if (rawValue === undefined) continue;
      const name = rawName.trim();
      const lower = name.toLowerCase();
      if (!name || !/^[a-z_][\w:.-]*$/i.test(name)) continue;
      if (lower === 'class') {
        if (rawValue.trim()) classes.push(rawValue.trim());
        continue;
      }
      if (lower === 'style') {
        if (rawValue.trim() && !isUnsafeStyleAttr(rawValue)) {
          styles.push(rawValue.trim().replace(/;+$/, ''));
        }
        continue;
      }
      if (BAD_ATTR_RE.test(lower)) continue;
      if (URL_ATTR_RE.test(lower)) {
        if (urlTransform?.(lower, rawValue, setAttr)) continue;
        const safe = sanitizeUrlAttrValue(lower, rawValue);
        if (safe !== null) setAttr(name, safe);
        continue;
      }
      setAttr(name, rawValue);
    }
  }

  if (className?.trim()) classes.push(className.trim());

  if (style) {
    for (const [rawKey, rawVal] of Object.entries(style)) {
      if (rawVal === undefined || rawVal === '') continue;
      const prop = rawKey.startsWith('--')
        ? rawKey
        : rawKey.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
      if (!/^-?[a-z][a-z0-9-]*$/i.test(prop)) continue;
      const val = String(rawVal).trim();
      if (!val || isUnsafeCssValue(val)) continue;
      styles.push(`${prop}: ${val}`);
    }
  }

  if (protectedAttrs) {
    for (const [name, value] of Object.entries(protectedAttrs)) {
      if (value === undefined) continue;
      setAttr(name, value);
    }
  }

  return {
    attrs: out,
    className: classes.join(' '),
    style: styles.length > 0 ? `${styles.join('; ')};` : '',
  };
}

export function parseStyleDeclarations(
  style: string | undefined
): Record<string, string> {
  const map: Record<string, string> = Object.create(null);
  for (const decl of style ? style.split(';') : []) {
    const c = decl.indexOf(':');
    if (c <= 0) continue;
    const [k, v] = [
      decl.slice(0, c).trim().toLowerCase(),
      decl.slice(c + 1).trim(),
    ];
    if (k && v && !isUnsafeStyleAttr(`${k}: ${v}`)) {
      map[k] = v.replace(/!important$/i, '').trimEnd();
    }
  }
  return map;
}
