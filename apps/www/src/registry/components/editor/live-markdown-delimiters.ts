import {
  type Block,
  deleteRange,
  elementOf,
  ends,
  insertText,
  isCollapsed,
  isElementNode,
  type NodeJSON,
  point,
  type Point,
  rangeOf,
  select,
  selectionOf,
  span,
  type Transaction,
} from 'platejs';
import { liveMarkdownGetMode } from 'platejs/markdown';
import type { Editor } from 'platejs/react';

export const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

const blocksOf = (reader: Editor | Transaction, root?: string): Block[] => {
  const { doc } = reader.state;
  const size = doc.size(root);
  if (size <= 0) return [];
  const out: Block[] = [];
  for (const [key, at] of doc.nodes(span(0, size, root))) {
    if (doc.resolve(at).length === 0) {
      const blk = elementOf(reader, key);
      if (blk) out.push(blk);
    }
  }
  return out;
};

const LINE_PREFIX_RE =
  /^\s*(?:>\s?)*(?:#{1,6}\s+|[-*+]\s+(?:\[[ x]\]\s+)?|\d+[.)]\s+)?/i;

type Delimiter = '**' | '_' | '`';
type SpanKey = Delimiter | '~~' | '==';

type InlineSpan = {
  close: number;
  contentEnd: number;
  contentStart: number;
  end: number;
  key: SpanKey;
  open: number;
  removeLen: number;
  start: number;
};

type Segment = {
  blockIndex: number;
  /** Preserved caret offset for collapsed word-wrap or inside-span unwrap. */
  caret?: number;
  /** Offsets of the delimiters to remove when the text is already wrapped. */
  close?: number;
  end: number;
  marker: string;
  open?: number;
  removeLen?: number;
  start: number;
};

const WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const SPACE_CHAR_RE = /\s/u;
const PUNCT_CHAR_RE = /[\p{P}\p{S}]/u;

const isSpaceOrEdge = (ch: string | undefined) =>
  ch === undefined || SPACE_CHAR_RE.test(ch);

const isPunctChar = (ch: string | undefined) =>
  Boolean(ch && PUNCT_CHAR_RE.test(ch));

const isWordChar = (ch: string | undefined) =>
  Boolean(ch && WORD_CHAR_RE.test(ch));

const isInlineWordNeighbor = (ch: string | undefined) =>
  isWordChar(ch) || ch === '_';

function canOpenFlank(
  text: string,
  delimStart: number,
  delimEnd: number,
  isUnderscore: boolean
) {
  const before = delimStart > 0 ? text[delimStart - 1] : undefined;
  const after = delimEnd < text.length ? text[delimEnd] : undefined;

  if (isSpaceOrEdge(after)) return false;

  const leftFlanking =
    !isPunctChar(after) || isSpaceOrEdge(before) || isPunctChar(before);

  if (!leftFlanking) return false;

  return !(isUnderscore && isWordChar(before));
}

function canCloseFlank(
  text: string,
  delimStart: number,
  delimEnd: number,
  isUnderscore: boolean
) {
  const before = delimStart > 0 ? text[delimStart - 1] : undefined;
  const after = delimEnd < text.length ? text[delimEnd] : undefined;

  if (isSpaceOrEdge(before)) return false;

  const rightFlanking =
    !isPunctChar(before) || isSpaceOrEdge(after) || isPunctChar(after);

  if (!rightFlanking) return false;

  return !(isUnderscore && isWordChar(after));
}

function findClosingBackticks(
  text: string,
  from: number,
  end: number,
  count: number
) {
  let i = from;

  while (i <= end - count) {
    if (text[i] === '`') {
      let run = 1;

      while (i + run < end && text[i + run] === '`') run += 1;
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
  isUnderscore: boolean
) {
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
      let ticks = 1;

      while (i + ticks < end && text[i + ticks] === '`') ticks += 1;
      const close = findClosingBackticks(text, i + ticks, end, ticks);

      i = close !== -1 ? close + ticks : i + ticks;
      continue;
    }
    if (ch === ch0 && text.startsWith(delim, i)) {
      if (ch0 === '*' || ch0 === '_') {
        let run = len;

        while (i + run < end && text[i + run] === ch0) run += 1;
        if (run === len && canCloseFlank(text, i, i + len, isUnderscore)) {
          return i;
        }
        if (
          run === 3 &&
          (len === 2 || len === 1) &&
          canCloseFlank(text, i, i + 3, isUnderscore)
        ) {
          const target = i + (3 - len);

          if (target > from) return target;
        }
        i += run;
        continue;
      }
      if (canCloseFlank(text, i, i + len, isUnderscore)) return i;
    }
    i += 1;
  }

  return -1;
}

/** Scans CommonMark-flanking inline spans (including adjacent nested emphasis and multi-backtick code). */
function scanInlineSpans(
  text: string,
  from = 0,
  to = text.length,
  spans: InlineSpan[] = []
): InlineSpan[] {
  let i = from;

  while (i < to) {
    const ch = text[i];

    if (ch === '\\') {
      i += 2;
      continue;
    }

    if (ch === '`') {
      let ticks = 1;

      while (i + ticks < to && text[i + ticks] === '`') ticks += 1;
      const close = findClosingBackticks(text, i + ticks, to, ticks);

      if (close !== -1 && close > i + ticks) {
        spans.push({
          close,
          contentEnd: close,
          contentStart: i + ticks,
          end: close + ticks,
          key: '`',
          open: i,
          removeLen: ticks,
          start: i,
        });
        i = close + ticks;
        continue;
      }
      i += ticks;
      continue;
    }

    if ((ch === '~' || ch === '=') && text[i + 1] === ch) {
      const delim = ch === '~' ? '~~' : '==';

      if (canOpenFlank(text, i, i + 2, false)) {
        const close = findMatchingDelim(text, i + 2, to, delim, false);

        if (close !== -1 && close > i + 2) {
          spans.push({
            close,
            contentEnd: close,
            contentStart: i + 2,
            end: close + 2,
            key: delim,
            open: i,
            removeLen: 2,
            start: i,
          });
          scanInlineSpans(text, i + 2, close, spans);
          i = close + 2;
          continue;
        }
      }
    }

    if (ch === '*' || ch === '_') {
      const isUnderscore = ch === '_';
      let run = 1;

      while (i + run < to && text[i + run] === ch) run += 1;
      if (run > 3) {
        i += run;
        continue;
      }
      let matched = false;

      for (const tryLen of run === 3 ? [3, 2, 1] : run === 2 ? [2, 1] : [1]) {
        const delim = ch.repeat(tryLen);

        if (!canOpenFlank(text, i, i + tryLen, isUnderscore)) continue;
        const close = findMatchingDelim(
          text,
          i + tryLen,
          to,
          delim,
          isUnderscore
        );

        if (
          close !== -1 &&
          close > i + tryLen &&
          (run !== 3 ||
            tryLen !== 2 ||
            findMatchingDelim(text, i + 3, close, ch, isUnderscore) !== -1)
        ) {
          if (tryLen === 3) {
            spans.push(
              {
                close,
                contentEnd: close,
                contentStart: i + 3,
                end: close + 3,
                key: '**',
                open: i + 1,
                removeLen: 2,
                start: i,
              },
              {
                close,
                contentEnd: close,
                contentStart: i + 3,
                end: close + 3,
                key: '_',
                open: i + 2,
                removeLen: 1,
                start: i,
              }
            );
          } else {
            spans.push({
              close,
              contentEnd: close,
              contentStart: i + tryLen,
              end: close + tryLen,
              key: tryLen === 2 ? '**' : '_',
              open: i,
              removeLen: tryLen,
              start: i,
            });
          }
          scanInlineSpans(text, i + tryLen, close, spans);
          i = close + tryLen;
          matched = true;
          break;
        }
      }
      if (matched) continue;
    }

    i += 1;
  }

  return spans;
}

function findEnclosingSpan(
  spans: readonly InlineSpan[],
  delimiter: Delimiter,
  start: number,
  end: number,
  strict: boolean
) {
  let best: InlineSpan | undefined;

  for (const candidate of spans) {
    if (candidate.key !== delimiter) continue;
    const inside = strict
      ? candidate.start < start && end < candidate.end
      : candidate.start <= start && end <= candidate.end;

    if (!inside) continue;
    if (!best || candidate.end - candidate.start < best.end - best.start) {
      best = candidate;
    }
  }

  return best;
}

/** Fits a selection in one line to the text a delimiter can wrap. */
function getLineSegment(
  line: string,
  from: number,
  to: number,
  delimiter: Delimiter
): Omit<Segment, 'blockIndex'> | null {
  const collapsed = from === to;
  const allSpans = scanInlineSpans(line);
  let start = from;
  let end = to;

  if (collapsed) {
    const countRun = (index: number, ch: string, step: -1 | 1) => {
      let n = 0;
      let i = index;

      while (i >= 0 && i < line.length && line[i] === ch) {
        n += 1;
        i += step;
      }

      return n;
    };
    let emptyPairLen = 0;

    if (delimiter === '**') {
      if (
        (countRun(start - 1, '*', -1) >= 2 && countRun(end, '*', 1) >= 2) ||
        (countRun(start - 1, '_', -1) >= 2 && countRun(end, '_', 1) >= 2)
      ) {
        emptyPairLen = 2;
      }
    } else if (delimiter === '_') {
      for (const ch of ['_', '*']) {
        const leftRun = countRun(start - 1, ch, -1);
        const rightRun = countRun(end, ch, 1);

        if (leftRun === rightRun && (leftRun === 1 || leftRun === 3)) {
          emptyPairLen = 1;
          break;
        }
      }
    } else {
      const leftRun = countRun(start - 1, '`', -1);
      const rightRun = countRun(end, '`', 1);

      if (leftRun >= 1 && leftRun === rightRun) {
        emptyPairLen = leftRun;
      }
    }

    if (emptyPairLen > 0) {
      return {
        close: end,
        end,
        marker: delimiter,
        open: start - emptyPairLen,
        removeLen: emptyPairLen,
        start,
      };
    }

    const activeSpan = findEnclosingSpan(
      allSpans,
      delimiter,
      start,
      start,
      true
    );

    if (activeSpan) {
      return {
        caret: Math.max(
          activeSpan.contentStart,
          Math.min(start, activeSpan.contentEnd)
        ),
        close: activeSpan.close,
        end: activeSpan.contentEnd,
        marker: delimiter,
        open: activeSpan.open,
        removeLen: activeSpan.removeLen,
        start: activeSpan.contentStart,
      };
    }

    const prefixLen = LINE_PREFIX_RE.exec(line)?.[0].length ?? 0;

    if (start >= prefixLen) {
      let wordStart = start;
      let wordEnd = start;

      while (
        wordStart > prefixLen &&
        WORD_CHAR_RE.test(line[wordStart - 1] ?? '')
      ) {
        wordStart -= 1;
      }
      while (wordEnd < line.length && WORD_CHAR_RE.test(line[wordEnd] ?? '')) {
        wordEnd += 1;
      }
      if (wordEnd > wordStart) {
        const wordSpan = findEnclosingSpan(
          allSpans,
          delimiter,
          wordStart,
          wordEnd,
          false
        );
        const isInsideWord =
          isInlineWordNeighbor(line[wordStart - 1]) ||
          isInlineWordNeighbor(line[wordEnd]);

        return {
          caret: start,
          close: wordSpan?.close,
          end: Math.min(wordEnd, wordSpan?.contentEnd ?? wordEnd),
          marker: delimiter === '_' && isInsideWord ? '*' : delimiter,
          open: wordSpan?.open,
          removeLen: wordSpan?.removeLen,
          start: Math.max(wordStart, wordSpan?.contentStart ?? wordStart),
        };
      }
    }

    return {
      end,
      marker: delimiter,
      start,
    };
  }

  start = Math.max(start, LINE_PREFIX_RE.exec(line)?.[0].length ?? 0);
  while (start < end && /\s/.test(line[start])) start += 1;
  while (start < end && /\s/.test(line[end - 1])) end -= 1;

  // Double-clicking a word can catch one delimiter of the span around it.
  for (const itemSpan of allSpans) {
    if (
      start > itemSpan.start &&
      end > itemSpan.contentEnd &&
      end <= itemSpan.end
    ) {
      end = itemSpan.contentEnd;
    }
    if (
      end < itemSpan.end &&
      start >= itemSpan.start &&
      start < itemSpan.contentStart
    ) {
      start = itemSpan.contentStart;
    }
  }

  if (start >= end) return null;

  const foundSpan = findEnclosingSpan(allSpans, delimiter, start, end, false);
  const isInsideWord =
    isInlineWordNeighbor(line[start - 1]) || isInlineWordNeighbor(line[end]);

  return {
    close: foundSpan?.close,
    end: Math.min(end, foundSpan?.contentEnd ?? end),
    // `_` is literal inside a word.
    marker: delimiter === '_' && isInsideWord ? '*' : delimiter,
    open: foundSpan?.open,
    removeLen: foundSpan?.removeLen,
    start: Math.max(start, foundSpan?.contentStart ?? start),
  };
}

/** Wraps or unwraps every selected line in `delimiter`, keeping the selection on the same text. */
export function toggleDelimiter(editor: Editor, delimiter: Delimiter) {
  const selRange = rangeOf(selectionOf(editor));

  if (!selRange || liveMarkdownGetMode(editor) === 'read') {
    return false;
  }

  const { from, root, to } = ends(selRange);
  const topBlocks = blocksOf(editor, root);
  const fromIdx = topBlocks.findIndex(
    (blk) => from >= blk.at && from <= blk.end + 1
  );
  const toIdx = topBlocks.findIndex((blk) => to >= blk.at && to <= blk.end + 1);
  if (fromIdx === -1 || toIdx === -1) return false;

  const collapsed = isCollapsed(selRange);
  const backward = selRange.anchor.pos > selRange.focus.pos;
  const segments: Segment[] = [];

  for (let index = fromIdx; index <= toIdx; index += 1) {
    const blk = topBlocks[index];
    if (!blk) continue;

    const text = nodeText(blk.node);
    const selectedStart =
      index === fromIdx
        ? Math.max(0, Math.min(text.length, from - blk.start))
        : 0;
    const selectedEnd =
      index === toIdx
        ? Math.max(0, Math.min(text.length, to - blk.start))
        : text.length;
    let lineStart = 0;

    for (const line of text.split('\n')) {
      const lineFrom = Math.max(selectedStart - lineStart, 0);
      const lineTo = Math.min(selectedEnd - lineStart, line.length);
      const isSelected = collapsed
        ? lineFrom === lineTo && selectedStart >= lineStart
        : lineFrom < lineTo;
      const segment =
        isSelected && getLineSegment(line, lineFrom, lineTo, delimiter);

      if (segment) {
        segments.push({
          blockIndex: index,
          caret:
            segment.caret === undefined ? undefined : segment.caret + lineStart,
          close:
            segment.close === undefined ? undefined : segment.close + lineStart,
          end: segment.end + lineStart,
          marker: segment.marker,
          open:
            segment.open === undefined ? undefined : segment.open + lineStart,
          removeLen: segment.removeLen,
          start: segment.start + lineStart,
        });
      }

      lineStart += line.length + 1;
    }
  }

  if (segments.length === 0) return false;

  const isWrapped = segments.every(({ open }) => open !== undefined);

  editor.update(
    (tx) => {
      const pointAt = (index: number, offset: number): Point => {
        const blk = blocksOf(tx, root)[index];

        return blk
          ? point(Math.min(blk.end, blk.start + offset), blk.root)
          : point(0, root);
      };
      const points: Point[] = [];
      let currentBlock = -1;
      let shift = 0;

      for (const {
        blockIndex,
        caret,
        close,
        end,
        marker,
        open,
        removeLen,
        start,
      } of segments) {
        if (blockIndex !== currentBlock) {
          currentBlock = blockIndex;
          shift = 0;
        }

        const isUnwrapping =
          isWrapped && open !== undefined && close !== undefined;
        let nextStart = start + shift;
        let nextEnd = end + shift;
        let nextCaret = caret === undefined ? undefined : caret + shift;

        if (isUnwrapping) {
          const delLen = removeLen ?? marker.length;
          const closePt = pointAt(blockIndex, close + shift);
          deleteRange(tx, span(closePt.pos, closePt.pos + delLen, root));
          const openPt = pointAt(blockIndex, open + shift);
          deleteRange(tx, span(openPt.pos, openPt.pos + delLen, root));
          nextStart -= delLen;
          nextEnd -= delLen;
          if (nextCaret !== undefined) nextCaret -= delLen;
          shift -= delLen * 2;
        } else if (open === undefined) {
          const insLen = marker.length;

          const endPt = pointAt(blockIndex, nextEnd);
          insertText(tx, marker, span(endPt.pos, endPt.pos, root));
          const startPt = pointAt(blockIndex, nextStart);
          insertText(tx, marker, span(startPt.pos, startPt.pos, root));
          nextStart += insLen;
          nextEnd += insLen;
          if (nextCaret !== undefined) nextCaret += insLen;
          shift += insLen * 2;
        }

        if (nextCaret !== undefined && collapsed) {
          const pt = pointAt(blockIndex, nextCaret);
          points.push(pt, pt);
        } else {
          points.push(
            pointAt(blockIndex, nextStart),
            pointAt(blockIndex, nextEnd)
          );
        }
      }

      const anchor = points[0];
      const focus = points.at(-1) ?? anchor;

      select(
        tx,
        backward ? { anchor: focus, focus: anchor } : { anchor, focus }
      );
    },
    { merge: false }
  );

  return true;
}
