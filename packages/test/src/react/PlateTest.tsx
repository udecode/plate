import {
  type Editor,
  type PlateViewProps,
  type EditorRootProps,
  EditorRoot,
  PlateView,
} from 'platejs/react';
import React from 'react';

export type EditorTestProps<E extends Editor = Editor> = Omit<
  EditorRootProps<E>,
  'children' | 'editor'
> & {
  editableProps?: PlateViewProps & {
    [name: `data-${string}`]: boolean | number | string | undefined;
  };
  editor: E;
  variant?: 'comment' | 'wordProcessor';
};

export function EditorTest<E extends Editor = Editor>({
  editableProps,
  editor,
  variant = 'wordProcessor',
  ...props
}: EditorTestProps<E>) {
  return (
    <EditorRoot {...props} editor={editor}>
      <PlateView data-variant={variant} autoFocus {...editableProps} />
    </EditorRoot>
  );
}
