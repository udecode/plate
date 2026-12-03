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
import { ModeToolbarButton } from '@/registry/components/editor/mode-toolbar-button';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';
import {
  VoiceLedgerDock,
  VoiceLedgerProvider,
  VoiceLedgerSurface,
  VoiceLedgerTableKit,
} from '@/registry/components/editor/voice-ledger';
import { createVoiceLedgerInitialValue } from '@/registry/components/editor/voice-ledger-engine';

const SHEET_CLASS =
  'mx-auto max-w-3xl px-4 pt-3 pb-52 text-[15px] sm:pb-40 leading-[1.55] sm:px-10 sm:pt-6 [&_h2]:mb-1 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:tracking-tight sm:[&_h2]:text-2xl [&_p]:mb-1.5 [&_table]:text-sm [&_td]:py-1 [&_td_p]:m-0 [&_th]:py-1 [&_th_p]:m-0';

export default function VoiceLedgerDemo() {
  const [resetKey, setResetKey] = React.useState(0);

  return (
    <VoiceLedgerEditor
      key={resetKey}
      onReset={() => setResetKey((current) => current + 1)}
    />
  );
}

function VoiceLedgerEditor({ onReset }: { onReset: () => void }) {
  const editor = useCreateEditor({
    initialValue: createVoiceLedgerInitialValue(),
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...VoiceLedgerTableKit,
      ...SuggestionKit,
    ],
    userId: 'voice',
  });

  return (
    <div
      className="flex h-full flex-col bg-background"
      data-slot="voice-ledger-demo"
    >
      <UserDirectoryProvider
        initialUsers={{ voice: { id: 'voice', name: 'Voice' } }}
      >
        <EditorRoot authored={{ intent: 'propose' }} editor={editor}>
          <VoiceLedgerProvider>
            <FixedToolbar className="h-11 justify-start gap-1 rounded-none border-b px-2 sm:px-3">
              <ToolbarGroup>
                <UndoToolbarButton aria-label="Undo" />
                <RedoToolbarButton aria-label="Redo" />
              </ToolbarGroup>

              <div className="ms-auto flex items-center gap-1">
                <ModeToolbarButton />
                <ToolbarButton
                  aria-label="Reset ledger"
                  onClick={onReset}
                  tooltip="Reset ledger"
                >
                  <RotateCcwIcon />
                </ToolbarButton>
              </div>
            </FixedToolbar>
            <SuggestionReviewBar />

            <VoiceLedgerSurface>
              <EditorFrame className="h-full">
                <EditorContainer className="bg-background">
                  <Editor
                    aria-label="Tokyo offsite expense ledger"
                    className={SHEET_CLASS}
                    variant="none"
                  />
                </EditorContainer>
              </EditorFrame>
              <VoiceLedgerDock />
            </VoiceLedgerSurface>
          </VoiceLedgerProvider>
        </EditorRoot>
      </UserDirectoryProvider>
    </div>
  );
}
