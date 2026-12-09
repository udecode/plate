import type { BaseBlockquotePlugin } from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

export function BlockquoteElementStatic(
  props: EditorElementProps<typeof BaseBlockquotePlugin>
) {
  return (
    <EditorElement
      as="blockquote"
      className="my-1 border-s-[3px] border-foreground/80 ps-4"
      {...props}
    />
  );
}
