import { type RefObject, useContext, useCallback } from 'react';

import {
  type ViewportRect,
  readElementClipRect,
  cutViewportRects,
} from '../../../dom/geometry';
import { usePlateEditableRef } from '../../../react/context';
import {
  EditorProviderContext,
  useContextOrControllerEditor,
} from '../../../react/controller';
import { EDITOR_DOM_RUNTIME } from '../../../react/dom-state';

/** Options specifying a custom editable element ref for clipping viewport rectangles. */
export type UseEditableClipOptions = Readonly<{
  editableRef?: RefObject<HTMLElement | null>;
}>;

type EditableClipBox = Readonly<
  Pick<ViewportRect, 'bottom' | 'left' | 'right' | 'top'>
>;

function readRefCurrent<T>(ref: RefObject<T> | null | undefined): T | null {
  return ref?.current ?? null;
}

/** Returns a callback that clips viewport rectangles to the editable container bounds. */
export function useEditableClip(
  options?: UseEditableClipOptions
): (boxes: Iterable<EditableClipBox>) => readonly ViewportRect[] {
  const providerCtx = useContext(EditorProviderContext);
  const editor = useContextOrControllerEditor();
  const plateEditableRef = usePlateEditableRef();
  const editableRef = options?.editableRef;

  return useCallback(
    (boxes: Iterable<EditableClipBox>): readonly ViewportRect[] => {
      const editable =
        readRefCurrent(editableRef) ??
        (providerCtx !== null
          ? readRefCurrent(providerCtx.editableRef)
          : readRefCurrent(plateEditableRef)) ??
        (editor ? EDITOR_DOM_RUNTIME.get(editor)?.editableElement : null) ??
        null;
      if (!editable || !editable.isConnected) return [];
      const area = readElementClipRect(editable);
      return area ? cutViewportRects(boxes, area) : [];
    },
    [editableRef, editor, plateEditableRef, providerCtx]
  );
}
