import type { BlockTab } from './blocks-catalog';

export const BLOCKS_GALLERY_COPY = {
  cn: {
    builder: '打开编辑器构建器',
    builderShort: '构建器',
    clearFilter: '清除筛选',
    demoTopics: '演示主题',
    filter: '筛选区块',
    filterPlaceholder: '筛选区块与模板',
    heading: '区块',
    matches: () => '个结果匹配',
    noMatches: (query: string) => `没有区块、演示或模板匹配 "${query}"。`,
    pricing: 'Pro 与 Business 定价',
    pricingShort: '定价',
    subtitle: 'MIT 编辑器起步模板、UI 区块与演示，以及 Pro 应用模板。',
    subtitleDetail: '注册表区块一条命令安装，概念演示附源码。',
    tabs: '区块分类',
    templateDocs: '模板文档',
    templatePricing: 'Pro 定价',
  },
  en: {
    builder: 'Open editor builder',
    builderShort: 'Builder',
    clearFilter: 'Clear filter',
    demoTopics: 'Demo topics',
    filter: 'Filter blocks',
    filterPlaceholder: 'Filter blocks & templates',
    heading: 'Blocks',
    matches: (count: number) => (count === 1 ? 'match for' : 'matches for'),
    noMatches: (query: string) =>
      `No blocks, demos, or templates match "${query}".`,
    pricing: 'Pro & Business pricing',
    pricingShort: 'Pricing',
    subtitle:
      'MIT editor starters, UI blocks, and demos, plus Pro app templates.',
    subtitleDetail:
      'Install registry blocks with one command, or inspect concept source.',
    tabs: 'Block categories',
    templateDocs: 'Template docs',
    templatePricing: 'Pro pricing',
  },
} as const;

export type BlocksLocale = keyof typeof BLOCKS_GALLERY_COPY;

export const TAB_DESCRIPTIONS: Readonly<
  Record<BlocksLocale, Readonly<Partial<Record<BlockTab, string>>>>
> = {
  cn: {
    demos:
      '基于 Plate 构建的概念原型。标有 Demo 的条目仅提供在线预览与源码查看；MIT 起步模板与区块 UI 演示均支持一条命令免费安装。',
    starters:
      '六个免费 MIT 编辑器起步模板，一条命令安装或在构建器中自定义样式与基座。',
    templates:
      '三个完整的 Plate Pro 应用模板（Plate Space、Paper 与 Plate Agent），可直接克隆上线。',
  },
  en: {
    demos:
      'Concept prototypes built with Plate. Demo-badged items are source-only, so you can preview them live and inspect the code. MIT starters and block UI demos install free with one command.',
    starters:
      'Six free MIT editor starters you can install with one command or customize in the builder.',
    templates:
      'Three full Plate Pro app templates (Plate Space, Paper, and Plate Agent) you can clone and ship.',
  },
};
