import type { BlockTab } from './blocks-catalog';

export const BLOCKS_GALLERY_COPY = {
  cn: {
    allTemplates: '查看全部模板',
    builder: '打开编辑器构建器',
    builderShort: '构建器',
    clearFilter: '清除筛选',
    code: '代码',
    copied: '已复制',
    copyInstall: '复制安装命令',
    demoTopics: '演示主题',
    docs: '文档',
    featuredJump: '精选演示导航',
    filter: '筛选区块',
    filterPlaceholder: '筛选区块与模板',
    heading: '区块',
    matches: () => '个结果匹配',
    noMatches: (query: string) => `没有区块、演示或模板匹配 "${query}"。`,
    openDemo: '打开演示',
    pricing: 'Pro 与 Business 定价',
    pricingShort: '定价',
    quickPreview: '预览',
    source: '源码',
    subtitle: 'MIT 编辑器起步模板、UI 区块与演示，以及 Pro 应用模板。',
    subtitleDetail:
      'MIT 注册表区块一条命令安装，概念演示与 Pro 包附源码与文档。',
    tabs: '区块分类',
    templateDocs: '模板文档',
    templatePricing: 'Pro 定价',
    templatesStripTitle: '完整 Pro 应用模板',
    tryLive: '体验',
    viewSource: '查看源码',
  },
  en: {
    allTemplates: 'All templates',
    builder: 'Open editor builder',
    builderShort: 'Builder',
    clearFilter: 'Clear filter',
    code: 'Code',
    copied: 'Copied',
    copyInstall: 'Copy install command',
    demoTopics: 'Demo topics',
    docs: 'Docs',
    featuredJump: 'Jump to featured demo',
    filter: 'Filter blocks',
    filterPlaceholder: 'Filter blocks & templates',
    heading: 'Blocks',
    matches: (count: number) => (count === 1 ? 'match for' : 'matches for'),
    noMatches: (query: string) =>
      `No blocks, demos, or templates match "${query}".`,
    openDemo: 'Open demo',
    pricing: 'Pro & Business pricing',
    pricingShort: 'Pricing',
    quickPreview: 'Preview',
    source: 'Source',
    subtitle:
      'MIT editor starters, UI blocks, and demos, plus Pro app templates.',
    subtitleDetail:
      'Install MIT registry blocks with one command, or explore demos and Pro packs.',
    tabs: 'Block categories',
    templateDocs: 'Template docs',
    templatePricing: 'Pro pricing',
    templatesStripTitle: 'Full-stack Pro app templates',
    tryLive: 'Try live',
    viewSource: 'View source',
  },
} as const;

export type BlocksLocale = keyof typeof BLOCKS_GALLERY_COPY;

export const TAB_DESCRIPTIONS: Readonly<
  Record<BlocksLocale, Readonly<Partial<Record<BlockTab, string>>>>
> = {
  cn: {
    demos: '基于 Plate 构建的纯源码原型，可在线预览并查看代码。',
    starters:
      '六个免费 MIT 编辑器起步模板，一条命令安装或在构建器中自定义样式与基座。',
    templates:
      '三个完整的 Plate Pro 应用模板（Plate Space、Paper 与 Plate Agent），可直接克隆上线。',
  },
  en: {
    demos:
      'Source-only prototypes built with Plate. Preview each one live, then read the code.',
    starters:
      'Six free MIT editor starters you can install with one command or customize in the builder.',
    templates:
      'Three full Plate Pro app templates (Plate Space, Paper, and Plate Agent) you can clone and ship.',
  },
};
