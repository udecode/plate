import {
  type Descendant,
  type Editor,
  type ElementNode,
  ElementApi,
  HistoryPlugin,
  NodeApi,
  type Path,
  type Point,
  TextApi,
} from 'platejs';
import {
  BaseInkPlugin,
  type InkCopy,
  type InkLine,
  type InkMark,
} from 'platejs/ink';

import {
  BaseRedactionPlugin,
  type BlackoutSpan,
  type BlackoutTarget,
  type BlackoutWord,
  type ClientProjection,
  createRedactionVisibilityLens,
  INTERNAL_NOTE,
  isFullyRedactedBlock,
  isRedacted,
  LEADING_PUNCTUATION,
  projectClientDocument,
  REDACTION_MARK,
  REDACTION_SENTINEL,
  serializeClientPlainText,
  trimToken,
  verifyClientZeroLeak,
} from './blackout-redaction-projection';
import {
  isValidIban,
  isValidLuhn,
  isValidSsn,
  scanSensitiveSpans,
  scanSensitiveSpansAsync,
  type SensitiveAiProposal,
  type SensitiveAiScanner,
  type SensitiveKind,
  type SensitiveSpan,
  type SensitiveSpanSource,
} from './blackout-redaction-scanner';

export type {
  BlackoutSpan,
  BlackoutTarget,
  BlackoutWord,
  ClientProjection,
  SensitiveAiProposal,
  SensitiveAiScanner,
  SensitiveKind,
  SensitiveSpan,
  SensitiveSpanSource,
};
export {
  BaseRedactionPlugin,
  createRedactionVisibilityLens,
  isFullyRedactedBlock,
  isValidIban,
  isValidLuhn,
  isValidSsn,
  projectClientDocument,
  REDACTION_MARK,
  REDACTION_SENTINEL,
  scanSensitiveSpans,
  scanSensitiveSpansAsync,
  serializeClientPlainText,
  verifyClientZeroLeak,
};

const WHOLE_BLOCK_RATIO = 0.65;

/**
 * Split block text into word tokens. Leading `$`, digits, dashes, `%`, `@`, and
 * inner punctuation stay intact; only sentence punctuation at a word's edges is
 * trimmed, so `$285,000,` yields `$285,000`.
 */
export const extractBlackoutWords = (
  text: string,
  lines: readonly InkLine[]
): readonly BlackoutWord[] => {
  const words: BlackoutWord[] = [];

  for (const match of text.matchAll(/\S+/gu)) {
    const raw = match[0];
    const lead = raw.match(LEADING_PUNCTUATION)?.[0].length ?? 0;
    const trimmed = trimToken(raw);

    if (!trimmed) continue;

    const start = match.index + lead;
    const end = start + trimmed.length;
    const line = lines.findIndex((candidate) => start < candidate.end);

    words.push({
      end,
      lineIndex: line === -1 ? Math.max(0, lines.length - 1) : line,
      start,
      text: trimmed,
    });
  }

  return words;
};

const resolveBlockTargets = (
  copy: InkCopy,
  runs: InkMark['blocks'][number]['runs']
): BlackoutTarget[] => {
  const words = extractBlackoutWords(copy.text, copy.lines);
  const wordOverlap = (word: BlackoutWord) =>
    runs.reduce((max, run) => {
      const overlap =
        Math.min(run.end, word.end) - Math.max(run.start, word.start);

      return Math.max(max, overlap);
    }, 0);
  const overlaps = words.map(wordOverlap);
  // Require at least 2 overlapping chars (or the full word for 1-char words) so
  // a thick marker's rounded tip grazing a neighboring word's edge never pulls
  // that adjacent word into the redaction.
  const strictHit = words.map(
    (word, index) => overlaps[index] >= Math.min(2, word.text.length)
  );
  const hit = strictHit.some(Boolean)
    ? strictHit
    : overlaps.map((overlap) => overlap > 0);
  const lineRanges = new Map<number, readonly [first: number, last: number]>();

  for (const [index, word] of words.entries()) {
    if (!hit[index]) continue;

    const range = lineRanges.get(word.lineIndex);

    lineRanges.set(word.lineIndex, [range?.[0] ?? index, index]);
  }
  for (const [first, last] of lineRanges.values()) {
    hit.fill(true, first, last + 1);
  }

  const hitCount = hit.filter(Boolean).length;

  if (hitCount === 0) return [];
  if (
    hitCount / words.length >= WHOLE_BLOCK_RATIO ||
    INTERNAL_NOTE.test(copy.text)
  ) {
    return [
      {
        blockId: copy.block,
        end: copy.text.length,
        start: 0,
        text: copy.text,
        whole: true,
      },
    ];
  }

  const targets: BlackoutTarget[] = [];

  for (let index = 0; index < words.length; index += 1) {
    if (!hit[index]) continue;

    let last = index;

    while (hit[last + 1]) last += 1;

    const { start } = words[index];
    const { end } = words[last];

    targets.push({
      blockId: copy.block,
      end,
      start,
      text: copy.text.slice(start, end),
      whole: false,
    });
    index = last;
  }

  return targets;
};

/**
 * Resolve a committed marker stroke into redaction targets across every block
 * it touched. The stroke's stored word runs pick the hit words; gaps between
 * hits on one line are filled so a fast stroke never skips a short word, and a
 * stroke over most of a block (or any internal note) takes the whole block.
 */
export const resolveBlackoutTargets = (
  mark: InkMark,
  readCopy: (copyId: string) => InkCopy | undefined
): readonly BlackoutTarget[] => {
  if (mark.margin !== undefined) return [];

  return mark.blocks.flatMap((block) => {
    const copy = readCopy(block.copy);

    return copy ? resolveBlockTargets(copy, block.runs) : [];
  });
};

const isInsideVoidDescendant = (
  editor: Editor,
  rootNode: ElementNode,
  relativePath: Path
): boolean => {
  let current: ElementNode = rootNode;

  for (let i = 0; i < relativePath.length - 1; i += 1) {
    const child = current.children[relativePath[i]];

    if (!child || !ElementApi.isElement(child)) break;
    if (editor.read.schema.isVoid(child)) return true;

    current = child;
  }

  return false;
};

const resolveInkOffsetToPoint = (
  editor: Editor,
  node: ElementNode,
  blockPath: Path,
  charOffset: number,
  affinity: 'end' | 'start' = 'start'
): Point | null => {
  const texts = [...NodeApi.texts(node)].filter(
    ([, relativePath]) => !isInsideVoidDescendant(editor, node, relativePath)
  );
  let remaining = charOffset;

  for (let i = 0; i < texts.length; i += 1) {
    const [textNode, relativePath] = texts[i];
    const isLast = i === texts.length - 1;
    const matches =
      affinity === 'end'
        ? remaining <= textNode.text.length
        : remaining < textNode.text.length ||
          (isLast && remaining <= textNode.text.length);

    if (matches) {
      return {
        offset: Math.max(0, Math.min(remaining, textNode.text.length)),
        path: [...blockPath, ...relativePath],
      };
    }

    remaining -= textNode.text.length;
  }

  return null;
};

const consumeMarkerMark = (editor: Editor, markId: string): void => {
  const ink = editor.plugin(BaseInkPlugin);

  if (!ink.read.mark(markId)) return;

  const history = editor.plugin(HistoryPlugin);

  if (history.installed && editor.read.history().undos.length > 0) {
    history.api.undo();
  }

  if (ink.read.mark(markId)) {
    editor.update((tx) => {
      tx.history.skip();
      tx.plugin(BaseInkPlugin).remove([markId]);
    });
  }
};

const redactSpans = (editor: Editor, spans: readonly BlackoutSpan[]) => {
  let applied = 0;

  if (spans.length === 0) return applied;

  editor.update((tx) => {
    for (const span of spans) {
      const entry = tx.nodes.byId(span.blockId);

      if (!entry || !ElementApi.isElement(entry.node)) continue;

      const anchor = resolveInkOffsetToPoint(
        editor,
        entry.node,
        entry.path,
        span.start,
        'start'
      );
      const focus = resolveInkOffsetToPoint(
        editor,
        entry.node,
        entry.path,
        span.end,
        'end'
      );

      if (!anchor || !focus) continue;

      tx.nodes.set(
        { [REDACTION_MARK]: true },
        { at: { anchor, focus }, match: TextApi.isText, split: true }
      );
      applied += 1;
    }
  });

  return applied;
};

/**
 * Turn a marker stroke into `redacted` marks: the transient ink mark leaves the
 * document and the undo stack first, so one undo restores the text without
 * reviving raw ink.
 */
export const applyBlackoutTargets = (
  editor: Editor,
  markId: string,
  targets: readonly BlackoutTarget[]
): number => {
  consumeMarkerMark(editor, markId);

  return redactSpans(editor, targets);
};

/**
 * Remove the redaction from the whole contiguous redacted run that holds the
 * rendered text node `text` (matched by identity), a child of the element at
 * `parentPath`.
 */
export const clearRedactionAt = (
  editor: Editor,
  parentPath: Path,
  text: object
): boolean => {
  const [rootIndex = -1, ...rest] = parentPath;
  let parent: Descendant | undefined = editor.read.value().children[rootIndex];

  for (const index of rest) {
    parent = ElementApi.isElement(parent) ? parent.children[index] : undefined;
  }
  if (!ElementApi.isElement(parent)) return false;

  const siblings = parent.children;
  const nodes: readonly object[] = siblings;
  const index = nodes.indexOf(text);

  if (index === -1 || !isRedacted(siblings[index])) return false;

  let first = index;
  let last = index;

  while (siblings[first - 1] && isRedacted(siblings[first - 1])) first -= 1;
  while (siblings[last + 1] && isRedacted(siblings[last + 1])) last += 1;

  const lastNode = siblings[last];

  editor.update((tx) => {
    tx.nodes.unset(REDACTION_MARK, {
      at: {
        anchor: { offset: 0, path: [...parentPath, first] },
        focus: {
          offset: TextApi.isText(lastNode) ? lastNode.text.length : 0,
          path: [...parentPath, last],
        },
      },
      match: TextApi.isText,
      split: true,
    });
  });

  return true;
};

/** Redact one or more proposed blackout spans in a single undoable Plate transaction. */
export const redactSensitiveSpans = (
  editor: Editor,
  spans: readonly BlackoutSpan[]
): number => redactSpans(editor, spans);

/** Redact every span `scanSensitiveSpans` finds in one undoable step. */
export const redactAllSensitiveSpans = (editor: Editor): number =>
  redactSpans(editor, scanSensitiveSpans(editor.read.value()));
