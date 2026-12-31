'use client';

import { ParagraphPlugin } from 'platejs';
import { PointerPlugin } from 'platejs/dnd';
import { androidKeys, lineKeys } from 'platejs/dom';
import { HistoryPlugin } from 'platejs/history';
import { EditorRoot, PlateView, useCreateEditor } from 'platejs/react';

export default function PlainTextExample() {
  const editor = useCreateEditor({
    initialValue: [
      {
        children: [
          { text: 'This is editable plain text, just like a <textarea>!' },
        ],
        type: 'paragraph',
      },
    ],
    plugins: [
      ParagraphPlugin,
      HistoryPlugin,
      PointerPlugin,
      androidKeys,
      lineKeys,
    ],
  });

  return (
    <EditorRoot editor={editor}>
      <PlateView placeholder="Enter some plain text..." />
    </EditorRoot>
  );
}
