import type { Editor, Transaction } from '../../core';
import { blockStartingAtCaret, siblingBlocks } from '../../core/read';
import { num } from '../../html/engine/list';
import { indentDecrease } from './indent-api';
import { lockedIndentTarget } from './indent-commands';
import { normalizeElementListKind } from './markers';

export const exitListOnBackwardDelete = (
  editor: Editor,
  tx?: Transaction
): boolean => {
  const reader = tx ?? editor;
  const block = blockStartingAtCaret(reader);
  if (!block || !normalizeElementListKind(block.node)) return false;
  if (tx) {
    for (const { node } of siblingBlocks(tx.state, block, 1)) {
      if (num(node.indent) <= num(block.node.indent)) break;
      if (lockedIndentTarget(node)) return true;
    }
  }
  return indentDecrease(tx ?? editor, { at: block.key });
};
