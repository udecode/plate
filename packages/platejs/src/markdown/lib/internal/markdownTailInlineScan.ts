import {
  countTrailingBackslashes,
  type MarkdownTailGrammar,
  scanCodeTicks,
} from './markdownTailBlocks';

const UNICODE_WS = /[\s\u00A0]/u;
const UNICODE_PUNCT = /[\p{P}\p{S}]/u;
const CJK_CHAR =
  /[\u3000-\u303F\u3040-\u309F\u30A0-\u30FF\u3130-\u318F\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/u;

export const isWhitespace = (ch: string | undefined) =>
  !ch || UNICODE_WS.test(ch);
export const isPunctuation = (ch: string | undefined) =>
  !!ch && UNICODE_PUNCT.test(ch);
const isCjkOrCjkPunct = (ch: string | undefined) => !!ch && CJK_CHAR.test(ch);

const STREAMING_URL_SCHEMES = ['https://', 'http://'] as const;

export const isStreamingUrlPrefix = (dest: string): boolean => {
  if (!dest || /[\s<>]/.test(dest)) return false;

  let parenDepth = 0;

  for (const ch of dest) {
    if (ch === '(') {
      parenDepth += 1;
      if (parenDepth > 4) return false;
    } else if (ch === ')') {
      parenDepth -= 1;
      if (parenDepth < 0) return false;
    }
  }

  if (
    dest.startsWith('/') ||
    dest.startsWith('./') ||
    dest.startsWith('../') ||
    dest.startsWith('#') ||
    dest.startsWith('www.') ||
    dest.toLowerCase().startsWith('mailto:')
  ) {
    return true;
  }

  const lower = dest.toLowerCase();

  return STREAMING_URL_SCHEMES.some(
    (scheme) => lower.startsWith(scheme) || scheme.startsWith(lower)
  );
};

export type DelimiterEntry = {
  canClose: boolean;
  canOpen: boolean;
  char: '*' | '_' | '~';
  count: number;
  index: number;
  initialCount: number;
};

export type InlineScanState = Readonly<{
  codeSpan: { start: number; ticks: number } | null;
  delimiters: DelimiterEntry[];
  hasTrailingBackslash: boolean;
  inUnclosedHtml: boolean;
  lastMatchedCloserEnd: number;
  linkOpen: {
    bracket: number;
    destStart: number;
    isImage: boolean;
    labelEnd: number;
    parenDepth: number;
  } | null;
  mathIsCurrency: boolean;
  mathStart: number;
}>;

const classifyFlanking = (
  char: '*' | '_' | '~',
  before: string | undefined,
  after: string | undefined,
  cjkFriendly: boolean
): Readonly<{ canClose: boolean; canOpen: boolean }> => {
  const beforeWs = isWhitespace(before);
  const afterWs = isWhitespace(after);
  const beforePunct = isPunctuation(before);
  const afterPunct = isPunctuation(after);

  let leftFlanking = !afterWs && (!afterPunct || beforeWs || beforePunct);
  let rightFlanking = !beforeWs && (!beforePunct || afterWs || afterPunct);

  if (cjkFriendly && char !== '_') {
    if (!afterWs && isCjkOrCjkPunct(before)) leftFlanking = true;
    if (!beforeWs && isCjkOrCjkPunct(after)) rightFlanking = true;
  }

  if (char === '_') {
    return {
      canClose: rightFlanking && (!leftFlanking || afterPunct),
      canOpen: leftFlanking && (!rightFlanking || beforePunct),
    };
  }

  return {
    canClose: rightFlanking,
    canOpen: leftFlanking,
  };
};

export const scanInlineRegion = (
  region: string,
  grammar: MarkdownTailGrammar
): InlineScanState => {
  // Scan raw input before trimming a trailing backslash because backslashes
  // inside code spans are literal.
  let codeSpan: { start: number; ticks: number } | null = null;
  let mathStart = -1;
  let mathIsCurrency = false;
  let linkOpen: {
    bracket: number;
    destStart: number;
    isImage: boolean;
    labelEnd: number;
    parenDepth: number;
  } | null = null;
  const openBrackets: Array<{ index: number; isImage: boolean }> = [];
  let inUnclosedHtml = false;
  let inUnclosedAutolink = false;
  let lastMatchedCloserEnd = -1;
  const delimiters: DelimiterEntry[] = [];
  const hasTrailingBackslash =
    countTrailingBackslashes(region, region.length) % 2 === 1;

  for (let i = 0; i < region.length; i++) {
    const ch = region[i];

    if (codeSpan) {
      if (ch === '`') {
        const end = scanCodeTicks(region, i, region.length);

        if (end - i === codeSpan.ticks) {
          codeSpan = null;
        }
        i = end - 1;
      }
      continue;
    }

    if (ch === '\\') {
      i += 1;
      continue;
    }

    if (linkOpen) {
      if (ch === '(') {
        linkOpen.parenDepth += 1;
      } else if (ch === ')') {
        if (linkOpen.parenDepth > 0) {
          linkOpen.parenDepth -= 1;
        } else {
          for (const d of delimiters) {
            if (d.index > linkOpen.bracket) d.count = 0;
          }
          linkOpen = null;
        }
      } else if (ch === '\n') {
        linkOpen = null;
      }
      continue;
    }

    if (ch === '`' && !inUnclosedAutolink) {
      const end = scanCodeTicks(region, i, region.length);

      codeSpan = { start: i, ticks: end - i };
      i = end - 1;
      continue;
    }

    if (ch === '<') {
      if (region.startsWith('<!--', i)) {
        const closeIdx = region.indexOf('-->', i + 4);

        if (closeIdx === -1) {
          inUnclosedHtml = true;
          break;
        }
        i = closeIdx + 2;
        continue;
      }
      if (region.startsWith('<?', i)) {
        const closeIdx = region.indexOf('?>', i + 2);

        if (closeIdx === -1) {
          inUnclosedHtml = true;
          break;
        }
        i = closeIdx + 1;
        continue;
      }
      if (region.startsWith('<![CDATA[', i)) {
        const closeIdx = region.indexOf(']]>', i + 9);

        if (closeIdx === -1) {
          inUnclosedHtml = true;
          break;
        }
        i = closeIdx + 2;
        continue;
      }
      if (/^<(?:https?:\/\/|mailto:)/i.test(region.slice(i))) {
        let end = i + 1;

        while (end < region.length) {
          const code = region.charCodeAt(end);

          if (code <= 0x20 || code === 0x7f || code === 0x3c || code === 0x3e) {
            break;
          }
          end += 1;
        }
        if (end < region.length && region[end] === '>') {
          i = end;
          continue;
        }
        if (end === region.length) {
          inUnclosedAutolink = true;
        }
        continue;
      }
      if (/^<\/?[A-Za-z!]/.test(region.slice(i))) {
        let quote: '"' | "'" | null = null;
        let closeIdx = -1;

        for (let j = i + 1; j < region.length; j++) {
          const c = region[j];

          if (quote) {
            if (c === quote) quote = null;
            continue;
          }
          if (c === '"' || c === "'") {
            quote = c;
            continue;
          }
          if (c === '>') {
            closeIdx = j;
            break;
          }
          if (c === '\n' && region[j + 1] === '\n') break;
        }
        if (closeIdx !== -1) {
          i = closeIdx;
          continue;
        }
      }
    }

    if (
      grammar.math &&
      ch === '$' &&
      region[i + 1] !== '$' &&
      region[i - 1] !== '$'
    ) {
      if (mathStart === -1) {
        if (inUnclosedAutolink) continue;
        const next = region[i + 1];
        const prev = region[i - 1];
        const closesEmphasisAroundDollar =
          prev !== undefined &&
          (prev === '*' || prev === '_' || prev === '~') &&
          next === prev;

        if (!closesEmphasisAroundDollar) {
          // Track every unescaped single `$` toggle to match micromark's
          // parity, while marking currency-like openers so they neither skip
          // emphasis healing nor inject a synthetic closing `$`.
          mathStart = i;
          mathIsCurrency =
            !next ||
            isWhitespace(next) ||
            /^\d[\d,]*(?:\.\d+)?(?:[kKmMbBtT%]|(?:\s*(?:[-–]|\/)\s*\d[\d,]*(?:\.\d+)?[kKmMbBtT%]?))?(?=\s|[.,;:!?)/-]|$)/.test(
              region.slice(i + 1)
            );
        }
      } else {
        mathStart = -1;
        mathIsCurrency = false;
      }
      continue;
    }

    if (mathStart !== -1 && !mathIsCurrency) continue;

    if (ch === '!' && region[i + 1] === '[' && !inUnclosedAutolink) {
      openBrackets.push({ index: i, isImage: true });
      i += 1;
      continue;
    }

    if (ch === '[' && !inUnclosedAutolink) {
      openBrackets.push({ index: i, isImage: false });
      continue;
    }

    if (ch === ']') {
      const matched = openBrackets.pop();

      if (matched && region[i + 1] === '(') {
        linkOpen = {
          bracket: matched.index,
          destStart: i + 2,
          isImage: matched.isImage,
          labelEnd: i,
          parenDepth: 0,
        };
        i += 1;
        continue;
      }
      if (matched) continue;
    }

    if (
      (ch === '*' && grammar.attention !== null) ||
      (ch === '_' && grammar.attention !== null) ||
      (ch === '~' && grammar.strikethrough !== null)
    ) {
      let end = i;

      while (end < region.length && region[end] === ch) end += 1;
      const count = end - i;
      const before = i > 0 ? region[i - 1] : undefined;
      const after = end < region.length ? region[end] : undefined;
      const cjk =
        ch === '~'
          ? grammar.strikethrough === 'cjkFriendly'
          : grammar.attention === 'cjkFriendly';

      if (ch === '~' && count !== 2 && count !== 1) {
        i = end - 1;
        continue;
      }

      const flanking = classifyFlanking(ch, before, after, cjk);
      const openingPunctAtEof =
        end === region.length &&
        before !== undefined &&
        /[([{]/.test(before) &&
        !delimiters.some(
          (d) => d.char === ch && d.count === count && d.canOpen
        );
      const { canOpen } = flanking;
      const canClose = openingPunctAtEof ? false : flanking.canClose;
      let remaining = count;

      if (canClose) {
        for (let d = delimiters.length - 1; d >= 0 && remaining > 0; d--) {
          const opener = delimiters[d];

          if (opener.char !== ch || !opener.canOpen || opener.count === 0) {
            continue;
          }
          if (ch === '~' && opener.count !== remaining) continue;
          if (
            ch !== '~' &&
            (opener.canClose || canOpen) &&
            (opener.count + remaining) % 3 === 0 &&
            (opener.count % 3 !== 0 || remaining % 3 !== 0)
          ) {
            continue;
          }
          const used =
            ch === '~'
              ? opener.count
              : remaining >= 2 && opener.count >= 2
                ? 2
                : 1;

          opener.count -= used;
          remaining -= used;
          lastMatchedCloserEnd = end - remaining;
          for (let inner = d + 1; inner < delimiters.length; inner++) {
            delimiters[inner].count = 0;
          }
          if (opener.count > 0 && remaining > 0) d += 1;
        }
      }

      if (remaining > 0 && canOpen && !inUnclosedAutolink) {
        delimiters.push({
          canClose,
          canOpen,
          char: ch,
          count: remaining,
          index: end - remaining,
          initialCount: count,
        });
      }

      i = end - 1;
    }
  }

  return {
    codeSpan,
    delimiters,
    hasTrailingBackslash,
    inUnclosedHtml,
    lastMatchedCloserEnd,
    linkOpen,
    mathIsCurrency,
    mathStart,
  };
};
