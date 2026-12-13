import { point as editorPoint } from '../core/editor-static-api';
import type { EditorStaticApi } from '../interfaces/editor';

export const edges: EditorStaticApi['edges'] = (editor, at) => [
  editorPoint(editor, at, { edge: 'start' }),
  editorPoint(editor, at, { edge: 'end' }),
];
