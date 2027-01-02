'use client';

import { EditorElement, type EditorElementProps } from 'platejs/react';

import { PARAGRAPH_DOM_SPEC } from './basic-blocks-spec';

export function ParagraphElement(props: EditorElementProps) {
  return (
    <EditorElement {...props} className={PARAGRAPH_DOM_SPEC.className}>
      {props.children}
    </EditorElement>
  );
}

ParagraphElement.domSpec = () => PARAGRAPH_DOM_SPEC;
