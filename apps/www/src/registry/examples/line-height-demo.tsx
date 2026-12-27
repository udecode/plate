'use client';

import { nodeText } from 'platejs';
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

import { lineHeightValue as lineHeightValueCn } from './values/cn/line-height-value';
import { lineHeightValue } from './values/line-height-value';

export default function LineHeightDemo() {
  const initialValue =
    useLocale() === 'cn' ? lineHeightValueCn : lineHeightValue;
  const editor = useCreateEditor({
    initialSelection: {
      anchor: { offset: 0, path: [5, 0] },
      focus: {
        offset: nodeText(initialValue[5]).search(/[.。]/u) + 1,
        path: [5, 0],
      },
    },
    initialValue,
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...LineHeightKit],
  });

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-[540px]">
        <Toolbar
          className="border-b px-3 py-1 sm:ps-[max(clamp(24px,12.5%,64px),calc(50%-350px))] sm:pe-[max(clamp(52px,12.5%,64px),calc(50%-350px))]"
          data-editor-keep-selection-visible=""
          data-slot="fixed-toolbar"
        >
          <div className="-ms-2 flex items-center">
            <LineHeightToolbarButton showLabel />
          </div>
        </Toolbar>
        <EditorContainer>
          <Editor />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
