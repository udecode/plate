import {
  blockOf,
  type Editor,
  isCollapsed,
  rangeOf,
  selectionOf,
  type Transaction,
} from '../../core';
import { siblingBlocks } from '../../core/read';
import { num } from '../../html/engine/list';
import { indentDecrease } from './api';
import { lockedIndentTarget } from './indent-commands';
import { normalizeElementListKind } from './markers';

export const exitListOnBackwardDelete = (
  editor: Editor,
  tx?: Transaction
): boolean => {
  const reader = tx ?? editor;
  const range = rangeOf(selectionOf(reader));
  if (!range || !isCollapsed(range)) return false;
  const block = blockOf(reader, range.focus);
  if (!block || range.focus.pos !== block.start) return false;
  if (!normalizeElementListKind(block.node)) return false;
  if (tx) {
    for (const { node } of siblingBlocks(tx.state, block, 1)) {
      if (num(node.indent) <= num(block.node.indent)) break;
      if (lockedIndentTarget(node)) return true;
    }
  }
  return indentDecrease(tx ?? editor, { at: block.key });
};
