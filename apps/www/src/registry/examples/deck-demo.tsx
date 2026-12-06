'use client';

import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { BoardImageKit, BoardKit } from '@/registry/components/editor/board';
import { DeckDesignPlugin } from '@/registry/components/editor/deck-design';
import { DEFAULT_DECK_PRESENTATION } from '@/registry/components/editor/deck-presenter';
import { DeckToolbarButton } from '@/registry/components/editor/deck-toolbar-button';
import { DeckWorkbench } from '@/registry/components/editor/deck-workbench';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import { InkKit } from '@/registry/components/editor/ink';
import { LiveBlockKit } from '@/registry/components/editor/live-block';
import { BaseLiveBlockKit } from '@/registry/components/editor/live-block-static';
import { EditorKit } from '@/registry/components/editor/plugins';
import { createBrowserUploadKit } from '@/registry/components/editor/upload/browser';
import { aiUser } from '@/registry/components/editor/use-chat';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

const DECK_DEMO_USERS = {
  local: { id: 'local', name: 'You' },
  [aiUser.id]: aiUser,
};

const DECK_DEMO_PRESENTATION = [
  ...DEFAULT_DECK_PRESENTATION,
  ...BaseLiveBlockKit,
];

const p = (text: string) => ({ children: [{ text }], type: 'paragraph' });
const h = (level: 1 | 2 | 3, text: string) => ({
  children: [{ text }],
  level,
  type: 'heading',
});
const notes = (summary: string, body: string) => ({
  children: [{ children: [{ text: summary }], type: 'summary' }, p(body)],
  type: 'details',
});

const deckDemoValue = {
  children: [
    h(1, 'Plate Deck: One Document, Live Slides [90s]'),
    p(
      'Present structured documents, live KPI blocks, and whiteboard frames with zero proprietary slide schema.'
    ),
    notes(
      'Speaker notes',
      'Press S for notes and per-slide timer, T to cycle themes, L for laser pointer, W for whiteout, and ? for shortcuts.'
    ),
    h(2, 'Live KPI Visual Slide'),
    {
      children: [{ text: '' }],
      id: 'live-deck-demo-kpis',
      spec: {
        elements: {
          c1: { children: ['m1'], props: {}, type: 'Card' },
          c2: { children: ['m2'], props: {}, type: 'Card' },
          c3: { children: ['m3'], props: {}, type: 'Card' },
          m1: {
            props: {
              caption: 'Zero drift',
              label: 'Sync latency',
              value: '0 ms',
            },
            type: 'Metric',
          },
          m2: {
            props: { caption: 'MIT + Pro', label: 'Shared themes', value: '4' },
            type: 'Metric',
          },
          m3: {
            props: { caption: 'HTML, PDF, PPTX', label: 'Exports', value: '3' },
            type: 'Metric',
          },
          root: {
            children: ['c1', 'c2', 'c3'],
            props: { columns: 3, gap: 'md' },
            type: 'Grid',
          },
        },
        root: 'root',
        title: 'Live KPI Visual Slide',
      },
      stateMode: 'document',
      stateVersion: 1,
      title: 'Live KPI Visual Slide',
      type: 'liveBlock',
    },
    h(2, 'Two-Column Architecture'),
    {
      children: [
        {
          children: [
            h(3, 'Document flow'),
            p(
              'Split on headings and dividers while keeping columns, code, and tables live.'
            ),
          ],
          type: 'column',
          width: 1,
        },
        {
          children: [
            h(3, 'Audience safety'),
            p(
              'Speaker notes, draft slides, and off-frame board scratchpads stay private.'
            ),
          ],
          type: 'column',
          width: 1,
        },
      ],
      type: 'columnGroup',
    },
    {
      childRoots: { shapes: 'board:deck-demo' },
      children: [{ text: '' }],
      height: 440,
      type: 'board',
    },
    notes('Notes: System Topology', 'Point out the live projection arrow.'),
    h(2, '[draft] Internal Q4 Pricing Notes'),
    p(
      'This draft slide is omitted automatically from audience presentation mode.'
    ),
    h(2, 'One Document. Every Surface.'),
    p(
      'Edit inline on the slide stage, shuffle persisted CRDT themes, pin spatial comments, and present with speaker notes from one canonical Plate tree.'
    ),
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
        children: [p('Plate Document AST')],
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
        children: [p('Live 16:9 Stage & PDF')],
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
        children: [p('projectDeck')],
        end: { anchor: [0, 0.5], shape: 'deck-note-stage', x: 399, y: 140 },
        shapeId: 'deck-arrow-1',
        start: { anchor: [1, 0.5], shape: 'deck-note-ast', x: 233, y: 140 },
        type: 'boardArrow',
        zIndex: 'a3',
      },
      {
        children: [p('Speaker notes: Zero-schema projection arrow.')],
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
        children: [p('Off-frame scratchpad: internal budget $42k')],
        fill: 'red',
        place: { x: 24, y: 392 },
        shapeId: 'deck-off-frame-scratchpad',
        size: { height: 90, width: 320 },
        type: 'boardNote',
        zIndex: 'a5',
      },
    ],
  },
};

export default function DeckDemo() {
  const [browserUploads] = React.useState(createBrowserUploadKit);

  const editor = useCreateEditor({
    initialValue: deckDemoValue,
    plugins: [
      ...EditorKit,
      ...browserUploads.plugins,
      ...BoardKit,
      ...BoardImageKit,
      ...LiveBlockKit,
      ...InkKit,
      DeckDesignPlugin,
      ...DiscussionKit,
    ],
  });

  React.useEffect(() => browserUploads.dispose, [browserUploads]);

  return (
    <UserDirectoryProvider initialUsers={DECK_DEMO_USERS}>
      <EditorRoot editor={editor}>
        <DeckWorkbench
          channelId="deck-demo"
          className="h-full min-h-[520px]"
          defaultView="slides"
          presentation={DECK_DEMO_PRESENTATION}
        >
          <EditorFrame className="h-full border-0">
            <FixedToolbar className="justify-between">
              <span className="text-xs font-medium text-muted-foreground">
                Canonical document source
              </span>
              <DeckToolbarButton
                channelId="deck-demo"
                presentation={DECK_DEMO_PRESENTATION}
              />
            </FixedToolbar>
            <EditorContainer>
              <Editor />
            </EditorContainer>
          </EditorFrame>
        </DeckWorkbench>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}
