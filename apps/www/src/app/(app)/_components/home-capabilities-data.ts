import type { HomeLocale } from './home-apps';

export type CapabilityId =
  | 'ai'
  | 'canvas'
  | 'collaboration'
  | 'export'
  | 'guardrails'
  | 'tables';

export const CAPABILITIES_COPY = {
  cn: {
    bases: {
      browseBlocks: '浏览区块',
      copy: '复制',
      description:
        '复制即拥有的 shadcn UI，默认基于 ui-sdk，也支持 Base UI 与 Radix。',
      openBuilder: '打开构建器',
      title: '注册表与基座',
    },
    closing: {
      compare: '编辑器架构对比',
      getStarted: '开始使用',
      lead: '免费 MIT 起步。Pro 与 Business 均可自托管，零 Plate 托管、零客户 PII。',
      pricing: '定价',
    },
    demo: '在线演示',
    description: '生产级能力，可直接打开、查看并复制到你的代码库。',
    docs: '文档',
    eyebrow: 'Plate 能力',
    heading: '为真实的文档应用而构建',
  },
  en: {
    bases: {
      browseBlocks: 'Browse blocks',
      copy: 'Copy',
      description:
        'Copy-owned shadcn UI on ui-sdk (default), Base UI, or Radix.',
      openBuilder: 'Open builder',
      title: 'Registry & Bases',
    },
    closing: {
      compare: 'Compare editor architectures',
      getStarted: 'Get Started',
      lead: 'Start free on MIT. Pro and Business run on your own servers with zero Plate hosting and zero customer PII.',
      pricing: 'Pricing',
    },
    demo: 'Live demo',
    description:
      'Production capabilities you can open, inspect, and copy directly into your codebase.',
    docs: 'Docs',
    eyebrow: 'Plate capabilities',
    heading: 'Built for real document apps',
  },
} as const;

/** Column spans on the six-column bento, in reading order. */
export const CAPABILITY_SPANS: Record<CapabilityId, string> = {
  ai: 'lg:col-span-3',
  canvas: 'lg:col-span-2',
  collaboration: 'lg:col-span-3',
  export: 'lg:col-span-2',
  guardrails: 'lg:col-span-2',
  tables: 'lg:col-span-3',
};

export const CAPABILITIES: ReadonlyArray<{
  demo: string;
  description: Record<HomeLocale, string>;
  docs: ReadonlyArray<{
    label?: Record<HomeLocale, string> | string;
    path: string;
  }>;
  id: CapabilityId;
  title: Record<HomeLocale, string>;
}> = [
  {
    demo: '/blocks/agent-starter-demo',
    description: {
      cn: '流式 AI 编辑以可追踪建议落地，智能体还能在文档中嵌入 Live Blocks 与沙箱化 MCP Apps。',
      en: 'Streaming AI edits land as tracked suggestions, and agents embed Live Blocks and sandboxed MCP Apps.',
    },
    docs: [
      { path: '/docs/ai' },
      { label: 'Live Blocks', path: '/docs/live-block' },
    ],
    id: 'ai',
    title: {
      cn: 'AI 智能体、Live Blocks 与 MCP Apps',
      en: 'AI Agents, Live Blocks & MCP Apps',
    },
  },
  {
    demo: '/blocks/collaboration-demo',
    description: {
      cn: 'MIT 原生同步、在线光标与离线重放，另含 Pro Cloudflare DO 房间与端到端加密中继。',
      en: 'MIT native sync, presence cursors, offline replay, plus Pro Cloudflare DO rooms and E2EE relays.',
    },
    docs: [
      { path: '/docs/sync' },
      {
        label: { cn: '本地同步', en: 'Local sync' },
        path: '/docs/local-sync',
      },
    ],
    id: 'collaboration',
    title: { cn: '实时协作与 E2EE', en: 'Real-time Sync & E2EE' },
  },
  {
    demo: '/blocks/guardrails-demo',
    description: {
      cn: '抗规避的违规用语检查、带校验和的 DLP 检测器与一键内联修复。',
      en: 'Evasion-resistant banned-claim linting, checksummed DLP detectors, and one-click inline fixes.',
    },
    docs: [{ path: '/docs/lint' }],
    id: 'guardrails',
    title: { cn: '合规护栏', en: 'Compliance Guardrails' },
  },
  {
    demo: '/blocks/emailpress-demo',
    description: {
      cn: '一次编写，输出 Outlook/Gmail 邮件 HTML、DOCX、Markdown 与 Business 合规 PDF。',
      en: 'Write once and export to Outlook/Gmail HTML, DOCX, Markdown, and Business compliance PDFs.',
    },
    docs: [
      { path: '/docs/serializing' },
      {
        label: { cn: '合规 PDF', en: 'Compliance PDF' },
        path: '/docs/business/compliance-pdf',
      },
    ],
    id: 'export',
    title: {
      cn: 'EmailPress 与多格式导出',
      en: 'EmailPress & Multi-Format Export',
    },
  },
  {
    demo: '/blocks/board-demo',
    description: {
      cn: '嵌入文档的无限白板，以及始终锚定文本的手写批注。',
      en: 'An infinite whiteboard inside the document, plus pen markup that stays anchored to text.',
    },
    docs: [
      { label: 'Board', path: '/docs/board' },
      { label: 'Ink', path: '/docs/ink' },
    ],
    id: 'canvas',
    title: { cn: 'Board 白板与 Ink 手写', en: 'Board & Ink Canvas' },
  },
  {
    demo: '/blocks/vault-bridge-workbench-demo',
    description: {
      cn: '本地优先的多文档工作区，含类型化表格、同步区块，以及与真实 .md 文件双向同步的 Markdown 库。',
      en: 'Local-first multi-doc workspaces with typed tables, synced blocks, and a vault that two-way syncs real .md files.',
    },
    docs: [
      { label: { cn: '工作区', en: 'Workspace' }, path: '/docs/workspace' },
      { label: 'Markdown', path: '/docs/markdown' },
    ],
    id: 'tables',
    title: {
      cn: '工作区、表格与 Markdown 库',
      en: 'Workspace, Tables & Markdown Vault',
    },
  },
];
