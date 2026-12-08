import type { Attention, ConstructName, Handle, State } from 'mdast-util-to-markdown';

import type { MarkdownDialect, MarkdownDialectDelimiter } from '../types';

/** A handler that also tells the stringifier how to wrap a mark. */
type AttentionHandler = Handle & Readonly<{ attention: Attention }>;

/** The emphasis marks a dialect names. */
const DIALECT_MARKS = ['emphasis', 'strong'] as const;

type DialectMark = (typeof DIALECT_MARKS)[number];

type CompiledDelimiter = Readonly<{ marker: string; size: number }>;

const PUNCTUATION = /^[!-/:-@[-`{-~]+$/;

/**
 * Normalizes one delimiter and rejects a value no reader could resolve.
 *
 * A delimiter is one or more ASCII punctuation characters, written once, and a
 * repeat count. Slack's `*bold*` is `{ marker: '*', size: 1 }` and CommonMark's
 * `**bold**` is `{ marker: '*', size: 2 }`.
 */
const readDelimiter = (
  mark: string,
  value: MarkdownDialectDelimiter
): CompiledDelimiter => {
  const { marker, size } =
    typeof value === 'string'
      ? { marker: value, size: 1 }
      : { marker: value.marker, size: value.size ?? 1 };

  if (typeof marker !== 'string' || !PUNCTUATION.test(marker)) {
    throw new TypeError(
      `Markdown dialect "${mark}" delimiter must be ASCII punctuation, got ${JSON.stringify(marker)}.`
    );
  }
  if (!Number.isSafeInteger(size) || size < 1) {
    throw new TypeError(
      `Markdown dialect "${mark}" delimiter size must be a positive integer, got ${String(size)}.`
    );
  }

  return { marker, size };
};

/**
 * Writes a mark by handing it to the stringifier's attention algorithm.
 *
 * The handler body returns the content without its own delimiters. The
 * `attention` callback supplies the delimiter, so the stringifier picks the
 * marker, escapes inside the run, and nests one mark inside another correctly.
 * A handler that wrote its own delimiters would bypass all of that.
 */
const createAttentionHandler = (
  mark: DialectMark,
  { marker, size }: CompiledDelimiter
): AttentionHandler =>
  Object.assign(
    (
      node: Parameters<Handle>[0],
      _parent: Parameters<Handle>[1],
      state: State,
      info: Parameters<Handle>[3]
    ) => state.containerPhrasing(node, info),
    {
      attention: (): ReturnType<Attention> => ({
        construct: mark satisfies ConstructName,
        markers: [marker],
        sizes: [size],
      }),
    }
  );

/**
 * Compiles a dialect into `remark-stringify` handlers.
 *
 * Returns `null` when the dialect names no mark, so the caller can skip the
 * merge and keep the default writers.
 */
export const compileMarkdownDialect = (
  dialect: MarkdownDialect
): Record<string, Handle> | null => {
  const entries: Array<[DialectMark, AttentionHandler]> = [];

  for (const mark of DIALECT_MARKS) {
    const value = dialect[mark];

    if (value !== undefined) {
      entries.push([mark, createAttentionHandler(mark, readDelimiter(mark, value))]);
    }
  }

  return entries.length > 0 ? Object.fromEntries(entries) : null;
};
