'use client';

import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { BoardImageKit, BoardKit } from '@/registry/components/editor/board';
import { DeckDesignPlugin } from '@/registry/components/editor/deck-design';
import { DEFAULT_DECK_PRESENTATION } from '@/registry/components/editor/deck-presenter';
import { DeckWorkbench } from '@/registry/components/editor/deck-workbench';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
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

const bullet = (text: string) => ({
  children: [{ text }],
  indent: 1,
  listType: 'bulleted',
  type: 'paragraph',
});
const metric = (label: string, value: string, caption: string) => ({
  props: { caption, label, value },
  type: 'Metric',
});
const frameNote = (
  shapeId: string,
  text: string,
  fill: string,
  x: number,
  y: number,
  width: number,
  zIndex: string
) => ({
  children: [p(text)],
  fill,
  place: { frame: 'deck-frame-1', frameOrigin: { x: 24, y: 36 }, x, y },
  shapeId,
  size: { height: 110, width },
  type: 'boardNote',
  zIndex,
});

const deckDemoValue = {
  children: [
    h(1, 'Q3 Launch Review: Team Plan'),
    p(
      'Self-serve annual billing launches September 30 with live workspace templates and unified billing controls.'
    ),
    bullet(
      'Launch readiness: billing, onboarding, and support runbooks signed off'
    ),
    bullet('Pricing guardrails: $18 per seat, billed annually, 3-seat minimum'),
    bullet('Rollout cadence: 10% of new teams in week one, everyone by Oct 14'),
    notes(
      'Speaker notes',
      'Open with the ask: approve the September 30 launch. Keep this slide under 90 seconds.'
    ),
    h(2, 'Q3 Launch Metrics'),
    {
      children: [{ text: '' }],
      id: 'live-deck-demo-kpis',
      spec: {
        elements: {
          c1: { children: ['m1'], props: {}, type: 'Card' },
          c2: { children: ['m2'], props: {}, type: 'Card' },
          c3: { children: ['m3'], props: {}, type: 'Card' },
          m1: metric('Annual target', '$18 / seat', 'Billed yearly'),
          m2: metric('Design partners', '42 teams', 'Ready for cutover'),
          m3: metric('Launch date', 'Sep 30', 'Self-serve GA'),
          root: {
            children: ['c1', 'c2', 'c3'],
            props: { columns: 3, gap: 'md' },
            type: 'Grid',
          },
        },
        root: 'root',
        title: 'Q3 Launch Metrics',
      },
      stateMode: 'document',
      stateVersion: 1,
      title: 'Q3 Launch Metrics',
      type: 'liveBlock',
    },
    h(2, 'Rollout Plan'),
    {
      children: [
        {
          children: [
            h(3, 'Self-serve launch'),
            p(
              'Annual billing, workspace templates, and in-app upgrades go live for every new team.'
            ),
          ],
          type: 'column',
          width: 1,
        },
        {
          children: [
            h(3, 'Enterprise guardrails'),
            p(
              'Invoice billing, seat caps, and SSO stay behind sales review until Q4.'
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
    notes(
      'Notes: Rollout Pipeline',
      'Walk left to right: the beta cohort graduates at the September 30 gate.'
    ),
    h(2, '[draft] Internal Q4 Pricing Notes'),
    p('Test a $22 seat price for teams above 50 seats before Q4 planning.'),
    h(2, 'Decisions for Sign-Off'),
    bullet('Approve September 30 as the self-serve launch date'),
    bullet('Lock launch pricing at $18 per seat, billed annually'),
    bullet('Name one owner for the October 14 full rollout'),
  ],
  roots: {
    'board:deck-demo': [
      {
        children: [{ text: '' }],
        name: 'Rollout Pipeline',
        place: { origin: { x: 24, y: 36 }, x: 24, y: 36 },
        shapeId: 'deck-frame-1',
        size: { height: 340, width: 600 },
        type: 'boardFrame',
        zIndex: 'a0',
      },
      frameNote('deck-note-beta', 'Beta Cohort', 'blue', 24, 44, 185, 'a1'),
      frameNote('deck-note-ga', 'Self-Serve GA', 'green', 375, 44, 200, 'a2'),
      {
        children: [p('Sep 30 gate')],
        end: { anchor: [0, 0.5], shape: 'deck-note-ga', x: 399, y: 135 },
        shapeId: 'deck-arrow-1',
        start: { anchor: [1, 0.5], shape: 'deck-note-beta', x: 233, y: 135 },
        type: 'boardArrow',
        zIndex: 'a3',
      },
      frameNote(
        'deck-note-private',
        'Speaker notes: Highlight 42 design partners ready for billing cutover.',
        'yellow',
        24,
        196,
        240,
        'a4'
      ),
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
          className="h-dvh rounded-none border-0 [.preview_&]:h-[556px]"
          defaultView="slides"
          presentation={DECK_DEMO_PRESENTATION}
        >
          <EditorFrame className="h-full border-0">
            <EditorContainer>
              <Editor />
            </EditorContainer>
          </EditorFrame>
        </DeckWorkbench>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}
