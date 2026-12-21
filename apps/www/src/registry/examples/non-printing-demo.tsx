'use client';

import { HistoryPlugin } from 'platejs';
import { NonPrintingPlugin, useNonPrinting } from 'platejs/non-printing/react';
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
    children: [{ text: 'Saltmarsh Loop' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'A flat 10\u00A0km walk along the sea wall, out past the oyster beds and home through the village. Allow three hours and set off  at low water, because the causeway floods on every spring tide.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'Start\tQuay Street car park, Harrow Quay\nTrain\tHourly from Easton, 12\u00A0min on foot\nFood\tThe Lugger, kitchen closes at 14:30',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: 'Along the wall' }],
    level: 3,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Leave the car park by the slipway and climb the steps beside the lifeboat station. The path follows the top of the wall for 4\u00A0km with open water on your left. Keep dogs on a lead from March to July, when redshank nest in the grass below.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: '' }],
    type: 'paragraph',
  },
  {
    children: [{ text: 'Birds on the creek' }],
    level: 3,
    pageBreakBefore: true,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Stop at the second sluice an hour after low water. Curlew and oystercatcher feed along the near bank, and brent geese arrive from October. The hide seats six and is never locked.',
      },
    ],
    type: 'paragraph',
  },
  {
    breakType: 'continuous',
    children: [{ text: '' }],
    type: 'sectionBreak',
  },
  {
    children: [
      {
        text: 'Printed by Rowe & Daughters, Harrow Quay\nText 120\u00A0gsm uncoated, folded to 148\u00A0mm wide\nThird edition, 2,000 copies',
      },
    ],
    type: 'paragraph',
  },
];

function ProofingStatus() {
  const { enabled } = useNonPrinting();

  return (
    <output className="block truncate text-xs text-muted-foreground">
      {enabled
        ? 'Formatting marks visible · Zero layout shift'
        : 'Formatting marks hidden · Click ¶ or press ⌘⇧P'}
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
      NonPrintingPlugin.configure({ initialState: { defaultEnabled: true } }),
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
            aria-label="Trail leaflet proof"
            className="mx-auto max-w-3xl px-6 pt-8 pb-72 text-base sm:px-12"
            variant="none"
          />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
