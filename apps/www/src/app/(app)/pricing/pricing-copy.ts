import {
  BUSINESS_CANARY_COUNT,
  BUSINESS_MODULE_COUNT,
  getTierBadge,
  PRICING_FAQ,
  type PricingTier,
  type PricingTierId,
  PRO_SKILL_COUNT,
  PRO_SLICE_COUNT,
} from '@/lib/pricing';

import type { PricingLocale } from './pricing-cta';

export type TierCopy = Pick<
  PricingTier,
  | 'badge'
  | 'cardDescription'
  | 'cardHighlights'
  | 'cardHighlightsIntro'
  | 'cardPreviewHighlight'
>;

export const CN_TIERS: Record<PricingTierId, TierCopy> = {
  business: {
    badge: getTierBadge('business', 'cn'),
    cardDescription: '服务端安全包、合规 PDF 与越权探针 CI。',
    cardHighlights: [
      `${BUSINESS_MODULE_COUNT} 个 @plate-business/* 安全包`,
      '持续 plate verify CI 与 SARIF',
      '零网络合规 PDF 导出',
      '预付年付发票与 PO',
      '安全加固技能与持续更新',
      `${BUSINESS_CANARY_COUNT} 项可用安全检查`,
    ],
    cardHighlightsIntro: '包含 Pro 全部内容，外加：',
  },
  enterprise: {
    cardDescription: '面向外包机构、AI 应用平台与多法人企业。',
    cardHighlights: [
      'OEM 与客户源码再分发',
      '多实体组织授权范围',
      '定制 MSA、DPA 与安全问卷',
      'Net-30 / 电汇、LTS 与 SLA',
      '可选离线 CI 交付',
    ],
    cardHighlightsIntro: '包含 Business 全部内容，外加：',
  },
  free: {
    cardDescription: '完整的富文本编辑器、插件与复制式 UI 套件。',
    cardHighlights: [
      '全部 platejs 包与编解码器',
      '复制式 shadcn Plate UI 套件',
      'BYOK AI 与 WebMCP 钩子',
      '可自托管的实时同步',
      '编程智能体技能与 /llms.txt',
    ],
    cardHighlightsIntro: '包含：',
  },
  pro: {
    badge: getTierBadge('pro', 'cn'),
    cardDescription: `3 个 Web 应用模板、${PRO_SLICE_COUNT} 个源码包与部署技能。`,
    cardHighlights: [
      'Space、Paper 与 Agent 网页版',
      `${PRO_SLICE_COUNT} 个 @plate-pro/* 模块`,
      `${PRO_SKILL_COUNT} 个部署与升级技能`,
      'Playwright UI 与 IME 测试套件',
      'Expo 应用离线同步 SDK',
    ],
    cardHighlightsIntro: '包含 Free 全部内容，外加：',
    cardPreviewHighlight: '桌面端与移动端',
  },
};

export function getTierCopy(
  tier: PricingTier,
  locale: PricingLocale
): TierCopy {
  return locale === 'cn' ? CN_TIERS[tier.id] : tier;
}

export const COPY = {
  cn: {
    askAi: '问问你的 AI：买还是自研',
    askAiCopied: '已复制提示词',
    betaPrefix: '构建于 ',
    copyManagerBrief: '复制审批摘要',
    copyManagerBriefCopied: '已复制摘要',
    capability: '能力',
    checkout: {
      action: '前往账户页管理密钥与团队席位',
      canceled: [
        '已取消结账',
        '结账已取消，未产生任何扣费。你可以随时重新选择方案。',
      ],
      dismiss: '关闭提示',
      success: [
        '订阅成功',
        '订阅已生效。请前往账户页生成组织 API 密钥并邀请团队 GitHub 成员。',
      ],
    },
    choosePlan: '选择方案',
    closing: {
      subtitle:
        '核心永久免费。当模板或信任边界能帮你省下数月工作时，再加 Pro 或 Business。',
      title: '从你拥有的源码开始。',
    },
    compare: {
      heading: '方案对比',
      link: '对比 Plate 与其他编辑器',
      subtitle: '所有方案都构建在同一个 MIT 核心之上。',
    },
    copyIntake: '复制 AI 采购评估提示词',
    copyIntakeCopied: '已复制提示词',
    custom: '定制',
    deliverables: { business: '安全证明', pro: '包含内容' },
    docs: { business: 'Business 文档', pro: 'Pro 文档' },
    earlyPreview: '早期预览',
    enterpriseNote: '异步书面报价 · 可选 15 分钟尽调沟通',
    faq: [
      {
        answer:
          '不会。每个 platejs 包、插件、编解码器、同步引擎和复制式 shadcn UI 组件都保持 MIT 开源。付费方案只构建在公开 MIT API 之上，从不把核心钩子或缺陷修复锁进付费墙。',
        question: 'Plate 会把核心编辑器功能从 MIT 开源版中拆走吗？',
      },
      {
        answer:
          'Pro（$1,490/年，折合 $124/月，不含税）与 Business（$4,990/年，折合 $416/月，不含税）均为按年授权，不设月付方案。由于模板和安全模块会直接作为源码安装到你的仓库中，按年授权用于持续支持升级技能、新模块、安全更新与 plate verify CI，正常取消后仍保留已安装代码的永久使用权。可整改的许可违约享有 30 天书面通知与整改期，善意账单争议不会撤销已付费生产版本的永久使用权。数字源码授权一经开通原则上不予退款，但提供 14 天文档支持技术栈保障（文档支持栈：platejs@54、React >=19.2、Tailwind v4、Node 22+、Next.js 16 或 TanStack Start、Cloudflare Workers/D1/DO 或 Vercel，及 Space 移动端 Expo SDK 58）与 7 天技术未交付退款保障。',
        question: '为什么仅按年计费？不续费会怎样？',
      },
      {
        answer:
          '一份 Pro 或 Business 授权覆盖 1 个单一法人组织下的不限内部开发者与不限内部或自有 SaaS 应用（自助 plate-plus GitHub 邀请默认防滥用上限为 25 个活跃席位，发邮件至 zbeyens@udecode.dev 可免费提高上限）。需要将 Plate Pro 或 Business 源码交付给客户代码库的外包机构、向终端客户再分发源码的 AI 应用构建平台，以及多法人企业集团需要 Enterprise / OEM 授权。',
        question: '「1 个组织」覆盖哪些范围？什么时候需要 OEM？',
      },
      {
        answer:
          '不会。Plate 不托管客户的生产服务器，也不接触客户 PII。Pro 部署技能与 Business 安全 TypeScript 模块直接安装到你自己的 Cloudflare、Vercel 或 VPC 基础设施中。结账与 Enterprise / OEM 采购默认通过邮件异步完成（无需强制销售电话），Business 与 Enterprise 买家可按需预约 15 分钟尽调沟通。详见 /security 安全与采购说明页。',
        question: 'Plate 会托管我的生产文档吗？Enterprise 需要开销售电话吗？',
      },
      {
        answer:
          '现有 €299 Personal 买家将保留 1 个开发者席位的终身 Pro 权限（含模板、@plate-pro/* 模块与 Pro 技能），升级至 Pro 组织版时首年可享 $299 抵扣（首年 $1,191）。现有 €799 Teams 买家将保留终身 Pro 权限并自动升级为不限组织开发者。两者均保留原有客户项目使用权，并享 Business 8 折（20% 折扣）。',
        question: '我之前买过 Plate Plus 终身版，这次有什么变化？',
      },
      {
        answer: `Pro 当前交付三款 Web 应用模板（Plate Space、Paper 与 Plate Agent，均内置基础模板安全防护）、${PRO_SLICE_COUNT} 个 @plate-pro/* 模块和 ${PRO_SKILL_COUNT} 个部署与升级技能。Space 单仓同时包含处于早期预览阶段的桌面端（Electron 45.7）与移动端（Expo SDK 58）伴随应用，签名、EAS 凭据与发布源由买家自管。已有 Expo 应用可单独接入 @plate-pro/mobile-sync SDK。Business 另含面向自有应用的 ${BUSINESS_MODULE_COUNT} 个独立 @plate-business/* 安全包（security-kernel、agent-security、compliance-pdf、records-security）、安全加固技能、$4,990/年预付年度发票与 PO 通道，以及提供 ${BUSINESS_CANARY_COUNT} 项可选安全检查的 plate verify CI（每次运行输出精确的执行/跳过计数）。Pro 与 Business 当前基于 platejs@54 beta 构建（54.0.0 GA 前可能存在小幅破坏性变更，可通过 plate-upgrade 升级）。如调整续费价格或条款，我们将至少提前 30 天通知，你可在续费前无违约金取消。`,
        question: '目前交付哪些内容？价格或目录变更如何处理？',
      },
    ],
    faqHeading: '常见问题',
    faqPrompt: '仍在评估？请发邮件至',
    trustLinks: [
      { href: '/security', label: '安全架构与子处理方' },
      { href: '/docs/license', label: '商业许可' },
      { href: '/terms', label: '服务条款' },
      { href: '/privacy', label: '隐私政策' },
    ],
    foundingAction: '在账户页管理终身访问',
    freeNote: 'MIT 开源',
    hero: {
      subtitle:
        'Plate 核心与复制式 shadcn UI 永久 MIT 开源。只为你本需数月自研的部分付费。',
      title: '完全拥有你的编辑器。',
    },
    legend: { no: '不包含', yes: '已包含' },
    monthly: (monthly: number) => `折合约 $${monthly}/月`,
    openBuilder: '打开构建器',
    soloSensor: {
      cta: '告诉我们你的使用场景',
      prompt: '独立开发者？',
    },
    switcher: '选择方案',
    terms: [
      '按年计费（不含税）',
      '1 组织，不限开发者与应用',
      '保留已安装代码 · 30 天整改期',
      '14 天支持技术栈保障',
    ],
    termsPrefix: 'Pro 与 Business：',
    tiersLabel: '定价方案',
    yearUnit: '/年',
  },
  en: {
    askAi: 'Ask your AI: Buy vs. Build',
    askAiCopied: 'Copied prompt',
    betaPrefix: 'Built on ',
    copyManagerBrief: 'Copy manager brief',
    copyManagerBriefCopied: 'Copied brief',
    capability: 'Capability',
    checkout: {
      action: 'Open account to manage API keys & org seats',
      canceled: [
        'Checkout canceled',
        'Checkout was canceled and no charge was made. You can restart anytime.',
      ],
      dismiss: 'Dismiss notice',
      success: [
        'Subscription active',
        'Your subscription is active. Open your account to mint org API keys and invite teammates.',
      ],
    },
    choosePlan: 'Choose a plan',
    closing: {
      subtitle:
        'The core is free forever. Add Pro or Business when a template or a trust boundary saves you months.',
      title: 'Start with source you own.',
    },
    compare: {
      heading: 'Compare plans',
      link: 'Plate vs. other editors',
      subtitle: 'Every plan builds on the same MIT core.',
    },
    copyIntake: 'Copy AI intake prompt',
    copyIntakeCopied: 'Copied intake prompt',
    custom: 'Custom',
    deliverables: { business: 'Security proof', pro: "What's included" },
    docs: { business: 'Business docs', pro: 'Pro docs' },
    earlyPreview: 'Early preview',
    enterpriseNote: 'Async default · optional 15-min call',
    faq: PRICING_FAQ,
    faqHeading: 'Questions',
    faqPrompt: 'Still deciding? Email',
    trustLinks: [
      { href: '/security', label: 'Security & subprocessors' },
      { href: '/docs/license', label: 'Commercial license' },
      { href: '/terms', label: 'Terms of Service' },
      { href: '/privacy', label: 'Privacy Policy' },
    ],
    foundingAction: 'Manage lifetime access in your account',
    freeNote: 'MIT open source',
    hero: {
      subtitle:
        "The entire Plate core and copied shadcn UI stay MIT forever. Pay only for what you'd otherwise spend months building.",
      title: 'Own your editor.',
    },
    legend: { no: 'Not included', yes: 'Included' },
    monthly: (monthly: number) => `~$${monthly}/mo equiv`,
    openBuilder: 'Open builder',
    soloSensor: {
      cta: 'Tell us what you are building',
      prompt: 'Solo developer?',
    },
    switcher: 'Choose a plan',
    terms: [
      'Billed annually, excl. VAT',
      '1 org, unlimited devs & apps',
      'Keep installed code · 30-day cure',
      '14-day supported-stack guarantee',
    ],
    termsPrefix: 'Pro & Business:',
    tiersLabel: 'Pricing tiers',
    yearUnit: '/yr',
  },
} as const;

export type PricingCopy = (typeof COPY)[PricingLocale];
