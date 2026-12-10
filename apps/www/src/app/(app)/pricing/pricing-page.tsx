'use client';

import {
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  BotIcon,
  CheckIcon,
  ClockIcon,
  CopyIcon,
  MinusIcon,
  ScaleIcon,
  XIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import * as React from 'react';

import { PlateProIcon } from '@/components/plate-pro-icon';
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
  BUY_VS_BUILD_AGENT_PROMPT,
  ENTERPRISE_AGENT_INTAKE_PROMPT,
  FOUNDING_PLUS_SUMMARY,
  getTierCheckoutHref,
  PLATE_SALES_EMAIL,
  PRICING_FAQ,
  PRICING_MATRIX_GROUPS,
  PRICING_TIERS,
  PRO_SLICE_COUNT,
  type PricingHighlight,
  type PricingMatrixCell,
  type PricingTier,
  type PricingTierId,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import {
  BusinessDeliverables,
  DeliveryStepsStrip,
  ProDeliverables,
} from './pricing-deliverables';

type PricingLocale = 'cn' | 'en';
type CheckoutBannerState = 'canceled' | 'success' | null;

const COPY = {
  cn: {
    agentBannerPrefix: 'AI 编程助手？直接读取',
    agentBannerSuffix: '或发送',
    askAiButton: '复制 AI 选型提示词',
    askAiCopied: '已复制提示词',
    capability: '能力',
    checkoutCanceledBody:
      '结账已取消，未产生任何扣费。你可以随时重新选择方案。',
    checkoutCanceledTitle: '已取消结账',
    checkoutSuccessAction: '前往账户页管理密钥与团队席位',
    checkoutSuccessBody:
      '订阅已生效。请前往账户页生成组织 API 密钥并邀请团队 GitHub 成员。',
    checkoutSuccessTitle: '订阅成功',
    compareHeading: '方案对比',
    compareLink: '对比 Plate 与 Tiptap、Lexical 及其他 6 款编辑器',
    compareSwipeHint: '左右滑动查看全部方案',
    copyIntakeButton: '复制 AI 采购评估提示词',
    copyIntakeCopied: '已复制提示词',
    customPrice: '定制',
    dismissBanner: '关闭提示',
    enterpriseBillingNote: '异步书面报价 · 无销售电话',
    faq: [
      {
        answer:
          '不会。每个 platejs 包、插件、编解码器、同步引擎和复制式 shadcn UI 组件都保持 MIT 开源。付费方案只构建在公开 MIT API 之上，从不把核心钩子或缺陷修复锁进付费墙。',
        question: 'Plate 会把核心编辑器功能从 MIT 开源版中拆走吗？',
      },
      {
        answer:
          'Pro（$1,490/年，折合 $124/月，不含税）与 Business（$4,990/年，折合 $416/月，不含税）均为按年授权，不设月付方案。由于模板和安全模块会直接作为源码安装到你的仓库中，按年授权用于持续支持升级技能、新模块、安全更新与 plate verify CI，正常取消后仍保留已安装代码的永久使用权。你可以在组织内自由调整或移植源码至自有技术栈，技术栈差异不构成退款理由。数字源码授权一经开通不予退款，建议先用 MIT 核心和 Space 在线演示完成评估。',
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
          '现有 €299 Personal 买家将保留 1 个开发者席位的终身 Pro 权限（含模板、@plate-pro/* 模块与 Pro 技能），升级至 Pro 组织版时首年可享 $299 抵扣（首年 $1,191）。现有 €799 Teams 买家将保留终身 Pro 权限并自动升级为不限组织开发者。两者均保留原有客户项目使用权，并享 Business 8 折（20% 折扣）。请在 platejs.org/account 管理您的终身访问与 API Key。',
        question: '我之前买过 Plate Plus 终身版，这次有什么变化？',
      },
      {
        answer:
          '当前 Pro（$1,490/年，不含税）与 Business（$4,990/年，不含税）均为正式版（GA）前的 Beta 优惠价。每张交付卡片与 /pricing.md 都会明确标注「现已可用」或「早期访问」，在 Business 交付物正式开放前不会向 Business 扣费。后续如调整续费价格或条款，将至少提前 30 天通知，你可在续费前无违约金取消。',
        question: '目前哪些内容已上线？价格或目录变更如何处理？',
      },
    ],
    faqHeading: '常见问题',
    faqPrompt: '仍在评估？请发邮件至',
    foundingBadge: '终身版老用户保障',
    foundingPlus: {
      rules: [
        'Personal（€299）：保留 1 个开发者席位的终身 Pro 权限（含模板、@plate-pro/* 模块与 Pro 技能），升级至 Pro 组织版时首年可享 $299 抵扣（首年 $1,191，次年起 $1,490/年）。',
        'Teams（€799）：保留终身 Pro 权限，并自动从 5 席位升级为 1 个组织（不限开发者）。',
        '原有权益与折扣：保留 Plate Plus 模板与组件的客户项目使用权，升级至 Business（$4,990/年）享 20% 折扣。',
        '自助管理：在 platejs.org/account 管理终身访问、组织 GitHub 席位与 API Key。',
      ],
      title: 'Founding Plus',
    },
    freeBillingNote: 'MIT 开源',
    heroSubtitleLead: 'Plate 核心与复制式 shadcn UI 永久 MIT 开源。',
    heroSubtitleTail: '只为你本需数月自研的应用、模块与安全边界付费。',
    heroTitle: '完全拥有你的编辑器。',
    legalHeading: '许可与法律',
    legend: {
      custom: '说明',
      early: '早期访问',
      no: '不包含',
      yes: '已包含',
    },
    legalLinks: {
      businessDocs: 'Plate Business 文档',
      license: '商业许可',
      privacy: '隐私政策',
      proDocs: 'Plate Pro 文档',
      security: '安全说明',
      terms: '服务条款',
    },
    manageAccount: '登录 / 管理账户',
    monthlyBillingNote: (monthly: number, showBetaRate: boolean) =>
      showBetaRate
        ? `约 $${monthly}/月 · Beta 价`
        : `约 $${monthly}/月 · 按年计费`,
    priceYearUnit: '/年',
    seeDeliverables: {
      business: `${BUSINESS_CANARY_COUNT} 项测试`,
      pro: `${PRO_SLICE_COUNT} 个模块`,
    },
    terms: [
      '仅按年计费，无月付方案',
      '1 组织，不限开发者与自有应用',
      '正常取消后保留已安装代码',
      '数字源码授权一经开通不予退款（不含税）',
    ],
    tierDocs: {
      business: 'Business 文档',
      pro: 'Pro 文档',
    },
    tiers: {
      business: {
        badge: '零 PII',
        cardDescription: '运行在你基础设施中的服务端安全边界与形式化验证 CI。',
        cardHighlights: [
          { early: true, label: '安全内核与字段级 ACL' },
          { early: true, label: '零网络合规 PDF 导出' },
          { early: true, label: '沙箱化 AI 智能体写入' },
          { early: true, label: '只追加审计链与修订审批' },
          { early: true, label: 'plate verify CI 与 Action' },
          {
            early: true,
            label: `${BUSINESS_CANARY_COUNT} 项必拦安全防泄漏测试`,
          },
        ],
        cardHighlightsIntro: '包含 Pro 全部内容，外加（早期访问）：',
        ctaEarlyAccess: '申请早期访问',
        ctaLive: '开通 Business',
      },
      enterprise: {
        cardDescription: '面向外包机构、AI 应用构建平台与多法人企业。',
        cardHighlights: [
          { label: 'OEM 与客户源码再分发' },
          { label: '多实体组织授权范围' },
          { label: '定制 DPA 与安全问卷' },
          { label: '发票结算、LTS 与 SLA' },
          { label: '可选离线 CI 交付' },
        ],
        cardHighlightsIntro: '包含 Business 全部内容，外加：',
        ctaLabel: '申请书面报价',
      },
      free: {
        cardDescription: '完整的富文本编辑器、插件与复制式 UI 套件。',
        cardHighlights: [
          { label: '全部 platejs 包与编解码器' },
          { label: '复制式 shadcn Plate UI 套件' },
          { label: 'BYOK AI 与 WebMCP 钩子' },
          { label: '可自托管的实时同步' },
          { label: '编程智能体技能与 /llms.txt' },
        ],
        cardHighlightsIntro: '包含：',
        ctaLabel: '免费开始',
        secondaryCtaLabel: '打开构建器',
      },
      pro: {
        badge: 'Beta 价',
        cardDescription: '全栈应用模板、自有源码模块与部署技能。',
        cardHighlights: [
          { label: 'Plate Space（已上线）' },
          { early: true, label: 'Paper、Agent 与 Expo 移动端' },
          { early: true, label: `${PRO_SLICE_COUNT} 个 @plate-pro/* 模块` },
          { early: true, label: '模块专属私有 README' },
          { early: true, label: '4 个部署与升级技能' },
          { early: true, label: 'Playwright UI 与 IME 测试套件' },
        ],
        cardHighlightsIntro: '包含 Free 全部内容，外加：',
        ctaEarlyAccess: '申请 Pro 早期访问',
        ctaLive: '开通 Pro',
      },
    },
    tiersAriaLabel: '定价方案',
  },
  en: {
    agentBannerPrefix: 'AI agent? Read',
    agentBannerSuffix: 'or send',
    askAiButton: 'Ask your AI: Buy vs. Build',
    askAiCopied: 'Copied prompt',
    capability: 'Capability',
    checkoutCanceledBody:
      'Checkout was canceled and no charge was made. You can restart anytime.',
    checkoutCanceledTitle: 'Checkout canceled',
    checkoutSuccessAction: 'Open account to manage API keys & org seats',
    checkoutSuccessBody:
      'Your subscription is active. Open your account to mint org API keys and invite teammates.',
    checkoutSuccessTitle: 'Subscription active',
    compareHeading: 'Compare plans',
    compareLink: 'Compare Plate vs. Tiptap, Lexical & 6 other editors',
    compareSwipeHint: 'Swipe to compare all plans',
    copyIntakeButton: 'Copy AI intake prompt',
    copyIntakeCopied: 'Copied intake prompt',
    customPrice: 'Custom',
    dismissBanner: 'Dismiss notice',
    enterpriseBillingNote: 'Async written quote · no sales calls',
    faq: PRICING_FAQ,
    faqHeading: 'Questions',
    faqPrompt: 'Still deciding? Email',
    foundingBadge: 'Lifetime buyers',
    foundingPlus: {
      rules: FOUNDING_PLUS_SUMMARY.rules,
      title: FOUNDING_PLUS_SUMMARY.title,
    },
    freeBillingNote: 'MIT open source',
    heroSubtitleLead:
      'The entire Plate core and copied shadcn\u00A0UI stay MIT forever.',
    heroSubtitleTail:
      "Pay only for what you'd otherwise spend months building.",
    heroTitle: 'Own your editor.',
    legalHeading: 'License and legal',
    legend: {
      custom: 'Details',
      early: 'Early access',
      no: 'Not included',
      yes: 'Included',
    },
    legalLinks: {
      businessDocs: 'Plate Business docs',
      license: 'Commercial License',
      privacy: 'Privacy Policy',
      proDocs: 'Plate Pro docs',
      security: 'Security',
      terms: 'Terms of Service',
    },
    manageAccount: 'Sign in / Manage account',
    monthlyBillingNote: (monthly: number, showBetaRate: boolean) =>
      showBetaRate
        ? `~$${monthly}/mo · Beta rate`
        : `~$${monthly}/mo · billed annually`,
    priceYearUnit: '/yr',
    seeDeliverables: {
      business: `${BUSINESS_CANARY_COUNT} checks`,
      pro: `${PRO_SLICE_COUNT} modules`,
    },
    terms: [
      'Annual billing only (no monthly plan)',
      '1 org, unlimited devs & own apps',
      'Perpetual fallback on installed code',
      'Non-refundable once provisioned (excl. VAT)',
    ],
    tierDocs: {
      business: 'Business docs',
      pro: 'Pro docs',
    },
    tiersAriaLabel: 'Pricing tiers',
  },
} as const;

const PRO_COL_TINT = 'bg-muted/35 dark:bg-muted/20';

const TIER_BADGE: Record<PricingTierId, string> = {
  business: 'border-border bg-muted/60 text-muted-foreground',
  enterprise: 'border-border bg-transparent text-muted-foreground',
  free: 'border-border bg-transparent text-muted-foreground',
  pro: 'border-foreground bg-foreground text-background',
};

const LEGEND_TONES = ['yes', 'early', 'no'] as const;

function MatrixCellValue({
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
        className="inline-flex text-muted-foreground/40"
        title={t.legend.no}
      >
        <MinusIcon aria-hidden className="size-3.5" />
        <span className="sr-only">{t.legend.no}</span>
      </span>
    );
  }

  const note = cell.note?.[locale];
  const label = cell.label?.[locale];
  const isDefaultIncluded =
    cell.tone === 'yes' &&
    (!label || label === 'Included' || label === '已包含');

  if (isDefaultIncluded && !note) {
    return (
      <span
        className="inline-flex items-center justify-center text-foreground"
        title={t.legend.yes}
      >
        <CheckIcon aria-hidden className="size-4" strokeWidth={2.25} />
        <span className="sr-only">{t.legend.yes}</span>
      </span>
    );
  }

  if (cell.tone === 'early') {
    return (
      <span
        className={cn(
          'inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap text-amber-700 tabular-nums dark:text-amber-400',
          note &&
            'cursor-help underline decoration-current/40 decoration-dotted underline-offset-2'
        )}
        title={note}
      >
        <ClockIcon aria-hidden className="size-3 shrink-0" strokeWidth={2.25} />
        {label ?? t.legend.early}
      </span>
    );
  }

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 text-xs font-medium whitespace-nowrap text-foreground tabular-nums',
        note &&
          'cursor-help underline decoration-muted-foreground/50 decoration-dotted underline-offset-2'
      )}
      title={note}
    >
      {label ?? t.legend[cell.tone]}
    </span>
  );
}

function MatrixLegend({ locale }: { locale: PricingLocale }) {
  const t = COPY[locale];

  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
      {LEGEND_TONES.map((tone) => (
        <li key={tone} className="inline-flex items-center gap-1.5">
          {tone === 'yes' && (
            <CheckIcon
              aria-hidden
              className="size-3.5 text-foreground"
              strokeWidth={2.25}
            />
          )}
          {tone === 'early' && (
            <ClockIcon
              aria-hidden
              className="size-3 text-amber-700 dark:text-amber-400"
              strokeWidth={2.25}
            />
          )}
          {tone === 'no' && (
            <MinusIcon
              aria-hidden
              className="size-3.5 text-muted-foreground/45"
            />
          )}
          {t.legend[tone]}
        </li>
      ))}
    </ul>
  );
}

function formatTierHeadlinePrice(
  tier: PricingTier,
  t: (typeof COPY)[PricingLocale]
): {
  billingNote: string;
  primary: string;
  unit: string | null;
} {
  if (tier.annualPriceUsd === null) {
    return {
      billingNote: t.enterpriseBillingNote,
      primary: t.customPrice,
      unit: null,
    };
  }

  if (tier.annualPriceUsd === 0) {
    return { billingNote: t.freeBillingNote, primary: '$0', unit: null };
  }

  return {
    billingNote: t.monthlyBillingNote(
      Math.round(tier.annualPriceUsd / 12),
      tier.id !== 'pro'
    ),
    primary: `$${tier.annualPriceUsd.toLocaleString('en-US')}`,
    unit: t.priceYearUnit,
  };
}

function getLocalizedTierCopy(
  tier: PricingTier,
  locale: PricingLocale
): {
  badge?: string;
  cardDescription: string;
  cardHighlights: readonly PricingHighlight[];
  cardHighlightsIntro: string;
  ctaLabel: string;
  secondaryCtaLabel?: string;
} {
  if (locale === 'en') {
    return {
      badge: tier.badge,
      cardDescription: tier.cardDescription,
      cardHighlights: tier.cardHighlights,
      cardHighlightsIntro: tier.cardHighlightsIntro,
      ctaLabel: tier.ctaLabel,
      secondaryCtaLabel: tier.secondaryCtaLabel,
    };
  }

  const cnTier = COPY.cn.tiers[tier.id];
  const ctaLabel =
    'ctaLabel' in cnTier
      ? cnTier.ctaLabel
      : tier.checkoutMode === 'stripe-handoff'
        ? cnTier.ctaLive
        : cnTier.ctaEarlyAccess;

  return {
    badge: 'badge' in cnTier ? cnTier.badge : tier.badge,
    cardDescription: cnTier.cardDescription,
    cardHighlights: cnTier.cardHighlights,
    cardHighlightsIntro: cnTier.cardHighlightsIntro,
    ctaLabel,
    secondaryCtaLabel:
      'secondaryCtaLabel' in cnTier
        ? cnTier.secondaryCtaLabel
        : tier.secondaryCtaLabel,
  };
}

function CheckoutBanner({
  accountHref,
  locale,
}: {
  accountHref: '/account' | '/cn/account';
  locale: PricingLocale;
}) {
  const searchParams = useSearchParams();
  const rawStatus = searchParams?.get('checkout');
  const checkoutStatus: CheckoutBannerState =
    rawStatus === 'success' || rawStatus === 'canceled' ? rawStatus : null;
  const [dismissedStatus, setDismissedStatus] =
    React.useState<CheckoutBannerState>(null);

  if (!checkoutStatus || dismissedStatus === checkoutStatus) {
    return null;
  }

  const t = COPY[locale];

  return (
    <div
      className={cn(
        'mx-auto mb-6 flex max-w-3xl items-start justify-between gap-4 rounded-xl border px-4 py-3 text-sm',
        checkoutStatus === 'success'
          ? 'border-foreground/30 bg-muted/50'
          : 'bg-muted/30'
      )}
      data-checkout-banner={checkoutStatus}
      role="status"
    >
      <div>
        <p className="font-medium text-foreground">
          {checkoutStatus === 'success'
            ? t.checkoutSuccessTitle
            : t.checkoutCanceledTitle}
        </p>
        <p className="mt-0.5 text-muted-foreground">
          {checkoutStatus === 'success'
            ? t.checkoutSuccessBody
            : t.checkoutCanceledBody}
        </p>
        {checkoutStatus === 'success' && (
          <Link
            className="mt-2 inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-4"
            href={accountHref}
          >
            {t.checkoutSuccessAction}
            <ArrowRightIcon className="size-3.5" />
          </Link>
        )}
      </div>
      <Button
        aria-label={t.dismissBanner}
        className="size-7 shrink-0"
        size="icon"
        type="button"
        variant="ghost"
        onClick={() => {
          setDismissedStatus(checkoutStatus);
        }}
      >
        <XIcon className="size-3.5" />
      </Button>
    </div>
  );
}

export function PricingPageClient({
  locale = 'en',
}: {
  locale?: PricingLocale;
}) {
  const t = COPY[locale];
  const accountHref = locale === 'cn' ? '/cn/account' : '/account';
  const { copyToClipboard: copyBuyPrompt, isCopied: isBuyPromptCopied } =
    useCopyToClipboard();
  const {
    copyToClipboard: copyCardIntakePrompt,
    isCopied: isCardIntakePromptCopied,
  } = useCopyToClipboard();

  return (
    <div className="container-wrapper flex-1">
      <div className="container mx-auto max-w-6xl px-4 pt-4 pb-16 md:px-6 md:pt-7">
        <React.Suspense fallback={null}>
          <CheckoutBanner accountHref={accountHref} locale={locale} />
        </React.Suspense>

        <section className="mx-auto max-w-2xl text-center">
          <h1 className="text-3xl leading-[1.08] font-semibold tracking-tight text-balance sm:text-4xl lg:text-[44px]">
            {t.heroTitle}
          </h1>
          <p className="mx-auto mt-2.5 max-w-xl text-sm text-balance text-muted-foreground sm:text-base">
            {t.heroSubtitleLead}
            {locale === 'cn' ? <br className="hidden sm:inline" /> : ' '}
            {t.heroSubtitleTail}
          </p>
        </section>

        <section
          aria-label={t.tiersAriaLabel}
          className="mt-7 grid gap-px overflow-hidden rounded-xl border bg-border md:mt-9 md:grid-cols-2 min-[75rem]:grid-cols-4"
        >
          {PRICING_TIERS.map((tier) => {
            const tierCopy = getLocalizedTierCopy(tier, locale);
            const price = formatTierHeadlinePrice(tier, t);
            const isHighlighted = tier.id === 'pro';
            const rawCtaHref =
              tier.id === 'pro' || tier.id === 'business'
                ? getTierCheckoutHref(tier.id)
                : tier.ctaHref;
            const ctaHref =
              locale === 'cn' && rawCtaHref === '/docs'
                ? '/cn/docs'
                : rawCtaHref;
            const isInternalHref = ctaHref.startsWith('/');
            const docsTier =
              tier.id === 'pro' || tier.id === 'business' ? tier.id : null;
            const footerLinkClassName =
              'inline-flex items-center gap-1 rounded-sm text-xs font-medium whitespace-nowrap text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50';

            return (
              <div
                key={tier.id}
                className={cn(
                  'row-span-6 grid grid-rows-subgrid gap-0 bg-card p-5',
                  isHighlighted && PRO_COL_TINT
                )}
                data-pricing-tier={tier.id}
              >
                <div className="flex h-6 items-center justify-between gap-2">
                  <h2 className="text-base font-semibold tracking-tight">
                    {tier.name}
                  </h2>
                  {tierCopy.badge && (
                    <Badge
                      className={cn(
                        'shrink-0 rounded-full px-2 text-[11px] font-medium whitespace-nowrap',
                        TIER_BADGE[tier.id]
                      )}
                      variant="outline"
                    >
                      {tierCopy.badge}
                    </Badge>
                  )}
                </div>

                <p className="mt-2 text-sm leading-5 text-pretty text-muted-foreground">
                  {tierCopy.cardDescription}
                </p>

                <div className="mt-5">
                  <div className="flex items-baseline gap-1">
                    <span className="text-3xl font-semibold tracking-tight tabular-nums xl:text-4xl">
                      {price.primary}
                    </span>
                    {price.unit && (
                      <span className="text-sm text-muted-foreground">
                        {price.unit}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {price.billingNote}
                  </p>
                </div>

                <div className="mt-5">
                  <Button
                    asChild
                    className="w-full shadow-none"
                    variant={isHighlighted ? 'default' : 'outline'}
                  >
                    {isInternalHref ? (
                      <Link href={{ pathname: ctaHref }}>
                        {tierCopy.ctaLabel}
                        <ArrowRightIcon className="size-3.5" />
                      </Link>
                    ) : (
                      <a href={ctaHref}>
                        {tierCopy.ctaLabel}
                        <ArrowUpRightIcon className="size-3.5" />
                      </a>
                    )}
                  </Button>
                </div>

                <div className="mt-5 border-t pt-5">
                  <p className="text-xs font-medium text-muted-foreground">
                    {tierCopy.cardHighlightsIntro}
                  </p>
                  <ul className="mt-3 flex flex-col gap-2 text-sm">
                    {tierCopy.cardHighlights.map((highlight) => (
                      <li
                        key={highlight.label}
                        className="flex items-start gap-2 leading-5 text-foreground/90"
                      >
                        {highlight.early ? (
                          <span
                            className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center text-amber-700 dark:text-amber-400"
                            data-highlight-status="early"
                            title={t.legend.early}
                          >
                            <ClockIcon
                              aria-hidden
                              className="size-3.5"
                              strokeWidth={2.25}
                            />
                            <span className="sr-only">{t.legend.early}:</span>
                          </span>
                        ) : (
                          <CheckIcon
                            aria-hidden
                            className={cn(
                              'mt-0.5 size-4 shrink-0',
                              isHighlighted
                                ? 'text-foreground'
                                : 'text-muted-foreground'
                            )}
                            data-highlight-status="included"
                          />
                        )}
                        <span>{highlight.label}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="mt-5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t pt-3.5">
                  {docsTier ? (
                    <>
                      <Link
                        className={footerLinkClassName}
                        data-tier-docs-link={docsTier}
                        href={hrefWithLocale(`/docs/${docsTier}`, locale)}
                      >
                        {t.tierDocs[docsTier]}
                        <ArrowRightIcon aria-hidden className="size-3" />
                      </Link>
                      <a
                        className={footerLinkClassName}
                        data-deliverables-link={docsTier}
                        href={`#${docsTier}-deliverables`}
                        onClick={(event) => {
                          const target = document.getElementById(
                            `${docsTier}-deliverables`
                          );

                          if (!target) return;

                          event.preventDefault();
                          target.scrollIntoView({
                            behavior: 'smooth',
                            block: 'start',
                          });
                          window.history.replaceState(
                            null,
                            '',
                            `#${docsTier}-deliverables`
                          );
                        }}
                      >
                        {t.seeDeliverables[docsTier]}
                        <ArrowDownIcon aria-hidden className="size-3" />
                      </a>
                    </>
                  ) : tier.id === 'enterprise' ? (
                    <button
                      className={cn(footerLinkClassName, 'cursor-pointer')}
                      type="button"
                      onClick={() => {
                        copyCardIntakePrompt(ENTERPRISE_AGENT_INTAKE_PROMPT);
                      }}
                    >
                      {isCardIntakePromptCopied ? (
                        <CheckIcon aria-hidden className="size-3" />
                      ) : (
                        <CopyIcon aria-hidden className="size-3" />
                      )}
                      {isCardIntakePromptCopied
                        ? t.copyIntakeCopied
                        : t.copyIntakeButton}
                    </button>
                  ) : (
                    tier.secondaryCtaHref &&
                    tierCopy.secondaryCtaLabel && (
                      <Link
                        className={footerLinkClassName}
                        href={{ pathname: tier.secondaryCtaHref }}
                      >
                        {tierCopy.secondaryCtaLabel}
                        <ArrowRightIcon aria-hidden className="size-3" />
                      </Link>
                    )
                  )}
                </div>
              </div>
            );
          })}
        </section>

        <ul
          className="mt-4 flex flex-wrap items-center justify-center gap-x-5 gap-y-1.5 text-xs text-muted-foreground"
          data-slot="pricing-terms-strip"
        >
          {t.terms.map((term) => (
            <li key={term} className="inline-flex items-center gap-1.5">
              <span
                aria-hidden
                className="size-1 shrink-0 rounded-full bg-muted-foreground/50"
              />
              <span>{term}</span>
            </li>
          ))}
        </ul>

        <div
          className="mt-8 flex flex-col gap-3 rounded-xl border bg-muted/25 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
          data-agent-prompt-cta
        >
          <div className="flex min-w-0 items-start gap-2 text-muted-foreground sm:items-center">
            <BotIcon className="mt-0.5 size-4 shrink-0 text-foreground sm:mt-0" />
            <span>
              {t.agentBannerPrefix}{' '}
              <Link
                className="font-mono font-medium text-foreground underline underline-offset-4"
                href="/pricing.md"
                prefetch={false}
              >
                /pricing.md
              </Link>{' '}
              {t.agentBannerSuffix}{' '}
              <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">
                Accept: text/markdown
              </code>
            </span>
          </div>
          <Button
            className="h-8 shrink-0 gap-1.5 self-start px-3 text-xs shadow-none sm:self-auto"
            data-copy-prompt-button
            size="sm"
            type="button"
            variant="outline"
            onClick={() => {
              copyBuyPrompt(BUY_VS_BUILD_AGENT_PROMPT);
            }}
          >
            {isBuyPromptCopied ? (
              <CheckIcon className="size-3.5" />
            ) : (
              <CopyIcon className="size-3.5" />
            )}
            {isBuyPromptCopied ? t.askAiCopied : t.askAiButton}
          </Button>
          <div className="sr-only" data-agent-prompt="buy-vs-build">
            {BUY_VS_BUILD_AGENT_PROMPT}
          </div>
          <div className="sr-only" data-agent-prompt="enterprise-intake">
            {ENTERPRISE_AGENT_INTAKE_PROMPT}
          </div>
        </div>

        <DeliveryStepsStrip locale={locale} />

        <ProDeliverables locale={locale} />

        <BusinessDeliverables locale={locale} />

        <section aria-labelledby="compare-heading" className="mt-16">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
            <h2
              className="text-2xl font-semibold tracking-tight"
              id="compare-heading"
            >
              {t.compareHeading}
            </h2>
            <Link
              className="self-start rounded-sm text-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:self-auto"
              data-slot="compare-editors-link"
              href={hrefWithLocale('/docs/comparison', locale)}
            >
              {t.compareLink}
              <span className="whitespace-nowrap">
                {' '}
                <ArrowRightIcon
                  aria-hidden
                  className="inline size-3.5 align-[-2px]"
                />
              </span>
            </Link>
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <MatrixLegend locale={locale} />
            <p
              className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground md:hidden"
              data-slot="compare-swipe-hint"
            >
              {t.compareSwipeHint}
              <ArrowRightIcon aria-hidden className="size-3" />
            </p>
          </div>
          <div className="relative mt-3 overflow-x-auto rounded-xl border bg-card [--cap-w:136px] md:[--cap-w:240px]">
            <table className="w-full border-separate border-spacing-0 text-left text-sm md:min-w-[880px] md:table-fixed">
              <colgroup>
                <col className="w-(--cap-w)" />
                {PRICING_TIERS.map((tier) => (
                  <col key={tier.id} />
                ))}
              </colgroup>
              <thead>
                <tr>
                  <th
                    className="sticky left-0 z-20 w-(--cap-w) min-w-(--cap-w) border-b bg-card px-3 py-2.5 text-xs font-medium text-muted-foreground shadow-[6px_0_8px_-6px_rgb(0_0_0/0.12)] md:shadow-none"
                    scope="col"
                  >
                    {t.capability}
                  </th>
                  {PRICING_TIERS.map((tier) => {
                    const price = formatTierHeadlinePrice(tier, t);
                    const isPro = tier.id === 'pro';

                    return (
                      <th
                        key={tier.id}
                        aria-label={`${tier.name} ${price.primary}${price.unit ?? ''}`}
                        className={cn(
                          'min-w-[104px] border-b px-2 py-3 text-center',
                          isPro && cn('border-x border-x-border', PRO_COL_TINT)
                        )}
                        scope="col"
                      >
                        <span className="flex flex-col items-center gap-0.5">
                          <span className="text-xs font-semibold whitespace-nowrap text-foreground">
                            {tier.name}
                          </span>
                          <span className="text-xs font-normal whitespace-nowrap text-muted-foreground tabular-nums">
                            {price.primary}
                            {price.unit}
                          </span>
                        </span>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              {PRICING_MATRIX_GROUPS.map((group) => (
                <tbody key={group.id}>
                  <tr>
                    <th
                      className="border-b bg-muted/50 p-0 text-left"
                      colSpan={PRICING_TIERS.length + 1}
                      scope="colgroup"
                    >
                      <span className="sticky left-0 inline-block px-3 py-1.5 font-mono text-xs font-medium tracking-wider whitespace-nowrap text-muted-foreground uppercase">
                        {group.label[locale]}
                      </span>
                    </th>
                  </tr>
                  {group.rows.map((row, index) => {
                    const last = index === group.rows.length - 1;

                    return (
                      <tr key={row.id}>
                        <th
                          className={cn(
                            'sticky left-0 z-10 w-(--cap-w) min-w-(--cap-w) bg-card px-3 py-2 text-[13px] leading-snug font-medium text-foreground shadow-[6px_0_8px_-6px_rgb(0_0_0/0.12)] md:shadow-none',
                            !last && 'border-b border-border/60'
                          )}
                          scope="row"
                        >
                          {row.label[locale]}
                        </th>
                        {PRICING_TIERS.map((tier) => {
                          const isPro = tier.id === 'pro';

                          return (
                            <td
                              key={tier.id}
                              className={cn(
                                'px-2 py-2.5 text-center',
                                isPro &&
                                  cn('border-x border-x-border', PRO_COL_TINT),
                                !last && 'border-b border-border/60'
                              )}
                            >
                              <MatrixCellValue
                                cell={row.cells[tier.id]}
                                locale={locale}
                              />
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              ))}
            </table>
          </div>
        </section>

        <section
          aria-labelledby="founding-plus-heading"
          className="mt-16 rounded-xl border bg-muted/30 p-6 md:p-8"
        >
          <div className="flex flex-col justify-between gap-6 md:flex-row md:items-start">
            <div className="max-w-3xl">
              <div className="inline-flex items-center gap-1.5 font-mono text-xs font-medium text-muted-foreground uppercase">
                <PlateProIcon className="size-3.5 text-foreground" />
                <span>{t.foundingBadge}</span>
              </div>
              <h2
                className="mt-2 text-xl font-semibold tracking-tight"
                id="founding-plus-heading"
              >
                {t.foundingPlus.title}
              </h2>
              <ul className="mt-4 grid grid-cols-1 gap-x-6 gap-y-2.5 text-sm text-muted-foreground sm:grid-cols-2">
                {t.foundingPlus.rules.map((rule) => {
                  const sep = locale === 'cn' ? '：' : ': ';
                  const splitAt = rule.indexOf(sep);
                  const lead = splitAt > 0 ? rule.slice(0, splitAt) : null;
                  const rest =
                    splitAt > 0 ? rule.slice(splitAt + sep.length) : rule;

                  return (
                    <li key={rule} className="flex items-start gap-2">
                      <CheckIcon
                        aria-hidden
                        className="mt-0.5 size-4 shrink-0 text-foreground/70"
                      />
                      <span>
                        {lead && (
                          <strong className="font-medium text-foreground">
                            {lead}
                            {sep}
                          </strong>
                        )}
                        {rest}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>

            <div className="flex shrink-0 flex-col gap-2">
              <Button asChild className="shadow-none" size="sm">
                <Link href={accountHref}>
                  {t.manageAccount}
                  <ArrowRightIcon className="size-3.5" />
                </Link>
              </Button>
            </div>
          </div>
        </section>

        <section
          aria-labelledby="faq-heading"
          className="mt-16 grid grid-cols-1 gap-6 lg:grid-cols-3 lg:gap-10"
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
          </div>
          <Accordion
            className="rounded-xl border bg-card px-5 lg:col-span-2"
            collapsible
            type="single"
          >
            {t.faq.map((item) => (
              <AccordionItem key={item.question} value={item.question}>
                <AccordionTrigger className="text-base hover:no-underline">
                  {item.question}
                </AccordionTrigger>
                <AccordionContent className="leading-relaxed text-muted-foreground">
                  {item.answer}
                </AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </section>

        <nav
          aria-labelledby="legal-links-heading"
          className="mt-16 flex flex-col gap-3 border-t pt-6 text-sm md:flex-row md:items-center md:justify-between"
          data-slot="pricing-legal-links"
        >
          <h2
            className="inline-flex items-center gap-1.5 font-mono text-xs font-medium text-muted-foreground uppercase"
            id="legal-links-heading"
          >
            <ScaleIcon className="size-3.5 text-foreground" />
            {t.legalHeading}
          </h2>
          <ul className="flex flex-wrap items-center gap-x-5 gap-y-2">
            {(
              [
                ['license', '/docs/license', false],
                ['proDocs', '/docs/pro', true],
                ['businessDocs', '/docs/business', true],
                ['terms', '/terms', false],
                ['privacy', '/privacy', false],
                ['security', '/security', false],
              ] as const
            ).map(([key, href, localized]) => (
              <li key={key}>
                <Link
                  className="font-medium text-foreground underline-offset-4 hover:underline"
                  href={localized ? hrefWithLocale(href, locale) : href}
                >
                  {t.legalLinks[key]}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </div>
  );
}
