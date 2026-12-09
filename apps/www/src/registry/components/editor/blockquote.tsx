'use client';

import {
  type BlockquotePlugin,
  type EditorElementProps,
  EditorElement,
} from 'platejs/react';

export function BlockquoteElement(
  props: EditorElementProps<typeof BlockquotePlugin>
) {
  return (
    <EditorElement
      as="blockquote"
      className="my-1 border-s-[3px] border-foreground/80 ps-4"
      {...props}
    />
  );
}

const BLOCKQUOTE_DOM_SPEC = Object.freeze({
  className: 'my-1 border-s-[3px] border-foreground/80 ps-4',
  tag: 'blockquote',
});

BlockquoteElement.domSpec = () => BLOCKQUOTE_DOM_SPEC;
