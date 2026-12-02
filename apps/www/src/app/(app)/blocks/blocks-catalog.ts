import {
  PRO_SLICES,
  PRO_TEMPLATES,
  type ProSliceCategory,
} from '@/app/(app)/account/account-catalog';

export type BlockTier = 'Business' | 'MIT' | 'Pro';

type LocalizedLabel = { cn: string; en: string };

export const BLOCK_CATEGORIES: readonly ProSliceCategory[] = [
  'collaboration',
  'workspace',
  'governance',
  'publishing',
];

export const BLOCK_CATEGORY_LABELS: Record<ProSliceCategory, LocalizedLabel> = {
  collaboration: { cn: '协作', en: 'Collaboration' },
  governance: { cn: '治理', en: 'Governance' },
  publishing: { cn: '发布', en: 'Publishing' },
  workspace: { cn: '工作区', en: 'Workspace' },
};

export const BLOCK_TIERS: readonly BlockTier[] = ['MIT', 'Pro', 'Business'];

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

const BLOCK_DOMAINS: Partial<Record<string, LocalizedLabel>> = {
  approvals: { cn: '审批', en: 'Sign-off' },
  'board-workspace': { cn: '画布', en: 'Canvas' },
  'change-requests': { cn: '修订', en: 'Redlines' },
  citations: { cn: '学术', en: 'Research' },
  'context-chips': { cn: 'AI 上下文', en: 'AI context' },
  'database-block': { cn: '数据', en: 'Records' },
  deck: { cn: '幻灯片', en: 'Slides' },
  'document-tabs': { cn: '文档', en: 'Docs' },
  emailpress: { cn: '邮件', en: 'Email' },
  'floating-discussion': { cn: '评审', en: 'Review' },
  gitsync: { cn: 'Git', en: 'Git' },
  guardrails: { cn: '合规', en: 'Compliance' },
  'ink-loop': { cn: '手写', en: 'Handwriting' },
  playbooks: { cn: '法务', en: 'Legal' },
  procedures: { cn: '运营', en: 'Operations' },
  'smart-chips': { cn: '集成', en: 'Integrations' },
  sources: { cn: '知识库', en: 'Knowledge' },
  'synced-block': { cn: '同步', en: 'Loop' },
  templates: { cn: '邮件合并', en: 'Mail-merge' },
};

export const BLOCK_DEMOS = PRO_SLICES.flatMap((slice) => {
  if (!slice.demoHref) return [];

  const tiers: readonly BlockTier[] = BUSINESS_SLICE_NAMES.has(slice.name)
    ? ['MIT', 'Pro', 'Business']
    : ['MIT', 'Pro'];

  return [
    {
      category: slice.category,
      demoHref: slice.demoHref,
      description: slice.description,
      docHref: slice.docHref,
      domain:
        BLOCK_DOMAINS[slice.name] ?? BLOCK_CATEGORY_LABELS[slice.category],
      name: slice.name,
      packageName: `@plate-pro/${slice.name}`,
      tiers,
      title: slice.title,
    },
  ];
});

export type BlockDemo = (typeof BLOCK_DEMOS)[number];

export function getBlockTemplate(name: 'paper' | 'potion') {
  const template = PRO_TEMPLATES.find((item) => item.name === name);

  if (!template) throw new Error(`Missing Pro template: ${name}`);

  return template;
}
