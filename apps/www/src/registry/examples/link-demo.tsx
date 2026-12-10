'use client';

import type { Value } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  BookmarkKit,
  BookmarkToolbarButton,
} from '@/registry/components/editor/bookmark-toolbar-button';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { LinkKit } from '@/registry/components/editor/link';
import { LinkToolbarButton } from '@/registry/components/editor/link-toolbar-button';
import { Toolbar } from '@/registry/components/editor/toolbar';
import { linkValue } from '@/registry/examples/values/link-value';

const linkDemoValue: Value = [
  ...linkValue,
  {
    bookmark: 'shortcuts',
    children: [{ text: 'Bookmark target' }],
    level: 3,
    type: 'heading',
  },
  {
    children: [
      { text: 'Click ' },
      {
        children: [{ text: 'jump to #shortcuts' }],
        type: 'link',
        url: '#shortcuts',
      },
      { text: ' or open Cmd/Ctrl+K to pick any heading or bookmark.' },
    ],
    type: 'paragraph',
  },
];

export default function LinkDemo() {
  const editor = useCreateEditor({
    initialValue: linkDemoValue,
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...BookmarkKit, ...LinkKit],
  });

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-[420px]">
        <Toolbar className="border-b p-1" data-slot="fixed-toolbar">
          <LinkToolbarButton />
          <BookmarkToolbarButton />
        </Toolbar>
        <EditorContainer>
          <Editor />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
