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

import { alignValue } from './values/align-value';
import { alignValue as alignValueCn } from './values/cn/align-value';

export default function AlignDemo() {
  const initialValue = useLocale() === 'cn' ? alignValueCn : alignValue;
  const editor = useCreateEditor({
    initialValue,
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...AlignKit],
  });

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-[480px]">
        <Toolbar
          className="border-b px-3 py-1 sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))]"
          data-editor-keep-selection-visible=""
          data-slot="fixed-toolbar"
        >
          <div className="-ms-2 flex items-center">
            <AlignToolbarButton />
          </div>
        </Toolbar>
        <EditorContainer>
          <Editor />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
