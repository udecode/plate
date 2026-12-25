'use client';

import { PointerPlugin } from 'platejs/dnd';
import { history } from 'platejs/history';
import { HtmlPlugin } from 'platejs/html';
import { PlateView, EditorRoot, useCreateEditor } from 'platejs/react';

const DragEditor = ({ label, text }: { label: string; text: string }) => {
  const editor = useCreateEditor({
    plugins: [HtmlPlugin, history(), PointerPlugin],
    initialValue: [
      {
        type: 'paragraph',
        children: [{ text }],
      },
    ],
  });

  return (
    <EditorRoot editor={editor}>
      <PlateView
        aria-label={label}
        className="min-h-20 rounded border p-3 outline-none"
      />
    </EditorRoot>
  );
};

const CrossEditorDragExample = () => (
  <div className="grid gap-4">
    <DragEditor label="Drag source editor" text="Alpha Bravo" />
    <DragEditor label="Drag target editor" text="Charlie" />
    <DragEditor label="Drag bystander editor" text="Echo" />
  </div>
);

export default CrossEditorDragExample;
