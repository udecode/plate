const MAX_LINK_SCAN_CHARS = 2048;
export const MAX_TAG_SCAN_CHARS = 8192;
export const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;
export const ESCAPABLE_ASCII_PUNCT_RE = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;

const HTML_TAG_NAMES = new Set(
  'a abbr article aside audio b blockquote br button caption cite code col colgroup dd del details div dl dt em figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr i iframe img input ins kbd label li main mark nav ol p path pre q s script section small source span strong style sub summary sup svg table tbody td tfoot th thead tr u ul video'.split(
    ' '
  )
);

export const PLATE_MDX_TAG_NAMES = new Set([
  'ai_block',
  'audio_button',
  'bookmark',
  'breadcrumb',
  'callout',
  'clause',
  'column',
  'column_group',
  'columngroup',
  'cross_ref',
  'database',
  'date',
  'equation',
  'field',
  'file',
  'inline_caption',
  'inline_equation',
  'inline_tab_group',
  'inline_tab_item',
  'media_embed',
  'mention',
  'page_section_break',
  'smart_chip',
  'synced_block',
  'synced_component_state',
  'table_of_captions',
  'toc',
  'toggle',
  'web_bookmark',
]);

export const PLATE_MDX_FALLBACK_ATTRS: Readonly<
  Record<string, readonly string[]>
> = {
  ai_block: ['prompt'],
  bookmark: ['title', 'description'],
  database: ['title'],
  date: ['text', 'date'],
  file: ['name'],
  inline_tab_item: ['title'],
  mention: ['value'],
  web_bookmark: ['title', 'description'],
};

export type OpenMdxFrame = {
  fallbackText?: string;
  hasContent: boolean;
  tagName: string;
};

export type ScannedTag = Readonly<{
  attrsRaw: string;
  end: number;
  isClosing: boolean;
  isPlateMdx: boolean;
  selfClosing: boolean;
  tagName: string;
}>;

export const isHorizontalRule = (line: string): boolean => {
  let marker = '';
  let count = 0;

  for (const ch of line) {
    if (ch === ' ' || ch === '\t') continue;
    if (ch !== '-' && ch !== '*' && ch !== '_') return false;
    if (!marker) marker = ch;
    else if (ch !== marker) return false;
    count += 1;
  }

  return count >= 3;
};

export const isTableSeparatorRow = (line: string): boolean => {
  let hasDash = false;
  let hasPipe = false;

  for (const ch of line) {
    if (ch === '-') hasDash = true;
    else if (ch === '|') hasPipe = true;
    else if (ch !== ':' && ch !== ' ' && ch !== '\t') return false;
  }

  return (
    hasDash &&
    hasPipe &&
    line.split('|').every((cell) => {
      const trimmed = cell.trim();

      return trimmed === '' || /^:?-{1,}:?$/.test(trimmed);
    })
  );
};

export const parseFenceOpen = (
  line: string
): { char: '`' | '~'; len: number } | null => {
  let i = 0;
  while (i < line.length && i < 3 && line[i] === ' ') i += 1;

  const ch = line[i];
  if (ch !== '`' && ch !== '~') return null;

  let end = i;
  while (end < line.length && line[end] === ch) end += 1;
  const len = end - i;
  if (len < 3) return null;
  if (ch === '`' && line.includes('`', end)) return null;

  return { char: ch, len };
};

export const isFenceClose = (
  line: string,
  char: '`' | '~',
  minLen: number
): boolean => {
  let i = 0;
  while (i < line.length && i < 3 && line[i] === ' ') i += 1;

  let end = i;
  while (end < line.length && line[end] === char) end += 1;
  if (end - i < minLen) return false;

  for (let j = end; j < line.length; j += 1) {
    if (line[j] !== ' ' && line[j] !== '\t') return false;
  }

  return true;
};

export const stripLinePrefix = (line: string): string => {
  let i = 0;

  while (i < line.length) {
    while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i += 1;

    if (line[i] === '>') {
      i += 1;
      if (line[i] === ' ' || line[i] === '\t') i += 1;
      continue;
    }

    if (line[i] === '#') {
      let j = i;
      while (j < line.length && line[j] === '#') j += 1;
      if (
        j - i <= 6 &&
        (j === line.length || line[j] === ' ' || line[j] === '\t')
      ) {
        i = j;
        continue;
      }
    }

    if (
      (line[i] === '*' || line[i] === '-' || line[i] === '+') &&
      (line[i + 1] === ' ' || line[i + 1] === '\t')
    ) {
      i += 2;
      continue;
    }

    break;
  }

  return line.slice(i);
};

export const findClosingTicks = (
  text: string,
  from: number,
  ticks: number
): number => {
  let pos = from;

  while (pos < text.length) {
    const idx = text.indexOf('`', pos);
    if (idx === -1) return -1;

    let end = idx;
    while (end < text.length && text[end] === '`') end += 1;
    if (end - idx === ticks) return idx;
    pos = end;
  }

  return -1;
};

export const isTagNameChar = (code: number): boolean =>
  (code >= 97 && code <= 122) ||
  (code >= 65 && code <= 90) ||
  (code >= 48 && code <= 57) ||
  code === 45 ||
  code === 95;

const isAttrNameChar = (code: number): boolean =>
  isTagNameChar(code) || code === 58;

export const isSpace = (ch: string | undefined): boolean =>
  ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';

const decodeHtmlEntities = (value: string): string =>
  value.replaceAll(
    /&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|apos|gt|lt|nbsp|quot));/g,
    (match, hex?: string, dec?: string, named?: string) => {
      if (hex) {
        const code = Number.parseInt(hex, 16);

        return Number.isFinite(code) && code > 0 && code <= 0x10_ff_ff
          ? String.fromCodePoint(code)
          : match;
      }
      if (dec) {
        const code = Number.parseInt(dec, 10);

        return Number.isFinite(code) && code > 0 && code <= 0x10_ff_ff
          ? String.fromCodePoint(code)
          : match;
      }
      switch (named) {
        case 'amp': {
          return '&';
        }
        case 'apos': {
          return "'";
        }
        case 'gt': {
          return '>';
        }
        case 'lt': {
          return '<';
        }
        case 'nbsp': {
          return ' ';
        }
        case 'quot': {
          return '"';
        }
        default: {
          return match;
        }
      }
    }
  );

const extractQuotedAttr = (
  attrsRaw: string,
  targetName: string
): string | undefined => {
  let i = 0;

  while (i < attrsRaw.length) {
    while (i < attrsRaw.length && isSpace(attrsRaw[i])) i += 1;
    if (i >= attrsRaw.length) break;

    const nameStart = i;
    while (i < attrsRaw.length && isAttrNameChar(attrsRaw.charCodeAt(i))) {
      i += 1;
    }
    if (i === nameStart) {
      i += 1;
      continue;
    }

    const name = attrsRaw.slice(nameStart, i).toLowerCase();
    while (i < attrsRaw.length && isSpace(attrsRaw[i])) i += 1;

    if (attrsRaw[i] !== '=') continue;
    i += 1;
    while (i < attrsRaw.length && isSpace(attrsRaw[i])) i += 1;

    const quote = attrsRaw[i];
    if (quote === '"' || quote === "'") {
      i += 1;
      const valStart = i;
      while (i < attrsRaw.length && attrsRaw[i] !== quote) {
        if (attrsRaw[i] === '\\' && i + 1 < attrsRaw.length) {
          i += 2;
          continue;
        }
        i += 1;
      }
      const rawValue = attrsRaw.slice(valStart, i);
      if (i < attrsRaw.length && attrsRaw[i] === quote) i += 1;
      if (name === targetName) return decodeHtmlEntities(rawValue);
      continue;
    }

    if (quote === '{') {
      let depth = 1;
      i += 1;
      while (i < attrsRaw.length && depth > 0) {
        const ch = attrsRaw[i];
        if (ch === '{') depth += 1;
        else if (ch === '}') depth -= 1;
        i += 1;
      }
      continue;
    }

    const valStart = i;
    while (i < attrsRaw.length && !isSpace(attrsRaw[i])) i += 1;
    if (name === targetName) {
      return decodeHtmlEntities(attrsRaw.slice(valStart, i));
    }
  }

  return undefined;
};

export const extractPlateTagFallback = (
  tagName: string,
  attrsRaw: string,
  depth: number,
  scanInlineFn: (text: string, frames: OpenMdxFrame[], depth: number) => string
): string | undefined => {
  const attrNames = PLATE_MDX_FALLBACK_ATTRS[tagName];
  if (!attrNames || !attrsRaw.trim()) return undefined;

  for (const attrName of attrNames) {
    const raw = extractQuotedAttr(attrsRaw, attrName);
    if (!raw) continue;
    const cleaned =
      depth < 2
        ? scanInlineFn(raw, [], depth + 1)
            .replaceAll(/\s+/g, ' ')
            .trim()
        : raw.replaceAll(/\s+/g, ' ').trim();
    if (cleaned) return cleaned;
  }

  return undefined;
};

export const buildMatchingCloseParens = (text: string): Int32Array => {
  const match = new Int32Array(text.length).fill(-1);
  const stack: number[] = [];

  for (let idx = 0; idx < text.length; idx += 1) {
    const ch = text[idx];
    if (ch === '\\' && idx + 1 < text.length) {
      idx += 1;
      continue;
    }
    if (ch === '\n') {
      stack.length = 0;
      continue;
    }
    if (ch === '(') {
      stack.push(idx);
    } else if (ch === ')' && stack.length > 0) {
      const openIdx = stack.pop();
      if (openIdx !== undefined) match[openIdx] = idx;
    }
  }

  return match;
};

export const scanLinkEnd = (
  text: string,
  start: number,
  maxEnd: number,
  matchingCloseParen: Int32Array | null
): { closeParen: number; labelEnd: number } | null => {
  let depth = 0;
  let j = start;
  const limit = Math.min(text.length, start + MAX_LINK_SCAN_CHARS, maxEnd);

  while (j < limit) {
    const ch = text[j];
    if (ch === '\\' && j + 1 < limit) {
      j += 2;
      continue;
    }
    if (ch === '`') {
      let ticks = 1;
      while (j + ticks < limit && text[j + ticks] === '`') ticks += 1;
      const close = findClosingTicks(text, j + ticks, ticks);
      j = close !== -1 && close + ticks <= limit ? close + ticks : j + ticks;
      continue;
    }
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      if (depth === 0) break;
      depth -= 1;
    }
    j += 1;
  }

  if (j >= limit || text[j] !== ']' || text[j + 1] !== '(') return null;

  let k = j + 2;
  const destLimit = Math.min(text.length, k + MAX_LINK_SCAN_CHARS, maxEnd + 1);
  let inAngle = text[k] === '<';
  if (!inAngle && matchingCloseParen) {
    const closeParen = matchingCloseParen[j + 1];

    return closeParen !== undefined &&
      closeParen !== -1 &&
      closeParen < destLimit
      ? { closeParen, labelEnd: j }
      : null;
  }
  let parens = 1;
  if (inAngle) k += 1;

  while (k < destLimit && parens > 0) {
    const ch = text[k];
    if (ch === '\\' && k + 1 < destLimit) {
      k += 2;
      continue;
    }
    if (ch === '\n') return null;
    if (inAngle) {
      if (ch === '>') inAngle = false;
      k += 1;
      continue;
    }
    if (ch === '(') parens += 1;
    else if (ch === ')') parens -= 1;
    k += 1;
  }

  return parens === 0 ? { closeParen: k - 1, labelEnd: j } : null;
};

export const scanTag = (
  text: string,
  i: number,
  lastCloseAngle: number
): ScannedTag | null => {
  if (text.startsWith('<!--', i)) {
    const close = text.indexOf('-->', i + 4);

    return close === -1
      ? null
      : {
          attrsRaw: '',
          end: close + 3,
          isClosing: false,
          isPlateMdx: false,
          selfClosing: true,
          tagName: '!--',
        };
  }

  const isClosing = text[i + 1] === '/';
  const nameStart = isClosing ? i + 2 : i + 1;
  let nameEnd = nameStart;
  while (nameEnd < text.length && isTagNameChar(text.charCodeAt(nameEnd))) {
    nameEnd += 1;
  }
  if (nameEnd === nameStart) return null;

  const firstCode = text.charCodeAt(nameStart);
  if (!isClosing && firstCode >= 65 && firstCode <= 90) return null;

  const lowerName = text.slice(nameStart, nameEnd).toLowerCase();
  const isPlateMdx = PLATE_MDX_TAG_NAMES.has(lowerName);
  const isHtml = HTML_TAG_NAMES.has(lowerName);
  if (!isHtml && !isPlateMdx) return null;

  if (!isPlateMdx && i >= lastCloseAngle) return null;

  const after = text[nameEnd] ?? '';
  let nextNonSpace = nameEnd;
  while (nextNonSpace < text.length && isSpace(text[nextNonSpace])) {
    nextNonSpace += 1;
  }
  const afterSpaceChar = text[nextNonSpace] ?? '';
  const validTagBoundary =
    after === '>' ||
    after === '/' ||
    (isSpace(after) &&
      (afterSpaceChar === '>' ||
        afterSpaceChar === '/' ||
        /[a-z_:]/i.test(afterSpaceChar)));
  if (!validTagBoundary) return null;

  const limit = Math.min(text.length, i + MAX_TAG_SCAN_CHARS);
  let j = nameEnd;
  let quote: '"' | "'" | '' = '';

  while (j < limit) {
    const ch = text[j];
    if (quote) {
      if (ch === '\\' && j + 1 < limit) {
        j += 2;
        continue;
      }
      if (ch === quote) quote = '';
      j += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      j += 1;
      continue;
    }

    if (ch === '>') {
      let attrEnd = j;
      while (attrEnd > nameEnd && isSpace(text[attrEnd - 1])) attrEnd -= 1;
      const selfClosing = !isClosing && text[attrEnd - 1] === '/';

      return {
        attrsRaw: text.slice(nameEnd, selfClosing ? attrEnd - 1 : attrEnd),
        end: j + 1,
        isClosing,
        isPlateMdx,
        selfClosing,
        tagName: lowerName,
      };
    }

    if (ch === '<') return null;
    if (ch === '\n' && !isPlateMdx) return null;
    j += 1;
  }

  if (isPlateMdx && !isClosing && j === text.length) {
    const attrsRaw = text.slice(nameEnd, j);
    if (attrsRaw.includes('=')) {
      return {
        attrsRaw,
        end: j,
        isClosing: false,
        isPlateMdx: true,
        selfClosing: true,
        tagName: lowerName,
      };
    }
  }

  return null;
};
