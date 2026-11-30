'use client';

import { EditorRoot, useCreateEditor } from 'platejs/react';

import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { ExcalidrawKit } from '@/registry/components/editor/excalidraw';
import { EditorKit } from '@/registry/components/editor/plugins';
import { excalidrawValue } from '@/registry/examples/values/excalidraw-value';

export default function ExcalidrawDemo() {
  const editor = useCreateEditor({
    plugins: [...EditorKit, ...ExcalidrawKit],
    initialValue: excalidrawValue,
  });

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-[720px]">
        <EditorContainer>
          <Editor variant="fullWidth" />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
