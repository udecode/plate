'use client';

import { cn } from 'cn';
import {
  type EditorElementProps,
  type ParagraphPlugin,
  EditorElement,
} from 'platejs/react';
import * as React from 'react';

export function ParagraphElement(
  props: EditorElementProps<typeof ParagraphPlugin>
) {
  return (
    <EditorElement {...props} className={cn('m-0 px-0 py-1')}>
      {props.children}
    </EditorElement>
  );
}

const PARAGRAPH_DOM_SPEC = Object.freeze({
  className: 'm-0 px-0 py-1',
  tag: 'div',
});

ParagraphElement.domSpec = () => PARAGRAPH_DOM_SPEC;
