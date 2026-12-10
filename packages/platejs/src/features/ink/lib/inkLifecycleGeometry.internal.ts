import type { InkCopy, InkLine, InkMark, InkRun } from './BaseInkPlugin';
import {
  type InkMatchedRun,
  lineStart,
  marginLineSpanOf,
  matchMarkBlock,
} from './inkAnchor.internal';
import { diffInkCopy, INK_VOID, type InkText } from './inkDiff.internal';

export type StepEdit = Readonly<{
  delEnd: number;
  delStart: number;
  insLen: number;
}>;
type EditOp = Readonly<{
  beforeText: InkText;
  blockId: string;
  delEnd: number;
  delStart: number;
  insLen: number;
  kind: 'edit';
}>;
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
  mergeInsLen: number;
  mergeLeftOffset: number;
  mergeRightTrim: number;
  secondId: string;
}>;
type RemoveOp = Readonly<{ blockId: string; kind: 'remove' }>;
type EmptyOp = Readonly<{ blockId: string; kind: 'empty' }>;
export type LifecycleOp = EditOp | EmptyOp | MergeOp | RemoveOp | SplitOp;

export type WorkingBlock = {
  block: string;
  height: number;
  left: number;
  lines: readonly InkLine[];
  liveVoids: boolean;
  runs: readonly InkRun[];
  text: string;
  top: number;
  voids?: string;
  width: number;
};

export type WorkingMark = {
  at: number;
  author: string;
  blocks: WorkingBlock[];
  brush: InkMark['brush'];
  changed: boolean;
  direction: InkMark['direction'];
  dropped: boolean;
  id: string;
  isDigitized: boolean;
  margin?: InkMark['margin'];
  points: string;
  samples: InkMark['samples'];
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

const asCopy = (b: WorkingBlock): InkCopy => ({
  block: b.block,
  height: b.height,
  id: '',
  lines: b.lines,
  text: b.text,
  ...(b.voids === undefined ? {} : { voids: b.voids }),
  width: b.width,
});

const asMarkBlock = (b: WorkingBlock) => ({
  copy: '',
  left: b.left,
  runs: b.runs,
  top: b.top,
});

const asMark = (m: WorkingMark): InkMark => ({
  at: m.at,
  author: m.author,
  blocks: m.blocks.map(asMarkBlock),
  brush: m.brush,
  direction: m.direction,
  id: m.id,
  ...(m.margin ? { margin: m.margin } : {}),
  samples: m.samples,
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
  const w = run.width * ((copyEnd - copyStart) / origLen);
  const skipFrac = (copyStart - run.copyStart) / origLen;
  const endFrac = (run.copyEnd - copyEnd) / origLen;

  return {
    end: copyEnd,
    left:
      direction === 'rtl'
        ? run.left + run.width * endFrac
        : run.left + run.width * skipFrac,
    start: copyStart,
    width: w,
  };
};

const isSpanPurelyDeleted = (
  start: number,
  end: number,
  edits: readonly StepEdit[]
): boolean => {
  const isPoint = start === end;
  let s = start;
  let e = end;
  let collapsed = false;

  for (const { delEnd, delStart, insLen } of edits) {
    const hit =
      collapsed || isPoint
        ? delStart <= s && delEnd >= s
        : delStart <= e && delEnd >= s;

    if (insLen > 0 && hit) return false;

    const delta = insLen - (delEnd - delStart);

    if (
      (isPoint && delStart < s && s < delEnd) ||
      (!isPoint && delStart <= s && e <= delEnd && delEnd > delStart)
    ) {
      s = delStart;
      e = delStart;
      collapsed = true;
    } else if (delEnd <= s) {
      s += delta;
      e += delta;
    } else if (!isPoint && delStart < e) {
      s = delStart <= s ? delStart + insLen : s;
      e = delEnd >= e && delStart > s ? delStart : e + delta;
      if (e <= s) {
        e = s;
        collapsed = true;
      }
    }
  }

  return collapsed;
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

const averageCharWidthOf = (
  lines: readonly InkLine[],
  textLength: number,
  fallbackHeight: number
): number => {
  let totalW = 0;

  for (const l of lines) totalW += l.width;

  return textLength > 0 && totalW > 0
    ? Math.max(4, Math.min(24, totalW / textLength))
    : Math.max(4, Math.min(24, fallbackHeight * 0.52));
};

const estimateLeftTrim = (
  firstLine: InkLine,
  firstStart: number,
  sliceStart: number,
  runs: readonly InkRun[],
  direction: InkMark['direction']
): number => {
  if (sliceStart <= firstStart || direction === 'rtl') return 0;

  const origLen = Math.max(1, firstLine.end - firstStart);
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

  return (firstLine.width * (sliceStart - firstStart)) / origLen;
};

const sliceWorkingBlock = (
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
    keptIndices.length === 1 && leftTrim > 0 && prefix.length === 0;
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
      if (!shiftOriginX) nextLeft = orig.left + leftTrim;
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

  if (prefix.length === 0) {
    return {
      block: destId,
      height: baseH,
      left: source.left + (shiftOriginX ? leftTrim : 0),
      lines: baseLines,
      liveVoids,
      runs: shiftedRuns,
      text,
      top: source.top + topShift,
      ...(nextVoids === undefined ? {} : { voids: nextVoids }),
      width: source.width,
    };
  }

  const prefixH = baseLines[0]?.height ?? 24;
  const avgCharW = averageCharWidthOf(
    baseLines.length > 0 ? baseLines : source.lines,
    text.length > 0 ? text.length : source.text.length,
    prefixH
  );
  const prefixW = Math.min(
    Math.max(source.width, 1),
    Math.max(1, prefix.length * avgCharW)
  );

  return {
    block: destId,
    height: baseH + prefixH,
    left: source.left,
    lines: [
      { end: prefix.length, height: prefixH, left: 0, top: 0, width: prefixW },
      ...shiftLines(baseLines, prefix.length, prefixH),
    ],
    liveVoids,
    runs: shiftRuns(shiftedRuns, prefix.length),
    text: fullText,
    top: source.top + topShift - prefixH,
    ...(nextVoids === undefined ? {} : { voids: nextVoids }),
    width: source.width,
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
  const liveVoids = a.liveVoids || b.liveVoids;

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
      block: a.block,
      height: Math.max(a.height, b.height),
      left: a.left,
      lines: [
        {
          end: fullText.length,
          height: Math.max(a.lines[0].height, b.lines[0].height),
          left: a.lines[0].left,
          top: 0,
          width,
        },
      ],
      liveVoids,
      runs: [...a.runs, ...shiftRuns(b.runs, a.text.length, dx)],
      text: fullText,
      top: a.top,
      ...(nextVoids === undefined ? {} : { voids: nextVoids }),
      width: Math.max(a.width, b.width, a.lines[0].left + width),
    };
  }

  const gap = Math.max(a.height, b.top - a.top);
  const shiftedB = shiftLines(b.lines, a.text.length, gap, dx);

  return {
    block: a.block,
    height: Math.max(a.height, gap + b.height),
    left: a.left,
    lines: [...a.lines, ...shiftedB],
    liveVoids,
    runs: [...a.runs, ...shiftRuns(b.runs, a.text.length, dx)],
    text: fullText,
    top: a.top,
    ...(nextVoids === undefined ? {} : { voids: nextVoids }),
    width: Math.max(a.width, b.width, ...shiftedB.map((l) => l.left + l.width)),
  };
};

export const applySplitToWorkingMark = (
  mark: WorkingMark,
  split: SplitOp
): boolean => {
  if (mark.dropped) return false;

  const idx = mark.blocks.findIndex((b) => b.block === split.firstId);

  if (idx === -1) return false;
  const block = mark.blocks[idx];

  if (block.lines.length === 0) return false;

  const voidsMatched = voidsMatchBefore(block, split.beforeFirstText);

  if (mark.margin) {
    const [fromLine, toLine] = marginLineSpanOf(
      block.lines,
      asMark(mark),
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
    const secondNonEmpty = split.beforeFirstText.text.length > split.splitEnd;

    if (
      fromStart < copySplitEnd &&
      (toEnd <= copySplitEnd || !secondNonEmpty)
    ) {
      if (copySplitStart > 0 && copySplitStart < block.text.length) {
        const truncated = sliceWorkingBlock(
          block,
          split.firstId,
          0,
          copySplitStart,
          [],
          mark.direction,
          voidsMatched
        );

        if (truncated) {
          mark.blocks.splice(idx, 1, truncated);
          mark.changed = true;

          return true;
        }
      }

      return false;
    }

    const migratedRight = sliceWorkingBlock(
      block,
      split.secondId,
      copySplitEnd,
      block.text.length,
      [],
      mark.direction,
      voidsMatched
    );

    if (!migratedRight) return false;
    if (fromStart >= copySplitEnd) {
      mark.blocks.splice(idx, 1, migratedRight);
    } else {
      const truncatedLeft = sliceWorkingBlock(
        block,
        split.firstId,
        0,
        copySplitStart,
        [],
        mark.direction,
        voidsMatched
      );

      mark.blocks.splice(
        idx,
        1,
        ...(truncatedLeft ? [truncatedLeft, migratedRight] : [migratedRight])
      );
    }
    mark.changed = true;

    return true;
  }

  const matched = matchMarkBlock(
    asCopy(block),
    asMarkBlock(block),
    split.beforeFirstText
  );

  if (matched.kind === 'changed' || matched.runs.length === 0) return false;

  const left: InkRun[] = [];
  const right: InkRun[] = [];
  let deleted = 0;

  for (const run of matched.runs) {
    const offset0CaretSplit0 =
      split.splitStart === 0 &&
      split.splitEnd === 0 &&
      run.start === 0 &&
      run.end === 0;

    if (!offset0CaretSplit0 && run.end <= split.splitStart) {
      left.push(savedRunOf(run));
    } else if (run.start >= split.splitEnd) {
      right.push(savedRunOf(run));
    } else if (
      split.splitEnd > split.splitStart &&
      run.start >= split.splitStart &&
      run.end <= split.splitEnd
    ) {
      deleted += 1;
    } else {
      const copyL = Math.max(
        run.copyStart,
        Math.min(
          run.copyEnd,
          copyOffsetFor(
            block,
            split.beforeFirstText,
            split.splitStart,
            run.copyEnd
          )
        )
      );
      const copyR = Math.max(
        copyL,
        Math.min(
          run.copyEnd,
          copyOffsetFor(
            block,
            split.beforeFirstText,
            split.splitEnd,
            run.copyEnd
          )
        )
      );
      let keptAny = false;

      if (run.start < split.splitStart && copyL > run.copyStart) {
        left.push(clipRun(run, run.copyStart, copyL, mark.direction));
        keptAny = true;
      }
      if (run.end > split.splitEnd && run.copyEnd > copyR) {
        right.push(clipRun(run, copyR, run.copyEnd, mark.direction));
        keptAny = true;
      }
      if (!keptAny) deleted += 1;
    }
  }

  if (left.length === 0 && right.length === 0 && deleted > 0) {
    if (!mark.isDigitized) {
      mark.dropped = true;
      mark.changed = true;
    }

    return true;
  }
  if (right.length === 0) {
    if (deleted === 0) return false;
    const copyLeftEnd = Math.max(
      Math.max(...left.map((r) => r.end)),
      copyOffsetFor(
        block,
        split.beforeFirstText,
        split.splitStart,
        block.text.length
      )
    );
    const truncatedLeft = sliceWorkingBlock(
      block,
      split.firstId,
      0,
      copyLeftEnd,
      left,
      mark.direction,
      voidsMatched
    );

    if (!truncatedLeft) return false;
    mark.blocks.splice(idx, 1, truncatedLeft);
    mark.changed = true;

    return true;
  }

  const copyRightSplit = copyOffsetFor(
    block,
    split.beforeFirstText,
    split.splitEnd,
    Math.min(...right.map((r) => r.start))
  );
  const migratedRight = sliceWorkingBlock(
    block,
    split.secondId,
    copyRightSplit,
    block.text.length,
    right,
    mark.direction,
    voidsMatched
  );

  if (!migratedRight) return false;
  if (left.length > 0) {
    const copyLeftEnd = Math.max(
      Math.max(...left.map((r) => r.end)),
      copyOffsetFor(
        block,
        split.beforeFirstText,
        split.splitStart,
        block.text.length
      )
    );
    const truncatedLeft = sliceWorkingBlock(
      block,
      split.firstId,
      0,
      copyLeftEnd,
      left,
      mark.direction,
      voidsMatched
    );

    mark.blocks.splice(
      idx,
      1,
      ...(truncatedLeft ? [truncatedLeft, migratedRight] : [migratedRight])
    );
  } else {
    mark.blocks.splice(idx, 1, migratedRight);
  }
  mark.changed = true;

  return true;
};

export const applyMergeToWorkingMark = (
  mark: WorkingMark,
  merge: MergeOp
): boolean => {
  if (mark.dropped) return false;

  const firstIdx = mark.blocks.findIndex((b) => b.block === merge.firstId);
  const secondIdx = mark.blocks.findIndex((b) => b.block === merge.secondId);

  if (secondIdx === -1) return false;
  const secondBlock = mark.blocks[secondIdx];

  if (secondBlock.lines.length === 0) {
    mark.dropped = true;
    mark.changed = true;

    return true;
  }

  const hasFirst = firstIdx !== -1;
  const prefix = hasFirst
    ? ''
    : merge.beforeFirstText.text.slice(0, merge.mergeLeftOffset);
  const secondVoidsMatched = voidsMatchBefore(
    secondBlock,
    merge.beforeSecondText
  );
  let copyTrim = 0;
  let keptSecondRuns: readonly InkRun[] = [];

  if (!mark.margin) {
    const matched = matchMarkBlock(
      asCopy(secondBlock),
      asMarkBlock(secondBlock),
      merge.beforeSecondText
    );

    if (matched.kind === 'changed' || matched.runs.length === 0) {
      keptSecondRuns = secondBlock.runs;
    } else {
      const kept: InkRun[] = [];
      let deleted = 0;

      for (const run of matched.runs) {
        if (merge.mergeRightTrim > 0 && run.end <= merge.mergeRightTrim) {
          deleted += 1;
        } else if (
          merge.mergeRightTrim > 0 &&
          run.start < merge.mergeRightTrim
        ) {
          const cut = Math.max(
            run.copyStart,
            Math.min(
              run.copyEnd,
              copyOffsetFor(
                secondBlock,
                merge.beforeSecondText,
                merge.mergeRightTrim,
                run.copyEnd
              )
            )
          );

          if (run.copyEnd > cut) {
            kept.push(clipRun(run, cut, run.copyEnd, mark.direction));
          } else deleted += 1;
        } else {
          kept.push(savedRunOf(run));
        }
      }
      if (kept.length === 0 && deleted > 0 && !mark.isDigitized && !hasFirst) {
        mark.dropped = true;
        mark.changed = true;

        return true;
      }
      keptSecondRuns = kept;
      if (merge.mergeRightTrim > 0) {
        copyTrim = copyOffsetFor(
          secondBlock,
          merge.beforeSecondText,
          merge.mergeRightTrim,
          kept.length > 0
            ? Math.min(...kept.map((r) => r.start))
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
    mark.direction,
    secondVoidsMatched,
    prefix
  );

  if (!migratedSecond) {
    mark.dropped = true;
    mark.changed = true;

    return true;
  }
  if (!hasFirst) {
    mark.blocks.splice(secondIdx, 1, migratedSecond);
    mark.changed = true;

    return true;
  }

  const firstBlock = mark.blocks[firstIdx];
  const firstVoidsMatched = voidsMatchBefore(firstBlock, merge.beforeFirstText);
  let firstEnd = copyOffsetFor(
    firstBlock,
    merge.beforeFirstText,
    merge.mergeLeftOffset,
    firstBlock.text.length
  );
  let keptFirstRuns: readonly InkRun[] = [];

  if (!mark.margin) {
    const matchedFirst = matchMarkBlock(
      asCopy(firstBlock),
      asMarkBlock(firstBlock),
      merge.beforeFirstText
    );

    if (matchedFirst.kind === 'changed' || matchedFirst.runs.length === 0) {
      keptFirstRuns = firstBlock.runs.filter((r) => r.end <= firstEnd);
    } else {
      const kept: InkRun[] = [];

      for (const run of matchedFirst.runs) {
        if (run.end <= merge.mergeLeftOffset) {
          kept.push(savedRunOf(run));
        } else if (run.start < merge.mergeLeftOffset) {
          const cut = Math.max(
            run.copyStart,
            Math.min(
              run.copyEnd,
              copyOffsetFor(
                firstBlock,
                merge.beforeFirstText,
                merge.mergeLeftOffset,
                run.copyEnd
              )
            )
          );

          if (cut > run.copyStart) {
            kept.push(clipRun(run, run.copyStart, cut, mark.direction));
          }
        }
      }
      keptFirstRuns = kept;
    }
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
          mark.direction,
          firstVoidsMatched
        )
      : null;
  const combined = slicedFirst
    ? combineMergedBlocks(slicedFirst, migratedSecond)
    : migratedSecond;

  mark.blocks[Math.min(firstIdx, secondIdx)] = combined;
  mark.blocks.splice(Math.max(firstIdx, secondIdx), 1);
  mark.changed = true;

  return true;
};

export const isWorkingMarkPurelyDeleted = (
  mark: WorkingMark,
  tracks: ReadonlyMap<
    string,
    Readonly<{ beforeText: InkText; edits: readonly StepEdit[] }>
  >
): boolean => {
  if (mark.dropped || mark.margin || mark.isDigitized) return false;

  let sawAny = false;

  for (const block of mark.blocks) {
    const track =
      block.lines.length > 0 && block.runs.length > 0
        ? tracks.get(block.block)
        : undefined;

    if (!track) return false;
    const matched = matchMarkBlock(
      asCopy(block),
      asMarkBlock(block),
      track.beforeText
    );

    if (matched.kind === 'changed' || matched.runs.length === 0) return false;
    for (const run of matched.runs) {
      sawAny = true;
      if (!isSpanPurelyDeleted(run.start, run.end, track.edits)) return false;
    }
  }

  return sawAny;
};
