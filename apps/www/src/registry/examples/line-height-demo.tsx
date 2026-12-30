'use client';

import { isElementNode, type NodeJSON, select } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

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

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

export default function LineHeightDemo() {
  const initialValue =
    useLocale() === 'cn' ? lineHeightValueCn : lineHeightValue;
  const editor = useCreateEditor({
    initialValue,
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...LineHeightKit],
  });

  React.useLayoutEffect(() => {
    const anchor = editor.doc.point([5, 0], 0);
    const focus = editor.doc.point(
      [5, 0],
      nodeText(initialValue[5]).search(/[.。]/u) + 1
    );
    if (!anchor || !focus) return;
    editor.update((tx) => select(tx, { anchor, focus }), { save: false });
  }, [editor, initialValue]);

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
