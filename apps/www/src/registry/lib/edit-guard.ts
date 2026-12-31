import { chainAt, elementOf, hasPlugin, type NodeKey, point } from 'platejs';
import { isLocked, type LockLocation } from 'platejs/lock';
import type { Editor } from 'platejs/react';

import { hasAuthoredDeleteReview } from './editor-facets';

export const isEditLocked = (editor: Editor, at: LockLocation) =>
  hasPlugin(editor, 'lock') && isLocked(editor, at);

/**
 * Whether the node at `at` (optionally scoped to `root` and element `type`) is
 * writable under `LockPlugin` and `AuthoredPlugin`.
 */
export const canEditNodeAt = (
  editor: Editor,
  at: LockLocation,
  options?: Readonly<{ root?: string; type?: string }>
): boolean => {
  if (isEditLocked(editor, at)) return false;
  if (!hasPlugin(editor, 'authored')) return true;

  if (typeof at !== 'string') return true;
  const block = elementOf(editor, at as NodeKey);
  if (!block) return false;
  if (options?.root && block.root !== options.root) return false;
  if (options?.type && block.node.type !== options.type) return false;

  if (hasAuthoredDeleteReview(editor, block.key)) return false;

  for (const ancestor of chainAt(editor, point(block.at, block.root))) {
    if (hasAuthoredDeleteReview(editor, ancestor.key)) return false;
  }

  return true;
};
