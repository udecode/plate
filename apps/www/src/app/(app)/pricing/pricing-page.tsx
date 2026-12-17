'use client';

import {
  ArrowDownIcon,
  ArrowRightIcon,
  BotIcon,
  CheckIcon,
  CopyIcon,
  FileTextIcon,
  MinusIcon,
  XIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import * as React from 'react';

import { LabelPill } from '@/components/label-pill';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import {
  BUSINESS_CANARY_COUNT,
  BUSINESS_MODULE_COUNT,
  BUY_VS_BUILD_AGENT_PROMPT,
  ENTERPRISE_AGENT_INTAKE_PROMPT,
  getSoloInquiryHref,
  parsePricingAttributionSource,
  PLATE_SALES_EMAIL,
  PLATE_V54_BETA_NOTICE,
  PRICING_FAQ,
  PRICING_MATRIX_GROUPS,
  PRICING_TIERS,
  type PricingAttributionSource,
  type PricingMatrixCell,
  type PricingTier,
  type PricingTierId,
  PRO_MANAGER_BRIEF,
  PRO_SKILL_COUNT,
  PRO_SLICE_COUNT,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import {
  BusinessDeliverables,
  DeliverySteps,
  formatAnnualPrice,
  type PricingLocale,
  ProDeliverables,
  TierCta,
} from './pricing-deliverables';

type CheckoutStatus = 'canceled' | 'success';

type TierCopy = Pick<
  PricingTier,
  | 'badge'
  | 'cardDescription'
  | 'cardHighlights'
  | 'cardHighlightsIntro'
  | 'cardPreviewHighlight'
>;

const CN_TIERS: Record<PricingTierId, TierCopy> = {
  business: {
    badge: '零 PII',
    cardDescription:
      '独立服务端安全包、合规 PDF、预付 PO 发票与对抗性越权探针 CI。',
    cardHighlights: [
      `${BUSINESS_MODULE_COUNT} 个独立 @plate-business/* 安全包`,
      '持续 plate verify CI 与 SARIF',
      '零网络合规 PDF 导出',
      '预付年付发票与 PO',
      '安全加固技能与持续更新',
      `${BUSINESS_CANARY_COUNT} 项可选防泄漏检查`,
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
    badge: '推荐',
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

const COPY = {
  cn: {
    askAi: '问问你的 AI：买还是自研',
    askAiCopied: '已复制提示词',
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
    enterpriseNote: '异步书面报价 · 无销售电话',
    faq: [
      {
        answer:
          '不会。每个 platejs 包、插件、编解码器、同步引擎和复制式 shadcn UI 组件都保持 MIT 开源。付费方案只构建在公开 MIT API 之上，从不把核心钩子或缺陷修复锁进付费墙。',
        question: 'Plate 会把核心编辑器功能从 MIT 开源版中拆走吗？',
      },
      {
        answer:
          'Pro（$1,490/年，折合 $124/月，不含税）与 Business（$4,990/年，折合 $416/月，不含税）均为按年授权，不设月付方案。由于模板和安全模块会直接作为源码安装到你的仓库中，按年授权用于持续支持升级技能、新模块、安全更新与 plate verify CI，正常取消后仍保留已安装代码的永久使用权。你可以在组织内自由调整或移植源码至自有技术栈，技术栈差异不构成退款理由。数字源码授权一经开通不予退款，建议先用 MIT 核心及 Space、Paper 和 Agent 在线演示完成评估。',
        question: '为什么仅按年计费？不续费会怎样？',
      },
      {
        answer:
          '一份 Pro 或 Business 授权覆盖 1 个单一法人组织下的不限内部开发者与不限内部或自有 SaaS 应用（自助 plate-plus GitHub 邀请默认防滥用上限为 25 个活跃席位，发邮件至 zbeyens@udecode.dev 可免费提高上限）。需要将 Plate Pro 或 Business 源码交付给客户代码库的外包机构、向终端客户再分发源码的 AI 应用构建平台，以及多法人企业集团需要 Enterprise / OEM 授权。',
        question: '「1 个组织」覆盖哪些范围？什么时候需要 OEM？',
      },
      {
        answer:
          '不会。Plate 不托管客户的生产服务器，也不接触客户 PII。Pro 部署技能与 Business 安全 TypeScript 模块直接安装到你自己的 Cloudflare、Vercel 或 VPC 基础设施中。Enterprise / OEM 采购全程通过邮件异步完成书面报价，不安排销售电话。',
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
      '保留已安装代码',
      '一经开通不予退款',
    ],
    tiersLabel: '定价方案',
    yearUnit: '/年',
  },
  en: {
    askAi: 'Ask your AI: Buy vs. Build',
    askAiCopied: 'Copied prompt',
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
    enterpriseNote: 'Async written quote · no sales calls',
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
      'Keep installed code',
      'Non-refundable once provisioned',
    ],
    tiersLabel: 'Pricing tiers',
    yearUnit: '/yr',
  },
} as const;

type Copy = (typeof COPY)[PricingLocale];

const FOUNDING_FAQ_INDEX = 4;
const PRO_TINT = 'bg-muted/50 dark:bg-muted/35';
const FOOTER_LINK =
  'inline-flex cursor-pointer items-center gap-1 rounded-sm text-xs font-medium whitespace-nowrap text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50';

function formatPrice(tier: PricingTier, t: Copy) {
  if (tier.annualPriceUsd === null) {
    return { note: t.enterpriseNote, primary: t.custom, unit: '' };
  }
  if (tier.annualPriceUsd === 0) {
    return { note: t.freeNote, primary: '$0', unit: '' };
  }

  return {
    note: t.monthly(Math.round(tier.annualPriceUsd / 12)),
    primary: `$${tier.annualPriceUsd.toLocaleString('en-US')}`,
    unit: t.yearUnit,
  };
}

function PricingAttributionSync({
  onChange,
}: {
  onChange: (from: PricingAttributionSource | undefined) => void;
}) {
  const from = parsePricingAttributionSource(useSearchParams()?.get('from'));

  React.useEffect(() => {
    onChange(from);
  }, [from, onChange]);

  return null;
}

function CheckoutBanner({ locale }: { locale: PricingLocale }) {
  const raw = useSearchParams()?.get('checkout');
  const status: CheckoutStatus | null =
    raw === 'success' || raw === 'canceled' ? raw : null;
  const [dismissed, setDismissed] = React.useState<CheckoutStatus | null>(null);

  if (!status || dismissed === status) return null;

  const t = COPY[locale].checkout;
  const [title, body] = t[status];

  return (
    <div
      className="mx-auto mb-6 flex max-w-3xl items-start justify-between gap-4 rounded-xl border bg-muted/40 px-4 py-3 text-sm"
      data-checkout-banner={status}
      role="status"
    >
      <div className="flex gap-2.5">
        <span
          aria-hidden
          className={cn(
            'mt-1.5 size-2 shrink-0 rounded-full',
            status === 'success' ? 'bg-emerald-600' : 'bg-muted-foreground/60'
          )}
        />
        <div>
          <p className="font-medium">{title}</p>
          <p className="mt-0.5 text-muted-foreground">{body}</p>
          {status === 'success' && (
            <Link
              className="mt-2 inline-flex items-center gap-1 font-medium underline underline-offset-4"
              href={hrefWithLocale('/account', locale)}
            >
              {t.action}
              <ArrowRightIcon aria-hidden className="size-3.5" />
            </Link>
          )}
        </div>
      </div>
      <Button
        aria-label={t.dismiss}
        className="size-7 shrink-0"
        size="icon"
        type="button"
        variant="ghost"
        onClick={() => setDismissed(status)}
      >
        <XIcon className="size-3.5" />
      </Button>
    </div>
  );
}

function TierSwitcher({
  className,
  label,
  onChange,
  value,
}: {
  label: string;
  value: PricingTierId;
  onChange: (value: PricingTierId) => void;
  className?: string;
}) {
  return (
    <div
      aria-label={label}
      className={cn(
        'grid grid-cols-4 rounded-lg border bg-muted/50 p-0.5 md:hidden',
        className
      )}
      data-slot="tier-switcher"
      role="group"
    >
      {PRICING_TIERS.map((tier) => (
        <button
          key={tier.id}
          aria-pressed={value === tier.id}
          className={cn(
            'h-8 cursor-pointer rounded-md text-xs font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            value === tier.id
              ? 'bg-background text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          )}
          type="button"
          onClick={() => onChange(tier.id)}
        >
          {tier.name}
        </button>
      ))}
    </div>
  );
}

function TierCardFooter({
  locale,
  tier,
}: {
  locale: PricingLocale;
  tier: PricingTier;
}) {
  const t = COPY[locale];
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  if (tier.id === 'pro' || tier.id === 'business') {
    return (
      <>
        <Link
          className={FOOTER_LINK}
          data-tier-docs-link={tier.id}
          href={hrefWithLocale(`/docs/${tier.id}`, locale)}
        >
          {t.docs[tier.id]}
          <ArrowRightIcon aria-hidden className="size-3" />
        </Link>
        <a
          className={FOOTER_LINK}
          data-deliverables-link={tier.id}
          href={`#${tier.id}-deliverables`}
        >
          {t.deliverables[tier.id]}
          <ArrowDownIcon aria-hidden className="size-3" />
        </a>
      </>
    );
  }

  if (tier.id === 'enterprise') {
    return (
      <button
        className={FOOTER_LINK}
        type="button"
        onClick={() => copyToClipboard(ENTERPRISE_AGENT_INTAKE_PROMPT)}
      >
        {isCopied ? (
          <CheckIcon aria-hidden className="size-3" />
        ) : (
          <CopyIcon aria-hidden className="size-3" />
        )}
        {isCopied ? t.copyIntakeCopied : t.copyIntake}
      </button>
    );
  }

  return (
    <Link className={FOOTER_LINK} href="/create">
      {t.openBuilder}
      <ArrowRightIcon aria-hidden className="size-3" />
    </Link>
  );
}

function TierCard({
  from,
  locale,
  selected,
  tier,
}: {
  locale: PricingLocale;
  selected: boolean;
  tier: PricingTier;
  from?: PricingAttributionSource;
}) {
  const t = COPY[locale];
  const copy: TierCopy = locale === 'cn' ? CN_TIERS[tier.id] : tier;
  const price = formatPrice(tier, t);
  const isPro = tier.id === 'pro';
  const highlights = copy.cardPreviewHighlight
    ? [...copy.cardHighlights, copy.cardPreviewHighlight]
    : copy.cardHighlights;

  return (
    <div
      className={cn(
        'row-span-6 min-w-0 grid-rows-subgrid gap-0 bg-card p-5 md:grid min-[75rem]:px-4',
        selected ? 'grid' : 'hidden',
        isPro &&
          'bg-linear-to-b from-muted/50 to-muted/50 shadow-[inset_0_2px_0_var(--foreground)] dark:from-muted/35 dark:to-muted/35'
      )}
      data-pricing-tier={tier.id}
    >
      <div className="flex h-6 items-center justify-between gap-2">
        <h2 className="text-base font-semibold tracking-tight">{tier.name}</h2>
        {copy.badge && (
          <Badge
            className={cn(
              'rounded-full px-2 text-xs font-medium',
              isPro
                ? 'border-foreground bg-foreground text-background'
                : 'text-muted-foreground'
            )}
            variant="outline"
          >
            {copy.badge}
          </Badge>
        )}
      </div>
      <p className="mt-2 text-sm leading-5 text-pretty text-muted-foreground">
        {copy.cardDescription}
      </p>
      <div className="mt-4">
        <p className="flex items-baseline gap-1">
          <span className="text-3xl font-semibold tracking-tight tabular-nums">
            {price.primary}
          </span>
          <span className="text-sm text-muted-foreground">{price.unit}</span>
        </p>
        <p className="mt-1 text-xs text-muted-foreground">{price.note}</p>
      </div>
      <div className="mt-4">
        <TierCta
          className="w-full"
          from={from}
          locale={locale}
          tierId={tier.id}
          variant={isPro ? 'default' : 'outline'}
        />
      </div>
      <div className="mt-5 border-t pt-4">
        <p className="text-xs font-medium text-muted-foreground">
          {copy.cardHighlightsIntro}
        </p>
        <ul className="mt-2.5 flex flex-col gap-2 text-[13px]">
          {highlights.map((highlight) => (
            <li key={highlight} className="flex items-center gap-2 leading-5">
              <CheckIcon
                aria-hidden
                className={cn(
                  'size-3.5 shrink-0',
                  isPro ? 'text-foreground' : 'text-muted-foreground'
                )}
              />
              <span className="inline-flex items-center gap-1.5 min-[75rem]:whitespace-nowrap">
                {highlight}
                {highlight === copy.cardPreviewHighlight && (
                  <LabelPill label={t.earlyPreview} />
                )}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div className="mt-5 flex items-center justify-between gap-3 border-t pt-3.5">
        <TierCardFooter locale={locale} tier={tier} />
      </div>
    </div>
  );
}

function MatrixCell({
  cell,
  locale,
}: {
  cell: PricingMatrixCell;
  locale: PricingLocale;
}) {
  const t = COPY[locale];

  if (cell.tone === 'no') {
    return (
      <span
        className="inline-flex text-muted-foreground/55"
        title={t.legend.no}
      >
        <MinusIcon aria-hidden className="size-4" />
        <span className="sr-only">{t.legend.no}</span>
      </span>
    );
  }

  const label = cell.label?.[locale];

  if (cell.tone === 'yes' && (!label || label === t.legend.yes)) {
    return (
      <span className="inline-flex" title={t.legend.yes}>
        <CheckIcon aria-hidden className="size-4" strokeWidth={2.25} />
        <span className="sr-only">{t.legend.yes}</span>
      </span>
    );
  }

  return (
    <span className="text-xs font-medium whitespace-nowrap tabular-nums">
      {label}
    </span>
  );
}

function ComparePlans({
  from,
  locale,
  onTierChange,
  tierId,
}: {
  locale: PricingLocale;
  tierId: PricingTierId;
  onTierChange: (value: PricingTierId) => void;
  from?: PricingAttributionSource;
}) {
  const t = COPY[locale];
  const cellClass = (id: PricingTierId) =>
    cn(
      'px-2 text-center md:table-cell',
      id === tierId ? 'table-cell' : 'hidden',
      id === 'pro' && PRO_TINT
    );

  return (
    <section aria-labelledby="compare-heading" className="mt-14">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between sm:gap-6">
        <div>
          <h2
            className="text-2xl font-semibold tracking-tight"
            id="compare-heading"
          >
            {t.compare.heading}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t.compare.subtitle}
          </p>
        </div>
        <Link
          className="inline-flex items-center gap-1 self-start rounded-sm text-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:self-auto"
          data-slot="compare-editors-link"
          href={hrefWithLocale('/docs/comparison', locale)}
        >
          {t.compare.link}
          <ArrowRightIcon aria-hidden className="size-3.5" />
        </Link>
      </div>
      <TierSwitcher
        className="mt-4"
        label={t.switcher}
        value={tierId}
        onChange={onTierChange}
      />
      <div className="mt-4 overflow-hidden rounded-xl border bg-card">
        <table className="w-full border-collapse text-left text-sm md:table-fixed">
          <thead>
            <tr className="border-b">
              <th
                className="px-4 py-3 text-xs font-medium text-muted-foreground md:w-[30%]"
                scope="col"
              >
                {t.capability}
              </th>
              {PRICING_TIERS.map((tier) => {
                const price = formatPrice(tier, t);

                return (
                  <th
                    key={tier.id}
                    className={cn(cellClass(tier.id), 'py-3')}
                    scope="col"
                  >
                    <div className="flex flex-col items-center gap-0.5">
                      <span className="text-xs font-semibold">{tier.name}</span>
                      <span className="text-xs font-normal text-muted-foreground tabular-nums">
                        {price.primary}
                        {price.unit}
                      </span>
                    </div>
                    <TierCta
                      className="mt-2 hidden h-7 px-2.5 text-xs md:inline-flex"
                      from={from}
                      locale={locale}
                      size="sm"
                      tierId={tier.id}
                      variant={tier.id === 'pro' ? 'default' : 'outline'}
                    />
                  </th>
                );
              })}
            </tr>
          </thead>
          {PRICING_MATRIX_GROUPS.map((group) => (
            <tbody key={group.id}>
              <tr className="border-b bg-muted/40">
                <th
                  className="px-4 py-1.5 font-mono text-xs font-medium tracking-wider text-muted-foreground uppercase"
                  colSpan={PRICING_TIERS.length + 1}
                  scope="colgroup"
                >
                  {group.label[locale]}
                </th>
              </tr>
              {group.rows.map((row) => (
                <tr key={row.id} className="border-b border-border/60">
                  <th
                    className="px-4 py-2.5 text-[13px] leading-snug font-medium"
                    scope="row"
                  >
                    {row.label[locale]}
                  </th>
                  {PRICING_TIERS.map((tier) => (
                    <td
                      key={tier.id}
                      className={cn(cellClass(tier.id), 'py-2.5')}
                    >
                      <MatrixCell cell={row.cells[tier.id]} locale={locale} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          ))}
          <tfoot>
            <tr>
              <th
                className="px-4 py-3 text-xs font-medium text-muted-foreground"
                scope="row"
              >
                {t.choosePlan}
              </th>
              {PRICING_TIERS.map((tier) => (
                <td key={tier.id} className={cn(cellClass(tier.id), 'py-3')}>
                  <TierCta
                    className="h-7 px-2.5 text-xs"
                    from={from}
                    locale={locale}
                    size="sm"
                    tierId={tier.id}
                    variant={tier.id === 'pro' ? 'default' : 'outline'}
                  />
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

export function PricingPageClient({
  locale = 'en',
}: {
  locale?: PricingLocale;
}) {
  const t = COPY[locale];
  const [tierId, setTierId] = React.useState<PricingTierId>('pro');
  const [from, setFrom] = React.useState<PricingAttributionSource | undefined>(
    undefined
  );
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const { copyToClipboard: copyManagerBrief, isCopied: isManagerBriefCopied } =
    useCopyToClipboard();

  return (
    <div className="container-wrapper flex-1">
      <div className="container mx-auto max-w-6xl px-4 pt-4 pb-16 md:px-6 md:pt-8">
        <React.Suspense fallback={null}>
          <PricingAttributionSync onChange={setFrom} />
          <CheckoutBanner locale={locale} />
        </React.Suspense>

        <section className="mx-auto max-w-2xl text-center">
          <h1 className="text-3xl leading-[1.08] font-semibold tracking-tight text-balance sm:text-4xl lg:text-[44px]">
            {t.hero.title}
          </h1>
          <p className="mx-auto mt-2.5 max-w-xl text-sm text-balance text-muted-foreground sm:text-base">
            {t.hero.subtitle}
          </p>
        </section>

        <TierSwitcher
          className="mt-5"
          label={t.switcher}
          value={tierId}
          onChange={setTierId}
        />

        <section
          aria-label={t.tiersLabel}
          className="mt-3 grid gap-px overflow-hidden rounded-xl border bg-border md:mt-8 md:grid-cols-2 min-[75rem]:grid-cols-4"
        >
          {PRICING_TIERS.map((tier) => (
            <TierCard
              key={tier.id}
              from={from}
              locale={locale}
              selected={tier.id === tierId}
              tier={tier}
            />
          ))}
        </section>

        <ul
          className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-center text-xs text-muted-foreground"
          data-slot="pricing-terms-strip"
        >
          {t.terms.map((term) => (
            <li key={term} className="whitespace-nowrap">
              {term}
            </li>
          ))}
          <li className="whitespace-nowrap">
            <span
              className="cursor-help font-mono underline decoration-dotted underline-offset-4"
              title={PLATE_V54_BETA_NOTICE[locale]}
            >
              platejs@54 beta
            </span>
          </li>
        </ul>

        <p className="mt-2.5 text-center text-xs text-muted-foreground">
          {t.soloSensor.prompt}{' '}
          <a
            className="font-medium text-foreground/85 underline underline-offset-4 transition-colors hover:text-foreground"
            data-solo-inquiry-link=""
            href={getSoloInquiryHref(from)}
          >
            {t.soloSensor.cta}
          </a>
        </p>

        <div
          className="mt-3 flex flex-wrap items-center justify-center gap-2 text-xs sm:gap-3"
          data-agent-prompt-cta
        >
          <Button
            className="inline-grid h-7 px-2.5 text-xs shadow-none"
            data-copy-prompt-button
            size="sm"
            type="button"
            variant="outline"
            onClick={() => copyToClipboard(BUY_VS_BUILD_AGENT_PROMPT)}
          >
            <span
              aria-hidden={isCopied || undefined}
              className={cn(
                'col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5',
                isCopied && 'invisible'
              )}
            >
              <BotIcon aria-hidden className="size-3.5" />
              {t.askAi}
            </span>
            <span
              aria-hidden={!isCopied || undefined}
              className={cn(
                'col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5',
                !isCopied && 'invisible'
              )}
            >
              <CheckIcon aria-hidden className="size-3.5" />
              {t.askAiCopied}
            </span>
          </Button>
          <Button
            className="inline-grid h-7 px-2.5 text-xs shadow-none"
            data-copy-manager-brief-button
            size="sm"
            type="button"
            variant="outline"
            onClick={() => copyManagerBrief(PRO_MANAGER_BRIEF[locale])}
          >
            <span
              aria-hidden={isManagerBriefCopied || undefined}
              className={cn(
                'col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5',
                isManagerBriefCopied && 'invisible'
              )}
            >
              <FileTextIcon aria-hidden className="size-3.5" />
              {t.copyManagerBrief}
            </span>
            <span
              aria-hidden={!isManagerBriefCopied || undefined}
              className={cn(
                'col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5',
                !isManagerBriefCopied && 'invisible'
              )}
            >
              <CheckIcon aria-hidden className="size-3.5" />
              {t.copyManagerBriefCopied}
            </span>
          </Button>
          <span aria-hidden className="hidden h-4 w-px bg-border sm:inline" />
          <Link
            className="font-mono font-medium underline-offset-4 hover:underline"
            href="/pricing.md"
            prefetch={false}
          >
            /pricing.md
          </Link>
          <div className="sr-only" data-agent-prompt="buy-vs-build">
            {BUY_VS_BUILD_AGENT_PROMPT}
          </div>
          <div className="sr-only" data-manager-brief={locale}>
            {PRO_MANAGER_BRIEF[locale]}
          </div>
          <div className="sr-only" data-agent-prompt="enterprise-intake">
            {ENTERPRISE_AGENT_INTAKE_PROMPT}
          </div>
        </div>

        <DeliverySteps locale={locale} />

        <ComparePlans
          from={from}
          locale={locale}
          tierId={tierId}
          onTierChange={setTierId}
        />

        <ProDeliverables from={from} locale={locale} />

        <BusinessDeliverables from={from} locale={locale} />

        <section
          aria-labelledby="faq-heading"
          className="mt-16 grid gap-8 md:mt-20 lg:grid-cols-[minmax(0,1fr)_minmax(0,2.15fr)] lg:gap-12"
        >
          <div>
            <h2
              className="text-2xl font-semibold tracking-tight"
              id="faq-heading"
            >
              {t.faqHeading}
            </h2>
            <p className="mt-2 text-sm text-muted-foreground">
              {t.faqPrompt}{' '}
              <a
                className="font-medium text-foreground underline underline-offset-4"
                href={`mailto:${PLATE_SALES_EMAIL}`}
              >
                {PLATE_SALES_EMAIL}
              </a>
            </p>
            <nav
              aria-label="Trust and legal documentation"
              className="mt-5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground sm:gap-y-2"
            >
              {t.trustLinks.map((link) => (
                <Link
                  key={link.href}
                  className="inline-flex min-h-8 items-center gap-1 font-medium text-foreground/85 underline-offset-4 transition-colors hover:text-foreground hover:underline sm:min-h-0"
                  href={link.href}
                >
                  {link.label}
                  <ArrowRightIcon aria-hidden className="size-3" />
                </Link>
              ))}
            </nav>
          </div>
          <Accordion
            className="rounded-xl border bg-card px-5"
            collapsible
            type="single"
          >
            {t.faq.map((item, index) => (
              <AccordionItem key={item.question} value={item.question}>
                <AccordionTrigger className="text-[15px] hover:no-underline">
                  {item.question}
                </AccordionTrigger>
                <AccordionContent className="leading-relaxed text-muted-foreground">
                  {item.answer}
                  {index === FOUNDING_FAQ_INDEX && (
                    <Link
                      className="mt-2 flex w-fit items-center gap-1 font-medium text-foreground underline underline-offset-4"
                      href={hrefWithLocale('/account', locale)}
                    >
                      {t.foundingAction}
                      <ArrowRightIcon aria-hidden className="size-3.5" />
                    </Link>
                  )}
                </AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </section>

        <section
          aria-labelledby="closing-heading"
          className="mt-16 flex flex-col gap-6 rounded-2xl border border-zinc-800 bg-zinc-950 px-6 py-10 text-zinc-50 md:mt-20 md:flex-row md:items-center md:justify-between md:px-10 dark:bg-zinc-900"
        >
          <div className="max-w-md">
            <h2
              className="text-2xl font-semibold tracking-tight text-balance"
              id="closing-heading"
            >
              {t.closing.title}
            </h2>
            <p className="mt-2 text-sm text-zinc-400">{t.closing.subtitle}</p>
          </div>
          <div className="flex shrink-0 flex-col gap-2 sm:flex-row sm:flex-wrap lg:flex-nowrap">
            <TierCta
              className="bg-zinc-50 text-zinc-950 hover:bg-zinc-200"
              from={from}
              locale={locale}
              suffix={` ${formatAnnualPrice('pro', locale)}`}
              tierId="pro"
              variant="default"
            />
            <TierCta
              className="border-zinc-700 bg-transparent text-zinc-50 hover:bg-zinc-800 hover:text-zinc-50 dark:border-zinc-700 dark:bg-transparent"
              from={from}
              locale={locale}
              suffix={` ${formatAnnualPrice('business', locale)}`}
              tierId="business"
            />
            <TierCta
              className="text-zinc-300 hover:bg-zinc-800 hover:text-zinc-50"
              from={from}
              locale={locale}
              tierId="enterprise"
              variant="ghost"
            />
          </div>
        </section>
      </div>
    </div>
  );
}
