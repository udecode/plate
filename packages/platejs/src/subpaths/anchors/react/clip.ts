import { type RefObject, useCallback } from 'react';

import { getEditableElement } from '../../../dom';
import { useOptionalEditor } from '../../../react/context';
import { cutViewportRects, readElementClipRect } from './geometry';
import type { ViewportRect } from './types';

/** Options specifying a custom editable element ref for clipping viewport rectangles. */
export type UseEditableClipOptions = Readonly<{
  editableRef?: RefObject<HTMLElement | null>;
}>;

type EditableClipBox = Readonly<
  Pick<ViewportRect, 'bottom' | 'left' | 'right' | 'top'>
>;

/** Returns a callback that clips viewport rectangles to the editable container bounds. */
export function useEditableClip(
  options?: UseEditableClipOptions
): (boxes: Iterable<EditableClipBox>) => readonly ViewportRect[] {
  const editor = useOptionalEditor();
  const editableRef = options?.editableRef;

  return useCallback(
    (boxes: Iterable<EditableClipBox>): readonly ViewportRect[] => {
      const refEl = editableRef ? editableRef.current : null;
      const editable = refEl ?? (editor ? getEditableElement(editor) : null);
      if (!editable || !editable.isConnected) return [];
      const area = readElementClipRect(editable);
      return area ? cutViewportRects(boxes, area) : [];
    },
    [editableRef, editor]
  );
}
