import { chainAt, elementOf, hasPlugin, type NodeKey, point } from 'platejs';
import { authoredReviewOf } from 'platejs/authored';
import { isLocked, type LockLocation } from 'platejs/lock';
import type { Editor } from 'platejs/react';

export const isEditLocked = (editor: Editor, at: LockLocation) =>
  hasPlugin(editor, 'lock') && isLocked(editor, at);

const hasDeleteReview = (editor: Editor, key: NodeKey): boolean =>
  authoredReviewOf(editor, key).some((change) =>
    change.parts.some((part) => part.kind === 'delete' && part.node === key)
  );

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

  if (hasDeleteReview(editor, block.key)) return false;

  for (const ancestor of chainAt(editor, point(block.at, block.root))) {
    if (hasDeleteReview(editor, ancestor.key)) return false;
  }

  return true;
};
