import { isSafeObjectKey } from './clone';
import type { DOMElementSpecHint } from './facets';
import { isFunction, isNumber, isObj, isString } from './plugin-utils';
import * as RV from './render-values';
import type { CompiledSchema } from './schema';
import type { ElementNode } from './types';

export {
  applyInjectsToSpec,
  forEachInjectProp,
  injectProps,
} from './render-injects';
export { isUnsafeCssValue } from './render-values';
export const joinCls = (a: string, b?: string): string =>
  b ? (a ? `${a} ${b}` : b) : a;
export const mergeClassName = (
  prev: string | undefined,
  next: string
): string =>
  !prev || next === prev || next.startsWith(`${prev} `)
    ? next
    : prev.includes(next)
      ? prev
      : `${prev} ${next}`;
const SAFE_TAG_RE = /^[a-z][a-z0-9-]*$/i;
export const SAFE_ATTR_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_:-]*$/;
const URL_SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
const RASTER_DATA_IMG_RE =
  /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp)(?:;[^,]*)?,/i;
const ALLOWED_SCHEMES =
  /*#__PURE__*/
  RV.words('http https mailto tel');
const URL_INVISIBLE_RE = /[\p{Cf}\u180E\u2028\u2029]/u;
const VALID_CSS_PROP_RE = /^(?:--[a-z0-9_-]+|-?[a-z_][a-z0-9_-]*)$/i;
const UNDECODED_ENTITY_RE =
  /&(?:#[xX]?[0-9a-fA-F]+;?|[a-zA-Z][a-zA-Z0-9]{1,31};)/;
const SAFE_CUSTOM_PROP_RE = /^--[a-zA-Z0-9_-]+$/;
const prefWords = (base: string, spec: string): ReadonlySet<string> => {
  const out = new Set(base ? base.split(' ') : []);
  for (const g of spec.split('|')) {
    const i = g.indexOf(':');
    const [p, rest] = [g.slice(0, i), g.slice(i + 1)];
    for (const part of rest.split(' ')) out.add(part ? `${p}${part}` : p);
  }
  return out;
};
const SAFE_CSS_PROPS =
  /*#__PURE__*/
  prefWords(
    'background background-color color direction display height letter-spacing line-height list-style-type opacity orphans vertical-align white-space widows width word-break',
    'max-:height width|min-:height width|break-:after before inside|page-break-:after before inside|border: -bottom -collapse -color -left -radius -right -style -top -width|font-:family size style weight|text-:align decoration indent transform|margin: -bottom -inline-end -inline-start -left -right -top|padding: -bottom -inline-end -inline-start -left -right -top'
  );
/** Safe allowlisted HTML element tag names. */
export const SAFE_HTML_TAGS =
  /*#__PURE__*/
  RV.words(
    'a abbr article aside b bdi bdo blockquote br caption cite code col colgroup data dd del details div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p pre q s section small span strong sub summary sup table tbody td tfoot th thead time tr u ul wbr'
  );
/** Void HTML element tags that never emit a closing tag. */
export const VOID_TAGS =
  /*#__PURE__*/
  RV.words('br col hr img wbr');
/** HTML element tags whose direct children render in inline content flow. */
export const INLINE_CONTENT_TAGS =
  /*#__PURE__*/
  RV.words(
    'a abbr b bdi bdo cite code del em i ins kbd mark q s small span strong sub sup time u'
  );
/** Attributes whose values are URLs and must pass URL sanitization. */
export const URL_ATTRS: ReadonlySet<string> =
  /*#__PURE__*/
  RV.words(
    'action cite formaction href longdesc ping poster src srcdoc srcset usemap xlink:href xml:base'
  );
const BLOCKED_UNTRUSTED =
  /*#__PURE__*/
  prefWords(
    'background contenteditable data dynsrc id is lowsrc name slot srcdoc xml:base',
    'data-:authored dom-content dom-wrappers editor foreign-surface node-key node-type comment comment-id comment-ids suggestion suggestion-id suggestion-ids'
  );
const BLOCKED_EXTRA =
  /*#__PURE__*/
  RV.words(
    'download formaction ping popover popovertarget popovertargetaction xlink:href'
  );
export const RESERVED_EDITOR_HOST_ATTRS: ReadonlySet<string> =
  /*#__PURE__*/
  prefWords(
    '',
    'data-editor-:focused inline leaf node node-key path root selected selection-mode string void zero-width'
  );
export const isUnsafeReactAttr = (key: string): boolean => {
  const l = key.toLowerCase();
  return (
    !isSafeObjectKey(l) ||
    /^(?:on[a-z]|srcdoc$|dangerouslysetinnerhtml$)/.test(l)
  );
};
export const sanitizeReactStyle = (
  style: Readonly<Record<string, unknown>>
): Record<string, string | number> =>
  Object.fromEntries(
    Object.entries(style).filter(([k, v]) => {
      const s =
        isSafeObjectKey(k) && (isString(v) || isNumber(v))
          ? String(v).trim()
          : '';
      return Boolean(s) && !RV.isUnsafeCssValue(s);
    })
  ) as Record<string, string | number>;
export const isReactComponentLike = (raw: unknown): boolean =>
  isFunction(raw) ||
  (isObj(raw) &&
    '$$typeof' in raw &&
    raw.$$typeof !== Symbol.for('react.element') &&
    raw.$$typeof !== Symbol.for('react.transitional.element'));
export function extractComponentDomSpec(raw: unknown) {
  for (let c: any = raw, i = 0; i < 4 && isReactComponentLike(c); i += 1) {
    if ('domSpec' in c) return isFunction(c.domSpec) ? c.domSpec : null;
    c = c.$$typeof === Symbol.for('react.memo') ? c.type : c.render;
  }
  return null;
}
const isReserved = (l: string) =>
  BLOCKED_UNTRUSTED.has(l) || /^data-(?:authored|editor|slate|widget)-/.test(l);
const trimUrl = (raw: string) =>
  RV.hasAsciiControl(raw, true) ? null : raw.trim() || null;
const safeRasterImg = (raw: string) => {
  const t = trimUrl(raw);
  return t && RASTER_DATA_IMG_RE.test(t) ? t : null;
};
const checkUrl = (raw: string, rejectAmp = false): string | null => {
  const u = trimUrl(raw);
  if (!u) return null;
  const head = RV.urlHead(u);
  if (
    /^\\|^\/[/\\]/.test(u) ||
    URL_INVISIBLE_RE.test(head) ||
    (rejectAmp && head.includes('&'))
  ) {
    return null;
  }
  const s = URL_SCHEME_RE.exec(u)?.[1].toLowerCase();
  if (!s) return /[:\s]/.test(head) ? null : u;
  if (!ALLOWED_SCHEMES.has(s)) return null;
  if (s === 'http' || s === 'https') {
    const rest = u.slice(s.length + 1);
    if (!rest.startsWith('//') || rest.length <= 2) return null;
  }
  return u;
};
/** Lightweight URL validator for live DOM attributes without HTML entity decoding tables. */
function sanitizeDomUrl(raw: string): string | null {
  if (!isString(raw)) return null;
  const u = checkUrl(raw);
  if (!u) return null;
  if (
    u.includes('&') &&
    !URL_SCHEME_RE.test(u) &&
    RV.urlHead(u).includes('&')
  ) {
    return null;
  }
  return u;
}
/** Validates a URL against the allowlist (http, https, mailto, tel, or relative). */
export function sanitizeUrl(raw: string): string | null {
  if (!isString(raw)) return null;
  const u = checkUrl(raw);
  return u && (!u.includes('&') || checkUrl(RV.decodeUrlEntities(u, 4), true))
    ? u
    : null;
}
const checkUrlAttr = (
  attrName: string,
  value: string,
  check: (u: string) => string | null,
  srcset: (raw: string) => string | null
): string | null => {
  const l = attrName.toLowerCase();
  if (l === 'srcdoc') return null;
  if (l === 'srcset') return srcset(value);
  if (l === 'xlinkhref') return check(value);
  return URL_ATTRS.has(l)
    ? (check(value) ?? (l === 'src' ? safeRasterImg(value) : null))
    : value;
};
/** Sanitizes a URL-bearing DOM attribute without HTML entity decoding or srcset parsing overhead. */
const sanitizeDomUrlAttrValue = (
  attrName: string,
  value: string
): string | null =>
  checkUrlAttr(attrName, value, sanitizeDomUrl, (raw) => {
    if (!isString(raw) || RV.hasAsciiControl(raw)) return null;
    const parts = raw
      .split(',')
      .map((s) => s.trim().split(/\s+/)[0])
      .filter(Boolean);
    return !parts.length || parts.some((u) => sanitizeDomUrl(u) === null)
      ? null
      : raw.trim();
  });
/** Sanitizes a URL-bearing HTML or React attribute value, returning null when unsafe and value unchanged otherwise. */
export const sanitizeUrlAttrValue = (
  attrName: string,
  value: string
): string | null => checkUrlAttr(attrName, value, sanitizeUrl, sanitizeSrcset);
/** Validates every candidate URL in an HTML srcset attribute. */
export function sanitizeSrcset(raw: string): string | null {
  if (!isString(raw) || RV.hasAsciiControl(raw)) return null;
  const cs = RV.splitSrcsetCandidates(raw);
  return !cs.length || cs.some((c) => sanitizeUrl(c.url) === null)
    ? null
    : raw.trim();
}
/** Returns true when a raw inline HTML `style` attribute contains unsafe syntax or declaration values. */
export function isUnsafeStyleAttr(raw: string): boolean {
  if (
    !isString(raw) ||
    RV.hasAsciiControl(raw) ||
    UNDECODED_ENTITY_RE.test(raw)
  ) {
    return true;
  }
  for (const decl of raw.split(';')) {
    const t = decl.trim();
    if (!t || /^font-family\s*:\s*(?:"[^"\\;{}]*"|'[^'\\;{}]*')$/i.test(t)) {
      continue;
    }
    const c = t.indexOf(':');
    if (
      RV.isUnsafeCssValue(t) ||
      (c !== -1 && !VALID_CSS_PROP_RE.test(t.slice(0, c).trim()))
    ) {
      return true;
    }
  }
  return false;
}
const safeTag = (t: unknown) => {
  if (!isString(t) || !SAFE_TAG_RE.test(t)) return null;
  const l = t.toLowerCase();
  return SAFE_HTML_TAGS.has(l) ? l : null;
};
/** Restricts an HTML tag name to the safe element allowlist. */
export const sanitizeTag = (tag: string, fallback = 'div'): string =>
  safeTag(tag) ?? safeTag(fallback) ?? 'div';
const pushCss = (p: string, v: string) =>
  p &&
  v &&
  (SAFE_CSS_PROPS.has(p) ||
    (p.startsWith('--') && SAFE_CUSTOM_PROP_RE.test(p))) &&
  !RV.isUnsafeCssValue(v)
    ? `${p}:${v};`
    : '';
/** Parses and sanitizes a raw inline CSS style string against an allowlist. */
export function sanitizeStyleString(raw: string): string {
  if (!isString(raw)) return '';
  let out = '';
  for (const d of RV.stripCssComments(raw).split(';')) {
    const c = d.indexOf(':');
    if (c === -1) continue;
    const p = d.slice(0, c).trim();
    out += pushCss(
      p.startsWith('--') ? p : p.toLowerCase(),
      d.slice(c + 1).trim()
    );
  }
  return out;
}
/** Serializes a structured CSS style map into a sanitized inline style string. */
export function serializeStyle(
  style: Readonly<Record<string, unknown>> | undefined
): string {
  if (!style) return '';
  let out = '';
  for (const [k, v] of Object.entries(style)) {
    if ((isString(v) && v !== '') || isNumber(v)) {
      out += pushCss(
        k.startsWith('--')
          ? k
          : k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`),
        String(v).trim()
      );
    }
  }
  return out;
}
/** Resolved sanitized attribute map, className, and inline style produced by resolveSanitizedAttrs. */
export interface ResolvedSanitizedAttrs {
  readonly attrs: ReadonlyMap<
    string,
    { readonly name: string; readonly value: string }
  >;
  readonly className: string;
  readonly style: string;
}
/** Resolves sanitized attributes, merged className, and merged style for both HTML serialization and live DOM patching. */
export function resolveSanitizedAttrs(
  attrs: Readonly<Record<string, string | undefined>> | undefined,
  className?: string,
  style?: Readonly<Record<string, string | number | undefined>>,
  protectedAttrs?: Readonly<Record<string, string | undefined>>,
  transformUrlAttr?: (
    lower: string,
    v: string,
    setAttr: (n: string, v: string, k?: string) => void
  ) => boolean
): ResolvedSanitizedAttrs {
  const emitted = new Map<string, { readonly name: string; value: string }>();
  let [cls, css] = [className ?? '', serializeStyle(style)];
  const set = (name: string, value: string, key = name) =>
    emitted.set(key, { name, value });
  for (const [src, prot] of [
    [attrs, false],
    [protectedAttrs, true],
  ] as const) {
    if (!src) continue;
    for (const [k, v] of Object.entries(src)) {
      if (v === undefined) continue;
      const l = k.toLowerCase();
      if (
        !isSafeObjectKey(l) ||
        l.startsWith('on') ||
        !SAFE_ATTR_NAME_RE.test(k)
      ) {
        continue;
      }
      if (l === 'class') cls = joinCls(cls, v);
      else if (l === 'style') css += sanitizeStyleString(v);
      else if (prot) set(k, v, l);
      else if (
        isReserved(l) ||
        BLOCKED_EXTRA.has(l) ||
        transformUrlAttr?.(l, v, set)
      ) {
        continue;
      } else if (URL_ATTRS.has(l)) {
        const safe = sanitizeDomUrlAttrValue(l, v);
        if (safe !== null) set(l, safe);
      } else set(k, v, l);
    }
  }
  return { attrs: emitted, className: cls, style: css };
}
const CORE_INTERNAL =
  /*#__PURE__*/
  prefWords(
    '',
    'data-editor: -align -external-text -external-text-path -inline -length -node -node-key -root -string -type -virtualized -void -zero-width'
  );
export const isExtraEditorAttr = (l: string): boolean =>
  l.startsWith('data-editor-') &&
  l !== 'data-editor-value' &&
  !CORE_INTERNAL.has(l) &&
  SAFE_ATTR_NAME_RE.test(l);
const DEFAULT_TAGS =
  /*#__PURE__*/
  RV.tagMap('blockquote hr li ol table tr ul', {
    bulletedList: 'ul',
    codeBlock: 'pre',
    codeLine: 'code',
    horizontalRule: 'hr',
    listItem: 'li',
    numberedList: 'ol',
    tableRow: 'tr',
  });
const clampSpan = (v: unknown) =>
  isNumber(v) && Number.isFinite(v) ? Math.min(1000, Math.floor(v)) : 1;
/** Resolves the default safe HTML tag and attributes for a document element. */
export function defaultElementSpec(
  el: ElementNode,
  opts?: {
    readonly includeEditorAttrs?: boolean;
    readonly insideInline?: boolean;
    readonly schema?: CompiledSchema;
  }
): DOMElementSpecHint {
  const t = el.type;
  const mapped =
    DEFAULT_TAGS[t] ??
    DEFAULT_TAGS[t.replace(/[-_]([a-z])/g, (_, c) => c.toUpperCase())];
  if (mapped) {
    return { tag: mapped, ...(VOID_TAGS.has(mapped) && { void: true }) };
  }
  const ed = opts?.includeEditorAttrs;
  if (t === 'paragraph' || t === 'p') {
    return ed
      ? { className: 'editor-paragraph', tag: t === 'p' ? 'p' : 'div' }
      : { tag: 'p' };
  }
  if (t === 'heading' || /^h[1-6]$/.test(t)) {
    const lv = Number(el.level);
    const tag =
      t === 'heading'
        ? `h${Number.isFinite(lv) ? Math.min(6, Math.max(1, Math.floor(lv))) : 1}`
        : t;
    return ed ? { className: 'editor-heading', tag } : { tag };
  }
  if (/^(?:td|th|table[-_]?cell|table[-_]?header)$/i.test(t)) {
    const [cs, rs] = [clampSpan(el.colSpan), clampSpan(el.rowSpan)];
    return {
      attrs: {
        ...(cs > 1 && { colspan: String(cs) }),
        ...(rs > 1 && { rowspan: String(rs) }),
      },
      tag: /h/i.test(t) ? 'th' : 'td',
    };
  }
  if (t === 'a' || t === 'link') {
    const href = isString(el.url) ? sanitizeDomUrl(el.url) : null;
    return {
      attrs: { 'data-semantic-link': 'true', ...(href && { href }) },
      tag: 'a',
    };
  }
  if (t === 'img' || t === 'image') {
    const raw = isString(el.url) ? el.url : isString(el.src) ? el.src : '';
    const src = raw ? (sanitizeDomUrl(raw) ?? safeRasterImg(raw)) : null;
    return {
      attrs: { ...(src && { src }), ...(isString(el.alt) && { alt: el.alt }) },
      tag: 'img',
      void: true,
    };
  }
  return {
    tag: opts?.insideInline || opts?.schema?.isInline(t) ? 'span' : 'div',
    ...(opts?.schema?.isVoid(t) && { void: true }),
  };
}
/** Allowed block text-alignment attribute values. */
export const VALID_ALIGNS =
  /*#__PURE__*/
  RV.words('left center right justify');

export const RENDER_SPEC_RUNNER =
  /*#__PURE__*/
  Object.freeze({
    defaultElementSpec,
    resolveSanitizedAttrs,
    sanitizeDomUrlAttrValue,
    sanitizeStyleString,
    sanitizeTag,
  });
