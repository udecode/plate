import { isSafeObjectKey } from '../core/clone';
import { editOnly } from '../core/edit-only';
import { injectedAnchors } from '../core/injected-anchor';
import { isNumber, isString } from '../core/plugin-utils';
import type {
  CompiledKit,
  DOMElementSpecHint,
  DOMLeafSpecHint,
} from '../core/plugins';
import type { CompiledSchema } from '../core/schema';
import type {
  Descendant,
  ElementNode,
  NodeKey,
  Path,
  TextNode,
} from '../core/types';
import { isTextNode } from '../core/types';
import {
  decodeHtmlEntities,
  decodeUrlEntities,
  urlHead,
  stripCssComments,
  splitSrcsetCandidates,
  hasAsciiControl,
  tagMap,
  words,
  LEAF_MARK_TAGS,
} from './html-scan';

export { decodeHtmlEntities };

const joinCls = (a: string, b?: string): string =>
  b ? (a ? `${a} ${b}` : b) : a;

const HTML_TEXT_ESCAPE_RE = /[&<>]/;
const HTML_TEXT_ESCAPE_G = /[&<>]/g;
const HTML_ATTR_ESCAPE_RE = /[&<>"']/;
const HTML_ATTR_ESCAPE_G = /[&<>"']/g;
const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '"': '&quot;',
  '&': '&amp;',
  "'": '&#39;',
  '<': '&lt;',
  '>': '&gt;',
};
const SAFE_TAG_RE = /^[a-z][a-z0-9-]*$/i;
const SAFE_ATTR_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_:-]*$/;
const URL_SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
const SAFE_RASTER_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp)(?:;[^,]*)?,/i;
const ALLOWED_URL_SCHEMES = words('http https mailto tel');
const URL_INVISIBLE_RE = /[\p{Cf}\u180E\u2028\u2029]/u;
const UNSAFE_CSS_VALUE_RE =
  /(?:[;{}\\]|\/\*|\*\/|!\s*important\b|(?:^|[^a-zA-Z0-9_-])(?:url|-webkit-image-set|image-set|image|src|cross-fade|attr|var|expression)\s*\(|javascript\s*:|vbscript\s*:|@import|behavior\s*:|-moz-binding)/i;

const SAFE_CSS_PROPERTIES = words(
  [
    'background background-color color direction display height letter-spacing line-height list-style-type max-height max-width min-height min-width opacity orphans vertical-align white-space widows width word-break',
    'break-after break-before break-inside page-break-after page-break-before page-break-inside',
    'border border-bottom border-collapse border-color border-left border-radius border-right border-style border-top border-width',
    'font-family font-size font-style font-weight text-align text-decoration text-indent text-transform',
    'margin margin-bottom margin-inline-end margin-inline-start margin-left margin-right margin-top',
    'padding padding-bottom padding-inline-end padding-inline-start padding-left padding-right padding-top',
  ].join(' ')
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
/** Block HTML tags whose content model is phrasing-only (cannot nest block tags). */
const BLOCK_PHRASING_TAGS =
  /*#__PURE__*/
  words('p h1 h2 h3 h4 h5 h6');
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

const REMOTE_MEDIA_URL_RE = /^(?:https?:|\/\/|\\\\)/iu;

const BLOCKED_UNTRUSTED_ATTRS = words(
  [
    'background contenteditable data data-authored data-dom-content data-dom-wrappers data-editor data-foreign-surface data-node-key data-node-type dynsrc id is lowsrc name slot srcdoc xml:base',
    'data-comment data-comment-id data-comment-ids data-suggestion data-suggestion-id data-suggestion-ids',
  ].join(' ')
);

const BLOCKED_EXTRA_ATTRS = words(
  'download formaction ping popover popovertarget popovertargetaction xlink:href'
);

const INERT_ATTR_OPTS = { inertRemoteMedia: true } as const;

const isReservedInternalAttr = (lower: string): boolean =>
  BLOCKED_UNTRUSTED_ATTRS.has(lower) ||
  lower.startsWith('data-authored-') ||
  lower.startsWith('data-editor-') ||
  lower.startsWith('data-slate-') ||
  lower.startsWith('data-widget-');

const isSafeRasterDataImageUrl = (raw: string): string | null => {
  if (hasAsciiControl(raw, true)) return null;
  const trimmed = raw.trim();
  if (!trimmed || !SAFE_RASTER_DATA_IMAGE_RE.test(trimmed)) return null;
  return trimmed;
};

const isRemoteMediaUrl = (raw: string): boolean => {
  const trimmed = raw.trim();
  return (
    Boolean(trimmed) &&
    (REMOTE_MEDIA_URL_RE.test(trimmed) ||
      (trimmed.includes('&') &&
        REMOTE_MEDIA_URL_RE.test(decodeHtmlEntities(trimmed).trim())))
  );
};

const checkUrlTrimmed = (raw: string, rejectAmpHead = false): string | null => {
  if (hasAsciiControl(raw, true)) return null;
  const url = raw.trim();
  const head = urlHead(url);
  if (
    !url ||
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

// Explicit URL scheme allowlist: http, https, mailto, tel, or safe relative URLs.
/** Validates a URL against the allowlist (http, https, mailto, tel, or relative). */
export function sanitizeUrl(raw: string): string | null {
  if (!isString(raw)) return null;
  const trimmed = checkUrlTrimmed(raw);
  if (!trimmed) return null;
  if (
    trimmed.includes('&') &&
    !checkUrlTrimmed(decodeUrlEntities(trimmed, 4), true)
  ) {
    return null;
  }
  return trimmed;
}

/** Validates every candidate URL in an HTML srcset attribute. */
export function sanitizeSrcset(raw: string): string | null {
  if (!isString(raw) || hasAsciiControl(raw)) return null;
  const candidates = splitSrcsetCandidates(raw);
  return candidates.length === 0 ||
    candidates.some((item) => sanitizeUrl(item.url) === null)
    ? null
    : raw.trim();
}

const VALID_CSS_PROP_RE = /^(?:--[a-z0-9_-]+|-?[a-z_][a-z0-9_-]*)$/i;
const UNDECODED_STYLE_ENTITY_RE =
  /&(?:#[xX]?[0-9a-fA-F]+;?|[a-zA-Z][a-zA-Z0-9]{1,31};)/;

/** Returns true when a CSS value contains script, URL, or injection tokens. */
export function isUnsafeCssValue(raw: string): boolean {
  return (
    !isString(raw) || hasAsciiControl(raw) || UNSAFE_CSS_VALUE_RE.test(raw)
  );
}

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
    if (!trimmed) continue;
    if (/^font-family\s*:\s*(?:"[^"\\;{}]*"|'[^'\\;{}]*')$/i.test(trimmed)) {
      continue;
    }
    if (isUnsafeCssValue(trimmed)) return true;
    const colon = trimmed.indexOf(':');
    if (
      colon !== -1 &&
      !VALID_CSS_PROP_RE.test(trimmed.slice(0, colon).trim())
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

const escapeBy = (value: string, testRe: RegExp, globalRe: RegExp): string =>
  testRe.test(value)
    ? value.replace(globalRe, (ch) => HTML_ESCAPES[ch])
    : value;

/** Escapes ampersands and angle brackets for HTML text content. */
export function escapeHtmlText(value: string): string {
  return escapeBy(value, HTML_TEXT_ESCAPE_RE, HTML_TEXT_ESCAPE_G);
}

/** Escapes special characters for safe double-quoted HTML attribute values. */
export function escapeHtmlAttr(value: string): string {
  return escapeBy(value, HTML_ATTR_ESCAPE_RE, HTML_ATTR_ESCAPE_G);
}

const toKebab = (prop: string): string =>
  prop.startsWith('--')
    ? prop
    : prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);

const SAFE_CSS_CUSTOM_PROP_RE = /^--[a-zA-Z0-9_-]+$/;

const isSafeCssProperty = (prop: string): boolean =>
  SAFE_CSS_PROPERTIES.has(prop) ||
  (prop.startsWith('--') && SAFE_CSS_CUSTOM_PROP_RE.test(prop));

/** Parses and sanitizes a raw inline CSS style string against an allowlist. */
export function sanitizeStyleString(raw: string): string {
  if (!isString(raw)) return '';
  let out = '';
  for (const decl of stripCssComments(raw).split(';')) {
    const colon = decl.indexOf(':');
    if (colon === -1) continue;
    const rawProp = decl.slice(0, colon).trim();
    const prop = rawProp.startsWith('--') ? rawProp : rawProp.toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (prop && val && isSafeCssProperty(prop) && !isUnsafeCssValue(val)) {
      out += `${prop}:${val};`;
    }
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
    const prop = key.startsWith('--') ? key : toKebab(key).toLowerCase();
    const strVal = String(val).trim();
    if (isSafeCssProperty(prop) && !isUnsafeCssValue(strVal)) {
      out += `${prop}:${strVal};`;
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
  options?: { readonly inertRemoteMedia?: boolean }
): ResolvedSanitizedAttrs {
  const emitted = new Map<string, { readonly name: string; value: string }>();
  let mergedClass = className ?? '';
  let mergedStyle = serializeStyle(style);
  const inertRemoteMedia = options?.inertRemoteMedia === true;

  const setAttr = (name: string, value: string, key = name) =>
    emitted.set(key, { name, value });

  const applyEntry = (k: string, v: string, isProtected: boolean): void => {
    const lower = k.toLowerCase();
    if (
      !isSafeObjectKey(k) ||
      !isSafeObjectKey(lower) ||
      lower.startsWith('on') ||
      !SAFE_ATTR_NAME_RE.test(k)
    ) {
      return;
    }
    if (lower === 'class') {
      mergedClass = joinCls(mergedClass, v);
      return;
    }
    if (lower === 'style') {
      mergedStyle += sanitizeStyleString(v);
      return;
    }
    if (isProtected) {
      setAttr(k, v, lower);
      return;
    }
    if (isReservedInternalAttr(lower) || BLOCKED_EXTRA_ATTRS.has(lower)) return;
    if (lower === 'srcset') {
      if (inertRemoteMedia) {
        if (hasAsciiControl(v)) return;
        const safeParts: string[] = [];
        const inertParts: string[] = [];
        for (const { url, descriptor } of splitSrcsetCandidates(v)) {
          const candidate = descriptor ? `${url} ${descriptor}` : url;
          if (isRemoteMediaUrl(url)) inertParts.push(candidate);
          else if (sanitizeUrl(url) !== null) safeParts.push(candidate);
        }
        if (safeParts.length > 0) setAttr('srcset', safeParts.join(', '));
        if (inertParts.length > 0) {
          setAttr('data-inert-srcset', inertParts.join(', '));
        }
      } else {
        const safeSrcset = sanitizeSrcset(v);
        if (safeSrcset !== null) setAttr(lower, safeSrcset);
      }
      return;
    }
    if (
      inertRemoteMedia &&
      (lower === 'src' || lower === 'poster') &&
      isRemoteMediaUrl(v)
    ) {
      if (!hasAsciiControl(v)) setAttr(`data-inert-${lower}`, v.trim());
    } else if (URL_ATTRS.has(lower)) {
      const safeUrl =
        sanitizeUrl(v) ??
        (lower === 'src' ? isSafeRasterDataImageUrl(v) : null);
      if (safeUrl !== null) setAttr(lower, safeUrl);
    } else {
      setAttr(k, v, lower);
    }
  };

  for (const [src, isProtected] of [
    [attrs, false],
    [protectedAttrs, true],
  ] as const) {
    if (!src) continue;
    for (const [k, v] of Object.entries(src)) {
      if (v !== undefined) applyEntry(k, v, isProtected);
    }
  }

  return { attrs: emitted, className: mergedClass, style: mergedStyle };
}

/** Returns true for internal editor/widget/reserved attribute names that DOM patching must never strip. */
export function isProtectedEditorAttr(attrName: string): boolean {
  return isReservedInternalAttr(attrName.toLowerCase());
}

/** Serializes sanitized HTML attributes, classes, styles, and protected attrs. */
export function serializeAttrs(
  attrs: Readonly<Record<string, string | undefined>> | undefined,
  className?: string,
  style?: Readonly<Record<string, string | number | undefined>>,
  protectedAttrs?: Readonly<Record<string, string | undefined>>,
  options?: { readonly inertRemoteMedia?: boolean }
): string {
  const resolved = resolveSanitizedAttrs(
    attrs,
    className,
    style,
    protectedAttrs,
    options
  );
  let out = '';
  if (resolved.className) {
    out += ` class="${escapeHtmlAttr(resolved.className)}"`;
  }
  if (resolved.style) {
    out += ` style="${escapeHtmlAttr(resolved.style)}"`;
  }
  for (const entry of resolved.attrs.values()) {
    out += ` ${entry.name}="${escapeHtmlAttr(entry.value)}"`;
  }
  return out;
}

const serializeSpecAttrs = (
  spec: Pick<DOMElementSpecHint, 'attrs' | 'className' | 'style'>,
  protectedAttrs?: Readonly<Record<string, string | undefined>>,
  attrOpts?: { readonly inertRemoteMedia?: boolean }
): string =>
  serializeAttrs(
    spec.attrs,
    spec.className,
    spec.style,
    protectedAttrs,
    attrOpts
  );

const SIMPLE_BLOCK_TAGS = tagMap(
  'blockquote h1 h2 h3 h4 h5 h6 li ol p table tr ul',
  { code_block: 'pre', paragraph: 'div' }
);

const SIMPLE_FAST_SPEC_TAGS = words(
  'blockquote div h1 h2 h3 h4 h5 h6 li ol p pre ul'
);

/** Reserved internal DOM attributes managed by the core HTML renderer. */
export const CORE_INTERNAL_EDITOR_ATTRS =
  /*#__PURE__*/
  words(
    'data-editor data-editor-align data-editor-external-text data-editor-external-text-path data-editor-inline data-editor-length data-editor-node data-editor-node-key data-editor-root data-editor-string data-editor-type data-editor-virtualized data-editor-void data-editor-zero-width'
  );

const DEFAULT_TAG_MAP = tagMap('blockquote li ol table tr ul', {
  'bulleted-list': 'ul',
  'code-block': 'pre',
  'code-line': 'code',
  codeBlock: 'pre',
  codeLine: 'code',
  code_block: 'pre',
  code_line: 'code',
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
  const mapped = DEFAULT_TAG_MAP[el.type];
  if (mapped) return { tag: mapped };
  switch (el.type) {
    case 'paragraph':
    case 'p': {
      return options?.includeEditorAttrs
        ? { className: 'editor-paragraph', tag: el.type === 'p' ? 'p' : 'div' }
        : { tag: 'p' };
    }
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6':
    case 'heading': {
      let tag: string = el.type;
      if (tag === 'heading') {
        const level = Number(el.level);
        tag = `h${
          Number.isFinite(level)
            ? Math.min(6, Math.max(1, Math.floor(level)))
            : 1
        }`;
      }
      return options?.includeEditorAttrs
        ? { className: 'editor-heading', tag }
        : { tag };
    }
    case 'tableCell':
    case 'tableHeader':
    case 'table-cell':
    case 'table-header':
    case 'td':
    case 'th': {
      const cs = clampTableSpan(el.colSpan);
      const rs = clampTableSpan(el.rowSpan);
      return {
        attrs: {
          ...(cs > 1 ? { colspan: String(cs) } : {}),
          ...(rs > 1 ? { rowspan: String(rs) } : {}),
        },
        tag: /h/i.test(el.type) ? 'th' : 'td',
      };
    }
    case 'a':
    case 'link': {
      const href = isString(el.url) ? sanitizeUrl(el.url) : null;
      return {
        attrs: { 'data-semantic-link': 'true', ...(href ? { href } : {}) },
        tag: 'a',
      };
    }
    case 'img':
    case 'image': {
      const rawSrc = isString(el.url) ? el.url : isString(el.src) ? el.src : '';
      const src = rawSrc
        ? (sanitizeUrl(rawSrc) ?? isSafeRasterDataImageUrl(rawSrc))
        : null;
      return {
        attrs: {
          ...(src ? { src } : {}),
          ...(isString(el.alt) ? { alt: el.alt } : {}),
        },
        tag: 'img',
        void: true,
      };
    }
    case 'horizontalRule':
    case 'hr': {
      return { tag: 'hr', void: true };
    }
    default: {
      return {
        tag:
          options?.insideInline || options?.schema?.isInline(el.type)
            ? 'span'
            : 'div',
        ...(options?.schema?.isVoid(el.type) ? { void: true } : {}),
      };
    }
  }
}

/** Inline offset span applying CSS classes or attributes to a rendered text leaf. */
export interface LeafDecorationSpan {
  readonly anchorOffset: number;
  readonly attrs?: Readonly<Record<string, string | undefined>>;
  readonly className?: string;
  readonly focusOffset: number;
}

/** Element and leaf HTML rendering callbacks shared by DOM and static renderers. */
export interface HtmlRenderSpec {
  readonly decorateTextLeaf?: (
    text: TextNode,
    path: Path
  ) => readonly LeafDecorationSpan[];
  readonly element?: (
    element: ElementNode,
    path: Path
  ) => DOMElementSpecHint | null | undefined;
  readonly leaf?: (
    marks: Readonly<Record<string, unknown>>,
    text: TextNode,
    path: Path
  ) => DOMLeafSpecHint;
}

/** Configuration for unified sanitized HTML rendering in DOM or static mode. */
export interface UnifiedRenderOptions {
  readonly domSpec?: HtmlRenderSpec;
  readonly editor?: unknown;
  readonly externalTextFallback?: (element: ElementNode) => string | undefined;
  readonly hasWidgetComponent?: (element: ElementNode) => boolean;
  readonly includeEditorAttrs?: boolean;
  readonly inertRemoteMedia?: boolean;
  readonly isWidgetElement?: (element: ElementNode, path: Path) => boolean;
  readonly kit?: CompiledKit;
  readonly readOnly?: boolean;
  readonly renderWidgetStatic?: (
    element: ElementNode,
    childrenHtml: string
  ) => string | undefined;
  readonly resolveKey?: (node: Descendant) => NodeKey;
  readonly sanitizeCustomHtml?: (html: string) => string;
  readonly schema?: CompiledSchema;
  readonly widgetTypes?: ReadonlySet<string>;
  readonly wrapStringSpan?: boolean;
}

const SIMPLE_LEAF_MARK_KEYS = new Set(LEAF_MARK_TAGS.map(([k]) => k));

function isPlainTextLeaf(leaf: TextNode, allowMarks = false): boolean {
  for (const key in leaf) {
    if (key === 'text' || !Object.hasOwn(leaf, key)) continue;
    const value = leaf[key];
    if (value === undefined || value === false) continue;
    if (!allowMarks || value !== true || !SIMPLE_LEAF_MARK_KEYS.has(key)) {
      return false;
    }
  }
  return true;
}

const nodeKeyAttribute = (key?: string) =>
  key === undefined ? '' : ` data-editor-node-key="${escapeHtmlAttr(key)}"`;

const isDecorSemanticAttr = (k: string): boolean =>
  k === 'data-editor-node' ||
  k === 'data-editor-inactive-selection' ||
  k === 'data-authored' ||
  k.startsWith('data-authored-') ||
  k.startsWith('data-editor-authored-');

const isCommentDecorAttr = (k: string): boolean =>
  k === 'data-comment' ||
  k === 'data-comment-id' ||
  k === 'data-comment-ids' ||
  k === 'data-comment-active';

const AUTHORED_LIST_ATTRS = words(
  'data-editor-authored-kind data-editor-authored-groups data-editor-authored-author data-editor-authored-change data-authored-changes'
);

function renderDecoratedRawText(
  rawText: string,
  spans: readonly LeafDecorationSpan[],
  commentIds: Set<string>
): string {
  const len = rawText.length;
  const cuts = new Set<number>([0, len]);
  const valid: Array<{
    start: number;
    end: number;
    order: number;
    span: LeafDecorationSpan;
  }> = [];
  for (const s of spans) {
    const start = Math.max(0, Math.min(len, s.anchorOffset, s.focusOffset));
    const end = Math.max(
      0,
      Math.min(len, Math.max(s.anchorOffset, s.focusOffset))
    );
    if (end <= start) continue;
    const ids = s.attrs?.['data-comment-id'];
    if (isString(ids)) {
      for (const id of ids.split(/\s+/)) if (id) commentIds.add(id);
    }
    cuts.add(start);
    cuts.add(end);
    valid.push({ start, end, order: valid.length, span: s });
  }
  if (!valid.length) return escapeHtmlText(rawText);
  const points = [...cuts].sort((a, b) => a - b);
  valid.sort((a, b) => a.start - b.start);
  let active: typeof valid = [];
  let startCursor = 0;
  let out = '';
  for (let i = 0; i < points.length - 1; i += 1) {
    const start = points[i];
    const end = points[i + 1];
    if (end <= start) continue;

    active = active.filter((item) => item.end > start);
    const count = active.length;
    while (startCursor < valid.length && valid[startCursor].start <= start) {
      const item = valid[startCursor];
      startCursor += 1;
      if (item.end >= end) active.push(item);
    }
    if (active.length > count && active.length > 1) {
      active.sort((a, b) => a.order - b.order);
    }

    const chunk = escapeHtmlText(rawText.slice(start, end));
    if (active.length === 0) {
      out += chunk;
      continue;
    }
    type Layer = {
      attrs?: Record<string, string>;
      className: string;
      semantic?: Record<string, string>;
      active?: boolean;
    };
    const merged: Layer = { className: '' };
    const comments = new Map<string, Layer>();
    for (const {
      span: { attrs, className },
    } of active) {
      const rawId = attrs?.['data-comment-id'];
      const isComment = isString(rawId) && rawId.length > 0;
      const ids = isComment ? rawId.split(/\s+/).filter(Boolean) : [''];
      const entries = attrs && Object.entries(attrs);
      for (const id of ids) {
        const layer = id ? (comments.get(id) ?? { className: '' }) : merged;
        if (id) {
          comments.set(id, layer);
          const flag = attrs?.['data-comment-active'];
          if (flag === 'true' || flag === '') layer.active = true;
        }
        layer.className = joinCls(layer.className, className);
        if (!entries) continue;
        for (const [k, v] of entries) {
          if (v === undefined || (id && isCommentDecorAttr(k))) continue;
          if (!isCommentDecorAttr(k) && !isDecorSemanticAttr(k)) {
            (layer.attrs ??= {})[k] = v;
            continue;
          }
          if (!isSafeObjectKey(k) || !SAFE_ATTR_NAME_RE.test(k)) continue;
          layer.semantic ??= {};
          const { semantic } = layer;
          if (!id && AUTHORED_LIST_ATTRS.has(k) && semantic[k]) {
            const tokens = semantic[k].split(' ');
            for (const token of v.split(' ')) {
              if (token && !tokens.includes(token)) tokens.push(token);
            }
            semantic[k] = tokens.join(' ');
          } else semantic[k] = v;
        }
      }
    }
    let rendered = chunk;
    const wrap = (layer: Layer, id?: string) => {
      const semantic = {
        ...(id ? { 'data-comment': 'true', 'data-comment-id': id } : {}),
        'data-editor-decoration': 'true',
        ...(layer.active ? { 'data-comment-active': 'true' } : {}),
        ...layer.semantic,
      };
      rendered = `<span${serializeAttrs(layer.attrs, layer.className || undefined, undefined, semantic)}>${rendered}</span>`;
    };
    if (merged.attrs || merged.className || merged.semantic) wrap(merged);
    for (const [id, layer] of [...comments].reverse()) wrap(layer, id);
    out += rendered;
  }
  return out;
}

const getAuthoredMarkTime = (rec: Record<string, unknown>): number =>
  isNumber(rec.at) ? rec.at : isNumber(rec.createdAt) ? rec.createdAt : 0;

const firstString = (...values: unknown[]): string =>
  values.find((v) => isString(v)) ?? '';

function assignAuthoredAttrs(
  target: Record<string, string>,
  rawAuthored: unknown,
  markTextNode = false
): boolean {
  const entries = Array.isArray(rawAuthored) ? rawAuthored : [rawAuthored];
  const change = new Set<string>();
  const kind = new Set<string>();
  const groups = new Set<string>();
  const author = new Set<string>();
  let youngest: { time: number; id: string; group: string } | undefined;
  for (const item of entries) {
    if (!item || typeof item !== 'object' || item.kind === 'held') continue;
    const rec = item as Record<string, unknown>;
    const id = firstString(rec.change, rec.id);
    const group = firstString(rec.groupId, rec.id, rec.change);
    const time = getAuthoredMarkTime(rec);
    if (
      !youngest ||
      time > youngest.time ||
      (time === youngest.time && id > youngest.id)
    ) {
      youngest = { time, id, group };
    }
    change.add(firstString(rec.id, rec.change));
    kind.add(firstString(rec.kind, rec.type));
    groups.add(group);
    author.add(firstString(rec.authorId, rec.author));
  }
  change.delete('');
  kind.delete('');
  if (!change.size && !kind.size) return false;
  if (markTextNode) target['data-editor-node'] = 'text';
  if (youngest?.group) {
    groups.delete(youngest.group);
  }
  for (const [key, values] of Object.entries({
    change,
    kind,
    groups,
    author,
  })) {
    const list = [...values].filter(Boolean);
    if (key === 'groups' && youngest?.group) list.unshift(youngest.group);
    if (list.length) target[`data-editor-authored-${key}`] = list.join(' ');
  }
  return true;
}

/** Visit the props that installed plugins contribute to a rendered element or text leaf. */
export function forEachInjectProp(
  kit: CompiledKit,
  node: Descendant,
  path: Path,
  isEl: boolean,
  readOnly: boolean | undefined,
  editor: unknown,
  getBaseProps: () => Record<string, unknown>,
  onEntry: (k: string, v: unknown) => void
): void {
  for (const entry of kit.injects) {
    if (readOnly && editOnly(kit.pluginsByKey.get(entry.pluginKey), 'inject')) {
      continue;
    }
    if (isEl ? entry.inject.isLeaf === true : entry.inject.isElement === true) {
      continue;
    }
    const targetPlugins =
      entry.targetPlugins ??
      (entry.inject.targetPlugins as readonly string[] | undefined);
    if (
      Array.isArray(targetPlugins) &&
      targetPlugins.length > 0 &&
      (!isEl || !targetPlugins.includes((node as ElementNode).type))
    ) {
      continue;
    }
    const cfg = entry.inject.nodeProps as
      | ((ctx: Record<string, unknown>) => unknown)
      | {
          readonly nodeKey?: string;
          readonly styleKey?: string;
          readonly query?: (ctx: Record<string, unknown>) => boolean;
          readonly transformProps?: (ctx: Record<string, unknown>) => unknown;
        }
      | undefined;
    if (!cfg) continue;
    const isObj = typeof cfg === 'object';
    const nodeKey = isObj && isString(cfg.nodeKey) ? cfg.nodeKey : undefined;
    const nodeValue =
      nodeKey !== undefined
        ? (node as Record<string, unknown>)[nodeKey]
        : undefined;
    if (nodeKey !== undefined && nodeValue === undefined) continue;
    const baseProps = getBaseProps();
    const injectCtx: Record<string, unknown> = {
      ...(editor !== undefined ? { editor } : {}),
      ...(isEl ? { element: node } : { leaf: node, text: node }),
      node,
      nodeProps: {
        ...baseProps,
        ...(isEl ? { element: node } : { leaf: node, text: node }),
        node,
        path,
      },
      nodeValue,
      ...(entry.options ? { options: entry.options } : {}),
      path,
      props: baseProps,
    };
    if (
      isObj &&
      typeof cfg.query === 'function' &&
      !runSafe(() => cfg.query?.(injectCtx))
    ) {
      continue;
    }
    if (isObj && cfg.styleKey && nodeValue != null && !cfg.transformProps) {
      onEntry('style', { [cfg.styleKey]: nodeValue });
    }
    const fn = typeof cfg === 'function' ? cfg : cfg.transformProps;
    const extra =
      typeof fn === 'function' ? runSafe(() => fn(injectCtx)) : null;
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) continue;
    for (const [k, v] of Object.entries(extra as Record<string, unknown>)) {
      if (
        v == null ||
        (v === false && k !== 'contentEditable' && k !== 'spellCheck') ||
        !isSafeObjectKey(k) ||
        !isSafeObjectKey(k.toLowerCase())
      ) {
        continue;
      }
      if (/^data-editor-(selected|selection-mode)$/i.test(k)) {
        throw new Error(`${k} is reserved by the editor`);
      }
      onEntry(k, v === false ? 'false' : v);
    }
  }
}

/** Renders a text leaf with marks and semantic spans into sanitized HTML. */
export function renderLeafToHtml(
  leaf: TextNode,
  path: Path,
  options: {
    readonly domSpec?: HtmlRenderSpec;
    readonly editor?: unknown;
    readonly emitEmptyBr?: boolean;
    readonly emitEmptyZeroWidth?: boolean;
    readonly forceLeafSpan?: boolean;
    readonly includeEditorAttrs?: boolean;
    readonly inertRemoteMedia?: boolean;
    readonly kit?: CompiledKit;
    readonly nodeKey?: string;
    readonly readOnly?: boolean;
    readonly wrapStringSpan?: boolean;
  } = {}
): string {
  const rawText = leaf.text;
  const { kit, domSpec, includeEditorAttrs, wrapStringSpan } = options;
  const emptyEditor = !rawText.length && includeEditorAttrs === true;
  const emitEmptyZw = emptyEditor && options.emitEmptyZeroWidth === true;
  const emitEmptyBlockBr =
    emptyEditor && !emitEmptyZw && options.emitEmptyBr === true;
  let nodeKeyAttr = nodeKeyAttribute(options.nodeKey);
  const decoratedSpans = rawText.length
    ? domSpec?.decorateTextLeaf?.(leaf, path)
    : undefined;
  const hasDecoratedSpans = !!decoratedSpans?.length;
  const decoratedCommentIds = new Set<string>();
  const hasCustomLeafFn = !!(domSpec?.leaf || kit?.domLeafSpecs.length);
  const wrapDomStringSpan =
    (hasCustomLeafFn || wrapStringSpan === true) &&
    rawText.length > 0 &&
    !hasDecoratedSpans;
  let inner =
    rawText.length === 0
      ? emitEmptyZw
        ? '<span data-editor-zero-width="z" data-editor-length="0">\uFEFF</span>'
        : emitEmptyBlockBr
          ? '<span data-editor-zero-width="n" data-editor-length="0"><br></span>'
          : options.emitEmptyBr
            ? '<br data-editor-br="true">'
            : ''
      : hasDecoratedSpans
        ? renderDecoratedRawText(rawText, decoratedSpans, decoratedCommentIds)
        : escapeHtmlText(rawText);

  const hasOtherKey = !isPlainTextLeaf(leaf);
  const plain = !hasOtherKey && !hasCustomLeafFn;
  if (plain && !kit?.injects.length) {
    if (
      emitEmptyZw ||
      emitEmptyBlockBr ||
      (includeEditorAttrs && hasDecoratedSpans)
    ) {
      return `<span data-editor-node="text"${nodeKeyAttr}>${inner}</span>`;
    }
    if (wrapStringSpan === true && rawText.length > 0) {
      return `<span data-editor-node="text"${nodeKeyAttr} data-editor-string="true">${inner}</span>`;
    }
    return options.forceLeafSpan && includeEditorAttrs && rawText
      ? `<span data-editor-leaf="true">${inner}</span>`
      : inner;
  }

  // Lane 2: DOM-owned semantic attribute spans (multi-id comments, suggestions, marks)
  let semanticAttrs: Record<string, string> | undefined;
  if (hasOtherKey) {
    const idGroups: Record<'comment' | 'suggestion', string[]> = {
      comment: [],
      suggestion: [],
    };
    for (const key in leaf) {
      if (key === 'text' || !Object.hasOwn(leaf, key)) continue;
      const val = leaf[key];
      if (!val) continue;
      for (const kind of ['comment', 'suggestion'] as const) {
        if (key === kind && val === true) {
          if (kind === 'comment' && decoratedCommentIds.size > 0) continue;
          (semanticAttrs ??= {})[`data-${kind}`] = 'true';
        } else if (
          key.startsWith(`${kind}_`) &&
          (kind === 'suggestion' || val === true)
        ) {
          const id = key.slice(kind.length + 1).trim();
          if (id && !/\s/.test(id)) {
            if (kind === 'comment' && decoratedCommentIds.has(id)) continue;
            idGroups[kind].push(id);
          }
        }
      }
      if (key === 'authored' && val) {
        const nextSem = semanticAttrs ?? {};
        if (assignAuthoredAttrs(nextSem, val, true)) {
          semanticAttrs = nextSem;
        }
      }
    }
    for (const kind of ['comment', 'suggestion'] as const) {
      const ids = idGroups[kind];
      if (ids.length === 0) continue;
      semanticAttrs ??= {};
      semanticAttrs[`data-${kind}`] = 'true';
      semanticAttrs[`data-${kind}-id`] = ids[0];
      if (ids.length > 1) semanticAttrs[`data-${kind}-ids`] = ids.join(' ');
    }
  }

  const attrOpts = options.inertRemoteMedia ? INERT_ATTR_OPTS : undefined;
  let style: Record<string, string | number | undefined> | undefined;
  for (const key of ['color', 'backgroundColor']) {
    const value = leaf[key];
    if (isString(value)) (style ??= {})[key] = value;
  }

  let customAttrs: Record<string, string | undefined> | undefined;
  let customClass = '';
  const emittedCustomTags = new Map<string, number>();
  const customTagSpecs: Array<{
    attrs: string;
    readonly tag: string;
  }> = [];
  let textHost: DOMLeafSpecHint | undefined;
  let customPlacement: 'custom-text' | 'custom-leaf' | undefined;
  const leafSpecFns = kit?.domLeafSpecs ?? [];
  const override = domSpec?.leaf;
  const specs: ReadonlyArray<
    (
      marks: TextNode,
      text: TextNode,
      path: Path,
      readOnly?: boolean
    ) => DOMLeafSpecHint
  > = override
    ? [override, ...leafSpecFns.filter((f) => f !== override)]
    : leafSpecFns;
  for (const fn of specs) {
    const spec = fn(leaf, leaf, path, options.readOnly) as DOMLeafSpecHint & {
      textHost?: DOMLeafSpecHint;
      textKey?: string;
      placement?: typeof customPlacement;
    };
    textHost ??= spec.textHost;
    if (spec.placement === 'custom-text' || spec.placement === 'custom-leaf') {
      customPlacement ??= spec.placement;
    }
    if (!nodeKeyAttr && spec.textKey) {
      nodeKeyAttr = nodeKeyAttribute(String(spec.textKey));
    }
    if (spec.tags) {
      const firstIndex = customTagSpecs.length;
      for (const t of spec.tags) {
        const safe = sanitizeTag(isString(t) ? t : t.tag, 'span');
        if (VOID_TAGS.has(safe)) continue;
        const attrs = isString(t)
          ? ''
          : serializeSpecAttrs(t, undefined, attrOpts);
        const previous = emittedCustomTags.get(safe);
        if (previous === undefined) {
          emittedCustomTags.set(safe, customTagSpecs.length);
        } else if (previous < firstIndex) {
          if (attrs && !customTagSpecs[previous].attrs) {
            customTagSpecs[previous] = { attrs, tag: safe };
          }
          continue;
        }
        customTagSpecs.push({ attrs, tag: safe });
      }
    }
    if (spec.attrs) {
      for (const [k, v] of Object.entries(spec.attrs)) {
        if (v === undefined) continue;
        const lower = k.toLowerCase();
        if (decoratedCommentIds.size > 0 && isCommentDecorAttr(lower)) {
          continue;
        }
        if (lower.startsWith('data-editor-authored-')) {
          semanticAttrs ??= {};
          semanticAttrs[k] = v;
          if (!semanticAttrs['data-editor-node']) {
            semanticAttrs['data-editor-node'] = 'text';
          }
        } else {
          customAttrs ??= {};
          customAttrs[k] = v;
        }
      }
    }
    customClass = joinCls(customClass, spec.className);
    if (spec.style) style = Object.assign(style ?? {}, spec.style);
  }

  if (kit?.injects.length) {
    let injectedLeafAuthored: Record<string, string> | undefined;
    const injected = injectProps(
      { attrs: customAttrs, className: customClass, style },
      leaf,
      path,
      kit,
      options.editor,
      options.readOnly,
      (k, v) => {
        if (typeof v === 'function') {
          customPlacement ??= 'custom-leaf';
          return true;
        }
        const lower = k.toLowerCase();
        if (lower.startsWith('data-editor-authored-')) {
          (injectedLeafAuthored ??= {})[k] = String(v);
        } else if (/^data-(?:comment|authored|suggestion)(?:-|$)/.test(lower)) {
          let value = String(v);
          if (decoratedCommentIds.size && /^data-comment(?:-|$)/.test(lower)) {
            if (lower !== 'data-comment-id' && lower !== 'data-comment-ids') {
              return true;
            }
            value = value
              .split(/\s+/)
              .filter((id) => id && !decoratedCommentIds.has(id))
              .join(' ');
            if (!value) return true;
          }
          (semanticAttrs ??= {})[k] = value;
        } else return false;
        return true;
      }
    );
    customAttrs = injected.attrs ?? customAttrs;
    customClass = injected.className ?? '';
    style = injected.style ?? style;
    if (injectedLeafAuthored) {
      semanticAttrs ??= {};
      for (const ak of [
        'data-editor-authored-change',
        'data-editor-authored-kind',
        'data-editor-authored-groups',
        'data-editor-authored-author',
        'data-editor-authored-color',
      ]) {
        delete semanticAttrs[ak];
      }
      Object.assign(semanticAttrs, injectedLeafAuthored);
      if (!semanticAttrs['data-editor-node']) {
        semanticAttrs['data-editor-node'] = 'text';
      }
    }
  }

  if (hasOtherKey) {
    for (let i = LEAF_MARK_TAGS.length - 1; i >= 0; i--) {
      const [key, tag] = LEAF_MARK_TAGS[i];
      if (leaf[key] && !emittedCustomTags.has(tag)) {
        customTagSpecs.unshift({
          tag,
          attrs:
            tag === 'code' && includeEditorAttrs ? ' class="editor-code"' : '',
        });
      }
    }
  }
  const managedHost =
    includeEditorAttrs &&
    (textHost || customPlacement || (hasCustomLeafFn && wrapStringSpan));
  const needsHost =
    emitEmptyZw ||
    emitEmptyBlockBr ||
    (includeEditorAttrs && wrapDomStringSpan);
  let hostAuthored: Record<string, string> | undefined;
  if ((managedHost || needsHost) && semanticAttrs) {
    delete semanticAttrs['data-editor-node'];
    if (!customPlacement && semanticAttrs['data-editor-authored-change']) {
      hostAuthored = {};
      for (const key of Object.keys(semanticAttrs)) {
        if (!key.startsWith('data-editor-authored-')) continue;
        hostAuthored[key] = semanticAttrs[key];
        delete semanticAttrs[key];
      }
    }
  }
  const hasDefinedProp = (
    obj: Record<string, unknown> | undefined
  ): boolean => {
    if (!obj) return false;
    for (const key in obj) {
      if (Object.hasOwn(obj, key) && obj[key] !== undefined) return true;
    }
    return false;
  };
  const hasTextHostProps = Boolean(
    textHost &&
    (textHost.className ||
      hasDefinedProp(textHost.attrs) ||
      hasDefinedProp(textHost.style))
  );
  if (
    includeEditorAttrs &&
    wrapDomStringSpan &&
    !hasDecoratedSpans &&
    !customPlacement &&
    !hasTextHostProps &&
    !hostAuthored &&
    !semanticAttrs &&
    !hasDefinedProp(style) &&
    !hasDefinedProp(customAttrs) &&
    !customClass &&
    customTagSpecs.length === 0
  ) {
    const syncAttr = managedHost ? ' data-editor-dom-sync="true"' : '';
    const leafAttr = hasCustomLeafFn ? ' data-editor-leaf="true"' : '';
    return `<span data-editor-node="text"${nodeKeyAttr}${syncAttr}${leafAttr} data-editor-string="true">${inner}</span>`;
  }
  if (wrapDomStringSpan) {
    const first = customTagSpecs[0];
    if (first && ['code', 'sub', 'sup', 'mark', 'kbd'].includes(first.tag)) {
      if (!first.attrs.includes('data-editor-string=')) {
        first.attrs += ' data-editor-string="true"';
      }
    } else inner = `<span data-editor-string="true">${inner}</span>`;
  }
  const leafSpan =
    semanticAttrs ||
    style !== undefined ||
    customAttrs ||
    customClass ||
    (hasCustomLeafFn && wrapDomStringSpan) ||
    (includeEditorAttrs && hasDecoratedSpans);
  // A native mark can own the text identity itself. Android may remove
  // that whole element during an uncancelable delete.
  const markHost =
    needsHost && !managedHost && !leafSpan && customTagSpecs.at(-1);
  if (markHost) markHost.attrs += ` data-editor-node="text"${nodeKeyAttr}`;
  for (const { attrs, tag } of customTagSpecs) {
    inner = `<${tag}${attrs}>${inner}</${tag}>`;
  }
  if (leafSpan) {
    inner = `<span${serializeAttrs(
      customAttrs,
      customClass || undefined,
      style,
      {
        ...(includeEditorAttrs ? { 'data-editor-leaf': 'true' } : {}),
        ...(includeEditorAttrs && hasDecoratedSpans && !managedHost
          ? { 'data-editor-node': 'text' }
          : {}),
        ...semanticAttrs,
      },
      attrOpts
    )}>${inner}</span>`;
  } else if (plain && options.forceLeafSpan && includeEditorAttrs && rawText) {
    return `<span data-editor-leaf="true">${inner}</span>`;
  }

  const hostAttrs =
    textHost || hostAuthored
      ? serializeSpecAttrs(textHost ?? {}, hostAuthored, attrOpts)
      : '';
  if (managedHost) {
    const sync = customPlacement
      ? `data-editor-dom-sync-reason="${customPlacement}"`
      : 'data-editor-dom-sync="true"';
    return `<span data-editor-node="text"${nodeKeyAttr} ${sync}${hostAttrs}>${inner}</span>`;
  }
  if (needsHost && !markHost) {
    return `<span data-editor-node="text"${nodeKeyAttr}${hostAttrs}>${inner}</span>`;
  }

  return inner;
}

const runSafe = <T>(fn: () => T): T | undefined => {
  try {
    return fn();
  } catch {
    return undefined;
  }
};

function injectProps(
  spec: DOMLeafSpecHint,
  node: Descendant,
  path: Path,
  kit: CompiledKit,
  editor: unknown,
  readOnly: boolean | undefined,
  leafAttr?: (key: string, value: unknown) => boolean
) {
  let attrs: Record<string, string | undefined> | undefined;
  let { className } = spec;
  let style: Record<string, string | number | undefined> | undefined;
  let modified = false;

  const mergeClass = (prev: string | undefined, next: string): string => {
    if (leafAttr) return joinCls(prev ?? '', next);
    if (!prev) return next;
    if (next === prev || next.startsWith(`${prev} `)) return next;
    if (prev.includes(next)) return prev;
    return `${prev} ${next}`;
  };

  forEachInjectProp(
    kit,
    node,
    path,
    !leafAttr,
    readOnly,
    editor,
    () => ({
      ...spec.attrs,
      ...attrs,
      ...(className ? { className } : {}),
      ...(spec.style || style ? { style: { ...spec.style, ...style } } : {}),
    }),
    (k, v) => {
      if (leafAttr && typeof v === 'function') {
        leafAttr(k, v);
        return;
      }
      if (k === 'className' || k === 'class') {
        if (isString(v) && v) {
          className = mergeClass(className, v);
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
          } else {
            injectedAnchors.delete(attrs);
          }
        }
        modified = true;
      }
    }
  );

  return { attrs, className, style, modified };
}

/** Applies kit.injects `nodeProps.transformProps` to a DOMElementSpecHint safely. */
export function applyKitInjectsToSpec(
  spec: DOMElementSpecHint,
  el: ElementNode,
  path: Path,
  kit?: CompiledKit,
  editor?: unknown,
  readOnly?: boolean
): DOMElementSpecHint {
  const wrapChildrenSlots = kit?.slots.get('wrapNodeChildren');
  if (!kit || (kit.injects.length === 0 && !wrapChildrenSlots?.length)) {
    return spec;
  }
  const injected = injectProps(spec, el, path, kit, editor, readOnly);
  const { attrs, className, style } = injected;
  let { modified } = injected;
  let wrappers = spec.wrappers ? [...spec.wrappers] : undefined;

  if (
    wrapChildrenSlots &&
    wrapChildrenSlots.length > 0 &&
    editor !== undefined
  ) {
    for (const slotEntry of [...wrapChildrenSlots].reverse()) {
      if (
        readOnly &&
        editOnly(kit.pluginsByKey.get(slotEntry.pluginKey), 'slots')
      ) {
        continue;
      }
      const comp = slotEntry.component as
        | {
            readonly domSpec?: (ctx: {
              readonly editor: unknown;
              readonly element: ElementNode;
              readonly path: Path;
            }) => unknown;
          }
        | undefined;
      if (typeof comp?.domSpec !== 'function') continue;
      const res = runSafe(() => comp.domSpec?.({ editor, element: el, path }));
      if (Array.isArray(res) && res.length > 0) {
        wrappers ??= [];
        for (const w of res) {
          if (
            w &&
            typeof w === 'object' &&
            typeof (w as { tag?: unknown }).tag === 'string'
          ) {
            wrappers.push(
              w as NonNullable<DOMElementSpecHint['wrappers']>[number]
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
        ...(attrs !== undefined ? { attrs } : {}),
        ...(className !== undefined ? { className } : {}),
        ...(style !== undefined ? { style } : {}),
        ...(wrappers !== undefined ? { wrappers } : {}),
      }
    : spec;
}

const sanitizeCustom = (html: string, opts: UnifiedRenderOptions): string =>
  opts.sanitizeCustomHtml
    ? opts.sanitizeCustomHtml(html)
    : escapeHtmlText(html);

function renderChildrenHtml(
  kids: readonly Descendant[],
  path: Path,
  options: UnifiedRenderOptions,
  childInsideInline: boolean,
  needsChildPaths: boolean,
  childInsideInlineElement: boolean
): string {
  const len = kids.length;
  const soleChild = len === 1;
  const hasInlineSiblings = len > 1;
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += renderNodeToHtml(
      kids[i],
      needsChildPaths ? [...path, i] : path,
      options,
      childInsideInline,
      soleChild,
      i > 0 && isTextNode(kids[i - 1]),
      hasInlineSiblings,
      childInsideInlineElement
    );
  }
  return out;
}

/** Allowed block text-alignment attribute values. */
export const VALID_ALIGNS =
  /*#__PURE__*/
  words('left center right justify');

const resolveRenderNodeKey = (
  node: Descendant,
  options: UnifiedRenderOptions
): string | undefined => {
  const k =
    options.resolveKey?.(node) ??
    (
      options.editor as
        | {
            readonly read?: {
              readonly key?: (n: Descendant) => NodeKey | null;
            };
          }
        | undefined
    )?.read?.key?.(node);
  return k !== undefined && k !== null ? String(k) : undefined;
};

const paragraphClass = (name?: string) =>
  name?.split(/\s+/).includes('editor-paragraph')
    ? name
    : joinCls('editor-paragraph', name);

/** Renders a document node subtree into sanitized HTML for DOM or static output. */
export function renderNodeToHtml(
  node: Descendant,
  path: Path,
  options: UnifiedRenderOptions = {},
  insideInline = false,
  isSoleChild = false,
  forceLeafSpan = false,
  hasInlineSiblings = false,
  insideInlineElement = insideInline
): string {
  const includeEditorAttrs = options.includeEditorAttrs === true;
  if (isTextNode(node)) {
    const emitEmptyZeroWidth =
      includeEditorAttrs &&
      (hasInlineSiblings || insideInlineElement) &&
      node.text.length === 0;
    const emitEmptyBr =
      includeEditorAttrs && isSoleChild && !insideInlineElement;
    const resolvedLeafKey =
      emitEmptyZeroWidth ||
      (emitEmptyBr && node.text.length === 0) ||
      (options.wrapStringSpan === true && node.text.length > 0)
        ? resolveRenderNodeKey(node, options)
        : undefined;
    return renderLeafToHtml(node, path, {
      domSpec: options.domSpec,
      editor: options.editor,
      readOnly: options.readOnly,
      inertRemoteMedia: options.inertRemoteMedia,
      kit: options.kit,
      emitEmptyBr,
      emitEmptyZeroWidth,
      forceLeafSpan,
      includeEditorAttrs,
      nodeKey: resolvedLeafKey,
      wrapStringSpan: !!options.wrapStringSpan,
    });
  }

  const el = node;
  if (!includeEditorAttrs) {
    const externalFallback = options.externalTextFallback?.(el);
    if (externalFallback !== undefined) {
      return `<pre data-external-text="true">${escapeHtmlText(externalFallback)}</pre>`;
    }
  }

  const { kit, domSpec } = options;
  const schema = options.schema ?? kit?.schema;
  const overrideElementFn = domSpec?.element;
  const kitElementFn =
    options.readOnly && editOnly(kit?.pluginsByKey.get(el.type), 'render')
      ? undefined
      : kit?.domElementSpecs.get(el.type);
  const customElementFn = overrideElementFn ?? kitElementFn;
  const isWidgetByType = options.widgetTypes?.has(el.type);
  const hasKitInjects = Boolean(kit?.injects.length);
  const hasLeafHooks =
    hasKitInjects ||
    domSpec?.leaf ||
    domSpec?.decorateTextLeaf ||
    kit?.domLeafSpecs.length;
  const needsChildPaths = Boolean(
    overrideElementFn ||
    hasLeafHooks ||
    (isWidgetByType === undefined && options.isWidgetElement) ||
    kit?.domElementSpecs.size
  );

  let evaluatedKitSpec: DOMElementSpecHint | undefined;
  if (!overrideElementFn && kitElementFn) {
    evaluatedKitSpec = kitElementFn(el, path);
  }
  const fastTag =
    SIMPLE_BLOCK_TAGS[el.type] ??
    (evaluatedKitSpec && SIMPLE_FAST_SPEC_TAGS.has(evaluatedKitSpec.tag)
      ? evaluatedKitSpec.tag
      : undefined);
  const paragraph = el.type === 'paragraph' || el.type === 'p';
  let isTrivialKitSpec = !overrideElementFn;
  let kitClass = '';
  if (evaluatedKitSpec) {
    isTrivialKitSpec = evaluatedKitSpec.tag === fastTag;
    if (isTrivialKitSpec) {
      for (const key in evaluatedKitSpec) {
        if (!Object.hasOwn(evaluatedKitSpec, key)) continue;
        const value = evaluatedKitSpec[key as keyof DOMElementSpecHint];
        if (!value || key === 'tag') continue;
        if (key === 'className' && isString(value)) kitClass = value;
        else {
          isTrivialKitSpec = false;
          break;
        }
      }
    }
  }

  const nodeKeyStr = includeEditorAttrs
    ? resolveRenderNodeKey(el, options)
    : undefined;

  // Fast path: simple block element with plain or standard-marked text leaves
  if (
    includeEditorAttrs &&
    !insideInline &&
    !schema?.isInline(el.type) &&
    fastTag &&
    isTrivialKitSpec &&
    !hasLeafHooks &&
    !kit?.slots.get('wrapNodeChildren')?.length &&
    el.align === undefined &&
    el.indent === undefined &&
    !el.authored &&
    (isWidgetByType === undefined
      ? !options.isWidgetElement
      : !isWidgetByType) &&
    !schema?.isVoid(el.type) &&
    el.children.length > 0
  ) {
    const kids = el.children;
    const kidLen = kids.length;
    const first = kids[0];
    const empty =
      kidLen === 1 &&
      isTextNode(first) &&
      !first.text.length &&
      isPlainTextLeaf(first);
    if (
      empty ||
      kids.every(
        (kid) =>
          isTextNode(kid) && kid.text.length && isPlainTextLeaf(kid, true)
      )
    ) {
      let inner = '';
      if (empty) {
        inner = renderLeafToHtml(first, path, {
          includeEditorAttrs,
          emitEmptyBr: true,
          nodeKey: resolveRenderNodeKey(first, options),
        });
      } else {
        let prevWasPlain = false;
        for (const leaf of kids as readonly TextNode[]) {
          const rawSeg = escapeHtmlText(leaf.text);
          let seg = rawSeg;
          for (const [key, tag] of LEAF_MARK_TAGS) {
            if (leaf[key]) seg = `<${tag}>${seg}</${tag}>`;
          }
          if (seg === rawSeg && prevWasPlain) {
            seg = `<span data-editor-leaf="true">${seg}</span>`;
          }
          prevWasPlain = seg === rawSeg;
          inner += seg;
        }
      }
      const fastClassName = paragraph
        ? paragraphClass(kitClass)
        : evaluatedKitSpec
          ? kitClass
          : /^(?:heading|h[1-6])$/.test(el.type)
            ? 'editor-heading'
            : '';
      const classAttr = fastClassName
        ? ` class="${escapeHtmlAttr(fastClassName)}"`
        : '';
      return `<${fastTag}${classAttr} data-editor-node="element"${nodeKeyAttribute(nodeKeyStr)} data-node-type="${el.type}">${inner}</${fastTag}>`;
    }
  }

  const baseSpec =
    evaluatedKitSpec ??
    customElementFn?.(el, path) ??
    defaultElementSpec(el, { includeEditorAttrs, insideInline, schema });
  const injectedSpec = hasKitInjects
    ? applyKitInjectsToSpec(
        baseSpec,
        el,
        path,
        kit,
        options.editor,
        options.readOnly
      )
    : baseSpec;
  const spec =
    includeEditorAttrs && paragraph
      ? { ...injectedSpec, className: paragraphClass(injectedSpec.className) }
      : injectedSpec;

  const fallbackTag =
    insideInline || schema?.isInline(el.type) ? 'span' : 'div';
  const tag = sanitizeTag(spec.tag, fallbackTag);
  const inline =
    INLINE_CONTENT_TAGS.has(tag) || schema?.isInline(el.type) === true;
  const childInsideInline =
    insideInline || BLOCK_PHRASING_TAGS.has(tag) || inline;
  const childInsideInlineElement = insideInlineElement || inline;
  const isWidget =
    includeEditorAttrs &&
    (spec.widget === true ||
      (isWidgetByType ?? options.isWidgetElement?.(el, path) === true));
  const isVoid = spec.void === true || schema?.isVoid(el.type) === true;

  const childrenHtml =
    isWidget &&
    !isVoid &&
    !hasLeafHooks &&
    el.children.length === 1 &&
    isTextNode(el.children[0]) &&
    el.children[0].text.length > 0 &&
    isPlainTextLeaf(el.children[0])
      ? escapeHtmlText(el.children[0].text)
      : renderChildrenHtml(
          el.children,
          path,
          options,
          childInsideInline,
          needsChildPaths,
          childInsideInlineElement
        );

  if (!includeEditorAttrs) {
    const customStatic = kit?.renderStaticByType.get(el.type);
    if (customStatic) {
      const rendered = customStatic.render(
        el,
        childrenHtml,
        customStatic.options
      );
      if (isString(rendered)) {
        return sanitizeCustom(rendered, options);
      }
    }
  }

  const attrOpts = options.inertRemoteMedia ? INERT_ATTR_OPTS : undefined;

  const injectedAuthoredElAttrs: Record<string, string> = {};
  const injectedExtraElAttrs: Record<string, string> = {};
  if (spec.attrs) {
    for (const [k, v] of Object.entries(spec.attrs)) {
      if (v === undefined) continue;
      const lower = k.toLowerCase();
      if (lower.startsWith('data-editor-authored-')) {
        injectedAuthoredElAttrs[k] = v;
      } else if (
        includeEditorAttrs &&
        lower.startsWith('data-editor-') &&
        lower !== 'data-editor-value' &&
        !CORE_INTERNAL_EDITOR_ATTRS.has(lower) &&
        SAFE_ATTR_NAME_RE.test(k)
      ) {
        injectedExtraElAttrs[k] = v;
      }
    }
  }
  if (
    includeEditorAttrs &&
    el.authored &&
    !Object.keys(injectedAuthoredElAttrs).length
  ) {
    assignAuthoredAttrs(injectedAuthoredElAttrs, el.authored);
  }
  const hasOwnWidgetComp =
    isWidget && (!options.hasWidgetComponent || options.hasWidgetComponent(el));
  const protectedAttrs: Record<string, string | undefined> = includeEditorAttrs
    ? {
        [hasOwnWidgetComp ? 'data-editor-widget' : 'data-editor-node']:
          'element',
        'data-editor-node-key': nodeKeyStr,
        'data-node-type': el.type,
        ...injectedAuthoredElAttrs,
        ...injectedExtraElAttrs,
        id: spec.attrs && injectedAnchors.get(spec.attrs),
        'data-align':
          isString(el.align) && VALID_ALIGNS.has(el.align)
            ? el.align
            : undefined,
        'data-foreign-surface': spec.foreignSurface || undefined,
        ...(isVoid
          ? { contenteditable: 'false', 'data-editor-void': 'true' }
          : {}),
        'data-widget-key': isWidget ? nodeKeyStr : undefined,
      }
    : injectedAuthoredElAttrs;

  if (spec.attrs?.contentEditable === 'false') {
    protectedAttrs.contenteditable = 'false';
  }

  // Lane 4: Arbitrary-depth NodeKey widget hole (isolated portal container + seamless editable contentDOM)
  if (isWidget) {
    const hasOwnComp = hasOwnWidgetComp;
    const isTablePart = ['tr', 'td', 'th', 'tbody', 'thead', 'tfoot'].includes(
      tag
    );
    const hostTag =
      !isTablePart && (hasOwnComp || VOID_TAGS.has(tag)) ? fallbackTag : tag;
    const attrs = hasOwnComp
      ? serializeAttrs(
          undefined,
          undefined,
          isTablePart ? { display: 'contents' } : undefined,
          protectedAttrs,
          attrOpts
        )
      : serializeSpecAttrs(spec, protectedAttrs, attrOpts);
    // HTML5 foster-parents div/span children out of tr/tbody/thead/tfoot into
    // before the enclosing table, corrupting the parent table's contentDOM slots.
    if (['tr', 'tbody', 'thead', 'tfoot'].includes(hostTag)) {
      return `<${hostTag}${attrs}>${childrenHtml}</${hostTag}>`;
    }
    const useSpanSlot =
      childInsideInline ||
      ['p', 'a', 'span', 'code', 'pre'].includes(hostTag) ||
      /^h[1-6]$/.test(hostTag);
    const slotTag = useSpanSlot ? 'span' : 'div';
    const slotStyle = useSpanSlot ? '' : ' style="display:contents"';
    const hasEditableChildren = !isVoid && el.children.length > 0;
    const contentEditableAttr = options.readOnly
      ? ' contenteditable="false"'
      : '';
    const isTableWidget = tag === 'table' || el.type === 'table';
    const useTableBodySlot =
      isTableWidget &&
      /^\s*<(?:tr|tbody|thead|tfoot|colgroup|caption)(?:[\s>/]|$)/i.test(
        childrenHtml
      );
    const contentHtml = hasEditableChildren
      ? useTableBodySlot
        ? `<table style="display:contents"><tbody data-widget-content="true"${contentEditableAttr} style="display:contents">${childrenHtml}</tbody></table>`
        : `<${slotTag} data-widget-content="true"${contentEditableAttr}${slotStyle}>${childrenHtml}</${slotTag}>`
      : '';
    const rawWidgetStatic = options.renderWidgetStatic?.(el, childrenHtml);
    const widgetStaticHtml =
      rawWidgetStatic !== undefined
        ? sanitizeCustom(rawWidgetStatic, options)
        : '';
    const portalEditableAttr = isVoid ? ' contenteditable="false"' : '';
    const widgetStaticAttr = widgetStaticHtml
      ? ' data-widget-static="true"'
      : '';
    return `<${hostTag}${attrs}><${slotTag} data-widget-portal="true"${widgetStaticAttr}${portalEditableAttr}${slotStyle}>${widgetStaticHtml}</${slotTag}>${contentHtml}</${hostTag}>`;
  }

  const isVoidTag = VOID_TAGS.has(tag);
  if (
    tag === 'img' &&
    !isVoid &&
    el.children.some((child) => !isTextNode(child) || child.text !== '')
  ) {
    const figure = serializeAttrs(
      undefined,
      undefined,
      undefined,
      protectedAttrs,
      attrOpts
    );
    const image = serializeSpecAttrs(spec, {}, attrOpts);
    return `<figure${figure}><img${image}><figcaption>${childrenHtml}</figcaption></figure>`;
  }
  const validWrappers =
    !isVoidTag && Array.isArray(spec.wrappers)
      ? spec.wrappers.filter((w) => !VOID_TAGS.has(sanitizeTag(w.tag, 'div')))
      : [];
  const attrs = serializeSpecAttrs(
    spec,
    validWrappers.length > 0 && includeEditorAttrs
      ? { ...protectedAttrs, 'data-dom-wrappers': 'true' }
      : protectedAttrs,
    attrOpts
  );

  if (isVoidTag) return `<${tag}${attrs}>`;

  let inner = childrenHtml;
  for (let i = validWrappers.length - 1; i >= 0; i -= 1) {
    const w = validWrappers[i];
    const wTag = sanitizeTag(w.tag, 'div');
    const wAttrs = serializeSpecAttrs(
      w,
      i === validWrappers.length - 1 && includeEditorAttrs
        ? { 'data-dom-content': 'true' }
        : undefined,
      attrOpts
    );
    inner = `<${wTag}${wAttrs}>${inner}</${wTag}>`;
  }
  return `<${tag}${attrs}>${inner}</${tag}>`;
}
