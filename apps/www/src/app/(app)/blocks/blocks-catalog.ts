import {
  PRO_SLICES,
  PRO_TEMPLATES,
  type ProSliceCategory,
} from '@/app/(app)/account/account-catalog';
import type { BlockPreviewHeightTier } from '@/lib/block-frame-height';
import { isAppPreview } from '@/previews';

export type BlockTier = 'Business' | 'Demo' | 'MIT' | 'Pro';

export type BlockCategory = 'demos' | 'starters' | ProSliceCategory;

export type BlockTab = 'featured' | 'templates' | BlockCategory;

export type Block = {
  category: BlockCategory;
  createHref?: string;
  description: string;
  docHref: string;
  /** `compact` fits short widgets; `tall` fits paged docs, phone shells, and dense workbenches. */
  previewHeight?: Exclude<BlockPreviewHeightTier, 'default'>;
  slug: string;
  tier: BlockTier;
  title: string;
};

export const BLOCK_TABS: readonly BlockTab[] = [
  'featured',
  'starters',
  'demos',
  'workspace',
  'collaboration',
  'governance',
  'publishing',
  'templates',
];

const BLOCK_TAB_SET: ReadonlySet<string> = new Set(BLOCK_TABS);

export function isBlockTab(value: string | null): value is BlockTab {
  return value !== null && BLOCK_TAB_SET.has(value);
}

export const BLOCK_TAB_LABELS: Record<BlockTab, { cn: string; en: string }> = {
  collaboration: { cn: '协作', en: 'Collaboration' },
  demos: { cn: '演示', en: 'Demos' },
  featured: { cn: '精选', en: 'Featured' },
  governance: { cn: '治理', en: 'Governance' },
  publishing: { cn: '发布', en: 'Publishing' },
  starters: { cn: '起步', en: 'Starters' },
  templates: { cn: '模板', en: 'Templates' },
  workspace: { cn: '工作区', en: 'Workspace' },
};

const BUSINESS_SLICE_NAMES = new Set([
  'agent-automations',
  'agent-memory',
  'approvals',
  'branch-review',
  'context-chips',
  'doc-audio',
  'doc-share',
  'document-tabs',
  'gitsync',
  'guardrails',
  'ink-loop',
  'meeting-docs',
  'playbooks',
  'procedures',
  'smart-chips',
  'sources',
  'synced-block',
  'templates',
  'workspace-migrator',
  'workspace-types',
]);

// Free MIT `registry:block` editor starters (also customizable in `/create`).
const STARTER_BLOCKS: readonly Block[] = [
  {
    category: 'starters',
    createHref: '/create?editor=editor-ai',
    description:
      'Full AI document editor with slash commands, floating and fixed toolbars, comments, and tracked suggestions.',
    docHref: '/docs/ai',
    slug: 'editor-ai',
    tier: 'MIT',
    title: 'AI editor',
  },
  {
    category: 'starters',
    createHref: '/create?editor=editor-paged',
    description:
      'Paginated Letter and A4 document editor with ruler, headers, footers, and export controls.',
    docHref: '/docs/pagination',
    previewHeight: 'tall',
    slug: 'editor-paged',
    tier: 'MIT',
    title: 'Paged editor',
  },
  {
    category: 'starters',
    createHref: '/create?editor=editor-prompt',
    description:
      'AI chat and agent prompt composer with @ context mentions, slash commands, and keyboard submit.',
    docHref: '/docs/prompt-editor',
    previewHeight: 'compact',
    slug: 'editor-prompt',
    tier: 'MIT',
    title: 'Prompt editor',
  },
  {
    category: 'starters',
    createHref: '/create?editor=editor-markdown',
    description:
      'Lossless CommonMark and GFM Markdown editor with live rich formatting and clean .md round-trip.',
    docHref: '/docs/markdown',
    slug: 'editor-markdown',
    tier: 'MIT',
    title: 'Markdown editor',
  },
  {
    category: 'starters',
    createHref: '/create?editor=editor-comment',
    description:
      'Compact comment composer with @mentions, emoji picker, and inline attachments.',
    docHref: '/docs/comment',
    previewHeight: 'compact',
    slug: 'editor-comment',
    tier: 'MIT',
    title: 'Comment editor',
  },
  {
    category: 'starters',
    createHref: '/create?editor=editor-basic',
    description:
      'Lightweight rich-text editor field for forms, settings, and CMS content.',
    docHref: '/docs/getting-started',
    previewHeight: 'compact',
    slug: 'editor-basic',
    tier: 'MIT',
    title: 'Basic editor',
  },
];

// Gallery copy per live `/blocks/<slug>` route. Every slug must be an
// installable registry example so `/blocks/<slug>`, `/api/registry-source/<slug>`,
// and `npx shadcn@latest add` all resolve.
const SLICE_BLOCK_COPY: Record<
  string,
  {
    category?: ProSliceCategory;
    description: string;
    previewHeight?: Exclude<BlockPreviewHeightTier, 'default'>;
    sliceName?: string;
    title: string;
  }
> = {
  'agent-skills-tasks-demo': {
    category: 'governance',
    description:
      'Author reusable agent skills, schedule tracked-change tasks with tool approvals, and manage project memory and thread forks.',
    sliceName: 'agent-automations',
    title: 'Agent skills, tasks & memory',
  },
  'agent-starter-demo': {
    description:
      'Agent workspace with a rich prompt editor, ask-user cards, quote-to-diff docs, and live Docs, Board, Ink, and Table artifacts.',
    sliceName: 'agent-starter',
    title: 'Plate Agent starter workspace',
  },
  'approvals-demo': {
    description:
      'Sections lock on sign-off, edits ask for a fresh one, and the agent waits for approval.',
    title: 'Formal approvals',
  },
  'board-demo': {
    description:
      'Visual whiteboard with sticky notes, shapes, arrows, frames, pen strokes, and full-page canvas mode.',
    title: 'Board',
  },
  'branch-review-inbox-demo': {
    description:
      'Review multi-doc agent branch diffs across a folder tree, enforce write-scope limits, run locked-clause-safe find and replace, and merge approved files atomically.',
    previewHeight: 'tall',
    title: 'Branch review inbox',
  },
  'citations-demo': {
    description:
      'Margin sidenotes, cross-references and BibTeX/CSL bibliographies.',
    previewHeight: 'compact',
    title: 'Citations & sidenotes',
  },
  'context-chips-demo': {
    description:
      'AI composer with @ context chips, $ skills, Tab-fill slots, slash commands, and a Cmd+K bar.',
    previewHeight: 'compact',
    title: 'Context chips & command bar',
  },
  'deck-demo': {
    description:
      'Edit slides inline on a 16:9 stage, restyle with themes or Shuffle, pin review comments, sketch with Ink, run Slide Agent readability fixes, then present with speaker notes.',
    title: 'Deck',
  },
  'deep-research-demo': {
    description:
      'Run a research plan that drafts a cited brief, where every [1] pill opens the exact quote it was verified against.',
    title: 'Deep research & verified citations',
  },
  'discussion-demo': {
    description: "Review each block's comments and suggestions in the margin.",
    title: 'Floating discussion',
  },
  'doc-audio-demo': {
    description:
      'Listen to a document read aloud with synced highlighting, generate a 2-speaker audio overview, and dictate with live voice commands.',
    title: 'Document audio & voice',
  },
  'doc-share-demo': {
    description:
      'Switch Owner, Editor, Commenter and Viewer roles with suggest-only locks, expiring guest links, comment tasks, named versions and two-doc compare.',
    title: 'Document share & review',
  },
  'document-tabs-demo': {
    description:
      'A launch dossier as nested tabs, each with its own page setup and outline.',
    title: 'Document tabs',
  },
  'emailpress-demo': {
    description:
      'Write once, preview as inbox email, dark mode, web page or plain text.',
    previewHeight: 'tall',
    title: 'Newsletter & email',
  },
  'gitsync-demo': {
    description:
      'A living RFC with diff-minimal .md/.mdx patching and pre-PR checks.',
    title: 'Git/MDX sync',
  },
  'guardrails-demo': {
    description:
      'Compliance guardrails, style linting, and DLP rules with inline one-click fixes.',
    title: 'Compliance guardrails',
  },
  'ink-demo': {
    description:
      'Pen markup over text and media, sent to the document agent in one tap.',
    title: 'Ink review',
  },
  'mcp-app-artifact-demo': {
    description:
      'An MCP Apps widget sandboxed inside chat, with scoped chips and a live content-security shield.',
    title: 'MCP Apps sandbox',
  },
  'playbook-demo': {
    description:
      'Review a counterparty redline against a versioned clause playbook.',
    previewHeight: 'tall',
    title: 'Clause playbook review',
  },
  'procedure-demo': {
    description:
      'Run a rollback runbook with gated steps, inline fields and an ops agent.',
    previewHeight: 'compact',
    title: 'Procedures',
  },
  'records-demo': {
    description:
      'Calculated ledger workbook with XLOOKUP/PMT formulas, AI Autofill views, role-scoped portals, row automations, and CSV/XLSX import-export.',
    previewHeight: 'tall',
    sliceName: 'database-block',
    title: 'Records & calculated ledger',
  },
  'reference-demo': {
    description:
      'Wikilinks, a rename-safe backlinks panel and hover transclusion.',
    previewHeight: 'compact',
    title: 'References & backlinks',
  },
  'smart-chip-demo': {
    description:
      'Live GitHub, Linear, HubSpot and Salesforce chips with per-viewer access and guarded write-back.',
    title: 'Smart chips',
  },
  'supertags-demo': {
    description:
      'Attach reusable #supertags with inherited typed properties, edit live .base Table, Board, and Cards views, evaluate bounded /= rollups, and trigger /button workspace actions.',
    title: 'Workspace supertags & .base',
  },
  'synced-block-demo': {
    description:
      'Share one launch gate, vote and tracker between two documents.',
    previewHeight: 'tall',
    title: 'Synced blocks',
  },
  'template-demo': {
    description:
      'Locked templates with typed variables, conditional clauses, status pills, reusable building blocks, intake forms, and mail-merge.',
    previewHeight: 'compact',
    sliceName: 'templates',
    title: 'Locked templates & intake',
  },
  'workspace-migrator-demo': {
    description:
      'Drop a Notion ZIP, Obsidian vault, Logseq graph, Evernote .enex, Confluence dump, or .docx folder to migrate into clean .md + Records with rewritten [[wikilinks]], Loss & Fidelity Ledger, and CloudSafe quarantine.',
    title: 'Workspace migrator',
  },
};

const SLICE_BLOCKS = PRO_SLICES.flatMap((slice): Block[] => {
  const slug =
    'demoHref' in slice ? slice.demoHref.replace('/blocks/', '') : undefined;

  if (!slug || isAppPreview(slug)) return [];

  const copy = SLICE_BLOCK_COPY[slug];

  if (!copy) return [];
  if (copy.sliceName && copy.sliceName !== slice.name) return [];

  return [
    {
      category: copy.category ?? slice.category,
      description: copy.description,
      docHref: slice.docHref,
      previewHeight: copy.previewHeight,
      slug,
      tier: BUSINESS_SLICE_NAMES.has(slice.name) ? 'Business' : 'Pro',
      title: copy.title,
    },
  ];
});

const MIT_BLOCKS: readonly Block[] = [
  {
    category: 'workspace',
    description:
      'Edit a Markdown vault beside raw .md files with CloudSafe privacy, conflict reconciliation, and browser SQLite BM25 search.',
    docHref: '/docs/workspace',
    slug: 'vault-bridge-workbench-demo',
    tier: 'MIT',
    title: 'Vault bridge workbench',
  },
  {
    category: 'collaboration',
    description:
      'Offline causal oplogs with three-way cold merge across devices, WebCrypto E2EE key rotation, device pairing and recovery kits.',
    docHref: '/docs/local-sync',
    previewHeight: 'compact',
    slug: 'local-sync-demo',
    tier: 'MIT',
    title: 'Local-first sync & E2EE',
  },
  {
    category: 'publishing',
    description:
      'Paged document with per-section headers and footers, watermarks, legal line numbers, a Pageless toggle, and live comments.',
    docHref: '/docs/pagination',
    previewHeight: 'tall',
    slug: 'pagination-demo',
    tier: 'MIT',
    title: 'Pagination & page chrome',
  },
  {
    category: 'publishing',
    description:
      'Interactive data-bound explainers, pricing calculators, charts, KaTeX math, and Mermaid diagrams synced two-way with Plate Board.',
    docHref: '/docs/live-block',
    slug: 'live-explainer-demo',
    tier: 'MIT',
    title: 'Live data-bound explainers',
  },
];

// Interactive concept demos (hosted under `src/previews/` or non-published
// `demoExamples`: viewable preview + source code, no `npx shadcn add` install).
const CONCEPT_DEMOS: readonly Block[] = [
  {
    category: 'demos',
    description:
      'Flip and edit all 61 chapters of Pride and Prejudice in one live 700-page Plate document with 3D corner drag, fore-edge page scrubber, and live cross-book reflow.',
    docHref: '/docs/pagination',
    slug: 'book-demo',
    tier: 'Demo',
    title: 'Live Book Studio',
  },
  {
    category: 'demos',
    description:
      'Play or scrub a 60-fps spotlight tour that stays locked to live text, a toolbar button and a block while you type or scroll.',
    docHref: '/docs/timeline',
    previewHeight: 'compact',
    slug: 'timeline-demo',
    tier: 'Demo',
    title: 'Timeline spotlight tour',
  },
  {
    category: 'demos',
    description:
      'Ask a field journal a question and watch the answer handwrite onto a ruled sheet.',
    docHref: '/docs/ink',
    slug: 'pengpt-demo',
    tier: 'Demo',
    title: 'Handwriting reply',
  },
  {
    category: 'demos',
    description:
      'Scratch out or circle parts of an AI response with red ink, then tap Steer for scoped tracked diffs.',
    docHref: '/docs/ink',
    slug: 'ink-steer-chat-demo',
    tier: 'Demo',
    title: 'Ink steer chat',
  },
  {
    category: 'demos',
    description:
      'Fold a 3D physical card with multiplayer ink signing, AI/voice letter diffs, 1-of-250 mail merge and 300 DPI print PDF.',
    docHref: '/docs/suggestion',
    slug: 'card-studio-demo',
    tier: 'Demo',
    title: 'Physical Card Studio',
  },
  {
    category: 'demos',
    description:
      'Agent cursors cluster sticky notes into frames and draft a summary.',
    docHref: '/docs/board',
    slug: 'board-fairies-demo',
    tier: 'Demo',
    title: 'Board fairies',
  },
  {
    category: 'demos',
    description:
      'Drag a marker to redact an offer letter, then verify the client copy.',
    docHref: '/docs/pro/slices/disclosure',
    slug: 'blackout-redaction-demo',
    tier: 'Pro',
    title: 'Blackout marker redaction',
  },
  {
    category: 'demos',
    description:
      'Turn shorthand call notes into a tracked spec: bold anchors stay, and wikilinks and backlinks appear.',
    docHref: '/docs/pro/slices/meeting-docs',
    slug: 'meeting-to-spec-demo',
    tier: 'Business',
    title: 'Meeting to spec',
  },
  {
    category: 'demos',
    description:
      'Review tracked suggestions on mobile: swipe right to accept, left to reject.',
    docHref: '/docs/pro/slices/change-requests',
    slug: 'mobile-diff-demo',
    tier: 'Pro',
    title: 'Swipe-to-accept diff',
  },
  {
    category: 'demos',
    description:
      'Speech bubbles on live carets and emoji bursts from teammate cursors.',
    docHref: '/docs/sync',
    previewHeight: 'compact',
    slug: 'cursor-chat-demo',
    tier: 'Demo',
    title: 'Cursor chat & emote burst',
  },
  {
    category: 'demos',
    description:
      'Scratch out words, slice paragraphs and circle phrases with a pen.',
    docHref: '/docs/ink',
    slug: 'ink-gestures-demo',
    tier: 'Demo',
    title: 'Ink-to-action gestures',
  },
  {
    category: 'demos',
    description:
      'Click any preview element to drop it into the prompt editor as a chip and apply validated AI patches.',
    docHref: '/docs/prompt-editor',
    slug: 'element-pick-composer-demo',
    tier: 'Demo',
    title: 'Element pick composer',
  },
  {
    category: 'demos',
    description:
      'Stream a live calculated budget table into AI chat and morph it into a Timeline or Chart.',
    docHref: '/docs/table',
    previewHeight: 'tall',
    slug: 'chat-table-morph-demo',
    tier: 'Demo',
    title: 'Chat table morph',
  },
  {
    category: 'demos',
    description:
      'Scrub, bookmark and diff an AI artifact, share a redacted link, and remix any version in one click.',
    docHref: '/docs/diff',
    slug: 'artifact-fork-remix-demo',
    tier: 'Demo',
    title: 'Artifact Fork & Remix',
  },
  {
    category: 'demos',
    description: 'Turn spoken feedback into anchored tracked suggestions.',
    docHref: '/docs/suggestion',
    slug: 'voice-suggestions-demo',
    tier: 'Demo',
    title: 'Voice-to-suggestions',
  },
  {
    category: 'demos',
    description:
      'Speak to fill a calculated ledger, with each row a tracked suggestion.',
    docHref: '/docs/table',
    slug: 'voice-ledger-demo',
    tier: 'Demo',
    title: 'Voice-to-ledger fill',
  },
  {
    category: 'demos',
    description:
      'Slide from Short to Casual to Legal as tracked word diffs morph live.',
    docHref: '/docs/suggestion',
    slug: 'tone-morph-demo',
    tier: 'Demo',
    title: 'Tone & length morph',
  },
  {
    category: 'demos',
    description:
      'Scrub a signed authorship timeline that separates typed, pasted and AI text.',
    docHref: '/docs/suggestion',
    slug: 'writing-replay-demo',
    tier: 'Demo',
    title: 'Writing replay',
  },
  {
    category: 'demos',
    description:
      'Drop a receipt photo and stream a calculated ledger table row by row.',
    docHref: '/docs/table',
    slug: 'screenshot-to-table-demo',
    tier: 'Demo',
    title: 'Screenshot-to-table',
  },
  {
    category: 'demos',
    description:
      'Circle a hand-drawn sketch on a board and it becomes a live block.',
    docHref: '/docs/live-block',
    slug: 'sketch-to-block-demo',
    tier: 'Demo',
    title: 'Sketch to block',
  },
];

function dedupeBlocksBySlug(blocks: readonly Block[]): Block[] {
  const seen = new Set<string>();
  const unique: Block[] = [];

  for (const block of blocks) {
    if (seen.has(block.slug)) continue;
    seen.add(block.slug);
    unique.push(block);
  }

  return unique;
}

export const BLOCKS = dedupeBlocksBySlug([
  ...STARTER_BLOCKS,
  ...SLICE_BLOCKS,
  ...MIT_BLOCKS,
  ...CONCEPT_DEMOS,
]);

// Explicit ordering per category so each tab opens on a distinct archetype
// (never duplicating Featured #1 on Workspace).
const CATEGORY_LEAD_SLUGS: Partial<Record<BlockTab, readonly string[]>> = {
  collaboration: [
    'doc-share-demo',
    'discussion-demo',
    'ink-demo',
    'local-sync-demo',
    'synced-block-demo',
    'board-demo',
  ],
  governance: [
    'approvals-demo',
    'branch-review-inbox-demo',
    'agent-skills-tasks-demo',
    'guardrails-demo',
    'playbook-demo',
    'procedure-demo',
  ],
  publishing: [
    'pagination-demo',
    'deck-demo',
    'emailpress-demo',
    'doc-audio-demo',
    'citations-demo',
    'gitsync-demo',
    'template-demo',
    'live-explainer-demo',
  ],
  workspace: [
    'context-chips-demo',
    'deep-research-demo',
    'vault-bridge-workbench-demo',
    'workspace-migrator-demo',
    'document-tabs-demo',
    'reference-demo',
    'smart-chip-demo',
    'supertags-demo',
    'agent-starter-demo',
    'records-demo',
    'mcp-app-artifact-demo',
  ],
};

const FEATURED_SLUGS = [
  'agent-starter-demo',
  'records-demo',
  'board-demo',
  'book-demo',
  'ink-steer-chat-demo',
  'live-explainer-demo',
];

export function getBlocksForTab(tab: BlockTab) {
  if (tab === 'featured') {
    return FEATURED_SLUGS.flatMap((slug) =>
      BLOCKS.filter((block) => block.slug === slug)
    );
  }

  const lead = CATEGORY_LEAD_SLUGS[tab] ?? [];
  const rank = (block: Block) => {
    const index = lead.indexOf(block.slug);

    return index === -1 ? lead.length : index;
  };

  return BLOCKS.filter((block) => block.category === tab).sort(
    (a, b) => rank(a) - rank(b)
  );
}

export function getTabCount(tab: BlockTab) {
  return tab === 'templates'
    ? PRO_TEMPLATES.length
    : getBlocksForTab(tab).length;
}

export function getBlockTemplate(name: 'agent' | 'paper' | 'space') {
  const template = PRO_TEMPLATES.find((item) => item.name === name);

  if (!template) throw new Error(`Missing Pro template: ${name}`);

  return template;
}
