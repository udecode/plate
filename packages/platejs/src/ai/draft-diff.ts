import { isElementNode, isTextNode, type NodeJSON } from '../core';
import { diffTokens } from '../core/word-diff';

/** A run of text that both versions have, or only one of them. */
export type AIDiffSegment = Readonly<{
  kind: 'delete' | 'equal' | 'insert';
  text: string;
}>;

const TOKENS = /\n|[^\S\n]+|\S+/g;
const tokensOf = (text: string): string[] => text.match(TOKENS) ?? [];
/** The text of blocks, with each of them on a line of its own. */
const linesOf = (nodes: readonly NodeJSON[]): string =>
  nodes
    .map((node) => (isElementNode(node) ? linesOf(node.children) : node.text))
    .join(nodes.some(isTextNode) ? '' : '\n');

/** Compares a text with what a model made of it, word by word, for a preview. */
export function computeAIDraftDiff(
  before: string | readonly NodeJSON[],
  after: string | readonly NodeJSON[]
): Readonly<{ hasChanges: boolean; segments: readonly AIDiffSegment[] }> {
  const was = typeof before === 'string' ? before : linesOf(before);
  const now = typeof after === 'string' ? after : linesOf(after);
  const segments: AIDiffSegment[] = [];
  const add = (kind: AIDiffSegment['kind'], text: string) => {
    if (text) segments.push({ kind, text });
  };
  if (was === now) add('equal', was);
  else {
    const [a, b] = [tokensOf(was), tokensOf(now)];
    let end = 0;
    for (const { from, newFrom, newTo, to } of diffTokens(a, b)) {
      add('equal', a.slice(end, from).join(''));
      add('delete', a.slice(from, to).join(''));
      add('insert', b.slice(newFrom, newTo).join(''));
      end = to;
    }
    add('equal', a.slice(end).join(''));
  }
  return { hasChanges: was !== now, segments };
}
