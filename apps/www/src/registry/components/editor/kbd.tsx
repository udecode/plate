'use client';

import { EditorLeaf, type EditorLeafProps } from 'platejs/static';

import { KBD_LEAF_CLASS_NAME, KBD_LEAF_DOM_SPEC } from './basic-marks-spec';

export function KbdLeaf(props: EditorLeafProps) {
  return (
    <EditorLeaf {...props} as="kbd" className={KBD_LEAF_CLASS_NAME}>
      {props.children}
    </EditorLeaf>
  );
}

KbdLeaf.domSpec = () => KBD_LEAF_DOM_SPEC;
