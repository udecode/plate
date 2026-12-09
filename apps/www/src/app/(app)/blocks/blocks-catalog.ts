import {
  PRO_SLICES,
  PRO_TEMPLATES,
  type ProSliceCategory,
} from '@/app/(app)/account/account-catalog';
import type { BlockPreviewHeightTier } from '@/lib/block-frame-height';

export type BlockTier = 'Business' | 'MIT' | 'Pro';

export type BlockTab = 'featured' | 'templates' | 'viral' | ProSliceCategory;

export type Block = {
  category: 'viral' | ProSliceCategory;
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

// Gallery copy per live `/blocks/<slug>` route. Every slug must be a registry
// example so the iframe route and `/api/registry-source/<slug>` both resolve.
const SLICE_BLOCK_COPY: Record<
  string,
  {
    description: string;
    previewHeight?: Exclude<BlockPreviewHeightTier, 'default'>;
    title: string;
  }
> = {
  'approvals-demo': {
    description:
      'Sections lock on sign-off, edits ask for a fresh one, and the agent waits for approval.',
    title: 'Formal approvals',
  },
  'agent-canvas-demo': {
    description:
      'Chat beside a three-mode Doc, Board and Budget Table canvas with ink steering and board fairies.',
    title: 'Agent canvas',
  },
  'agent-composer-demo': {
    description:
      'A rich prompt editor with live Markdown styling, $ skills, # PR and issue refs, Tab-fill slots and Queue & Steer.',
    title: 'Agent composer',
  },
  'agent-projects-memory-demo': {
    description:
      'Switch projects, confirm or forget what the agent remembers, chat in Incognito, and fork a thread from any checkpoint.',
    title: 'Agent projects & memory',
  },
  'board-demo': {
    description:
      'A whiteboard with notes, shapes, arrows, frames and pen strokes.',
    title: 'Board',
  },
  'branch-review-inbox-demo': {
    description:
      'Review multi-doc agent branch diffs across a folder tree, enforce write-scope limits, run locked-clause-safe find and replace, and merge approved files atomically.',
    previewHeight: 'tall',
    title: 'Branch review inbox',
  },
  'doc-audio-demo': {
    description:
      'Listen to a document read aloud with synced highlighting, generate a 2-speaker audio overview, and dictate with live voice commands.',
    title: 'Document audio & voice',
  },
  'agent-skills-tasks-demo': {
    description:
      'Write reusable agent skills, schedule recurring tasks that land as tracked changes, and approve each tool call before it runs.',
    title: 'Agent skills, tasks & approvals',
  },
  'deep-research-demo': {
    description:
      'Run a research plan that drafts a cited brief, where every [1] pill opens the exact quote it was verified against.',
    title: 'Deep research & verified citations',
  },
  'doc-share-demo': {
    description:
      'Switch Owner, Editor, Commenter and Viewer roles with suggest-only locks, expiring guest links, comment tasks, named versions and two-doc compare.',
    title: 'Document share & review',
  },
  'supertags-demo': {
    description:
      'Attach reusable #supertags with inherited typed properties, edit live .base Table, Board, and Cards views, evaluate bounded /= rollups, and trigger /button workspace actions.',
    title: 'Workspace supertags & .base',
  },
  'workspace-migrator-demo': {
    description:
      'Drop a Notion ZIP, Obsidian vault, Logseq graph, Evernote .enex, Confluence dump, or .docx folder to migrate into clean .md + Records with rewritten [[wikilinks]], Loss & Fidelity Ledger, and CloudSafe quarantine.',
    title: 'Workspace migrator',
  },
  'chat-doc-artifact-demo': {
    description:
      'Split-screen AI chat beside co-editable Docs, Plans and Code with tracked diffs and turn rewind.',
    title: 'Chat doc artifact',
  },
  'citations-demo': {
    description:
      'Margin sidenotes, cross-references and BibTeX/CSL bibliographies.',
    previewHeight: 'compact',
    title: 'Citations & sidenotes',
  },
  'context-chips-demo': {
    description:
      'An AI composer with @ context chips, slash commands and a Cmd+K bar.',
    previewHeight: 'compact',
    title: 'Context chips & command bar',
  },
  'database-portal-demo': {
    description:
      'Role-scoped vendor, approver and conditional intake portals over one live Plate database.',
    title: 'Database portals',
  },
  'deck-demo': {
    description:
      'Edit slides inline on a 16:9 stage, restyle with themes or Shuffle, pin review comments, sketch with Ink, run Slide Agent readability fixes, then present with speaker notes.',
    title: 'Deck',
  },
  'discussion-demo': {
    description: "Review each block's comments and suggestions in the margin.",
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
    previewHeight: 'tall',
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
  'mcp-app-artifact-demo': {
    description:
      'An MCP Apps widget sandboxed inside chat, with scoped chips and a live content-security shield.',
    title: 'MCP Apps sandbox',
  },
  'meeting-to-spec-demo': {
    description:
      'Turn shorthand call notes into a tracked spec: bold anchors stay, and wikilinks and backlinks appear.',
    title: 'Meeting to spec',
  },
  'mobile-diff-demo': {
    description:
      'Review tracked suggestions on mobile: swipe right to accept, left to reject.',
    title: 'Swipe-to-accept diff',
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
      'A quote workbook that reprices live through XLOOKUP, INDEX/MATCH and PMT.',
    previewHeight: 'tall',
    title: 'Records & calculated ledger',
  },
  'reference-demo': {
    description:
      'Wikilinks, a rename-safe backlinks panel and hover transclusion.',
    previewHeight: 'compact',
    title: 'References & backlinks',
  },
  'row-automations-demo': {
    description:
      'Row action buttons with disable rules, status triggers, schedules and scoped update requests.',
    title: 'Row automations',
  },
  'smart-chip-demo': {
    description:
      'Live GitHub, Linear, HubSpot and Salesforce chips with per-viewer access and guarded write-back.',
    title: 'Smart chips',
  },
  'synced-block-demo': {
    description:
      'Share one launch gate, vote and tracker between two documents.',
    previewHeight: 'tall',
    title: 'Synced blocks',
  },
  'agent-starter-demo': {
    description:
      'Agent workspace with a rich prompt editor, ask-user cards and live Docs, Board, Ink and Table artifacts.',
    title: 'Plate Agent starter workspace',
  },
  'table-io-demo': {
    description:
      'Import CSV, Airtable and formula .xlsx files with primary-key merge diffs and styled workbook export.',
    previewHeight: 'tall',
    title: 'Table import & XLSX export',
  },
  'template-demo': {
    description:
      'Typed variables, conditional clauses, intake forms and mail-merge.',
    previewHeight: 'compact',
    title: 'Locked templates & intake',
  },
};

// Extra demos a slice ships beside its `demoHref`. They inherit the owning
// slice's category, docs and tier.
const SLICE_COMPANION_SLUGS: Partial<Record<string, readonly string[]>> = {
  'board-workspace': ['agent-canvas-demo'],
  'context-chips': ['agent-composer-demo'],
  'database-block': [
    'database-portal-demo',
    'row-automations-demo',
    'table-io-demo',
  ],
};

const SLICE_BLOCKS = PRO_SLICES.flatMap((slice): Block[] => {
  const primary = slice.demoHref?.replace('/blocks/', '');
  const slugs = [
    ...(primary ? [primary] : []),
    ...(SLICE_COMPANION_SLUGS[slice.name] ?? []),
  ];

  return slugs.flatMap((slug): Block[] => {
    const copy = SLICE_BLOCK_COPY[slug];

    if (!copy) return [];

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
    description:
      'Play or scrub a 60-fps spotlight tour that stays locked to live text, a toolbar button and a block while you type or scroll.',
    docHref: '/docs/timeline',
    previewHeight: 'compact' as const,
    slug: 'timeline-demo',
    title: 'Timeline spotlight tour',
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
    previewHeight: 'compact' as const,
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
      'An interactive pricing calculator and launch checklist rendered from sanitized JSON specs, with shared state and streamed AI updates.',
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
      'Flip and edit all 61 chapters of Pride and Prejudice in one live 700-page Plate document with 3D corner drag, fore-edge page scrubber, and live cross-book reflow.',
    docHref: '/docs/pagination',
    slug: 'book-demo',
    title: 'Live Book Studio',
  },
  {
    description:
      'Scrub, bookmark and diff an AI artifact, share a redacted link, and remix any version in one click.',
    docHref: '/docs/diff',
    slug: 'artifact-fork-remix-demo',
    title: 'Artifact Fork & Remix',
  },
  {
    description:
      'Edit real .md files in Plate while an agent edits the same vault on disk: 3-way merge, CloudSafe privacy and conflict sidecars.',
    docHref: '/docs/markdown',
    slug: 'markdown-vault-bridge-demo',
    title: 'Markdown Vault Bridge',
  },
  {
    description:
      'Search a release workspace with SQLite in the browser: live BM25 snippets, facet filters, keyset pages and a budget rollup that moves as you edit.',
    docHref: '/docs/workspace',
    slug: 'workspace-query-demo',
    title: 'Workspace Query',
  },
  {
    description:
      'Scratch out or circle parts of an AI response with red ink, then tap Steer for scoped tracked diffs.',
    docHref: '/docs/ink',
    slug: 'ink-steer-chat-demo',
    title: 'Ink steer chat',
  },
  {
    description:
      'Stream a live calculated budget table into AI chat and morph it into a Timeline or Chart.',
    docHref: '/docs/table',
    previewHeight: 'tall' as const,
    slug: 'chat-table-morph-demo',
    title: 'Chat table morph',
  },
  {
    description:
      'Click any preview element to drop it into the prompt editor as a chip and apply validated AI patches.',
    docHref: '/docs/prompt-editor',
    slug: 'element-pick-composer-demo',
    title: 'Element pick composer',
  },
].map((block): Block => ({ ...block, category: 'viral', tier: 'MIT' }));

// Open-source demos that belong beside a Pro category rather than in Viral.
const MIT_BLOCKS: Block[] = [
  {
    category: 'workspace',
    description:
      'Chat composer with @ context chips, Tab inline ghost completion, reply quoting, and Queue & Steer.',
    docHref: '/docs/prompt-editor',
    previewHeight: 'compact',
    slug: 'prompt-editor-demo',
    tier: 'MIT',
    title: 'Prompt editor',
  },
  {
    category: 'workspace',
    description:
      'Edit a Markdown vault beside its raw files, with private notes kept off the cloud, agent diffs and .conflict files.',
    docHref: '/docs/workspace',
    slug: 'vault-bridge-workbench-demo',
    tier: 'MIT',
    title: 'Vault bridge workbench',
  },
  {
    category: 'workspace',
    description:
      'A docked AI drawer that follows the active page, clamps approval modes to page grants, and previews scheduled edits as tracked diffs.',
    docHref: '/docs/suggestion',
    slug: 'workspace-ai-chat-demo',
    tier: 'MIT',
    title: 'Workspace AI chat',
  },
  {
    category: 'workspace',
    description:
      'Inline block tabs, refreshable AI blocks with tracked diffs, toggle headings, and CloudSafe page AI chrome.',
    docHref: '/docs/ai',
    slug: 'inline-tabs-ai-block-demo',
    tier: 'MIT',
    title: 'Inline tabs & AI block',
  },
  {
    category: 'workspace',
    description:
      'Reactive BYOK AI Autofill columns, multi-source Linked Views, an executive Dashboard, Feed and Map, conditional color rules and monotonic auto-IDs.',
    docHref: '/docs/table',
    previewHeight: 'tall',
    slug: 'ai-autofill-views-demo',
    tier: 'MIT',
    title: 'AI autofill & linked views',
  },
  {
    category: 'workspace',
    description:
      'A typed JSON postMessage bridge drives a native toolbar, keyboard insets and read-only locks, and restores the draft after a WebView reload.',
    docHref: '/docs/mobile',
    previewHeight: 'tall',
    slug: 'mobile-webview-bridge-demo',
    tier: 'MIT',
    title: 'Mobile WebView bridge',
  },
  {
    category: 'publishing',
    description:
      'A paged contract with per-section headers and footers, section breaks, a Pageless toggle, watermarks, legal line numbers, bookmarks, and inline captions with cross-references.',
    docHref: '/docs/pagination',
    previewHeight: 'tall',
    slug: 'page-chrome-demo',
    tier: 'MIT',
    title: 'Page chrome & pagination',
  },
  {
    category: 'publishing',
    description:
      'Toggle spaces, non-breaking spaces, tabs, line breaks, and page or section breaks with zero layout shift or clipboard leakage.',
    docHref: '/docs/non-printing',
    slug: 'non-printing-demo',
    tier: 'MIT',
    title: 'Non-printing characters',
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
    category: 'workspace',
    description:
      "Insert status pills and reusable Building Blocks, then match another doc's format or writing style as tracked suggestions.",
    docHref: '/docs/format-blocks',
    slug: 'format-blocks-demo',
    tier: 'MIT',
    title: 'Format blocks & status pills',
  },
];

export const BLOCKS = [...SLICE_BLOCKS, ...MIT_BLOCKS, ...VIRAL_BLOCKS];

// Slugs that open their category tab ahead of catalog order, so flagship demos
// sit above the "Show more" fold.
const CATEGORY_LEAD_SLUGS: Partial<Record<BlockTab, readonly string[]>> = {
  collaboration: ['board-demo', 'doc-share-demo', 'local-sync-demo'],
  publishing: ['page-chrome-demo', 'non-printing-demo', 'doc-audio-demo'],
  workspace: [
    'agent-starter-demo',
    'deep-research-demo',
    'agent-projects-memory-demo',
    'inline-tabs-ai-block-demo',
    'ai-autofill-views-demo',
    'mobile-webview-bridge-demo',
  ],
};

const FEATURED_SLUGS = [
  'agent-starter-demo',
  'records-demo',
  'live-explainer-demo',
  'mcp-app-artifact-demo',
  'board-demo',
  'ink-steer-chat-demo',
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
