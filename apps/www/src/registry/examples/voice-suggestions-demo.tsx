'use client';

import { RotateCcwIcon } from 'lucide-react';
import type { EditorDocumentValue } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { BoardKit } from '@/registry/components/editor/board';
import { DiscussionKit } from '@/registry/components/editor/discussion';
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
import {
  UserDirectoryProvider,
  type UserProfile,
} from '@/registry/components/editor/user-directory';
import { VoiceSuggestionsWorkspace } from '@/registry/components/editor/voice-suggestions';
import type { VoiceDemoTake } from '@/registry/components/editor/voice-suggestions-engine';

const DEMO_USERS: Readonly<Record<string, UserProfile>> = {
  alice: { id: 'alice', name: 'Alice' },
};

const createInitialDocument = (): EditorDocumentValue => ({
  children: [
    {
      children: [{ text: 'Q2 Launch Brief' }],
      id: 'voice-h1',
      level: 2,
      type: 'heading',
    },
    {
      children: [
        {
          text: 'We plan to ship the onboarding flow next month with a completely manual setup wizard for every new team.',
        },
      ],
      id: 'voice-p1',
      type: 'paragraph',
    },
    {
      childRoots: { shapes: 'board:voice-launch' },
      children: [{ text: '' }],
      height: 196,
      id: 'voice-board',
      type: 'board',
    },
    {
      children: [
        {
          text: 'The pricing page currently hides annual billing behind three clicks and uses vague copy for Pro teams. Reviewers can speak edits directly onto any block or board frame above.',
        },
      ],
      id: 'voice-p2',
      type: 'paragraph',
    },
  ],
  roots: {
    'board:voice-launch': [
      {
        children: [{ text: '' }],
        name: 'Launch Board',
        place: { origin: { x: 16, y: 20 }, x: 16, y: 20 },
        shapeId: 'frame-launch',
        size: { height: 132, width: 548 },
        type: 'boardFrame',
        zIndex: 'a0',
      },
      {
        children: [
          { children: [{ text: 'Manual setup wizard' }], type: 'paragraph' },
        ],
        fill: 'yellow',
        place: {
          frame: 'frame-launch',
          frameOrigin: { x: 16, y: 20 },
          x: 16,
          y: 32,
        },
        shapeId: 'note-onboarding',
        size: { height: 76, width: 162 },
        type: 'boardNote',
        zIndex: 'a1',
      },
      {
        children: [
          { children: [{ text: 'Hide annual pricing' }], type: 'paragraph' },
        ],
        fill: 'blue',
        place: {
          frame: 'frame-launch',
          frameOrigin: { x: 16, y: 20 },
          x: 192,
          y: 32,
        },
        shapeId: 'note-pricing',
        size: { height: 76, width: 162 },
        type: 'boardNote',
        zIndex: 'a2',
      },
    ],
  },
});

const DEMO_VOICE_TAKES: readonly VoiceDemoTake[] = [
  {
    durationMs: 3800,
    id: 'ship-friday',
    label: 'Cut & ship Friday',
    summary: 'Delete filler and shift launch date on Paragraph 1',
    target: {
      blockId: 'voice-p1',
      kind: 'block',
      label: 'Paragraph 1',
      preview: 'We plan to ship the onboarding flow next month…',
    },
    transcript: 'Cut completely manual and change next month to this Friday.',
  },
  {
    durationMs: 3600,
    id: 'annual-billing',
    label: 'Bold annual billing',
    summary: 'Delete friction copy and bold annual billing on Paragraph 2',
    target: {
      blockId: 'voice-p2',
      kind: 'block',
      label: 'Paragraph 2',
      preview: 'The pricing page currently hides annual billing…',
    },
    transcript: 'Delete behind three clicks and bold annual billing.',
  },
  {
    durationMs: 3400,
    id: 'board-clip-note',
    label: 'Pin note to frame',
    summary: 'Add a proposed sticky note directly inside Launch Board',
    target: {
      boardId: 'voice-board',
      frameId: 'frame-launch',
      kind: 'board-frame',
      label: 'Frame · Launch Board',
      preview: 'Launch Board',
    },
    transcript: 'Add a green note saying Record 30s iPhone clip.',
  },
];

export default function VoiceSuggestionsDemo() {
  const [resetKey, setResetKey] = React.useState(0);

  return (
    <VoiceSuggestionsDemoEditor
      key={resetKey}
      onReset={() => setResetKey((current) => current + 1)}
    />
  );
}

function VoiceSuggestionsDemoEditor({ onReset }: { onReset: () => void }) {
  const editor = useCreateEditor({
    initialValue: createInitialDocument(),
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...BoardKit,
      ...SuggestionKit,
      ...DiscussionKit,
    ],
    userId: 'alice',
  });

  return (
    <div
      className="flex h-full flex-col bg-background"
      data-slot="voice-suggestions-demo"
    >
      <UserDirectoryProvider initialUsers={DEMO_USERS}>
        <EditorRoot authored={{ intent: 'propose' }} editor={editor}>
          <FixedToolbar className="justify-start gap-1 rounded-none border-b px-2 sm:px-3">
            <ToolbarGroup>
              <UndoToolbarButton aria-label="Undo" />
              <RedoToolbarButton aria-label="Redo" />
            </ToolbarGroup>

            <div className="ms-auto flex items-center gap-1">
              <ModeToolbarButton />
              <ToolbarButton
                aria-label="Reset brief"
                className="gap-1 px-2 text-xs"
                onClick={onReset}
                tooltip="Reset brief"
              >
                <RotateCcwIcon className="size-3.5" />
                <span className="hidden sm:inline">Reset</span>
              </ToolbarButton>
            </div>
          </FixedToolbar>

          <VoiceSuggestionsWorkspace demoTakes={DEMO_VOICE_TAKES}>
            <SuggestionReviewBar />
            <EditorFrame className="min-h-0 min-w-0 flex-1">
              <EditorContainer className="bg-background">
                <Editor
                  aria-label="Voice-to-suggestions brief document"
                  className="mx-auto max-w-2xl px-5 pt-3 pb-24 text-[17px] leading-[1.65] sm:px-10 sm:pt-8 sm:leading-[1.8] [&_[data-board-note-paper]_*]:text-base [&_h2]:mb-2 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_p]:mb-3"
                  variant="none"
                />
              </EditorContainer>
            </EditorFrame>
          </VoiceSuggestionsWorkspace>
        </EditorRoot>
      </UserDirectoryProvider>
    </div>
  );
}
