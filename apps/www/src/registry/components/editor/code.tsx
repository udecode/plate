'use client';

import {
  type CodePlugin,
  type EditorLeafProps,
  EditorLeaf,
} from 'platejs/react';

import { CODE_LEAF_CLASS_NAME, CODE_LEAF_DOM_SPEC } from './basic-marks-spec';

export function CodeLeaf(props: EditorLeafProps<typeof CodePlugin>) {
  return (
    <EditorLeaf {...props} as="code" className={CODE_LEAF_CLASS_NAME}>
      {props.children}
    </EditorLeaf>
  );
}

CodeLeaf.domSpec = () => CODE_LEAF_DOM_SPEC;
