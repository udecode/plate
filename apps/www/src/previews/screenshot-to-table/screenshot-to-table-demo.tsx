'use client';

import { RotateCcwIcon } from 'lucide-react';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import {
  ScreenshotAddPhotoButton,
  ScreenshotCsvPopover,
  ScreenshotDropSurface,
  ScreenshotSampleDock,
  ScreenshotToTableKit,
  ScreenshotToTableProvider,
  ScreenshotVisionPopover,
} from '@/previews/screenshot-to-table/screenshot-to-table';
import { createScreenshotToTableInitialValue } from '@/previews/screenshot-to-table/screenshot-to-table-engine';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import { LedgerTableKit } from '@/registry/components/editor/records';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';

const SHEET_CLASS =
  'mx-auto max-w-3xl px-4 pt-3 pb-28 text-[15px] leading-[1.55] sm:px-10 sm:pt-6 [&_figure]:py-0 [&_h2]:mb-1 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:tracking-tight sm:[&_h2]:text-2xl [&_h3]:mt-2.5 [&_h3]:mb-0.5 [&_h3]:text-base [&_h3]:font-semibold [&_p]:mb-1.5 [&_table]:text-sm [&_td]:py-1 [&_td_p]:m-0 [&_th]:py-1 [&_th_p]:m-0';

export default function ScreenshotToTableDemo() {
  const [resetKey, setResetKey] = React.useState(0);

  return (
    <ScreenshotToTableEditor
      key={resetKey}
      onReset={() => setResetKey((current) => current + 1)}
    />
  );
}

function ScreenshotToTableEditor({ onReset }: { onReset: () => void }) {
  const editor = useCreateEditor({
    initialValue: createScreenshotToTableInitialValue(),
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...LedgerTableKit,
      ...ScreenshotToTableKit,
    ],
  });

  return (
    <div
      className="flex h-full flex-col bg-background"
      data-slot="screenshot-to-table-demo"
    >
      <EditorRoot editor={editor}>
        <ScreenshotToTableProvider>
          <FixedToolbar className="h-11 justify-start gap-1 rounded-none border-b px-2 sm:px-3">
            <ToolbarGroup>
              <UndoToolbarButton aria-label="Undo" />
              <RedoToolbarButton aria-label="Redo" />
            </ToolbarGroup>

            <div className="ms-auto flex items-center gap-1">
              <ScreenshotAddPhotoButton />
              <ScreenshotCsvPopover />
              <ScreenshotVisionPopover />
              <ToolbarButton
                aria-label="Reset page"
                onClick={onReset}
                tooltip="Reset page"
              >
                <RotateCcwIcon />
              </ToolbarButton>
            </div>
          </FixedToolbar>

          <ScreenshotDropSurface>
            <EditorFrame className="h-full">
              <EditorContainer className="bg-background">
                <Editor
                  aria-label="Offsite expense log"
                  className={SHEET_CLASS}
                  variant="none"
                />
              </EditorContainer>
            </EditorFrame>
            <ScreenshotSampleDock />
          </ScreenshotDropSurface>
        </ScreenshotToTableProvider>
      </EditorRoot>
    </div>
  );
}
