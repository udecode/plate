const words = (s: string): ReadonlySet<string> => new Set(s.split(' '));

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
export const RAW_SKIP_HTML_TAGS = words(
  'iframe math noembed noframes noscript object plaintext script style svg template textarea title xmp'
);

/** HTML void tags that never take a closing tag. */
export const VOID_HTML_TAGS = words(
  'area base br col embed hr img input link meta param source track wbr'
);

function isWsChar(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}

function isAsciiAlpha(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 65 && code <= 90);
}

function scanTagNameEnd(html: string, start: number): number {
  const n = html.length;
  let pos = start;
  while (pos < n) {
    const c = html.charCodeAt(pos);
    if (isWsChar(c) || c === 47 || c === 62) break;
    pos += 1;
  }
  return pos;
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
    } else if (state === 4) {
      if (c === 62) return { gt: pos, isSelfClose: true };
      if (c !== 47) state = isWsChar(c) ? 0 : 1;
    } else if (c === 62) {
      return { gt: pos, isSelfClose: false };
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
    } else if (state !== 1) {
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
  let pos = start;
  while (pos < n) {
    const dash = html.indexOf('--', pos);
    if (dash === -1) return n;
    let end = dash + 2;
    while (end < n && html.charCodeAt(end) === 45) end += 1;
    if (html.startsWith('>', end)) return end + 1;
    if (html.startsWith('!>', end)) return end + 2;
    pos = end;
  }
  return n;
}

/** Visits every attribute occurrence in an HTML tag attribute slice in source order. */
export function forEachHtmlAttr(
  raw: string,
  onAttr: (name: string, value: string) => boolean | void
): void {
  let i = 0;
  const n = raw.length;
  while (i < n) {
    while (i < n && (isWsChar(raw.charCodeAt(i)) || raw.charCodeAt(i) === 47)) {
      i += 1;
    }
    if (i >= n) break;
    const kStart = i;
    if (raw.charCodeAt(i) === 61) i += 1;
    while (i < n) {
      const c = raw.charCodeAt(i);
      if (isWsChar(c) || c === 61 || c === 47 || c === 62) break;
      i += 1;
    }
    if (i === kStart) break;
    const key = raw.slice(kStart, i).toLowerCase();
    while (i < n && isWsChar(raw.charCodeAt(i))) i += 1;
    let val = '';
    if (i < n && raw.charCodeAt(i) === 61) {
      i += 1;
      while (i < n && isWsChar(raw.charCodeAt(i))) i += 1;
      if (i < n && (raw.charCodeAt(i) === 34 || raw.charCodeAt(i) === 39)) {
        const q = raw[i];
        i += 1;
        const end = raw.indexOf(q, i);
        val = end === -1 ? raw.slice(i) : raw.slice(i, end);
        i = end === -1 ? n : end + 1;
      } else {
        const vStart = i;
        while (
          i < n &&
          !isWsChar(raw.charCodeAt(i)) &&
          raw.charCodeAt(i) !== 62
        ) {
          i += 1;
        }
        val = raw.slice(vStart, i);
      }
    }
    if (onAttr(key, decodeHtmlEntities(val)) === false) return;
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
    const end = html.indexOf('>', lt + 2);
    return end === -1 ? n : end + 1;
  }
  return -1;
}

function isTagBoundaryChar(html: string, idx: number): boolean {
  if (idx >= html.length) return true;
  const ch = html.charCodeAt(idx);
  return ch === 62 || ch === 47 || isWsChar(ch);
}

function matchesTagAt(
  html: string,
  idx: number,
  tag: string,
  close: boolean
): boolean {
  const start = idx + (close ? 2 : 1);
  return (
    (!close || html.charCodeAt(idx + 1) === 47) &&
    start + tag.length <= html.length &&
    html.slice(start, start + tag.length).toLowerCase() === tag &&
    isTagBoundaryChar(html, start + tag.length)
  );
}

/**
 * Finds the index immediately after `</tag ...>` while inside a raw-text or skipped container tag.
 * Raw-text tags (`<script>`, `<style>`, etc.) ignore comments and quotes so literals like `"<!--"`
 * never truncate HTML, while nestable containers (`<template>`, `<svg>`, `<math>`) track nesting depth.
 */
function findRawClosingTagEnd(html: string, from: number, tag: string): number {
  const n = html.length;
  if (tag === 'plaintext') return n;
  const tagLen = tag.length;
  if (NESTABLE_SKIP_TAGS.has(tag)) {
    const isForeign = isForeignTag(tag);
    let pos = from;
    let depth = 1;
    while (pos < n) {
      const lt = html.indexOf('<', pos);
      if (lt === -1) return n;
      const specialEnd = skipSpecialLt(html, lt, isForeign);
      if (specialEnd !== -1) {
        pos = specialEnd;
        continue;
      }
      const isClose = lt + 1 < n && html.charCodeAt(lt + 1) === 47;
      const nameStart = isClose ? lt + 2 : lt + 1;
      if (nameStart >= n) return n;
      if (!isAsciiAlpha(html.charCodeAt(nameStart))) {
        if (isClose) {
          const end = html.indexOf('>', nameStart);
          pos = end === -1 ? n : end + 1;
        } else {
          pos = lt + 1;
        }
        continue;
      }
      const afterName = scanTagNameEnd(html, nameStart + 1);
      const innerTag = html.slice(nameStart, afterName).toLowerCase();
      const { gt, isSelfClose } = scanTagEnd(html, afterName);
      if (gt === -1) return n;
      if (innerTag === tag) {
        if (isClose) {
          depth -= 1;
          if (depth === 0) return gt + 1;
        } else if (!(isSelfClose && isForeign)) {
          depth += 1;
        }
      } else if (
        !isClose &&
        RAW_SKIP_HTML_TAGS.has(innerTag) &&
        !NESTABLE_SKIP_TAGS.has(innerTag) &&
        innerTag !== 'noscript' &&
        !(isSelfClose && isForeign)
      ) {
        pos = findRawClosingTagEnd(html, gt + 1, innerTag);
        continue;
      }
      pos = gt + 1;
    }
    return n;
  }

  let pos = from;
  // HTML5 §13.2.5.17-31 for <script>: 0 = data, 1 = escaped, 2 = double-escaped
  let state = 0;
  const isScript = tag === 'script';
  while (pos < n) {
    const nextLt = html.indexOf(isScript ? '<' : '</', pos);
    if (isScript && state > 0) {
      const nextEnd = html.indexOf('-->', pos);
      if (nextEnd !== -1 && (nextLt === -1 || nextEnd < nextLt)) {
        state = 0;
        pos = nextEnd + 3;
        continue;
      }
    }
    if (nextLt === -1) return n;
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
        const { gt } = scanTagEnd(html, nextLt + 2 + tagLen);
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
  const skipRawTags = handlers.skipRawTags ?? RAW_SKIP_HTML_TAGS;
  const voidTags = handlers.voidTags ?? VOID_HTML_TAGS;
  let i = 0;
  const n = html.length;

  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      handlers.onText(html.slice(i));
      break;
    }
    if (lt > i) {
      handlers.onText(html.slice(i, lt));
    }

    const specialEnd = skipSpecialLt(html, lt);
    if (specialEnd !== -1) {
      i = specialEnd;
      continue;
    }

    let pos = lt + 1;
    const isClose = pos < n && html.charCodeAt(pos) === 47;
    if (isClose) pos += 1;

    const nameStart = pos;
    if (pos < n && isAsciiAlpha(html.charCodeAt(pos))) {
      pos = scanTagNameEnd(html, pos + 1);
    }

    if (pos === nameStart) {
      if (isClose) {
        if (pos >= n) {
          handlers.onText(html.slice(lt));
          break;
        }
        const end = html.indexOf('>', pos);
        i = end === -1 ? n : end + 1;
        continue;
      }
      handlers.onText('<');
      i = lt + 1;
      continue;
    }

    const tag = html.slice(nameStart, pos).toLowerCase();
    const attrStart = pos;
    const { gt, isSelfClose: tagSelfClose } = scanTagEnd(html, pos);

    if (gt === -1) {
      handlers.onText(html.slice(lt));
      break;
    }

    const rawAttrs = html.slice(attrStart, gt);
    const isSelfClose = !isClose && voidTags.has(tag);
    i = gt + 1;

    if (skipRawTags.has(tag)) {
      // HTML raw-text tags ignore trailing `/` (e.g. `<script/>`), while foreign XML roots (`<svg/>`, `<math/>`) self-close.
      if (
        !isClose &&
        !voidTags.has(tag) &&
        !(tagSelfClose && isForeignTag(tag))
      ) {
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
}
