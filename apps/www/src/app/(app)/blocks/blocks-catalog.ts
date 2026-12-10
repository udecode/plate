import {
  PRO_SLICES,
  PRO_TEMPLATES,
  type ProSliceCategory,
} from '@/app/(app)/account/account-catalog';
import type { BlockPreviewHeightTier } from '@/lib/block-frame-height';
import { isAppPreview } from '@/previews';

export type BlockTier = 'Business' | 'MIT' | 'Pro';

export type BlockTab = 'featured' | 'templates' | ProSliceCategory;

export type Block = {
  category: ProSliceCategory;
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
  'workspace',
  'collaboration',
  'governance',
  'publishing',
  'templates',
];

export const BLOCK_TAB_LABELS: Record<BlockTab, { cn: string; en: string }> = {
  collaboration: { cn: '协作', en: 'Collaboration' },
  featured: { cn: '精选', en: 'Featured' },
  governance: { cn: '治理', en: 'Governance' },
  publishing: { cn: '发布', en: 'Publishing' },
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
  const slug = slice.demoHref?.replace('/blocks/', '');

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

const MIT_BLOCKS: Block[] = [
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

export const BLOCKS = dedupeBlocksBySlug([...SLICE_BLOCKS, ...MIT_BLOCKS]);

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
  'live-explainer-demo',
  'mcp-app-artifact-demo',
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
