import { isSafeObjectKey } from './clone';
import { decodeHtmlEntities } from './html-scan';
import type {
  CompiledKit,
  DOMElementSpecHint,
  DOMLeafSpecHint,
} from './plugins';
import type { CompiledSchema } from './schema';
import type { Descendant, ElementNode, NodeKey, Path, TextNode } from './types';
import { isTextNode } from './types';

export { decodeHtmlEntities };

let foreignSurfaceHtmlEmitCount = 0;

export function getForeignSurfaceHtmlEmitCount(): number {
  return foreignSurfaceHtmlEmitCount;
}

const words = (s: string): Set<string> => new Set(s.split(' '));
const prefixWords = (p: string, suffixes: string): string =>
  suffixes
    .split(' ')
    .map((s) => (s ? `${p}-${s}` : p))
    .join(' ');
const boxProps = (p: string): string =>
  prefixWords(p, ' bottom inline-end inline-start left right top');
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
const LEADING_URL_NOISE_RE = /^[\s\p{Cf}\u180E]+/u;
const UNSAFE_CSS_VALUE_RE =
  /(?:[;{}\\]|\/\*|\*\/|!\s*important\b|(?:^|[^a-zA-Z0-9_-])(?:url|-webkit-image-set|image-set|image|src|cross-fade|attr|var|expression)\s*\(|javascript\s*:|vbscript\s*:|@import|behavior\s*:|-moz-binding)/i;

const SAFE_CSS_PROPERTIES = words(
  [
    'background background-color color direction display height letter-spacing line-height list-style-type max-height max-width min-height min-width opacity vertical-align white-space width word-break',
    prefixWords(
      'border',
      ' bottom collapse color left radius right style top width'
    ),
    prefixWords('font', 'family size style weight'),
    prefixWords('text', 'align decoration indent transform'),
    boxProps('margin'),
    boxProps('padding'),
  ].join(' ')
);

/** Safe allowlisted HTML element tag names. */
export const SAFE_HTML_TAGS = words(
  'a abbr article aside b bdi bdo blockquote br caption cite code col colgroup data dd del details div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p pre q s section small span strong sub summary sup table tbody td tfoot th thead time tr u ul wbr'
);

/** Void HTML element tags that never emit a closing tag. */
export const VOID_TAGS = words('br col hr img wbr');
/** Block HTML tags whose content model is phrasing-only (cannot nest block tags). */
const BLOCK_PHRASING_TAGS = words('p h1 h2 h3 h4 h5 h6');
/** HTML element tags whose direct children render in inline content flow. */
export const INLINE_CONTENT_TAGS = words(
  'a abbr b bdi bdo cite code del em i ins kbd mark q s small span strong sub sup time u'
);

/** Attributes whose values are URLs and must pass URL sanitization. */
export const URL_ATTRS: ReadonlySet<string> = words(
  'action cite formaction href longdesc ping poster src srcdoc srcset usemap xlink:href xml:base'
);

const REMOTE_MEDIA_URL_RE = /^(?:https?:|\/\/|\\\\)/iu;

const BLOCKED_UNTRUSTED_ATTRS = words(
  [
    'background contenteditable data data-dom-content data-dom-wrappers data-foreign-surface data-node-key data-node-type dynsrc id is lowsrc name slot srcdoc xml:base',
    prefixWords('data-comment', ' id ids'),
    prefixWords('data-suggestion', ' id ids'),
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
  lower.startsWith('data-widget-');

const isSafeRasterDataImageUrl = (raw: string): string | null => {
  if (hasAsciiControl(raw, true)) return null;
  const trimmed = raw.trim();
  if (!trimmed || !SAFE_RASTER_DATA_IMAGE_RE.test(trimmed)) return null;
  return trimmed;
};

const hasAsciiControl = (raw: string, includeC1 = false): boolean => {
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw.charCodeAt(i);
    if (c <= 31 || c === 127 || (includeC1 && c > 127 && c <= 159)) return true;
  }
  return false;
};

const urlHead = (s: string): string => {
  const idx = s.search(/[/?#]/);
  return idx === -1 ? s : s.slice(0, idx);
};

const decodeUrlEntities = (raw: string): string => {
  let cur = raw;
  for (let i = 0; i < 4 && cur.includes('&'); i += 1) {
    const next = decodeHtmlEntities(cur);
    if (next === cur) break;
    cur = next;
  }
  return cur;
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

const isSafeUrlCandidate = (raw: string): boolean => {
  const s = raw.replace(LEADING_URL_NOISE_RE, '');
  if (!s || hasAsciiControl(s, true) || /^\\|^\/[/\\]/.test(s)) return false;
  const head = urlHead(s);
  if (URL_INVISIBLE_RE.test(head)) return false;
  const m = URL_SCHEME_RE.exec(s);
  if (m) {
    const scheme = m[1].toLowerCase();
    if (!ALLOWED_URL_SCHEMES.has(scheme)) return false;
    if (scheme === 'http' || scheme === 'https') {
      const rest = s.slice(m[0].length);
      if (!rest.startsWith('//') || rest.length <= 2) return false;
    }
    return true;
  }
  return /^[/?#]/.test(s) || (!head.includes(':') && !/\s/.test(head));
};

const checkUrlTrimmed = (raw: string, rejectAmpHead = false): string | null => {
  if (hasAsciiControl(raw, true)) return null;
  const trimmed = raw.trim();
  const head = urlHead(trimmed);
  return !trimmed ||
    URL_INVISIBLE_RE.test(head) ||
    (rejectAmpHead && head.includes('&')) ||
    !isSafeUrlCandidate(trimmed)
    ? null
    : trimmed;
};

// Explicit URL scheme allowlist: http, https, mailto, tel, or safe relative URLs.
/** Validates a URL against the allowlist (http, https, mailto, tel, or relative). */
export function sanitizeUrl(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = checkUrlTrimmed(raw);
  if (!trimmed) return null;
  if (
    trimmed.includes('&') &&
    !checkUrlTrimmed(decodeUrlEntities(trimmed), true)
  ) {
    return null;
  }
  return trimmed;
}

function splitSrcsetCandidates(
  raw: string
): Array<{ readonly candidate: string; readonly url: string }> {
  const out: Array<{ readonly candidate: string; readonly url: string }> = [];
  const n = raw.length;
  let i = 0;
  const isWs = (c: number) => c === 32 || (c >= 9 && c <= 13 && c !== 11);

  while (i < n) {
    while (i < n && (isWs(raw.charCodeAt(i)) || raw.charCodeAt(i) === 44)) {
      i += 1;
    }
    if (i >= n) break;
    const urlStart = i;
    while (i < n && !isWs(raw.charCodeAt(i))) i += 1;
    let urlEnd = i;
    while (urlEnd > urlStart && raw.charCodeAt(urlEnd - 1) === 44) urlEnd -= 1;
    const url = raw.slice(urlStart, urlEnd);
    let desc = '';
    if (urlEnd === i) {
      const comma = raw.indexOf(',', i);
      desc = raw.slice(i, comma === -1 ? n : comma).trim();
      i = comma === -1 ? n : comma + 1;
    }
    if (url) out.push({ candidate: desc ? `${url} ${desc}` : url, url });
  }
  return out;
}

/** Validates every candidate URL in an HTML srcset attribute. */
export function sanitizeSrcset(raw: string): string | null {
  if (typeof raw !== 'string' || hasAsciiControl(raw)) return null;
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
    typeof raw !== 'string' ||
    hasAsciiControl(raw) ||
    UNSAFE_CSS_VALUE_RE.test(raw)
  );
}

/** Returns true when a raw inline HTML `style` attribute contains unsafe syntax or declaration values. */
export function isUnsafeStyleAttr(raw: string): boolean {
  if (
    typeof raw !== 'string' ||
    hasAsciiControl(raw) ||
    UNDECODED_STYLE_ENTITY_RE.test(raw)
  ) {
    return true;
  }
  for (const decl of raw.split(';')) {
    const trimmed = decl.trim();
    if (!trimmed) continue;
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
  if (typeof tag !== 'string' || !SAFE_TAG_RE.test(tag)) return null;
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

const stripCssComments = (raw: string): string =>
  raw.includes('/*') ? raw.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '') : raw;

const SAFE_CSS_CUSTOM_PROP_RE = /^--[a-zA-Z0-9_-]+$/;

const isSafeCssProperty = (prop: string): boolean =>
  SAFE_CSS_PROPERTIES.has(prop) ||
  (prop.startsWith('--') && SAFE_CSS_CUSTOM_PROP_RE.test(prop));

/** Parses and sanitizes a raw inline CSS style string against an allowlist. */
export function sanitizeStyleString(raw: string): string {
  if (typeof raw !== 'string') return '';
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
        for (const item of splitSrcsetCandidates(v)) {
          if (isRemoteMediaUrl(item.url)) inertParts.push(item.candidate);
          else if (sanitizeUrl(item.url) !== null) {
            safeParts.push(item.candidate);
          }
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

const tagMap = (
  identity: string,
  aliases: Readonly<Record<string, string>>,
  base?: Readonly<Record<string, string>>
): Readonly<Record<string, string>> => {
  const m = Object.assign(
    Object.create(null) as Record<string, string>,
    base,
    aliases
  );
  for (const k of identity.split(' ')) if (k) m[k] = k;
  return m;
};

const SIMPLE_BLOCK_TAGS = tagMap(
  'blockquote h1 h2 h3 h4 h5 h6 li ol p table tr ul',
  { code_block: 'pre', paragraph: 'div' }
);

const SIMPLE_FAST_SPEC_TAGS = words(
  'blockquote div h1 h2 h3 h4 h5 h6 li ol p pre ul'
);

const CORE_INTERNAL_EDITOR_ATTRS = words(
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
  typeof v === 'number' && Number.isFinite(v)
    ? Math.min(1000, Math.floor(v))
    : 1;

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
    case 'paragraph': {
      return {
        ...(options?.includeEditorAttrs
          ? { className: 'editor-paragraph' }
          : {}),
        tag: options?.includeEditorAttrs ? 'div' : 'p',
      };
    }
    case 'p': {
      return {
        ...(options?.includeEditorAttrs
          ? { className: 'editor-paragraph' }
          : {}),
        tag: 'p',
      };
    }
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6': {
      return {
        ...(options?.includeEditorAttrs ? { className: 'editor-heading' } : {}),
        tag: el.type,
      };
    }
    case 'heading': {
      const rawLvl = Number(el.level);
      const lvl = Number.isFinite(rawLvl)
        ? Math.min(6, Math.max(1, Math.floor(rawLvl)))
        : 1;
      return {
        ...(options?.includeEditorAttrs ? { className: 'editor-heading' } : {}),
        tag: `h${lvl}`,
      };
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
      const href = typeof el.url === 'string' ? sanitizeUrl(el.url) : null;
      return {
        attrs: { 'data-semantic-link': 'true', ...(href ? { href } : {}) },
        tag: 'a',
      };
    }
    case 'img':
    case 'image': {
      const rawSrc =
        typeof el.url === 'string'
          ? el.url
          : typeof el.src === 'string'
            ? el.src
            : '';
      const src = rawSrc
        ? (sanitizeUrl(rawSrc) ?? isSafeRasterDataImageUrl(rawSrc))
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

const LEAF_MARK_TAGS =
  'code:code bold:strong italic:em underline:u strikethrough:s superscript:sup subscript:sub highlight:mark'
    .split(' ')
    .map((p) => p.split(':') as [string, string]);

const SIMPLE_LEAF_MARK_KEYS = words(
  'bold code highlight italic strikethrough subscript superscript underline'
);

function isSimpleMarkedTextLeaf(leaf: TextNode): boolean {
  if (leaf.text.length === 0) return false;
  for (const key in leaf) {
    if (key === 'text' || !Object.hasOwn(leaf, key)) continue;
    const val = leaf[key];
    if (val === undefined || val === false) continue;
    if (val !== true || !SIMPLE_LEAF_MARK_KEYS.has(key)) return false;
  }
  return true;
}

function isPlainTextLeaf(leaf: TextNode): boolean {
  for (const key in leaf) {
    if (key !== 'text' && Object.hasOwn(leaf, key)) {
      const val = leaf[key];
      if (val !== undefined && val !== false) return false;
    }
  }
  return true;
}

function renderDecoratedRawText(
  rawText: string,
  spans: readonly LeafDecorationSpan[]
): string {
  const len = rawText.length;
  const cuts = new Set<number>([0, len]);
  const valid: Array<{
    readonly anchorOffset: number;
    readonly attrs?: Readonly<Record<string, string | undefined>>;
    readonly className?: string;
    readonly focusOffset: number;
    readonly order: number;
  }> = [];
  for (const s of spans) {
    const start = Math.max(
      0,
      Math.min(len, Math.min(s.anchorOffset, s.focusOffset))
    );
    const end = Math.max(
      0,
      Math.min(len, Math.max(s.anchorOffset, s.focusOffset))
    );
    if (end <= start) continue;
    cuts.add(start);
    cuts.add(end);
    valid.push({
      anchorOffset: start,
      attrs: s.attrs,
      className: s.className,
      focusOffset: end,
      order: valid.length,
    });
  }
  if (valid.length === 0) return escapeHtmlText(rawText);
  const points = Array.from(cuts).sort((a, b) => a - b);
  const byStart = valid
    .slice()
    .sort((a, b) => a.anchorOffset - b.anchorOffset || a.order - b.order);
  const active: Array<(typeof valid)[number]> = [];
  let startCursor = 0;
  let out = '';
  for (let i = 0; i < points.length - 1; i += 1) {
    const start = points[i];
    const end = points[i + 1];
    if (end <= start) continue;

    // Sweep-line: drop ended spans while preserving original order
    let writeIdx = 0;
    for (const item of active) {
      if (item.focusOffset > start) {
        active[writeIdx] = item;
        writeIdx += 1;
      }
    }
    active.length = writeIdx;

    // Insert newly started spans keeping `active` ordered by `order`
    let inserted = false;
    while (
      startCursor < byStart.length &&
      byStart[startCursor].anchorOffset <= start
    ) {
      const candidate = byStart[startCursor];
      startCursor += 1;
      if (candidate.focusOffset >= end) {
        active.push(candidate);
        inserted = true;
      }
    }
    if (inserted && active.length > 1) {
      active.sort((a, b) => a.order - b.order);
    }

    const chunk = escapeHtmlText(rawText.slice(start, end));
    if (active.length === 0) {
      out += chunk;
      continue;
    }
    let mergedAttrs: Record<string, string | undefined> | undefined;
    let mergedSemantic: Record<string, string> | undefined;
    let mergedClass = '';
    const commentLayers: Array<{
      active: boolean;
      attrs?: Record<string, string | undefined>;
      className: string;
      readonly id: string;
      semantic?: Record<string, string>;
    }> = [];
    for (const s of active) {
      const rawCommentId = s.attrs?.['data-comment-id'];
      if (typeof rawCommentId === 'string' && rawCommentId.length > 0) {
        const commentIds = rawCommentId.split(/\s+/).filter(Boolean);
        const isActive = s.attrs?.['data-comment-active'] === 'true';
        let extraCommentAttrs: Record<string, string | undefined> | undefined;
        let extraCommentSemantic: Record<string, string> | undefined;
        if (s.attrs) {
          for (const [k, v] of Object.entries(s.attrs)) {
            if (
              v === undefined ||
              k === 'data-comment' ||
              k === 'data-comment-id' ||
              k === 'data-comment-ids' ||
              k === 'data-comment-active'
            ) {
              continue;
            }
            if (
              k === 'data-editor-node' ||
              k === 'data-editor-inactive-selection' ||
              k === 'data-authored' ||
              k.startsWith('data-authored-') ||
              k.startsWith('data-editor-authored-')
            ) {
              if (isSafeObjectKey(k) && SAFE_ATTR_NAME_RE.test(k)) {
                extraCommentSemantic ??= {};
                extraCommentSemantic[k] = v;
              }
            } else {
              extraCommentAttrs ??= {};
              extraCommentAttrs[k] = v;
            }
          }
        }
        for (const cid of commentIds) {
          const existing = commentLayers.find((layer) => layer.id === cid);
          if (existing) {
            if (isActive) existing.active = true;
            if (s.className) {
              existing.className = joinCls(existing.className, s.className);
            }
            if (extraCommentAttrs) {
              existing.attrs = Object.assign(
                existing.attrs ?? {},
                extraCommentAttrs
              );
            }
            if (extraCommentSemantic) {
              existing.semantic = Object.assign(
                existing.semantic ?? {},
                extraCommentSemantic
              );
            }
          } else {
            commentLayers.push({
              active: isActive,
              ...(extraCommentAttrs ? { attrs: { ...extraCommentAttrs } } : {}),
              className: s.className ?? '',
              id: cid,
              ...(extraCommentSemantic
                ? { semantic: { ...extraCommentSemantic } }
                : {}),
            });
          }
        }
        continue;
      }
      if (s.attrs) {
        for (const [k, v] of Object.entries(s.attrs)) {
          if (v === undefined) continue;
          if (
            k === 'data-comment' ||
            k === 'data-comment-id' ||
            k === 'data-comment-ids' ||
            k === 'data-comment-active' ||
            k === 'data-editor-node' ||
            k === 'data-editor-inactive-selection' ||
            k === 'data-authored' ||
            k.startsWith('data-authored-') ||
            k.startsWith('data-editor-authored-')
          ) {
            if (!isSafeObjectKey(k) || !SAFE_ATTR_NAME_RE.test(k)) continue;
            mergedSemantic ??= {};
            if (
              (k === 'data-editor-authored-kind' ||
                k === 'data-editor-authored-groups' ||
                k === 'data-editor-authored-author' ||
                k === 'data-editor-authored-change' ||
                k === 'data-authored-changes') &&
              mergedSemantic[k]
            ) {
              const existing = mergedSemantic[k].split(' ');
              for (const token of v.split(' ')) {
                if (token && !existing.includes(token)) {
                  existing.push(token);
                }
              }
              mergedSemantic[k] = existing.join(' ');
            } else {
              mergedSemantic[k] = v;
            }
          } else {
            mergedAttrs ??= {};
            mergedAttrs[k] = v;
          }
        }
      }
      if (s.className) {
        mergedClass = mergedClass
          ? `${mergedClass} ${s.className}`
          : s.className;
      }
    }
    if (commentLayers.length > 0 && mergedSemantic) {
      const layerIds = new Set(commentLayers.map((l) => l.id));
      const mergedCid = mergedSemantic['data-comment-id'];
      if (mergedCid) {
        const remaining = mergedCid
          .split(/\s+/)
          .filter((id) => id && !layerIds.has(id));
        if (remaining.length === 0) {
          delete mergedSemantic['data-comment-id'];
          delete mergedSemantic['data-comment-ids'];
          delete mergedSemantic['data-comment'];
          delete mergedSemantic['data-comment-active'];
        } else {
          mergedSemantic['data-comment-id'] = remaining[0];
          if (remaining.length > 1) {
            mergedSemantic['data-comment-ids'] = remaining.join(' ');
          } else {
            delete mergedSemantic['data-comment-ids'];
          }
        }
      }
      if (Object.keys(mergedSemantic).length === 0) {
        mergedSemantic = undefined;
      }
    }
    let rendered = chunk;
    if (mergedAttrs || mergedSemantic || mergedClass) {
      const protectedSemantic: Record<string, string> = {
        'data-editor-decoration': 'true',
      };
      if (mergedSemantic) {
        for (const [k, v] of Object.entries(mergedSemantic)) {
          if (isSafeObjectKey(k) && SAFE_ATTR_NAME_RE.test(k)) {
            protectedSemantic[k] = v;
          }
        }
      }
      rendered = `<span${serializeAttrs(mergedAttrs, mergedClass || undefined, undefined, protectedSemantic)}>${rendered}</span>`;
    }
    for (let ci = commentLayers.length - 1; ci >= 0; ci -= 1) {
      const layer = commentLayers[ci];
      const protectedLayer: Record<string, string> = {
        'data-comment': 'true',
        'data-comment-id': layer.id,
        'data-editor-decoration': 'true',
      };
      if (layer.active) protectedLayer['data-comment-active'] = 'true';
      if (layer.semantic) {
        for (const [k, v] of Object.entries(layer.semantic)) {
          if (isSafeObjectKey(k) && SAFE_ATTR_NAME_RE.test(k)) {
            protectedLayer[k] = v;
          }
        }
      }
      rendered = `<span${serializeAttrs(layer.attrs, layer.className || undefined, undefined, protectedLayer)}>${rendered}</span>`;
    }
    out += rendered;
  }
  return out;
}

const getAuthoredMarkTime = (rec: Record<string, unknown>): number =>
  typeof rec.at === 'number'
    ? rec.at
    : typeof rec.createdAt === 'number'
      ? rec.createdAt
      : 0;

const getAuthoredMarkChange = (rec: Record<string, unknown>): string =>
  typeof rec.change === 'string'
    ? rec.change
    : typeof rec.id === 'string'
      ? rec.id
      : '';

const getAuthoredMarkGroupId = (
  rec: Record<string, unknown>
): string | undefined => {
  if (typeof rec.groupId === 'string') return rec.groupId;
  if (typeof rec.id === 'string') return rec.id;
  if (typeof rec.change === 'string') return rec.change;
  return undefined;
};

function extractAuthoredAttrs(rawAuthored: unknown): {
  readonly authors: readonly string[];
  readonly changes: readonly string[];
  readonly groups: readonly string[];
  readonly kinds: readonly string[];
} {
  const entries = Array.isArray(rawAuthored) ? rawAuthored : [rawAuthored];
  const validEntries: Array<Record<string, unknown>> = [];
  for (const item of entries) {
    if (item && typeof item === 'object') {
      validEntries.push(item as Record<string, unknown>);
    }
  }
  const kinds: string[] = [];
  const groups: string[] = [];
  const changes: string[] = [];
  const authors: string[] = [];
  if (validEntries.length > 0) {
    const youngest = validEntries.reduce((left, right) => {
      const lt = getAuthoredMarkTime(left);
      const rt = getAuthoredMarkTime(right);
      const cidL = getAuthoredMarkChange(left);
      const cidR = getAuthoredMarkChange(right);
      return rt > lt || (rt === lt && cidR > cidL) ? right : left;
    });
    const youngestGid = getAuthoredMarkGroupId(youngest);
    if (youngestGid) groups.push(youngestGid);
  }
  for (const rec of validEntries) {
    const kind =
      typeof rec.kind === 'string'
        ? rec.kind
        : typeof rec.type === 'string'
          ? rec.type
          : undefined;
    if (kind && !kinds.includes(kind)) kinds.push(kind);
    const cid =
      typeof rec.id === 'string'
        ? rec.id
        : typeof rec.change === 'string'
          ? rec.change
          : undefined;
    if (cid && !changes.includes(cid)) changes.push(cid);
    const gid = getAuthoredMarkGroupId(rec);
    if (gid && !groups.includes(gid)) groups.push(gid);
    const author =
      typeof rec.authorId === 'string'
        ? rec.authorId
        : typeof rec.author === 'string'
          ? rec.author
          : undefined;
    if (author && !authors.includes(author)) authors.push(author);
  }
  return { authors, changes, groups, kinds };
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
    readonly wrapStringSpan?: boolean;
  } = {}
): string {
  const rawText = leaf.text;
  const emitEmptyZw =
    rawText.length === 0 &&
    options.emitEmptyZeroWidth === true &&
    options.includeEditorAttrs === true;
  const emitEmptyBlockBr =
    rawText.length === 0 &&
    !emitEmptyZw &&
    options.emitEmptyBr === true &&
    options.includeEditorAttrs === true;
  const nodeKeyAttr =
    options.nodeKey !== undefined
      ? ` data-editor-node-key="${escapeHtmlAttr(options.nodeKey)}"`
      : '';
  const decoratedSpans =
    rawText.length > 0 && options.domSpec?.decorateTextLeaf
      ? options.domSpec.decorateTextLeaf(leaf, path)
      : undefined;
  const decoratedCommentIds = new Set<string>();
  if (decoratedSpans && decoratedSpans.length > 0) {
    for (const s of decoratedSpans) {
      const start = Math.max(0, Math.min(s.anchorOffset, s.focusOffset));
      const end = Math.min(
        rawText.length,
        Math.max(s.anchorOffset, s.focusOffset)
      );
      if (end <= start) continue;
      const rawCid = s.attrs?.['data-comment-id'];
      if (typeof rawCid === 'string' && rawCid.length > 0) {
        for (const cid of rawCid.split(/\s+/)) {
          if (cid) decoratedCommentIds.add(cid);
        }
      }
    }
  }
  const hasCustomLeafFn = Boolean(
    options.domSpec?.leaf || options.kit?.domLeafSpecs.length
  );
  const wrapDomStringSpan =
    (hasCustomLeafFn || options.wrapStringSpan === true) &&
    rawText.length > 0 &&
    !(decoratedSpans && decoratedSpans.length > 0);
  let inner =
    rawText.length === 0
      ? emitEmptyZw
        ? '<span data-editor-zero-width="z" data-editor-length="0">\uFEFF</span>'
        : emitEmptyBlockBr
          ? '<span data-editor-zero-width="n" data-editor-length="0"><br></span>'
          : options.emitEmptyBr
            ? '<br data-editor-br="true">'
            : ''
      : decoratedSpans && decoratedSpans.length > 0
        ? renderDecoratedRawText(rawText, decoratedSpans)
        : escapeHtmlText(rawText);

  const leafSpecFns: Array<NonNullable<HtmlRenderSpec['leaf']>> = [];
  if (options.domSpec?.leaf) leafSpecFns.push(options.domSpec.leaf);
  if (options.kit?.domLeafSpecs.length) {
    for (const fn of options.kit.domLeafSpecs) {
      if (fn !== options.domSpec?.leaf) leafSpecFns.push(fn);
    }
  }

  const hasDecoratedSpans = Boolean(
    decoratedSpans && decoratedSpans.length > 0
  );
  const hasOtherKey = !isPlainTextLeaf(leaf);
  const hasKitInjects = Boolean(options.kit?.injects.length);
  if (!hasOtherKey && leafSpecFns.length === 0 && !hasKitInjects) {
    if (
      emitEmptyZw ||
      emitEmptyBlockBr ||
      (options.includeEditorAttrs && hasDecoratedSpans)
    ) {
      return `<span data-editor-node="text"${nodeKeyAttr}>${inner}</span>`;
    }
    if (options.wrapStringSpan === true && rawText.length > 0) {
      return `<span data-editor-node="text"${nodeKeyAttr}><span data-editor-string="true">${inner}</span></span>`;
    }
    return options.forceLeafSpan && options.includeEditorAttrs && rawText
      ? `<span data-editor-leaf="true">${inner}</span>`
      : inner;
  }

  // Lane 2: DOM-owned semantic attribute spans (multi-id comments, suggestions, marks)
  let semanticAttrs: Record<string, string> | undefined;
  let hasSemantic = false;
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
          hasSemantic = true;
        } else if (
          key.startsWith(`${kind}_`) &&
          (kind === 'suggestion' || val === true)
        ) {
          const id = key.slice(kind.length + 1).trim();
          if (id && !/\s/.test(id)) {
            if (kind === 'comment' && decoratedCommentIds.has(id)) continue;
            idGroups[kind].push(id);
            hasSemantic = true;
          }
        }
      }
      if (key === 'authored' && val) {
        const { authors, changes, groups, kinds } = extractAuthoredAttrs(val);
        if (kinds.length > 0 || changes.length > 0) {
          semanticAttrs ??= {};
          semanticAttrs['data-editor-node'] = 'text';
          if (changes.length > 0) {
            semanticAttrs['data-editor-authored-change'] = changes.join(' ');
          }
          if (kinds.length > 0) {
            semanticAttrs['data-editor-authored-kind'] = kinds.join(' ');
          }
          if (groups.length > 0) {
            semanticAttrs['data-editor-authored-groups'] = groups.join(' ');
          }
          if (authors.length > 0) {
            semanticAttrs['data-editor-authored-author'] = authors.join(' ');
          }
          hasSemantic = true;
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
  if (typeof leaf.color === 'string') style = { color: leaf.color };
  if (typeof leaf.backgroundColor === 'string') {
    style = Object.assign(style ?? {}, {
      backgroundColor: leaf.backgroundColor,
    });
  }

  let customAttrs: Record<string, string | undefined> | undefined;
  let customClass = '';
  const emittedCustomTags = new Set<string>();
  const customTagSpecs: Array<{
    readonly attrs: string;
    readonly tag: string;
  }> = [];
  for (const fn of leafSpecFns) {
    const spec = fn(leaf, leaf, path);
    if (spec.tags) {
      const fnSeenTags = new Set<string>();
      for (const t of spec.tags) {
        const safe = sanitizeTag(typeof t === 'string' ? t : t.tag, 'span');
        if (VOID_TAGS.has(safe)) continue;
        const attrs =
          typeof t === 'string'
            ? ''
            : serializeSpecAttrs(t, undefined, attrOpts);
        if (!fnSeenTags.has(safe) && emittedCustomTags.has(safe)) {
          if (attrs) {
            const existingIdx = customTagSpecs.findIndex(
              (item) => item.tag === safe
            );
            if (existingIdx !== -1 && !customTagSpecs[existingIdx].attrs) {
              customTagSpecs[existingIdx] = { attrs, tag: safe };
            }
          }
          continue;
        }
        fnSeenTags.add(safe);
        emittedCustomTags.add(safe);
        customTagSpecs.push({ attrs, tag: safe });
      }
    }
    if (spec.attrs) {
      for (const [k, v] of Object.entries(spec.attrs)) {
        if (v === undefined) continue;
        const lower = k.toLowerCase();
        if (
          decoratedCommentIds.size > 0 &&
          (lower === 'data-comment' ||
            lower === 'data-comment-id' ||
            lower === 'data-comment-ids' ||
            lower === 'data-comment-active')
        ) {
          continue;
        }
        if (lower.startsWith('data-editor-authored-')) {
          semanticAttrs ??= {};
          semanticAttrs[k] = v;
          if (!semanticAttrs['data-editor-node']) {
            semanticAttrs['data-editor-node'] = 'text';
          }
          hasSemantic = true;
        } else {
          customAttrs ??= {};
          customAttrs[k] = v;
        }
      }
    }
    customClass = joinCls(customClass, spec.className);
    if (spec.style) style = Object.assign(style ?? {}, spec.style);
  }

  if (hasKitInjects && options.kit) {
    let injectedLeafAuthored: Record<string, string> | undefined;
    for (const entry of options.kit.injects) {
      if (entry.inject.isElement === true) continue;
      const targetPlugins =
        entry.targetPlugins ??
        (entry.inject.targetPlugins as readonly string[] | undefined);
      if (Array.isArray(targetPlugins) && targetPlugins.length > 0) {
        continue;
      }
      const cfg = entry.inject.nodeProps as
        | ((ctx: Record<string, unknown>) => unknown)
        | {
            readonly nodeKey?: string;
            readonly query?: (ctx: Record<string, unknown>) => boolean;
            readonly transformProps?: (ctx: Record<string, unknown>) => unknown;
          }
        | undefined;
      if (!cfg) continue;
      const isObjCfg = typeof cfg === 'object';
      const nodeKey =
        isObjCfg && typeof cfg.nodeKey === 'string' ? cfg.nodeKey : undefined;
      const nodeValue = nodeKey !== undefined ? leaf[nodeKey] : undefined;
      if (nodeKey !== undefined && nodeValue === undefined) {
        continue;
      }
      const baseProps: Record<string, unknown> = {
        ...customAttrs,
        ...(customClass ? { className: customClass } : {}),
        ...(style ? { style: { ...style } } : {}),
      };
      const injectCtx: Record<string, unknown> = {
        ...(options.editor !== undefined ? { editor: options.editor } : {}),
        leaf,
        node: leaf,
        nodeProps: { ...baseProps, leaf, node: leaf, path, text: leaf },
        nodeValue,
        ...(entry.options ? { options: entry.options } : {}),
        path,
        props: baseProps,
        text: leaf,
      };
      if (
        isObjCfg &&
        typeof cfg.query === 'function' &&
        !runSafe(() => cfg.query?.(injectCtx))
      ) {
        continue;
      }
      const fn = typeof cfg === 'function' ? cfg : cfg.transformProps;
      const extra =
        typeof fn === 'function' ? runSafe(() => fn(injectCtx)) : null;
      if (!extra || typeof extra !== 'object' || Array.isArray(extra)) continue;
      for (const [k, v] of Object.entries(extra as Record<string, unknown>)) {
        if (
          v == null ||
          v === false ||
          !isSafeObjectKey(k) ||
          !isSafeObjectKey(k.toLowerCase())
        ) {
          continue;
        }
        const lower = k.toLowerCase();
        if (k === 'className' || k === 'class') {
          if (typeof v === 'string' && v) {
            customClass = joinCls(customClass, v);
          }
        } else if (k === 'style') {
          if (typeof v === 'string') {
            customAttrs ??= {};
            customAttrs.style = customAttrs.style
              ? `${customAttrs.style};${v}`
              : v;
          } else if (typeof v === 'object' && !Array.isArray(v)) {
            style ??= {};
            for (const [sk, sv] of Object.entries(
              v as Record<string, unknown>
            )) {
              if (
                isSafeObjectKey(sk) &&
                (typeof sv === 'string' || typeof sv === 'number')
              ) {
                style[sk] = sv;
              }
            }
          }
        } else if (
          v === true ||
          typeof v === 'string' ||
          typeof v === 'number'
        ) {
          if (lower.startsWith('data-editor-authored-')) {
            injectedLeafAuthored ??= {};
            injectedLeafAuthored[k] = String(v);
          } else if (
            lower === 'data-comment' ||
            lower.startsWith('data-comment-')
          ) {
            if (decoratedCommentIds.size > 0) {
              if (lower === 'data-comment-id' || lower === 'data-comment-ids') {
                const remaining = String(v)
                  .split(/\s+/)
                  .filter((id) => id && !decoratedCommentIds.has(id));
                if (remaining.length === 0) continue;
                semanticAttrs ??= {};
                semanticAttrs[k] = remaining.join(' ');
                hasSemantic = true;
              }
              continue;
            }
            semanticAttrs ??= {};
            semanticAttrs[k] = String(v);
            hasSemantic = true;
          } else if (
            lower === 'data-authored' ||
            lower.startsWith('data-authored-') ||
            lower === 'data-suggestion' ||
            lower.startsWith('data-suggestion-')
          ) {
            semanticAttrs ??= {};
            semanticAttrs[k] = String(v);
            hasSemantic = true;
          } else {
            customAttrs ??= {};
            customAttrs[k] = String(v);
          }
        }
      }
    }
    if (injectedLeafAuthored) {
      semanticAttrs ??= {};
      delete semanticAttrs['data-editor-authored-change'];
      delete semanticAttrs['data-editor-authored-kind'];
      delete semanticAttrs['data-editor-authored-groups'];
      delete semanticAttrs['data-editor-authored-author'];
      delete semanticAttrs['data-editor-authored-color'];
      Object.assign(semanticAttrs, injectedLeafAuthored);
      if (!semanticAttrs['data-editor-node']) {
        semanticAttrs['data-editor-node'] = 'text';
      }
      hasSemantic = true;
    }
  }

  const pendingWrapTags: Array<{
    readonly attrs: string;
    readonly tag: string;
  }> = [];
  if (hasOtherKey) {
    for (const [markKey, tag] of LEAF_MARK_TAGS) {
      if (leaf[markKey] && !emittedCustomTags.has(tag)) {
        pendingWrapTags.push({ attrs: '', tag });
      }
    }
  }
  for (const spec of customTagSpecs) {
    pendingWrapTags.push(spec);
  }

  let appliedDirectStringAttr = false;
  if (wrapDomStringSpan) {
    const innermost = pendingWrapTags[0];
    if (
      innermost &&
      (innermost.tag === 'code' ||
        innermost.tag === 'sub' ||
        innermost.tag === 'sup' ||
        innermost.tag === 'mark' ||
        innermost.tag === 'kbd')
    ) {
      appliedDirectStringAttr = true;
    } else {
      inner = `<span data-editor-string="true">${inner}</span>`;
    }
  }
  for (let i = 0; i < pendingWrapTags.length; i += 1) {
    const { attrs, tag } = pendingWrapTags[i];
    const stringAttr =
      i === 0 &&
      appliedDirectStringAttr &&
      !attrs.includes('data-editor-string=')
        ? ' data-editor-string="true"'
        : '';
    inner = `<${tag}${attrs}${stringAttr}>${inner}</${tag}>`;
  }

  if (
    hasSemantic ||
    style !== undefined ||
    customAttrs ||
    customClass ||
    (hasCustomLeafFn && wrapDomStringSpan) ||
    (options.includeEditorAttrs && hasDecoratedSpans)
  ) {
    inner = `<span${serializeAttrs(
      customAttrs,
      customClass || undefined,
      style,
      {
        ...(options.includeEditorAttrs ? { 'data-editor-leaf': 'true' } : {}),
        ...(options.includeEditorAttrs && hasDecoratedSpans
          ? { 'data-editor-node': 'text' }
          : {}),
        ...semanticAttrs,
      },
      attrOpts
    )}>${inner}</span>`;
  } else if (
    !hasOtherKey &&
    leafSpecFns.length === 0 &&
    !emitEmptyZw &&
    !emitEmptyBlockBr &&
    options.forceLeafSpan &&
    options.includeEditorAttrs &&
    rawText
  ) {
    return `<span data-editor-leaf="true">${inner}</span>`;
  }

  if (emitEmptyZw || emitEmptyBlockBr) {
    return `<span data-editor-node="text"${nodeKeyAttr}>${inner}</span>`;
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

/** Applies kit.injects `nodeProps.transformProps` to a DOMElementSpecHint safely. */
export function applyKitInjectsToSpec(
  spec: DOMElementSpecHint,
  el: ElementNode,
  path: Path,
  kit?: CompiledKit,
  editor?: unknown
): DOMElementSpecHint {
  const wrapChildrenSlots = kit?.slots.get('wrapNodeChildren');
  if (!kit || (kit.injects.length === 0 && !wrapChildrenSlots?.length)) {
    return spec;
  }
  let attrs: Record<string, string | undefined> | undefined;
  let { className } = spec;
  let style: Record<string, string | number | undefined> | undefined;
  let wrappers = spec.wrappers ? [...spec.wrappers] : undefined;
  let modified = false;

  const mergeClass = (prev: string | undefined, next: string): string => {
    if (!prev) return next;
    if (next === prev || next.startsWith(`${prev} `)) return next;
    if (prev.includes(next)) return prev;
    return `${prev} ${next}`;
  };

  for (const entry of kit.injects) {
    const cfg = entry.inject.nodeProps as
      | ((ctx: Record<string, unknown>) => unknown)
      | {
          readonly nodeKey?: string;
          readonly query?: (ctx: Record<string, unknown>) => boolean;
          readonly transformProps?: (ctx: Record<string, unknown>) => unknown;
        }
      | undefined;
    if (!cfg) continue;

    const isObj = typeof cfg === 'object';
    const targetPlugins =
      entry.targetPlugins ??
      (entry.inject.targetPlugins as readonly string[] | undefined);
    if (
      Array.isArray(targetPlugins) &&
      targetPlugins.length > 0 &&
      !targetPlugins.includes(el.type)
    ) {
      continue;
    }

    const nodeKey =
      isObj && typeof cfg.nodeKey === 'string' ? cfg.nodeKey : undefined;
    const nodeValue = nodeKey !== undefined ? el[nodeKey] : undefined;
    if (nodeKey !== undefined && nodeValue === undefined) {
      continue;
    }
    const baseProps: Record<string, unknown> = {
      ...spec.attrs,
      ...attrs,
      ...(className ? { className } : {}),
      ...(spec.style || style ? { style: { ...spec.style, ...style } } : {}),
    };
    const injectCtx: Record<string, unknown> = {
      ...(editor !== undefined ? { editor } : {}),
      element: el,
      node: el,
      nodeProps: { ...baseProps, element: el, node: el, path },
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
    const fn = typeof cfg === 'function' ? cfg : cfg.transformProps;
    const extra =
      typeof fn === 'function' ? runSafe(() => fn(injectCtx)) : null;
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) continue;

    for (const [k, v] of Object.entries(extra as Record<string, unknown>)) {
      if (
        v == null ||
        v === false ||
        !isSafeObjectKey(k) ||
        !isSafeObjectKey(k.toLowerCase())
      ) {
        continue;
      }
      if (k === 'className' || k === 'class') {
        if (typeof v === 'string' && v) {
          className = mergeClass(className, v);
          modified = true;
        }
      } else if (k === 'style') {
        if (typeof v === 'string') {
          attrs ??= { ...spec.attrs };
          attrs.style = attrs.style ? `${attrs.style};${v}` : v;
          modified = true;
        } else if (typeof v === 'object' && !Array.isArray(v)) {
          style ??= { ...spec.style };
          for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) {
            if (
              isSafeObjectKey(sk) &&
              (typeof sv === 'string' || typeof sv === 'number')
            ) {
              style[sk] = sv;
              modified = true;
            }
          }
        }
      } else if (v === true || typeof v === 'string' || typeof v === 'number') {
        attrs ??= { ...spec.attrs };
        attrs[k] = String(v);
        modified = true;
      }
    }
  }

  if (
    wrapChildrenSlots &&
    wrapChildrenSlots.length > 0 &&
    editor !== undefined
  ) {
    for (const slotEntry of wrapChildrenSlots) {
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

const VALID_ALIGNS = words('left center right justify');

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
        ? (options.resolveKey?.(node) ??
          (
            options.editor as
              | {
                  readonly read?: {
                    readonly key?: (n: Descendant) => NodeKey | null;
                  };
                }
              | undefined
          )?.read?.key?.(node))
        : undefined;
    return renderLeafToHtml(node, path, {
      domSpec: options.domSpec,
      editor: options.editor,
      emitEmptyBr,
      emitEmptyZeroWidth,
      forceLeafSpan,
      includeEditorAttrs,
      inertRemoteMedia: options.inertRemoteMedia,
      kit: options.kit,
      ...(resolvedLeafKey !== undefined && resolvedLeafKey !== null
        ? { nodeKey: String(resolvedLeafKey) }
        : {}),
      ...(options.wrapStringSpan ? { wrapStringSpan: true } : {}),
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
  const overrideElementFn = options.domSpec?.element;
  const kitElementFn = options.kit?.domElementSpecs.get(el.type);
  const customElementFn = overrideElementFn ?? kitElementFn;
  const isWidgetByType = options.widgetTypes?.has(el.type);
  const hasKitInjects = Boolean(options.kit?.injects.length);
  const needsChildPaths = Boolean(
    overrideElementFn ||
    options.domSpec?.leaf ||
    options.domSpec?.decorateTextLeaf ||
    (isWidgetByType === undefined && options.isWidgetElement) ||
    options.kit?.domElementSpecs.size ||
    options.kit?.domLeafSpecs.length ||
    hasKitInjects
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
  let fastClassName =
    el.type === 'paragraph' || el.type === 'p' ? 'editor-paragraph' : '';
  let isTrivialKitSpec = !overrideElementFn;
  if (isTrivialKitSpec && evaluatedKitSpec) {
    if (evaluatedKitSpec.tag !== fastTag) {
      isTrivialKitSpec = false;
    } else {
      for (const k in evaluatedKitSpec) {
        if (!Object.hasOwn(evaluatedKitSpec, k)) continue;
        const v = evaluatedKitSpec[k as keyof DOMElementSpecHint];
        if (!v || k === 'tag') continue;
        if (k === 'className' && typeof v === 'string') {
          fastClassName =
            fastClassName && !v.split(/\s+/).includes(fastClassName)
              ? `${fastClassName} ${v}`
              : v;
          continue;
        }
        isTrivialKitSpec = false;
        break;
      }
    }
  } else if (
    !evaluatedKitSpec &&
    (el.type === 'heading' ||
      el.type === 'h1' ||
      el.type === 'h2' ||
      el.type === 'h3' ||
      el.type === 'h4' ||
      el.type === 'h5' ||
      el.type === 'h6')
  ) {
    fastClassName = 'editor-heading';
  }

  const resolvedNodeKey = includeEditorAttrs
    ? (options.resolveKey?.(el) ??
      (
        options.editor as
          | {
              readonly read?: {
                readonly key?: (n: Descendant) => NodeKey | null;
              };
            }
          | undefined
      )?.read?.key?.(el))
    : undefined;
  const nodeKeyStr =
    resolvedNodeKey !== undefined && resolvedNodeKey !== null
      ? String(resolvedNodeKey)
      : undefined;

  // Fast path: simple non-void, non-inline widget with a single plain text leaf
  if (
    includeEditorAttrs &&
    isWidgetByType === true &&
    !insideInline &&
    !insideInlineElement &&
    !customElementFn &&
    !hasKitInjects &&
    !options.kit?.slots.get('wrapNodeChildren')?.length &&
    !options.domSpec?.leaf &&
    !options.domSpec?.decorateTextLeaf &&
    !options.kit?.domLeafSpecs.length &&
    !schema?.isInline(el.type) &&
    !schema?.isVoid(el.type) &&
    el.align === undefined &&
    !el.authored &&
    el.type !== 'table' &&
    el.type !== 'tr' &&
    el.type !== 'td' &&
    el.type !== 'th' &&
    el.type !== 'tbody' &&
    el.type !== 'thead' &&
    el.type !== 'tfoot' &&
    el.type !== 'paragraph' &&
    el.type !== 'p' &&
    (!options.hasWidgetComponent || options.hasWidgetComponent(el)) &&
    el.children.length === 1 &&
    isTextNode(el.children[0]) &&
    el.children[0].text.length > 0 &&
    !el.children[0].text.endsWith('\n') &&
    isPlainTextLeaf(el.children[0])
  ) {
    const soleLeaf = el.children[0];
    const leafInner = escapeHtmlText(soleLeaf.text);
    let childHtml = leafInner;
    if (options.wrapStringSpan) {
      const resolvedLeafKey =
        options.resolveKey?.(soleLeaf) ??
        (
          options.editor as
            | {
                readonly read?: {
                  readonly key?: (n: Descendant) => NodeKey | null;
                };
              }
            | undefined
        )?.read?.key?.(soleLeaf);
      const leafKeyAttr =
        resolvedLeafKey !== undefined && resolvedLeafKey !== null
          ? ` data-editor-node-key="${escapeHtmlAttr(String(resolvedLeafKey))}"`
          : '';
      childHtml = `<span data-editor-node="text"${leafKeyAttr}><span data-editor-string="true">${leafInner}</span></span>`;
    }
    const rawWidgetStatic = options.renderWidgetStatic?.(el, childHtml);
    if (rawWidgetStatic === undefined) {
      const escapedType = escapeHtmlAttr(el.type);
      const keyAttrs =
        nodeKeyStr !== undefined
          ? ` data-editor-node-key="${escapeHtmlAttr(nodeKeyStr)}" data-node-type="${escapedType}" data-widget-key="${escapeHtmlAttr(nodeKeyStr)}"`
          : ` data-node-type="${escapedType}"`;
      const ceAttr = options.readOnly ? ' contenteditable="false"' : '';
      return `<div data-editor-widget="element"${keyAttrs}><div data-widget-portal="true" style="display:contents"></div><div data-widget-content="true"${ceAttr} style="display:contents">${childHtml}</div></div>`;
    }
  }

  // Fast path: simple block element with plain or standard-marked text leaves
  if (
    includeEditorAttrs &&
    !insideInline &&
    !schema?.isInline(el.type) &&
    fastTag &&
    isTrivialKitSpec &&
    !hasKitInjects &&
    !options.kit?.slots.get('wrapNodeChildren')?.length &&
    el.align === undefined &&
    el.indent === undefined &&
    !el.authored &&
    (isWidgetByType === undefined
      ? !options.isWidgetElement
      : !isWidgetByType) &&
    !schema?.isVoid(el.type) &&
    !options.domSpec?.leaf &&
    !options.domSpec?.decorateTextLeaf &&
    !options.kit?.domLeafSpecs.length &&
    el.children.length > 0
  ) {
    const kids = el.children;
    const kidLen = kids.length;
    if (
      kidLen === 1 &&
      isTextNode(kids[0]) &&
      kids[0].text.length === 0 &&
      isPlainTextLeaf(kids[0])
    ) {
      const soleLeaf = kids[0];
      const resolvedLeafKey =
        options.resolveKey?.(soleLeaf) ??
        (
          options.editor as
            | {
                readonly read?: {
                  readonly key?: (n: Descendant) => NodeKey | null;
                };
              }
            | undefined
        )?.read?.key?.(soleLeaf);
      const leafKeyAttr =
        resolvedLeafKey !== undefined && resolvedLeafKey !== null
          ? ` data-editor-node-key="${escapeHtmlAttr(String(resolvedLeafKey))}"`
          : '';
      const nodeKeyAttr =
        nodeKeyStr !== undefined
          ? ` data-editor-node-key="${escapeHtmlAttr(nodeKeyStr)}"`
          : '';
      const classAttr = fastClassName
        ? ` class="${escapeHtmlAttr(fastClassName)}"`
        : '';
      return `<${fastTag}${classAttr} data-editor-node="element"${nodeKeyAttr} data-node-type="${el.type}"><span data-editor-node="text"${leafKeyAttr}><span data-editor-zero-width="n" data-editor-length="0"><br></span></span></${fastTag}>`;
    }
    let allSimple = true;
    for (let i = 0; i < kidLen; i += 1) {
      const ch = kids[i];
      if (!isTextNode(ch) || !isSimpleMarkedTextLeaf(ch)) {
        allSimple = false;
        break;
      }
    }
    if (allSimple) {
      let inner = '';
      let prevWasPlain = false;
      for (let i = 0; i < kidLen; i += 1) {
        const leaf = kids[i] as TextNode;
        let seg = escapeHtmlText(leaf.text);
        let wrapped = false;
        if (leaf.code) {
          seg = `<code>${seg}</code>`;
          wrapped = true;
        }
        if (leaf.bold) {
          seg = `<strong>${seg}</strong>`;
          wrapped = true;
        }
        if (leaf.italic) {
          seg = `<em>${seg}</em>`;
          wrapped = true;
        }
        if (leaf.underline) {
          seg = `<u>${seg}</u>`;
          wrapped = true;
        }
        if (leaf.strikethrough) {
          seg = `<s>${seg}</s>`;
          wrapped = true;
        }
        if (leaf.superscript) {
          seg = `<sup>${seg}</sup>`;
          wrapped = true;
        }
        if (leaf.subscript) {
          seg = `<sub>${seg}</sub>`;
          wrapped = true;
        }
        if (leaf.highlight) {
          seg = `<mark>${seg}</mark>`;
          wrapped = true;
        }
        if (!wrapped && prevWasPlain) {
          seg = `<span data-editor-leaf="true">${seg}</span>`;
          prevWasPlain = false;
        } else {
          prevWasPlain = !wrapped;
        }
        inner += seg;
      }
      const nodeKeyAttr =
        nodeKeyStr !== undefined
          ? ` data-editor-node-key="${escapeHtmlAttr(nodeKeyStr)}"`
          : '';
      const classAttr = fastClassName
        ? ` class="${escapeHtmlAttr(fastClassName)}"`
        : '';
      return `<${fastTag}${classAttr} data-editor-node="element"${nodeKeyAttr} data-node-type="${el.type}">${inner}</${fastTag}>`;
    }
  }

  const baseSpec =
    evaluatedKitSpec ??
    (customElementFn
      ? customElementFn(el, path)
      : defaultElementSpec(el, { includeEditorAttrs, insideInline, schema }));
  const injectedSpec = hasKitInjects
    ? applyKitInjectsToSpec(baseSpec, el, path, options.kit, options.editor)
    : baseSpec;
  const spec =
    includeEditorAttrs && (el.type === 'paragraph' || el.type === 'p')
      ? injectedSpec.className?.split(/\s+/).includes('editor-paragraph')
        ? injectedSpec
        : {
            ...injectedSpec,
            className: injectedSpec.className
              ? `editor-paragraph ${injectedSpec.className}`
              : 'editor-paragraph',
          }
      : injectedSpec;

  const fallbackTag =
    insideInline || schema?.isInline(el.type) ? 'span' : 'div';
  const tag = sanitizeTag(spec.tag, fallbackTag);
  const childInsideInline =
    insideInline ||
    BLOCK_PHRASING_TAGS.has(tag) ||
    INLINE_CONTENT_TAGS.has(tag) ||
    schema?.isInline(el.type) === true;
  const childInsideInlineElement =
    insideInlineElement ||
    INLINE_CONTENT_TAGS.has(tag) ||
    schema?.isInline(el.type) === true;
  const childrenHtml = renderChildrenHtml(
    el.children,
    path,
    options,
    childInsideInline,
    needsChildPaths,
    childInsideInlineElement
  );

  if (!includeEditorAttrs) {
    const customStatic = options.kit?.renderStaticByType.get(el.type);
    if (customStatic) {
      const rendered = customStatic.render(
        el,
        childrenHtml,
        customStatic.options
      );
      if (typeof rendered === 'string') {
        return sanitizeCustom(rendered, options);
      }
    }
  }

  const isWidget =
    includeEditorAttrs &&
    (spec.widget === true ||
      (isWidgetByType ?? options.isWidgetElement?.(el, path) === true));
  const isVoid = spec.void === true || schema?.isVoid(el.type) === true;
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
  const hasInjectedAuthoredEl = Object.keys(injectedAuthoredElAttrs).length > 0;
  const authoredElAttrs: Record<string, string> = {};
  if (includeEditorAttrs && el.authored && !hasInjectedAuthoredEl) {
    const { authors, changes, groups, kinds } = extractAuthoredAttrs(
      el.authored
    );
    if (changes.length > 0) {
      authoredElAttrs['data-editor-authored-change'] = changes.join(' ');
    }
    if (kinds.length > 0) {
      authoredElAttrs['data-editor-authored-kind'] = kinds.join(' ');
    }
    if (groups.length > 0) {
      authoredElAttrs['data-editor-authored-groups'] = groups.join(' ');
    }
    if (authors.length > 0) {
      authoredElAttrs['data-editor-authored-author'] = authors.join(' ');
    }
  }

  const hasOwnWidgetComp = isWidget
    ? options.hasWidgetComponent
      ? options.hasWidgetComponent(el)
      : true
    : false;

  const protectedAttrs: Record<string, string | undefined> = includeEditorAttrs
    ? {
        ...(hasOwnWidgetComp
          ? { 'data-editor-widget': 'element' }
          : { 'data-editor-node': 'element' }),
        ...(nodeKeyStr !== undefined
          ? { 'data-editor-node-key': nodeKeyStr }
          : {}),
        'data-node-type': el.type,
        ...authoredElAttrs,
        ...injectedAuthoredElAttrs,
        ...injectedExtraElAttrs,
        ...(typeof el.align === 'string' && VALID_ALIGNS.has(el.align)
          ? { 'data-align': el.align }
          : {}),
        ...(spec.foreignSurface
          ? (() => {
              foreignSurfaceHtmlEmitCount += 1;
              return { 'data-foreign-surface': spec.foreignSurface };
            })()
          : {}),
        ...(isVoid
          ? { contenteditable: 'false', 'data-editor-void': 'true' }
          : {}),
        ...(isWidget && nodeKeyStr !== undefined
          ? { 'data-widget-key': nodeKeyStr }
          : {}),
      }
    : hasInjectedAuthoredEl
      ? { ...injectedAuthoredElAttrs }
      : {};

  // Lane 4: Arbitrary-depth NodeKey widget hole (isolated portal container + seamless editable contentDOM)
  if (isWidget) {
    const hasOwnComp = hasOwnWidgetComp;
    const isTablePart =
      tag === 'tr' ||
      tag === 'td' ||
      tag === 'th' ||
      tag === 'tbody' ||
      tag === 'thead' ||
      tag === 'tfoot';
    const hostTag = isTablePart
      ? tag
      : hasOwnComp
        ? fallbackTag
        : VOID_TAGS.has(tag)
          ? fallbackTag
          : tag;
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
    if (
      hostTag === 'tr' ||
      hostTag === 'tbody' ||
      hostTag === 'thead' ||
      hostTag === 'tfoot'
    ) {
      return `<${hostTag}${attrs}>${childrenHtml}</${hostTag}>`;
    }
    const useSpanSlot =
      childInsideInline ||
      hostTag === 'p' ||
      hostTag === 'a' ||
      hostTag === 'span' ||
      hostTag === 'code' ||
      hostTag === 'pre' ||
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
