import type { BaseBlockquotePlugin } from 'platejs';
import { EditorElement, type EditorElementProps } from 'platejs/static';

export function BlockquoteElementStatic(
  props: EditorElementProps<typeof BaseBlockquotePlugin>
) {
  return (
    <EditorElement
      as="blockquote"
      className="my-1 border-s-2 ps-6 italic"
      {...props}
    />
  );
}
