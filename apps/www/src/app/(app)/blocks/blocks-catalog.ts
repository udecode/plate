import {
  PRO_SLICES,
  PRO_TEMPLATES,
  type ProSliceCategory,
} from '@/app/(app)/account/account-catalog';

export type BlockTier = 'Business' | 'MIT' | 'Pro';

export type BlockTab = 'featured' | 'templates' | 'viral' | ProSliceCategory;

export type Block = {
  category: 'viral' | ProSliceCategory;
  description: string;
  docHref: string;
  slug: string;
  tier: BlockTier;
  title: string;
};

export const BLOCK_TABS: readonly BlockTab[] = [
  'featured',
  'collaboration',
  'workspace',
  'governance',
  'publishing',
  'viral',
  'templates',
];

export const BLOCK_TAB_LABELS: Record<BlockTab, { cn: string; en: string }> = {
  collaboration: { cn: '协作', en: 'Collaboration' },
  featured: { cn: '精选', en: 'Featured' },
  governance: { cn: '治理', en: 'Governance' },
  publishing: { cn: '发布', en: 'Publishing' },
  templates: { cn: '模板', en: 'Templates' },
  viral: { cn: '创意演示', en: 'Viral Demos' },
  workspace: { cn: '工作区', en: 'Workspace' },
};

const BUSINESS_SLICE_NAMES = new Set([
  'approvals',
  'context-chips',
  'document-tabs',
  'gitsync',
  'guardrails',
  'ink-loop',
  'playbooks',
  'procedures',
  'smart-chips',
  'sources',
  'synced-block',
  'templates',
]);

// Gallery copy per live `/blocks/<slug>` route. Every slug must be a registry
// example so the iframe route and `/api/registry-source/<slug>` both resolve.
const SLICE_BLOCK_COPY: Record<string, { description: string; title: string }> =
  {
    'approvals-demo': {
      description:
        'Sections lock on sign-off, edits ask for a fresh one, and the agent waits for approval.',
      title: 'Formal approvals',
    },
    'board-demo': {
      description:
        'A whiteboard with notes, shapes, arrows, frames and pen strokes.',
      title: 'Board',
    },
    'citations-demo': {
      description:
        'Margin sidenotes, cross-references and BibTeX/CSL bibliographies.',
      title: 'Citations & sidenotes',
    },
    'context-chips-demo': {
      description:
        'An AI composer with @ context chips, slash commands and a Cmd+K bar.',
      title: 'Context chips & command bar',
    },
    'deck-demo': {
      description:
        'Present a slide deck built from headings, columns and speaker notes.',
      title: 'Deck',
    },
    'discussion-demo': {
      description:
        "Review each block's comments and suggestions in the margin.",
      title: 'Floating discussion',
    },
    'document-tabs-demo': {
      description:
        'A launch dossier as nested tabs, each with its own page setup and outline.',
      title: 'Document tabs',
    },
    'emailpress-demo': {
      description:
        'Write once, preview as inbox email, dark mode, web page or plain text.',
      title: 'Newsletter & email',
    },
    'gitsync-demo': {
      description:
        'A living RFC with diff-minimal .md/.mdx patching and pre-PR checks.',
      title: 'Git/MDX sync',
    },
    'guardrails-demo': {
      description: 'Banned-claim and DLP rules with inline one-click fixes.',
      title: 'Compliance guardrails',
    },
    'ink-demo': {
      description:
        'Pen markup over text and media, sent to the document agent in one tap.',
      title: 'Ink review',
    },
    'mobile-diff-demo': {
      description:
        'Review tracked suggestions on mobile: swipe right to accept, left to reject.',
      title: 'Swipe-to-accept diff',
    },
    'playbook-demo': {
      description:
        'Review a counterparty redline against a versioned clause playbook.',
      title: 'Clause playbook review',
    },
    'procedure-demo': {
      description:
        'Run a rollback runbook with gated steps, inline fields and an ops agent.',
      title: 'Procedures',
    },
    'records-demo': {
      description:
        'A quote workbook that reprices live through XLOOKUP, INDEX/MATCH and PMT.',
      title: 'Records & calculated ledger',
    },
    'reference-demo': {
      description:
        'Wikilinks, a rename-safe backlinks panel and hover transclusion.',
      title: 'References & backlinks',
    },
    'smart-chip-demo': {
      description:
        'Live GitHub, Linear and HubSpot chips that adapt to each viewer.',
      title: 'Smart chips',
    },
    'synced-block-demo': {
      description:
        'Share one launch gate, vote and tracker between two documents.',
      title: 'Synced blocks',
    },
    'agent-starter-demo': {
      description:
        'Turnkey Cursor and Canvas-class Agent Workspace with rich PromptEditor, Questionnaire HITL, and live Docs, Board, Ink, and Table artifacts.',
      title: 'Plate Agent starter workspace',
    },
    'template-demo': {
      description:
        'Typed variables, conditional clauses, intake forms and mail-merge.',
      title: 'Locked templates & intake',
    },
  };

const SLICE_BLOCKS = PRO_SLICES.flatMap((slice): Block[] => {
  const slug = slice.demoHref?.replace('/blocks/', '');
  const copy = slug ? SLICE_BLOCK_COPY[slug] : undefined;

  if (!slug || !copy) return [];

  return [
    {
      ...copy,
      category: slice.category,
      docHref: slice.docHref,
      slug,
      tier: BUSINESS_SLICE_NAMES.has(slice.name) ? 'Business' : 'Pro',
    },
  ];
});

const VIRAL_BLOCKS = [
  {
    description:
      'Ask a field journal a question and watch the answer handwrite onto a ruled sheet.',
    docHref: '/docs/ink',
    slug: 'pengpt-demo',
    title: 'Handwriting-back',
  },
  {
    description:
      'Scratch out words, slice paragraphs and circle phrases with a pen.',
    docHref: '/docs/ink',
    slug: 'ink-gestures-demo',
    title: 'Ink-to-action gestures',
  },
  {
    description: 'Turn spoken feedback into anchored tracked suggestions.',
    docHref: '/docs/suggestion',
    slug: 'voice-suggestions-demo',
    title: 'Voice-to-suggestions',
  },
  {
    description:
      'Agent cursors cluster sticky notes into frames and draft a summary.',
    docHref: '/docs/board',
    slug: 'board-fairies-demo',
    title: 'Board fairies',
  },
  {
    description:
      'Speech bubbles on live carets and emoji bursts from teammate cursors.',
    docHref: '/docs/sync',
    slug: 'cursor-chat-demo',
    title: 'Cursor chat & emote burst',
  },
  {
    description:
      'Scrub a signed authorship timeline that separates typed, pasted and AI text.',
    docHref: '/docs/suggestion',
    slug: 'writing-replay-demo',
    title: 'Writing replay',
  },
  {
    description:
      'Drag a marker to redact an offer letter, then verify the client copy.',
    docHref: '/docs/ink',
    slug: 'blackout-redaction-demo',
    title: 'Blackout marker redaction',
  },
  {
    description:
      'Slide from Short to Casual to Legal as tracked word diffs morph live.',
    docHref: '/docs/suggestion',
    slug: 'tone-morph-demo',
    title: 'Tone & length morph',
  },
  {
    description:
      'Drop a receipt photo and stream a calculated ledger table row by row.',
    docHref: '/docs/table',
    slug: 'screenshot-to-table-demo',
    title: 'Screenshot-to-table',
  },
  {
    description:
      'Speak to fill a calculated ledger, with each row a tracked suggestion.',
    docHref: '/docs/table',
    slug: 'voice-ledger-demo',
    title: 'Voice-to-ledger fill',
  },
  {
    description:
      'Interactive pricing calculator and launch checklist rendered from sanitized JSON specs with CRDT state and SpecStream AI streaming.',
    docHref: '/docs/live-block',
    slug: 'live-block-demo',
    title: 'Live blocks',
  },
  {
    description:
      'Drag scenario sliders to recalculate exact-decimal Records formulas, charts, KaTeX math, and a step-through Mermaid diagram synced two-way with Plate Board.',
    docHref: '/docs/live-block',
    slug: 'live-explainer-demo',
    title: 'Live data-bound explainers',
  },
  {
    description:
      'Circle a hand-drawn sketch on a board and it becomes a live block.',
    docHref: '/docs/live-block',
    slug: 'sketch-to-block-demo',
    title: 'Sketch to block',
  },
  {
    description:
      'Fold a 3D physical card with multiplayer ink signing, AI/voice letter diffs, 1-of-250 mail merge and 300 DPI print PDF.',
    docHref: '/docs/suggestion',
    slug: 'card-studio-demo',
    title: 'Physical Card Studio',
  },
  {
    description:
      'Scrub, bookmark and diff an AI artifact, share a redacted link, and remix any version in one click.',
    docHref: '/docs/diff',
    slug: 'artifact-fork-remix-demo',
    title: 'Artifact Fork & Remix',
  },
].map((block): Block => ({ ...block, category: 'viral', tier: 'MIT' }));

export const BLOCKS = [...SLICE_BLOCKS, ...VIRAL_BLOCKS];

const FEATURED_SLUGS = [
  'records-demo',
  'board-demo',
  'approvals-demo',
  'pengpt-demo',
  'document-tabs-demo',
];

export function getBlocksForTab(tab: BlockTab) {
  if (tab === 'featured') {
    return FEATURED_SLUGS.flatMap((slug) =>
      BLOCKS.filter((block) => block.slug === slug)
    );
  }

  return BLOCKS.filter((block) => block.category === tab);
}

export function getBlockTemplate(name: 'paper' | 'potion') {
  const template = PRO_TEMPLATES.find((item) => item.name === name);

  if (!template) throw new Error(`Missing Pro template: ${name}`);

  return template;
}
