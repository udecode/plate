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

import { indentValue as indentValueCn } from './values/cn/indent-value';
import { indentValue } from './values/indent-value';

const subclauseStart = { offset: 0, path: [5, 0] };

export default function IndentDemo() {
  const initialValue = useLocale() === 'cn' ? indentValueCn : indentValue;
  const editor = useCreateEditor({
    initialSelection: { anchor: subclauseStart, focus: subclauseStart },
    initialValue,
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...IndentKit],
  });

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-[540px]">
        <Toolbar
          className="border-b px-3 py-1 sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))]"
          data-editor-keep-selection-visible=""
          data-slot="fixed-toolbar"
        >
          <div className="-ms-2 flex items-center gap-0.5">
            <OutdentToolbarButton />
            <IndentToolbarButton />
          </div>
        </Toolbar>
        <EditorContainer>
          <Editor />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
