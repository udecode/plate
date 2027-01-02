import { pairEqualItems } from './lcs';
import { splitLinesPreservingOffsets } from './markdown';
import type {
  GitUnifiedDiff,
  GitUnifiedDiffHunk,
  UnifiedDiffOptions,
} from './types';

const NO_LINE_BREAK = '\\ No newline at end of file';
type Edit = Readonly<{
  line: string;
  newLine: number;
  oldLine: number;
  sign: ' ' | '+' | '-';
}>;

const toHunk = (
  lines: readonly string[],
  [oldStart, oldCount]: readonly [number, number],
  [newStart, newCount]: readonly [number, number]
): GitUnifiedDiffHunk => ({
  header: `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`,
  lines,
  newCount,
  newStart,
  oldCount,
  oldStart,
});

/** Lists the lines of both texts. Between two lines that stay, the removed ones come first. */
function listEdits(
  before: readonly string[],
  after: readonly string[],
  maxCells: number
): readonly Edit[] {
  const edits: Edit[] = [];
  let [i, j] = [0, 0];
  const end = [before.length, after.length] as const;
  for (const [oldAt, newAt] of [
    ...pairEqualItems(before, after, maxCells),
    end,
  ]) {
    for (; i < oldAt; i += 1) {
      edits.push({ line: before[i], newLine: 0, oldLine: i + 1, sign: '-' });
    }
    for (; j < newAt; j += 1) {
      edits.push({ line: after[j], newLine: j + 1, oldLine: 0, sign: '+' });
    }
    if (i === before.length) break;
    edits.push({ line: before[i], newLine: j + 1, oldLine: i + 1, sign: ' ' });
    i += 1;
    j += 1;
  }
  return edits;
}

/** Cuts the edits into hunks, each with some lines around its changes. */
function toHunks(
  edits: readonly Edit[],
  context: number,
  isEndChanged: boolean
): readonly GitUnifiedDiffHunk[] {
  const spans: Array<[from: number, to: number]> = [];
  for (const [index, { sign }] of edits.entries()) {
    if (sign === ' ') continue;
    const from = Math.max(0, index - context);
    const to = Math.min(edits.length, index + context + 1);
    const last = spans.at(-1);
    if (last && from <= last[1]) last[1] = to;
    else spans.push([from, to]);
  }
  return spans.map(([from, to]) => {
    const part = edits.slice(from, to);
    const lines = part.map(({ line, sign }) => sign + line);
    if (isEndChanged && to === edits.length) lines.push(NO_LINE_BREAK);
    const old = part.filter(({ sign }) => sign !== '+');
    const fresh = part.filter(({ sign }) => sign !== '-');
    return toHunk(
      lines,
      [old[0]?.oldLine ?? 0, old.length],
      [fresh[0]?.newLine ?? 0, fresh.length]
    );
  });
}

/** A change of line breaks alone. Each line counts, so that a limit on the size of a change cannot miss it. */
function toLineBreakHunk(before: string, after: string): GitUnifiedDiffHunk {
  const [old, fresh] = [before, after].map(splitLinesPreservingOffsets);
  const show = ({ eol, text }: { eol: string; text: string }) =>
    eol === '\r\n' ? `${text}^M` : text;
  const lines = old.flatMap((line, index) =>
    line.eol === fresh[index].eol
      ? []
      : [`-${show(line)}`, `+${show(fresh[index])}`]
  );
  return toHunk(lines, [1, old.length], [1, fresh.length]);
}

/**
 * Computes a deterministic unified Git diff (`--- a/...`, `+++ b/...`, `@@ ... @@`)
 * with bounded LCS memory and a Mintlify-style 10,000-char bulk-change warning.
 */
export function computeUnifiedDiff(
  before: string,
  after: string,
  {
    bulkChangeCharThreshold = 10_000,
    contextLines = 3,
    filePath = 'document.mdx',
    maxLcsCells = 250_000,
  }: UnifiedDiffOptions = {}
): GitUnifiedDiff {
  const [oldText, newText] = [before, after].map((text) =>
    text.replaceAll('\r\n', '\n')
  );
  const toLines = (text: string) =>
    text === '' ? [] : text.replace(/\n$/, '').split('\n');
  const [oldLines, newLines] = [oldText, newText].map(toLines);
  const isEndChanged = oldText.endsWith('\n') !== newText.endsWith('\n');
  let hunks: readonly GitUnifiedDiffHunk[] = [];
  if (before !== after && oldText === newText) {
    hunks = [toLineBreakHunk(before, after)];
  } else if (before !== after) {
    const edits = listEdits(oldLines, newLines, maxLcsCells);
    hunks = toHunks(edits, contextLines, isEndChanged);
  }
  const last = oldLines.at(-1);
  if (hunks.length === 0 && isEndChanged && last !== undefined) {
    const note = (text: string) => (text.endsWith('\n') ? [] : [NO_LINE_BREAK]);
    const lines = [`-${last}`, ...note(oldText), `+${last}`, ...note(newText)];
    const place = [oldLines.length, 1] as const;
    hunks = [toHunk(lines, place, place)];
  }

  const changed = hunks
    .flatMap(({ lines }) => lines)
    .filter((line) => /^[-+]/.test(line));
  const addedLines = changed.filter((line) => line.startsWith('+')).length;
  const countReturns = (text: string) => text.split('\r\n').length;
  const changedChars =
    changed.reduce((sum, { length }) => sum + length, 0) +
    Math.abs(countReturns(before) - countReturns(after)) * 2;
  const text = [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    ...hunks.flatMap(({ header, lines }) => [header, ...lines]),
  ];
  return {
    addedLines,
    bulkChangeWarning: changedChars > bulkChangeCharThreshold,
    changedChars,
    hunks,
    removedLines: changed.length - addedLines,
    text: hunks.length > 0 ? text.join('\n') : '',
  };
}
