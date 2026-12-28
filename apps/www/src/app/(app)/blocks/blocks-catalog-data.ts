import {
  PRO_SLICES,
  type ProSliceCategory,
} from '@/app/(app)/account/account-catalog';
import type { BlockPreviewHeightTier } from '@/lib/block-frame-height';
import { isAppPreview } from '@/previews/manifest';

import type { Block } from './blocks-catalog';

// Free MIT `registry:block` editor starters (also customizable in `/create`).
export const STARTER_BLOCKS: readonly Block[] = [
  {
    category: 'starters',
    createHref: '/create?editor=editor-ai',
    description:
      'Full AI document editor with slash commands, floating and fixed toolbars, comments, and tracked suggestions.',
    docHref: '/docs/ai',
    keywords: [
      'table',
      'tables',
      'code',
      'callout',
      'mention',
      'math',
      'equation',
      'toggle',
      'media',
      'image',
      'list',
      'markdown',
      'docx',
      'export',
      'copilot',
      'drag',
    ],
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
    keywords: [
      'table',
      'tables',
      'toc',
      'list',
      'docx',
      'pdf',
      'print',
      'pagination',
    ],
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
    keywords: ['chat', 'mention', 'mentions', 'composer', 'input'],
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
    keywords: [
      'table',
      'tables',
      'gfm',
      'code',
      'list',
      'task',
      'source',
      'split',
    ],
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
    keywords: ['mention', 'mentions', 'emoji', 'attachments', 'composer'],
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
    keywords: ['rich text', 'formatting', 'list', 'link', 'form', 'cms'],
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
    keywords?: readonly string[];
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
  'live-explainer-demo': {
    category: 'publishing',
    description:
      'Interactive data-bound explainers, pricing calculators, charts, KaTeX math, and Mermaid diagrams synced two-way with Plate Board.',
    title: 'Live data-bound explainers',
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
      'Interactive table and calculated ledger workbook with XLOOKUP/PMT formulas, AI Autofill views, role-scoped portals, row automations, and CSV/XLSX import-export.',
    keywords: ['table', 'tables', 'spreadsheet', 'database'],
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
  'vault-bridge-workbench-demo': {
    description:
      'Edit a Markdown vault beside raw .md files with CloudSafe privacy, conflict reconciliation, and browser SQLite BM25 search.',
    title: 'Vault bridge workbench',
  },
};

export const SLICE_BLOCKS = PRO_SLICES.flatMap((slice): Block[] => {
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
      keywords: copy.keywords,
      previewHeight: copy.previewHeight,
      proPack: slice.name,
      slug,
      tier: 'Pro',
      title: copy.title,
    },
  ];
});

export const MIT_BLOCKS: readonly Block[] = [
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
    category: 'collaboration',
    description:
      'Two-way Git and PR docs-as-code sync with span-level diffs and secrets/link checks.',
    docHref: '/docs/markdown',
    keywords: ['git', 'gitsync', 'pr', 'mdx', 'docs as code', 'github'],
    slug: 'gitsync-demo',
    tier: 'MIT',
    title: 'Git & MDX sync',
  },
  {
    category: 'collaboration',
    description:
      'Visual three-way document merge with conflict resolution cards.',
    docHref: '/docs/diff',
    keywords: ['merge', 'conflict', 'three-way', 'diff', 'sync'],
    slug: 'merge-demo',
    tier: 'MIT',
    title: 'Three-way document merge',
  },
  {
    category: 'governance',
    description:
      'Linting, compliance guardrails, AI-slop Unslop linter, DLP, and Sentence Lens.',
    docHref: '/docs/lint',
    keywords: [
      'lint',
      'linting',
      'guardrails',
      'unslop',
      'compliance',
      'dlp',
      'finra',
      'hipaa',
      'grammarly',
      'sentence lens',
    ],
    slug: 'guardrails-demo',
    tier: 'MIT',
    title: 'Compliance guardrails',
  },
  {
    category: 'governance',
    description:
      'PR-style branch review inbox for docs and agents with metric diffs.',
    docHref: '/docs/diff',
    keywords: ['branch', 'review', 'inbox', 'pr', 'diff', 'agent', 'approval'],
    slug: 'branch-review-inbox-demo',
    tier: 'MIT',
    title: 'Branch review inbox',
  },
  {
    category: 'governance',
    description:
      'Executable runbooks with stop-line gates and required inline fields.',
    docHref: '/docs/callout',
    keywords: [
      'runbook',
      'procedure',
      'checklist',
      'incident',
      'rollback',
      'sop',
    ],
    slug: 'procedure-demo',
    tier: 'MIT',
    title: 'Executable runbooks',
  },
  {
    category: 'governance',
    description:
      'Academic and diligence citations with LaTeX, BibTeX, and a numeric claim verifier.',
    docHref: '/docs/footnote',
    keywords: [
      'citations',
      'bibtex',
      'academic',
      'apa',
      'verifier',
      'diligence',
      'footnote',
    ],
    slug: 'citations-demo',
    tier: 'MIT',
    title: 'Citations & sidenotes',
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
    category: 'workspace',
    description:
      'Tana-style supertags and typed schemas synced to a multi-doc table.',
    docHref: '/docs/workspace',
    keywords: ['supertags', 'tana', 'schema', 'tags', 'crm', 'metadata'],
    slug: 'supertags-demo',
    tier: 'MIT',
    title: 'Supertags & schemas',
  },
  {
    category: 'workspace',
    description:
      'AI intake-to-contract template with field confidence bars and mail merge.',
    docHref: '/docs/field',
    keywords: ['template', 'mail merge', 'contract', 'proposal', 'extraction'],
    slug: 'template-demo',
    tier: 'MIT',
    title: 'Templates & mail merge',
  },
  {
    category: 'workspace',
    description:
      'Role-scoped fillable contract and form fields with validation and submission.',
    docHref: '/docs/field',
    keywords: [
      'field',
      'form',
      'docusign',
      'pandadoc',
      'contract',
      'fillable',
      'lease',
    ],
    slug: 'field-demo',
    tier: 'MIT',
    title: 'Fillable contract fields',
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
    description: 'Google Docs-style multi-tab paged and pageless documents.',
    docHref: '/docs/toc',
    keywords: ['tabs', 'document tabs', 'multi-tab', 'outline', 'google docs'],
    slug: 'document-tabs-demo',
    tier: 'MIT',
    title: 'Document tabs',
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
      'Plain-text Markdown note that reveals syntax at your cursor, with clickable tasks and Live, Source, and Read modes.',
    docHref: '/docs/live-markdown',
    keywords: ['obsidian', 'bear', 'gfm', 'wikilink', 'tasks', 'source'],
    slug: 'live-markdown-demo',
    tier: 'MIT',
    title: 'Live Markdown',
  },
];
