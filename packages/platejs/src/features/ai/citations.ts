import type { EditorEditItem } from './editorAgentTypes.internal';

const DEFAULT_SNIPPET_CHARS = 180;
const MAX_LINK_SCAN_CHARS = 2048;
const MAX_TAG_SCAN_CHARS = 8192;
const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;
const ESCAPABLE_ASCII_PUNCT_RE = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;

const HTML_TAG_NAMES = new Set(
  'a abbr article aside audio b blockquote br button caption cite code col colgroup dd del details div dl dt em figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr i iframe img input ins kbd label li main mark nav ol p path pre q s script section small source span strong style sub summary sup svg table tbody td tfoot th thead tr u ul video'.split(
    ' '
  )
);

const PLATE_MDX_TAG_NAMES = new Set([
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

const PLATE_MDX_FALLBACK_ATTRS: Readonly<Record<string, readonly string[]>> = {
  ai_block: ['prompt'],
  bookmark: ['title', 'description'],
  database: ['title'],
  date: ['text', 'date'],
  file: ['name'],
  inline_tab_item: ['title'],
  mention: ['value'],
  web_bookmark: ['title', 'description'],
};

type OpenMdxFrame = {
  fallbackText?: string;
  hasContent: boolean;
  tagName: string;
};

type ScannedTag = Readonly<{
  attrsRaw: string;
  end: number;
  isClosing: boolean;
  isPlateMdx: boolean;
  selfClosing: boolean;
  tagName: string;
}>;

const isHorizontalRule = (line: string): boolean => {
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

const isTableSeparatorRow = (line: string): boolean => {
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

const parseFenceOpen = (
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

const isFenceClose = (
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

const stripLinePrefix = (line: string): string => {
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

const findClosingTicks = (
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

const isTagNameChar = (code: number): boolean =>
  (code >= 97 && code <= 122) ||
  (code >= 65 && code <= 90) ||
  (code >= 48 && code <= 57) ||
  code === 45 ||
  code === 95;

const isAttrNameChar = (code: number): boolean =>
  isTagNameChar(code) || code === 58;

const isSpace = (ch: string | undefined): boolean =>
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

const extractPlateTagFallback = (
  tagName: string,
  attrsRaw: string,
  depth: number
): string | undefined => {
  const attrNames = PLATE_MDX_FALLBACK_ATTRS[tagName];
  if (!attrNames || !attrsRaw.trim()) return undefined;

  for (const attrName of attrNames) {
    const raw = extractQuotedAttr(attrsRaw, attrName);
    if (!raw) continue;
    const cleaned =
      depth < 2
        ? scanInline(raw, [], depth + 1)
            .replaceAll(/\s+/g, ' ')
            .trim()
        : raw.replaceAll(/\s+/g, ' ').trim();
    if (cleaned) return cleaned;
  }

  return undefined;
};

const buildMatchingCloseParens = (text: string): Int32Array => {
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

const scanLinkEnd = (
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

const scanTag = (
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

const markFramesHaveContent = (frames: OpenMdxFrame[]): void => {
  for (const frame of frames) {
    frame.hasContent = true;
  }
};

const appendContent = (
  out: string,
  chunk: string,
  frames: OpenMdxFrame[]
): string => {
  if (frames.length > 0 && chunk.trim().length > 0) {
    markFramesHaveContent(frames);
  }

  return out + chunk;
};

const scanInline = (
  text: string,
  openFrames: OpenMdxFrame[] = [],
  depth = 0
): string => {
  const lastCloseBracket = text.lastIndexOf(']');
  const lastCloseParen = text.lastIndexOf(')');
  const lastOpenAngle = text.lastIndexOf('<');
  const lastCloseAngle = text.lastIndexOf('>');
  const unclosedTicks = new Set<number>();
  let matchingCloseParen: Int32Array | null = null;
  let out = '';
  let i = 0;

  while (i < text.length) {
    const ch = text[i];
    if (
      ch === '\u200B' ||
      ch === '\uFEFF' ||
      ch === '\u2028' ||
      ch === '\u2029'
    ) {
      out += ' ';
      i += 1;
      continue;
    }

    if (ch === '`') {
      let ticks = 1;
      while (i + ticks < text.length && text[i + ticks] === '`') ticks += 1;
      const close = unclosedTicks.has(ticks)
        ? -1
        : findClosingTicks(text, i + ticks, ticks);
      if (close !== -1) {
        const lastOut = out.at(-1);
        if (lastOut !== undefined && WORD_CHAR_RE.test(lastOut)) {
          out += ' ';
        }
        out = appendContent(out, text.slice(i + ticks, close), openFrames);
        i = close + ticks;
        if (i < text.length && WORD_CHAR_RE.test(text[i])) out += ' ';
        continue;
      }
      unclosedTicks.add(ticks);
      i += ticks;
      continue;
    }

    if (ch === '\\' && i + 1 < text.length) {
      const next = text[i + 1];
      if (next === '\n' || (next === '\r' && text[i + 2] === '\n')) {
        out += ' ';
        i += next === '\r' ? 3 : 2;
        continue;
      }
      if (ESCAPABLE_ASCII_PUNCT_RE.test(next)) {
        out = appendContent(out, next, openFrames);
        i += 2;
        continue;
      }
    }

    if (ch === '[' && text[i + 1] === 'b' && text.startsWith('[block:', i)) {
      const close = text.indexOf(']', i + 7);
      if (close !== -1 && close - i <= 128) {
        out += ' ';
        i = close + 1;
        continue;
      }
    }

    const isImage = ch === '!' && text[i + 1] === '[';
    if ((ch === '[' || isImage) && i < lastCloseBracket && i < lastCloseParen) {
      if (matchingCloseParen === null && text.length > 256) {
        matchingCloseParen = buildMatchingCloseParens(text);
      }
      const labelStart = isImage ? i + 2 : i + 1;
      const link = scanLinkEnd(
        text,
        labelStart,
        lastCloseParen,
        matchingCloseParen
      );
      if (link) {
        out = appendContent(
          out,
          scanInline(text.slice(labelStart, link.labelEnd), [], depth + 1),
          openFrames
        );
        i = link.closeParen + 1;
        if (
          i < text.length &&
          (text[i] === '[' || WORD_CHAR_RE.test(text[i]))
        ) {
          out += ' ';
        }
        continue;
      }
    }

    if (ch === '<' && (i < lastCloseAngle || i === lastOpenAngle)) {
      const tag = scanTag(text, i, lastCloseAngle);
      if (tag) {
        let emittedFallback = false;
        if (tag.isPlateMdx) {
          if (tag.isClosing) {
            for (let k = openFrames.length - 1; k >= 0; k -= 1) {
              if (openFrames[k].tagName === tag.tagName) {
                const [closed] = openFrames.splice(k, 1);
                if (closed && !closed.hasContent && closed.fallbackText) {
                  out += ' ';
                  out = appendContent(out, closed.fallbackText, openFrames);
                  emittedFallback = true;
                }
                break;
              }
            }
          } else if (tag.selfClosing) {
            const fallback = extractPlateTagFallback(
              tag.tagName,
              tag.attrsRaw,
              depth
            );
            if (fallback) {
              out += ' ';
              out = appendContent(out, fallback, openFrames);
              emittedFallback = true;
            }
          } else if (PLATE_MDX_FALLBACK_ATTRS[tag.tagName]) {
            const fallback = extractPlateTagFallback(
              tag.tagName,
              tag.attrsRaw,
              depth
            );
            openFrames.push({
              fallbackText: fallback,
              hasContent: false,
              tagName: tag.tagName,
            });
          }
        }
        const nextChar = text[tag.end] ?? '';
        if (!emittedFallback || !/^[.,;:!?)\]]/.test(nextChar)) {
          out += ' ';
        }
        i = tag.end;
        continue;
      }
    }

    if (ch === '|') {
      out += ' ';
      i += 1;
      continue;
    }

    if (ch === '~' && text[i + 1] === '~') {
      let end = i;
      while (end < text.length && text[end] === '~') end += 1;
      const lastOut = out.at(-1);
      if (
        lastOut !== undefined &&
        WORD_CHAR_RE.test(lastOut) &&
        end < text.length &&
        WORD_CHAR_RE.test(text[end])
      ) {
        out += ' ';
      }
      i = end;
      continue;
    }

    if (ch === '*' || ch === '_') {
      let end = i;
      while (end < text.length && text[end] === ch) end += 1;
      const prev = i > 0 ? text[i - 1] : '';
      const next = end < text.length ? text[end] : '';
      const wordBefore = prev !== '' && WORD_CHAR_RE.test(prev);
      const wordAfter = next !== '' && WORD_CHAR_RE.test(next);

      if (ch === '_' && wordBefore && wordAfter) {
        out = appendContent(out, text.slice(i, end), openFrames);
      } else if (
        (prev === '' || /\s/.test(prev)) &&
        (next === '' || /\s/.test(next))
      ) {
        out = appendContent(out, text.slice(i, end), openFrames);
      } else if (
        ch === '*' &&
        wordBefore &&
        wordAfter &&
        end - i >= 2 &&
        next >= 'A' &&
        next <= 'Z'
      ) {
        out += ' ';
      }

      i = end;
      continue;
    }

    if (openFrames.length > 0 && !isSpace(ch)) {
      markFramesHaveContent(openFrames);
    }
    out += ch;
    i += 1;
  }

  return out;
};

const hasUnclosedPlateOpeningTag = (line: string): boolean => {
  const lt = line.lastIndexOf('<');
  if (lt === -1 || line[lt + 1] === '/') return false;

  let nameEnd = lt + 1;
  while (nameEnd < line.length && isTagNameChar(line.charCodeAt(nameEnd))) {
    nameEnd += 1;
  }
  if (nameEnd === lt + 1) return false;

  const firstCode = line.charCodeAt(lt + 1);
  if (firstCode >= 65 && firstCode <= 90) return false;

  const lowerName = line.slice(lt + 1, nameEnd).toLowerCase();
  if (!PLATE_MDX_TAG_NAMES.has(lowerName)) return false;

  let quote: '"' | "'" | '' = '';
  for (let j = nameEnd; j < line.length; j += 1) {
    const ch = line[j];
    if (quote) {
      if (ch === '\\' && j + 1 < line.length) {
        j += 1;
        continue;
      }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '>') return false;
  }

  return true;
};

/**
 * Strips Markdown formatting, HTML tags, and Plate custom MDX tags into clean
 * single-line plain text suitable for AI citations and search previews.
 */
export const markdownToPlainText = (markdown: string): string => {
  const parts: string[] = [];
  const openFrames: OpenMdxFrame[] = [];
  let fenceChar: '`' | '~' | '' = '';
  let fenceLen = 0;
  let pos = 0;

  while (pos <= markdown.length) {
    const nl = markdown.indexOf('\n', pos);
    const end = nl === -1 ? markdown.length : nl;
    let rawLine =
      end > pos && markdown[end - 1] === '\r'
        ? markdown.slice(pos, end - 1)
        : markdown.slice(pos, end);
    pos = nl === -1 ? markdown.length + 1 : nl + 1;

    if (fenceLen > 0) {
      if (isFenceClose(rawLine, fenceChar as '`' | '~', fenceLen)) {
        fenceLen = 0;
        fenceChar = '';
      } else if (rawLine.trim()) {
        if (openFrames.length > 0) markFramesHaveContent(openFrames);
        parts.push(rawLine);
      }
      continue;
    }

    const open = parseFenceOpen(rawLine);
    if (open) {
      fenceChar = open.char;
      fenceLen = open.len;
      continue;
    }

    while (
      pos <= markdown.length &&
      rawLine.length < MAX_TAG_SCAN_CHARS &&
      hasUnclosedPlateOpeningTag(rawLine)
    ) {
      const nextNl = markdown.indexOf('\n', pos);
      const nextEnd = nextNl === -1 ? markdown.length : nextNl;
      const nextLine =
        nextEnd > pos && markdown[nextEnd - 1] === '\r'
          ? markdown.slice(pos, nextEnd - 1)
          : markdown.slice(pos, nextEnd);
      if (parseFenceOpen(nextLine)) break;
      rawLine += `\n${nextLine}`;
      pos = nextNl === -1 ? markdown.length + 1 : nextNl + 1;
    }

    if (
      !rawLine.trim() ||
      isTableSeparatorRow(rawLine) ||
      isHorizontalRule(rawLine)
    ) {
      continue;
    }

    let body = stripLinePrefix(rawLine);
    if (body.endsWith('\\')) {
      let slashes = 0;
      while (
        slashes < body.length &&
        body[body.length - 1 - slashes] === '\\'
      ) {
        slashes += 1;
      }
      if (slashes % 2 === 1) body = body.slice(0, -1);
    }

    const cleaned = scanInline(body, openFrames).trim();
    if (cleaned) parts.push(cleaned);
  }

  for (let k = openFrames.length - 1; k >= 0; k -= 1) {
    const frame = openFrames[k];
    if (!frame.hasContent && frame.fallbackText) {
      parts.push(frame.fallbackText);
      for (let p = k - 1; p >= 0; p -= 1) {
        openFrames[p].hasContent = true;
      }
    }
  }

  return parts.join(' ').replaceAll(/\s+/g, ' ').trim();
};

/** Clips normalized plain text to a bounded citation snippet length with an ellipsis. */
export const clipCitationSnippet = (
  text: string,
  maxChars = DEFAULT_SNIPPET_CHARS
): string =>
  text.length > maxChars
    ? `${text.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
    : text;

/**
 * Extracts a clean, bounded plain-text snippet from one Markdown string or an
 * ordered sequence of block Markdown fragments. Returns `undefined` when empty.
 */
export const citationSnippet = (
  markdown?: string | ReadonlyArray<string | null | undefined> | null,
  optionsOrMaxChars?: number | Readonly<{ maxChars?: number }>
): string | undefined => {
  if (!markdown) return undefined;

  const maxChars =
    typeof optionsOrMaxChars === 'number'
      ? optionsOrMaxChars
      : (optionsOrMaxChars?.maxChars ?? DEFAULT_SNIPPET_CHARS);

  if (typeof markdown === 'string') {
    const cleaned = markdownToPlainText(markdown);

    return cleaned ? clipCitationSnippet(cleaned, maxChars) : undefined;
  }

  const parts: string[] = [];
  let length = 0;

  for (const part of markdown) {
    if (!part) continue;
    const cleaned = markdownToPlainText(part);
    if (!cleaned) continue;
    parts.push(cleaned);
    length += cleaned.length + (parts.length > 1 ? 1 : 0);
    if (length > maxChars) break;
  }

  return parts.length > 0
    ? clipCitationSnippet(parts.join(' '), maxChars)
    : undefined;
};

/** A page or web source a reply drew on, as the reply's `citations` carry it. */
export type GroundedCitation = Readonly<{
  blockId?: string;
  kind: 'page' | 'web';
  pageId: string;
  snippet?: string;
  title: string;
  url?: string;
}>;

/** Block fragment indexed for grounding and best-block snippet selection. */
export type CitationSourceBlock = Readonly<{ id: string; markdown: string }>;

/** Tracked source entry held by `createCitationSources`. */
export type CitationSourceEntry = Readonly<{
  blocks?: readonly CitationSourceBlock[];
  citation: GroundedCitation;
  grounded: boolean;
  number: number;
}>;

/** How inline `[n]` citation markers inside structured `EditorEditItem` payloads are rewritten. */
export type CitationEditMode = 'remap' | 'strip';

/** Options for grounding and sanitizing `EditorEditItem` payloads inside `CitationSources.finalize`. */
export type FinalizeCitationsOptions = Readonly<{
  editMode?: CitationEditMode;
  edits?: readonly EditorEditItem[];
  skipEditBlockIds?: ReadonlySet<string>;
}>;

/** Options for sanitizing `EditorEditItem` payloads via `CitationSources.sanitizeEdits`. */
export type SanitizeEditorEditsOptions = Readonly<{
  skipBlockIds?: ReadonlySet<string>;
}>;

type MutableCitationSource = {
  blocks?: readonly CitationSourceBlock[];
  citation: GroundedCitation;
  grounded: boolean;
  number: number;
};

const MAX_PROMPT_TITLE_CHARS = 120;
const LINK_DEFINITION_RE = /^[ \t]{0,3}\[([1-9]\d{0,2})\]:/gm;
const MARKER_RE = /(?<!\\)\[([1-9]\d{0,2}(?:\s*,\s*[1-9]\d{0,2})*)\](?!\()/g;
const LINE_PREFIX_ONLY_RE = /(?:^|\n)[ \t]*(?:(?:[-*+>]|\d+[.)])[ \t]+)?$/;
const AFTER_STRIP_TRIM_BEFORE_RE = /^(?:[\n\r.,;:!?)\]}'"*_~]|$)/;
const SENTENCE_RE = /(?<=[.!?])\s+|\n+/;
const STOP_WORDS = new Set(
  'about after before could from have into page should that their there these this what when where which with would'.split(
    ' '
  )
);

const splitCodeSegments = (text: string): string[] => {
  if (!text.includes('`') && !text.includes('~')) return [text];

  const segments: string[] = [];
  const len = text.length;
  let plainStart = 0;
  let i = 0;

  while (i < len) {
    if (i === 0 || text[i - 1] === '\n') {
      let lead = i;
      while (lead < len && lead - i < 3 && text[lead] === ' ') lead += 1;

      const ch = text[lead];
      if (ch === '`' || ch === '~') {
        let fenceEnd = lead;
        while (fenceEnd < len && text[fenceEnd] === ch) fenceEnd += 1;

        const fenceLen = fenceEnd - lead;
        if (fenceLen >= 3) {
          const lineEnd = text.indexOf('\n', fenceEnd);
          const info =
            lineEnd === -1
              ? text.slice(fenceEnd)
              : text.slice(fenceEnd, lineEnd);

          if (ch === '~' || !info.includes('`')) {
            segments.push(text.slice(plainStart, i));

            let closeEnd = len;
            let cursor = lineEnd === -1 ? len : lineEnd + 1;
            while (cursor < len) {
              let cLead = cursor;
              while (cLead < len && cLead - cursor < 3 && text[cLead] === ' ') {
                cLead += 1;
              }
              let cFence = cLead;
              while (cFence < len && text[cFence] === ch) cFence += 1;

              const nextNl = text.indexOf('\n', cFence);
              const tailEnd = nextNl === -1 ? len : nextNl;
              if (
                cFence - cLead >= fenceLen &&
                /^[ \t]*\r?$/.test(text.slice(cFence, tailEnd))
              ) {
                closeEnd = tailEnd;
                break;
              }
              if (nextNl === -1) break;
              cursor = nextNl + 1;
            }

            segments.push(text.slice(i, closeEnd));
            plainStart = closeEnd;
            i = closeEnd;
            continue;
          }
        }
      }
    }

    if (text[i] === '`' && (i === 0 || text[i - 1] !== '\\')) {
      let tickEnd = i;
      while (tickEnd < len && text[tickEnd] === '`') tickEnd += 1;
      const tickLen = tickEnd - i;
      const lineEnd = text.indexOf('\n', tickEnd);
      const limit = lineEnd === -1 ? len : lineEnd;

      let search = tickEnd;
      let matchEnd = -1;
      while (search < limit) {
        const nextTick = text.indexOf('`', search);
        if (nextTick === -1 || nextTick >= limit) break;
        let closeTickEnd = nextTick;
        while (closeTickEnd < limit && text[closeTickEnd] === '`') {
          closeTickEnd += 1;
        }
        if (closeTickEnd - nextTick === tickLen) {
          matchEnd = closeTickEnd;
          break;
        }
        search = closeTickEnd;
      }

      if (matchEnd !== -1) {
        segments.push(text.slice(plainStart, i));
        segments.push(text.slice(i, matchEnd));
        plainStart = matchEnd;
        i = matchEnd;
        continue;
      }

      i = tickEnd;
      continue;
    }

    i += 1;
  }

  segments.push(text.slice(plainStart));

  return segments;
};

const collectDefinedLinkRefs = (segments: readonly string[]): Set<number> => {
  const defined = new Set<number>();

  segments.forEach((segment, index) => {
    if (index % 2 === 1 || !segment.includes(']:')) return;
    for (const match of segment.matchAll(LINK_DEFINITION_RE)) {
      if (match[1]) defined.add(Number(match[1]));
    }
  });

  return defined;
};

const parseMarkerGroup = (group: string): number[] =>
  group.split(',').map((raw) => Number(raw.trim()));

const rewriteCodeSegments = (
  segments: readonly string[],
  definedRefs: ReadonlySet<number>,
  resolve: (numbers: readonly number[]) => readonly number[] | null
): string =>
  segments
    .map((segment, index) => {
      if (index % 2 === 1 || !segment.includes('[')) return segment;

      let out = '';
      let cursor = 0;

      for (const match of segment.matchAll(MARKER_RE)) {
        const matchStart = match.index ?? 0;
        const matchEnd = matchStart + match[0].length;
        const group = match[1];
        if (!group) continue;

        if (matchStart < cursor) continue;
        out += segment.slice(cursor, matchStart);

        const numbers = parseMarkerGroup(group);
        if (numbers.some((value) => definedRefs.has(value))) {
          out += match[0];
          cursor = matchEnd;
          continue;
        }

        const resolved = resolve(numbers);
        if (resolved === null) {
          out += match[0];
          cursor = matchEnd;
          continue;
        }

        if (resolved.length > 0) {
          out += [...new Set(resolved)].map((value) => `[${value}]`).join('');
          cursor = matchEnd;
          continue;
        }

        const next = segment.slice(matchEnd);
        const hasSpaceBefore = /[ \t]$/.test(out);
        const spaceRun = /^[ \t]+/.exec(next)?.[0].length ?? 0;
        const hasSpaceAfter = spaceRun > 0;
        const atLineStart = out.length === 0 || /(?:^|\n)[ \t]*$/.test(out);
        const afterSpaces = hasSpaceAfter ? next.slice(spaceRun) : next;

        if (
          hasSpaceBefore &&
          !LINE_PREFIX_ONLY_RE.test(out) &&
          AFTER_STRIP_TRIM_BEFORE_RE.test(afterSpaces)
        ) {
          out = out.replace(/[ \t]+$/, '');
          cursor = matchEnd + spaceRun;
        } else if (hasSpaceAfter && (hasSpaceBefore || atLineStart)) {
          cursor = matchEnd + spaceRun;
        } else {
          cursor = matchEnd;
        }
      }

      out += segment.slice(cursor);

      return out;
    })
    .join('');

/**
 * Strips bare inline `[n]` / `[n, m]` citation markers outside fenced code,
 * inline code, escaped brackets, Markdown links, and link reference definitions,
 * cleaning up orphaned horizontal spacing around removed brackets.
 */
export const stripCitationMarkers = (text: string): string => {
  if (!text.includes('[')) return text;

  const segments = splitCodeSegments(text);
  const definedRefs = collectDefinedLinkRefs(segments);

  return rewriteCodeSegments(segments, definedRefs, () => []);
};

const isSkippedEdit = (
  edit: EditorEditItem,
  skipBlockIds?: ReadonlySet<string>
): boolean =>
  Boolean(
    skipBlockIds?.has(edit.blockId) &&
    (edit.mode === 'replace' || edit.mode === undefined)
  );

const editPayloadText = (
  edit: EditorEditItem,
  skipBlockIds?: ReadonlySet<string>
): string | null => {
  if (isSkippedEdit(edit, skipBlockIds)) return null;
  if ('markdown' in edit) return edit.markdown;
  if ('newText' in edit) return edit.newText;

  return null;
};

const mapEditPayload = (
  edit: EditorEditItem,
  transform: (value: string) => string,
  skipBlockIds?: ReadonlySet<string>
): EditorEditItem => {
  if (isSkippedEdit(edit, skipBlockIds)) return edit;
  if ('markdown' in edit) {
    const next = transform(edit.markdown);

    return next === edit.markdown ? edit : { ...edit, markdown: next };
  }
  if ('newText' in edit) {
    const next = transform(edit.newText);

    return next === edit.newText ? edit : { ...edit, newText: next };
  }

  return edit;
};

/** Normalizes text for case- and whitespace-insensitive citation matching. */
export const normalizeMatchText = (value: string): string =>
  value.toLowerCase().replaceAll(/\s+/g, ' ').trim();

/** Returns true when `text` references a source by its ID or non-generic title. */
export const textMentionsTitleOrId = (
  text: string,
  idValue: string,
  title: string
): boolean => {
  if (!text) return false;
  if (idValue.length >= 4 && text.includes(idValue)) return true;

  const cleanTitle = normalizeMatchText(title);

  return (
    cleanTitle.length >= 3 &&
    cleanTitle !== 'untitled' &&
    normalizeMatchText(text).includes(cleanTitle)
  );
};

const wordsOf = (text: string, minLength: number): string[] =>
  normalizeMatchText(text)
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= minLength && !STOP_WORDS.has(token));

/** Returns true when a reply shares at least two non-trivial plain-text terms with `blocks`. */
export const textReflectsBlocks = (
  text: string,
  blocks: ReadonlyArray<{ markdown: string }>
): boolean => {
  if (!text || blocks.length === 0) return false;

  const replyTokens = new Set(wordsOf(text, 5));
  if (replyTokens.size === 0) return false;

  let matches = 0;
  const seen = new Set<string>();

  for (const block of blocks) {
    const cleaned = markdownToPlainText(block.markdown);
    if (!cleaned) continue;

    for (const token of wordsOf(cleaned, 5)) {
      if (seen.has(token) || !replyTokens.has(token)) continue;
      seen.add(token);
      matches += 1;
      if (matches >= 2) return true;
    }
  }

  return false;
};

const pickBestBlock = (
  blocks: readonly CitationSourceBlock[],
  context: string
): { block: CitationSourceBlock; plain: string } | null => {
  const contextWords = new Set(wordsOf(context, 4));
  let best: { block: CitationSourceBlock; plain: string } | null = null;
  let bestScore = 0;

  for (const block of blocks) {
    const plain = markdownToPlainText(block.markdown);
    if (!plain) continue;

    const score = new Set(
      wordsOf(plain, 4).filter((word) => contextWords.has(word))
    ).size;

    if (score > bestScore) {
      best = { block, plain };
      bestScore = score;
    }
  }

  return best;
};

const stripTrailingEllipsis = (text: string): string =>
  text.replace(/(?:\.{3}|…)+$/, '').trimEnd();

const omitEmptySnippet = (citation: GroundedCitation): GroundedCitation => {
  if (citation.snippet !== undefined) return citation;
  const { snippet: _empty, ...rest } = citation;

  return rest;
};

const resolveCitation = (
  source: MutableCitationSource,
  context: string
): GroundedCitation => {
  const { blocks, citation } = source;
  if (citation.kind === 'web') return citation;

  const matched = blocks && pickBestBlock(blocks, context);
  if (matched) {
    return {
      ...citation,
      blockId: matched.block.id,
      snippet: clipCitationSnippet(matched.plain),
    };
  }

  const sanitizedSnippet = citation.snippet
    ? citationSnippet(citation.snippet)
    : undefined;
  if (sanitizedSnippet) {
    return { ...citation, snippet: sanitizedSnippet };
  }

  if (blocks && blocks.length > 0) {
    const fallback = citationSnippet(blocks.map((entry) => entry.markdown));
    if (fallback) return { ...citation, snippet: fallback };
  }

  return omitEmptySnippet({ ...citation, snippet: undefined });
};

const isDuplicatePageCitation = (
  existing: GroundedCitation,
  candidate: GroundedCitation
): 'keep-candidate' | 'keep-existing' | 'none' => {
  if (existing.kind !== 'page' || candidate.kind !== 'page') return 'none';

  const existingTitle = normalizeMatchText(existing.title);
  const candidateTitle = normalizeMatchText(candidate.title);
  if (!existingTitle || existingTitle !== candidateTitle) return 'none';

  const existingSnippet = existing.snippet
    ? normalizeMatchText(stripTrailingEllipsis(existing.snippet))
    : '';
  const candidateSnippet = candidate.snippet
    ? normalizeMatchText(stripTrailingEllipsis(candidate.snippet))
    : '';

  if (!existingSnippet && !candidateSnippet) {
    return candidate.blockId && !existing.blockId
      ? 'keep-candidate'
      : 'keep-existing';
  }
  if (!candidateSnippet) return 'keep-existing';
  if (!existingSnippet) return 'keep-candidate';
  if (existingSnippet === candidateSnippet) {
    return candidate.blockId && !existing.blockId
      ? 'keep-candidate'
      : 'keep-existing';
  }
  if (existingSnippet.startsWith(candidateSnippet)) return 'keep-existing';
  if (candidateSnippet.startsWith(existingSnippet)) return 'keep-candidate';

  return 'none';
};

/** Stateful grounded-citation registry returned by `createCitationSources`. */
export interface CitationSources {
  add(
    citation: GroundedCitation,
    options?:
      | readonly CitationSourceBlock[]
      | Readonly<{
          blocks?: readonly CitationSourceBlock[];
          grounded?: boolean;
        }>
  ): number;
  entries(): readonly CitationSourceEntry[];
  finalize(text: string): Readonly<{
    citations: GroundedCitation[];
    text: string;
  }>;
  finalize(
    text: string,
    options: FinalizeCitationsOptions
  ): Readonly<{
    citations: GroundedCitation[];
    edits: readonly EditorEditItem[];
    text: string;
  }>;
  formatPrompt(): string;
  get(indexOrId: number | string): GroundedCitation | undefined;
  ground(pageId: string): void;
  isGrounded(pageId: string): boolean;
  list(): readonly GroundedCitation[];
  prompt(): string;
  sanitizeEdits(
    edits: readonly EditorEditItem[],
    options?: SanitizeEditorEditsOptions
  ): readonly EditorEditItem[];
  values(): CitationSourceEntry[];
}

/**
 * Numbers every source the model sees, in first-seen order, so inline `[n]`
 * markers in a reply resolve to sanitized, deduplicated `citations`.
 */
export const createCitationSources = (
  initial: readonly GroundedCitation[] = []
): CitationSources => {
  const sources = new Map<string, MutableCitationSource>();

  const getByNumber = () =>
    new Map([...sources.values()].map((source) => [source.number, source]));

  const scanSegments = (
    segments: readonly string[],
    definedRefs: ReadonlySet<number>,
    byNumber: ReadonlyMap<number, MutableCitationSource>,
    onMatch: (source: MutableCitationSource, sentence: string) => void
  ) => {
    segments.forEach((segment, index) => {
      if (index % 2 === 1 || !segment.includes('[')) return;
      for (const sentence of segment.split(SENTENCE_RE)) {
        for (const match of sentence.matchAll(MARKER_RE)) {
          const group = match[1];
          if (!group) continue;
          const numbers = parseMarkerGroup(group);
          if (numbers.some((value) => definedRefs.has(value))) continue;
          for (const value of numbers) {
            const source = byNumber.get(value);
            if (source) onMatch(source, sentence);
          }
        }
      }
    });
  };

  function finalize(text: string): Readonly<{
    citations: GroundedCitation[];
    text: string;
  }>;
  function finalize(
    text: string,
    options: FinalizeCitationsOptions
  ): Readonly<{
    citations: GroundedCitation[];
    edits: readonly EditorEditItem[];
    text: string;
  }>;
  function finalize(
    text: string,
    options?: FinalizeCitationsOptions
  ): Readonly<{
    citations: GroundedCitation[];
    edits?: readonly EditorEditItem[];
    text: string;
  }> {
    const byNumber = getByNumber();
    const segments = splitCodeSegments(text);
    const definedRefs = collectDefinedLinkRefs(segments);
    const contextByNumber = new Map<number, string[]>();
    const order: MutableCitationSource[] = [];
    const ordered = new Set<number>();

    const recordMatch = (source: MutableCitationSource, sentence: string) => {
      contextByNumber.set(source.number, [
        ...(contextByNumber.get(source.number) ?? []),
        sentence,
      ]);
      if (!ordered.has(source.number)) {
        ordered.add(source.number);
        order.push(source);
      }
    };

    scanSegments(segments, definedRefs, byNumber, recordMatch);

    const inputEdits = options?.edits;
    const skipEditBlockIds = options?.skipEditBlockIds;

    if (inputEdits && inputEdits.length > 0) {
      for (const edit of inputEdits) {
        const payload = editPayloadText(edit, skipEditBlockIds);
        if (!payload || !payload.includes('[')) continue;
        const editSegments = splitCodeSegments(payload);
        const editDefinedRefs = collectDefinedLinkRefs(editSegments);
        scanSegments(editSegments, editDefinedRefs, byNumber, recordMatch);
      }
    }

    for (const source of sources.values()) {
      if (source.grounded && !ordered.has(source.number)) {
        ordered.add(source.number);
        order.push(source);
      }
    }

    const citations: GroundedCitation[] = [];
    const renumbered = new Map<number, number>();

    for (const source of order) {
      const resolved = resolveCitation(
        source,
        contextByNumber.get(source.number)?.join(' ') ?? text
      );

      let mergedIndex = -1;
      for (let idx = 0; idx < citations.length; idx += 1) {
        const decision = isDuplicatePageCitation(citations[idx], resolved);
        if (decision === 'none') continue;

        mergedIndex = idx;
        if (decision === 'keep-candidate') {
          citations[idx] = resolved;
        }
        break;
      }

      if (mergedIndex !== -1) {
        renumbered.set(source.number, mergedIndex + 1);
        continue;
      }

      citations.push(resolved);
      renumbered.set(source.number, citations.length);
    }

    const remapKnown = (numbers: readonly number[]): number[] =>
      numbers
        .map((value) => renumbered.get(value))
        .filter((value): value is number => value !== undefined);

    const rewritten = rewriteCodeSegments(segments, definedRefs, remapKnown);

    if (!options) {
      return { citations, text: rewritten };
    }

    const editMode = options.editMode ?? 'strip';
    const sanitizedEdits = (inputEdits ?? []).map((edit) =>
      mapEditPayload(
        edit,
        (payload) => {
          if (!payload.includes('[')) return payload;
          const editSegments = splitCodeSegments(payload);
          const editDefinedRefs = collectDefinedLinkRefs(editSegments);

          return rewriteCodeSegments(
            editSegments,
            editDefinedRefs,
            editMode === 'remap' ? remapKnown : () => []
          );
        },
        skipEditBlockIds
      )
    );

    return { citations, edits: sanitizedEdits, text: rewritten };
  }

  const addImpl: CitationSources['add'] = (citation, rawOptions) => {
    const options: Readonly<{
      blocks?: readonly CitationSourceBlock[];
      grounded?: boolean;
    }> = Array.isArray(rawOptions)
      ? { blocks: rawOptions }
      : ((rawOptions as
          | Readonly<{
              blocks?: readonly CitationSourceBlock[];
              grounded?: boolean;
            }>
          | undefined) ?? {});

    const existing = sources.get(citation.pageId);
    if (existing) {
      const nextSnippet =
        citation.kind === 'web'
          ? (citation.snippet ?? existing.citation.snippet)
          : (citationSnippet(citation.snippet) ?? existing.citation.snippet);
      existing.citation = omitEmptySnippet({
        ...existing.citation,
        ...citation,
        blockId: citation.blockId ?? existing.citation.blockId,
        snippet: nextSnippet,
      });
      existing.grounded ||= options.grounded ?? false;
      if (options.blocks) existing.blocks = options.blocks;

      return existing.number;
    }

    const number = sources.size + 1;
    sources.set(citation.pageId, {
      blocks: options.blocks,
      citation,
      grounded: options.grounded ?? false,
      number,
    });

    return number;
  };

  for (const item of initial) {
    addImpl(item);
  }

  const promptImpl = (): string => {
    if (sources.size === 0) return '';

    const lines = [...sources.values()].map(({ citation, number }) => {
      const title = JSON.stringify(
        citation.title.slice(0, MAX_PROMPT_TITLE_CHARS)
      );

      return citation.kind === 'web'
        ? `[${number}] web ${title} ${citation.url ?? citation.pageId}`
        : `[${number}] page ${title} (id ${citation.pageId})`;
    });

    return `<sources>\n${lines.join('\n')}\n</sources>`;
  };

  return {
    add: addImpl,
    entries: () => [...sources.values()],
    finalize,
    formatPrompt: promptImpl,
    get: (indexOrId: number | string) => {
      if (typeof indexOrId === 'number') {
        return getByNumber().get(indexOrId)?.citation;
      }
      return sources.get(indexOrId)?.citation;
    },
    ground(pageId: string): void {
      const source = sources.get(pageId);
      if (source) source.grounded = true;
    },
    isGrounded: (pageId: string): boolean =>
      sources.get(pageId)?.grounded ?? false,
    list: () => [...sources.values()].map((s) => s.citation),
    prompt: promptImpl,
    sanitizeEdits(
      edits: readonly EditorEditItem[],
      options?: SanitizeEditorEditsOptions
    ): readonly EditorEditItem[] {
      if (edits.length === 0) return edits;

      const byNumber = getByNumber();
      const skipBlockIds = options?.skipBlockIds;

      return edits.map((edit) =>
        mapEditPayload(
          edit,
          (payload) => {
            if (!payload.includes('[')) return payload;
            const editSegments = splitCodeSegments(payload);
            const editDefinedRefs = collectDefinedLinkRefs(editSegments);

            scanSegments(editSegments, editDefinedRefs, byNumber, (source) => {
              source.grounded = true;
            });

            return rewriteCodeSegments(editSegments, editDefinedRefs, () => []);
          },
          skipBlockIds
        )
      );
    },
    values: (): CitationSourceEntry[] => [...sources.values()],
  };
};
