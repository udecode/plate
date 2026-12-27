import type { InkCopy, InkLine, InkMark, InkRun } from '../types';
import {
  type InkMatchedRun,
  lineStart,
  marginLineSpanOf,
  matchMarkBlock,
} from './inkAnchor.internal';
import { diffInkCopy, INK_VOID, type InkText } from './inkDiff.internal';

export type SplitOp = Readonly<{
  beforeFirstText: InkText;
  firstId: string;
  kind: 'split';
  secondId: string;
  splitEnd: number;
  splitStart: number;
}>;
export type MergeOp = Readonly<{
  beforeFirstText: InkText;
  beforeSecondText: InkText;
  firstId: string;
  kind: 'merge';
  mergeLeftOffset: number;
  mergeRightTrim: number;
  secondId: string;
}>;

export type WorkingBlock = {
  block: string;
  height: number;
  left: number;
  lines: readonly InkLine[];
  liveVoids: boolean;
  runs: readonly InkRun[];
  sourceCopy?: InkCopy;
  text: string;
  top: number;
  voids?: string;
  width: number;
};

export type WorkingMark = {
  blocks: WorkingBlock[];
  changed: boolean;
  dropped: boolean;
  isDigitized: boolean;
  mark: InkMark;
  points: string;
};

const savedRunOf = (r: InkMatchedRun): InkRun => ({
  end: r.copyEnd,
  left: r.left,
  start: r.copyStart,
  width: r.width,
});

const shiftLines = (
  ls: readonly InkLine[],
  dEnd: number,
  dTop: number,
  dLeft = 0
): InkLine[] =>
  ls.map((l) => ({
    ...l,
    end: l.end + dEnd,
    left: l.left + dLeft,
    top: l.top + dTop,
  }));

const shiftRuns = (
  rs: readonly InkRun[],
  dOffset: number,
  dLeft = 0
): InkRun[] =>
  rs.map((r) => ({
    ...r,
    end: r.end + dOffset,
    left: r.left + dLeft,
    start: r.start + dOffset,
  }));

export const workingBlock = (
  copy: InkCopy,
  { left, runs, top }: InkMark['blocks'][number]
): WorkingBlock => ({
  block: copy.block,
  height: copy.height,
  left,
  lines: copy.lines,
  liveVoids: false,
  runs,
  sourceCopy: copy,
  text: copy.text,
  top,
  ...(copy.voids === undefined ? {} : { voids: copy.voids }),
  width: copy.width,
});

export const asCopy = (b: WorkingBlock): InkCopy =>
  (b.sourceCopy ??= {
    block: b.block,
    height: b.height,
    id: '',
    lines: b.lines,
    text: b.text,
    ...(b.voids === undefined ? {} : { voids: b.voids }),
    width: b.width,
  });

export const asMarkBlock = (b: WorkingBlock) => ({
  copy: '',
  left: b.left,
  runs: b.runs,
  top: b.top,
});

const voidsMatchBefore = (block: WorkingBlock, beforeText: InkText): boolean =>
  block.liveVoids ||
  block.voids === undefined ||
  beforeText.voids === undefined ||
  block.voids === beforeText.voids;

const clipRun = (
  run: InkMatchedRun,
  copyStart: number,
  copyEnd: number,
  direction: InkMark['direction']
): InkRun => {
  const origLen = Math.max(1, run.copyEnd - run.copyStart);

  return {
    end: copyEnd,
    left:
      run.left +
      run.width *
        ((direction === 'rtl'
          ? run.copyEnd - copyEnd
          : copyStart - run.copyStart) /
          origLen),
    start: copyStart,
    width: run.width * ((copyEnd - copyStart) / origLen),
  };
};

const copyOffsetFor = (
  copy: WorkingBlock,
  beforeText: InkText,
  liveOffset: number,
  maxCopy: number
): number => {
  const alignment = diffInkCopy(asCopy(copy), beforeText);

  if (!alignment) return Math.min(liveOffset, maxCopy, copy.text.length);

  let best = 0;

  for (const s of alignment.stretches) {
    const bEnd = s.bStart + s.length;

    if (liveOffset >= s.bStart && liveOffset <= bEnd) {
      return Math.min(
        s.aStart + (liveOffset - s.bStart),
        maxCopy,
        copy.text.length
      );
    }
    if (bEnd <= liveOffset) best = s.aStart + s.length;
  }

  return Math.min(best, maxCopy, copy.text.length);
};

const clampedCopyCut = (
  block: WorkingBlock,
  beforeText: InkText,
  liveOffset: number,
  run: InkMatchedRun
) =>
  Math.max(
    run.copyStart,
    Math.min(
      run.copyEnd,
      copyOffsetFor(block, beforeText, liveOffset, run.copyEnd)
    )
  );

/** Partition a block's matched runs around a removed/split span `[cutStart, cutEnd)`. */
const partitionRunsByCut = (
  block: WorkingBlock,
  beforeText: InkText,
  cutStart: number,
  cutEnd: number,
  direction: InkMark['direction']
): { deleted: number; left: InkRun[]; matched: boolean; right: InkRun[] } => {
  const matched = matchMarkBlock(asCopy(block), asMarkBlock(block), beforeText);

  if (matched.kind === 'changed' || matched.runs.length === 0) {
    return { deleted: 0, left: [], matched: false, right: [] };
  }

  const left: InkRun[] = [];
  const right: InkRun[] = [];
  let deleted = 0;

  for (const run of matched.runs) {
    const zeroCaretAtZero =
      cutStart === 0 && cutEnd === 0 && run.start === 0 && run.end === 0;

    if (!zeroCaretAtZero && run.end <= cutStart) {
      left.push(savedRunOf(run));
    } else if (run.start >= cutEnd) {
      right.push(savedRunOf(run));
    } else if (
      cutEnd > cutStart &&
      run.start >= cutStart &&
      run.end <= cutEnd
    ) {
      deleted += 1;
    } else {
      const copyL = clampedCopyCut(block, beforeText, cutStart, run);
      const copyR = Math.max(
        copyL,
        clampedCopyCut(block, beforeText, cutEnd, run)
      );
      let keptAny = false;

      if (run.start < cutStart && copyL > run.copyStart) {
        left.push(clipRun(run, run.copyStart, copyL, direction));
        keptAny = true;
      }
      if (run.end > cutEnd && run.copyEnd > copyR) {
        right.push(clipRun(run, copyR, run.copyEnd, direction));
        keptAny = true;
      }
      if (!keptAny) deleted += 1;
    }
  }

  return { deleted, left, matched: true, right };
};

const estimateLeftTrim = (
  firstLine: InkLine,
  firstStart: number,
  sliceStart: number,
  runs: readonly InkRun[],
  direction: InkMark['direction']
): number => {
  if (sliceStart <= firstStart || direction === 'rtl') return 0;

  const lineRuns = runs.filter(
    (r) => r.start >= firstStart && r.end <= firstLine.end
  );
  const exact = lineRuns.find((r) => r.start === sliceStart);

  if (exact) {
    return Math.max(0, Math.min(firstLine.width, exact.left - firstLine.left));
  }
  if (lineRuns.length > 0) {
    const leftmost = lineRuns.reduce((a, b) => (a.start < b.start ? a : b));

    if (leftmost.start > firstStart) {
      const ratio = (sliceStart - firstStart) / (leftmost.start - firstStart);

      return Math.max(
        0,
        Math.min(firstLine.width, (leftmost.left - firstLine.left) * ratio)
      );
    }
  }

  return (
    (firstLine.width * (sliceStart - firstStart)) /
    Math.max(1, firstLine.end - firstStart)
  );
};

export const sliceWorkingBlock = (
  source: WorkingBlock,
  destId: string,
  sliceStart: number,
  sliceEnd: number,
  runs: readonly InkRun[],
  direction: InkMark['direction'],
  liveVoids: boolean,
  prefix = ''
): WorkingBlock | null => {
  if (
    sliceStart < 0 ||
    sliceEnd < sliceStart ||
    sliceEnd > source.text.length
  ) {
    return null;
  }

  const text = source.text.slice(sliceStart, sliceEnd);
  const keptIndices: number[] = [];

  for (let i = 0; i < source.lines.length; i += 1) {
    const lStart = lineStart(source.lines, i);
    const lEnd = source.lines[i].end;

    if (text.length === 0) {
      if (lStart <= sliceStart && sliceStart <= lEnd) {
        keptIndices.push(i);
        break;
      }
    } else if (lEnd > sliceStart && lStart < sliceEnd) {
      keptIndices.push(i);
    }
  }
  if (text.length > 0 && keptIndices.length === 0) return null;
  if (
    text.length === 0 &&
    keptIndices.length === 0 &&
    source.lines.length > 0
  ) {
    keptIndices.push(0);
  }

  const firstIdx = keptIndices[0];
  const lastIdx = keptIndices.at(-1);
  const firstLine = firstIdx === undefined ? undefined : source.lines[firstIdx];
  const firstStart =
    firstIdx === undefined ? 0 : lineStart(source.lines, firstIdx);
  const topShift = firstLine?.top ?? 0;
  const leftTrim = firstLine
    ? estimateLeftTrim(firstLine, firstStart, sliceStart, runs, direction)
    : 0;
  const shiftOriginX =
    runs.length > 0 &&
    keptIndices.length === 1 &&
    leftTrim > 0 &&
    prefix.length === 0;
  const shiftedRuns = shiftRuns(
    runs,
    -sliceStart,
    shiftOriginX ? -leftTrim : 0
  );

  if (shiftedRuns.some((r) => r.start < 0 || r.end > text.length)) return null;

  const baseLines: InkLine[] = [];

  for (let pos = 0; pos < keptIndices.length; pos += 1) {
    const idx = keptIndices[pos];
    const orig = source.lines[idx];
    const lStart = lineStart(source.lines, idx);
    const origLen = Math.max(1, orig.end - lStart);
    const nextEnd = Math.min(orig.end, sliceEnd) - sliceStart;
    let nextLeft = orig.left;
    let nextWidth = orig.width;

    if (pos === 0 && leftTrim > 0) {
      if (!shiftOriginX && runs.length > 0) nextLeft = orig.left + leftTrim;
      nextWidth = Math.max(0, orig.width - leftTrim);
    }
    if (idx === lastIdx && sliceEnd < orig.end) {
      const keptChars = Math.max(0, sliceEnd - Math.max(lStart, sliceStart));
      const proportional =
        pos === 0 && leftTrim > 0
          ? Math.max(0, orig.width * ((sliceEnd - lStart) / origLen) - leftTrim)
          : orig.width * (keptChars / origLen);
      const prevEnd = pos === 0 ? 0 : baseLines[pos - 1].end;
      let minRunRight = 0;

      for (const r of shiftedRuns) {
        if (r.end <= nextEnd && r.start >= prevEnd) {
          minRunRight = Math.max(minRunRight, r.left + r.width - nextLeft);
        }
      }
      nextWidth = Math.max(minRunRight, Math.min(nextWidth, proportional));
    }

    baseLines.push({
      end: nextEnd,
      height: orig.height,
      left: nextLeft,
      top: orig.top - topShift,
      width: nextWidth,
    });
  }

  const maxLineBottom =
    baseLines.length > 0
      ? Math.max(0, ...baseLines.map((l) => l.top + l.height))
      : 0;
  const baseH =
    sliceEnd < source.text.length
      ? maxLineBottom
      : Math.max(maxLineBottom, source.height - topShift);
  const fullText = prefix + text;
  const nextVoids = fullText.includes(INK_VOID) ? source.voids : undefined;
  const base: WorkingBlock = {
    block: destId,
    height: baseH,
    left: source.left + (shiftOriginX ? leftTrim : 0),
    lines: baseLines,
    liveVoids,
    runs: shiftedRuns,
    text: fullText,
    top: source.top + topShift,
    ...(nextVoids === undefined ? {} : { voids: nextVoids }),
    width: source.width,
  };

  if (prefix.length === 0) return base;

  const prefixH = baseLines[0]?.height ?? 24;
  const totalW = (baseLines.length > 0 ? baseLines : source.lines).reduce(
    (s, l) => s + l.width,
    0
  );
  const sampleLen = text.length > 0 ? text.length : source.text.length;
  const avgCharW = Math.max(
    4,
    Math.min(
      24,
      sampleLen > 0 && totalW > 0 ? totalW / sampleLen : prefixH * 0.52
    )
  );
  const prefixW = Math.min(
    Math.max(source.width, 1),
    Math.max(1, prefix.length * avgCharW)
  );
  const firstBase = baseLines[0];

  if (
    runs.length > 0 &&
    direction !== 'rtl' &&
    baseLines.length === 1 &&
    firstBase &&
    !prefix.includes('\n') &&
    prefixW + firstBase.width <= source.width
  ) {
    return {
      ...base,
      left: base.left - prefixW,
      lines: [
        {
          ...firstBase,
          end: fullText.length,
          width: prefixW + firstBase.width,
        },
      ],
      runs: shiftRuns(shiftedRuns, prefix.length, prefixW),
    };
  }

  return {
    ...base,
    height: baseH + prefixH,
    left: source.left,
    lines: [
      { end: prefix.length, height: prefixH, left: 0, top: 0, width: prefixW },
      ...shiftLines(baseLines, prefix.length, prefixH),
    ],
    runs: shiftRuns(shiftedRuns, prefix.length),
    top: base.top - prefixH,
  };
};

const combineMergedBlocks = (
  a: WorkingBlock,
  b: WorkingBlock
): WorkingBlock => {
  const dx = b.left - a.left;
  const fullText = a.text + b.text;
  const nextVoids = fullText.includes(INK_VOID)
    ? (a.voids ?? b.voids)
    : undefined;
  const shared = {
    block: a.block,
    left: a.left,
    liveVoids: a.liveVoids || b.liveVoids,
    runs: [...a.runs, ...shiftRuns(b.runs, a.text.length, dx)],
    text: fullText,
    top: a.top,
    ...(nextVoids === undefined ? {} : { voids: nextVoids }),
  };

  if (
    a.lines.length === 1 &&
    b.lines.length === 1 &&
    Math.abs(a.top - b.top) <= 0.5 &&
    a.lines[0].top === 0 &&
    b.lines[0].top === 0 &&
    b.left + b.lines[0].left >= a.left + a.lines[0].left + a.lines[0].width - 2
  ) {
    const width = Math.max(
      a.lines[0].width,
      dx + b.lines[0].left + b.lines[0].width - a.lines[0].left
    );

    return {
      ...shared,
      height: Math.max(a.height, b.height),
      lines: [
        {
          end: fullText.length,
          height: Math.max(a.lines[0].height, b.lines[0].height),
          left: a.lines[0].left,
          top: 0,
          width,
        },
      ],
      width: Math.max(a.width, b.width, a.lines[0].left + width),
    };
  }

  const gap = Math.max(a.height, b.top - a.top);
  const shiftedB = shiftLines(b.lines, a.text.length, gap, dx);

  return {
    ...shared,
    height: Math.max(a.height, gap + b.height),
    lines: [...a.lines, ...shiftedB],
    width: Math.max(a.width, b.width, ...shiftedB.map((l) => l.left + l.width)),
  };
};

const dropWorkingMark = (wm: WorkingMark): true => {
  wm.dropped = true;
  wm.changed = true;

  return true;
};

export const applySplitToWorkingMark = (
  wm: WorkingMark,
  split: SplitOp
): boolean => {
  if (wm.dropped) return false;
  const idx = wm.blocks.findIndex((b) => b.block === split.firstId);
  const block = idx === -1 ? undefined : wm.blocks[idx];

  if (!block || block.lines.length === 0) return false;

  const voidsMatched = voidsMatchBefore(block, split.beforeFirstText);
  const { direction } = wm.mark;
  const slice = (
    destId: string,
    start: number,
    end: number,
    runs: readonly InkRun[]
  ) =>
    sliceWorkingBlock(block, destId, start, end, runs, direction, voidsMatched);

  if (wm.mark.margin) {
    const [fromLine, toLine] = marginLineSpanOf(
      block.lines,
      wm.mark,
      block.top
    );
    const copySplitStart = copyOffsetFor(
      block,
      split.beforeFirstText,
      split.splitStart,
      block.text.length
    );
    const copySplitEnd = copyOffsetFor(
      block,
      split.beforeFirstText,
      split.splitEnd,
      block.text.length
    );
    const fromStart = lineStart(block.lines, fromLine);
    const toEnd = block.lines[toLine]?.end ?? block.text.length;

    if (
      fromStart < copySplitEnd &&
      (toEnd <= copySplitEnd ||
        split.beforeFirstText.text.length <= split.splitEnd)
    ) {
      if (copySplitStart > 0 && copySplitStart < block.text.length) {
        const truncated = slice(split.firstId, 0, copySplitStart, []);

        if (truncated) {
          wm.blocks.splice(idx, 1, truncated);
          wm.changed = true;

          return true;
        }
      }

      return false;
    }

    const migratedRight = slice(
      split.secondId,
      copySplitEnd,
      block.text.length,
      []
    );

    if (!migratedRight) return false;
    const truncatedLeft =
      fromStart < copySplitEnd
        ? slice(split.firstId, 0, copySplitStart, [])
        : null;

    wm.blocks.splice(
      idx,
      1,
      ...(truncatedLeft ? [truncatedLeft, migratedRight] : [migratedRight])
    );
    wm.changed = true;

    return true;
  }

  const { deleted, left, matched, right } = partitionRunsByCut(
    block,
    split.beforeFirstText,
    split.splitStart,
    split.splitEnd,
    direction
  );

  if (!matched) return false;
  if (left.length === 0 && right.length === 0 && deleted > 0) {
    return wm.isDigitized ? true : dropWorkingMark(wm);
  }

  const sliceLeft = () => {
    const copyLeftEnd = Math.max(
      left.length > 0 ? Math.max(...left.map((r) => r.end)) : 0,
      copyOffsetFor(
        block,
        split.beforeFirstText,
        split.splitStart,
        block.text.length
      )
    );

    return slice(split.firstId, 0, copyLeftEnd, left);
  };

  if (right.length === 0) {
    if (deleted === 0) return false;
    const truncatedLeft = sliceLeft();

    if (!truncatedLeft) return false;
    wm.blocks.splice(idx, 1, truncatedLeft);
    wm.changed = true;

    return true;
  }

  const copyRightSplit = copyOffsetFor(
    block,
    split.beforeFirstText,
    split.splitEnd,
    Math.min(...right.map((r) => r.start))
  );
  const migratedRight = slice(
    split.secondId,
    copyRightSplit,
    block.text.length,
    right
  );

  if (!migratedRight) return false;
  const truncatedLeft = left.length > 0 ? sliceLeft() : null;

  wm.blocks.splice(
    idx,
    1,
    ...(truncatedLeft ? [truncatedLeft, migratedRight] : [migratedRight])
  );
  wm.changed = true;

  return true;
};

export const applyMergeToWorkingMark = (
  wm: WorkingMark,
  merge: MergeOp
): boolean => {
  if (wm.dropped) return false;

  const firstIdx = wm.blocks.findIndex((b) => b.block === merge.firstId);
  const secondIdx = wm.blocks.findIndex((b) => b.block === merge.secondId);

  if (secondIdx === -1) return false;
  const secondBlock = wm.blocks[secondIdx];

  if (secondBlock.lines.length === 0) return dropWorkingMark(wm);

  const hasFirst = firstIdx !== -1;
  const { direction, margin } = wm.mark;
  const prefix = hasFirst
    ? ''
    : merge.beforeFirstText.text.slice(0, merge.mergeLeftOffset);
  const secondVoidsMatched = voidsMatchBefore(
    secondBlock,
    merge.beforeSecondText
  );
  let copyTrim = 0;
  let keptSecondRuns: readonly InkRun[] = [];

  if (margin) {
    copyTrim = copyOffsetFor(
      secondBlock,
      merge.beforeSecondText,
      merge.mergeRightTrim,
      secondBlock.text.length
    );
  } else {
    const part = partitionRunsByCut(
      secondBlock,
      merge.beforeSecondText,
      merge.mergeRightTrim > 0 ? -1 : 0,
      merge.mergeRightTrim,
      direction
    );

    if (!part.matched) {
      keptSecondRuns = secondBlock.runs;
    } else {
      if (
        part.right.length === 0 &&
        part.deleted > 0 &&
        !wm.isDigitized &&
        !hasFirst
      ) {
        return dropWorkingMark(wm);
      }
      keptSecondRuns = part.right;
      if (merge.mergeRightTrim > 0) {
        copyTrim = copyOffsetFor(
          secondBlock,
          merge.beforeSecondText,
          merge.mergeRightTrim,
          part.right.length > 0
            ? Math.min(...part.right.map((r) => r.start))
            : secondBlock.text.length
        );
      }
    }
  }

  const migratedSecond = sliceWorkingBlock(
    secondBlock,
    merge.firstId,
    copyTrim,
    secondBlock.text.length,
    keptSecondRuns,
    direction,
    secondVoidsMatched,
    prefix
  );

  if (!migratedSecond) return dropWorkingMark(wm);
  if (!hasFirst) {
    wm.blocks.splice(secondIdx, 1, migratedSecond);
    wm.changed = true;

    return true;
  }

  const firstBlock = wm.blocks[firstIdx];
  const firstVoidsMatched = voidsMatchBefore(firstBlock, merge.beforeFirstText);
  let firstEnd = copyOffsetFor(
    firstBlock,
    merge.beforeFirstText,
    merge.mergeLeftOffset,
    firstBlock.text.length
  );
  let keptFirstRuns: readonly InkRun[] = [];

  if (!margin) {
    const part = partitionRunsByCut(
      firstBlock,
      merge.beforeFirstText,
      merge.mergeLeftOffset,
      Number.POSITIVE_INFINITY,
      direction
    );

    keptFirstRuns = part.matched
      ? part.left
      : firstBlock.runs.filter((r) => r.end <= firstEnd);
    if (keptFirstRuns.length > 0) {
      firstEnd = Math.max(firstEnd, ...keptFirstRuns.map((r) => r.end));
    }
  }

  const slicedFirst =
    firstBlock.lines.length > 0
      ? sliceWorkingBlock(
          firstBlock,
          merge.firstId,
          0,
          firstEnd,
          keptFirstRuns,
          direction,
          firstVoidsMatched
        )
      : null;

  wm.blocks[Math.min(firstIdx, secondIdx)] = slicedFirst
    ? combineMergedBlocks(slicedFirst, migratedSecond)
    : migratedSecond;
  wm.blocks.splice(Math.max(firstIdx, secondIdx), 1);
  wm.changed = true;

  return true;
};
