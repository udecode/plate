const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  apos: "'",
  ast: '*',
  bsol: '\\',
  colon: ':',
  commat: '@',
  excl: '!',
  gt: '>',
  lcub: '{',
  lpar: '(',
  lt: '<',
  nbsp: ' ',
  newline: '\n',
  quot: '"',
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
    /&(?:#[xX]0*([0-9a-fA-F]{1,6});?|#0*([0-9]{1,7});?|([a-zA-Z][a-zA-Z0-9]{1,15});|(amp)(?![a-zA-Z0-9=]))/gi,
    (
      full,
      hex: string | undefined,
      dec: string | undefined,
      named: string | undefined,
      legacyAmp: string | undefined
    ) => {
      if (hex !== undefined) return decodeNumericEntity(hex, 16);
      if (dec !== undefined) return decodeNumericEntity(dec, 10);
      if (legacyAmp !== undefined) return '&';
      if (named !== undefined) {
        const lower = named.toLowerCase();
        if (Object.hasOwn(NAMED_ENTITIES, lower)) return NAMED_ENTITIES[lower];
      }
      return full;
    }
  );
}

/** Tags whose inner content is raw text or non-document markup skipped during scanning. */
export const RAW_SKIP_HTML_TAGS: ReadonlySet<string> = new Set([
  'iframe',
  'math',
  'noembed',
  'noframes',
  'noscript',
  'object',
  'plaintext',
  'script',
  'style',
  'svg',
  'template',
  'textarea',
  'title',
  'xmp',
]);

/** HTML void tags that never take a closing tag. */
export const VOID_HTML_TAGS: ReadonlySet<string> = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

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

const NESTABLE_SKIP_TAGS: ReadonlySet<string> = new Set([
  'math',
  'object',
  'svg',
  'template',
]);

const TAG_STATE_BEFORE_ATTR = 0;
const TAG_STATE_ATTR_NAME = 1;
const TAG_STATE_AFTER_ATTR_NAME = 2;
const TAG_STATE_BEFORE_ATTR_VALUE = 3;
const TAG_STATE_UNQUOTED_VALUE = 4;
const TAG_STATE_QUOTED_VALUE = 5;
const TAG_STATE_SELF_CLOSING_START = 6;

function scanTagEnd(
  html: string,
  start: number
): { readonly gt: number; readonly isSelfClose: boolean } {
  const n = html.length;
  let pos = start;
  let state = TAG_STATE_BEFORE_ATTR;
  let quote = 0;

  while (pos < n) {
    const c = html.charCodeAt(pos);
    if (state === TAG_STATE_QUOTED_VALUE) {
      if (c === quote) {
        state = TAG_STATE_BEFORE_ATTR;
        quote = 0;
      }
    } else if (state === TAG_STATE_SELF_CLOSING_START) {
      if (c === 62) {
        return { gt: pos, isSelfClose: true };
      }
      if (c !== 47) {
        state = isWsChar(c) ? TAG_STATE_BEFORE_ATTR : TAG_STATE_ATTR_NAME;
      }
    } else if (c === 62) {
      return { gt: pos, isSelfClose: false };
    } else if (state === TAG_STATE_BEFORE_ATTR) {
      if (c === 47) {
        state = TAG_STATE_SELF_CLOSING_START;
      } else if (!isWsChar(c)) {
        state = TAG_STATE_ATTR_NAME;
      }
    } else if (state === TAG_STATE_ATTR_NAME) {
      if (c === 61) {
        state = TAG_STATE_BEFORE_ATTR_VALUE;
      } else if (isWsChar(c)) {
        state = TAG_STATE_AFTER_ATTR_NAME;
      } else if (c === 47) {
        state = TAG_STATE_SELF_CLOSING_START;
      }
    } else if (state === TAG_STATE_AFTER_ATTR_NAME) {
      if (c === 61) {
        state = TAG_STATE_BEFORE_ATTR_VALUE;
      } else if (c === 47) {
        state = TAG_STATE_SELF_CLOSING_START;
      } else if (!isWsChar(c)) {
        state = TAG_STATE_ATTR_NAME;
      }
    } else if (state === TAG_STATE_BEFORE_ATTR_VALUE) {
      if (c === 34 || c === 39) {
        quote = c;
        state = TAG_STATE_QUOTED_VALUE;
      } else if (!isWsChar(c)) {
        state = TAG_STATE_UNQUOTED_VALUE;
      }
    } else if (isWsChar(c)) {
      state = TAG_STATE_BEFORE_ATTR;
    }
    pos += 1;
  }
  return { gt: -1, isSelfClose: false };
}

function findHtmlCommentEnd(html: string, start: number): number {
  const n = html.length;
  if (start >= n) return n;
  // HTML5 abrupt comment closings: `<!-->` and `<!--->`
  if (html.charCodeAt(start) === 62) return start + 1;
  if (
    html.charCodeAt(start) === 45 &&
    start + 1 < n &&
    html.charCodeAt(start + 1) === 62
  ) {
    return start + 2;
  }
  let pos = start;
  while (pos < n) {
    const dash = html.indexOf('--', pos);
    if (dash === -1) return n;
    let end = dash + 2;
    while (end < n && html.charCodeAt(end) === 45) end += 1;
    if (end < n && html.charCodeAt(end) === 62) {
      return end + 1;
    }
    if (
      end + 1 < n &&
      html.charCodeAt(end) === 33 &&
      html.charCodeAt(end + 1) === 62
    ) {
      return end + 2;
    }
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
        const q = raw.charCodeAt(i);
        i += 1;
        const vStart = i;
        while (i < n && raw.charCodeAt(i) !== q) i += 1;
        val = raw.slice(vStart, i);
        if (i < n && raw.charCodeAt(i) === q) i += 1;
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
    isSelfClose: boolean
  ) => void;
  readonly onText: (rawText: string) => void;
  readonly skipRawTags?: ReadonlySet<string>;
  readonly voidTags?: ReadonlySet<string>;
}

function isTagBoundaryChar(html: string, idx: number): boolean {
  if (idx >= html.length) return true;
  const ch = html.charCodeAt(idx);
  return ch === 62 || ch === 47 || isWsChar(ch);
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
    let pos = from;
    let depth = 1;
    while (pos < n) {
      const lt = html.indexOf('<', pos);
      if (lt === -1) return n;
      if (html.startsWith('<!--', lt)) {
        pos = findHtmlCommentEnd(html, lt + 4);
        continue;
      }
      if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
        const end = html.indexOf('>', lt + 2);
        pos = end === -1 ? n : end + 1;
        continue;
      }
      const isClose = lt + 1 < n && html.charCodeAt(lt + 1) === 47;
      const nameStart = isClose ? lt + 2 : lt + 1;
      if (nameStart >= n) return n;
      if (!isAsciiAlpha(html.charCodeAt(nameStart))) {
        if (isClose) {
          const end =
            html.charCodeAt(nameStart) === 62
              ? nameStart
              : html.indexOf('>', nameStart);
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
        } else {
          const isForeignSelfClose =
            isSelfClose && (tag === 'svg' || tag === 'math');
          if (!isForeignSelfClose) depth += 1;
        }
      }
      pos = gt + 1;
    }
    return n;
  }

  let pos = from;
  while (pos < n) {
    const idx = html.indexOf('</', pos);
    if (idx === -1) return n;
    const nameStart = idx + 2;
    if (
      nameStart + tagLen <= n &&
      html.slice(nameStart, nameStart + tagLen).toLowerCase() === tag &&
      isTagBoundaryChar(html, nameStart + tagLen)
    ) {
      const { gt } = scanTagEnd(html, nameStart + tagLen);
      return gt === -1 ? n : gt + 1;
    }
    pos = idx + 2;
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

    if (html.startsWith('<!--', lt)) {
      i = findHtmlCommentEnd(html, lt + 4);
      continue;
    }

    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const end = html.indexOf('>', lt + 2);
      i = end === -1 ? n : end + 1;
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
        // HTML5 end-tag-open: `</>` drops empty end tag; `</[^a-zA-Z>]` consumes bogus comment until `>`.
        const end = html.charCodeAt(pos) === 62 ? pos : html.indexOf('>', pos);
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
    const isSelfClose = !isClose && (tagSelfClose || voidTags.has(tag));
    i = gt + 1;

    if (skipRawTags.has(tag)) {
      // HTML raw-text tags ignore trailing `/` (e.g. `<script/>`), while foreign XML roots (`<svg/>`, `<math/>`) self-close.
      const isForeignSelfClose =
        isSelfClose && (tag === 'svg' || tag === 'math');
      if (!isClose && !voidTags.has(tag) && !isForeignSelfClose) {
        i = findRawClosingTagEnd(html, i, tag);
      }
      handlers.onSkipRawTag?.(tag, rawAttrs, isClose);
      continue;
    }

    handlers.onTag(tag, rawAttrs, isClose, isSelfClose);
  }
}
