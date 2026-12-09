import { type Descendant, ElementApi, TextApi } from '../../core';
import { diffTokenSequences } from './aiOutputLanding.internal';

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
  const { chunks, truncated } = diffTokenSequences(
    tokenize(beforeText),
    tokenize(afterText),
    maxTokens * maxTokens
  );
  const frozenSegments = Object.freeze(
    chunks.map((chunk) =>
      Object.freeze({ kind: chunk.kind, text: chunk.items.join('') })
    )
  );

  return Object.freeze({
    hasChanges: frozenSegments.some((segment) => segment.kind !== 'equal'),
    segments: frozenSegments,
    truncated,
  });
};
