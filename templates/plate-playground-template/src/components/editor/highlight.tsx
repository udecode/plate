'use client';

import {
  EditorLeaf,
  type EditorLeafProps,
  type HighlightPlugin,
} from 'platejs/react';

export function HighlightLeaf(props: EditorLeafProps<typeof HighlightPlugin>) {
  return (
    <EditorLeaf {...props} as="mark" className="bg-highlight/30 text-inherit">
      {props.children}
    </EditorLeaf>
  );
}
