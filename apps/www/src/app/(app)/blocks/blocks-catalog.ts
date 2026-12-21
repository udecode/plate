import {
  PRO_SLICES,
  PRO_TEMPLATES,
  type ProSliceCategory,
} from '@/app/(app)/account/account-catalog';
import type { BlockPreviewHeightTier } from '@/lib/block-frame-height';
import type { TemplateAppId } from '@/lib/template-demos';
import { isAppPreview } from '@/previews/manifest';

export type BlockTier = 'Demo' | 'MIT' | 'Pro';

export type BlockCategory = 'demos' | 'starters' | ProSliceCategory;

export type BlockTab = 'featured' | 'templates' | BlockCategory;

export type Block = {
  category: BlockCategory;
  createHref?: string;
  description: string;
  docHref: string;
  /** `compact` fits short widgets; `tall` fits paged docs, phone shells, and dense workbenches. */
  previewHeight?: Exclude<BlockPreviewHeightTier, 'default'>;
  proPack?: string;
  slug: string;
  tier: BlockTier;
  title: string;
  topic?: DemoTopic;
};

export const DEMO_TOPICS = ['ink', 'ai', 'docs'] as const;

export type DemoTopic = (typeof DEMO_TOPICS)[number];

export const DEMO_TOPIC_LABELS: Record<
  DemoTopic | 'all',
  { cn: string; en: string }
> = {
  ai: { cn: 'AI 与语音', en: 'AI & Voice' },
  all: { cn: '全部', en: 'All' },
  docs: { cn: '文档与协作', en: 'Docs & Collab' },
  ink: { cn: '墨迹与白板', en: 'Ink & Board' },
};

export const BLOCK_TABS: readonly BlockTab[] = [
  'featured',
  'templates',
  'starters',
  'demos',
  'workspace',
  'collaboration',
  'governance',
  'publishing',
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
    docHref: '/docs/installation',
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
    sliceName: 'agent-runtime',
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
      'Sections lock on sign-off, new edits require re-approval, and the agent waits for human sign-off.',
    title: 'Formal approvals',
  },
  'board-demo': {
    description:
      'Visual whiteboard with sticky notes, shapes, arrows, frames, pen strokes, and full-page canvas mode.',
    title: 'Board',
  },
  'context-chips-demo': {
    description:
      'AI composer with @ context chips, $ skills, Tab-fill slots, slash commands, and a Cmd+K bar.',
    title: 'Context chips & command bar',
  },
  'deck-demo': {
    description:
      'Edit slides inline on a 16:9 stage, restyle with themes or Shuffle, and present with speaker notes. Includes review comments, Ink sketching, and Slide Agent readability fixes.',
    title: 'Deck',
  },
  'deep-research-demo': {
    description:
      'Run a research plan that drafts a cited brief, where every [1] pill opens the exact quote it was verified against.',
    title: 'Deep research & verified citations',
  },
  'doc-audio-demo': {
    description:
      'Listen to a document read aloud with synced highlighting, generate a 2-speaker audio overview, and dictate with live voice commands.',
    title: 'Document audio & voice',
  },
  'doc-share-demo': {
    description:
      'Switch Owner, Editor, Commenter, and Viewer roles with suggest-only locks, expiring guest links, comment tasks, named versions, and two-doc compare.',
    title: 'Document share & review',
  },
  'emailpress-demo': {
    description:
      'Write once and preview as inbox email, dark mode, web page, or plain text.',
    previewHeight: 'tall',
    title: 'Newsletter & email',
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
  'records-demo': {
    description:
      'Calculated ledger workbook with XLOOKUP/PMT formulas, AI Autofill views, role-scoped portals, row automations, and CSV/XLSX import-export.',
    previewHeight: 'tall',
    sliceName: 'database-block',
    title: 'Records & calculated ledger',
  },
  'smart-chip-demo': {
    description:
      'Live GitHub, Linear, HubSpot, and Salesforce chips with per-viewer access and guarded write-back.',
    title: 'Smart chips',
  },
  'synced-block-demo': {
    description:
      'Share one launch gate, vote, and tracker between two documents.',
    previewHeight: 'tall',
    title: 'Synced blocks',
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
      proPack: slice.name,
      slug,
      tier: 'Pro',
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
      'Out-of-band reading highlights, saved inline quotes, and edit-surviving AI review citations with inline arrival flash and ?pin=<id> links.',
    docHref: '/docs/navigation-feedback',
    slug: 'pins-demo',
    tier: 'MIT',
    title: 'Pins & agent citations',
  },
  {
    category: 'collaboration',
    description:
      'Offline causal oplogs with three-way cold merge across devices, WebCrypto E2EE key rotation, device pairing, and recovery kits.',
    docHref: '/docs/local-sync',
    previewHeight: 'compact',
    slug: 'local-sync-demo',
    tier: 'MIT',
    title: 'Local-first sync & E2EE',
  },
  {
    category: 'governance',
    description:
      'Review a Master Services Agreement Word .docx redline with tracked changes, threaded comments, Review/Final/Original views, and source-preserving Word export.',
    docHref: '/docs/docx',
    slug: 'docx-demo',
    tier: 'MIT',
    title: 'Word DOCX & redline review',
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
      'Flip and edit all 61 chapters of Pride and Prejudice in one live 121,497-word Plate document with 3D corner drag, fore-edge page scrubber, and live cross-book reflow.',
    docHref: '/docs/pagination',
    slug: 'book-demo',
    tier: 'MIT',
    title: 'Live Book Studio',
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
// Each carries the `Demo` tier so its badge matches the missing install command.
const CONCEPT_DEMOS: ReadonlyArray<Block & { tier: 'Demo'; topic: DemoTopic }> =
  [
    {
      category: 'demos',
      description:
        'Part live editable prose with auto-growing whitespace pockets, watch handwritten marginalia reflow across 3 responsive stages, and toggle clean reading into an outer margin rail.',
      docHref: '/docs/ink',
      slug: 'spaceink-demo',
      tier: 'Demo',
      title: 'Editable SpaceInk & fluid marginalia',
      topic: 'ink',
    },
    {
      category: 'demos',
      description:
        'Switch between passive Pen and executable violet Magic, then hit Run to turn a voice memo into a live Plate story, rewrite crossed-out words globally, recolor a live shell, and materialize playable audio cards.',
      docHref: '/docs/ink',
      slug: 'magic-ink-demo',
      tier: 'Demo',
      title: 'Executable Magic Ink studio',
      topic: 'ink',
    },
    {
      category: 'demos',
      description:
        'Press and drag B, I, U, or Align to dial continuous font weight, forward/reverse slant, underline heft, and 2D alignment plus leading with 1-step Plate undo.',
      docHref: '/docs/basic-styles',
      previewHeight: 'compact',
      slug: 'scrubbable-formatting-demo',
      tier: 'Demo',
      title: 'Scrubbable formatting controls',
      topic: 'docs',
    },
    {
      category: 'demos',
      description:
        'Drop a CSV or Parquet file into Markdown and scrub filter pills to re-query 50,000 rows in browser DuckDB-WASM with live reactive charts and zero server.',
      docHref: '/docs/code-block',
      slug: 'sql-notebook-demo',
      tier: 'Demo',
      title: 'SQL-in-Markdown BI notebook',
      topic: 'docs',
    },
    {
      category: 'demos',
      description:
        'Play or scrub a 60-fps spotlight tour that stays locked to live text, a toolbar button, and a block while you type or scroll.',
      docHref: '/docs/ink#timeline-and-anchor-geometry',
      previewHeight: 'compact',
      slug: 'timeline-demo',
      tier: 'Demo',
      title: 'Timeline spotlight tour',
      topic: 'docs',
    },
    {
      category: 'demos',
      description:
        'Ask a field journal a question and watch the answer handwrite onto a ruled sheet.',
      docHref: '/docs/ink',
      slug: 'pengpt-demo',
      tier: 'Demo',
      title: 'Handwriting reply',
      topic: 'ai',
    },
    {
      category: 'demos',
      description:
        'Scratch out or circle parts of an AI response with red ink, then tap Steer for scoped tracked diffs.',
      docHref: '/docs/ink',
      slug: 'ink-steer-chat-demo',
      tier: 'Demo',
      title: 'Ink steer chat',
      topic: 'ai',
    },
    {
      category: 'demos',
      description:
        'Agent cursors cluster sticky notes into frames and draft a summary.',
      docHref: '/docs/board',
      slug: 'board-fairies-demo',
      tier: 'Demo',
      title: 'Board fairies',
      topic: 'ink',
    },
    {
      category: 'demos',
      description:
        'Morph a launch spec into a board, move cards or tune an agent-streamed quote, then fold it all back as tracked diffs.',
      docHref: '/docs/board',
      slug: 'doc-canvas-morph-demo',
      tier: 'Demo',
      title: 'Doc to board morph',
      topic: 'ink',
    },
    {
      category: 'demos',
      description:
        'Drag a marker to redact an offer letter, then verify the client copy.',
      docHref: '/docs/pro/slices/legal-redlines',
      slug: 'blackout-redaction-demo',
      tier: 'Demo',
      title: 'Blackout marker redaction',
      topic: 'ink',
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
      topic: 'docs',
    },
    {
      category: 'demos',
      description:
        'Scratch out words, slice paragraphs, and circle phrases with a pen.',
      docHref: '/docs/ink',
      slug: 'ink-gestures-demo',
      tier: 'Demo',
      title: 'Ink-to-action gestures',
      topic: 'ink',
    },
    {
      category: 'demos',
      description: 'Turn spoken feedback into anchored tracked suggestions.',
      docHref: '/docs/suggestion',
      slug: 'voice-suggestions-demo',
      tier: 'Demo',
      title: 'Voice-to-suggestions',
      topic: 'ai',
    },
    {
      category: 'demos',
      description:
        'Scrub a signed authorship timeline that separates typed, pasted, and AI text.',
      docHref: '/docs/suggestion',
      slug: 'writing-replay-demo',
      tier: 'Demo',
      title: 'Writing replay',
      topic: 'docs',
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
    'local-sync-demo',
    'synced-block-demo',
    'board-demo',
  ],
  governance: [
    'approvals-demo',
    'docx-demo',
    'playbook-demo',
    'agent-skills-tasks-demo',
  ],
  publishing: [
    'pagination-demo',
    'book-demo',
    'deck-demo',
    'emailpress-demo',
    'doc-audio-demo',
    'live-explainer-demo',
  ],
  workspace: [
    'context-chips-demo',
    'deep-research-demo',
    'vault-bridge-workbench-demo',
    'smart-chip-demo',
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

export function getBlockTemplate(name: TemplateAppId) {
  const template = PRO_TEMPLATES.find((item) => item.name === name);

  if (!template) throw new Error(`Missing Pro template: ${name}`);

  return template;
}

const BLOCK_SEARCH_INDEX = BLOCKS.map((block) => ({
  block,
  text: [
    block.title,
    block.description,
    block.slug,
    block.proPack ?? '',
    block.tier,
    BLOCK_TAB_LABELS[block.category].en,
    BLOCK_TAB_LABELS[block.category].cn,
  ]
    .join(' ')
    .toLowerCase(),
  title: block.title.toLowerCase(),
}));

const TEMPLATE_SEARCH_INDEX = PRO_TEMPLATES.map((template) => ({
  name: template.name,
  text: [
    template.title,
    template.name,
    template.description,
    'pro',
    BLOCK_TAB_LABELS.templates.en,
    BLOCK_TAB_LABELS.templates.cn,
  ]
    .join(' ')
    .toLowerCase(),
  title: `${template.title} ${template.name}`.toLowerCase(),
}));

export function filterBlocks(query: string): Block[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);

  return BLOCK_SEARCH_INDEX.filter((entry) =>
    terms.every((term) => entry.text.includes(term))
  )
    .map((entry) => ({
      block: entry.block,
      rank: terms.every((term) => entry.title.includes(term)) ? 0 : 1,
    }))
    .sort((a, b) => a.rank - b.rank)
    .map((entry) => entry.block);
}

export function filterBlockTemplates(query: string): TemplateAppId[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);

  return TEMPLATE_SEARCH_INDEX.filter((entry) =>
    terms.every((term) => entry.text.includes(term))
  )
    .map((entry) => ({
      name: entry.name,
      rank: terms.every((term) => entry.title.includes(term)) ? 0 : 1,
    }))
    .sort((a, b) => a.rank - b.rank)
    .map((entry) => entry.name);
}
