import {
  createEditorView,
  type Editor,
  getEditorRuntimeOwner,
} from '../../core';
import {
  configureAuthoredView,
  isDocumentView,
  readAuthoredView,
} from '../../facade';
import type { DocxComment } from './types';

export const WORD_COMMENT_USER_PREFIX = 'word:';

export const isWordCommentUserId = (userId: string) =>
  userId.startsWith(WORD_COMMENT_USER_PREFIX);

/** Author profile generated for one imported Word comment. */
export type DocxCommentUser = Readonly<{
  id: string;
  name: string;
}>;

export const formatWordCommentUser = (
  comment: DocxComment
): DocxCommentUser => {
  const name = comment.author?.name.trim() || 'Unknown';
  const id = `${WORD_COMMENT_USER_PREFIX}${JSON.stringify([
    name,
    comment.author?.initials ?? '',
  ])}`;

  return Object.freeze({ id, name });
};

/**
 * Resolve a main-root stored-document view for `editor` so DOCX comment range
 * encoding and export never use authored preview or named-root coordinates.
 */
export const getStoredDocxCommentEditor = (editor: Editor): Editor => {
  if (isDocumentView(editor)) return editor;

  let owner: Editor;

  try {
    owner = getEditorRuntimeOwner(editor);
  } catch {
    owner = editor;
  }

  const isPreviewing = readAuthoredView(owner)?.preview !== undefined;
  const isScopedRoot = owner.read.view.root() !== undefined;

  if (!isPreviewing && !isScopedRoot) return owner;

  const view = createEditorView(owner, { readOnly: true });

  if (isPreviewing) {
    configureAuthoredView(view, { intent: 'edit' });
  }

  return view;
};
