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
const ALLOWED_URL_SCHEMES = words('http https mailto tel');
const URL_INVISIBLE_RE = /[\p{Cf}\u180E\u2028\u2029]/u;
const LEADING_URL_NOISE_RE = /^[\s\p{Cf}\u180E]+/u;
const EXTRA_URL_ENTITY_RE =
  /&(?:(bsol|commat|excl|lpar|rpar);|amp(?![a-zA-Z0-9=;]))/gi;
const EXTRA_URL_ENTITIES: Readonly<Record<string, string>> = {
  bsol: '\\',
  commat: '@',
  excl: '!',
  lpar: '(',
  rpar: ')',
};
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
/** HTML element tags whose direct children render in inline content flow. */
export const INLINE_CONTENT_TAGS = words(
  'a abbr b bdi bdo cite code del em h1 h2 h3 h4 h5 h6 i ins kbd mark p q s small span strong sub sup time u'
);

/** Attributes whose values are URLs and must pass URL sanitization. */
export const URL_ATTRS: ReadonlySet<string> = words(
  'action cite formaction href longdesc ping poster src srcdoc srcset usemap xlink:href xml:base'
);

const REMOTE_MEDIA_URL_RE = /^(?:https?:|\/\/|\\\\)/iu;

const BLOCKED_UNTRUSTED_ATTRS = words(
  'background contenteditable data data-authored data-comment data-comment-id data-comment-ids data-dom-content data-dom-wrappers data-foreign-surface data-node-key data-node-type data-suggestion data-suggestion-id data-suggestion-ids dynsrc id is lowsrc name slot srcdoc xml:base'
);

const BLOCKED_EXTRA_ATTRS = words(
  'download formaction ping popover popovertarget popovertargetaction xlink:href'
);

const INERT_ATTR_OPTS = { inertRemoteMedia: true } as const;

const isReservedInternalAttr = (lower: string): boolean =>
  BLOCKED_UNTRUSTED_ATTRS.has(lower) ||
  lower.startsWith('data-editor-') ||
  lower.startsWith('data-widget-') ||
  lower.startsWith('data-authored-');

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
    const next = decodeHtmlEntities(cur).replace(
      EXTRA_URL_ENTITY_RE,
      (_m, name?: string) =>
        name ? EXTRA_URL_ENTITIES[name.toLowerCase()] : '&'
    );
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

// Explicit URL scheme allowlist: http, https, mailto, tel, or safe relative URLs.
/** Validates a URL against the allowlist (http, https, mailto, tel, or relative). */
export function sanitizeUrl(raw: string): string | null {
  if (typeof raw !== 'string' || hasAsciiControl(raw, true)) return null;
  const trimmed = raw.trim();
  if (
    !trimmed ||
    URL_INVISIBLE_RE.test(urlHead(trimmed)) ||
    !isSafeUrlCandidate(trimmed)
  ) {
    return null;
  }
  if (trimmed.includes('&')) {
    const decoded = decodeUrlEntities(trimmed);
    const trimmedDecoded = decoded.trim();
    const decodedHead = urlHead(trimmedDecoded);
    if (
      hasAsciiControl(decoded, true) ||
      URL_INVISIBLE_RE.test(decodedHead) ||
      !isSafeUrlCandidate(trimmedDecoded) ||
      decodedHead.includes('&')
    ) {
      return null;
    }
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
      const next = comma === -1 ? n : comma;
      desc = raw.slice(i, next).trim();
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

const UNSAFE_STYLE_RAW_RE = /[{}\\]|\/\*|\*\//;
const VALID_CSS_PROP_RE = /^-?[a-z_][a-z0-9_-]*$/i;
const UNDECODED_STYLE_ENTITY_RE =
  /&(?:#[xX]?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]{1,31});?/;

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
    UNSAFE_STYLE_RAW_RE.test(raw) ||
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
      !VALID_CSS_PROP_RE.test(trimmed.slice(0, colon).trim().toLowerCase())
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

/** Parses and sanitizes a raw inline CSS style string against an allowlist. */
export function sanitizeStyleString(raw: string): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (const decl of stripCssComments(raw).split(';')) {
    const colon = decl.indexOf(':');
    if (colon === -1) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (
      prop &&
      val &&
      SAFE_CSS_PROPERTIES.has(prop) &&
      !isUnsafeCssValue(val)
    ) {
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
    const prop = toKebab(key).toLowerCase();
    const strVal = String(val).trim();
    if (SAFE_CSS_PROPERTIES.has(prop) && !isUnsafeCssValue(strVal)) {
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
        return;
      }
      const safeSrcset = sanitizeSrcset(v);
      if (safeSrcset !== null) setAttr(lower, safeSrcset);
      return;
    }
    if (
      inertRemoteMedia &&
      (lower === 'src' || lower === 'poster') &&
      isRemoteMediaUrl(v)
    ) {
      if (!hasAsciiControl(v)) setAttr(`data-inert-${lower}`, v.trim());
      return;
    }
    if (URL_ATTRS.has(lower)) {
      const safeUrl = sanitizeUrl(v);
      if (safeUrl !== null) setAttr(lower, safeUrl);
      return;
    }
    setAttr(k, v, lower);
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
  spec: {
    readonly attrs?: Readonly<Record<string, string | undefined>>;
    readonly className?: string;
    readonly style?: Readonly<Record<string, string | number | undefined>>;
  },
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
  { code_block: 'pre', paragraph: 'p' }
);

const DEFAULT_TAG_MAP = tagMap(
  '',
  {
    'bulleted-list': 'ul',
    'code-block': 'pre',
    'code-line': 'code',
    codeBlock: 'pre',
    codeLine: 'code',
    code_line: 'code',
    'list-item': 'li',
    'numbered-list': 'ol',
    'table-row': 'tr',
    tableRow: 'tr',
  },
  SIMPLE_BLOCK_TAGS
);

const clampTableSpan = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v)
    ? Math.min(1000, Math.floor(v))
    : 1;

/** Resolves the default safe HTML tag and attributes for a document element. */
export function defaultElementSpec(
  el: ElementNode,
  options?: {
    readonly insideInline?: boolean;
    readonly schema?: CompiledSchema;
  }
): DOMElementSpecHint {
  const mapped = DEFAULT_TAG_MAP[el.type];
  if (mapped) return { tag: mapped };
  switch (el.type) {
    case 'heading': {
      const rawLvl = Number(el.level);
      const lvl = Number.isFinite(rawLvl)
        ? Math.min(6, Math.max(1, Math.floor(rawLvl)))
        : 1;
      return { tag: `h${lvl}` };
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
            : null;
      const src = rawSrc !== null ? sanitizeUrl(rawSrc) : null;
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
      return {
        tag:
          options?.insideInline === true ||
          options?.schema?.isInline(el.type) === true
            ? 'span'
            : 'div',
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
}

const LEAF_MARK_TAGS =
  'code:code bold:strong italic:em underline:u strikethrough:s superscript:sup subscript:sub highlight:mark'
    .split(' ')
    .map((p) => p.split(':') as [string, string]);

function isPlainTextLeaf(leaf: TextNode): boolean {
  for (const key in leaf) {
    if (key !== 'text' && Object.hasOwn(leaf, key)) {
      const val = leaf[key];
      if (val !== undefined && val !== false) return false;
    }
  }
  return true;
}

/** Renders a text leaf with marks and semantic spans into sanitized HTML. */
export function renderLeafToHtml(
  leaf: TextNode,
  path: Path,
  options: {
    readonly domSpec?: HtmlRenderSpec;
    readonly emitEmptyBr?: boolean;
    readonly forceLeafSpan?: boolean;
    readonly includeEditorAttrs?: boolean;
    readonly inertRemoteMedia?: boolean;
    readonly kit?: CompiledKit;
  } = {}
): string {
  const rawText = leaf.text;
  let inner = rawText
    ? escapeHtmlText(rawText)
    : options.emitEmptyBr
      ? '<br data-editor-br="true">'
      : '';

  const leafSpecFns: Array<NonNullable<HtmlRenderSpec['leaf']>> = [];
  if (options.domSpec?.leaf) leafSpecFns.push(options.domSpec.leaf);
  if (options.kit?.domLeafSpecs.length) {
    for (const fn of options.kit.domLeafSpecs) {
      if (fn !== options.domSpec?.leaf) leafSpecFns.push(fn);
    }
  }

  const hasOtherKey = !isPlainTextLeaf(leaf);
  if (!hasOtherKey && leafSpecFns.length === 0) {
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
      if (val === undefined || val === false) continue;
      if (
        (key.startsWith('comment_') && val === true) ||
        (key.startsWith('suggestion_') && val)
      ) {
        const kind = key.startsWith('comment_') ? 'comment' : 'suggestion';
        const id = key.slice(kind.length + 1).trim();
        if (id && !/\s/.test(id)) {
          idGroups[kind].push(id);
          hasSemantic = true;
        }
      } else if ((key === 'comment' || key === 'suggestion') && val === true) {
        semanticAttrs ??= {};
        semanticAttrs[`data-${key}`] = 'true';
        hasSemantic = true;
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
    for (const [markKey, tag] of LEAF_MARK_TAGS) {
      if (leaf[markKey]) inner = `<${tag}>${inner}</${tag}>`;
    }
  }

  let style: Record<string, string | number | undefined> | undefined;
  if (typeof leaf.color === 'string') style = { color: leaf.color };
  if (typeof leaf.backgroundColor === 'string') {
    style = Object.assign(style ?? {}, {
      backgroundColor: leaf.backgroundColor,
    });
  }

  const attrOpts = options.inertRemoteMedia ? INERT_ATTR_OPTS : undefined;
  let customAttrs: Record<string, string | undefined> | undefined;
  let customClass = '';
  for (const fn of leafSpecFns) {
    const spec = fn(leaf, leaf, path);
    if (spec.tags) {
      for (const t of spec.tags) {
        const safe = sanitizeTag(typeof t === 'string' ? t : t.tag, 'span');
        if (VOID_TAGS.has(safe)) continue;
        const attrs =
          typeof t === 'string'
            ? ''
            : serializeSpecAttrs(t, undefined, attrOpts);
        inner = `<${safe}${attrs}>${inner}</${safe}>`;
      }
    }
    if (spec.attrs) customAttrs = Object.assign(customAttrs ?? {}, spec.attrs);
    customClass = joinCls(customClass, spec.className);
    if (spec.style) style = Object.assign(style ?? {}, spec.style);
  }

  if (hasSemantic || style !== undefined || customAttrs || customClass) {
    inner = `<span${serializeAttrs(
      customAttrs,
      customClass || undefined,
      style,
      {
        ...(options.includeEditorAttrs ? { 'data-editor-leaf': 'true' } : {}),
        ...semanticAttrs,
      },
      attrOpts
    )}>${inner}</span>`;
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
  kit?: CompiledKit
): DOMElementSpecHint {
  if (!kit || kit.injects.length === 0) return spec;
  let attrs: Record<string, string | undefined> | undefined;
  let { className } = spec;
  let style: Record<string, string | number | undefined> | undefined;
  let modified = false;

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
    const baseProps: Record<string, unknown> = {
      ...spec.attrs,
      ...attrs,
      ...(className ? { className } : {}),
      ...(spec.style || style ? { style: { ...spec.style, ...style } } : {}),
    };
    const injectCtx: Record<string, unknown> = {
      element: el,
      node: el,
      nodeProps: baseProps,
      nodeValue:
        isObj && typeof cfg.nodeKey === 'string' ? el[cfg.nodeKey] : undefined,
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

    const fn =
      typeof cfg === 'function'
        ? cfg
        : typeof cfg.transformProps === 'function'
          ? cfg.transformProps
          : undefined;
    if (!fn) continue;

    const extra = runSafe(() => fn(injectCtx));
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) continue;

    for (const [k, v] of Object.entries(extra as Record<string, unknown>)) {
      if (
        v === undefined ||
        v === null ||
        v === false ||
        !isSafeObjectKey(k) ||
        !isSafeObjectKey(k.toLowerCase())
      ) {
        continue;
      }
      if (k === 'className' || k === 'class') {
        if (typeof v === 'string' && v) {
          className = joinCls(className ?? '', v);
          modified = true;
        }
        continue;
      }
      if (k === 'style') {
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
        continue;
      }
      const strVal =
        v === true
          ? 'true'
          : typeof v === 'string' || typeof v === 'number'
            ? String(v)
            : undefined;
      if (strVal !== undefined) {
        attrs ??= { ...spec.attrs };
        attrs[k] = strVal;
        modified = true;
      }
    }
  }

  return modified
    ? {
        ...spec,
        ...(attrs !== undefined ? { attrs } : {}),
        ...(className !== undefined ? { className } : {}),
        ...(style !== undefined ? { style } : {}),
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
  needsChildPaths: boolean
): string {
  const len = kids.length;
  const soleChild = len === 1;
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += renderNodeToHtml(
      kids[i],
      needsChildPaths ? [...path, i] : path,
      options,
      childInsideInline,
      soleChild,
      i > 0 && isTextNode(kids[i - 1])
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
  forceLeafSpan = false
): string {
  const includeEditorAttrs = options.includeEditorAttrs === true;
  if (isTextNode(node)) {
    return renderLeafToHtml(node, path, {
      domSpec: options.domSpec,
      emitEmptyBr: includeEditorAttrs && isSoleChild,
      forceLeafSpan,
      includeEditorAttrs,
      inertRemoteMedia: options.inertRemoteMedia,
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
  const overrideElementFn = options.domSpec?.element;
  const kitElementFn = options.kit?.domElementSpecs.get(el.type);
  const customElementFn = overrideElementFn ?? kitElementFn;
  const isWidgetByType = options.widgetTypes?.has(el.type);
  const hasKitInjects = Boolean(options.kit?.injects.length);
  const needsChildPaths = Boolean(
    overrideElementFn ||
    options.domSpec?.leaf ||
    (isWidgetByType === undefined && options.isWidgetElement) ||
    options.kit?.domElementSpecs.size ||
    options.kit?.domLeafSpecs.length ||
    hasKitInjects
  );

  let evaluatedKitSpec: DOMElementSpecHint | undefined;
  const fastTag = SIMPLE_BLOCK_TAGS[el.type];
  let isTrivialKitSpec = !overrideElementFn;
  if (isTrivialKitSpec && kitElementFn) {
    evaluatedKitSpec = kitElementFn(el, path);
    isTrivialKitSpec =
      !evaluatedKitSpec.attrs &&
      !evaluatedKitSpec.className &&
      !evaluatedKitSpec.style &&
      !evaluatedKitSpec.foreignSurface &&
      !evaluatedKitSpec.widget &&
      !evaluatedKitSpec.void &&
      !evaluatedKitSpec.wrappers?.length &&
      evaluatedKitSpec.tag === fastTag;
  }

  // Fast path: standard block element with no custom attrs/hooks (O(1) widgetTypes + trivial ParagraphPlugin spec)
  if (
    includeEditorAttrs &&
    fastTag &&
    isTrivialKitSpec &&
    !hasKitInjects &&
    el.align === undefined &&
    el.indent === undefined &&
    (isWidgetByType === undefined
      ? !options.isWidgetElement
      : !isWidgetByType) &&
    !schema?.isVoid(el.type)
  ) {
    const kids = el.children;
    const inner =
      kids.length === 1 &&
      isTextNode(kids[0]) &&
      !options.domSpec?.leaf &&
      !options.kit?.domLeafSpecs.length &&
      isPlainTextLeaf(kids[0])
        ? kids[0].text
          ? escapeHtmlText(kids[0].text)
          : '<br data-editor-br="true">'
        : renderChildrenHtml(
            kids,
            path,
            options,
            insideInline || INLINE_CONTENT_TAGS.has(fastTag),
            needsChildPaths
          );
    return `<${fastTag} data-editor-node="element" data-node-type="${el.type}">${inner}</${fastTag}>`;
  }

  const baseSpec =
    evaluatedKitSpec ??
    (customElementFn
      ? customElementFn(el, path)
      : defaultElementSpec(el, { insideInline, schema }));
  const spec = hasKitInjects
    ? applyKitInjectsToSpec(baseSpec, el, path, options.kit)
    : baseSpec;

  const fallbackTag =
    insideInline || schema?.isInline(el.type) ? 'span' : 'div';
  const tag = sanitizeTag(spec.tag, fallbackTag);
  const childrenHtml = renderChildrenHtml(
    el.children,
    path,
    options,
    insideInline || INLINE_CONTENT_TAGS.has(tag),
    needsChildPaths
  );

  if (!includeEditorAttrs) {
    const customStatic = options.kit?.renderStaticByType.get(el.type);
    if (customStatic) {
      return sanitizeCustom(
        customStatic.render(el, childrenHtml, customStatic.options),
        options
      );
    }
  }

  const isWidget =
    includeEditorAttrs &&
    (spec.widget === true ||
      (isWidgetByType ?? options.isWidgetElement?.(el, path) === true));
  const isVoid = spec.void === true || schema?.isVoid(el.type) === true;

  const protectedAttrs: Record<string, string | undefined> = includeEditorAttrs
    ? {
        'data-editor-node': 'element',
        'data-node-type': el.type,
        ...(typeof el.align === 'string' && VALID_ALIGNS.has(el.align)
          ? { 'data-align': el.align }
          : {}),
        ...(spec.foreignSurface
          ? { 'data-foreign-surface': spec.foreignSurface }
          : {}),
        ...(isVoid
          ? { contenteditable: 'false', 'data-editor-void': 'true' }
          : {}),
        ...(isWidget && options.resolveKey
          ? { 'data-widget-key': String(options.resolveKey(el)) }
          : {}),
      }
    : {};

  const attrOpts = options.inertRemoteMedia ? INERT_ATTR_OPTS : undefined;

  // Lane 4: Arbitrary-depth NodeKey widget hole (isolated portal container + seamless editable contentDOM)
  if (isWidget) {
    const hostTag = VOID_TAGS.has(tag) ? fallbackTag : tag;
    const contentHtml =
      !isVoid && el.children.length > 0
        ? `<span data-widget-content="true" contenteditable="${options.readOnly ? 'false' : 'true'}">${childrenHtml}</span>`
        : '';
    const rawWidgetStatic = options.renderWidgetStatic?.(el, childrenHtml);
    const widgetStaticHtml =
      rawWidgetStatic !== undefined
        ? sanitizeCustom(rawWidgetStatic, options)
        : '';
    return `<${hostTag}${serializeSpecAttrs(spec, protectedAttrs, attrOpts)}><span data-widget-portal="true" contenteditable="false">${widgetStaticHtml}</span>${contentHtml}</${hostTag}>`;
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
