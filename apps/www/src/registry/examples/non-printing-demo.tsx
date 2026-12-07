'use client';

import { HistoryPlugin } from 'platejs';
import { useNonPrinting } from 'platejs/non-printing/react';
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

function ProofingStatus() {
  const { enabled } = useNonPrinting();

  return (
    <output className="block truncate text-xs text-muted-foreground">
      {enabled
        ? 'Showing spaces, tabs, and breaks · Zero layout shift'
        : 'Marks hidden · Click ¶ or press ⌘⇧P'}
    </output>
  );
}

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
      <EditorFrame className="h-full min-h-[560px] bg-background">
        <Toolbar className="h-12 shrink-0 gap-3 border-b px-3 sm:px-4">
          <div className="min-w-0 flex-1 leading-tight">
            <h1 className="truncate text-sm font-semibold">Print Proofing</h1>
            <ProofingStatus />
          </div>
          <span className="hidden text-sm text-muted-foreground sm:inline">
            Formatting marks
          </span>
          <kbd className="hidden rounded border bg-background px-1.5 font-sans text-[11px] leading-5 text-muted-foreground md:inline">
            ⌘⇧P
          </kbd>
          <NonPrintingToolbarButton className="extend-touch-target" />
        </Toolbar>
        <EditorContainer>
          <Editor
            aria-label="Print proofing notes"
            className="mx-auto max-w-3xl px-6 pt-8 pb-72 text-base sm:px-12"
            variant="none"
          />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
