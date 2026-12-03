'use client';

import { RotateCcwIcon } from 'lucide-react';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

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
import {
  ToneMorphDock,
  ToneMorphEnginePopover,
  ToneMorphKit,
  ToneMorphProvider,
} from '@/registry/components/editor/tone-morph';
import { createToneMorphInitialValue } from '@/registry/components/editor/tone-morph-engine';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';

const SHEET_CLASS =
  'mx-auto max-w-2xl px-5 pt-6 pb-44 text-[16px] leading-[1.75] sm:px-12 sm:pt-12 sm:leading-[1.85] [&_h2]:mb-4 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight sm:[&_h2]:mb-6 [&_p]:mb-3.5 sm:[&_p]:mb-5';

export default function ToneMorphDemo() {
  const [resetKey, setResetKey] = React.useState(0);

  return (
    <ToneMorphEditor
      key={resetKey}
      onReset={() => setResetKey((current) => current + 1)}
    />
  );
}

function ToneMorphEditor({ onReset }: { onReset: () => void }) {
  const editor = useCreateEditor({
    initialValue: createToneMorphInitialValue(),
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...ToneMorphKit],
    userId: 'author',
  });

  return (
    <div
      className="flex h-full flex-col bg-background"
      data-slot="tone-morph-demo"
    >
      <EditorRoot editor={editor}>
        <ToneMorphProvider>
          <FixedToolbar className="h-11 justify-start gap-1 rounded-none border-b px-2 sm:px-3">
            <ToolbarGroup>
              <UndoToolbarButton aria-label="Undo" />
              <RedoToolbarButton aria-label="Redo" />
            </ToolbarGroup>

            <div className="ms-auto flex items-center gap-1">
              <ToneMorphEnginePopover />
              <ToolbarButton
                aria-label="Reset draft"
                onClick={onReset}
                tooltip="Reset draft"
              >
                <RotateCcwIcon />
              </ToolbarButton>
            </div>
          </FixedToolbar>

          <div className="relative min-h-0 min-w-0 flex-1">
            <EditorFrame className="h-full">
              <EditorContainer className="bg-background">
                <Editor
                  aria-label="Renewal note"
                  className={SHEET_CLASS}
                  variant="none"
                />
              </EditorContainer>
            </EditorFrame>
            <ToneMorphDock />
          </div>
        </ToneMorphProvider>
      </EditorRoot>
    </div>
  );
}
