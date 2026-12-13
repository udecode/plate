import { createEditorView, ElementApi, type Path } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { BaseLockPlugin } from 'platejs/lock';
import type { Editor } from 'platejs/react';

/**
 * Whether the node at `at` (optionally scoped to `root` and element `type`) is
 * writable: not locked by `BaseLockPlugin` and surviving under `AuthoredPlugin`
 * (neither the node, all of its non-empty children, nor any ancestor is hidden,
 * deleted, or unwrapped).
 */
export const canEditNodeAt = (
  editor: Editor,
  at: Path,
  options?: Readonly<{ root?: string; type?: string }>
): boolean => {
  const view = options?.root
    ? createEditorView(editor, { root: options.root })
    : editor;
  const lock = view.plugin(BaseLockPlugin);

  if (lock.installed && lock.read.isLocked(at)) {
    return false;
  }

  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return true;

  const entry = options?.type
    ? view.read.nodes.get(at, { type: options.type })
    : view.read.nodes.get(at);
  const node = entry?.[0];

  if (!node) return false;

  const { reviewOf } = authored.read;
  const nodeReview = reviewOf(node);

  if (
    nodeReview.hidden ||
    nodeReview.marks.some(
      ({ kind }) => kind === 'delete' || kind === 'unwrap'
    ) ||
    (ElementApi.isElement(node) &&
      node.children.length > 0 &&
      node.children.every((child) => {
        const review = reviewOf(child);

        return (
          review.hidden || review.marks.some(({ kind }) => kind === 'delete')
        );
      }))
  ) {
    return false;
  }

  for (let depth = at.length - 1; depth > 0; depth -= 1) {
    const ancestor = view.read.nodes.get(at.slice(0, depth))?.[0];
    const review = ancestor ? reviewOf(ancestor) : undefined;

    if (
      review &&
      (review.hidden || review.marks.some(({ kind }) => kind === 'delete'))
    ) {
      return false;
    }
  }

  return true;
};
