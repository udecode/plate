'use client';

import { cn } from 'cn';
import {
  EditorElement,
  type EditorElementProps,
  type ParagraphPlugin,
} from 'platejs/react';

export function ParagraphElement(
  props: EditorElementProps<typeof ParagraphPlugin>
) {
  return (
    <EditorElement {...props} className={cn('m-0 px-0 py-1')}>
      {props.children}
    </EditorElement>
  );
}
