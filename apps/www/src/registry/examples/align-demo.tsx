'use client';

import { EditorRoot, useCreateEditor } from 'platejs/react';

import { useLocale } from '@/hooks/useLocale';
import { AlignKit } from '@/registry/components/editor/align';
import { AlignToolbarButton } from '@/registry/components/editor/align-toolbar-button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { Toolbar } from '@/registry/components/editor/toolbar';
import { alignValue } from '@/registry/examples/values/align-value';
import { alignValue as alignValueCn } from '@/registry/examples/values/cn/align-value';

export default function AlignDemo() {
  const initialValue = useLocale() === 'cn' ? alignValueCn : alignValue;
  const editor = useCreateEditor({
    initialValue,
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...AlignKit],
  });

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-[420px]">
        <Toolbar className="border-b p-1" data-slot="fixed-toolbar">
          <AlignToolbarButton />
        </Toolbar>
        <EditorContainer>
          <Editor />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
