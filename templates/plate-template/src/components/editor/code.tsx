'use client';

import {
  type CodePlugin,
  EditorLeaf,
  type EditorLeafProps,
} from 'platejs/react';

export function CodeLeaf(props: EditorLeafProps<typeof CodePlugin>) {
  return (
    <EditorLeaf
      {...props}
      as="code"
      className="whitespace-pre-wrap rounded-md bg-muted px-[0.3em] py-[0.2em] font-mono text-sm"
    >
      {props.children}
    </EditorLeaf>
  );
}
