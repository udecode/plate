'use client';

import {
  type HighlightPlugin,
  type EditorLeafProps,
  EditorLeaf,
} from 'platejs/react';
import * as React from 'react';

export function HighlightLeaf(props: EditorLeafProps<typeof HighlightPlugin>) {
  return (
    <EditorLeaf {...props} as="mark" className="bg-highlight/30 text-inherit">
      {props.children}
    </EditorLeaf>
  );
}

const HIGHLIGHT_DOM_SPEC = Object.freeze({
  tags: Object.freeze([
    Object.freeze({ className: 'bg-highlight/30 text-inherit', tag: 'mark' }),
  ]),
});

HighlightLeaf.domSpec = () => HIGHLIGHT_DOM_SPEC;
