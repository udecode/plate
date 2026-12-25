import { cn } from 'cn';
import type { ParagraphPlugin } from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/static';

export function ParagraphElementStatic(
  props: EditorElementProps<typeof ParagraphPlugin>
) {
  return (
    <EditorElement {...props} className={cn('m-0 px-0 py-1')}>
      {props.children}
    </EditorElement>
  );
}
