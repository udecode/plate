import { type Descendant, ElementApi, TextApi } from '../../core';

/** One coalesced diff span returned by `computeAIDraftDiff`. */
export type AIDiffSegment = Readonly<{
  kind: 'delete' | 'equal' | 'insert';
  text: string;
}>;

/** Bounded word-level diff result between original and proposed AI content. */
export type AIDiffResult = Readonly<{
  hasChanges: boolean;
  segments: readonly AIDiffSegment[];
  truncated: boolean;
}>;

/** Options for `computeAIDraftDiff`. */
export type ComputeAIDraftDiffOptions = Readonly<{
  /**
   * Maximum token count per side for the LCS diff matrix after stripping
   * common leading/trailing tokens. Inputs beyond this bound fall back to a
   * single replace span and set `truncated: true`. Defaults to `400`.
   */
  maxTokens?: number;
}>;

const DEFAULT_MAX_TOKENS = 400;

const collectBlockLines = (
  nodes: readonly Descendant[],
  lines: string[]
): void => {
  let inlineBuffer = '';

  const flushInline = () => {
    if (inlineBuffer.length > 0) {
      lines.push(inlineBuffer);
      inlineBuffer = '';
    }
  };

  for (const node of nodes) {
    if (TextApi.isText(node)) {
      inlineBuffer += node.text;
      continue;
    }

    if (!ElementApi.isElement(node)) continue;

    const hasInlineChildren = node.children.some((child) =>
      TextApi.isText(child)
    );

    flushInline();

    if (hasInlineChildren) {
      const blockText = extractInlineText(node.children);

      lines.push(blockText);
    } else {
      collectBlockLines(node.children, lines);
    }
  }

  flushInline();
};

const extractInlineText = (nodes: readonly Descendant[]): string => {
  let out = '';

  for (const node of nodes) {
    if (TextApi.isText(node)) {
      out += node.text;
    } else if (ElementApi.isElement(node)) {
      out += extractInlineText(node.children);
    }
  }

  return out;
};

/**
 * Extract plain text from a string or Plate descendant list, joining sibling
 * blocks with newlines so words across adjacent blocks never fuse together.
 */
export const extractAIPlainText = (
  input: string | readonly Descendant[]
): string => {
  if (typeof input === 'string') return input;

  const lines: string[] = [];

  collectBlockLines(input, lines);

  return lines.join('\n');
};

const tokenize = (text: string): string[] => {
  if (text.length === 0) return [];

  return text.match(/\n|[ \t\r\f\v]+|[^\s]+/g) ?? [];
};

const pushSegment = (
  segments: Array<{ kind: AIDiffSegment['kind']; text: string }>,
  kind: AIDiffSegment['kind'],
  text: string
) => {
  if (text.length === 0) return;

  const last = segments.at(-1);

  if (last && last.kind === kind) {
    last.text += text;
  } else {
    segments.push({ kind, text });
  }
};

/**
 * Compute a pure, bounded word-and-whitespace-preserving diff between original
 * content and streaming or completed AI draft content. Emits zero editor
 * mutations and never touches `SpeculativeLane` or room sync state.
 */
export const computeAIDraftDiff = (
  before: string | readonly Descendant[],
  after: string | readonly Descendant[],
  options?: ComputeAIDraftDiffOptions
): AIDiffResult => {
  const beforeText = extractAIPlainText(before);
  const afterText = extractAIPlainText(after);

  if (beforeText === afterText) {
    return Object.freeze({
      hasChanges: false,
      segments:
        beforeText.length > 0
          ? Object.freeze([
              Object.freeze({ kind: 'equal' as const, text: beforeText }),
            ])
          : Object.freeze([]),
      truncated: false,
    });
  }

  if (beforeText.length === 0) {
    return Object.freeze({
      hasChanges: true,
      segments: Object.freeze([
        Object.freeze({ kind: 'insert' as const, text: afterText }),
      ]),
      truncated: false,
    });
  }

  if (afterText.length === 0) {
    return Object.freeze({
      hasChanges: true,
      segments: Object.freeze([
        Object.freeze({ kind: 'delete' as const, text: beforeText }),
      ]),
      truncated: false,
    });
  }

  const maxTokens =
    options?.maxTokens !== undefined && options.maxTokens > 0
      ? Math.floor(options.maxTokens)
      : DEFAULT_MAX_TOKENS;

  const beforeTokens = tokenize(beforeText);
  const afterTokens = tokenize(afterText);

  let prefixLen = 0;

  while (
    prefixLen < beforeTokens.length &&
    prefixLen < afterTokens.length &&
    beforeTokens[prefixLen] === afterTokens[prefixLen]
  ) {
    prefixLen += 1;
  }

  let beforeEnd = beforeTokens.length;
  let afterEnd = afterTokens.length;

  while (
    beforeEnd > prefixLen &&
    afterEnd > prefixLen &&
    beforeTokens[beforeEnd - 1] === afterTokens[afterEnd - 1]
  ) {
    beforeEnd -= 1;
    afterEnd -= 1;
  }

  const segments: Array<{ kind: AIDiffSegment['kind']; text: string }> = [];

  if (prefixLen > 0) {
    pushSegment(segments, 'equal', beforeTokens.slice(0, prefixLen).join(''));
  }

  const midBefore = beforeTokens.slice(prefixLen, beforeEnd);
  const midAfter = afterTokens.slice(prefixLen, afterEnd);
  const maxCells = maxTokens * maxTokens;
  let truncated = false;

  if (midBefore.length === 0) {
    pushSegment(segments, 'insert', midAfter.join(''));
  } else if (midAfter.length === 0) {
    pushSegment(segments, 'delete', midBefore.join(''));
  } else if ((midBefore.length + 1) * (midAfter.length + 1) > maxCells) {
    truncated = true;
    pushSegment(segments, 'delete', midBefore.join(''));
    pushSegment(segments, 'insert', midAfter.join(''));
  } else {
    const rows = midBefore.length + 1;
    const cols = midAfter.length + 1;
    const lengths = new Uint32Array(rows * cols);

    for (let i = midBefore.length - 1; i >= 0; i -= 1) {
      const b = midBefore[i];

      for (let j = midAfter.length - 1; j >= 0; j -= 1) {
        lengths[i * cols + j] =
          b === midAfter[j]
            ? (lengths[(i + 1) * cols + j + 1] ?? 0) + 1
            : Math.max(
                lengths[(i + 1) * cols + j] ?? 0,
                lengths[i * cols + j + 1] ?? 0
              );
      }
    }

    let i = 0;
    let j = 0;

    while (i < midBefore.length || j < midAfter.length) {
      const b = midBefore[i];
      const a = midAfter[j];

      if (i < midBefore.length && j < midAfter.length && b === a) {
        pushSegment(segments, 'equal', b);
        i += 1;
        j += 1;
      } else if (
        i < midBefore.length &&
        (j === midAfter.length ||
          (lengths[(i + 1) * cols + j] ?? 0) >=
            (lengths[i * cols + j + 1] ?? 0))
      ) {
        pushSegment(segments, 'delete', b);
        i += 1;
      } else {
        pushSegment(segments, 'insert', a);
        j += 1;
      }
    }
  }

  if (beforeEnd < beforeTokens.length) {
    pushSegment(segments, 'equal', beforeTokens.slice(beforeEnd).join(''));
  }

  const frozenSegments = Object.freeze(
    segments.map((segment) => Object.freeze({ ...segment }))
  );

  return Object.freeze({
    hasChanges: frozenSegments.some((segment) => segment.kind !== 'equal'),
    segments: frozenSegments,
    truncated,
  });
};
