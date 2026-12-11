import { AuthoredPlugin } from '../../authored';
import { createEditorView, type Editor, ElementApi } from '../../core';
import { EditorRefusalError } from '../../facade';
import { pointAtOffset, spansToHunks, type WordDiffSpan } from '../artifacts';

/** Input describing one tracked-suggestion proposal write on a target block. */
export type WriteArtifactProposalOptions = Readonly<{
  agentId: string;
  blockId: string;
  changeId: string;
  reason?: string;
  spans: readonly WordDiffSpan[];
}>;

/**
 * Replaces an artifact turn's pending authored suggestion with the tracked diff
 * described by `options.spans`. Withdraws any prior partial proposal for
 * `options.changeId` before applying hunks end-to-start so `before` offsets stay
 * exact across streaming ticks without polluting undo history.
 */
export function writeProposal(
  editor: Editor,
  options: WriteArtifactProposalOptions
): boolean {
  const hunks = spansToHunks(options.spans);
  const existing = editor.plugin(AuthoredPlugin).read.change(options.changeId);

  if (hunks.length === 0 && !existing) return false;

  let mutated = false;

  createEditorView(editor, { authorId: options.agentId }).update((tx) => {
    tx.history.skip();

    if (existing) {
      tx.plugin(AuthoredPlugin).withdraw([existing]);
      mutated = true;
    }
    if (hunks.length === 0) return;

    const initialEntry = tx.nodes.byId(options.blockId);
    if (!initialEntry || !ElementApi.isElement(initialEntry.node)) return;

    tx.plugin(AuthoredPlugin).propose({
      changeId: options.changeId,
      ...(options.reason ? { data: { reason: options.reason } } : {}),
    });

    for (const hunk of [...hunks].reverse()) {
      const entry = tx.nodes.byId(options.blockId);
      if (!entry || !ElementApi.isElement(entry.node)) break;

      const anchor = pointAtOffset(entry.node, entry.path, hunk.start);
      const focus = pointAtOffset(entry.node, entry.path, hunk.end);
      if (!anchor || !focus) continue;

      const anchorPoint = { offset: anchor.offset, path: [...anchor.path] };
      const focusPoint = { offset: focus.offset, path: [...focus.path] };

      if (hunk.deleteText) {
        tx.text.delete({ at: { anchor: anchorPoint, focus: focusPoint } });
      }
      if (hunk.insertText) {
        tx.text.insert(hunk.insertText, { at: anchorPoint });
      }
      mutated = true;
    }
  });

  return mutated;
}

/**
 * Accepts or rejects a pending `AuthoredPlugin` change as a single undoable
 * history batch. Returns `false` when the editor is read-only, the change no
 * longer exists, or the decision is refused.
 */
export function decideChange(
  editor: Editor,
  changeId: string,
  action: 'accept' | 'reject'
): boolean {
  if (editor.read.view.isReadOnly()) return false;

  const change = editor.plugin(AuthoredPlugin).read.change(changeId);
  if (!change) return false;

  let applied = false;

  try {
    editor.update((tx) => {
      tx.history.newBatch();
      applied =
        tx.plugin(AuthoredPlugin).decide([{ action, changes: [change] }])
          .status === 'applied';
    });
  } catch (error) {
    if (error instanceof EditorRefusalError) return false;
    throw error;
  }

  return applied && !editor.plugin(AuthoredPlugin).read.change(changeId);
}
