import {
  captureTextQuoteAnchor as coreCaptureTextQuoteAnchor,
  type Editor,
  type Range as EditorRange,
  relocateTextQuoteAnchor as coreRelocateTextQuoteAnchor,
  type TextQuoteAnchor,
} from '../../core';
import type { InkCopy, InkLine, InkMark, InkMarkBlock } from '../types';
import {
  INK_VOID,
  type InkText,
  type InkTextAlignment,
  diffInkCopy,
  isTypoEdit,
  mapCopySpan,
  stretchAt,
} from './inkDiff.internal';
import { inkWorkMetrics } from './inkWork.internal';

export { INK_VOID, type InkText };

export type TextQuoteSelector = Readonly<{
  exact: string;
  prefix?: string;
  suffix?: string;
}>;

export type RelativeAnchorOffset = Readonly<{
  dx: number;
  dy: number;
  textAnchor: TextQuoteAnchor | TextQuoteSelector;
}>;

export const isRelativeAnchorOffset = (
  value: unknown
): value is RelativeAnchorOffset =>
  Boolean(
    value &&
    typeof value === 'object' &&
    'dx' in value &&
    'dy' in value &&
    'textAnchor' in value
  );

export const captureTextQuoteAnchor = (
  editor: Editor,
  range: EditorRange
): TextQuoteAnchor | null => coreCaptureTextQuoteAnchor(editor, range);

export const relocateTextQuoteAnchor = (
  editor: Editor,
  anchor: TextQuoteAnchor | TextQuoteSelector,
  options?: Readonly<{ maxErrorRatio?: number; root?: string }>
):
  | Readonly<{ range: EditorRange; status: 'exact' | 'fuzzy' }>
  | Readonly<{ range?: undefined; status: 'orphaned' }> => {
  const normalized: TextQuoteAnchor =
    'quote' in anchor && typeof anchor.quote === 'object' && anchor.quote
      ? anchor
      : {
          exact: anchor.exact ?? '',
          quote: {
            exact: anchor.exact ?? '',
            ...(anchor.prefix !== undefined ? { prefix: anchor.prefix } : {}),
            ...(anchor.suffix !== undefined ? { suffix: anchor.suffix } : {}),
          },
          ...(anchor.prefix !== undefined ? { prefix: anchor.prefix } : {}),
          ...(anchor.suffix !== undefined ? { suffix: anchor.suffix } : {}),
        };
  const res = coreRelocateTextQuoteAnchor(editor, normalized, options);

  if ((res.status === 'exact' || res.status === 'fuzzy') && res.range) {
    return { range: res.range, status: res.status };
  }

  return { status: 'orphaned' };
};

export const inkHolds = (copy: InkText, now: InkText) =>
  now.text === copy.text && now.voids === copy.voids;

export const lineStart = (lines: readonly InkLine[], index: number) => {
  if (index <= 0 || lines.length === 0) return 0;

  return lines[Math.min(index - 1, lines.length - 1)].end;
};

export const lineOf = (lines: readonly InkLine[], offset: number) => {
  if (lines.length === 0) return 0;

  const index = lines.findIndex((line) => offset < line.end);

  return index === -1 ? lines.length - 1 : index;
};

export const gapAround = (text: string, offset: number) => {
  let start = offset;
  let end = offset;

  while (start > 0 && /\s/.test(text[start - 1])) start -= 1;
  while (end < text.length && /\s/.test(text[end])) end += 1;

  return [start, end] as const;
};

const WORD_CHAR = /[\p{L}\p{N}_]/u;
const COMBINING_MARK = /\p{M}/u;
export const SEGMENTED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

export type InkMatchedRun = Readonly<{
  copyEnd: number;
  copyStart: number;
  end: number;
  left: number;
  start: number;
  width: number;
}>;

export type InkMatchedBlock =
  | Readonly<{ kind: 'changed' }>
  | Readonly<{ kind: 'exact'; runs: readonly InkMatchedRun[] }>
  | Readonly<{ kind: 'matched'; runs: readonly InkMatchedRun[] }>;

export type InkMarginAnchor = Readonly<{
  anchorLine: number;
  changed: boolean;
  fromLine: number;
  liveAnchorEnd?: number;
  liveAnchorStart?: number;
  liveEnd?: number;
  liveStart?: number;
  toLine: number;
}>;

const isLowSurrogate = (code: number) => code >= 0xdc_00 && code <= 0xdf_ff;

const mapCopyPoint = (
  alignment: InkTextAlignment,
  copyText: string,
  liveText: string,
  offset: number
): number | undefined => {
  if (copyText.length === 0) return liveText.length === 0 ? 0 : undefined;

  const [gapStart, gapEnd] = gapAround(copyText, offset);

  let liveGapStart: number;

  if (gapStart === 0) {
    const first = stretchAt(alignment.stretches, 0);

    if (first?.bStart !== 0) return undefined;
    liveGapStart = 0;
  } else {
    const left = mapCopySpan(alignment, gapStart - 1, gapStart);

    if (left === undefined) return undefined;
    liveGapStart = left + 1;
  }

  let liveGapEnd: number;

  if (gapEnd === copyText.length) {
    const last = mapCopySpan(alignment, copyText.length - 1, copyText.length);

    if (last !== liveText.length - 1) return undefined;
    liveGapEnd = liveText.length;
  } else {
    const right = mapCopySpan(alignment, gapEnd, gapEnd + 1);

    if (right === undefined) return undefined;
    liveGapEnd = right;
  }

  if (liveGapEnd < liveGapStart) return undefined;
  if (!/^\s*$/u.test(liveText.slice(liveGapStart, liveGapEnd))) {
    return undefined;
  }

  const within = offset - gapStart;

  return Math.min(liveGapEnd, liveGapStart + within);
};

const isCleanGraphemeBoundary = (text: string, offset: number) => {
  if (offset <= 0 || offset >= text.length) return true;
  if (isLowSurrogate(text.charCodeAt(offset))) return false;
  if (COMBINING_MARK.test(text[offset])) return false;

  return true;
};

const trailingBoundaryHolds = (
  alignment: InkTextAlignment,
  copyText: string,
  liveText: string,
  copyEnd: number,
  liveEnd: number
) => {
  if (!isCleanGraphemeBoundary(liveText, liveEnd)) return false;

  const copyNext = copyEnd < copyText.length ? copyText[copyEnd] : undefined;
  const liveNext = liveEnd < liveText.length ? liveText[liveEnd] : undefined;

  if (
    (copyNext === undefined || !WORD_CHAR.test(copyNext)) &&
    liveNext !== undefined &&
    WORD_CHAR.test(liveNext)
  ) {
    return false;
  }
  if (
    copyEnd < copyText.length &&
    SEGMENTED_SCRIPT.test(copyText[copyEnd - 1]) &&
    SEGMENTED_SCRIPT.test(copyText[copyEnd])
  ) {
    const endStretch = stretchAt(alignment.stretches, copyEnd - 1);
    const nextStretch = stretchAt(alignment.stretches, copyEnd);

    if (!endStretch || endStretch !== nextStretch) return false;
  }

  return true;
};

const boundariesHold = (
  alignment: InkTextAlignment,
  copyText: string,
  liveText: string,
  copyStart: number,
  copyEnd: number,
  liveStart: number,
  liveEnd: number
) => {
  if (
    !isCleanGraphemeBoundary(liveText, liveStart) ||
    !trailingBoundaryHolds(alignment, copyText, liveText, copyEnd, liveEnd)
  ) {
    return false;
  }

  const copyPrev = copyStart > 0 ? copyText[copyStart - 1] : undefined;
  const livePrev = liveStart > 0 ? liveText[liveStart - 1] : undefined;

  if (
    (copyPrev === undefined || !WORD_CHAR.test(copyPrev)) &&
    livePrev !== undefined &&
    WORD_CHAR.test(livePrev)
  ) {
    return false;
  }
  if (
    copyStart > 0 &&
    SEGMENTED_SCRIPT.test(copyText[copyStart]) &&
    SEGMENTED_SCRIPT.test(copyText[copyStart - 1])
  ) {
    const prevStretch = stretchAt(alignment.stretches, copyStart - 1);
    const startStretch = stretchAt(alignment.stretches, copyStart);

    if (!prevStretch || prevStretch !== startStretch) return false;
  }

  return true;
};

const mergeWrappedRuns = (runs: InkMarkBlock['runs']) => {
  const logical: Array<{
    end: number;
    indices: number[];
    start: number;
  }> = [];

  for (const [index, run] of runs.entries()) {
    const prev = logical.at(-1);

    if (
      prev &&
      prev.end > prev.start &&
      run.end > run.start &&
      run.start === prev.end
    ) {
      prev.end = run.end;
      prev.indices.push(index);
    } else {
      logical.push({ end: run.end, indices: [index], start: run.start });
    }
  }

  return logical;
};

const nonSpaceLen = (text: string, start: number, end: number) => {
  let count = 0;

  for (let i = start; i < end; i += 1) {
    if (!/\s/u.test(text[i])) count += 1;
  }

  return count;
};

const countVoids = (text: string, from: number, to: number): number => {
  let count = 0;
  let at = text.indexOf(INK_VOID, from);

  while (at !== -1 && at < to) {
    count += 1;
    at = text.indexOf(INK_VOID, at + 1);
  }

  return count;
};

const spanTouchesOrHasVoid = (
  text: string,
  start: number,
  end: number
): boolean =>
  text.slice(start, end).includes(INK_VOID) ||
  (start > 0 && text[start - 1] === INK_VOID) ||
  (end < text.length && text[end] === INK_VOID);

const voidSpanOrdinalHolds = (
  copyText: string,
  liveText: string,
  copyStart: number,
  copyEnd: number,
  liveStart: number,
  liveEnd: number
): boolean => {
  const copyCount = countVoids(copyText, copyStart, copyEnd);
  const liveCount = countVoids(liveText, liveStart, liveEnd);

  if (copyCount !== liveCount) return false;
  if (
    copyCount > 0 ||
    spanTouchesOrHasVoid(copyText, copyStart, copyEnd) ||
    spanTouchesOrHasVoid(liveText, liveStart, liveEnd)
  ) {
    return (
      countVoids(copyText, 0, copyStart) === countVoids(liveText, 0, liveStart)
    );
  }

  return true;
};

const mapElasticSpan = (
  alignment: InkTextAlignment,
  copyText: string,
  liveText: string,
  copyStart: number,
  copyEnd: number
): Readonly<{ end: number; start: number }> | undefined => {
  const savedSlice = copyText.slice(copyStart, copyEnd);
  const savedNonSpace = nonSpaceLen(copyText, copyStart, copyEnd);

  if (savedNonSpace === 0) return undefined;

  const hits: Array<
    Readonly<{ aEnd: number; aStart: number; bEnd: number; bStart: number }>
  > = [];

  for (const s of alignment.stretches) {
    const lo = Math.max(s.aStart, copyStart);
    const hi = Math.min(s.aStart + s.length, copyEnd);

    if (lo >= hi) continue;
    const shift = s.bStart - s.aStart;

    hits.push({ aEnd: hi, aStart: lo, bEnd: hi + shift, bStart: lo + shift });
  }

  const firstHit = hits[0];
  const lastHit = hits.at(-1);
  const liveStart =
    firstHit && firstHit.aStart <= copyStart
      ? firstHit.bStart
      : copyStart === 0
        ? 0
        : (() => {
            const prev = mapCopySpan(alignment, copyStart - 1, copyStart);

            return prev === undefined ? undefined : prev + 1;
          })();
  const liveEnd =
    lastHit && lastHit.aEnd >= copyEnd
      ? lastHit.bEnd
      : copyEnd === copyText.length
        ? liveText.length
        : mapCopySpan(alignment, copyEnd, copyEnd + 1);

  if (
    liveStart === undefined ||
    liveEnd === undefined ||
    liveEnd <= liveStart
  ) {
    return undefined;
  }

  const liveSlice = liveText.slice(liveStart, liveEnd);

  if (
    nonSpaceLen(liveText, liveStart, liveEnd) === 0 ||
    savedSlice.includes(INK_VOID) !== liveSlice.includes(INK_VOID) ||
    !boundariesHold(
      alignment,
      copyText,
      liveText,
      copyStart,
      copyEnd,
      liveStart,
      liveEnd
    )
  ) {
    return undefined;
  }

  if (hits.length === 0) {
    return isTypoEdit(savedSlice, liveSlice) &&
      voidSpanOrdinalHolds(
        copyText,
        liveText,
        copyStart,
        copyEnd,
        liveStart,
        liveEnd
      )
      ? { end: liveEnd, start: liveStart }
      : undefined;
  }

  // Every saved token gap must be either an inner word insertion (strictly between
  // aligned outer anchors) or a verified typo edit; word deletions, word replacements,
  // and unanchored edge absorptions fail closed.
  if (firstHit.aStart > copyStart) {
    const sp = copyText.slice(copyStart, firstHit.aStart).trim();
    const lp = liveText.slice(liveStart, firstHit.bStart).trim();

    if (sp.length === 0 || !isTypoEdit(sp, lp)) return undefined;
  }
  if (lastHit && lastHit.aEnd < copyEnd) {
    const ss = copyText.slice(lastHit.aEnd, copyEnd).trim();
    const ls = liveText.slice(lastHit.bEnd, liveEnd).trim();

    if (ss.length === 0 || !isTypoEdit(ss, ls)) return undefined;
  }

  for (let i = 1; i < hits.length; i += 1) {
    const prev = hits[i - 1];
    const curr = hits[i];
    const rawGap = copyText.slice(prev.aEnd, curr.aStart);
    const sg = rawGap.trim();
    const lg = liveText.slice(prev.bEnd, curr.bStart).trim();

    if (sg.length === 0) {
      if (lg.includes(INK_VOID)) return undefined;
      const atWhitespaceBoundary =
        /\s/u.test(rawGap) ||
        (prev.aEnd > prev.aStart && /\s/u.test(copyText[prev.aEnd - 1])) ||
        (curr.aEnd > curr.aStart && /\s/u.test(copyText[curr.aStart]));

      if (!atWhitespaceBoundary) {
        const savedWord = copyText.slice(prev.aStart, curr.aEnd);
        const liveWord = liveText.slice(prev.bStart, curr.bEnd);

        if (!isTypoEdit(savedWord, liveWord)) return undefined;
      }
      continue;
    }
    if (lg.length === 0 || !isTypoEdit(sg, lg)) return undefined;
  }

  const savedLen = copyEnd - copyStart;

  if (liveEnd - liveStart > Math.max(savedLen * 2.5, savedLen + 40)) {
    return undefined;
  }

  if (
    !voidSpanOrdinalHolds(
      copyText,
      liveText,
      copyStart,
      copyEnd,
      liveStart,
      liveEnd
    )
  ) {
    return undefined;
  }

  return { end: liveEnd, start: liveStart };
};

const mapPrefixFlushSpan = (
  alignment: InkTextAlignment,
  copyText: string,
  liveText: string,
  copyStart: number,
  copyEnd: number
): number | undefined => {
  if (
    copyEnd <= copyStart ||
    (copyStart > 0 && WORD_CHAR.test(copyText[copyStart - 1])) ||
    !WORD_CHAR.test(copyText[copyStart]) ||
    SEGMENTED_SCRIPT.test(copyText[copyStart]) ||
    stretchAt(alignment.stretches, copyStart) !== undefined
  ) {
    return undefined;
  }

  const savedSlice = copyText.slice(copyStart, copyEnd);
  if (savedSlice.includes(INK_VOID)) return undefined;

  let gapLo = 0;
  let gapHi = liveText.length;
  for (const s of alignment.stretches) {
    if (s.aStart + s.length <= copyStart) {
      gapLo = s.bStart + s.length;
    } else if (s.aStart >= copyEnd) {
      gapHi = s.bStart;
      break;
    }
  }

  const tryEnd = (liveEnd: number | undefined): number | undefined => {
    if (
      liveEnd === undefined ||
      liveEnd > gapHi ||
      !trailingBoundaryHolds(alignment, copyText, liveText, copyEnd, liveEnd)
    ) {
      return undefined;
    }

    const matchedStart = liveEnd - savedSlice.length;
    if (
      matchedStart <= gapLo ||
      liveText.slice(matchedStart, liveEnd) !== savedSlice ||
      !isCleanGraphemeBoundary(liveText, matchedStart) ||
      !WORD_CHAR.test(liveText[matchedStart - 1]) ||
      liveText.slice(gapLo, matchedStart).includes(INK_VOID) ||
      !voidSpanOrdinalHolds(
        copyText,
        liveText,
        copyStart,
        copyEnd,
        matchedStart,
        liveEnd
      )
    ) {
      return undefined;
    }

    return matchedStart;
  };

  const trailingEnd =
    copyEnd === copyText.length
      ? liveText.length
      : mapCopySpan(alignment, copyEnd, copyEnd + 1);
  const fromTrailing = tryEnd(trailingEnd);
  if (fromTrailing !== undefined) return fromTrailing;

  // When an edit after copyEnd shifts the trailing space across inserted words,
  // check the single fused word token sitting at the anchored copyStart gap.
  if (
    copyStart === 0
      ? gapLo === 0
      : mapCopySpan(alignment, copyStart - 1, copyStart) === gapLo - 1
  ) {
    let tokenEnd = gapLo;
    while (tokenEnd < gapHi && WORD_CHAR.test(liveText[tokenEnd])) {
      tokenEnd += 1;
    }
    return tryEnd(tokenEnd);
  }

  return undefined;
};

export const matchMarkBlock = (
  copy: InkCopy,
  block: InkMarkBlock,
  now: InkText
): InkMatchedBlock => {
  inkWorkMetrics.matchCalls += 1;
  if (inkHolds(copy, now)) {
    return {
      kind: 'exact',
      runs: block.runs.map((run) => ({
        ...run,
        copyEnd: run.end,
        copyStart: run.start,
      })),
    };
  }

  if (block.runs.length === 0) return { kind: 'changed' };

  const alignment = diffInkCopy(copy, now);

  if (!alignment) return { kind: 'changed' };

  const logical = mergeWrappedRuns(block.runs);
  const mapped: InkMatchedRun[] = [];

  for (const group of logical) {
    if (group.start === group.end) {
      const [gapStart, gapEnd] = gapAround(copy.text, group.start);
      const touchesVoid =
        (gapStart > 0 && copy.text[gapStart - 1] === INK_VOID) ||
        (gapEnd < copy.text.length && copy.text[gapEnd] === INK_VOID);

      if (touchesVoid && now.voids !== copy.voids) {
        return { kind: 'changed' };
      }

      const liveAt = mapCopyPoint(alignment, copy.text, now.text, group.start);

      if (liveAt === undefined || !isCleanGraphemeBoundary(now.text, liveAt)) {
        return { kind: 'changed' };
      }

      if (touchesVoid) {
        if (
          countVoids(copy.text, 0, group.start) !==
          countVoids(now.text, 0, liveAt)
        ) {
          return { kind: 'changed' };
        }
        const [liveGapStart, liveGapEnd] = gapAround(now.text, liveAt);

        if (
          gapStart > 0 &&
          copy.text[gapStart - 1] === INK_VOID &&
          (liveGapStart === 0 ||
            now.text[liveGapStart - 1] !== INK_VOID ||
            countVoids(copy.text, 0, gapStart - 1) !==
              countVoids(now.text, 0, liveGapStart - 1))
        ) {
          return { kind: 'changed' };
        }
        if (
          gapEnd < copy.text.length &&
          copy.text[gapEnd] === INK_VOID &&
          (liveGapEnd >= now.text.length ||
            now.text[liveGapEnd] !== INK_VOID ||
            countVoids(copy.text, 0, gapEnd) !==
              countVoids(now.text, 0, liveGapEnd))
        ) {
          return { kind: 'changed' };
        }
      }

      const run = block.runs[group.indices[0]];

      mapped.push({
        ...run,
        copyEnd: run.end,
        copyStart: run.start,
        end: liveAt,
        start: liveAt,
      });
      continue;
    }

    if (
      spanTouchesOrHasVoid(copy.text, group.start, group.end) &&
      now.voids !== copy.voids
    ) {
      return { kind: 'changed' };
    }

    const pushShiftedRuns = (start: number) => {
      const delta = start - group.start;

      for (const index of group.indices) {
        const run = block.runs[index];

        mapped.push({
          ...run,
          copyEnd: run.end,
          copyStart: run.start,
          end: run.end + delta,
          start: run.start + delta,
        });
      }
    };

    const liveStart = mapCopySpan(alignment, group.start, group.end);

    if (liveStart !== undefined) {
      const liveEnd = liveStart + (group.end - group.start);

      if (
        !boundariesHold(
          alignment,
          copy.text,
          now.text,
          group.start,
          group.end,
          liveStart,
          liveEnd
        ) ||
        !voidSpanOrdinalHolds(
          copy.text,
          now.text,
          group.start,
          group.end,
          liveStart,
          liveEnd
        )
      ) {
        return { kind: 'changed' };
      }

      pushShiftedRuns(liveStart);
      continue;
    }

    const prefixFlushStart = mapPrefixFlushSpan(
      alignment,
      copy.text,
      now.text,
      group.start,
      group.end
    );

    if (prefixFlushStart !== undefined) {
      pushShiftedRuns(prefixFlushStart);
      continue;
    }

    const elastic = mapElasticSpan(
      alignment,
      copy.text,
      now.text,
      group.start,
      group.end
    );

    if (!elastic) return { kind: 'changed' };

    const firstRun = block.runs[group.indices[0]];
    let minLeft = firstRun.left;
    let maxRight = firstRun.left + firstRun.width;

    for (let i = 1; i < group.indices.length; i += 1) {
      const r = block.runs[group.indices[i]];

      minLeft = Math.min(minLeft, r.left);
      maxRight = Math.max(maxRight, r.left + r.width);
    }

    mapped.push({
      ...firstRun,
      copyEnd: group.end,
      copyStart: group.start,
      end: elastic.end,
      left: minLeft,
      start: elastic.start,
      width: maxRight - minLeft,
    });
  }

  // Bridge consecutive word runs separated only by whitespace in the saved copy
  // when new text was inserted between them inside a marked phrase (e.g. "quick fox" -> "quick brown fox").
  const bridged: InkMatchedRun[] = [];

  for (const run of mapped) {
    const prev = bridged.at(-1);

    if (
      prev &&
      prev.end > prev.start &&
      run.end > run.start &&
      run.copyStart > prev.copyEnd &&
      run.start > prev.end &&
      lineOf(copy.lines, prev.copyStart) ===
        lineOf(copy.lines, run.copyEnd - 1) &&
      /^\s+$/u.test(copy.text.slice(prev.copyEnd, run.copyStart))
    ) {
      const inserted = now.text.slice(prev.end, run.start);
      const savedPhraseLen = run.copyEnd - prev.copyStart;

      if (
        nonSpaceLen(now.text, prev.end, run.start) > 0 &&
        !inserted.includes(INK_VOID) &&
        run.end - prev.start <=
          Math.max(savedPhraseLen * 2.5, savedPhraseLen + 40)
      ) {
        const left = Math.min(prev.left, run.left);

        bridged[bridged.length - 1] = {
          copyEnd: run.copyEnd,
          copyStart: prev.copyStart,
          end: run.end,
          left,
          start: prev.start,
          width: Math.max(prev.left + prev.width, run.left + run.width) - left,
        };
        continue;
      }
    }
    bridged.push(run);
  }

  return { kind: 'matched', runs: bridged };
};

const marginLinePlacementOf = (
  lines: readonly InkLine[],
  mark: InkMark,
  blockTop: number
): Readonly<{ anchorLine: number; from: number; to: number }> => {
  if (lines.length === 0) return { anchorLine: 0, from: 0, to: 0 };

  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const sample of mark.samples) {
    const y = sample[1] - blockTop;

    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minY)) {
    return { anchorLine: 0, from: 0, to: lines.length - 1 };
  }

  const markHeight = Math.max(0, maxY - minY);
  const midY = (minY + maxY) / 2;
  let from = -1;
  let to = -1;
  let bestLine = 0;
  let bestOverlap = -1;
  let bestCenterDist = Number.POSITIVE_INFINITY;
  let nearest = 0;
  let bestDist = Number.POSITIVE_INFINITY;

  for (const [index, line] of lines.entries()) {
    const lineBottom = line.top + line.height;
    const overlap = Math.max(
      0,
      Math.min(maxY, lineBottom) - Math.max(minY, line.top)
    );
    const minMeaningfulOverlap = Math.min(markHeight, line.height) * 0.25;

    if (
      overlap > 0 &&
      (minMeaningfulOverlap === 0 || overlap >= minMeaningfulOverlap)
    ) {
      if (from === -1) from = index;
      to = index;
    }

    if (overlap > 0) {
      const centerDist = Math.abs(line.top + line.height / 2 - midY);

      if (
        overlap > bestOverlap + 0.5 ||
        (Math.abs(overlap - bestOverlap) <= 0.5 && centerDist < bestCenterDist)
      ) {
        bestOverlap = overlap;
        bestCenterDist = centerDist;
        bestLine = index;
      }
    }

    const dist =
      maxY < line.top
        ? line.top - maxY
        : minY > lineBottom
          ? minY - lineBottom
          : 0;

    if (dist < bestDist) {
      bestDist = dist;
      nearest = index;
    }
  }

  const anchorLine = bestOverlap > 0 ? bestLine : nearest;

  return from === -1
    ? { anchorLine, from: anchorLine, to: anchorLine }
    : { anchorLine, from, to };
};

export const marginLineSpanOf = (
  lines: readonly InkLine[],
  mark: InkMark,
  blockTop: number
): readonly [from: number, to: number] => {
  const { from, to } = marginLinePlacementOf(lines, mark, blockTop);

  return [from, to];
};

const trimmedRange = (text: string, from: number, to: number) => {
  let start = from;
  let end = to;

  while (start < end && /\s/u.test(text[start])) start += 1;
  while (end > start && /\s/u.test(text[end - 1])) end -= 1;

  return start < end ? ([start, end] as const) : undefined;
};

const mapBoundaryLines = (
  alignment: InkTextAlignment,
  copy: InkCopy,
  fromLine: number,
  toLine: number
): Readonly<{ liveEnd: number; liveStart: number }> | undefined => {
  const firstTrim = trimmedRange(
    copy.text,
    lineStart(copy.lines, fromLine),
    copy.lines[fromLine].end
  );
  const lastTrim = trimmedRange(
    copy.text,
    lineStart(copy.lines, toLine),
    copy.lines[toLine].end
  );
  const liveStart =
    firstTrim && mapCopySpan(alignment, firstTrim[0], firstTrim[1]);
  const liveEndStart =
    lastTrim && mapCopySpan(alignment, lastTrim[0], lastTrim[1]);
  const liveEnd =
    liveEndStart !== undefined && lastTrim
      ? liveEndStart + (lastTrim[1] - lastTrim[0])
      : undefined;

  return liveStart !== undefined &&
    liveEnd !== undefined &&
    liveEnd >= liveStart
    ? { liveEnd, liveStart }
    : undefined;
};

export const matchMarginBlock = (
  copy: InkCopy,
  block: InkMarkBlock,
  mark: InkMark,
  now: InkText
): InkMarginAnchor => {
  const {
    anchorLine,
    from: fromLine,
    to: toLine,
  } = marginLinePlacementOf(copy.lines, mark, block.top);

  if (copy.lines.length === 0) {
    return {
      anchorLine: 0,
      changed: !inkHolds(copy, now),
      fromLine: 0,
      toLine: 0,
    };
  }

  const rawStart = lineStart(copy.lines, fromLine);
  const rawEnd = copy.lines[toLine].end;
  const anchorRawStart = lineStart(copy.lines, anchorLine);
  const anchorRawEnd = copy.lines[anchorLine].end;

  if (inkHolds(copy, now)) {
    const spanTrim = trimmedRange(copy.text, rawStart, rawEnd);
    const anchorTrim = trimmedRange(copy.text, anchorRawStart, anchorRawEnd);

    return {
      anchorLine,
      changed: false,
      fromLine,
      liveAnchorEnd: anchorTrim?.[1] ?? anchorRawEnd,
      liveAnchorStart: anchorTrim?.[0] ?? anchorRawStart,
      liveEnd: spanTrim?.[1] ?? rawEnd,
      liveStart: spanTrim?.[0] ?? rawStart,
      toLine,
    };
  }

  const alignment = diffInkCopy(copy, now);

  if (!alignment) return { anchorLine, changed: true, fromLine, toLine };

  const anchorTrim = trimmedRange(copy.text, anchorRawStart, anchorRawEnd);
  const anchorLiveStart =
    anchorTrim && mapCopySpan(alignment, anchorTrim[0], anchorTrim[1]);
  const anchorBounds =
    anchorLiveStart !== undefined && anchorTrim
      ? {
          liveAnchorEnd: anchorLiveStart + (anchorTrim[1] - anchorTrim[0]),
          liveAnchorStart: anchorLiveStart,
        }
      : undefined;

  const trimmed = trimmedRange(copy.text, rawStart, rawEnd);

  if (!trimmed) {
    return {
      anchorLine,
      changed: now.text.trim().length > 0,
      fromLine,
      ...anchorBounds,
      toLine,
    };
  }

  const [trimStart, trimEnd] = trimmed;
  const fullLiveStart = mapCopySpan(alignment, trimStart, trimEnd);
  const voidOk =
    !copy.text.slice(trimStart, trimEnd).includes(INK_VOID) ||
    now.voids === copy.voids;

  if (fullLiveStart !== undefined && voidOk) {
    return {
      anchorLine,
      changed: false,
      fromLine,
      ...(anchorBounds ?? {
        liveAnchorEnd: fullLiveStart + (trimEnd - trimStart),
        liveAnchorStart: fullLiveStart,
      }),
      liveEnd: fullLiveStart + (trimEnd - trimStart),
      liveStart: fullLiveStart,
      toLine,
    };
  }

  const bounds =
    fromLine === toLine
      ? fullLiveStart !== undefined
        ? {
            liveEnd: fullLiveStart + (trimEnd - trimStart),
            liveStart: fullLiveStart,
          }
        : undefined
      : mapBoundaryLines(alignment, copy, fromLine, toLine);

  return {
    anchorLine,
    changed: true,
    fromLine,
    ...anchorBounds,
    ...bounds,
    toLine,
  };
};
