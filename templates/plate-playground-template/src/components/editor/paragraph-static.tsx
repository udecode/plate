import { cn } from 'cn';
import type { BaseParagraphPlugin } from 'platejs';
import { EditorElement, type EditorElementProps } from 'platejs/static';

export function ParagraphElementStatic(
  props: EditorElementProps<typeof BaseParagraphPlugin>
) {
  return (
    <EditorElement {...props} className={cn('m-0 px-0 py-1')}>
      {props.children}
    </EditorElement>
  );
}
