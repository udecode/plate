import {
  definePlugin,
  type Descendant,
  type Editor,
  type EditorDocumentValue,
  type ElementNode,
  historySnapshot,
  htmlRule,
  isElementNode,
  isTextNode,
  markSchema,
  nodeAt,
  nodesById,
  nodesSet,
  nodesUnset,
  nodeText,
  nodeTexts,
  type Path,
  property,
  undo,
  valueGet,
} from 'platejs';
import { pointAtOffset } from 'platejs/ai/artifacts';
import {
  type InkCopy,
  type InkMark,
  inkMark,
  inkRemove,
} from 'platejs/labs/ink';
import { defineLens } from 'platejs/labs/lens';

const REDACTION_MARK = 'redacted';
const REDACTION_SENTINEL = 'REDACTED';
const REDACTION_TAG = {
  attributes: { 'data-redacted': 'true' },
  tag: 'span',
} as const;

export const INTERNAL_NOTE = /^\s*Internal\b[^:]{0,40}\bNote:/u;
const LEADING_PUNCTUATION = /^["'([{“‘]+/u;
const TRAILING_PUNCTUATION = /[.,;:!?)\]}"'”’]+$/u;
const WHOLE_BLOCK_RATIO = 0.65;

export type BlackoutSpan = Readonly<{
  blockId: string;
  end: number;
  start: number;
}>;

export type ClientProjection = Readonly<{
  document: EditorDocumentValue;
  droppedBlockCount: number;
  redactedSpanCount: number;
}>;

export const RedactionPlugin = definePlugin({
  key: REDACTION_MARK,
  build: () => [
    markSchema(
      REDACTION_MARK,
      property.boolean({ default: false, omitDefault: true })
    ),
    htmlRule(
      REDACTION_MARK,
      {
        decode: () => true,
        encode: () => REDACTION_TAG,
        match: [REDACTION_TAG],
      },
      true
    ),
  ],
});

export const isRedacted = (node: Descendant | undefined): boolean =>
  isTextNode(node) && node[REDACTION_MARK] === true;

const isFullyRedacted = (block: ElementNode): boolean => {
  const leaves = [...nodeTexts(block)].filter(([leaf]) => leaf.text.trim());

  return leaves.length > 0 && leaves.every(([leaf]) => isRedacted(leaf));
};

const collapseRedactions = (nodes: readonly Descendant[]): Descendant[] =>
  nodes.flatMap((node, index): Descendant[] => {
    if (isElementNode(node)) {
      return [{ ...node, children: collapseRedactions(node.children) }];
    }
    if (!isRedacted(node)) return [node];

    return isRedacted(nodes[index - 1])
      ? []
      : [{ [REDACTION_MARK]: true, text: REDACTION_SENTINEL }];
  });

const CLIENT_LENS = defineLens({
  blocks: {
    where: (block) => !isElementNode(block) || !isFullyRedacted(block),
  },
  name: 'blackout-client',
  projectNodes: collapseRedactions,
});

/** Builds the client copy from projected blocks only, so ink records and document metadata never travel with it. */
export const projectClientDocument = (
  source: EditorDocumentValue
): ClientProjection => {
  const { children } = CLIENT_LENS.projectValue(source);

  return {
    document: { children },
    droppedBlockCount: source.children.length - children.length,
    redactedSpanCount: children
      .flatMap((block) => [...nodeTexts(block)])
      .filter(([leaf]) => isRedacted(leaf)).length,
  };
};

const trimToken = (token: string): string =>
  token.replace(LEADING_PUNCTUATION, '').replace(TRAILING_PUNCTUATION, '');

/** Lists redacted words that still appear in `client` and were never visible in `source`. */
export const findLeakedTokens = (
  source: EditorDocumentValue,
  client: EditorDocumentValue
): readonly string[] => {
  const textWhere = (redacted: boolean) =>
    source.children
      .map((block) =>
        [...nodeTexts(block)]
          .map(([leaf]) => (isRedacted(leaf) === redacted ? leaf.text : ' '))
          .join('')
      )
      .join('\n');
  const allowed = `${REDACTION_SENTINEL}\n${textWhere(false)}`;
  const clientText = client.children.map((block) => nodeText(block)).join('\n');
  const hidden = new Set(textWhere(true).split(/\s+/u).map(trimToken));

  return [...hidden].filter(
    (token) =>
      token.length >= 3 &&
      clientText.includes(token) &&
      !allowed.includes(token)
  );
};

export const serializeClientPlainText = (client: EditorDocumentValue): string =>
  client.children
    .map((block) =>
      [...nodeTexts(block)]
        .map(([leaf]) =>
          isRedacted(leaf) ? `[${REDACTION_SENTINEL}]` : leaf.text
        )
        .join('')
    )
    .join('\n\n');

const readWords = ({ lines, text }: InkCopy) =>
  [...text.matchAll(/\S+/gu)].flatMap(({ 0: raw, index }) => {
    const word = trimToken(raw);
    if (!word) return [];
    const start = index + raw.indexOf(word);

    return {
      end: start + word.length,
      line: lines.findIndex((line) => start < line.end),
      start,
    };
  });

const MIN_WORD_COVERAGE = 0.45;
const MIN_LONG_WORD_PX = 18;
const MIN_LONG_WORD_COVERAGE = 0.15;
const TIGHT_LINE_PAD_PX = 2;

const lineBandX = (
  samples: InkMark['samples'],
  blockLeft: number,
  blockTop: number,
  lineTop: number,
  lineHeight: number,
  padY: number
): readonly [minX: number, maxX: number] | null => {
  if (samples.length === 0) return null;
  const yLo = blockTop + lineTop - padY;
  const yHi = blockTop + lineTop + lineHeight + padY;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  const include = (x: number) => {
    const relX = x - blockLeft;
    if (relX < minX) minX = relX;
    if (relX > maxX) maxX = relX;
  };

  for (let i = 0; i < samples.length; i += 1) {
    const a = samples[i];
    const b = samples[i + 1] ?? a;
    const dy = b[1] - a[1];
    if (dy === 0) {
      if (a[1] >= yLo && a[1] <= yHi) {
        include(a[0]);
        include(b[0]);
      }
      continue;
    }
    const t0 = (yLo - a[1]) / dy;
    const t1 = (yHi - a[1]) / dy;
    const lo = Math.max(0, Math.min(t0, t1));
    const hi = Math.min(1, Math.max(t0, t1));
    if (lo <= hi) {
      include(a[0] + (b[0] - a[0]) * lo);
      include(a[0] + (b[0] - a[0]) * hi);
    }
  }

  return Number.isFinite(minX) ? [minX, maxX] : null;
};

const measureWordPixels = (
  copy: InkCopy,
  block: InkMark['blocks'][number],
  samples: InkMark['samples'],
  words: ReturnType<typeof readWords>,
  padY: number
) => {
  const bandCache = new Map<number, readonly [number, number] | null>();
  const bandFor = (lineIndex: number) => {
    if (bandCache.has(lineIndex)) return bandCache.get(lineIndex) ?? null;
    const line = copy.lines[lineIndex];
    const band = line
      ? lineBandX(samples, block.left, block.top, line.top, line.height, padY)
      : null;
    bandCache.set(lineIndex, band);
    return band;
  };

  return words.map((word) => {
    const band = bandFor(word.line);
    let pxOverlap = 0;
    let segWidth = 0;
    for (const run of block.runs) {
      const runChars = run.end - run.start;
      if (runChars <= 0 || run.width <= 0) continue;
      const ovStart = Math.max(word.start, run.start);
      const ovEnd = Math.min(word.end, run.end);
      if (ovEnd <= ovStart) continue;
      const segLeft = run.left + ((ovStart - run.start) / runChars) * run.width;
      const segRight = run.left + ((ovEnd - run.start) / runChars) * run.width;
      segWidth += Math.max(0, segRight - segLeft);
      if (band) {
        pxOverlap += Math.max(
          0,
          Math.min(band[1], segRight) - Math.max(band[0], segLeft)
        );
      }
    }
    return {
      coverage: segWidth > 0 ? pxOverlap / segWidth : 0,
      pxOverlap,
      segWidth,
    };
  });
};

const resolveBlockTargets = (
  copy: InkCopy,
  block: InkMark['blocks'][number],
  mark: InkMark
): BlackoutSpan[] => {
  const { runs } = block;
  const words = readWords(copy);
  const overlaps = words.map((word) =>
    Math.max(
      0,
      ...runs.map(
        (run) => Math.min(run.end, word.end) - Math.max(run.start, word.start)
      )
    )
  );
  const charStrict = words.map(
    (word, i) => overlaps[i] >= Math.min(2, word.end - word.start)
  );

  // Measure actual stroke-centerline horizontal overlap against each word's
  // box so the wide 18px marker brush radius never swallows grazed neighbors.
  const selectByPixels = (padY: number) => {
    const metrics = measureWordPixels(copy, block, mark.samples, words, padY);
    const strict = words.map((_, i) => {
      if (!charStrict[i] || metrics[i].segWidth <= 0) return false;
      const { coverage, pxOverlap } = metrics[i];
      return (
        coverage >= MIN_WORD_COVERAGE ||
        (pxOverlap >= MIN_LONG_WORD_PX && coverage >= MIN_LONG_WORD_COVERAGE)
      );
    });
    if (strict.some(Boolean)) return strict;

    let bestIndex = -1;
    let bestPx = 0;
    for (let i = 0; i < words.length; i += 1) {
      if (overlaps[i] > 0 && metrics[i].pxOverlap > bestPx) {
        bestPx = metrics[i].pxOverlap;
        bestIndex = i;
      }
    }
    if (bestIndex !== -1) {
      return words.map((_, i) => i === bestIndex);
    }
    return null;
  };

  const hasGeometry =
    mark.samples.length > 0 && runs.some((run) => run.width > 0);
  const hit =
    (hasGeometry
      ? (selectByPixels(TIGHT_LINE_PAD_PX) ??
        selectByPixels(mark.brush.size / 2))
      : null) ??
    (charStrict.some(Boolean)
      ? charStrict
      : overlaps.map((overlap) => overlap > 0));

  const lineRanges = new Map<number, [first: number, last: number]>();
  for (const [i, { line }] of words.entries()) {
    if (hit[i]) lineRanges.set(line, [lineRanges.get(line)?.[0] ?? i, i]);
  }
  for (const [first, last] of lineRanges.values()) {
    hit.fill(true, first, last + 1);
  }

  const hitCount = hit.filter(Boolean).length;
  if (hitCount === 0) return [];

  const blockId = copy.block;
  if (
    hitCount / words.length >= WHOLE_BLOCK_RATIO ||
    INTERNAL_NOTE.test(copy.text)
  ) {
    return [{ blockId, end: copy.text.length, start: 0 }];
  }

  const spans: Array<{ blockId: string; end: number; start: number }> = [];
  for (const [i, { end, start }] of words.entries()) {
    if (!hit[i]) continue;
    const open = hit[i - 1] ? spans.at(-1) : undefined;
    if (open) open.end = end;
    else spans.push({ blockId, end, start });
  }

  return spans;
};

export const resolveBlackoutTargets = (
  mark: InkMark,
  readCopy: (copyId: string) => InkCopy | undefined
): readonly BlackoutSpan[] =>
  mark.margin !== undefined
    ? []
    : mark.blocks.flatMap((block) => {
        const copy = readCopy(block.copy);

        return copy ? resolveBlockTargets(copy, block, mark) : [];
      });

/** Redacts every span in one undo step and returns how many were applied. */
export const redactSpans = (
  editor: Editor,
  spans: readonly BlackoutSpan[]
): number => {
  let applied = 0;
  if (spans.length === 0) return applied;

  editor.update((tx) => {
    for (const span of spans) {
      const entry = nodesById(tx, span.blockId);
      if (!entry || !isElementNode(entry.node)) continue;
      const anchor = pointAtOffset(entry.node, entry.path, span.start);
      const focus = pointAtOffset(entry.node, entry.path, span.end);
      if (!anchor || !focus) continue;

      nodesSet(
        tx,
        { [REDACTION_MARK]: true },
        { at: { anchor, focus }, match: isTextNode, split: true }
      );
      applied += 1;
    }
  });

  return applied;
};

/** Swaps a marker stroke for redactions, so undo restores the text without the ink. */
export const applyBlackoutTargets = (
  editor: Editor,
  markId: string,
  targets: readonly BlackoutSpan[]
): number => {
  if (inkMark(editor, markId) && historySnapshot(editor).undos.length > 0) {
    undo(editor);
  }
  if (inkMark(editor, markId)) {
    editor.update((tx) => {
      tx.history.skip();
      inkRemove(tx, [markId]);
    });
  }

  return redactSpans(editor, targets);
};

/** Clears the whole redaction bar that holds the leaf at `path`. */
export const clearRedactionAt = (editor: Editor, path: Path): boolean => {
  const parentPath = path.slice(0, -1);
  const parent = nodeAt(valueGet(editor), parentPath);
  const index = path.at(-1);
  if (index === undefined || !isElementNode(parent)) return false;

  const siblings = parent.children;
  if (!isRedacted(siblings[index])) return false;

  let first = index;
  let last = index;
  while (isRedacted(siblings[first - 1])) first -= 1;
  while (isRedacted(siblings[last + 1])) last += 1;

  editor.update((tx) => {
    nodesUnset(tx, REDACTION_MARK, {
      at: {
        anchor: { offset: 0, path: [...parentPath, first] },
        focus: {
          offset: nodeText(siblings[last]).length,
          path: [...parentPath, last],
        },
      },
      match: isTextNode,
      split: true,
    });
  });

  return true;
};
