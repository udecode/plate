import {
  PRO_TEMPLATES,
  type ProSliceCategory,
} from '@/app/(app)/account/account-catalog';
import type { BlockPreviewHeightTier } from '@/lib/block-frame-height';
import type { TemplateAppId } from '@/lib/template-demos';

import {
  MIT_BLOCKS,
  SLICE_BLOCKS,
  STARTER_BLOCKS,
} from './blocks-catalog-data';
import { CONCEPT_DEMOS } from './blocks-catalog-demos';
import { createBlocksCatalogSearch } from './blocks-catalog-search';

export type { GallerySearchGroup } from './blocks-catalog-search';

export type BlockTier = 'Demo' | 'MIT' | 'Pro';

export type BlockCategory = 'demos' | 'starters' | ProSliceCategory;

export type BlockTab = 'featured' | 'templates' | BlockCategory;

export type Block = {
  category: BlockCategory;
  createHref?: string;
  description: string;
  docHref: string;
  keywords?: readonly string[];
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
    'gitsync-demo',
    'merge-demo',
    'local-sync-demo',
    'synced-block-demo',
    'board-demo',
    'pins-demo',
  ],
  governance: [
    'guardrails-demo',
    'approvals-demo',
    'branch-review-inbox-demo',
    'docx-demo',
    'procedure-demo',
    'citations-demo',
    'playbook-demo',
    'agent-skills-tasks-demo',
  ],
  publishing: [
    'pagination-demo',
    'document-tabs-demo',
    'book-demo',
    'live-markdown-demo',
    'deck-demo',
    'emailpress-demo',
    'doc-audio-demo',
    'live-explainer-demo',
  ],
  workspace: [
    'context-chips-demo',
    'supertags-demo',
    'template-demo',
    'field-demo',
    'deep-research-demo',
    'vault-bridge-workbench-demo',
    'smart-chip-demo',
    'agent-starter-demo',
    'records-demo',
    'mcp-app-artifact-demo',
  ],
};

export const FEATURED_SLUGS = [
  'book-demo',
  'magic-ink-demo',
  'doc-canvas-morph-demo',
  'guardrails-demo',
  'sql-notebook-demo',
  'live-markdown-demo',
] as const;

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

export const searchBlocksCatalog = createBlocksCatalogSearch({
  blocks: BLOCKS,
  tabLabels: BLOCK_TAB_LABELS,
  templates: PRO_TEMPLATES,
});
