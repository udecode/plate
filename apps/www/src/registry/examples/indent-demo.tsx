'use client';

import { EditorRoot, useCreateEditor } from 'platejs/react';

import { useLocale } from '@/hooks/useLocale';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { IndentKit } from '@/registry/components/editor/indent';
import {
  IndentToolbarButton,
  OutdentToolbarButton,
} from '@/registry/components/editor/indent-toolbar-button';
import { Toolbar } from '@/registry/components/editor/toolbar';
import { indentValue as indentValueCn } from '@/registry/examples/values/cn/indent-value';
import { indentValue } from '@/registry/examples/values/indent-value';

export default function IndentDemo() {
  const initialValue = useLocale() === 'cn' ? indentValueCn : indentValue;
  const editor = useCreateEditor({
    initialValue,
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...IndentKit],
  });

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-[420px]">
        <Toolbar className="border-b p-1" data-slot="fixed-toolbar">
          <OutdentToolbarButton />
          <IndentToolbarButton />
        </Toolbar>
        <EditorContainer>
          <Editor />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
