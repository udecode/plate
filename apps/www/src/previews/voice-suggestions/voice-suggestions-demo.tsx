'use client';

import { RotateCcwIcon } from 'lucide-react';
import type { EditorDocumentValue } from 'platejs';
import { createEditor } from 'platejs/react';
import { createWorkspace, type DocId, parseDocId } from 'platejs/workspace';
import * as React from 'react';

import { VoiceVaultWorkspace } from '@/previews/voice-suggestions/voice-suggestions';
import type {
  VoiceCrossDocTake,
  VoiceDemoTake,
  VoiceVaultFile,
} from '@/previews/voice-suggestions/voice-suggestions-engine';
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

const DEMO_USERS: Readonly<Record<string, UserProfile>> = {
  alice: { id: 'alice', name: 'Alice' },
};

const PLUGINS = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...BoardKit,
  ...SuggestionKit,
  ...DiscussionKit,
];

const createVaultEditor = (
  initialValue?: NonNullable<Parameters<typeof createEditor>[0]>['initialValue']
) => createEditor({ initialValue, plugins: PLUGINS, userId: 'alice' });

const LAUNCH_SPEC = parseDocId('launch-spec') as DocId;
const Q4_PRICING = parseDocId('q4-pricing') as DocId;

const VAULT_FILES: readonly VoiceVaultFile[] = [
  { id: LAUNCH_SPEC, name: 'launch-spec.md' },
  { id: Q4_PRICING, name: 'q4-pricing.md' },
];

const paragraph = (id: string, text: string) => ({
  children: [{ text }],
  id,
  type: 'paragraph',
});

const heading = (id: string, text: string) => ({
  children: [{ text }],
  id,
  level: 2,
  type: 'heading',
});

const note = (shapeId: string, text: string, fill: string, x: number) => ({
  children: [{ children: [{ text }], type: 'paragraph' }],
  fill,
  place: { frame: 'frame-launch', frameOrigin: { x: 16, y: 20 }, x, y: 32 },
  shapeId,
  size: { height: 76, width: 162 },
  type: 'boardNote',
});

const LAUNCH_SPEC_VALUE: EditorDocumentValue = {
  children: [
    heading('voice-h1', 'Q2 Launch Brief'),
    paragraph(
      'voice-p1',
      'We plan to ship the onboarding flow next month with a completely manual setup wizard for every new team.'
    ),
    paragraph(
      'launch-sla',
      'Every Business team gets guided onboarding within 48 hours, backed by a 99.9% uptime SLA and a named success manager.'
    ),
    {
      childRoots: { shapes: 'board:voice-launch' },
      children: [{ text: '' }],
      height: 196,
      id: 'voice-board',
      type: 'board',
    },
    paragraph(
      'voice-p2',
      'Pricing moves to the Q4 model in q4-pricing.md, with annual billing surfaced on the first screen for Pro and Business teams.'
    ),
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
        ...note('note-onboarding', 'Manual setup wizard', 'yellow', 16),
        zIndex: 'a1',
      },
      {
        ...note('note-pricing', 'Hide annual pricing', 'blue', 192),
        zIndex: 'a2',
      },
    ],
  },
};

const Q4_PRICING_VALUE: EditorDocumentValue = {
  children: [
    heading('pricing-h1', 'Q4 Pricing Model'),
    paragraph(
      'pricing-tiers',
      'Pro is $12 per editor per month and Business is $24 per editor per month, with unlimited documents on both tiers.'
    ),
    paragraph(
      'pricing-annual',
      'Annual billing applies a 20% annual discount to both tiers, and teams can switch plans at renewal without losing history.'
    ),
    paragraph(
      'pricing-seats',
      'Business adds SSO, audit logs, and priority support. Seat changes prorate to the day.'
    ),
  ],
};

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
      preview: 'We plan to ship the onboarding flow next month...',
    },
    transcript: 'Cut completely manual and change next month to this Friday.',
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

const CROSS_DOC_TAKE: VoiceCrossDocTake = {
  durationMs: 4600,
  id: 'cross-doc-sla-discount',
  label: 'Cross-doc: SLA & discount',
  transcript:
    'Tighten the SLA in launch-spec to 99.95% and flag the 20% annual discount in q4-pricing.',
};

const createVault = () => {
  const workspace = createWorkspace({
    createEditor: ({ initialValue }) => createVaultEditor(initialValue),
  });

  workspace.create({ id: LAUNCH_SPEC, initialValue: LAUNCH_SPEC_VALUE });
  workspace.create({ id: Q4_PRICING, initialValue: Q4_PRICING_VALUE });

  return workspace;
};

export default function VoiceSuggestionsDemo() {
  const [workspace, setWorkspace] = React.useState(createVault);
  const [round, setRound] = React.useState(0);

  const reset = () => {
    workspace.destroy();
    setWorkspace(createVault());
    setRound(round + 1);
  };

  return (
    <div
      className="flex h-full flex-col bg-background"
      data-slot="voice-suggestions-demo"
    >
      <UserDirectoryProvider initialUsers={DEMO_USERS}>
        <VoiceVaultWorkspace
          createEditor={createVaultEditor}
          crossDocTake={CROSS_DOC_TAKE}
          demoTakes={DEMO_VOICE_TAKES}
          files={VAULT_FILES}
          key={round}
          toolbar={
            <FixedToolbar
              aria-label="Vault toolbar"
              className="w-auto gap-0.5 rounded-none border-b-0 bg-transparent p-0"
            >
              <ToolbarGroup>
                <UndoToolbarButton aria-label="Undo" />
                <RedoToolbarButton aria-label="Redo" />
              </ToolbarGroup>
              <ModeToolbarButton />
              <ToolbarButton
                aria-label="Reset vault"
                onClick={reset}
                tooltip="Reset vault"
              >
                <RotateCcwIcon className="size-3.5" />
              </ToolbarButton>
            </FixedToolbar>
          }
          workspace={workspace}
        >
          <SuggestionReviewBar />
          <EditorFrame className="min-h-0 min-w-0 flex-1">
            <EditorContainer className="bg-background">
              <Editor
                aria-label="Voice vault document"
                className="mx-auto max-w-2xl px-5 pt-4 pb-24 text-[17px] leading-[1.65] sm:px-10 sm:pt-8 sm:leading-[1.8] [&_[data-board-note-paper]_*]:text-base [&_h2]:mb-2 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_p]:mb-3"
                variant="none"
              />
            </EditorContainer>
          </EditorFrame>
        </VoiceVaultWorkspace>
      </UserDirectoryProvider>
    </div>
  );
}
