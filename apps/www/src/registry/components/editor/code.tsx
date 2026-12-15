'use client';

import {
  type CodePlugin,
  type EditorLeafProps,
  EditorLeaf,
} from 'platejs/react';
import * as React from 'react';

export function CodeLeaf(props: EditorLeafProps<typeof CodePlugin>) {
  return (
    <EditorLeaf
      {...props}
      as="code"
      className='rounded-md border border-border/60 bg-muted px-[0.25em] py-[0.15em] font-mono text-sm whitespace-pre-wrap [font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none]'
    >
      {props.children}
    </EditorLeaf>
  );
}

const CODE_LEAF_DOM_SPEC = Object.freeze({
  tags: Object.freeze([
    Object.freeze({
      className:
        'rounded-md border border-border/60 bg-muted px-[0.25em] py-[0.15em] font-mono text-sm whitespace-pre-wrap [font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none]',
      tag: 'code',
    }),
  ]),
});

CodeLeaf.domSpec = () => CODE_LEAF_DOM_SPEC;
