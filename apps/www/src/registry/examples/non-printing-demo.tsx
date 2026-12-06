'use client';

import { HistoryPlugin } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';

import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  NonPrintingKit,
  NonPrintingToolbarButton,
} from '@/registry/components/editor/non-printing';
import {
  PageFlowPlugin,
  SectionBreakPlugin,
} from '@/registry/components/editor/page-chrome';
import { Toolbar } from '@/registry/components/editor/toolbar';

const initialValue = [
  {
    children: [{ text: 'Print Proofing Notes' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Keep 10\u00A0km together with a non-breaking space.\nSoft breaks stay inside one paragraph.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: '\tTab-indented callout line with  double spaces.' }],
    type: 'paragraph',
  },
  {
    children: [{ text: '' }],
    type: 'paragraph',
  },
  {
    children: [{ text: 'Section two starts on a fresh page.' }],
    pageBreakBefore: true,
    type: 'paragraph',
  },
  {
    breakType: 'continuous',
    children: [{ text: '' }],
    type: 'sectionBreak',
  },
  {
    children: [{ text: 'Trailing copy after the continuous section break.' }],
    type: 'paragraph',
  },
];

export default function NonPrintingDemo() {
  const editor = useCreateEditor({
    initialValue,
    plugins: [
      HistoryPlugin,
      ...BasicNodesKit,
      PageFlowPlugin,
      SectionBreakPlugin,
      ...NonPrintingKit,
    ],
  });

  return (
    <EditorRoot editor={editor}>
      <EditorFrame className="h-[520px]">
        <Toolbar className="gap-1 border-b px-2 py-1">
          <NonPrintingToolbarButton />
        </Toolbar>
        <EditorContainer>
          <Editor variant="demo" />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
