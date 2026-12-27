import {
  createView,
  type Path,
  isElementNode,
  nodesGet,
  hasPlugin,
} from 'platejs';
import { authoredReviewOf } from 'platejs/authored';
import { isLocked, type LockLocation } from 'platejs/lock';
import type { Editor } from 'platejs/react';

export const isEditLocked = (editor: Editor, at: LockLocation) =>
  hasPlugin(editor, 'lock') && isLocked(editor, at);

/**
 * Whether the node at `at` (optionally scoped to `root` and element `type`) is
 * writable under `LockPlugin` and `AuthoredPlugin`
 * (neither the node, all of its non-empty children, nor any ancestor is hidden,
 * deleted, or unwrapped).
 */
export const canEditNodeAt = (
  editor: Editor,
  at: Path,
  options?: Readonly<{ root?: string; type?: string }>
): boolean => {
  const view = options?.root
    ? createView(editor, { root: options.root })
    : editor;
  if (isEditLocked(view, at)) return false;
  if (!hasPlugin(editor, 'authored')) return true;

  const entry = options?.type
    ? nodesGet(view, at, { type: options.type })
    : nodesGet(view, at);
  const node = entry?.[0];

  if (!node) return false;

  const nodeReview = authoredReviewOf(editor, node);

  if (
    nodeReview.hidden ||
    nodeReview.marks.some(
      ({ kind }) => kind === 'delete' || kind === 'unwrap'
    ) ||
    (isElementNode(node) &&
      node.children.length > 0 &&
      node.children.every((child) => {
        const review = authoredReviewOf(editor, child);

        return (
          review.hidden || review.marks.some(({ kind }) => kind === 'delete')
        );
      }))
  ) {
    return false;
  }

  for (let depth = at.length - 1; depth > 0; depth -= 1) {
    const ancestor = nodesGet(view, at.slice(0, depth))?.[0];
    const review = ancestor ? authoredReviewOf(editor, ancestor) : undefined;

    if (
      review &&
      (review.hidden || review.marks.some(({ kind }) => kind === 'delete'))
    ) {
      return false;
    }
  }

  return true;
};
