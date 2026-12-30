import {
  allBlocks,
  type Block,
  blocksIn,
  elementOf,
  type NodeKey,
  type Span,
  type Transaction,
} from '../../core';
import { resolveIndentSiblings } from './indent-commands';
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
    for (const block of allBlocks(tx, root)) {
      const kind = normalizeElementListKind(block.node);
      if (
        kind &&
        typeof block.node.listId === 'string' &&
        targetIds.get(block.node.listId)?.has(kind)
      ) {
        byKey.set(block.key, block);
      }
    }
  }

  for (const [seed, seedKind] of anonymousSeeds) {
    const { index, siblings } = resolveIndentSiblings(tx, seed);
    if (index < 0) continue;
    const matchesAnon = (cand: Block | undefined): cand is Block =>
      Boolean(
        cand &&
        normalizeElementListKind(cand.node) === seedKind &&
        !(typeof cand.node.listId === 'string' && cand.node.listId.length > 0)
      );
    for (let i = index - 1; i >= 0; i -= 1) {
      const sib = siblings[i];
      if (!matchesAnon(sib)) break;
      byKey.set(sib.key, sib);
    }
    for (let i = index + 1; i < siblings.length; i += 1) {
      const sib = siblings[i];
      if (!matchesAnon(sib)) break;
      byKey.set(sib.key, sib);
    }
  }

  return [...byKey.values()];
};
