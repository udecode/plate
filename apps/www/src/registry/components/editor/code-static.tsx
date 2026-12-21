import type { BaseCodePlugin } from 'platejs';
import { type EditorLeafProps, EditorLeaf } from 'platejs/static';
import * as React from 'react';

export function CodeLeafStatic(props: EditorLeafProps<typeof BaseCodePlugin>) {
  return (
    <EditorLeaf
      {...props}
      as="code"
      className='rounded-md border border-border/60 bg-muted px-[0.25em] py-[0.15em] font-mono [font-feature-settings:"liga"_0,"calt"_0] text-sm whitespace-pre-wrap [font-variant-ligatures:none]'
    >
      {props.children}
    </EditorLeaf>
  );
}
