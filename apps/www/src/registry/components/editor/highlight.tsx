'use client';

import { EditorLeaf, type EditorLeafProps } from 'platejs/static';

import {
  HIGHLIGHT_DOM_SPEC,
  HIGHLIGHT_LEAF_CLASS_NAME,
} from './basic-marks-spec';

export function HighlightLeaf(props: EditorLeafProps) {
  return (
    <EditorLeaf {...props} as="mark" className={HIGHLIGHT_LEAF_CLASS_NAME}>
      {props.children}
    </EditorLeaf>
  );
}

HighlightLeaf.domSpec = () => HIGHLIGHT_DOM_SPEC;
