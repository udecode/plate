import type { BaseBlockquotePlugin } from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/static';

export function BlockquoteElementStatic(
  props: EditorElementProps<typeof BaseBlockquotePlugin>
) {
  return (
    <EditorElement
      as="blockquote"
      className="my-1 border-s-[3px] border-foreground/80 ps-4 has-[>:first-child[dir=ltr]]:[direction:ltr] has-[>:first-child[dir=rtl]]:[direction:rtl]"
      {...props}
    />
  );
}
