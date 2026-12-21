'use client';

import { EditorRoot, useCreateEditor } from 'platejs/react';

import { useLocale } from '@/hooks/useLocale';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { CalloutKit } from '@/registry/components/editor/callout';
import { ColumnKit } from '@/registry/components/editor/column';
import { DndKit } from '@/registry/components/editor/dnd';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { ListKit } from '@/registry/components/editor/list';

import { columnValue as columnValueCn } from './values/cn/column-value';
import { columnValue } from './values/column-value';

export default function ColumnDemo() {
  const initialValue = useLocale() === 'cn' ? columnValueCn : columnValue;
  const editor = useCreateEditor({
    initialValue,
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...ListKit,
      ...CalloutKit,
      ...ColumnKit,
      ...DndKit,
    ],
  });

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-[720px]">
        <EditorContainer>
          <Editor />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
