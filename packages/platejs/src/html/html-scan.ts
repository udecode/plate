export const hasAsciiControl = (raw: string, includeC1 = false): boolean => {
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 31 || (code >= 127 && code <= (includeC1 ? 159 : 127))) {
      return true;
    }
  }
  return false;
};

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

export const LEAF_MARK_TAGS = Object.entries({
  code: 'code',
  bold: 'strong',
  italic: 'em',
  underline: 'u',
  strikethrough: 's',
  superscript: 'sup',
  subscript: 'sub',
  highlight: 'mark',
});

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

/** Tags whose inner content is raw text or non-document markup skipped during scanning. */
export const RAW_SKIP_HTML_TAGS: ReadonlySet<string> = words(
  'iframe math noembed noframes noscript object plaintext script style svg template textarea title xmp'
);

/** HTML void tags that never take a closing tag. */
export const VOID_HTML_TAGS: ReadonlySet<string> = words(
  'area base br col embed hr img input link meta param source track wbr'
);

function isWsChar(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}

const isForeignTag = (tag: string): boolean => tag === 'svg' || tag === 'math';
const NESTABLE_SKIP_TAGS = words('math object svg template');

function scanTagEnd(
  html: string,
  start: number
): { readonly gt: number; readonly isSelfClose: boolean } {
  const n = html.length;
  let pos = start;
  let state = 0;
  let quote = 0;

  while (pos < n) {
    const c = html.charCodeAt(pos);
    if (quote !== 0) {
      if (c === quote) {
        quote = 0;
        state = 0;
      }
    } else if (c === 62) {
      return { gt: pos, isSelfClose: state === 4 };
    } else if (state === 4) {
      if (c !== 47) state = isWsChar(c) ? 0 : 1;
    } else if (state === 2) {
      if (c === 34 || c === 39) quote = c;
      else if (!isWsChar(c)) state = 3;
    } else if (state === 3) {
      if (isWsChar(c)) state = 0;
    } else if (c === 47) {
      state = 4;
    } else if (c === 61 && state > 0) {
      state = 2;
    } else if (isWsChar(c)) {
      if (state === 1) state = 5;
    } else {
      state = 1;
    }
    pos += 1;
  }
  return { gt: -1, isSelfClose: false };
}

function findHtmlCommentEnd(html: string, start: number): number {
  const n = html.length;
  if (start >= n) return n;
  // HTML5 abrupt comment closings: `<!-->` and `<!--->`
  if (html.startsWith('>', start)) return start + 1;
  if (html.startsWith('->', start)) return start + 2;
  const end = /--!?>/g;
  end.lastIndex = start;
  if (end.test(html)) return end.lastIndex;
  return n;
}

/** Visits every attribute occurrence in an HTML tag attribute slice in source order. */
export function forEachHtmlAttr(
  raw: string,
  onAttr: (name: string, value: string) => boolean | void
): void {
  // Sticky matching stops at the first unconsumed '>'. A leading '=' belongs
  // to the name. An unterminated quoted value consumes the rest of the slice.
  const attribute =
    /[ \t\n\f\r/]*([^ \t\n\f\r/>][^ \t\n\f\r/=>]*)[ \t\n\f\r]*(?:=[ \t\n\f\r]*(?:"([^"]*)"?|'([^']*)'?|([^ \t\n\f\r>]*)))?/y;
  let match: RegExpExecArray | null;
  while ((match = attribute.exec(raw))) {
    const [, key, doubleQuoted, singleQuoted, unquoted] = match;
    const value = doubleQuoted ?? singleQuoted ?? unquoted ?? '';
    if (onAttr(key.toLowerCase(), decodeHtmlEntities(value)) === false) return;
  }
}

/** Parses an HTML tag attribute slice into a first-wins lowercase-keyed map with decoded entity values. */
export function parseHtmlAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  forEachHtmlAttr(raw, (key, val) => {
    if (key === '__proto__' || Object.hasOwn(attrs, key)) return;
    attrs[key] = val;
  });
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

function skipSpecialLt(html: string, lt: number, allowCdata = false): number {
  const n = html.length;
  if (html.startsWith('<!--', lt)) return findHtmlCommentEnd(html, lt + 4);
  if (allowCdata && html.startsWith('<![CDATA[', lt)) {
    const end = html.indexOf(']]>', lt + 9);
    return end === -1 ? n : end + 3;
  }
  if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
    return skipInvalidClose(html, lt);
  }
  return -1;
}

function matchesTagAt(
  html: string,
  idx: number,
  tag: string,
  close: boolean
): boolean {
  const start = idx + (close ? 2 : 1);
  const end = start + tag.length;
  return (
    (!close || html[idx + 1] === '/') &&
    html.slice(start, end).toLowerCase() === tag &&
    (end === html.length ||
      html[end] === '>' ||
      html[end] === '/' ||
      isWsChar(html.charCodeAt(end)))
  );
}

function skipInvalidClose(html: string, lt: number) {
  const end = html.indexOf('>', lt + 2);
  return end === -1 ? html.length : end + 1;
}

/**
 * Finds the index immediately after `</tag ...>` while inside a raw-text or skipped container tag.
 * Raw-text tags (`<script>`, `<style>`, etc.) ignore comments and quotes so literals like `"<!--"`
 * never truncate HTML, while nestable containers (`<template>`, `<svg>`, `<math>`) track nesting depth.
 */
function findRawClosingTagEnd(html: string, from: number, tag: string): number {
  const n = html.length;
  if (tag === 'plaintext') return n;
  if (NESTABLE_SKIP_TAGS.has(tag)) return scanContainer(html, from, tag);
  let pos = from;
  // HTML5 §13.2.5.17-31 for <script>: 0 = data, 1 = escaped, 2 = double-escaped
  let state = 0;
  const isScript = tag === 'script';
  const delimiter = isScript ? /-->|</g : /<\//g;
  while (pos < n) {
    delimiter.lastIndex = pos;
    const match = delimiter.exec(html);
    if (!match) return n;
    const nextLt = match.index;
    if (match[0] === '-->') {
      state = 0;
      pos = delimiter.lastIndex;
      continue;
    }
    if (isScript && state === 0 && html.startsWith('<!--', nextLt)) {
      state = 1;
      pos = nextLt + 4;
    } else if (
      isScript &&
      state === 1 &&
      matchesTagAt(html, nextLt, tag, false)
    ) {
      state = 2;
      pos = nextLt + 7;
    } else if (matchesTagAt(html, nextLt, tag, true)) {
      if (isScript && state === 2) {
        state = 1;
        pos = nextLt + 8;
      } else {
        const { gt } = scanTagEnd(html, nextLt + 2 + tag.length);
        return gt === -1 ? n : gt + 1;
      }
    } else {
      pos = nextLt + (isScript ? 1 : 2);
    }
  }
  return n;
}

/** Single-pass linear O(n) HTML token scanner shared by import parsing and fragment sanitization. */
export function scanHtmlTokens(html: string, handlers: HtmlScanHandlers): void {
  scanContainer(html, 0, '', handlers);
}

function scanContainer(
  html: string,
  from: number,
  container: string,
  handlers?: HtmlScanHandlers
): number {
  const skipRawTags = handlers?.skipRawTags ?? RAW_SKIP_HTML_TAGS;
  const voidTags = handlers?.voidTags ?? VOID_HTML_TAGS;
  const foreign = isForeignTag(container);
  const name = /<(\/?)([a-zA-Z][^ \t\n\f\r/>]*)/y;
  let depth = 1;
  let i = from;
  const n = html.length;

  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      handlers?.onText(html.slice(i));
      break;
    }
    if (lt > i) {
      handlers?.onText(html.slice(i, lt));
    }

    const specialEnd = skipSpecialLt(html, lt, foreign);
    if (specialEnd !== -1) {
      i = specialEnd;
      continue;
    }

    name.lastIndex = lt;
    const token = name.exec(html);
    if (!token) {
      if (html[lt + 1] === '/') {
        if (lt + 2 === n) handlers?.onText(html.slice(lt));
        i = skipInvalidClose(html, lt);
      } else {
        handlers?.onText('<');
        i = lt + 1;
      }
      continue;
    }
    const isClose = !!token[1];
    const tag = token[2].toLowerCase();
    const attrStart = name.lastIndex;
    const { gt, isSelfClose: tagSelfClose } = scanTagEnd(html, attrStart);
    if (gt === -1) {
      handlers?.onText(html.slice(lt));
      break;
    }
    i = gt + 1;
    const selfClosingForeign =
      tagSelfClose && (handlers ? isForeignTag(tag) : foreign);
    if (!handlers) {
      if (tag === container) {
        if (isClose) depth -= 1;
        else if (!selfClosingForeign) depth += 1;
        if (!depth) return i;
      } else if (
        !isClose &&
        !selfClosingForeign &&
        tag !== 'noscript' &&
        skipRawTags.has(tag) &&
        !NESTABLE_SKIP_TAGS.has(tag)
      ) {
        i = findRawClosingTagEnd(html, i, tag);
      }
      continue;
    }
    const rawAttrs = html.slice(attrStart, gt);
    const isSelfClose = !isClose && voidTags.has(tag);

    if (skipRawTags.has(tag)) {
      // HTML raw-text tags ignore trailing `/` (e.g. `<script/>`), while foreign XML roots (`<svg/>`, `<math/>`) self-close.
      if (!isClose && !voidTags.has(tag) && !selfClosingForeign) {
        i = findRawClosingTagEnd(html, i, tag);
      }
      handlers.onSkipRawTag?.(tag, rawAttrs, isClose);
      continue;
    }

    handlers.onTag(
      tag,
      rawAttrs,
      isClose,
      isSelfClose,
      !isClose && tagSelfClose
    );
  }
  return n;
}
