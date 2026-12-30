import {
  blockOf,
  type Editor,
  isCollapsed,
  rangeOf,
  selectionOf,
  type Transaction,
} from '../../core';
import { num } from '../../html/engine/list';
import { indentDecrease } from './api';
import { lockedIndentTarget, resolveIndentSiblings } from './indent-commands';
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
    const { index, siblings } = resolveIndentSiblings(tx, block);
    for (let i = index + 1; i < siblings.length; i += 1) {
      const child = siblings[i];
      if (!child || num(child.node.indent) <= num(block.node.indent)) break;
      if (lockedIndentTarget(child.node)) return true;
    }
  }
  return indentDecrease(tx ?? editor, { at: block.key });
};
