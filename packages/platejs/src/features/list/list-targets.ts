import {
  type Block,
  blocksIn,
  elementOf,
  type NodeKey,
  type Span,
  span,
  type Transaction,
  visitBlocks,
} from '../../core';
import { siblingBlocks } from '../../core/read';
import { normalizeElementListKind } from './markers';

export const resolveListTargetBlocks = (
  tx: Transaction,
  atOrSpan?: NodeKey | Span
): readonly Block[] => {
  if (typeof atOrSpan === 'string') {
    const b = elementOf(tx, atOrSpan);
    return b ? [b] : [];
  }
  return blocksIn(tx, atOrSpan);
};

export const collectSameListTargets = (
  tx: Transaction,
  blocks: readonly Block[]
): readonly Block[] => {
  const byKey = new Map<NodeKey, Block>();
  const targetIds = new Map<string, Set<string>>();
  const anonymousSeeds: Array<readonly [Block, string]> = [];

  for (const block of blocks) {
    byKey.set(block.key, block);
    const kind = normalizeElementListKind(block.node);
    if (
      kind &&
      typeof block.node.listId === 'string' &&
      block.node.listId.length > 0
    ) {
      let set = targetIds.get(block.node.listId);
      if (!set) {
        set = new Set();
        targetIds.set(block.node.listId, set);
      }
      set.add(kind);
    } else if (kind) {
      anonymousSeeds.push([block, kind]);
    }
  }

  if (targetIds.size > 0) {
    const root = blocks[0]?.root;
    visitBlocks(tx, span(0, tx.state.doc.size(root), root), (block) => {
      const kind = normalizeElementListKind(block.node);
      if (
        kind &&
        typeof block.node.listId === 'string' &&
        targetIds.get(block.node.listId)?.has(kind)
      ) {
        byKey.set(block.key, block);
      }
    });
  }

  for (const [seed, seedKind] of anonymousSeeds) {
    for (const side of [-1, 1] as const) {
      for (const sibling of siblingBlocks(tx.state, seed, side)) {
        const { node } = sibling;
        if (normalizeElementListKind(node) !== seedKind) break;
        if (typeof node.listId === 'string' && node.listId.length > 0) break;
        byKey.set(sibling.key, sibling);
      }
    }
  }

  return [...byKey.values()];
};
