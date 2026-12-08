import type { Root } from 'mdast';

import type { NormalizePluginState } from '../../../lib/plugin/PluginDefinition';
import type { MarkdownDialect, MarkdownStringifyOptions } from '../types';
import { compileMarkdownDialect } from './markdownDialect';
import { getMarkdownPeers } from './markdownPeers';

/** A stringify options bag as plugin state holds it, with readonly arrays. */
type DialectSettings = NormalizePluginState<MarkdownStringifyOptions>;

/** A built-in emphasis mark whose delimiter a dialect can change. */
const DIALECT_MARKS = [
  ['strong', 'strong'],
  ['emphasis', 'emphasis'],
  ['delete', 'delete'],
] as const;

type DialectMark = (typeof DIALECT_MARKS)[number][0];

/** The delimiter written on each side of a mark's content. */
type RenderedDelimiter = Readonly<{ mark: DialectMark; prefix: string }>;

const SENTINEL = 'X';

/**
 * Writes one mark around a sentinel and returns the delimiter before it.
 *
 * The delimiter cannot be read from the options alone. `strong` and `emphasis`
 * take a `*` or `_` option, but a `handlers.strong` bypasses that option and
 * writes any bytes it likes. Rendering is the only way to learn what a mark
 * actually writes, so this probe renders and reads the bytes back.
 */
const renderDelimiter = (
  options: DialectSettings,
  mark: DialectMark
): RenderedDelimiter | null => {
  const { dialect, marksEscaping: _marksEscaping, ...settings } = options;
  const dialectHandlers = dialect
    ? compileMarkdownDialect(dialect as MarkdownDialect)
    : null;
  const { remarkStringify, unified } = getMarkdownPeers();
  const processor = unified().use(remarkStringify, {
    emphasis: '*',
    resourceLink: false,
    ...(settings as MarkdownStringifyOptions),
  });

  if (dialectHandlers) {
    processor.use(function remarkDialectProbe(this: { data: () => unknown }) {
      const data = this.data() as { toMarkdownExtensions?: unknown[] };

      (data.toMarkdownExtensions ??= []).push({ handlers: dialectHandlers });
    });
  }
  processor.freeze();
  const tree: Root = {
    children: [
      {
        children: [{ children: [{ type: 'text', value: SENTINEL }], type: mark }],
        type: 'paragraph',
      },
    ],
    type: 'root',
  };

  let written: string;

  try {
    written = processor.stringify(tree).trim();
  } catch {
    // A mark no writer handles, such as `delete` without a GFM plugin, writes
    // nothing, so it cannot collide with another mark.
    return null;
  }
  const sentinelAt = written.indexOf(SENTINEL);

  if (sentinelAt <= 0) return null;

  return { mark, prefix: written.slice(0, sentinelAt) };
};

/**
 * Rejects built-in marks that write the same delimiter.
 *
 * Two marks on one delimiter produce output no reader can split. With
 * `handlers.strong` writing `*` and the default italic `*`, `bold + italic`
 * serializes to `**x**`, which reads back as bold alone. The italic is gone and
 * nothing reports it.
 *
 * The check renders each mark, so it sees a handler's delimiter and not only an
 * option's. Configurations this repository ships pass it, including the default
 * where bold writes `**` and italic writes `*`.
 *
 * Results are cached by options object, because the materialized plugin settings
 * keep one identity across calls and a span-preserving export validates once per
 * rewritten block.
 */
export const assertDialectDelimiters = (
  options: DialectSettings | null | undefined
): void => {
  if (!options) return;
  if (validatedSettings.has(options)) return;

  const rendered = DIALECT_MARKS.flatMap(([mark]) => {
    const result = renderDelimiter(options, mark);

    return result ? [result] : [];
  });
  const ownerByDelimiter = new Map<string, DialectMark>();

  for (const { mark, prefix } of rendered) {
    const owner = ownerByDelimiter.get(prefix);

    if (owner && owner !== mark) {
      throw new MarkdownDialectConflictError(
        `Markdown dialect writes ${JSON.stringify(prefix)} for both "${owner}" and "${mark}", so a reader cannot tell those marks apart and one of them reads back as the other. Give each mark its own delimiter.`
      );
    }
    ownerByDelimiter.set(prefix, mark);
  }
  validatedSettings.add(options);
};

const validatedSettings = new WeakSet<object>();

/** Thrown when two built-in marks would write the same delimiter. */
class MarkdownDialectConflictError extends Error {
  override name = 'MarkdownDialectConflictError';
}
