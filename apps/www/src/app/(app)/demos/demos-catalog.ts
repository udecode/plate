import type { BlockPreviewHeightTier } from '@/lib/block-frame-height';

export type DemoCategory =
  | 'ai-ink'
  | 'canvas-publishing'
  | 'collab-diff'
  | 'voice-audio';

export type DemoTab = 'all' | DemoCategory;

export type DemoItem = {
  category: DemoCategory;
  description: string;
  docHref: string;
  previewHeight?: Exclude<BlockPreviewHeightTier, 'default'>;
  slug: string;
  title: string;
};

export const DEMO_TABS: readonly DemoTab[] = [
  'all',
  'ai-ink',
  'voice-audio',
  'collab-diff',
  'canvas-publishing',
];

export const DEMO_TAB_LABELS: Record<DemoTab, string> = {
  'ai-ink': 'AI & Ink',
  all: 'All',
  'canvas-publishing': 'Canvas & Publishing',
  'collab-diff': 'Collaboration & Diff',
  'voice-audio': 'Voice & Audio',
};

export const DEMOS: readonly DemoItem[] = [
  {
    category: 'ai-ink',
    description:
      'Ask a field journal a question and watch the answer handwrite onto a ruled sheet.',
    docHref: '/docs/ink',
    slug: 'pengpt-demo',
    title: 'Handwriting reply',
  },
  {
    category: 'collab-diff',
    description:
      'Drag a marker to redact an offer letter, then verify the client copy.',
    docHref: '/docs/pro/slices/disclosure',
    slug: 'blackout-redaction-demo',
    title: 'Blackout marker redaction',
  },
  {
    category: 'collab-diff',
    description:
      'Speech bubbles on live carets and emoji bursts from teammate cursors.',
    docHref: '/docs/sync',
    previewHeight: 'compact',
    slug: 'cursor-chat-demo',
    title: 'Cursor chat & emote burst',
  },
  {
    category: 'voice-audio',
    description:
      'Turn shorthand call notes into a tracked spec: bold anchors stay, and wikilinks and backlinks appear.',
    docHref: '/docs/pro/slices/meeting-docs',
    slug: 'meeting-to-spec-demo',
    title: 'Meeting to spec',
  },
  {
    category: 'collab-diff',
    description:
      'Review tracked suggestions on mobile: swipe right to accept, left to reject.',
    docHref: '/docs/pro/slices/change-requests',
    slug: 'mobile-diff-demo',
    title: 'Swipe-to-accept diff',
  },
  {
    category: 'canvas-publishing',
    description:
      'Flip and edit all 61 chapters of Pride and Prejudice in one live 700-page Plate document with 3D corner drag, fore-edge page scrubber, and live cross-book reflow.',
    docHref: '/docs/pagination',
    slug: 'book-demo',
    title: 'Live Book Studio',
  },
  {
    category: 'canvas-publishing',
    description:
      'Play or scrub a 60-fps spotlight tour that stays locked to live text, a toolbar button and a block while you type or scroll.',
    docHref: '/docs/timeline',
    previewHeight: 'compact',
    slug: 'timeline-demo',
    title: 'Timeline spotlight tour',
  },
  {
    category: 'ai-ink',
    description:
      'Scratch out or circle parts of an AI response with red ink, then tap Steer for scoped tracked diffs.',
    docHref: '/docs/ink',
    slug: 'ink-steer-chat-demo',
    title: 'Ink steer chat',
  },
  {
    category: 'ai-ink',
    description:
      'Scratch out words, slice paragraphs and circle phrases with a pen.',
    docHref: '/docs/ink',
    slug: 'ink-gestures-demo',
    title: 'Ink-to-action gestures',
  },
  {
    category: 'ai-ink',
    description:
      'Click any preview element to drop it into the prompt editor as a chip and apply validated AI patches.',
    docHref: '/docs/prompt-editor',
    slug: 'element-pick-composer-demo',
    title: 'Element pick composer',
  },
  {
    category: 'ai-ink',
    description:
      'Stream a live calculated budget table into AI chat and morph it into a Timeline or Chart.',
    docHref: '/docs/table',
    previewHeight: 'tall',
    slug: 'chat-table-morph-demo',
    title: 'Chat table morph',
  },
  {
    category: 'ai-ink',
    description:
      'Scrub, bookmark and diff an AI artifact, share a redacted link, and remix any version in one click.',
    docHref: '/docs/diff',
    slug: 'artifact-fork-remix-demo',
    title: 'Artifact Fork & Remix',
  },
  {
    category: 'voice-audio',
    description: 'Turn spoken feedback into anchored tracked suggestions.',
    docHref: '/docs/suggestion',
    slug: 'voice-suggestions-demo',
    title: 'Voice-to-suggestions',
  },
  {
    category: 'voice-audio',
    description:
      'Speak to fill a calculated ledger, with each row a tracked suggestion.',
    docHref: '/docs/table',
    slug: 'voice-ledger-demo',
    title: 'Voice-to-ledger fill',
  },
  {
    category: 'collab-diff',
    description:
      'Slide from Short to Casual to Legal as tracked word diffs morph live.',
    docHref: '/docs/suggestion',
    slug: 'tone-morph-demo',
    title: 'Tone & length morph',
  },
  {
    category: 'collab-diff',
    description:
      'Scrub a signed authorship timeline that separates typed, pasted and AI text.',
    docHref: '/docs/suggestion',
    slug: 'writing-replay-demo',
    title: 'Writing replay',
  },
  {
    category: 'collab-diff',
    description:
      'Drop a receipt photo and stream a calculated ledger table row by row.',
    docHref: '/docs/table',
    slug: 'screenshot-to-table-demo',
    title: 'Screenshot-to-table',
  },
  {
    category: 'canvas-publishing',
    description:
      'Fold a 3D physical card with multiplayer ink signing, AI/voice letter diffs, 1-of-250 mail merge and 300 DPI print PDF.',
    docHref: '/docs/suggestion',
    slug: 'card-studio-demo',
    title: 'Physical Card Studio',
  },
  {
    category: 'canvas-publishing',
    description:
      'Agent cursors cluster sticky notes into frames and draft a summary.',
    docHref: '/docs/board',
    slug: 'board-fairies-demo',
    title: 'Board fairies',
  },
  {
    category: 'canvas-publishing',
    description:
      'Circle a hand-drawn sketch on a board and it becomes a live block.',
    docHref: '/docs/live-block',
    slug: 'sketch-to-block-demo',
    title: 'Sketch to block',
  },
];

export function getDemosForTab(tab: DemoTab): readonly DemoItem[] {
  return tab === 'all' ? DEMOS : DEMOS.filter((demo) => demo.category === tab);
}

export function getDemoTabCount(tab: DemoTab): number {
  return getDemosForTab(tab).length;
}
