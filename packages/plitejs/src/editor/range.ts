import { point as editorPoint } from '../core/editor-static-api';
import { LocationApi } from '../interfaces';
import type { EditorStaticApi } from '../interfaces/editor';

export const range: EditorStaticApi['range'] = (editor, at, to) => {
  if (LocationApi.isRange(at) && !to) {
    if (at.anchor.root !== at.focus.root) {
      throw new Error('Cannot get a range across multiple roots.');
    }

    return at;
  }

  const start = editorPoint(editor, at, { edge: 'start' });
  const end = editorPoint(editor, to || at, { edge: 'end' });

  if (start.root !== end.root) {
    throw new Error('Cannot get a range across multiple roots.');
  }

  return { anchor: start, focus: end };
};
