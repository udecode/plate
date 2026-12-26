import { sanitizeUrl } from '../../core/render-spec';
import type { MarkPiece, ResolvedSyntax, RevealToken } from './types.internal';

const WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const SPACE_CHAR_RE = /\s/;
const PUNCT_CHAR_RE = /[\p{P}\p{S}]/u;
const MAX_INLINE_SCAN_DEPTH = 32;

const isWordChar = (ch: string | undefined): boolean =>
  Boolean(ch && WORD_CHAR_RE.test(ch));
const isDigitChar = (ch: string | undefined): boolean =>
  ch !== undefined && ch >= '0' && ch <= '9';
const isSpaceOrEdge = (ch: string | undefined): boolean =>
  ch === undefined || SPACE_CHAR_RE.test(ch);
const isPunctChar = (ch: string | undefined): boolean =>
  Boolean(ch && PUNCT_CHAR_RE.test(ch));

function countRun(text: string, from: number, end: number, ch: string): number {
  let run = 1;
  while (from + run < end && text[from + run] === ch) run += 1;
  return run;
}

function canFlank(
  text: string,
  delimStart: number,
  delimEnd: number,
  isUnderscore: boolean,
  side: 'close' | 'open'
): boolean {
  const before = delimStart > 0 ? text[delimStart - 1] : undefined;
  const after = delimEnd < text.length ? text[delimEnd] : undefined;
  const inner = side === 'open' ? after : before;
  const outer = side === 'open' ? before : after;
  if (isSpaceOrEdge(inner)) return false;
  if (
    !isUnderscore &&
    text[delimStart] === '*' &&
    ((isDigitChar(before) && isDigitChar(after)) ||
      before === '/' ||
      after === '/')
  ) {
    return false;
  }
  const flanking =
    !isPunctChar(inner) || isSpaceOrEdge(outer) || isPunctChar(outer);
  return flanking && !(isUnderscore && isWordChar(outer));
}

function findClosingBackticks(
  text: string,
  from: number,
  end: number,
  count: number
): number {
  let i = from;
  while (i <= end - count) {
    if (text[i] === '`') {
      const run = countRun(text, i, end, '`');
      if (run === count) return i;
      i += run;
      continue;
    }
    i += 1;
  }
  return -1;
}

function findMatchingDelim(
  text: string,
  from: number,
  end: number,
  delim: string,
  isUnderscore: boolean,
  noCloseFrom?: Map<string, number>
): number {
  const miss = noCloseFrom?.get(delim);
  if (miss !== undefined && from >= miss) return -1;
  const len = delim.length;
  const ch0 = delim[0];
  let i = from;
  while (i <= end - len) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') {
      const ticks = countRun(text, i, end, '`');
      const close = findClosingBackticks(text, i + ticks, end, ticks);
      i = close !== -1 ? close + ticks : i + ticks;
      continue;
    }
    if (ch === ch0 && text.startsWith(delim, i)) {
      if (ch0 === '*' || ch0 === '_') {
        const run = countRun(text, i, end, ch0);
        if (run === len && canFlank(text, i, i + len, isUnderscore, 'close')) {
          return i;
        }
        if (
          run === 3 &&
          (len === 2 || len === 1) &&
          canFlank(text, i, i + 3, isUnderscore, 'close')
        ) {
          const target = i + (3 - len);
          if (target > from) return target;
        }
        i += run;
        continue;
      }
      if (canFlank(text, i, i + len, isUnderscore, 'close')) return i;
    }
    i += 1;
  }
  noCloseFrom?.set(delim, from);
  return -1;
}

function findBalancedClose(
  text: string,
  from: number,
  end: number,
  openCh: string,
  closeCh: string
): number {
  let depth = 0;
  for (let i = from; i < end; i += 1) {
    const ch = text[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === openCh) depth += 1;
    else if (ch === closeCh) {
      if (depth === 0) return i;
      depth -= 1;
    }
  }
  return -1;
}

function parseLinkAt(text: string, start: number, end: number) {
  const isImage = text[start] === '!' && text[start + 1] === '[';
  const openBracket = isImage ? start + 1 : start;
  if (text[openBracket] !== '[') return null;
  const closeBracket = findBalancedClose(text, openBracket + 1, end, '[', ']');
  if (closeBracket === -1 || text[closeBracket + 1] !== '(') return null;
  const closeParen = findBalancedClose(text, closeBracket + 2, end, '(', ')');
  if (closeParen === -1) return null;
  const rawDest = text.slice(closeBracket + 2, closeParen).trim();
  if (!rawDest) return null;
  const url =
    rawDest.startsWith('<') && rawDest.endsWith('>')
      ? rawDest.slice(1, -1).trim()
      : (rawDest.split(/\s+/)[0] ?? '');
  return {
    isImage,
    labelEnd: closeBracket,
    labelStart: openBracket + 1,
    tokenEnd: closeParen + 1,
    url,
  };
}

function findInlineMathClose(text: string, from: number, to: number): number {
  const next = text[from + 1];
  if (!next || SPACE_CHAR_RE.test(next)) return -1;
  for (let j = from + 1; j < to; j += 1) {
    if (text[j] === '\\') {
      j += 1;
      continue;
    }
    if (
      text[j] === '$' &&
      text[j - 1] !== ' ' &&
      text[j - 1] !== '\t' &&
      text[j + 1] !== '$' &&
      !(j + 1 < to && /\d/.test(text[j + 1]))
    ) {
      return j;
    }
  }
  return -1;
}

export function scanInline(
  text: string,
  from: number,
  to: number,
  baseOffset: number,
  syntax: ResolvedSyntax,
  tokens: RevealToken[],
  noCloseFrom = new Map<string, number>(),
  initialDepth = 0
): void {
  const emitWrapped = (
    start: number,
    contentStart: number,
    contentEnd: number,
    end: number,
    attrsOrMarks: Readonly<Record<string, string>> | readonly MarkPiece[]
  ): void => {
    const absStart = baseOffset + start;
    const absCStart = baseOffset + contentStart;
    const absCEnd = baseOffset + contentEnd;
    const absEnd = baseOffset + end;
    tokens.push({
      delimiters: [
        { end: absCStart, kind: 'hide', start: absStart },
        { end: absEnd, kind: 'hide', start: absCEnd },
      ],
      end: absEnd,
      marks: Array.isArray(attrsOrMarks)
        ? attrsOrMarks
        : [{ attrs: attrsOrMarks, end: absCEnd, start: absCStart }],
      start: absStart,
    });
  };

  const matchSymmetricDelim = (
    i: number,
    end: number,
    delim: string,
    attr: string,
    depth: number
  ): number => {
    const len = delim.length;
    if (!canFlank(text, i, i + len, false, 'open')) return -1;
    const close = findMatchingDelim(
      text,
      i + len,
      end,
      delim,
      false,
      noCloseFrom
    );
    if (close <= i + len) return -1;
    emitWrapped(i, i + len, close, close + len, { [attr]: 'true' });
    visit(i + len, close, depth + 1);
    return close + len;
  };

  const visit = (start: number, end: number, depth: number): void => {
    if (depth >= MAX_INLINE_SCAN_DEPTH) return;
    let i = start;
    while (i < end) {
      const ch = text[i];

      if (ch === '\\' && i + 1 < end && PUNCT_CHAR_RE.test(text[i + 1])) {
        tokens.push({
          delimiters: [
            { end: baseOffset + i + 1, kind: 'hide', start: baseOffset + i },
          ],
          end: baseOffset + i + 2,
          marks: [],
          start: baseOffset + i,
        });
        i += 2;
        continue;
      }

      if (ch === '`') {
        const ticks = countRun(text, i, end, '`');
        const close = findClosingBackticks(text, i + ticks, end, ticks);
        if (close > i + ticks) {
          emitWrapped(i, i + ticks, close, close + ticks, {
            'data-live-markdown-code': 'true',
          });
          i = close + ticks;
          continue;
        }
        i += ticks;
        continue;
      }

      if (syntax.math && ch === '$' && text[i + 1] !== '$') {
        const close = findInlineMathClose(text, i, end);
        if (close > i + 1) {
          const mathMarks: MarkPiece[] = [
            {
              attrs: { 'data-live-markdown-math': 'true' },
              end: baseOffset + close,
              start: baseOffset + i + 1,
            },
          ];
          const mathContent = text.slice(i + 1, close);
          for (const match of mathContent.matchAll(/[A-Za-z\u0370-\u03FF]+/g)) {
            const idx = match.index;
            if (idx > 0 && mathContent[idx - 1] === '\\') continue;
            mathMarks.push({
              attrs: { 'data-live-markdown-math-var': 'true' },
              end: baseOffset + i + 1 + idx + match[0].length,
              start: baseOffset + i + 1 + idx,
            });
          }
          emitWrapped(i, i + 1, close, close + 1, mathMarks);
          i = close + 1;
          continue;
        }
      }

      if (syntax.wikilink && ch === '[' && text[i + 1] === '[') {
        const close = text.indexOf(']]', i + 2);
        if (close > i + 2 && close < end) {
          const inner = text.slice(i + 2, close);
          if (!inner.includes('[') && !inner.includes('\n')) {
            const pipe = inner.indexOf('|');
            const target = (pipe === -1 ? inner : inner.slice(0, pipe)).trim();
            const labelStart = pipe === -1 ? i + 2 : i + 2 + pipe + 1;
            if (target && close > labelStart) {
              emitWrapped(i, labelStart, close, close + 2, {
                'data-live-markdown-target': target,
                'data-live-markdown-wikilink': 'true',
              });
              i = close + 2;
              continue;
            }
          }
        }
      }

      if (ch === '[' || (ch === '!' && text[i + 1] === '[')) {
        const link = parseLinkAt(text, i, end);
        if (link && link.labelEnd > link.labelStart) {
          const safeHref = sanitizeUrl(link.url);
          const linkAttrs: Record<string, string> = link.isImage
            ? { 'data-live-markdown-image': 'true' }
            : { 'data-live-markdown-link': 'true' };
          if (safeHref !== null) {
            linkAttrs['data-live-markdown-href'] = safeHref;
          }
          emitWrapped(
            i,
            link.labelStart,
            link.labelEnd,
            link.tokenEnd,
            linkAttrs
          );
          visit(link.labelStart, link.labelEnd, depth + 1);
          i = link.tokenEnd;
          continue;
        }
      }

      const symAttr =
        ch === '~' && text[i + 1] === '~'
          ? 'data-live-markdown-strike'
          : syntax.highlight && ch === '=' && text[i + 1] === '='
            ? 'data-live-markdown-highlight'
            : null;
      if (symAttr) {
        const next = matchSymmetricDelim(i, end, ch + ch, symAttr, depth);
        if (next !== -1) {
          i = next;
          continue;
        }
      }

      if (ch === '*' || ch === '_') {
        const isUnderscore = ch === '_';
        const run = countRun(text, i, end, ch);
        if (run > 3) {
          i += run;
          continue;
        }
        let matched = false;
        for (const tryLen of run === 3 ? [3, 2, 1] : run === 2 ? [2, 1] : [1]) {
          if (!canFlank(text, i, i + tryLen, isUnderscore, 'open')) continue;
          const close = findMatchingDelim(
            text,
            i + tryLen,
            end,
            ch.repeat(tryLen),
            isUnderscore,
            noCloseFrom
          );
          if (
            close > i + tryLen &&
            (run !== 3 ||
              tryLen !== 2 ||
              findMatchingDelim(text, i + 3, close, ch, isUnderscore) !== -1)
          ) {
            const attrs: Record<string, string> =
              tryLen === 3
                ? {
                    'data-live-markdown-bold': 'true',
                    'data-live-markdown-italic': 'true',
                  }
                : tryLen === 2
                  ? { 'data-live-markdown-bold': 'true' }
                  : { 'data-live-markdown-italic': 'true' };
            emitWrapped(i, i + tryLen, close, close + tryLen, attrs);
            visit(i + tryLen, close, depth + 1);
            i = close + tryLen;
            matched = true;
            break;
          }
        }
        if (matched) continue;
      }

      i += 1;
    }
  };

  visit(from, to, initialDepth);
}

export function isOffsetInsideInlineBackticks(
  text: string,
  limit: number
): boolean {
  let openTicks = 0;
  let i = 0;
  const end = Math.min(limit, text.length);
  while (i < end) {
    if (openTicks === 0 && text.charCodeAt(i) === 0x5c) {
      i += 2;
      continue;
    }
    if (text.charCodeAt(i) === 0x60) {
      const run = countRun(text, i, text.length, '`');
      if (openTicks === 0) openTicks = run;
      else if (openTicks === run) openTicks = 0;
      i += run;
      continue;
    }
    i += 1;
  }
  return openTicks > 0;
}
