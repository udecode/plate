import { isSafeObjectKey } from './clone';
import { FACET_RUNNER } from './facet';
import type { DOMElementSpecHint } from './facets';
import { type CompiledPlugins, getFacetEntryByName } from './plugin-core';
import { isNumber, isString } from './plugin-utils';
import type { CompiledSchema } from './schema';
import type { ElementNode } from './types';

export interface RenderSpecRunner {
  readonly defaultElementSpec: (
    el: ElementNode,
    opts?: {
      readonly includeEditorAttrs?: boolean;
      readonly insideInline?: boolean;
      readonly schema?: CompiledSchema;
    }
  ) => DOMElementSpecHint;
  readonly resolveSanitizedAttrs: (
    attrs: Readonly<Record<string, string | undefined>> | undefined,
    className?: string,
    style?: Readonly<Record<string, string | number | undefined>>,
    protectedAttrs?: Readonly<Record<string, string | undefined>>
  ) => {
    readonly attrs: ReadonlyMap<
      string,
      { readonly name: string; readonly value: string }
    >;
    readonly className: string;
    readonly style: string;
  };
  readonly sanitizeDomUrlAttrValue: (
    attrName: string,
    value: string
  ) => string | null;
  readonly sanitizeStyleString: (raw: string) => string;
  readonly sanitizeTag: (tag: string, fallback?: string) => string;
}

export const SAFE_ATTR_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_:-]*$/;
export const VOID_TAGS_RE = /^(?:br|col|hr|img|wbr)$/;
export const INLINE_TAGS_RE =
  /^(?:a|abbr|b|bdi|bdo|cite|code|del|em|i|ins|kbd|mark|q|s|small|span|strong|sub|sup|time|u)$/;
export const VALID_ALIGNS_RE = /^(?:left|center|right|justify)$/;
const SAFE_TAG_RE =
  /^(?:a|abbr|article|aside|b|bdi|bdo|blockquote|br|caption|cite|code|col|colgroup|data|dd|del|details|div|dl|dt|em|figcaption|figure|h[1-6]|hr|i|img|ins|kbd|li|mark|ol|p|pre|q|s|section|small|span|strong|sub|summary|sup|table|tbody|td|tfoot|th|thead|time|tr|u|ul|wbr)$/;
const hasCtrlChar = (s: string): boolean => {
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c <= 0x1f || c === 0x7f) return true;
  }
  return false;
};
const UNSAFE_CSS_RE =
  /\/\*|url\s*\(|expression\s*\(|@import|javascript:|vbscript:|behavior\s*:|-moz-binding|&/i;
const RESERVED_RE =
  /^(?:background|contenteditable|data|dynsrc|id|is|lowsrc|name|slot|srcdoc|xml:base|data-(?:authored|dom-content|dom-wrappers|editor|foreign-surface|node-key|node-type|comment|suggestion|slate-|widget-).*)$/;
const CORE_INT_RE =
  /^data-editor(?:-(?:align|external-text(?:-path)?|inline|length|node(?:-key)?|root|string|type|virtualized|void|zero-width))?$/;

export const isUnsafeReactAttr = (k: string): boolean => {
  const l = k.toLowerCase();
  return (
    !isSafeObjectKey(l) ||
    /^(?:on[a-z]|srcdoc$|dangerouslysetinnerhtml$)/.test(l)
  );
};

export const isProtectedEditorAttr = (a: string): boolean =>
  RESERVED_RE.test(a.toLowerCase());

export const isExtraEditorAttr = (l: string): boolean =>
  l.startsWith('data-editor-') &&
  l !== 'data-editor-value' &&
  !CORE_INT_RE.test(l) &&
  SAFE_ATTR_NAME_RE.test(l);

export const sanitizeLiteTag = (tag: string, fb = 'div'): string => {
  const t = isString(tag) ? tag.toLowerCase() : '';
  return SAFE_TAG_RE.test(t)
    ? t
    : isString(fb) && SAFE_TAG_RE.test(fb.toLowerCase())
      ? fb.toLowerCase()
      : 'div';
};

export const sanitizeLiteStyle = (raw: string): string => {
  if (!isString(raw)) return '';
  let out = '';
  for (const d of raw.split(';')) {
    const c = d.indexOf(':');
    if (c < 1) continue;
    const p = d.slice(0, c).trim();
    const v = d.slice(c + 1).trim();
    if (
      v &&
      !hasCtrlChar(v) &&
      !UNSAFE_CSS_RE.test(v) &&
      /^(?:--[\w-]+|[a-z-]+)$/i.test(p)
    ) {
      out += `${p.startsWith('--') ? p : p.toLowerCase()}:${v};`;
    }
  }
  return out;
};

export const sanitizeLiteUrlAttr = (
  name: string,
  val: string
): string | null => {
  const l = name.toLowerCase();
  if (l === 'srcdoc') return null;
  if (
    !/^(?:action|cite|formaction|href|longdesc|ping|poster|src|srcset|usemap|xlink:?href|xml:base)$/.test(
      l
    )
  ) {
    return val;
  }
  if (!isString(val) || hasCtrlChar(val)) return null;
  const u = val.trim();
  if (!u || /^\\|^\/[/\\]/.test(u)) return null;
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(u);
  if (!m) return /[:\s&]/.test(u.split(/[/?#]/, 1)[0]) ? null : u;
  const sc = m[1].toLowerCase();
  return ((sc === 'http' || sc === 'https') &&
    u.slice(sc.length + 1).startsWith('//')) ||
    sc === 'mailto' ||
    sc === 'tel' ||
    (l === 'src' && /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp)[;,]/i.test(u))
    ? u
    : null;
};

export function resolveLiteAttrs(
  attrs: Readonly<Record<string, string | undefined>> | undefined,
  className?: string,
  style?: Readonly<Record<string, string | number | undefined>>,
  protectedAttrs?: Readonly<Record<string, string | undefined>>
) {
  const emitted = new Map<string, { readonly name: string; value: string }>();
  let cls = className ?? '';
  let css = '';
  if (style) {
    for (const [k, v] of Object.entries(style)) {
      if ((isString(v) && v) || isNumber(v)) {
        const p = k.startsWith('--')
          ? k
          : k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
        css += sanitizeLiteStyle(`${p}:${String(v).trim()}`);
      }
    }
  }
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined) continue;
    const l = k.toLowerCase();
    if (isUnsafeReactAttr(k) || !SAFE_ATTR_NAME_RE.test(k)) continue;
    if (l === 'class') cls = cls ? `${cls} ${v}` : v;
    else if (l === 'style') css += sanitizeLiteStyle(v);
    else if (!RESERVED_RE.test(l)) {
      const safe = sanitizeLiteUrlAttr(l, v);
      if (safe !== null) emitted.set(l, { name: l, value: safe });
    }
  }
  for (const [k, v] of Object.entries(protectedAttrs ?? {})) {
    if (v !== undefined) emitted.set(k.toLowerCase(), { name: k, value: v });
  }
  return { attrs: emitted, className: cls, style: css };
}

export function defaultLiteElementSpec(
  el: ElementNode,
  opts?: {
    readonly includeEditorAttrs?: boolean;
    readonly insideInline?: boolean;
    readonly schema?: CompiledSchema;
  }
): DOMElementSpecHint {
  const t = el.type;
  if (t === 'paragraph' || t === 'p') {
    return opts?.includeEditorAttrs
      ? { className: 'editor-paragraph', tag: t === 'p' ? 'p' : 'div' }
      : { tag: 'p' };
  }
  if (t === 'heading' || /^h[1-6]$/.test(t)) {
    const lv = Number(el.level);
    const tag =
      t === 'heading'
        ? `h${Number.isFinite(lv) ? Math.min(6, Math.max(1, Math.floor(lv))) : 1}`
        : t;
    return opts?.includeEditorAttrs
      ? { className: 'editor-heading', tag }
      : { tag };
  }
  return {
    tag: opts?.insideInline || opts?.schema?.isInline(t) ? 'span' : 'div',
    ...(opts?.schema?.isVoid(t) && { void: true }),
  };
}

export const RENDER_SPEC_KEY =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.renderSpecRunner');

export function getRenderSpecRunner(
  plugins: CompiledPlugins | undefined
): RenderSpecRunner | undefined {
  if (!plugins) return undefined;
  for (const name of [
    'platejs:domElementSpec',
    'platejs:domLeafSpec',
    'platejs:component',
    'platejs:inject',
  ]) {
    const r = (
      getFacetEntryByName(plugins, name) as Record<symbol, any> | undefined
    )?.[FACET_RUNNER];
    if (r?.resolveSanitizedAttrs) return r;
    if (r?.renderSpec) return r.renderSpec;
  }
  const scTok = getFacetEntryByName(plugins, 'platejs:schema');
  if (scTok) {
    for (const v of plugins.facetValues.get(scTok) ?? []) {
      const r = (v as Record<symbol, RenderSpecRunner | undefined> | null)?.[
        RENDER_SPEC_KEY
      ];
      if (r) return r;
    }
  }
  return undefined;
}
