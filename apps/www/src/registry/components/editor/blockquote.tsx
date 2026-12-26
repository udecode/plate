'use client';

import {
  type BlockquotePlugin,
  type EditorElementProps,
  EditorElement,
} from 'platejs/react';

import {
  BLOCKQUOTE_CLASS_NAME,
  BLOCKQUOTE_DOM_SPEC,
} from './basic-blocks-spec';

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

BlockquoteElement.domSpec = () => BLOCKQUOTE_DOM_SPEC;
