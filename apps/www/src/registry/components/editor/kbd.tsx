'use client';

import {
  type KbdPlugin,
  type EditorLeafProps,
  EditorLeaf,
} from 'platejs/react';

import { KBD_LEAF_CLASS_NAME, KBD_LEAF_DOM_SPEC } from './basic-marks-spec';

export function KbdLeaf(props: EditorLeafProps<typeof KbdPlugin>) {
  return (
    <EditorLeaf {...props} as="kbd" className={KBD_LEAF_CLASS_NAME}>
      {props.children}
    </EditorLeaf>
  );
}

KbdLeaf.domSpec = () => KBD_LEAF_DOM_SPEC;
