import type { InkCopy, InkLine, InkMark, InkMarkBlock } from './BaseInkPlugin';
import {
  type EqualStretch,
  INK_VOID,
  type InkText,
  type InkTextAlignment,
  diffInkCopy as diffCopy,
  isTypoEdit,
  mapCopySpan,
  stretchAt,
} from './inkDiff.internal';

export { INK_VOID, type InkText };

export const inkHolds = (copy: InkText, now: InkText) =>
  now.text === copy.text && now.voids === copy.voids;

export const lineStart = (lines: readonly InkLine[], index: number) =>
  index === 0 ? 0 : lines[index - 1].end;

export const lineOf = (lines: readonly InkLine[], offset: number) => {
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

const metrics = {
  blockDiffs: 0,
  exactFastPaths: 0,
  matchCalls: 0,
};

export const getInkAnchorMetrics = () => Object.freeze({ ...metrics });

const isLowSurrogate = (code: number) => code >= 0xdc_00 && code <= 0xdf_ff;

const diffInkCopy = (copy: InkCopy, now: InkText) =>
  diffCopy(copy, now, () => {
    metrics.blockDiffs += 1;
  });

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

const hasAlignedSegmentedNeighbors = (
  alignment: InkTextAlignment,
  copyText: string,
  copyStart: number,
  copyEnd: number
) => {
  if (
    copyStart > 0 &&
    SEGMENTED_SCRIPT.test(copyText[copyStart]) &&
    SEGMENTED_SCRIPT.test(copyText[copyStart - 1])
  ) {
    const prevStretch = stretchAt(alignment.stretches, copyStart - 1);
    const startStretch = stretchAt(alignment.stretches, copyStart);

    if (!prevStretch || prevStretch !== startStretch) return false;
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
    !isCleanGraphemeBoundary(liveText, liveEnd)
  ) {
    return false;
  }

  const copyPrev = copyStart > 0 ? copyText[copyStart - 1] : undefined;
  const livePrev = liveStart > 0 ? liveText[liveStart - 1] : undefined;
  const copyNext = copyEnd < copyText.length ? copyText[copyEnd] : undefined;
  const liveNext = liveEnd < liveText.length ? liveText[liveEnd] : undefined;

  if (
    (copyPrev === undefined || !WORD_CHAR.test(copyPrev)) &&
    livePrev !== undefined &&
    WORD_CHAR.test(livePrev)
  ) {
    return false;
  }
  if (
    (copyNext === undefined || !WORD_CHAR.test(copyNext)) &&
    liveNext !== undefined &&
    WORD_CHAR.test(liveNext)
  ) {
    return false;
  }

  return hasAlignedSegmentedNeighbors(alignment, copyText, copyStart, copyEnd);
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

  let firstHit: EqualStretch | undefined;
  let lastHit: EqualStretch | undefined;
  let survived = 0;

  for (const s of alignment.stretches) {
    const lo = Math.max(s.aStart, copyStart);
    const hi = Math.min(s.aStart + s.length, copyEnd);

    if (lo >= hi) continue;
    firstHit ??= s;
    lastHit = s;
    survived += nonSpaceLen(copyText, lo, hi);
  }

  const liveStart =
    firstHit && firstHit.aStart <= copyStart
      ? firstHit.bStart + (copyStart - firstHit.aStart)
      : copyStart === 0
        ? 0
        : (() => {
            const prev = mapCopySpan(alignment, copyStart - 1, copyStart);

            return prev === undefined ? undefined : prev + 1;
          })();
  const liveEnd =
    lastHit && lastHit.aStart + lastHit.length >= copyEnd
      ? lastHit.bStart + (copyEnd - lastHit.aStart)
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

  if (!firstHit) {
    return isTypoEdit(savedSlice, liveSlice)
      ? { end: liveEnd, start: liveStart }
      : undefined;
  }

  let effective = survived;

  if (firstHit.aStart > copyStart) {
    const sp = copyText.slice(copyStart, firstHit.aStart).trim();

    if (isTypoEdit(sp, liveText.slice(liveStart, firstHit.bStart).trim())) {
      effective += sp.length;
    }
  }
  if (lastHit && lastHit.aStart + lastHit.length < copyEnd) {
    const ss = copyText.slice(lastHit.aStart + lastHit.length, copyEnd).trim();

    if (
      isTypoEdit(
        ss,
        liveText.slice(lastHit.bStart + lastHit.length, liveEnd).trim()
      )
    ) {
      effective += ss.length;
    }
  }

  const savedLen = copyEnd - copyStart;

  if (
    effective < savedNonSpace * 0.5 ||
    liveEnd - liveStart > Math.max(savedLen * 2.5, savedLen + 40)
  ) {
    return undefined;
  }

  return { end: liveEnd, start: liveStart };
};

export const matchMarkBlock = (
  copy: InkCopy,
  block: InkMarkBlock,
  now: InkText
): InkMatchedBlock => {
  metrics.matchCalls += 1;

  if (inkHolds(copy, now)) {
    metrics.exactFastPaths += 1;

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

  const mapped = new Array<InkMatchedRun>(block.runs.length);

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

      const run = block.runs[group.indices[0]];

      mapped[group.indices[0]] = {
        ...run,
        copyEnd: run.end,
        copyStart: run.start,
        end: liveAt,
        start: liveAt,
      };
      continue;
    }

    const slice = copy.text.slice(group.start, group.end);

    if (slice.includes(INK_VOID) && now.voids !== copy.voids) {
      return { kind: 'changed' };
    }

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
        )
      ) {
        return { kind: 'changed' };
      }

      const delta = liveStart - group.start;

      for (const index of group.indices) {
        const run = block.runs[index];

        mapped[index] = {
          ...run,
          copyEnd: run.end,
          copyStart: run.start,
          end: run.end + delta,
          start: run.start + delta,
        };
      }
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

    const [firstIdx, ...restIndices] = group.indices;
    const firstRun = block.runs[firstIdx];

    mapped[firstIdx] = {
      ...firstRun,
      copyEnd: group.end,
      copyStart: group.start,
      end: elastic.end,
      start: elastic.start,
    };
    for (const index of restIndices) {
      const run = block.runs[index];

      mapped[index] = {
        ...run,
        copyEnd: run.end,
        copyStart: run.start,
        end: elastic.end,
        start: elastic.end,
      };
    }
  }

  return { kind: 'matched', runs: mapped };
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
