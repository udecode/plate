'use client';

import { EditorLeaf, type EditorLeafProps } from 'platejs/static';

import { CODE_LEAF_CLASS_NAME, CODE_LEAF_DOM_SPEC } from './basic-marks-spec';

export function CodeLeaf(props: EditorLeafProps) {
  return (
    <EditorLeaf {...props} as="code" className={CODE_LEAF_CLASS_NAME}>
      {props.children}
    </EditorLeaf>
  );
}

CodeLeaf.domSpec = () => CODE_LEAF_DOM_SPEC;
