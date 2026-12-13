import { point as editorPoint } from '../core/editor-static-api';
import type { AnyEditor as Editor } from '../interfaces/editor';
import type { Location } from '../interfaces/location';
import type { Point } from '../interfaces/point';

export const end = (editor: Editor, at: Location): Point =>
  editorPoint(editor, at, { edge: 'end' });
