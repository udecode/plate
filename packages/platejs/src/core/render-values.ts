export const hasAsciiControl = (raw: string, includeC1 = false): boolean => {
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 31 || (code >= 127 && code <= (includeC1 ? 159 : 127))) {
      return true;
    }
  }
  return false;
};

const UNSAFE_CSS_VALUE_RE =
  /(?:[;{}\\]|\/\*|\*\/|!\s*important\b|(?:^|[^a-zA-Z0-9_-])(?:url|-webkit-image-set|image-set|image|src|cross-fade|attr|var|expression)\s*\(|javascript\s*:|vbscript\s*:|@import|behavior\s*:|-moz-binding)/i;

/** Returns true when a CSS value contains script, URL, or injection tokens. */
export function isUnsafeCssValue(raw: string): boolean {
  return (
    typeof raw !== 'string' ||
    hasAsciiControl(raw) ||
    UNSAFE_CSS_VALUE_RE.test(raw)
  );
}

export const urlHead = (s: string): string => {
  const idx = s.search(/[/?#]/);
  return idx === -1 ? s : s.slice(0, idx);
};

export function decodeUrlEntities(raw: string, maxPasses = 5): string {
  let cur = raw;
  for (let i = 0; i < maxPasses && cur.includes('&'); i++) {
    const next = decodeHtmlEntities(cur);
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

export const stripCssComments = (raw: string): string =>
  raw.includes('/*') ? raw.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '') : raw;

// Callers reject ASCII controls before scanning, leaving space as the only HTML whitespace.
export function splitSrcsetCandidates(
  raw: string
): Array<{ descriptor: string; url: string }> {
  const out: Array<{ descriptor: string; url: string }> = [];
  let i = 0;
  while (i < raw.length) {
    while (raw[i] === ' ' || raw[i] === ',') i += 1;
    if (i === raw.length) break;
    const start = i;
    while (i < raw.length && raw[i] !== ' ') i += 1;
    let end = i;
    while (raw[end - 1] === ',') end -= 1;
    let descriptor = '';
    if (end === i) {
      const comma = raw.indexOf(',', i);
      descriptor = raw.slice(i, comma === -1 ? raw.length : comma).trim();
      i = comma === -1 ? raw.length : comma + 1;
    }
    out.push({ descriptor, url: raw.slice(start, end) });
  }
  return out;
}

export const words = (s: string): Set<string> => new Set(s.split(' '));

export function tagMap(identity: string, aliases: Record<string, string>) {
  const tags = Object.assign(
    Object.create(null) as Record<string, string>,
    aliases
  );
  for (const key of identity.split(' ')) tags[key] = key;
  return tags;
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  AMP: '&',
  Colon: '\u2237',
  GT: '>',
  LT: '<',
  NewLine: '\n',
  QUOT: '"',
  Tab: '\t',
  amp: '&',
  apos: "'",
  ast: '*',
  bsol: '\\',
  colon: ':',
  commat: '@',
  excl: '!',
  gt: '>',
  lbrace: '{',
  lcub: '{',
  lpar: '(',
  lt: '<',
  midast: '*',
  nbsp: ' ',
  newline: '\n',
  quot: '"',
  rbrace: '}',
  rcub: '}',
  rpar: ')',
  semi: ';',
  sol: '/',
  tab: '\t',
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
    /&(?:#[xX]0*([0-9a-fA-F]{1,6});?|#0*([0-9]{1,7});?|([a-zA-Z][a-zA-Z0-9]{1,15});|(amp|AMP|lt|LT|gt|GT|quot|QUOT|nbsp)(?![a-zA-Z0-9=]))/g,
    (
      full,
      hex: string | undefined,
      dec: string | undefined,
      named: string | undefined,
      legacy: string | undefined
    ) => {
      if (hex !== undefined) return decodeNumericEntity(hex, 16);
      if (dec !== undefined) return decodeNumericEntity(dec, 10);
      const key = named ?? legacy;
      return key !== undefined && Object.hasOwn(NAMED_ENTITIES, key)
        ? NAMED_ENTITIES[key]
        : full;
    }
  );
}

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

const GRAPHEME_SEGMENTER: Intl.Segmenter | null =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

/** Returns UTF-16 length of the grapheme cluster adjacent to `offset` in `forward` direction. */
export function graphemeStep(
  text: string,
  offset: number,
  forward: boolean
): number {
  if (forward ? offset >= text.length : offset <= 0) return 0;
  const seg = GRAPHEME_SEGMENTER?.segment(
    forward ? text.slice(offset) : text.slice(0, offset)
  ).containing(forward ? 0 : offset - 1);
  if (seg) {
    return Math.min(
      forward ? text.length - offset : offset,
      seg.segment.length
    );
  }
  return (text.codePointAt(forward ? offset : offset - 2) ?? 0) > 0xff_ff
    ? 2
    : 1;
}
