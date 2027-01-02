import {
  Block,
  NestingError,
  parseBlocks,
} from '../../markdown/grammar/blocks';
import { clamp } from '../shared';

const MAX_REPLY_BLOCKS = 128;

type MarkdownReplyBlockKind =
  | 'blockquote'
  | 'code'
  | 'heading'
  | 'list'
  | 'paragraph'
  | 'table';

/** One top-level block of a reply. Ink strokes and actions point at its id. */
export type MarkdownReplyBlock = Readonly<{
  blockId: string;
  index: number;
  kind: MarkdownReplyBlockKind;
  lineEnd: number;
  lineStart: number;
  text: string;
}>;

const KINDS: Readonly<Record<string, MarkdownReplyBlockKind>> = {
  code: 'code',
  heading: 'heading',
  list: 'list',
  quote: 'blockquote',
  table: 'table',
};

/** The blocks of a reply. One that nests deeper than the parser allows reads as a single paragraph. */
export function readGfm(source: string): readonly Block[] {
  try {
    return parseBlocks(source, { tables: true, tasks: true }).kids;
  } catch (error) {
    if (!(error instanceof NestingError)) throw error;
    const whole = new Block('paragraph', null, 0);

    whole.to = source.length;

    return [whole];
  }
}

/** A limit in whole items that a caller chose, from 1 to `max`. Without a number it is `max`. */
export const limitOf = (max: number, value = max): number =>
  clamp(Number.isNaN(value) ? max : Math.trunc(value), 1, max);

export const unixLines = (text: string): string => text.replace(/\r\n?/g, '\n');

/**
 * Splits a reply into its top-level blocks. A block keeps its id
 * (`reply-<kind>-<ordinal>`) while later blocks stream in.
 */
export function extractMarkdownReplyBlocks(
  markdown: string,
  options?: Readonly<{ maxBlocks?: number }>
): readonly MarkdownReplyBlock[] {
  const source = unixLines(markdown);
  const limit = limitOf(MAX_REPLY_BLOCKS, options?.maxBlocks);
  const counts = new Map<MarkdownReplyBlockKind, number>();
  const blocks: MarkdownReplyBlock[] = [];
  let line = 0;
  let counted = 0;
  const lineAt = (offset: number): number => {
    for (; counted < offset; counted += 1) {
      if (source[counted] === '\n') line += 1;
    }

    return line;
  };

  for (const block of readGfm(source)) {
    if (blocks.length >= limit) break;
    const text = source.slice(block.from, block.to).trim();

    if (!text) continue;
    const kind = KINDS[block.kind] ?? 'paragraph';
    const ordinal = (counts.get(kind) ?? 0) + 1;

    counts.set(kind, ordinal);
    blocks.push({
      blockId: `reply-${kind}-${ordinal}`,
      index: blocks.length,
      kind,
      lineStart: lineAt(block.from),
      lineEnd: lineAt(block.to),
      text,
    });
  }

  return blocks;
}
