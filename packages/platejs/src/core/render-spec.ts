import { isSafeObjectKey } from './clone';
import { editOnly } from './edit-only';
import {
  type DOMElementSpecHint,
  type DOMLeafSpecHint,
  editOnlyFacet,
  injectFacet,
  slotFacet,
} from './facets';
import { injectedAnchors } from './injected-anchor';
import type { CompiledPlugins } from './plugin-core';
import { failErr, isFunction, isNumber, isObj, isString } from './plugin-utils';
import {
  decodeUrlEntities,
  hasAsciiControl,
  isUnsafeCssValue,
  splitSrcsetCandidates,
  stripCssComments,
  tagMap,
  urlHead,
  words,
} from './render-values';
import type { CompiledSchema } from './schema';
import type { Descendant, ElementNode, Path } from './types';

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
const SAFE_RASTER_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp)(?:;[^,]*)?,/i;
const ALLOWED_URL_SCHEMES =
  /*#__PURE__*/
  words('http https mailto tel');
const URL_INVISIBLE_RE = /[\p{Cf}\u180E\u2028\u2029]/u;
const VALID_CSS_PROP_RE = /^(?:--[a-z0-9_-]+|-?[a-z_][a-z0-9_-]*)$/i;
const UNDECODED_STYLE_ENTITY_RE =
  /&(?:#[xX]?[0-9a-fA-F]+;?|[a-zA-Z][a-zA-Z0-9]{1,31};)/;
const SAFE_CSS_CUSTOM_PROP_RE = /^--[a-zA-Z0-9_-]+$/;

const prefWords = (
  base: string,
  groups: ReadonlyArray<readonly [string, string]>
): ReadonlySet<string> => {
  const out = new Set(base ? base.split(' ') : []);
  for (const [p, s] of groups) {
    for (const part of s.split(' ')) out.add(part ? `${p}${part}` : p);
  }
  return out;
};

const SAFE_CSS_PROPERTIES =
  /*#__PURE__*/
  prefWords(
    'background background-color color direction display height letter-spacing line-height list-style-type opacity orphans vertical-align white-space widows width word-break',
    [
      ['max-', 'height width'],
      ['min-', 'height width'],
      ['break-', 'after before inside'],
      ['page-break-', 'after before inside'],
      [
        'border',
        ' -bottom -collapse -color -left -radius -right -style -top -width',
      ],
      ['font-', 'family size style weight'],
      ['text-', 'align decoration indent transform'],
      ['margin', ' -bottom -inline-end -inline-start -left -right -top'],
      ['padding', ' -bottom -inline-end -inline-start -left -right -top'],
    ]
  );

/** Safe allowlisted HTML element tag names. */
export const SAFE_HTML_TAGS =
  /*#__PURE__*/
  words(
    'a abbr article aside b bdi bdo blockquote br caption cite code col colgroup data dd del details div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p pre q s section small span strong sub summary sup table tbody td tfoot th thead time tr u ul wbr'
  );

/** Void HTML element tags that never emit a closing tag. */
export const VOID_TAGS =
  /*#__PURE__*/
  words('br col hr img wbr');

/** HTML element tags whose direct children render in inline content flow. */
export const INLINE_CONTENT_TAGS =
  /*#__PURE__*/
  words(
    'a abbr b bdi bdo cite code del em i ins kbd mark q s small span strong sub sup time u'
  );

/** Attributes whose values are URLs and must pass URL sanitization. */
export const URL_ATTRS: ReadonlySet<string> =
  /*#__PURE__*/
  words(
    'action cite formaction href longdesc ping poster src srcdoc srcset usemap xlink:href xml:base'
  );

const BLOCKED_UNTRUSTED_ATTRS =
  /*#__PURE__*/
  prefWords(
    'background contenteditable data dynsrc id is lowsrc name slot srcdoc xml:base',
    [
      [
        'data-',
        'authored dom-content dom-wrappers editor foreign-surface node-key node-type comment comment-id comment-ids suggestion suggestion-id suggestion-ids',
      ],
    ]
  );

const BLOCKED_EXTRA_ATTRS =
  /*#__PURE__*/
  words(
    'download formaction ping popover popovertarget popovertargetaction xlink:href'
  );

export const RESERVED_EDITOR_HOST_ATTRS: ReadonlySet<string> =
  /*#__PURE__*/
  prefWords('', [
    [
      'data-editor-',
      'focused inline leaf node node-key path root selected selection-mode string void zero-width',
    ],
  ]);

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
      return Boolean(s) && !isUnsafeCssValue(s);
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

const isReservedInternalAttr = (lower: string): boolean =>
  BLOCKED_UNTRUSTED_ATTRS.has(lower) ||
  /^data-(?:authored|editor|slate|widget)-/.test(lower);

const trimCleanUrl = (raw: string): string | null =>
  hasAsciiControl(raw, true) ? null : raw.trim() || null;

const isSafeRasterDataImageUrl = (raw: string): string | null => {
  const trimmed = trimCleanUrl(raw);
  return trimmed && SAFE_RASTER_DATA_IMAGE_RE.test(trimmed) ? trimmed : null;
};

const checkUrlTrimmed = (raw: string, rejectAmpHead = false): string | null => {
  const url = trimCleanUrl(raw);
  if (!url) return null;
  const head = urlHead(url);
  if (
    /^\\|^\/[/\\]/.test(url) ||
    URL_INVISIBLE_RE.test(head) ||
    (rejectAmpHead && head.includes('&'))
  ) {
    return null;
  }
  const scheme = URL_SCHEME_RE.exec(url)?.[1].toLowerCase();
  if (!scheme) return /[:\s]/.test(head) ? null : url;
  if (!ALLOWED_URL_SCHEMES.has(scheme)) return null;
  if (scheme === 'http' || scheme === 'https') {
    const rest = url.slice(scheme.length + 1);
    if (!rest.startsWith('//') || rest.length <= 2) return null;
  }
  return url;
};

/** Validates a URL against the allowlist (http, https, mailto, tel, or relative). */
export function sanitizeUrl(raw: string): string | null {
  if (!isString(raw)) return null;
  const trimmed = checkUrlTrimmed(raw);
  if (!trimmed) return null;
  return trimmed.includes('&') &&
    !checkUrlTrimmed(decodeUrlEntities(trimmed, 4), true)
    ? null
    : trimmed;
}

/** Sanitizes a URL-bearing HTML or React attribute value, returning null when unsafe and value unchanged otherwise. */
export function sanitizeUrlAttrValue(
  attrName: string,
  value: string
): string | null {
  const lower = attrName.toLowerCase();
  if (lower === 'srcdoc') return null;
  if (lower === 'srcset') return sanitizeSrcset(value);
  if (lower === 'xlinkhref') return sanitizeUrl(value);
  if (URL_ATTRS.has(lower)) {
    return (
      sanitizeUrl(value) ??
      (lower === 'src' ? isSafeRasterDataImageUrl(value) : null)
    );
  }
  return value;
}

/** Validates every candidate URL in an HTML srcset attribute. */
export function sanitizeSrcset(raw: string): string | null {
  if (!isString(raw) || hasAsciiControl(raw)) return null;
  const candidates = splitSrcsetCandidates(raw);
  return !candidates.length ||
    candidates.some((item) => sanitizeUrl(item.url) === null)
    ? null
    : raw.trim();
}

export { isUnsafeCssValue };

/** Returns true when a raw inline HTML `style` attribute contains unsafe syntax or declaration values. */
export function isUnsafeStyleAttr(raw: string): boolean {
  if (
    !isString(raw) ||
    hasAsciiControl(raw) ||
    UNDECODED_STYLE_ENTITY_RE.test(raw)
  ) {
    return true;
  }
  for (const decl of raw.split(';')) {
    const trimmed = decl.trim();
    if (
      !trimmed ||
      /^font-family\s*:\s*(?:"[^"\\;{}]*"|'[^'\\;{}]*')$/i.test(trimmed)
    ) {
      continue;
    }
    const colon = trimmed.indexOf(':');
    if (
      isUnsafeCssValue(trimmed) ||
      (colon !== -1 && !VALID_CSS_PROP_RE.test(trimmed.slice(0, colon).trim()))
    ) {
      return true;
    }
  }
  return false;
}

const safeLowerTag = (tag: unknown): string | null => {
  if (!isString(tag) || !SAFE_TAG_RE.test(tag)) return null;
  const lower = tag.toLowerCase();
  return SAFE_HTML_TAGS.has(lower) ? lower : null;
};

/** Restricts an HTML tag name to the safe element allowlist. */
export function sanitizeTag(tag: string, fallback = 'div'): string {
  return safeLowerTag(tag) ?? safeLowerTag(fallback) ?? 'div';
}

const pushCss = (prop: string, val: string): string =>
  prop &&
  val &&
  (SAFE_CSS_PROPERTIES.has(prop) ||
    (prop.startsWith('--') && SAFE_CSS_CUSTOM_PROP_RE.test(prop))) &&
  !isUnsafeCssValue(val)
    ? `${prop}:${val};`
    : '';

/** Parses and sanitizes a raw inline CSS style string against an allowlist. */
export function sanitizeStyleString(raw: string): string {
  if (!isString(raw)) return '';
  let out = '';
  for (const decl of stripCssComments(raw).split(';')) {
    const colon = decl.indexOf(':');
    if (colon === -1) continue;
    const rawProp = decl.slice(0, colon).trim();
    out += pushCss(
      rawProp.startsWith('--') ? rawProp : rawProp.toLowerCase(),
      decl.slice(colon + 1).trim()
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
  for (const [key, val] of Object.entries(style)) {
    if ((isString(val) && val !== '') || isNumber(val)) {
      out += pushCss(
        key.startsWith('--')
          ? key
          : key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`),
        String(val).trim()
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
    setAttr: (name: string, value: string, key?: string) => void
  ) => boolean
): ResolvedSanitizedAttrs {
  const emitted = new Map<string, { readonly name: string; value: string }>();
  let mergedClass = className ?? '';
  let mergedStyle = serializeStyle(style);
  const setAttr = (name: string, value: string, key = name) =>
    emitted.set(key, { name, value });

  for (const [src, isProtected] of [
    [attrs, false],
    [protectedAttrs, true],
  ] as const) {
    if (!src) continue;
    for (const [k, v] of Object.entries(src)) {
      if (v === undefined) continue;
      const lower = k.toLowerCase();
      if (
        !isSafeObjectKey(lower) ||
        lower.startsWith('on') ||
        !SAFE_ATTR_NAME_RE.test(k)
      ) {
        continue;
      }
      if (lower === 'class') {
        mergedClass = joinCls(mergedClass, v);
      } else if (lower === 'style') {
        mergedStyle += sanitizeStyleString(v);
      } else if (isProtected) {
        setAttr(k, v, lower);
      } else if (
        isReservedInternalAttr(lower) ||
        BLOCKED_EXTRA_ATTRS.has(lower) ||
        transformUrlAttr?.(lower, v, setAttr)
      ) {
        continue;
      } else if (URL_ATTRS.has(lower)) {
        const safe = sanitizeUrlAttrValue(lower, v);
        if (safe !== null) setAttr(lower, safe);
      } else {
        setAttr(k, v, lower);
      }
    }
  }

  return { attrs: emitted, className: mergedClass, style: mergedStyle };
}

/** Returns true for internal editor/widget/reserved attribute names that DOM patching must never strip. */
export function isProtectedEditorAttr(attrName: string): boolean {
  return isReservedInternalAttr(attrName.toLowerCase());
}

/** Reserved internal DOM attributes managed by the core HTML renderer. */
const CORE_INTERNAL_EDITOR_ATTRS =
  /*#__PURE__*/
  prefWords('', [
    [
      'data-editor',
      ' -align -external-text -external-text-path -inline -length -node -node-key -root -string -type -virtualized -void -zero-width',
    ],
  ]);

export const isExtraEditorAttr = (lower: string): boolean =>
  lower.startsWith('data-editor-') &&
  lower !== 'data-editor-value' &&
  !CORE_INTERNAL_EDITOR_ATTRS.has(lower) &&
  SAFE_ATTR_NAME_RE.test(lower);

const DEFAULT_TAG_MAP =
  /*#__PURE__*/
  tagMap('blockquote hr li ol table tr ul', {
    'bulleted-list': 'ul',
    'code-block': 'pre',
    'code-line': 'code',
    codeBlock: 'pre',
    codeLine: 'code',
    code_block: 'pre',
    code_line: 'code',
    horizontalRule: 'hr',
    'list-item': 'li',
    'numbered-list': 'ol',
    'table-row': 'tr',
    tableRow: 'tr',
  });

const clampTableSpan = (v: unknown): number =>
  isNumber(v) && Number.isFinite(v) ? Math.min(1000, Math.floor(v)) : 1;

/** Resolves the default safe HTML tag and attributes for a document element. */
export function defaultElementSpec(
  el: ElementNode,
  options?: {
    readonly includeEditorAttrs?: boolean;
    readonly insideInline?: boolean;
    readonly schema?: CompiledSchema;
  }
): DOMElementSpecHint {
  const { type } = el;
  const mapped = DEFAULT_TAG_MAP[type];
  if (mapped) {
    return { tag: mapped, ...(VOID_TAGS.has(mapped) && { void: true }) };
  }
  const ed = options?.includeEditorAttrs;
  if (type === 'paragraph' || type === 'p') {
    return ed
      ? { className: 'editor-paragraph', tag: type === 'p' ? 'p' : 'div' }
      : { tag: 'p' };
  }
  if (type === 'heading' || /^h[1-6]$/.test(type)) {
    const level = Number(el.level);
    const tag =
      type === 'heading'
        ? `h${Number.isFinite(level) ? Math.min(6, Math.max(1, Math.floor(level))) : 1}`
        : type;
    return ed ? { className: 'editor-heading', tag } : { tag };
  }
  if (/^(?:td|th|table[-_]?cell|table[-_]?header)$/i.test(type)) {
    const cs = clampTableSpan(el.colSpan);
    const rs = clampTableSpan(el.rowSpan);
    return {
      attrs: {
        ...(cs > 1 && { colspan: String(cs) }),
        ...(rs > 1 && { rowspan: String(rs) }),
      },
      tag: /h/i.test(type) ? 'th' : 'td',
    };
  }
  if (type === 'a' || type === 'link') {
    const href = isString(el.url) ? sanitizeUrl(el.url) : null;
    return {
      attrs: { 'data-semantic-link': 'true', ...(href && { href }) },
      tag: 'a',
    };
  }
  if (type === 'img' || type === 'image') {
    const raw = isString(el.url) ? el.url : isString(el.src) ? el.src : '';
    const src = raw
      ? (sanitizeUrl(raw) ?? isSafeRasterDataImageUrl(raw))
      : null;
    return {
      attrs: {
        ...(src && { src }),
        ...(isString(el.alt) && { alt: el.alt }),
      },
      tag: 'img',
      void: true,
    };
  }
  return {
    tag:
      options?.insideInline || options?.schema?.isInline(type) ? 'span' : 'div',
    ...(options?.schema?.isVoid(type) && { void: true }),
  };
}

const runSafe = <T>(fn: () => T): T | undefined => {
  try {
    return fn();
  } catch {
    return undefined;
  }
};

/** Visit the props that installed plugins contribute to a rendered element or text leaf. */
export function forEachInjectProp(
  plugins: CompiledPlugins,
  schema: CompiledSchema,
  node: Descendant,
  path: Path,
  isEl: boolean,
  readOnly: boolean | undefined,
  editor: unknown,
  getBaseProps: () => Record<string, unknown>,
  onEntry: (k: string, v: unknown) => void
): void {
  const injects = plugins.getFacet(injectFacet);
  if (!injects.length) return;
  const editOnlyMap = plugins.getFacet(editOnlyFacet);
  const elType = isEl ? (node as ElementNode).type : '';
  for (const entry of injects) {
    const inj = entry.inject;
    if (
      (readOnly &&
        entry.pluginKey &&
        editOnly(editOnlyMap, entry.pluginKey, 'inject')) ||
      (isEl ? inj.isLeaf === true : inj.isElement === true) ||
      (inj.isBlock === true && (!isEl || schema.isInline(elType)))
    ) {
      continue;
    }
    const targetPlugins =
      entry.targetPlugins ??
      (inj.targetPlugins as readonly string[] | undefined);
    if (
      Array.isArray(targetPlugins) &&
      targetPlugins.length &&
      (!isEl || !targetPlugins.includes(elType))
    ) {
      continue;
    }
    const cfg = inj.nodeProps as
      | ((ctx: Record<string, unknown>) => unknown)
      | {
          readonly nodeKey?: string;
          readonly query?: (ctx: Record<string, unknown>) => boolean;
          readonly styleKey?: string;
          readonly transformProps?: (ctx: Record<string, unknown>) => unknown;
        }
      | undefined;
    if (!cfg) continue;
    const cfgObj = isObj(cfg) ? cfg : undefined;
    const nk = isString(cfgObj?.nodeKey) ? cfgObj.nodeKey : undefined;
    const nodeValue = nk ? (node as Record<string, unknown>)[nk] : undefined;
    if (nk && nodeValue === undefined) continue;
    const baseProps = getBaseProps();
    const roleProps = isEl ? { element: node } : { leaf: node, text: node };
    const ctx: Record<string, unknown> = {
      ...(editor !== undefined && { editor }),
      ...roleProps,
      node,
      nodeProps: { ...baseProps, ...roleProps, node, path },
      nodeValue,
      ...(entry.options && { options: entry.options }),
      path,
      props: baseProps,
      schema,
    };
    const queryFn = cfgObj?.query;
    if (isFunction(queryFn) && !runSafe(() => queryFn(ctx))) {
      continue;
    }
    if (cfgObj?.styleKey && nodeValue != null && !cfgObj.transformProps) {
      onEntry('style', { [cfgObj.styleKey]: nodeValue });
    }
    const fn = isFunction(cfg) ? cfg : cfgObj?.transformProps;
    const extra = isFunction(fn) ? runSafe(() => fn(ctx)) : null;
    if (!isObj(extra) || Array.isArray(extra)) continue;
    for (const [k, v] of Object.entries(extra)) {
      if (
        v == null ||
        (v === false && k !== 'contentEditable' && k !== 'spellCheck') ||
        !isSafeObjectKey(k.toLowerCase())
      ) {
        continue;
      }
      if (/^data-editor-(selected|selection-mode)$/i.test(k)) {
        failErr(`${k} is reserved by the editor`);
      }
      onEntry(k, v === false ? 'false' : v);
    }
  }
}

export function injectProps(
  spec: DOMLeafSpecHint,
  node: Descendant,
  path: Path,
  plugins: CompiledPlugins,
  schema: CompiledSchema,
  editor: unknown,
  readOnly: boolean | undefined,
  leafAttr?: (key: string, value: unknown) => boolean
) {
  let attrs: Record<string, string | undefined> | undefined;
  let { className } = spec;
  let style: Record<string, string | number | undefined> | undefined;
  let modified = false;
  forEachInjectProp(
    plugins,
    schema,
    node,
    path,
    !leafAttr,
    readOnly,
    editor,
    () => ({
      ...spec.attrs,
      ...attrs,
      ...(className && { className }),
      ...((spec.style || style) && { style: { ...spec.style, ...style } }),
    }),
    (k, v) => {
      if (leafAttr && isFunction(v)) {
        leafAttr(k, v);
        return;
      }
      if (k === 'className' || k === 'class') {
        if (isString(v) && v) {
          className = leafAttr
            ? joinCls(className ?? '', v)
            : mergeClassName(className, v);
          modified = true;
        }
      } else if (k === 'style') {
        if (isString(v)) {
          attrs ??= { ...spec.attrs };
          attrs.style = attrs.style ? `${attrs.style};${v}` : v;
          modified = true;
        } else if (typeof v === 'object' && !Array.isArray(v)) {
          style ??= { ...spec.style };
          for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) {
            if (isSafeObjectKey(sk) && (isString(sv) || isNumber(sv))) {
              style[sk] = sv;
              modified = true;
            }
          }
        }
      } else if (v === true || isString(v) || isNumber(v)) {
        if (leafAttr?.(k, v)) return;
        attrs ??= { ...spec.attrs };
        attrs[k] = String(v);
        if (!leafAttr && k === 'id') {
          if (isString(v) && /^[a-zA-Z]\w{0,31}-[\w-]{1,80}$/.test(v)) {
            injectedAnchors.set(attrs, v);
          } else injectedAnchors.delete(attrs);
        }
        modified = true;
      }
    }
  );
  return { attrs, className, modified, style };
}

/** Applies plugin inject `nodeProps.transformProps` and `wrapNodeChildren` slots to a DOMElementSpecHint safely. */
export function applyInjectsToSpec(
  spec: DOMElementSpecHint,
  el: ElementNode,
  path: Path,
  plugins?: CompiledPlugins,
  schema?: CompiledSchema,
  editor?: unknown,
  readOnly?: boolean
): DOMElementSpecHint {
  if (!plugins || !schema) return spec;
  const wrapSlots = plugins.getFacet(slotFacet).get('wrapNodeChildren');
  const {
    attrs,
    className,
    style,
    modified: initMod,
  } = injectProps(spec, el, path, plugins, schema, editor, readOnly);
  let modified = initMod;
  let wrappers:
    | Array<NonNullable<DOMElementSpecHint['wrappers']>[number]>
    | undefined;
  if (wrapSlots?.length && editor !== undefined) {
    const editOnlyMap = plugins.getFacet(editOnlyFacet);
    for (let i = wrapSlots.length - 1; i >= 0; i -= 1) {
      const slot = wrapSlots[i];
      if (
        readOnly &&
        slot.pluginKey &&
        editOnly(editOnlyMap, slot.pluginKey, 'slots')
      ) {
        continue;
      }
      const domSpecFn = (
        slot.component as { readonly domSpec?: unknown } | undefined
      )?.domSpec;
      const res = isFunction(domSpecFn)
        ? runSafe(() => domSpecFn({ editor, element: el, path }))
        : null;
      if (Array.isArray(res)) {
        for (const w of res) {
          if (isObj(w) && isString(w.tag)) {
            (wrappers ??= spec.wrappers ? [...spec.wrappers] : []).push(
              w as unknown as NonNullable<
                DOMElementSpecHint['wrappers']
              >[number]
            );
            modified = true;
          }
        }
      }
    }
  }
  return modified
    ? {
        ...spec,
        ...(attrs !== undefined && { attrs }),
        ...(className !== undefined && { className }),
        ...(style !== undefined && { style }),
        ...(wrappers !== undefined && { wrappers }),
      }
    : spec;
}

/** Allowed block text-alignment attribute values. */
export const VALID_ALIGNS =
  /*#__PURE__*/
  words('left center right justify');
