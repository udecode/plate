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
  type PricingMatrixCell,
  type PricingMatrixTone,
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
    enterpriseBillingNote: '异步报价 · 无销售电话',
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
    foundingBadge: 'Founding Plus 永久权益保障',
    foundingPlus: {
      rules: [
        '现有 Plate Plus Personal 终身版买家（€299）将以 Founding Plus 身份保留 1 个开发者席位的终身 Pro 权限（含模板、@plate-pro/* 模块与 Pro 技能），升级至 Pro 组织版时首年可享 $299 抵扣（首年 $1,191，次年起 $1,490/年）。',
        '现有 Plate Plus Teams 终身版买家（€799）保留终身 Pro 权限，并自动从 5 席位升级为 1 个组织（不限开发者），与 Pro 权益一致。',
        'Founding Plus 持有者可在 platejs.org/account 管理终身访问、组织 GitHub 席位与 API Key。',
        '所有 Founding Plus 持有者均保留 Plate Plus 模板与组件的原有客户项目使用权，升级至 Business（$4,990/年）时自动享 20% 忠实用户折扣。',
      ],
      title: 'Founding Plus（现有 Plate Plus 终身版买家）',
    },
    freeBillingNote: 'MIT 永久开源',
    heroSubtitle:
      '核心编辑器包、插件、编解码器与复制式 UI 组件永久 MIT 开源。付费方案提供全栈模板、自有源码模块与服务端安全。',
    heroTitle: '完全拥有你的编辑器，只为全栈模板、模块与服务端安全付费。',
    legalHeading: '许可与法律',
    legend: {
      custom: '定制 / 说明',
      early: '早期访问',
      no: '不包含',
      yes: '已包含 / 已上线',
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
    metaLine: ['按年授权', '美元计价 · 不含税', '1 组织不限开发者与自有应用'],
    monthlyBillingNote: (monthly: number) => `约 $${monthly}/月 · Beta 价`,
    priceYearUnit: '/年',
    seeDeliverables: {
      business: `查看安全与 ${BUSINESS_CANARY_COUNT} 项测试`,
      pro: `查看模板与 ${PRO_SLICE_COUNT} 个模块`,
    },
    terms: [
      '仅按年计费，无月付方案',
      '1 组织 · 不限开发者与自有应用',
      '正常取消后保留已安装代码',
      '数字源码授权一经开通不予退款（不含税）',
    ],
    tierDocs: {
      business: '查看 Business 文档',
      pro: '查看 Pro 文档',
    },
    tiers: {
      business: {
        badge: '零 PII',
        cardAvailabilityNote: '早期访问 · 自托管',
        cardDescription:
          '部署在你自有基础设施中的服务端安全模块与形式化验证 CI。',
        cardHighlights: [
          '安全内核与字段级 ACL',
          '零网络合规 PDF 导出',
          '沙箱化 AI 智能体写入',
          'WORM 审计链与审批',
          'plate verify CI 与 Action',
          `${BUSINESS_CANARY_COUNT} 项必拦安全测试`,
        ],
        cardHighlightsIntro: '包含 Pro 全部内容，外加：',
        ctaEarlyAccess: '申请早期访问',
        ctaLive: '开通 Business',
      },
      enterprise: {
        badge: 'OEM · 异步',
        cardAvailabilityNote: '书面报价 · 发票结算',
        cardDescription: 'OEM 授权、多实体范围与定制条款，全程邮件异步沟通。',
        cardHighlights: [
          'OEM 与客户源码再分发',
          '多实体组织授权范围',
          '定制 DPA 与安全问卷',
          '发票结算、LTS 与 SLA',
          '可选离线 CI 交付',
        ],
        cardHighlightsIntro: '包含 Business 全部内容，外加：',
        ctaLabel: '申请书面报价',
      },
      free: {
        cardAvailabilityNote: '现已可用 · 公开仓库与 npm',
        cardDescription:
          '包含全部核心包、插件、编解码器与 UI 套件，永久 MIT 开源。',
        cardHighlights: [
          '全部 MIT 包与编解码器',
          '复制式 shadcn Plate UI 套件',
          'BYOK AI 与 WebMCP 钩子',
          '可自托管的实时同步',
          '公开编程智能体技能',
          '面向智能体的文档与 /llms.txt',
        ],
        cardHighlightsIntro: '完整编辑器，包含：',
        ctaLabel: '免费开始',
        secondaryCtaLabel: '打开构建器',
      },
      pro: {
        badge: 'Beta 价',
        cardAvailabilityNote: 'Space 已上线 · 模块早期访问',
        cardDescription: '全栈应用模板，配套自托管部署与持续升级技能。',
        cardHighlights: [
          'Plate Space、Paper 与 Plate Agent',
          'Space Mobile（Expo）应用',
          `${PRO_SLICE_COUNT} 个 @plate-pro/* 模块`,
          '随附模块私有 README',
          '4 个部署与升级技能',
          'Playwright UI 与 IME 测试套件',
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
    enterpriseBillingNote: 'Async quote · no sales calls',
    faq: PRICING_FAQ,
    faqHeading: 'Questions',
    faqPrompt: 'Still deciding? Email',
    foundingBadge: 'Founding Plus grandfathering',
    foundingPlus: {
      rules: FOUNDING_PLUS_SUMMARY.rules,
      title: FOUNDING_PLUS_SUMMARY.title,
    },
    freeBillingNote: 'MIT open source forever',
    heroSubtitle:
      'Every core package, plugin, codec, and UI kit stays MIT. Paid tiers add full-stack apps, copy-owned modules, and self-hosted security.',
    heroTitle: 'Own your editor. Pay only for apps, modules, and security.',
    legalHeading: 'License and legal',
    legend: {
      custom: 'Custom / info',
      early: 'Early access',
      no: 'Not included',
      yes: 'Included / live',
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
    metaLine: [
      'Annual licensing',
      'Prices exclude applicable VAT and taxes',
      '1 org, unlimited devs & own apps',
    ],
    monthlyBillingNote: (monthly: number) => `~$${monthly}/mo · Beta rate`,
    priceYearUnit: '/yr',
    seeDeliverables: {
      business: `See security & ${BUSINESS_CANARY_COUNT} checks`,
      pro: `See apps & ${PRO_SLICE_COUNT} modules`,
    },
    terms: [
      'Annual billing only, no monthly plan',
      '1 org · unlimited devs & own apps',
      'Perpetual fallback on installed code',
      'Non-refundable once provisioned (excl. VAT)',
    ],
    tierDocs: {
      business: 'Explore Business docs',
      pro: 'Explore Pro docs',
    },
    tiersAriaLabel: 'Pricing tiers',
  },
} as const;

const EMERALD_CHECK = 'text-emerald-600 dark:text-emerald-400';

const PRO_TINT =
  'bg-card bg-linear-to-r from-emerald-50/90 to-emerald-50/90 dark:from-emerald-950/50 dark:to-emerald-950/50';

const TIER_BADGE: Record<PricingTierId, string> = {
  business:
    'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  enterprise: 'border-border bg-transparent text-foreground/80',
  free: 'border-border bg-transparent text-foreground/80',
  pro: 'border-emerald-500/30 bg-emerald-700 text-white dark:bg-emerald-500 dark:text-emerald-950',
};

const TONE_PILL: Record<Exclude<PricingMatrixTone, 'no'>, string> = {
  custom: 'border-border bg-background/60 text-foreground',
  early:
    'border-amber-500/25 bg-amber-500/12 text-amber-800 dark:text-amber-400',
  yes: 'border-emerald-500/25 bg-emerald-500/12 text-emerald-700 dark:text-emerald-400',
};

const TONE_ICON = {
  custom: null,
  early: ClockIcon,
  yes: CheckIcon,
} as const;

const LEGEND_TONES = ['yes', 'early', 'custom', 'no'] as const;

function MatrixPill({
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
        className="relative inline-flex text-muted-foreground/50"
        title={t.legend.no}
      >
        <MinusIcon aria-hidden className="size-4" />
        <span className="sr-only">{t.legend.no}</span>
      </span>
    );
  }

  const Icon = TONE_ICON[cell.tone];
  const note = cell.note?.[locale];

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs leading-4 font-medium whitespace-nowrap tabular-nums',
        TONE_PILL[cell.tone],
        note &&
          'cursor-help underline decoration-current/40 decoration-dotted underline-offset-2'
      )}
      title={note}
    >
      {Icon && (
        <Icon aria-hidden className="size-3 shrink-0" strokeWidth={2.5} />
      )}
      {cell.label?.[locale] ?? t.legend[cell.tone]}
    </span>
  );
}

function MatrixLegend({ locale }: { locale: PricingLocale }) {
  const t = COPY[locale];

  return (
    <ul className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
      {LEGEND_TONES.map((tone) => {
        const Icon = tone === 'no' ? MinusIcon : TONE_ICON[tone];

        return (
          <li key={tone} className="inline-flex items-center gap-1.5">
            <span
              className={cn(
                'inline-flex size-4 items-center justify-center rounded-full border',
                tone === 'no'
                  ? 'border-border text-muted-foreground/60'
                  : TONE_PILL[tone]
              )}
            >
              {Icon && (
                <Icon aria-hidden className="size-2.5" strokeWidth={3} />
              )}
            </span>
            {t.legend[tone]}
          </li>
        );
      })}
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
    billingNote: t.monthlyBillingNote(Math.round(tier.annualPriceUsd / 12)),
    primary: `$${tier.annualPriceUsd.toLocaleString('en-US')}`,
    unit: t.priceYearUnit,
  };
}

function getLocalizedTierCopy(tier: PricingTier, locale: PricingLocale) {
  if (locale === 'en') {
    return {
      badge: tier.badge,
      cardAvailabilityNote: tier.cardAvailabilityNote,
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
    cardAvailabilityNote: cnTier.cardAvailabilityNote,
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

        <section className="mx-auto max-w-3xl text-center">
          <h1 className="text-3xl leading-[1.08] font-semibold tracking-tight text-balance sm:text-4xl lg:text-5xl">
            {t.heroTitle}
          </h1>
          <p className="mx-auto mt-2 max-w-2xl text-sm text-balance text-muted-foreground sm:mt-2.5 sm:text-base">
            {t.heroSubtitle}
          </p>
          <ul className="mt-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {t.metaLine.map((item) => (
              <li
                key={item}
                className="inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <span
                  aria-hidden
                  className="size-1 shrink-0 rounded-full bg-emerald-500/70"
                />
                {item}
              </li>
            ))}
          </ul>
        </section>

        <section
          aria-label={t.tiersAriaLabel}
          className="mt-4 grid gap-px overflow-hidden rounded-xl border bg-border md:mt-6 md:grid-cols-2 min-[75rem]:grid-cols-4"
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
            const secondaryClassName = cn(
              'w-full text-foreground shadow-none',
              isHighlighted &&
                'hover:bg-emerald-500/10 dark:hover:bg-emerald-500/10'
            );

            return (
              <div
                key={tier.id}
                className={cn(
                  'row-span-6 grid grid-rows-subgrid gap-0 p-4 xl:p-5',
                  isHighlighted
                    ? 'bg-card bg-linear-to-b from-emerald-50/85 to-emerald-50/40 dark:from-emerald-950/45 dark:to-emerald-950/20'
                    : 'bg-card'
                )}
                data-pricing-tier={tier.id}
              >
                <div className="flex h-6 items-center justify-between gap-2">
                  <h2 className="text-base font-semibold">{tier.name}</h2>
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

                <div className="mt-4">
                  <div className="flex items-baseline gap-1">
                    <span className="text-3xl font-semibold tracking-tight tabular-nums">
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

                <div className="mt-4 flex flex-col gap-1">
                  <Button
                    asChild
                    className={cn(
                      'w-full shadow-none',
                      isHighlighted &&
                        'bg-emerald-700 text-white hover:bg-emerald-800 dark:bg-emerald-500 dark:text-emerald-950 dark:hover:bg-emerald-400'
                    )}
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

                  {docsTier ? (
                    <Button
                      asChild
                      className={secondaryClassName}
                      data-tier-docs-link={docsTier}
                      size="sm"
                      variant="ghost"
                    >
                      <Link href={hrefWithLocale(`/docs/${docsTier}`, locale)}>
                        {t.tierDocs[docsTier]}
                        <ArrowRightIcon className="size-3.5" />
                      </Link>
                    </Button>
                  ) : tier.id === 'enterprise' ? (
                    <Button
                      className={secondaryClassName}
                      size="sm"
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        copyCardIntakePrompt(ENTERPRISE_AGENT_INTAKE_PROMPT);
                      }}
                    >
                      {isCardIntakePromptCopied ? (
                        <CheckIcon className="size-3.5" />
                      ) : (
                        <CopyIcon className="size-3.5" />
                      )}
                      {isCardIntakePromptCopied
                        ? t.copyIntakeCopied
                        : t.copyIntakeButton}
                    </Button>
                  ) : (
                    tier.secondaryCtaHref &&
                    tierCopy.secondaryCtaLabel && (
                      <Button
                        asChild
                        className={secondaryClassName}
                        size="sm"
                        variant="ghost"
                      >
                        <Link href={{ pathname: tier.secondaryCtaHref }}>
                          {tierCopy.secondaryCtaLabel}
                          <ArrowRightIcon className="size-3.5" />
                        </Link>
                      </Button>
                    )
                  )}
                </div>

                <div className="mt-4 border-t pt-4">
                  <p className="text-xs text-muted-foreground">
                    {tierCopy.cardAvailabilityNote}
                  </p>
                  <p className="mt-2.5 text-sm font-medium text-foreground">
                    {tierCopy.cardHighlightsIntro}
                  </p>
                  <ul className="mt-2.5 flex flex-col gap-2 text-sm">
                    {tierCopy.cardHighlights.map((highlight) => (
                      <li
                        key={highlight}
                        className="flex items-start gap-2 leading-5 text-foreground/90"
                      >
                        <CheckIcon
                          className={cn(
                            'mt-0.5 size-4 shrink-0',
                            EMERALD_CHECK
                          )}
                        />
                        <span>{highlight}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="mt-4 flex items-end">
                  {docsTier && (
                    <a
                      className="inline-flex items-center gap-1 rounded-sm text-sm font-medium whitespace-nowrap text-foreground/80 underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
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
                      <ArrowDownIcon aria-hidden className="size-3.5" />
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </section>

        <ul className="mt-5 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-xs text-muted-foreground">
          {t.terms.map((term) => (
            <li key={term} className="flex items-center gap-1.5">
              <CheckIcon className={cn('size-3.5 shrink-0', EMERALD_CHECK)} />
              <span>{term}</span>
            </li>
          ))}
        </ul>

        <div
          className="mt-5 flex flex-col gap-3 rounded-xl border bg-muted/30 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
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
              className="self-start rounded-sm text-sm font-medium text-emerald-700 underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:self-auto dark:text-emerald-400"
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
                          'min-w-[104px] border-b px-2 py-2.5 text-center',
                          isPro &&
                            cn('border-x border-x-emerald-500/30', PRO_TINT)
                        )}
                        scope="col"
                      >
                        <span className="flex flex-col items-center gap-1">
                          <span
                            className={cn(
                              'text-xs font-semibold whitespace-nowrap text-foreground',
                              isPro &&
                                'inline-flex items-center rounded-md bg-emerald-700 px-2 py-0.5 text-white dark:bg-emerald-500 dark:text-emerald-950'
                            )}
                          >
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
                                'px-2 py-2 text-center',
                                isPro &&
                                  cn(
                                    'border-x border-x-emerald-500/30',
                                    PRO_TINT
                                  ),
                                !last &&
                                  (isPro
                                    ? 'border-b border-b-emerald-500/15'
                                    : 'border-b border-border/60')
                              )}
                            >
                              <MatrixPill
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
                {t.foundingPlus.rules.map((rule) => (
                  <li key={rule} className="flex items-start gap-2">
                    <CheckIcon
                      className={cn('mt-0.5 size-4 shrink-0', EMERALD_CHECK)}
                    />
                    <span>{rule}</span>
                  </li>
                ))}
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
          className="mt-16 flex flex-col gap-3 rounded-xl border bg-muted/30 px-5 py-4 text-sm md:flex-row md:items-center md:justify-between"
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
