'use client';

import { EditorElement, type EditorElementProps } from 'platejs/react';

import {
  BLOCKQUOTE_CLASS_NAME,
  BLOCKQUOTE_DOM_SPEC,
} from './basic-blocks-spec';

export function BlockquoteElement(props: EditorElementProps) {
  return (
    <EditorElement
      as="blockquote"
      className={BLOCKQUOTE_CLASS_NAME}
      {...props}
    />
  );
}

BlockquoteElement.domSpec = () => BLOCKQUOTE_DOM_SPEC;
