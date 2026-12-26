import {
  buildMatchingCloseParens,
  ESCAPABLE_ASCII_PUNCT_RE,
  extractPlateTagFallback,
  findClosingTicks,
  isFenceClose,
  isHorizontalRule,
  isSpace,
  isTableSeparatorRow,
  isTagNameChar,
  MAX_TAG_SCAN_CHARS,
  type OpenMdxFrame,
  parseFenceOpen,
  PLATE_MDX_FALLBACK_ATTRS,
  PLATE_MDX_TAG_NAMES,
  scanLinkEnd,
  scanTag,
  stripLinePrefix,
  WORD_CHAR_RE,
} from './citationsHtmlScan.internal';

const DEFAULT_SNIPPET_CHARS = 180;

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
              depth,
              scanInline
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
              depth,
              scanInline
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
