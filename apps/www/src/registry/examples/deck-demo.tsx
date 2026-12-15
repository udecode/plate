'use client';

import type { Descendant } from 'platejs';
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

type DemoText = Readonly<{ bold?: true; highlight?: true; text: string }>;
type DemoInline = DemoText | string;

const toText = (part: DemoInline): DemoText =>
  typeof part === 'string' ? { text: part } : part;
const accent = (text: string): DemoText => ({ highlight: true, text });
const lead = (text: string): DemoText => ({ bold: true, text });

const p = (...parts: DemoInline[]) => ({
  children: parts.map(toText),
  type: 'paragraph',
});
const h = (level: 1 | 2 | 3, text: string) => ({
  children: [{ text }],
  level,
  type: 'heading',
});
const notes = (summary: string, body: string) => ({
  children: [{ children: [{ text: summary }], type: 'summary' }, p(body)],
  type: 'details',
});
const bullet = (...parts: DemoInline[]) => ({
  children: parts.map(toText),
  indent: 1,
  listType: 'bulleted',
  type: 'paragraph',
});
const column = (...children: Descendant[]) => ({
  children,
  type: 'column',
  width: 1,
});
const metric = (label: string, value: string, caption: string) => ({
  props: { caption, label, value },
  type: 'Metric',
});

const FRAME_ORIGIN = { x: 24, y: 36 };
const NODE_Y = 32;
const NODE_HEIGHT = 176;
const NODE_WIDTH = 236;
const frameNote = (
  shapeId: string,
  lines: readonly string[],
  fill: string,
  x: number,
  y: number,
  width: number,
  height: number,
  zIndex: string
) => ({
  children: lines.map((line) => p(line)),
  fill,
  place: { frame: 'deck-frame-1', frameOrigin: FRAME_ORIGIN, x, y },
  shapeId,
  size: { height, width },
  type: 'boardNote',
  zIndex,
});
const pipelineNode = (
  shapeId: string,
  lines: readonly string[],
  fill: string,
  x: number,
  zIndex: string
) =>
  frameNote(shapeId, lines, fill, x, NODE_Y, NODE_WIDTH, NODE_HEIGHT, zIndex);
const pipelineArrow = (
  shapeId: string,
  label: string,
  from: Readonly<{ id: string; x: number }>,
  to: Readonly<{ id: string; x: number }>,
  zIndex: string
) => {
  const y = FRAME_ORIGIN.y + NODE_Y + NODE_HEIGHT / 2;

  return {
    children: [p(label)],
    end: { anchor: [0, 0.5], shape: to.id, x: FRAME_ORIGIN.x + to.x, y },
    shapeId,
    start: {
      anchor: [1, 0.5],
      shape: from.id,
      x: FRAME_ORIGIN.x + from.x + NODE_WIDTH,
      y,
    },
    type: 'boardArrow',
    zIndex,
  };
};

const BETA = { id: 'deck-note-beta', x: 24 };
const GA = { id: 'deck-note-ga', x: 362 };
const FLEET = { id: 'deck-note-fleet', x: 700 };

const deckDemoValue = {
  children: [
    h(1, 'Q3 Launch Review: Team Plan'),
    p(
      'Self-serve annual billing ships ',
      accent('September 30'),
      ' to every new team.'
    ),
    {
      children: [{ text: '' }],
      id: 'live-deck-demo-snapshot',
      spec: {
        elements: {
          c1: { children: ['m1'], props: {}, type: 'Card' },
          c2: { children: ['m2'], props: {}, type: 'Card' },
          c3: { children: ['m3'], props: {}, type: 'Card' },
          m1: metric('Annual price', '$18 / seat', 'Billed yearly, 3-seat min'),
          m2: metric('Design partners', '42 teams', 'Ready for cutover'),
          m3: metric('Beta retention', '96%', 'Renewed after 60 days'),
          root: {
            children: ['c1', 'c2', 'c3'],
            props: { columns: 3, gap: 'md' },
            type: 'Grid',
          },
        },
        root: 'root',
        title: 'Launch snapshot',
      },
      stateMode: 'document',
      stateVersion: 1,
      title: 'Launch snapshot',
      type: 'liveBlock',
    },
    bullet(
      lead('Ready: '),
      'billing, onboarding, and support runbooks signed off'
    ),
    bullet(lead('Ramp: '), '10% of new teams in week one, everyone by Oct 14'),
    notes(
      'Speaker notes',
      'Open with the ask: approve the September 30 launch. Keep this slide under 90 seconds.'
    ),
    h(2, 'Beta Growth & Readiness'),
    {
      children: [{ text: '' }],
      id: 'live-deck-demo-kpis',
      spec: {
        elements: {
          chart: {
            props: {
              chartType: 'bar',
              data: [
                { label: 'Jul 29', value: 4 },
                { label: 'Aug 5', value: 7 },
                { label: 'Aug 12', value: 9 },
                { label: 'Aug 19', value: 12 },
                { label: 'Aug 26', value: 10 },
              ],
              height: 220,
              highlightLabel: 'Aug 19',
              title: 'Beta teams onboarded per week',
            },
            type: 'Chart',
          },
          root: {
            children: ['chart'],
            props: { direction: 'vertical', gap: 'md' },
            type: 'Stack',
          },
        },
        root: 'root',
        title: 'Weekly onboarding',
      },
      stateMode: 'document',
      stateVersion: 1,
      title: 'Weekly onboarding',
      type: 'liveBlock',
    },
    p(
      accent('All 42 partners'),
      ' are ready for cutover with no manual migration.'
    ),
    h(2, 'Rollout Plan'),
    {
      children: [
        column(
          h(3, 'Self-serve launch'),
          bullet('Annual billing and in-app upgrades for every new team'),
          bullet('Workspace templates ship on day one')
        ),
        column(
          h(3, 'Enterprise guardrails'),
          bullet('Invoice billing and SSO stay behind sales review'),
          bullet('Seat caps lift after the Q4 pricing test')
        ),
      ],
      type: 'columnGroup',
    },
    p('Self-serve goes first; enterprise follows in ', accent('Q4'), '.'),
    {
      childRoots: { shapes: 'board:deck-demo' },
      children: [{ text: '' }],
      height: 520,
      type: 'board',
    },
    notes(
      'Notes: Rollout Pipeline',
      'Walk left to right: the beta cohort graduates at the September 30 gate.'
    ),
    h(2, '[draft] Internal Q4 Pricing Notes'),
    p('Test a $22 seat price for teams above 50 seats before Q4 planning.'),
    h(2, 'Decisions for Sign-Off'),
    bullet(
      'Approve ',
      accent('September 30'),
      ' as the self-serve launch date'
    ),
    bullet('Lock launch pricing at $18 per seat, billed annually'),
    bullet('Name one owner for the October 14 full rollout'),
  ],
  records: {
    deckDesign: {
      deck: {
        accent: '#e11d48',
        accentStyle: 'pill',
        bg: '#fff7f8',
        bodyFont: 'Inter, ui-sans-serif, system-ui, sans-serif',
        displayFont: '"Playfair Display", Georgia, serif',
        heroSizePx: 64,
        radiusPx: 16,
        text: '#1f1218',
        theme: 'editorial',
      },
    },
  },
  roots: {
    'board:deck-demo': [
      {
        children: [{ text: '' }],
        name: 'Rollout Pipeline',
        place: { origin: FRAME_ORIGIN, ...FRAME_ORIGIN },
        shapeId: 'deck-frame-1',
        size: { height: 240, width: 960 },
        type: 'boardFrame',
        zIndex: 'a0',
      },
      pipelineNode(
        BETA.id,
        ['Beta Cohort', '42 design partners', '96% 60-day retention'],
        'grey',
        BETA.x,
        'a1'
      ),
      pipelineNode(
        GA.id,
        ['Self-Serve GA', 'New teams on annual', '$18 / seat billing'],
        'orange',
        GA.x,
        'a2'
      ),
      pipelineNode(
        FLEET.id,
        ['Full Fleet', '100% of new teams', 'Zero manual migration'],
        'red',
        FLEET.x,
        'a3'
      ),
      pipelineArrow('deck-arrow-1', 'Sep 30 gate', BETA, GA, 'a4'),
      pipelineArrow('deck-arrow-2', 'Oct 14 ramp', GA, FLEET, 'a5'),
      frameNote(
        'deck-note-private',
        [
          'Speaker notes: Highlight 42 design partners ready for billing cutover.',
        ],
        'yellow',
        24,
        288,
        300,
        100,
        'a6'
      ),
      {
        children: [p('Off-frame scratchpad: internal budget $42k')],
        fill: 'red',
        place: { x: 24, y: 420 },
        shapeId: 'deck-off-frame-scratchpad',
        size: { height: 90, width: 320 },
        type: 'boardNote',
        zIndex: 'a7',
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
