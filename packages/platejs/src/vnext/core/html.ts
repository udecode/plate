import {
  parseHtmlAttrs,
  RAW_SKIP_HTML_TAGS,
  scanHtmlTokens,
} from './html-scan';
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
const URL_SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
const ALLOWED_URL_SCHEMES = new Set(['http', 'https', 'mailto', 'tel']);
const UNSAFE_CSS_VALUE_RE =
  /(?:[;{}\\]|\/\*|\*\/|!\s*important\b|(?:^|[^a-zA-Z0-9_-])(?:url|-webkit-image-set|image-set|image|src|cross-fade|attr|var|expression)\s*\(|javascript\s*:|vbscript\s*:|@import|behavior\s*:|-moz-binding)/i;

const SAFE_CSS_PROPERTIES = new Set(
  'background background-color border border-bottom border-collapse border-color border-left border-radius border-right border-style border-top border-width color direction display font-family font-size font-style font-weight height letter-spacing line-height list-style-type margin margin-bottom margin-left margin-right margin-top max-height max-width min-height min-width opacity padding padding-bottom padding-left padding-right padding-top text-align text-decoration text-indent text-transform vertical-align white-space width word-break'.split(
    ' '
  )
);

/** Safe allowlisted HTML element tag names. */
export const SAFE_HTML_TAGS = new Set(
  'a abbr article aside b bdi bdo blockquote br caption cite code col colgroup data dd del details div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p pre q s section small span strong sub summary sup table tbody td tfoot th thead time tr u ul wbr'.split(
    ' '
  )
);

/** Void HTML element tags that never emit a closing tag. */
export const VOID_TAGS = new Set('br col hr img wbr'.split(' '));
const INLINE_CONTENT_TAGS = new Set(
  'a abbr b bdi bdo cite code del em h1 h2 h3 h4 h5 h6 i ins kbd mark p q s small span strong sub sup time u'.split(
    ' '
  )
);

/** Attributes whose values are URLs and must pass URL sanitization. */
export const URL_ATTRS: ReadonlySet<string> = new Set([
  'action',
  'cite',
  'formaction',
  'href',
  'longdesc',
  'ping',
  'poster',
  'src',
  'srcdoc',
  'srcset',
  'usemap',
  'xlink:href',
  'xml:base',
]);

const REMOTE_MEDIA_URL_RE = /^(?:https?:|\/\/|\\\\)/iu;

const BLOCKED_UNTRUSTED_ATTRS = new Set([
  'background',
  'contenteditable',
  'data',
  'data-authored',
  'data-comment',
  'data-comment-id',
  'data-comment-ids',
  'data-dom-content',
  'data-dom-wrappers',
  'data-foreign-surface',
  'data-node-key',
  'data-node-type',
  'data-suggestion',
  'data-suggestion-id',
  'data-suggestion-ids',
  'dynsrc',
  'id',
  'is',
  'lowsrc',
  'name',
  'slot',
  'srcdoc',
  'xml:base',
]);

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  apos: "'",
  colon: ':',
  gt: '>',
  lt: '<',
  nbsp: ' ',
  newline: '\n',
  quot: '"',
  sol: '/',
  tab: '\t',
};

const isReservedInternalAttr = (lower: string): boolean =>
  BLOCKED_UNTRUSTED_ATTRS.has(lower) ||
  lower.startsWith('data-editor-') ||
  lower.startsWith('data-widget-') ||
  lower.startsWith('data-authored-');

function isRemoteMediaUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return false;
  if (REMOTE_MEDIA_URL_RE.test(trimmed)) return true;
  if (trimmed.includes('&')) {
    const decoded = decodeHtmlEntities(trimmed).trim();
    if (REMOTE_MEDIA_URL_RE.test(decoded)) return true;
  }
  return false;
}

const hasAsciiControl = (raw: string): boolean => {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 31 || code === 127) return true;
  }
  return false;
};

const decodeNumericEntity = (raw: string, radix: number): string => {
  const cp = Number.parseInt(raw, radix);
  if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10_ff_ff) return '';
  if (cp >= 0xd8_00 && cp <= 0xdf_ff) return '\uFFFD';
  return String.fromCodePoint(cp);
};

/** Decodes named and numeric HTML character references in O(n) time. */
export function decodeHtmlEntities(raw: string): string {
  if (!raw.includes('&')) return raw;
  return raw.replace(
    /&(?:#[xX]0*([0-9a-fA-F]{1,6});?|#0*([0-9]{1,7});?|([a-zA-Z][a-zA-Z0-9]{1,15});)/g,
    (
      full,
      hex: string | undefined,
      dec: string | undefined,
      named: string | undefined
    ) => {
      if (hex !== undefined) return decodeNumericEntity(hex, 16);
      if (dec !== undefined) return decodeNumericEntity(dec, 10);
      if (named !== undefined) {
        const lower = named.toLowerCase();
        if (Object.hasOwn(NAMED_ENTITIES, lower)) return NAMED_ENTITIES[lower];
      }
      return full;
    }
  );
}

const isSafeUrlCandidate = (candidate: string): boolean => {
  if (candidate.length === 0) return false;
  if (hasAsciiControl(candidate)) return false;
  if (
    candidate.length >= 2 &&
    (candidate.startsWith('/') || candidate.startsWith('\\')) &&
    (candidate[1] === '/' || candidate[1] === '\\')
  ) {
    return false;
  }
  if (candidate.startsWith('\\')) return false;
  const schemeMatch = URL_SCHEME_RE.exec(candidate);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (!ALLOWED_URL_SCHEMES.has(scheme)) return false;
    if (scheme === 'http' || scheme === 'https') {
      const rest = candidate.slice(schemeMatch[0].length);
      if (!rest.startsWith('//') || rest.length <= 2) return false;
    }
    return true;
  }
  if (
    candidate.startsWith('/') ||
    candidate.startsWith('#') ||
    candidate.startsWith('?') ||
    candidate.startsWith('./') ||
    candidate.startsWith('../')
  ) {
    return true;
  }
  const firstSep = candidate.search(/[/?#]/);
  const head = firstSep === -1 ? candidate : candidate.slice(0, firstSep);
  if (head.includes(':') || /\s/.test(head)) return false;
  return true;
};

// Explicit URL scheme allowlist: http, https, mailto, tel, or safe relative URLs.
/** Validates a URL against the allowlist (http, https, mailto, tel, or relative). */
export function sanitizeUrl(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  if (hasAsciiControl(raw)) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (!isSafeUrlCandidate(trimmed)) return null;
  if (trimmed.includes('&')) {
    let decoded = decodeHtmlEntities(trimmed).trim();
    if (decoded.includes('&')) {
      decoded = decodeHtmlEntities(decoded).trim();
    }
    if (!isSafeUrlCandidate(decoded)) return null;
    const firstSep = decoded.search(/[/?#]/);
    const head = firstSep === -1 ? decoded : decoded.slice(0, firstSep);
    if (head.includes('&')) return null;
  }
  return trimmed;
}

function splitSrcsetCandidates(
  raw: string
): Array<{ readonly candidate: string; readonly url: string }> {
  const out: Array<{ readonly candidate: string; readonly url: string }> = [];
  const n = raw.length;
  let i = 0;
  const isWs = (c: number) =>
    c === 32 || c === 9 || c === 10 || c === 12 || c === 13;

  while (i < n) {
    while (i < n && (isWs(raw.charCodeAt(i)) || raw.charCodeAt(i) === 44)) {
      i += 1;
    }
    if (i >= n) break;
    const urlStart = i;
    while (i < n && !isWs(raw.charCodeAt(i))) {
      i += 1;
    }
    let urlEnd = i;
    let endedWithComma = false;
    while (urlEnd > urlStart && raw.charCodeAt(urlEnd - 1) === 44) {
      urlEnd -= 1;
      endedWithComma = true;
    }
    const url = raw.slice(urlStart, urlEnd);
    let desc = '';
    if (!endedWithComma) {
      const descStart = i;
      while (i < n && raw.charCodeAt(i) !== 44) {
        i += 1;
      }
      desc = raw.slice(descStart, i).trim();
      if (i < n && raw.charCodeAt(i) === 44) {
        i += 1;
      }
    }
    if (url.length > 0) {
      out.push({
        candidate: desc.length > 0 ? `${url} ${desc}` : url,
        url,
      });
    }
  }
  return out;
}

/** Validates every candidate URL in an HTML srcset attribute. */
export function sanitizeSrcset(raw: string): string | null {
  if (typeof raw !== 'string' || hasAsciiControl(raw)) return null;
  const candidates = splitSrcsetCandidates(raw);
  if (candidates.length === 0) return null;
  for (const item of candidates) {
    if (sanitizeUrl(item.url) === null) return null;
  }
  return raw.trim();
}

/** Returns true when a CSS value contains script, URL, or injection tokens. */
export function isUnsafeCssValue(raw: string): boolean {
  if (typeof raw !== 'string') return true;
  return hasAsciiControl(raw) || UNSAFE_CSS_VALUE_RE.test(raw);
}

/** Restricts an HTML tag name to the safe element allowlist. */
export function sanitizeTag(tag: string, fallback = 'div'): string {
  const safeFallback =
    typeof fallback === 'string' &&
    SAFE_TAG_RE.test(fallback) &&
    SAFE_HTML_TAGS.has(fallback.toLowerCase())
      ? fallback.toLowerCase()
      : 'div';
  if (!tag || !SAFE_TAG_RE.test(tag)) return safeFallback;
  const lower = tag.toLowerCase();
  return SAFE_HTML_TAGS.has(lower) ? lower : safeFallback;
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

const stripCssComments = (raw: string): string => {
  if (!raw.includes('/*')) return raw;
  let out = '';
  let i = 0;
  while (i < raw.length) {
    const open = raw.indexOf('/*', i);
    if (open === -1) {
      out += raw.slice(i);
      break;
    }
    out += raw.slice(i, open);
    const close = raw.indexOf('*/', open + 2);
    if (close === -1) break;
    i = close + 2;
  }
  return out;
};

/** Parses and sanitizes a raw inline CSS style string against an allowlist. */
export function sanitizeStyleString(raw: string): string {
  if (typeof raw !== 'string') return '';
  const cleaned = stripCssComments(raw);
  let out = '';
  for (const decl of cleaned.split(';')) {
    const colon = decl.indexOf(':');
    if (colon === -1) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (!prop || !val) continue;
    if (!SAFE_CSS_PROPERTIES.has(prop) || isUnsafeCssValue(val)) continue;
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
    const prop = toKebab(key).toLowerCase();
    const strVal = String(val).trim();
    if (!SAFE_CSS_PROPERTIES.has(prop) || isUnsafeCssValue(strVal)) continue;
    out += `${prop}:${strVal};`;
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

  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined) continue;
      const lower = k.toLowerCase();
      if (
        lower.startsWith('on') ||
        !SAFE_ATTR_NAME_RE.test(k) ||
        isReservedInternalAttr(lower) ||
        lower === 'ping' ||
        lower === 'download' ||
        lower === 'popover' ||
        lower === 'popovertarget' ||
        lower === 'popovertargetaction' ||
        lower === 'srcdoc' ||
        lower === 'formaction' ||
        lower === 'xlink:href'
      ) {
        continue;
      }
      if (lower === 'class') {
        if (v) mergedClass = mergedClass ? `${mergedClass} ${v}` : v;
        continue;
      }
      if (lower === 'style') {
        const safeCss = sanitizeStyleString(v);
        if (safeCss) mergedStyle += safeCss;
        continue;
      }
      if (lower === 'srcset') {
        if (inertRemoteMedia) {
          if (hasAsciiControl(v)) continue;
          const candidates = splitSrcsetCandidates(v);
          const safeParts: string[] = [];
          const inertParts: string[] = [];
          for (const item of candidates) {
            if (isRemoteMediaUrl(item.url)) {
              inertParts.push(item.candidate);
            } else if (sanitizeUrl(item.url) !== null) {
              safeParts.push(item.candidate);
            }
          }
          if (safeParts.length > 0) {
            emitted.set('srcset', {
              name: 'srcset',
              value: safeParts.join(', '),
            });
          }
          if (inertParts.length > 0) {
            emitted.set('data-inert-srcset', {
              name: 'data-inert-srcset',
              value: inertParts.join(', '),
            });
          }
          continue;
        }
        const safeSrcset = sanitizeSrcset(v);
        if (safeSrcset === null) continue;
        emitted.set(lower, { name: lower, value: safeSrcset });
        continue;
      }
      if (
        inertRemoteMedia &&
        (lower === 'src' || lower === 'poster') &&
        isRemoteMediaUrl(v)
      ) {
        if (hasAsciiControl(v)) continue;
        const inertName = `data-inert-${lower}`;
        emitted.set(inertName, { name: inertName, value: v.trim() });
        continue;
      }
      if (URL_ATTRS.has(lower)) {
        const safeUrl = sanitizeUrl(v);
        if (safeUrl === null) continue;
        emitted.set(lower, { name: lower, value: safeUrl });
        continue;
      }
      emitted.set(lower, { name: k, value: v });
    }
  }

  if (protectedAttrs) {
    for (const [k, v] of Object.entries(protectedAttrs)) {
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
      emitted.set(lower, { name: k, value: v });
    }
  }

  return { attrs: emitted, className: mergedClass, style: mergedStyle };
}

/** Returns true for internal editor/widget/reserved attribute names that DOM patching must never strip. */
export function isProtectedEditorAttr(attrName: string): boolean {
  const lower = attrName.toLowerCase();
  return (
    isReservedInternalAttr(lower) ||
    lower === 'data-align' ||
    lower === 'data-indent'
  );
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

/** Sanitizes an arbitrary HTML fragment string with optional inertRemoteMedia rewriting in O(n). */
export function sanitizeHtmlFragmentWithOptions(
  html: string,
  options?: { readonly inertRemoteMedia?: boolean }
): string {
  if (!html) return '';
  let out = '';
  const openStack: string[] = [];

  scanHtmlTokens(html, {
    onTag: (tag, rawAttrs, isClose, isSelfClose) => {
      if (!SAFE_HTML_TAGS.has(tag)) return;
      if (isClose) {
        if (VOID_TAGS.has(tag)) return;
        const matchIdx = openStack.lastIndexOf(tag);
        if (matchIdx === -1) return;
        while (openStack.length > matchIdx) {
          out += `</${openStack.pop()}>`;
        }
        return;
      }
      const attrs = parseHtmlAttrs(rawAttrs);
      out += `<${tag}${serializeAttrs(attrs, undefined, undefined, undefined, options)}>`;
      if (!VOID_TAGS.has(tag)) {
        if (isSelfClose) {
          out += `</${tag}>`;
        } else {
          openStack.push(tag);
        }
      }
    },
    onText: (rawText) => {
      out += escapeHtmlText(decodeHtmlEntities(rawText));
    },
    skipRawTags: RAW_SKIP_HTML_TAGS,
    voidTags: VOID_TAGS,
  });

  while (openStack.length > 0) {
    out += `</${openStack.pop()}>`;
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
      const rawLvl = Number(el.level);
      const lvl = Number.isFinite(rawLvl)
        ? Math.min(6, Math.max(1, Math.floor(rawLvl)))
        : 1;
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
    case 'codeBlock':
    case 'code_block':
    case 'code-block': {
      return { tag: 'pre' };
    }
    case 'codeLine':
    case 'code_line':
    case 'code-line': {
      return { tag: 'code' };
    }
    case 'table': {
      return { tag: 'table' };
    }
    case 'tableRow':
    case 'table-row':
    case 'tr': {
      return { tag: 'tr' };
    }
    case 'tableCell':
    case 'tableHeader':
    case 'table-cell':
    case 'table-header':
    case 'td':
    case 'th': {
      const cs =
        typeof el.colSpan === 'number' && Number.isFinite(el.colSpan)
          ? Math.min(1000, Math.floor(el.colSpan))
          : 1;
      const rs =
        typeof el.rowSpan === 'number' && Number.isFinite(el.rowSpan)
          ? Math.min(1000, Math.floor(el.rowSpan))
          : 1;
      const tag =
        el.type === 'th' ||
        el.type === 'tableHeader' ||
        el.type === 'table-header'
          ? 'th'
          : 'td';
      return {
        attrs: {
          ...(cs > 1 ? { colspan: String(cs) } : {}),
          ...(rs > 1 ? { rowspan: String(rs) } : {}),
        },
        tag,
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
  let inner =
    rawText.length === 0
      ? options.emitEmptyBr
        ? '<br data-editor-br="true">'
        : ''
      : escapeHtmlText(rawText);

  const leafSpecFns: Array<NonNullable<HtmlRenderSpec['leaf']>> = [];
  if (options.domSpec?.leaf) leafSpecFns.push(options.domSpec.leaf);
  if (options.kit?.domLeafSpecs.length) {
    for (const fn of options.kit.domLeafSpecs) {
      if (fn !== options.domSpec?.leaf) leafSpecFns.push(fn);
    }
  }

  let hasOtherKey = false;
  for (const key in leaf) {
    if (key !== 'text' && Object.hasOwn(leaf, key)) {
      const val = leaf[key];
      if (val !== undefined && val !== false) {
        hasOtherKey = true;
        break;
      }
    }
  }
  if (!hasOtherKey && leafSpecFns.length === 0) {
    return options.forceLeafSpan &&
      options.includeEditorAttrs &&
      rawText.length > 0
      ? `<span data-editor-leaf="true">${inner}</span>`
      : inner;
  }

  // Lane 2: DOM-owned semantic attribute spans (multi-id comments, suggestions, marks)
  let semanticAttrs: Record<string, string> | undefined;
  let commentIds: string[] | undefined;
  let suggestionIds: string[] | undefined;
  let hasSemantic = false;
  if (hasOtherKey) {
    for (const key in leaf) {
      if (key === 'text' || !Object.hasOwn(leaf, key)) continue;
      const val = leaf[key];
      if (val === undefined || val === false) continue;
      if (key.startsWith('comment_') && val === true) {
        const cid = key.slice('comment_'.length).trim();
        if (cid.length > 0 && !/\s/.test(cid)) {
          commentIds ??= [];
          commentIds.push(cid);
          hasSemantic = true;
        }
      } else if (key.startsWith('suggestion_') && val) {
        const sid = key.slice('suggestion_'.length).trim();
        if (sid.length > 0 && !/\s/.test(sid)) {
          suggestionIds ??= [];
          suggestionIds.push(sid);
          hasSemantic = true;
        }
      } else if (key === 'comment' && val === true) {
        semanticAttrs ??= {};
        semanticAttrs['data-comment'] = 'true';
        hasSemantic = true;
      } else if (key === 'suggestion' && val === true) {
        semanticAttrs ??= {};
        semanticAttrs['data-suggestion'] = 'true';
        hasSemantic = true;
      }
    }
    if (commentIds && commentIds.length > 0) {
      semanticAttrs ??= {};
      semanticAttrs['data-comment'] = 'true';
      semanticAttrs['data-comment-id'] = commentIds[0];
      if (commentIds.length > 1) {
        semanticAttrs['data-comment-ids'] = commentIds.join(' ');
      }
    }
    if (suggestionIds && suggestionIds.length > 0) {
      semanticAttrs ??= {};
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
  }

  let style: Record<string, string | number | undefined> | undefined;
  if (typeof leaf.color === 'string') {
    style ??= {};
    style.color = leaf.color;
  }
  if (typeof leaf.backgroundColor === 'string') {
    style ??= {};
    style.backgroundColor = leaf.backgroundColor;
  }

  const attrOpts = options.inertRemoteMedia
    ? { inertRemoteMedia: true }
    : undefined;
  let customAttrs: Record<string, string | undefined> | undefined;
  let customClass = '';
  for (const fn of leafSpecFns) {
    const spec = fn(leaf, leaf, path);
    if (spec.tags) {
      for (const t of spec.tags) {
        if (typeof t === 'string') {
          const safe = sanitizeTag(t, 'span');
          if (VOID_TAGS.has(safe)) continue;
          inner = `<${safe}>${inner}</${safe}>`;
        } else {
          const safe = sanitizeTag(t.tag, 'span');
          if (VOID_TAGS.has(safe)) continue;
          inner = `<${safe}${serializeAttrs(t.attrs, t.className, t.style, undefined, attrOpts)}>${inner}</${safe}>`;
        }
      }
    }
    if (spec.attrs) {
      customAttrs = customAttrs
        ? { ...customAttrs, ...spec.attrs }
        : { ...spec.attrs };
    }
    if (spec.className) {
      customClass = customClass
        ? `${customClass} ${spec.className}`
        : spec.className;
    }
    if (spec.style) {
      style = style ? { ...style, ...spec.style } : { ...spec.style };
    }
  }

  const hasCustomSpan =
    hasSemantic || style !== undefined || Boolean(customAttrs || customClass);

  if (hasCustomSpan) {
    const protectedAttrs: Record<string, string | undefined> = {
      ...(options.includeEditorAttrs ? { 'data-editor-leaf': 'true' } : {}),
      ...semanticAttrs,
    };
    inner = `<span${serializeAttrs(customAttrs, customClass || undefined, style, protectedAttrs, attrOpts)}>${inner}</span>`;
  }

  return inner;
}

const SIMPLE_BLOCK_TAGS: Readonly<Record<string, string>> = Object.assign(
  Object.create(null) as Record<string, string>,
  {
    blockquote: 'blockquote',
    code_block: 'pre',
    h1: 'h1',
    h2: 'h2',
    h3: 'h3',
    h4: 'h4',
    h5: 'h5',
    h6: 'h6',
    li: 'li',
    ol: 'ol',
    p: 'p',
    paragraph: 'p',
    table: 'table',
    tr: 'tr',
    ul: 'ul',
  }
);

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
    const rawInject = entry.inject;
    const nodePropsCfg = rawInject.nodeProps as
      | ((ctx: Record<string, unknown>) => unknown)
      | {
          readonly nodeKey?: string;
          readonly query?: (ctx: Record<string, unknown>) => boolean;
          readonly transformProps?: (ctx: Record<string, unknown>) => unknown;
        }
      | undefined;
    if (!nodePropsCfg) continue;

    const nodeKey =
      typeof nodePropsCfg === 'object' &&
      typeof nodePropsCfg.nodeKey === 'string'
        ? nodePropsCfg.nodeKey
        : undefined;
    const nodeValue = nodeKey !== undefined ? el[nodeKey] : undefined;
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
      nodeValue,
      path,
      props: baseProps,
    };

    if (
      typeof nodePropsCfg === 'object' &&
      typeof nodePropsCfg.query === 'function'
    ) {
      let matched = false;
      try {
        matched = Boolean(nodePropsCfg.query(injectCtx));
      } catch {
        matched = false;
      }
      if (!matched) continue;
    }

    const fn =
      typeof nodePropsCfg === 'function'
        ? nodePropsCfg
        : typeof nodePropsCfg.transformProps === 'function'
          ? nodePropsCfg.transformProps
          : undefined;
    if (!fn) continue;

    let extra: unknown;
    try {
      extra = fn(injectCtx);
    } catch {
      continue;
    }
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) continue;

    for (const [k, v] of Object.entries(extra as Record<string, unknown>)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'className' || k === 'class') {
        if (typeof v === 'string' && v.length > 0) {
          className = className ? `${className} ${v}` : v;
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
            if (typeof sv === 'string' || typeof sv === 'number') {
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

  if (!modified) return spec;
  return {
    ...spec,
    ...(attrs !== undefined ? { attrs } : {}),
    ...(className !== undefined ? { className } : {}),
    ...(style !== undefined ? { style } : {}),
  };
}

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
  const isWidgetByType = options.widgetTypes
    ? options.widgetTypes.has(el.type)
    : undefined;
  const hasKitInjects = Boolean(options.kit?.injects.length);
  const needsChildPaths = Boolean(
    options.domSpec?.element ||
    options.domSpec?.leaf ||
    (isWidgetByType === undefined && options.isWidgetElement) ||
    options.kit?.domElementSpecs.size ||
    options.kit?.domLeafSpecs.length ||
    hasKitInjects
  );

  let evaluatedKitSpec: DOMElementSpecHint | undefined;
  const isTrivialKitSpec = (() => {
    if (overrideElementFn) return false;
    if (!kitElementFn) return true;
    evaluatedKitSpec = kitElementFn(el, path);
    return (
      !evaluatedKitSpec.attrs &&
      !evaluatedKitSpec.className &&
      !evaluatedKitSpec.style &&
      !evaluatedKitSpec.foreignSurface &&
      !evaluatedKitSpec.widget &&
      !evaluatedKitSpec.void &&
      !evaluatedKitSpec.wrappers?.length &&
      evaluatedKitSpec.tag ===
        (Object.hasOwn(SIMPLE_BLOCK_TAGS, el.type)
          ? SIMPLE_BLOCK_TAGS[el.type]
          : undefined)
    );
  })();

  // Fast path: standard block element with no custom attrs/hooks (O(1) widgetTypes + trivial ParagraphPlugin spec)
  if (
    includeEditorAttrs &&
    isTrivialKitSpec &&
    !hasKitInjects &&
    (isWidgetByType === undefined
      ? !options.isWidgetElement
      : !isWidgetByType) &&
    !schema?.isVoid(el.type)
  ) {
    const fastTag = Object.hasOwn(SIMPLE_BLOCK_TAGS, el.type)
      ? SIMPLE_BLOCK_TAGS[el.type]
      : undefined;
    if (fastTag && el.align === undefined && el.indent === undefined) {
      const kids = el.children;
      const len = kids.length;
      // Ultra-fast single plain-text leaf path (95% of paragraphs in 10k-block mounts: zero recursion/alloc)
      if (
        len === 1 &&
        isTextNode(kids[0]) &&
        !options.domSpec?.leaf &&
        !options.kit?.domLeafSpecs.length
      ) {
        const leaf = kids[0];
        let plain = true;
        for (const k in leaf) {
          if (k !== 'text' && Object.hasOwn(leaf, k)) {
            const v = leaf[k];
            if (v !== undefined && v !== false) {
              plain = false;
              break;
            }
          }
        }
        if (plain) {
          const inner =
            leaf.text.length === 0
              ? '<br data-editor-br="true">'
              : escapeHtmlText(leaf.text);
          return `<${fastTag} data-editor-node="element" data-node-type="${el.type}">${inner}</${fastTag}>`;
        }
      }
      const childInsideInline =
        insideInline || INLINE_CONTENT_TAGS.has(fastTag);
      const soleChild = len === 1;
      let childrenHtml = '';
      for (let i = 0; i < len; i += 1) {
        const prevWasText = i > 0 && isTextNode(kids[i - 1]);
        childrenHtml += renderNodeToHtml(
          kids[i],
          needsChildPaths ? [...path, i] : path,
          options,
          childInsideInline,
          soleChild,
          prevWasText
        );
      }
      return `<${fastTag} data-editor-node="element" data-node-type="${el.type}">${childrenHtml}</${fastTag}>`;
    }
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
  const childInsideInline = insideInline || INLINE_CONTENT_TAGS.has(tag);

  let childrenHtml = '';
  const soleChild = el.children.length === 1;
  for (let i = 0; i < el.children.length; i += 1) {
    const prevWasText = i > 0 && isTextNode(el.children[i - 1]);
    childrenHtml += renderNodeToHtml(
      el.children[i],
      needsChildPaths ? [...path, i] : path,
      options,
      childInsideInline,
      soleChild,
      prevWasText
    );
  }

  if (!includeEditorAttrs) {
    const customStatic = options.kit?.renderStaticByType.get(el.type);
    if (customStatic) {
      const rendered = customStatic.render(
        el,
        childrenHtml,
        customStatic.options
      );
      return options.sanitizeCustomHtml
        ? options.sanitizeCustomHtml(rendered)
        : escapeHtmlText(rendered);
    }
  }

  const isWidget =
    includeEditorAttrs &&
    (spec.widget === true ||
      (isWidgetByType !== undefined
        ? isWidgetByType
        : options.isWidgetElement?.(el, path) === true));

  const isVoid = spec.void === true || schema?.isVoid(el.type) === true;

  const alignAttr =
    typeof el.align === 'string' &&
    (el.align === 'left' ||
      el.align === 'center' ||
      el.align === 'right' ||
      el.align === 'justify')
      ? el.align
      : undefined;

  const protectedAttrs: Record<string, string | undefined> = includeEditorAttrs
    ? {
        'data-editor-node': 'element',
        'data-node-type': el.type,
        ...(alignAttr ? { 'data-align': alignAttr } : {}),
        ...(spec.foreignSurface
          ? { 'data-foreign-surface': spec.foreignSurface }
          : {}),
        ...(isVoid
          ? { contenteditable: 'false', 'data-editor-void': 'true' }
          : {}),
        ...(isWidget
          ? {
              ...(isVoid ? { contenteditable: 'false' } : {}),
              ...(options.resolveKey
                ? {
                    'data-widget-key': String(options.resolveKey(el)),
                  }
                : {}),
            }
          : {}),
      }
    : {};

  const attrOpts = options.inertRemoteMedia
    ? { inertRemoteMedia: true }
    : undefined;

  // Lane 4: Arbitrary-depth NodeKey widget hole (isolated portal container + seamless editable contentDOM)
  if (isWidget) {
    const hostTag = VOID_TAGS.has(tag) ? fallbackTag : tag;
    const attrs = serializeAttrs(
      spec.attrs,
      spec.className,
      spec.style,
      protectedAttrs,
      attrOpts
    );
    const hasEditableChildren = !isVoid && el.children.length > 0;
    const contentHtml = hasEditableChildren
      ? `<span data-widget-content="true" contenteditable="${options.readOnly ? 'false' : 'true'}">${childrenHtml}</span>`
      : '';
    const rawWidgetStatic = options.renderWidgetStatic?.(el, childrenHtml);
    const widgetStaticHtml =
      rawWidgetStatic !== undefined
        ? options.sanitizeCustomHtml
          ? options.sanitizeCustomHtml(rawWidgetStatic)
          : escapeHtmlText(rawWidgetStatic)
        : '';
    return `<${hostTag}${attrs}><span data-widget-portal="true" contenteditable="false">${widgetStaticHtml}</span>${contentHtml}</${hostTag}>`;
  }

  const validWrappers = Array.isArray(spec.wrappers)
    ? spec.wrappers.filter((w) => !VOID_TAGS.has(sanitizeTag(w.tag, 'div')))
    : [];
  const hasWrappers = validWrappers.length > 0;
  const attrs = serializeAttrs(
    spec.attrs,
    spec.className,
    spec.style,
    hasWrappers && includeEditorAttrs
      ? { ...protectedAttrs, 'data-dom-wrappers': 'true' }
      : protectedAttrs,
    attrOpts
  );

  if (VOID_TAGS.has(tag)) {
    return `<${tag}${attrs}>`;
  }

  if (hasWrappers) {
    let inner = childrenHtml;
    for (let i = validWrappers.length - 1; i >= 0; i -= 1) {
      const w = validWrappers[i];
      const wTag = sanitizeTag(w.tag, 'div');
      const wProtected =
        i === validWrappers.length - 1 && includeEditorAttrs
          ? { 'data-dom-content': 'true' }
          : undefined;
      const wAttrs = serializeAttrs(
        w.attrs,
        w.className,
        w.style,
        wProtected,
        attrOpts
      );
      inner = `<${wTag}${wAttrs}>${inner}</${wTag}>`;
    }
    return `<${tag}${attrs}>${inner}</${tag}>`;
  }

  return `<${tag}${attrs}>${childrenHtml}</${tag}>`;
}
