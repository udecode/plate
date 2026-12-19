import { type Descendant, getPlainText } from '../../core';

/** Finds the upper-bound index for a target offset in a non-decreasing prefix-sum array. */
export function binarySearchAdditivePrefix(
  prefixSums: readonly number[],
  target: number
): number {
  let lo = 0;
  let hi = prefixSums.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (prefixSums[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Contiguous slice of document blocks grouped within a character budget. */
export interface NodeChunk {
  readonly endBlock: number;
  readonly nodes: readonly Descendant[];
  readonly startBlock: number;
  readonly text: string;
}

/** Splits top-level descendants into contiguous text chunks bounded by a character limit. */
export function chunkNodes(
  nodes: readonly Descendant[],
  maxChars = 2000
): readonly NodeChunk[] {
  const limit = Math.max(1, maxChars);
  const chunks: NodeChunk[] = [];
  let start = 0;
  let acc: Descendant[] = [];
  let text = '';

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const t = getPlainText([node]);
    if (acc.length > 0 && text.length + t.length > limit) {
      chunks.push({ endBlock: i, nodes: acc, startBlock: start, text });
      start = i;
      acc = [node];
      text = t;
    } else {
      acc.push(node);
      text = text ? `${text}\n${t}` : t;
    }
  }
  if (acc.length > 0) {
    chunks.push({
      endBlock: nodes.length,
      nodes: acc,
      startBlock: start,
      text,
    });
  }
  return chunks;
}
