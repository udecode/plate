import { GlobeIcon, MonitorIcon, SmartphoneIcon } from 'lucide-react';

export type TemplateActions = ReadonlyArray<{ href: string; label: string }>;

export const COPY = {
  cn: {
    agent: {
      actions: [
        { href: '/cn/docs/pro/templates', label: '模板文档' },
        { href: '/cn/pricing?from=agent#pro-deliverables', label: 'Pro 定价' },
      ],
      features: [
        'PromptEditor 富文本输入',
        '实时文档、白板、手写与表格',
        'Live Blocks 实时区块',
        '沙箱化 MCP Apps',
      ],
      subtitle:
        '基于 Next.js 16 和 AI SDK 的 Web 工作区。与智能体对话，直接编辑它生成的内容。',
    },
    earlyPreview: '早期预览',
    inspectPhone: '查看 iPhone',
    paper: {
      actions: [
        { href: '/cn/docs/pro/templates', label: '模板文档' },
        { href: '/cn/pricing?from=paper#pro-deliverables', label: 'Pro 定价' },
      ],
      features: [
        '原生 DOM 分页',
        '标尺与页边距',
        '多作者修订与评论',
        'DOCX 往返与 PDF 导出',
      ],
      subtitle:
        '在浏览器中起草、审阅和导出文档。编辑时就能看到每一页的打印效果。',
    },
    space: {
      actions: [
        { href: '/cn/docs/pro/templates', label: '模板文档' },
        { href: '/cn/pricing?from=space#pro-deliverables', label: 'Pro 定价' },
      ],
      platforms: [
        {
          detail:
            'TanStack Start 运行在 Cloudflare Workers 上，使用 D1 存储，借助 Durable Objects 实时同步。',
          earlyPreview: false,
          icon: GlobeIcon,
          name: '网页端',
        },
        {
          detail:
            '基于 Electron 45.7 的轻量桌面包装器，封装已部署的 Space 网页端，支持原生菜单、@electron/fuses 与 space:// 深度链接。',
          earlyPreview: true,
          icon: MonitorIcon,
          name: '桌面端',
        },
        {
          detail:
            '基于 Expo SDK 58 的 iOS 与 Android 伴随应用，内置离线 SQLite、Better Auth、Face ID 锁定、Durable Object 同步与离线 Plate WebView 编辑器。',
          earlyPreview: true,
          icon: SmartphoneIcon,
          name: '移动端',
        },
      ],
      phoneTitle: 'Plate Space · iPhone（早期预览）',
      preview: '放大查看 Plate Space 的 iPhone 早期预览编辑器',
      subtitle:
        '网页端 AI 协作工作区，支持嵌套页面、数据库与实时同步；仓库同时包含早期预览版桌面端与移动端伴随应用。',
    },
    tryLive: '在线体验',
    tryWeb: '体验网页版',
  },
  en: {
    agent: {
      actions: [
        { href: '/docs/pro/templates', label: 'Template docs' },
        { href: '/pricing?from=agent#pro-deliverables', label: 'Pro pricing' },
      ],
      features: [
        'Rich PromptEditor input',
        'Live docs, boards, ink & tables',
        'Live Blocks',
        'Sandboxed MCP Apps',
      ],
      subtitle:
        'Chat with an agent and edit its work side by side in a web app built with Next.js 16 and AI SDK.',
    },
    earlyPreview: 'Early preview',
    inspectPhone: 'Inspect',
    paper: {
      actions: [
        { href: '/docs/pro/templates', label: 'Template docs' },
        { href: '/pricing?from=paper#pro-deliverables', label: 'Pro pricing' },
      ],
      features: [
        'Native DOM pagination',
        'Ruler & page margins',
        'Suggestions & comments',
        'DOCX round-trip & PDF export',
      ],
      subtitle:
        'Draft, review, and export documents in the browser. See how each page will print as you write.',
    },
    space: {
      actions: [
        { href: '/docs/pro/templates', label: 'Template docs' },
        { href: '/pricing?from=space#pro-deliverables', label: 'Pro pricing' },
      ],
      platforms: [
        {
          detail:
            'TanStack Start on Cloudflare Workers, with D1 storage and real-time sync via Durable Objects.',
          earlyPreview: false,
          icon: GlobeIcon,
          name: 'Web',
        },
        {
          detail:
            'Thin Electron 45.7 wrapper around your deployed Space web app, with native menus, @electron/fuses, and space:// deep links.',
          earlyPreview: true,
          icon: MonitorIcon,
          name: 'Desktop',
        },
        {
          detail:
            'Expo SDK 58 companion for iOS and Android with offline SQLite, Better Auth, Face ID lock, Durable Object sync, and a bundled Plate WebView editor.',
          earlyPreview: true,
          icon: SmartphoneIcon,
          name: 'Mobile',
        },
      ],
      phoneTitle: 'Plate Space · iPhone (Early preview)',
      preview: 'Enlarge the Plate Space iPhone early preview editor',
      subtitle:
        'A web AI workspace for nested pages, databases, and real-time sync, with desktop and mobile companions in Early preview.',
    },
    tryLive: 'Try live',
    tryWeb: 'Try web app',
  },
} as const;
