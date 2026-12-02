'use client';

import { Play } from 'lucide-react';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BoardImageKit, BoardKit } from '@/registry/components/editor/board';
import { DeckPresenter } from '@/registry/components/editor/deck-presenter';
import { DeckToolbarButton } from '@/registry/components/editor/deck-toolbar-button';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FindKit } from '@/registry/components/editor/find';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import { EditorKit } from '@/registry/components/editor/plugins';
import { createBrowserUploadKit } from '@/registry/components/editor/upload/browser';
import { aiUser } from '@/registry/components/editor/use-chat';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

const DECK_DEMO_USERS = {
  local: { id: 'local', name: 'You' },
  [aiUser.id]: aiUser,
};

const paragraph = (text: string) => ({
  children: [{ text }],
  type: 'paragraph',
});

const deckDemoValue = {
  children: [
    {
      children: [{ text: 'Plate Deck: One Document, Live Slides' }],
      level: 1,
      type: 'heading',
    },
    paragraph(
      'Present any structured Plate document or whiteboard frames directly with zero proprietary slide schema.'
    ),
    {
      children: [
        { children: [{ text: 'Speaker notes' }], type: 'summary' },
        paragraph(
          'Welcome everyone. Press S to toggle speaker notes, O for slide overview, and B for blackout.'
        ),
      ],
      type: 'details',
    },
    {
      children: [{ text: 'Two-Column Architecture' }],
      level: 2,
      type: 'heading',
    },
    {
      children: [
        {
          children: [
            {
              children: [{ text: 'Document flow' }],
              level: 3,
              type: 'heading',
            },
            paragraph(
              'Split cleanly on headings and horizontal rules while preserving columns, code blocks, and tables.'
            ),
          ],
          type: 'column',
          width: 1,
        },
        {
          children: [
            {
              children: [{ text: 'Audience safety' }],
              level: 3,
              type: 'heading',
            },
            paragraph(
              'Speaker notes, hidden draft slides, and off-frame board scratchpad are stripped from the slide AST.'
            ),
          ],
          type: 'column',
          width: 1,
        },
      ],
      type: 'columnGroup',
    },
    {
      children: [
        { children: [{ text: 'Speaker notes' }], type: 'summary' },
        paragraph(
          'Highlight that speaker notes are physically removed from the audience slide AST rather than hidden with CSS.'
        ),
      ],
      type: 'details',
    },
    {
      children: [{ text: '[draft] Internal Q4 Pricing Notes' }],
      level: 2,
      type: 'heading',
    },
    paragraph(
      'This draft slide is omitted automatically from audience presentation mode.'
    ),
    {
      children: [{ text: 'Live Whiteboard Frames' }],
      level: 2,
      type: 'heading',
    },
    paragraph(
      'The board below contains two frames that project into standalone slides, plus an off-frame scratchpad note that stays hidden.'
    ),
    {
      childRoots: { shapes: 'board:deck-demo' },
      children: [{ text: '' }],
      height: 460,
      type: 'board',
    },
    {
      children: [
        { children: [{ text: 'Notes: Launch Plan' }], type: 'summary' },
        paragraph(
          'Walk through the three milestones inside Frame 2 and explain how off-frame scratchpad notes stay private.'
        ),
      ],
      type: 'details',
    },
  ],
  roots: {
    'board:deck-demo': [
      {
        children: [{ text: '' }],
        name: 'System Topology',
        place: { origin: { x: 24, y: 36 }, x: 24, y: 36 },
        shapeId: 'deck-frame-1',
        size: { height: 340, width: 600 },
        type: 'boardFrame',
        zIndex: 'a0',
      },
      {
        children: [paragraph('Plate Document AST')],
        fill: 'blue',
        place: {
          frame: 'deck-frame-1',
          frameOrigin: { x: 24, y: 36 },
          x: 24,
          y: 44,
        },
        shapeId: 'deck-note-ast',
        size: { height: 120, width: 185 },
        type: 'boardNote',
        zIndex: 'a1',
      },
      {
        children: [paragraph('Live 16:9 Stage & PDF')],
        fill: 'green',
        place: {
          frame: 'deck-frame-1',
          frameOrigin: { x: 24, y: 36 },
          x: 375,
          y: 44,
        },
        shapeId: 'deck-note-stage',
        size: { height: 120, width: 200 },
        type: 'boardNote',
        zIndex: 'a2',
      },
      {
        children: [paragraph('projectDeck')],
        end: { anchor: [0, 0.5], shape: 'deck-note-stage', x: 399, y: 140 },
        shapeId: 'deck-arrow-1',
        start: { anchor: [1, 0.5], shape: 'deck-note-ast', x: 233, y: 140 },
        type: 'boardArrow',
        zIndex: 'a3',
      },
      {
        children: [
          paragraph(
            'Speaker notes: Point out the zero-schema projection arrow from AST to stage.'
          ),
        ],
        fill: 'yellow',
        place: {
          frame: 'deck-frame-1',
          frameOrigin: { x: 24, y: 36 },
          x: 24,
          y: 196,
        },
        shapeId: 'deck-note-private',
        size: { height: 110, width: 220 },
        type: 'boardNote',
        zIndex: 'a4',
      },
      {
        children: [{ text: '' }],
        name: 'Launch Plan',
        place: { origin: { x: 660, y: 36 }, x: 660, y: 36 },
        shapeId: 'deck-frame-2',
        size: { height: 340, width: 460 },
        type: 'boardFrame',
        zIndex: 'a5',
      },
      {
        children: [paragraph('1. Present live from any doc')],
        fill: 'violet',
        place: {
          frame: 'deck-frame-2',
          frameOrigin: { x: 660, y: 36 },
          x: 32,
          y: 48,
        },
        shapeId: 'deck-note-m1',
        size: { height: 100, width: 390 },
        type: 'boardNote',
        zIndex: 'a6',
      },
      {
        children: [paragraph('2. Export standalone HTML & 16:9 PDF')],
        fill: 'orange',
        place: {
          frame: 'deck-frame-2',
          frameOrigin: { x: 660, y: 36 },
          x: 32,
          y: 176,
        },
        shapeId: 'deck-note-m2',
        size: { height: 100, width: 390 },
        type: 'boardNote',
        zIndex: 'a7',
      },
      {
        children: [
          paragraph('Off-frame scratchpad: internal budget $42k, do not show'),
        ],
        fill: 'red',
        place: { x: 24, y: 400 },
        shapeId: 'deck-off-frame-scratchpad',
        size: { height: 90, width: 320 },
        type: 'boardNote',
        zIndex: 'a8',
      },
    ],
  },
};

export default function DeckDemo() {
  const [browserUploads] = React.useState(createBrowserUploadKit);
  const [presentOpen, setPresentOpen] = React.useState(false);

  const editor = useCreateEditor({
    initialValue: deckDemoValue,
    plugins: [
      ...EditorKit,
      ...browserUploads.plugins,
      ...BoardKit,
      ...BoardImageKit,
      ...DiscussionKit,
      ...FindKit,
    ],
  });

  React.useEffect(() => browserUploads.dispose, [browserUploads]);

  return (
    <UserDirectoryProvider initialUsers={DECK_DEMO_USERS}>
      <EditorRoot editor={editor}>
        <EditorFrame className="h-[720px]">
          <FixedToolbar className="justify-between px-3">
            <div className="flex items-center gap-1">
              <DeckToolbarButton channelId="deck-demo" />
            </div>
            <Button
              onClick={() => setPresentOpen(true)}
              size="sm"
              type="button"
            >
              <Play className="mr-1.5 size-4" />
              Present
            </Button>
          </FixedToolbar>
          <EditorContainer>
            <Editor />
          </EditorContainer>
        </EditorFrame>

        <DeckPresenter
          channelId="deck-demo"
          editor={editor}
          onOpenChange={setPresentOpen}
          open={presentOpen}
        />
      </EditorRoot>
    </UserDirectoryProvider>
  );
}
