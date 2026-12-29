import {
  resolveSanitizedAttrs,
  SAFE_HTML_TAGS,
  VOID_TAGS,
} from '../../core/render-spec';
import {
  decodeHtmlEntities,
  escapeHtmlAttr,
  escapeHtmlText,
  words,
} from '../../core/render-values';

type HtmlAttributes = Readonly<Record<string, string | true | undefined>>;
export type HtmlCss = Readonly<Record<string, string>>;
export interface HtmlLook {
  readonly attributes: HtmlAttributes;
  readonly css: HtmlCss;
}
export interface HtmlShape {
  readonly attributes?: HtmlAttributes;
  readonly css?: HtmlCss;
  readonly inner?: (content: string) => string;
  readonly says?: readonly string[];
  readonly tag: string;
}

/*#__PURE__*/
export const RAW_SKIP_HTML_TAGS: ReadonlySet<string> = words(
  'iframe math noembed noframes noscript object plaintext script style svg template textarea title xmp'
);
/*#__PURE__*/
export const VOID_HTML_TAGS: ReadonlySet<string> = words(
  'area base br col embed hr img input link meta param source track wbr'
);

/*#__PURE__*/
const NESTABLE_SKIP = words('math object svg template');
const FRAGILE = /^[ \t]|[ \t](?:[ \t\r\n]|$)|[\r\n][ \t]|[\t\f]/;
const ATTRIBUTE = /\s*([^\s"'/<=>]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;
const TAG = /<[a-z][^\s/<>]*(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
const FIRST_TAG = /^\s*<[a-z][\w-]*/i;
const TAG_REST = /(?:[^>"']|"[^"]*"|'[^']*')*?(?=\/?>)/y;
const ATTR_SCAN =
  /[ \t\n\f\r/]*([^ \t\n\f\r/>][^ \t\n\f\r/=>]*)[ \t\n\f\r]*(?:=[ \t\n\f\r]*(?:"([^"]*)"?|'([^']*)'?|([^ \t\n\f\r>]*)))?/y;

export const isFragile = (line: string) => FRAGILE.test(line);
export const writeText = (text: string, isRaw = false) => {
  const html = escapeHtmlText(text);
  return isRaw ? html : html.replace(/\r\n?|\n/g, '<br>');
};
export const writeCss = (css: HtmlCss) =>
  Object.entries(css)
    .map(([k, v]) => `${k}: ${v}`)
    .join('; ');

const writeAttributes = (attributes: HtmlAttributes, css: HtmlCss): string => {
  const style = writeCss(css);
  let html = '';
  for (const [k, v] of Object.entries(attributes)) {
    if (v !== undefined) {
      html += v === true ? ` ${k}` : ` ${k}="${escapeHtmlAttr(v)}"`;
    }
  }
  return style ? `${html} style="${escapeHtmlAttr(style)}"` : html;
};

export const writeElement = (
  tag: string,
  attributes: HtmlAttributes,
  css: HtmlCss,
  content: string
) => {
  const open = `<${tag}${writeAttributes(attributes, css)}>`;
  return VOID_TAGS.has(tag) ? open : `${open}${content}</${tag}>`;
};

export const addToFirstTag = (
  html: string,
  { attributes, css }: HtmlLook
): string => {
  const name = FIRST_TAG.exec(html)?.[0];
  if (!name) return html;
  TAG_REST.lastIndex = name.length;
  const own = TAG_REST.exec(html)?.[0] ?? '';
  const style = writeCss(css);
  const names = new Set<string>();
  const merged = own.replace(ATTRIBUTE, (all, key: string, value = '') => {
    names.add(key.toLowerCase());
    if (!style || key.toLowerCase() !== 'style') return all;
    return ` style="${escapeHtmlAttr(style)}; ${value.replace(/^["']|["']$/g, '').replaceAll('"', '&quot;')}"`;
  });
  const added = Object.entries(attributes).filter(([k]) => !names.has(k));
  return `${name}${merged.trimEnd()}${writeAttributes(Object.fromEntries(added), names.has('style') ? {} : css)}${html.slice(name.length + own.length)}`;
};

export const dropAttributes = (
  html: string,
  isDropped: (name: string) => boolean
) =>
  html.replace(TAG, (tag) =>
    tag.replace(ATTRIBUTE, (all, name: string) => (isDropped(name) ? '' : all))
  );

const isWs = (c: number) =>
  c === 32 || c === 9 || c === 10 || c === 12 || c === 13;

function scanTagEnd(html: string, start: number) {
  let [pos, state, quote] = [start, 0, 0];
  while (pos < html.length) {
    const c = html.charCodeAt(pos);
    pos += 1;
    if (quote) {
      if (c === quote) {
        quote = 0;
        state = 0;
      }
    } else if (c === 62) return { gt: pos - 1, isSelfClose: state === 4 };
    else if (state === 4) {
      if (c !== 47) state = isWs(c) ? 0 : 1;
    } else if (state === 2) {
      if (c === 34 || c === 39) quote = c;
      else if (!isWs(c)) state = 3;
    } else if (state === 3) {
      if (isWs(c)) state = 0;
    } else if (c === 47) state = 4;
    else if (c === 61 && state > 0) state = 2;
    else if (isWs(c)) {
      if (state === 1) state = 5;
    } else state = 1;
  }
  return { gt: -1, isSelfClose: false };
}

export function parseHtmlAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  ATTR_SCAN.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = ATTR_SCAN.exec(raw));) {
    const k = m[1].toLowerCase();
    if (k !== '__proto__' && !Object.hasOwn(attrs, k)) {
      attrs[k] = decodeHtmlEntities(m[2] ?? m[3] ?? m[4] ?? '');
    }
  }
  return attrs;
}

export interface HtmlScanHandlers {
  readonly onSkipRawTag?: (
    tag: string,
    rawAttrs: string,
    isClose: boolean
  ) => void;
  readonly onTag: (
    tag: string,
    rawAttrs: string,
    isClose: boolean,
    isSelfClose: boolean,
    hasTrailingSlash?: boolean
  ) => void;
  readonly onText: (rawText: string) => void;
  readonly skipRawTags?: ReadonlySet<string>;
  readonly voidTags?: ReadonlySet<string>;
}

const matchesTagAt = (
  html: string,
  idx: number,
  tag: string,
  close: boolean
) => {
  const start = idx + (close ? 2 : 1);
  const end = start + tag.length;
  return (
    (!close || html[idx + 1] === '/') &&
    html.slice(start, end).toLowerCase() === tag &&
    (end === html.length ||
      html[end] === '>' ||
      html[end] === '/' ||
      isWs(html.charCodeAt(end)))
  );
};

function findRawCloseEnd(html: string, from: number, tag: string): number {
  const n = html.length;
  if (tag === 'plaintext') return n;
  if (NESTABLE_SKIP.has(tag)) return scanContainer(html, from, tag);
  let [pos, state] = [from, 0];
  const isScript = tag === 'script';
  const delim = isScript ? /-->|</g : /<\//g;
  while (pos < n) {
    delim.lastIndex = pos;
    const m = delim.exec(html);
    if (!m) return n;
    const lt = m.index;
    if (m[0] === '-->') {
      state = 0;
      pos = delim.lastIndex;
    } else if (isScript && state === 0 && html.startsWith('<!--', lt)) {
      state = 1;
      pos = lt + 4;
    } else if (isScript && state === 1 && matchesTagAt(html, lt, tag, false)) {
      state = 2;
      pos = lt + 7;
    } else if (matchesTagAt(html, lt, tag, true)) {
      if (isScript && state === 2) {
        state = 1;
        pos = lt + 8;
      } else {
        const { gt } = scanTagEnd(html, lt + 2 + tag.length);
        return gt === -1 ? n : gt + 1;
      }
    } else pos = lt + (isScript ? 1 : 2);
  }
  return n;
}

function scanContainer(
  html: string,
  from: number,
  container: string,
  handlers?: HtmlScanHandlers
): number {
  const skipRawTags = handlers?.skipRawTags ?? RAW_SKIP_HTML_TAGS;
  const voidTags = handlers?.voidTags ?? VOID_HTML_TAGS;
  const foreign = container === 'svg' || container === 'math';
  const name = /<(\/?)([a-zA-Z][^ \t\n\f\r/>]*)/y;
  let [depth, i] = [1, from];
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      handlers?.onText(html.slice(i));
      break;
    }
    if (lt > i) handlers?.onText(html.slice(i, lt));
    if (html.startsWith('<!--', lt)) {
      const s = lt + 4;
      if (html.startsWith('>', s)) i = s + 1;
      else if (html.startsWith('->', s)) i = s + 2;
      else {
        const re = /--!?>/g;
        re.lastIndex = s;
        i = re.test(html) ? re.lastIndex : n;
      }
      continue;
    }
    if (foreign && html.startsWith('<![CDATA[', lt)) {
      const e = html.indexOf(']]>', lt + 9);
      i = e === -1 ? n : e + 3;
      continue;
    }
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const e = html.indexOf('>', lt + 2);
      i = e === -1 ? n : e + 1;
      continue;
    }
    name.lastIndex = lt;
    const token = name.exec(html);
    if (!token) {
      if (html[lt + 1] === '/') {
        if (lt + 2 === n) handlers?.onText(html.slice(lt));
        const e = html.indexOf('>', lt + 2);
        i = e === -1 ? n : e + 1;
      } else {
        handlers?.onText('<');
        i = lt + 1;
      }
      continue;
    }
    const isClose = !!token[1];
    const tag = token[2].toLowerCase();
    const { gt, isSelfClose: tagSelfClose } = scanTagEnd(html, name.lastIndex);
    if (gt === -1) {
      handlers?.onText(html.slice(lt));
      break;
    }
    i = gt + 1;
    const selfForeign =
      tagSelfClose && (handlers ? tag === 'svg' || tag === 'math' : foreign);
    if (!handlers) {
      if (tag === container) {
        if (isClose) depth -= 1;
        else if (!selfForeign) depth += 1;
        if (!depth) return i;
      } else if (
        !isClose &&
        !selfForeign &&
        tag !== 'noscript' &&
        skipRawTags.has(tag) &&
        !NESTABLE_SKIP.has(tag)
      ) {
        i = findRawCloseEnd(html, i, tag);
      }
      continue;
    }
    const rawAttrs = html.slice(name.lastIndex, gt);
    if (skipRawTags.has(tag)) {
      if (!isClose && !voidTags.has(tag) && !selfForeign) {
        i = findRawCloseEnd(html, i, tag);
      }
      handlers.onSkipRawTag?.(tag, rawAttrs, isClose);
      continue;
    }
    handlers.onTag(
      tag,
      rawAttrs,
      isClose,
      !isClose && voidTags.has(tag),
      !isClose && tagSelfClose
    );
  }
  return n;
}

/** Single-pass linear O(n) HTML token scanner shared by parsing and sanitization. */
export const scanHtmlTokens = (html: string, handlers: HtmlScanHandlers) => {
  scanContainer(html, 0, '', handlers);
};

const REMOTE_RE = /^(?:https?:|\/\/|\\\\)/iu;
const isRemoteMediaUrl = (raw: string) => {
  const t = raw.trim();
  return (
    Boolean(t) &&
    (REMOTE_RE.test(t) ||
      (t.includes('&') && REMOTE_RE.test(decodeHtmlEntities(t).trim())))
  );
};

const hasControlChar = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};

const inertUrlTransform = (
  lower: string,
  v: string,
  setAttr: (name: string, value: string, key?: string) => void
): boolean => {
  if (lower === 'srcset') {
    if (hasControlChar(v)) return true;
    const [safe, inert]: [string[], string[]] = [[], []];
    for (const part of v.split(',')) {
      const t = part.trim();
      if (!t) continue;
      const ws = /\s+/.exec(t);
      const url = ws ? t.slice(0, ws.index) : t;
      const desc = ws ? t.slice(ws.index + ws[0].length) : '';
      const cand = desc ? `${url} ${desc}` : url;
      if (isRemoteMediaUrl(url)) inert.push(cand);
      else if (resolveSanitizedAttrs({ href: url }).attrs.size) safe.push(cand);
    }
    if (safe.length) setAttr('srcset', safe.join(', '));
    if (inert.length) setAttr('data-inert-srcset', inert.join(', '));
    return true;
  }
  if ((lower === 'src' || lower === 'poster') && isRemoteMediaUrl(v)) {
    if (!hasControlChar(v)) {
      setAttr(`data-inert-${lower}`, v.trim());
    }
    return true;
  }
  return false;
};

/** Resolves sanitized HTML attributes, class names, and inline styles. */
const resolveHtmlAttrs = (
  attrs: Readonly<Record<string, string | undefined>> | undefined,
  className?: string,
  style?: Readonly<Record<string, string | number | undefined>>,
  protectedAttrs?: Readonly<Record<string, string | undefined>>,
  options?: { readonly inertRemoteMedia?: boolean }
) =>
  resolveSanitizedAttrs(
    attrs,
    className,
    style,
    protectedAttrs,
    options?.inertRemoteMedia === true ? inertUrlTransform : undefined
  );

/** Serializes sanitized HTML attributes, class names, and styles into an attribute string. */
export function serializeHtmlAttrs(
  attrs: Readonly<Record<string, string | undefined>> | undefined,
  className?: string,
  style?: Readonly<Record<string, string | number | undefined>>,
  protectedAttrs?: Readonly<Record<string, string | undefined>>,
  options?: { readonly inertRemoteMedia?: boolean }
): string {
  const r = resolveHtmlAttrs(attrs, className, style, protectedAttrs, options);
  let out = '';
  if (r.className) out += ` class="${escapeHtmlAttr(r.className)}"`;
  if (r.style) out += ` style="${escapeHtmlAttr(r.style)}"`;
  for (const e of r.attrs.values()) {
    out += ` ${e.name}="${escapeHtmlAttr(e.value)}"`;
  }
  return out;
}

/** Sanitizes an arbitrary HTML fragment string through the safe tag and attr allowlist. */
export function sanitizeHtmlFragment(
  html: string,
  options?: { readonly inertRemoteMedia?: boolean }
): string {
  if (!html) return '';
  let out = '';
  const open: string[] = [];
  const counts = new Map<string, number>();
  const closeThrough = (tag?: string) => {
    while (open.length) {
      const cur = open.pop();
      if (!cur) break;
      counts.set(cur, (counts.get(cur) ?? 1) - 1);
      out += `</${cur}>`;
      if (cur === tag) break;
    }
  };
  scanHtmlTokens(html, {
    onTag: (tag, rawAttrs, isClose, isSelfClose) => {
      if (!SAFE_HTML_TAGS.has(tag)) return;
      if (isClose) {
        if (counts.get(tag)) closeThrough(tag);
        return;
      }
      out += `<${tag}${serializeHtmlAttrs(parseHtmlAttrs(rawAttrs), undefined, undefined, undefined, options)}>`;
      if (!isSelfClose) {
        open.push(tag);
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    },
    onText: (t) => {
      out += escapeHtmlText(decodeHtmlEntities(t));
    },
    skipRawTags: RAW_SKIP_HTML_TAGS,
    voidTags: VOID_TAGS,
  });
  closeThrough();
  return out;
}
