'use client';

import { ParagraphPlugin } from 'platejs';
import { androidKeys, lineKeys } from 'platejs/dom';
import { HistoryPlugin } from 'platejs/history';
import { EditorRoot, PlateView, useCreateEditor } from 'platejs/react';

export default function CustomPlaceholderExample() {
  const editor = useCreateEditor({
    initialValue: [{ children: [{ text: '' }], type: 'paragraph' }],
    plugins: [ParagraphPlugin, HistoryPlugin, androidKeys, lineKeys],
  });

  return (
    <EditorRoot editor={editor}>
      <PlateView placeholder="Type something" />
    </EditorRoot>
  );
}
