import { splitLinesPreservingOffsets } from './markdown';
import type {
  GitUnifiedDiff,
  GitUnifiedDiffHunk,
  UnifiedDiffOptions,
} from './types';

/**
 * Computes a deterministic unified Git diff (`--- a/...`, `+++ b/...`, `@@ ... @@`)
 * with bounded LCS memory and a Mintlify-style 10,000-char bulk-change warning.
 */
export function computeUnifiedDiff(
  before: string,
  after: string,
  options?: UnifiedDiffOptions
): GitUnifiedDiff {
  const filePath = options?.filePath ?? 'document.mdx';
  const contextLines = options?.contextLines ?? 3;
  const maxLcsCells = options?.maxLcsCells ?? 250_000;
  const bulkThreshold = options?.bulkChangeCharThreshold ?? 10_000;

  if (before === after) {
    return {
      addedLines: 0,
      bulkChangeWarning: false,
      changedChars: 0,
      hunks: [],
      removedLines: 0,
      text: '',
    };
  }

  const beforeHasEofNewline = before.endsWith('\n');
  const afterHasEofNewline = after.endsWith('\n');
  const beforeNorm = before.replace(/\r\n/g, '\n');
  const afterNorm = after.replace(/\r\n/g, '\n');
  if (beforeNorm === afterNorm && before !== after) {
    // Pure CRLF <-> LF line-ending change: count every affected line so budget gates cannot miss whole-file EOL rewrites.
    const bSplit = splitLinesPreservingOffsets(before);
    const aSplit = splitLinesPreservingOffsets(after);
    const eolLines: string[] = [];
    let added = 0;
    let removed = 0;
    let chars = 0;
    const maxLen = Math.max(bSplit.length, aSplit.length);
    for (let idx = 0; idx < maxLen; idx += 1) {
      const bLine = bSplit[idx];
      const aLine = aSplit[idx];
      if (bLine && aLine && bLine.eol !== aLine.eol) {
        eolLines.push(`-${bLine.text}${bLine.eol === '\r\n' ? '^M' : ''}`);
        eolLines.push(`+${aLine.text}${aLine.eol === '\r\n' ? '^M' : ''}`);
        removed += 1;
        added += 1;
        chars += bLine.text.length + aLine.text.length + 2;
      }
    }
    const header = `@@ -1,${bSplit.length} +1,${aSplit.length} @@`;
    return {
      addedLines: added,
      bulkChangeWarning: chars >= bulkThreshold,
      changedChars: chars,
      hunks: [
        {
          header,
          lines: eolLines,
          newCount: aSplit.length,
          newStart: 1,
          oldCount: bSplit.length,
          oldStart: 1,
        },
      ],
      removedLines: removed,
      text: `--- a/${filePath}\n+++ b/${filePath}\n${header}\n${eolLines.join('\n')}\n`,
    };
  }
  const beforeLines =
    beforeNorm.length === 0
      ? []
      : (beforeHasEofNewline ? beforeNorm.slice(0, -1) : beforeNorm).split(
          '\n'
        );
  const afterLines =
    afterNorm.length === 0
      ? []
      : (afterHasEofNewline ? afterNorm.slice(0, -1) : afterNorm).split('\n');

  // Trim common prefix and suffix to keep LCS minimal and fast
  let prefix = 0;
  while (
    prefix < beforeLines.length &&
    prefix < afterLines.length &&
    beforeLines[prefix] === afterLines[prefix]
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < beforeLines.length - prefix &&
    suffix < afterLines.length - prefix &&
    beforeLines[beforeLines.length - 1 - suffix] ===
      afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  type EditOp = Readonly<{
    kind: 'add' | 'del' | 'eq';
    line: string;
    newLine?: number;
    oldLine?: number;
  }>;
  const edits: EditOp[] = [];

  for (let i = 0; i < prefix; i += 1) {
    edits.push({
      kind: 'eq',
      line: beforeLines[i],
      newLine: i + 1,
      oldLine: i + 1,
    });
  }

  const midBefore = beforeLines.slice(prefix, beforeLines.length - suffix);
  const midAfter = afterLines.slice(prefix, afterLines.length - suffix);

  if (midBefore.length * midAfter.length <= maxLcsCells) {
    const m = midBefore.length;
    const n = midAfter.length;
    const dp = new Int32Array((m + 1) * (n + 1));
    const width = n + 1;
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midBefore[i] === midAfter[j]) {
          dp[i * width + j] = dp[(i + 1) * width + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * width + j];
          const right = dp[i * width + (j + 1)];
          dp[i * width + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m || j < n) {
      if (i < m && j < n && midBefore[i] === midAfter[j]) {
        edits.push({
          kind: 'eq',
          line: midBefore[i],
          newLine: prefix + j + 1,
          oldLine: prefix + i + 1,
        });
        i += 1;
        j += 1;
      } else if (
        i < m &&
        (j === n || dp[(i + 1) * width + j] >= dp[i * width + (j + 1)])
      ) {
        edits.push({
          kind: 'del',
          line: midBefore[i],
          oldLine: prefix + i + 1,
        });
        i += 1;
      } else {
        edits.push({
          kind: 'add',
          line: midAfter[j],
          newLine: prefix + j + 1,
        });
        j += 1;
      }
    }
  } else {
    // Bounded fallback when diff matrix exceeds cell cap
    for (let i = 0; i < midBefore.length; i += 1) {
      edits.push({ kind: 'del', line: midBefore[i], oldLine: prefix + i + 1 });
    }
    for (let j = 0; j < midAfter.length; j += 1) {
      edits.push({ kind: 'add', line: midAfter[j], newLine: prefix + j + 1 });
    }
  }

  for (let s = 0; s < suffix; s += 1) {
    const oldIdx = beforeLines.length - suffix + s;
    const newIdx = afterLines.length - suffix + s;
    edits.push({
      kind: 'eq',
      line: beforeLines[oldIdx],
      newLine: newIdx + 1,
      oldLine: oldIdx + 1,
    });
  }

  let addedLines = 0;
  let removedLines = 0;
  let changedChars = 0;
  for (const e of edits) {
    if (e.kind === 'add') {
      addedLines += 1;
      changedChars += e.line.length + 1;
    } else if (e.kind === 'del') {
      removedLines += 1;
      changedChars += e.line.length + 1;
    }
  }

  // Group into hunks with contextLines
  const changeIndexes: number[] = [];
  for (let k = 0; k < edits.length; k += 1) {
    if (edits[k].kind !== 'eq') changeIndexes.push(k);
  }

  const hunks: GitUnifiedDiffHunk[] = [];
  if (changeIndexes.length > 0) {
    let groupStart = Math.max(0, changeIndexes[0] - contextLines);
    let groupEnd = Math.min(edits.length - 1, changeIndexes[0] + contextLines);

    const flushHunk = (start: number, end: number): void => {
      const slice = edits.slice(start, end + 1);
      let oldStart = 0;
      let newStart = 0;
      let oldCount = 0;
      let newCount = 0;
      const lines: string[] = [];

      for (const e of slice) {
        if (e.kind === 'eq' || e.kind === 'del') {
          if (oldStart === 0 && e.oldLine !== undefined) oldStart = e.oldLine;
          oldCount += 1;
        }
        if (e.kind === 'eq' || e.kind === 'add') {
          if (newStart === 0 && e.newLine !== undefined) newStart = e.newLine;
          newCount += 1;
        }
        const prefixChar =
          e.kind === 'add' ? '+' : e.kind === 'del' ? '-' : ' ';
        lines.push(`${prefixChar}${e.line}`);
      }

      if (
        end === edits.length - 1 &&
        beforeHasEofNewline !== afterHasEofNewline
      ) {
        lines.push('\\ No newline at end of file');
      }

      const header = `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`;
      hunks.push({ header, lines, newCount, newStart, oldCount, oldStart });
    };

    for (let c = 1; c < changeIndexes.length; c += 1) {
      const nextStart = Math.max(0, changeIndexes[c] - contextLines);
      const nextEnd = Math.min(
        edits.length - 1,
        changeIndexes[c] + contextLines
      );
      if (nextStart > groupEnd + 1) {
        flushHunk(groupStart, groupEnd);
        groupStart = nextStart;
      }
      groupEnd = nextEnd;
    }
    flushHunk(groupStart, groupEnd);
  } else if (
    beforeHasEofNewline !== afterHasEofNewline &&
    beforeLines.length > 0
  ) {
    const lastIdx = beforeLines.length;
    const lastLine = beforeLines[lastIdx - 1];
    const lines = [
      `-${lastLine}`,
      ...(beforeHasEofNewline ? [] : ['\\ No newline at end of file']),
      `+${lastLine}`,
      ...(afterHasEofNewline ? [] : ['\\ No newline at end of file']),
    ];
    hunks.push({
      header: `@@ -${lastIdx},1 +${lastIdx},1 @@`,
      lines,
      newCount: 1,
      newStart: lastIdx,
      oldCount: 1,
      oldStart: lastIdx,
    });
  }

  const beforeCrCount = (before.match(/\r\n/g) ?? []).length;
  const afterCrCount = (after.match(/\r\n/g) ?? []).length;
  const totalChangedChars =
    changedChars + Math.abs(beforeCrCount - afterCrCount) * 2;

  const text =
    hunks.length === 0
      ? ''
      : [
          `--- a/${filePath}`,
          `+++ b/${filePath}`,
          ...hunks.flatMap((h) => [h.header, ...h.lines]),
        ].join('\n');

  return {
    addedLines,
    bulkChangeWarning: totalChangedChars > bulkThreshold,
    changedChars: totalChangedChars,
    hunks,
    removedLines,
    text,
  };
}
