'use client';

import { EditorRoot, useCreateEditor } from 'platejs/react';

import { useLocale } from '@/hooks/useLocale';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { ColumnKit } from '@/registry/components/editor/column';
import { DndKit } from '@/registry/components/editor/dnd';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { columnValue as columnValueCn } from '@/registry/examples/values/cn/column-value';
import { columnValue } from '@/registry/examples/values/column-value';

export default function ColumnDemo() {
  const initialValue = useLocale() === 'cn' ? columnValueCn : columnValue;
  const editor = useCreateEditor({
    initialValue,
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...ColumnKit, ...DndKit],
  });

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-[520px]">
        <EditorContainer>
          <Editor />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
