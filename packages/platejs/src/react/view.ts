import {
  createView as createCoreView,
  type Editor,
  type EditorView,
} from '../core';
import type { EditorViewOptions } from './types';

/** Creates a scoped editor view. */
export const createView = (
  editor: Editor,
  options?: EditorViewOptions
): EditorView => createCoreView(editor, (options ?? {}) as any);
