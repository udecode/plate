import type { Editor, Range } from '../../core';
import { getInternalEditorRuntimeOwner } from '../../facade';

export type CommentRangeReader = (view: Editor, id: string) => Range | null;

const COMMENT_RANGE_READERS = new WeakMap<object, CommentRangeReader>();

export const registerCommentRangeReader = (
  runtimeOwner: object,
  reader: CommentRangeReader
) => {
  COMMENT_RANGE_READERS.set(runtimeOwner, reader);
};

export const unregisterCommentRangeReader = (
  runtimeOwner: object,
  reader: CommentRangeReader
) => {
  if (COMMENT_RANGE_READERS.get(runtimeOwner) === reader) {
    COMMENT_RANGE_READERS.delete(runtimeOwner);
  }
};

export const readCommentThreadRange = (
  view: Editor,
  id: string
): Range | null =>
  COMMENT_RANGE_READERS.get(getInternalEditorRuntimeOwner(view))?.(view, id) ??
  null;
