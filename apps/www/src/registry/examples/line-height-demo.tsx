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
import { LineHeightKit } from '@/registry/components/editor/line-height';
import { LineHeightToolbarButton } from '@/registry/components/editor/line-height-toolbar-button';
import { Toolbar } from '@/registry/components/editor/toolbar';
import { lineHeightValue as lineHeightValueCn } from '@/registry/examples/values/cn/line-height-value';
import { lineHeightValue } from '@/registry/examples/values/line-height-value';

export default function LineHeightDemo() {
  const initialValue =
    useLocale() === 'cn' ? lineHeightValueCn : lineHeightValue;
  const editor = useCreateEditor({
    initialValue,
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...LineHeightKit],
  });

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-[420px]">
        <Toolbar className="border-b p-1" data-slot="fixed-toolbar">
          <LineHeightToolbarButton />
        </Toolbar>
        <EditorContainer>
          <Editor />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
