import type { DocumentJSON, Editor, EditorState } from '../../core';
import { openEditor } from '../../core/editor';
import type { ProjectedDocument } from '../../core/projection';
import { followInkInto } from './inkLifecycle.internal';
import { MARKS, recordIds } from './inkStore.internal';

/** The changed document with the ink of the editor on the words that it was on. */
export const projectInk = (
  editor: Editor,
  { document, fromBase }: ProjectedDocument
): EditorState => {
  // Its plugins stay unmounted, because a sync plugin would join the room again.
  const copy = openEditor({
    history: false,
    initialValue: document,
    plugins: editor.plugins.input,
    readOnly: true,
    userId: editor.userId,
  });
  try {
    if (fromBase) followInkInto(copy, editor.state, fromBase);
    return copy.state;
  } finally {
    copy.destroy();
  }
};

/** The same as JSON, for what reads a projection without drawing its ink. */
export const projectInkDocument = (
  editor: Editor,
  projected: ProjectedDocument
): DocumentJSON =>
  recordIds(editor, MARKS).length === 0
    ? projected.document
    : projectInk(editor, projected).doc.toJSON();
