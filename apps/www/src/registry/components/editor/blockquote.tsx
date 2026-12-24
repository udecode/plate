'use client';

import {
  type BlockquotePlugin,
  type EditorElementProps,
  EditorElement,
} from 'platejs/react';

const BLOCKQUOTE_CLASS_NAME =
  'my-1 border-s-[3px] border-foreground/80 ps-4 has-[>:first-child[dir=ltr]]:[direction:ltr] has-[>:first-child[dir=rtl]]:[direction:rtl]';

export function BlockquoteElement(
  props: EditorElementProps<typeof BlockquotePlugin>
) {
  return (
    <EditorElement
      as="blockquote"
      className={BLOCKQUOTE_CLASS_NAME}
      {...props}
    />
  );
}

const BLOCKQUOTE_DOM_SPEC = Object.freeze({
  className: BLOCKQUOTE_CLASS_NAME,
  tag: 'blockquote',
});

BlockquoteElement.domSpec = () => BLOCKQUOTE_DOM_SPEC;
