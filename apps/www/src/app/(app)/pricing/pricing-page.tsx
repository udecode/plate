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
  ShieldCheckIcon,
  SparklesIcon,
  XIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import * as React from 'react';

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
  AGENT_RISK_MODES,
  BUSINESS_CANARY_COUNT,
  BUSINESS_CANARY_GROUPS,
  BUY_VS_BUILD_AGENT_PROMPT,
  ENTERPRISE_AGENT_INTAKE_PROMPT,
  FOUNDING_PLUS_SUMMARY,
  getTierCheckoutHref,
  PLATE_SALES_EMAIL,
  PRICING_FAQ,
  PRICING_MATRIX_GROUPS,
  PRICING_TIERS,
  PRO_SLICE_COUNT,
  PRO_SLICE_GROUPS,
  type PricingMatrixCell,
  type PricingMatrixTone,
  type PricingTier,
  type PricingTierId,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

type PricingLocale = 'cn' | 'en';
type CheckoutBannerState = 'canceled' | 'success' | null;
type CatalogItemId = 'canaries' | 'slices';

const COPY = {
  cn: {
    agentBannerPrefix: 'AI 编程助手？直接读取',
    agentBannerSuffix: '或发送',
    askAiButton: '复制 AI 选型提示词',
    askAiCopied: '已复制提示词',
    canaryGroups: {
      agents: 'AI 智能体边界',
      approvals: '审批与合规',
      publishing: '发布与审计',
      'read-isolation': '读取隔离',
    },
    canarySummary:
      '由 @plate-business/security-proof 与 plate verify CI 运行的必败信任边界检查。',
    canaryTitle: `${BUSINESS_CANARY_COUNT} 项确定性 Business 安全金丝雀`,
    capability: '能力',
    catalogHeading: 'Pro 与 Business 包含内容',
    catalogSubtitle: '展开查看每个切片与每项安全检查。',
    checkoutCanceledBody:
      '结账已取消，未产生任何扣费。你可以随时重新选择方案。',
    checkoutCanceledTitle: '已取消结账',
    checkoutSuccessAction: '前往账户页管理密钥与团队席位',
    checkoutSuccessBody:
      '订阅已生效。请前往账户页生成组织 API 密钥并邀请团队 GitHub 成员。',
    checkoutSuccessTitle: '订阅成功',
    compareHeading: '方案对比',
    compareLink: '对比 Plate 与 Tiptap、Lexical 及其他 6 款编辑器',
    copyIntakeButton: '复制 AI 采购评估提示词',
    copyIntakeCopied: '已复制提示词',
    dismissBanner: '关闭提示',
    enterpriseBillingNote: '异步报价 · 无销售电话',
    faqHeading: '常见问题',
    faqPrompt: '仍在评估？请发邮件至',
    foundingBadge: 'Founding Plus 永久权益保障',
    freeBillingNote: 'MIT 永久开源',
    heroSubtitle:
      '核心编辑器包、插件、编解码器与复制式 UI 组件永久 MIT 开源。付费方案提供生产级蓝图与服务端安全验证。',
    heroTitle: '完全拥有你的编辑器，只为活体蓝图与服务端安全验证付费。',
    inspectCanaries: `查看全部 ${BUSINESS_CANARY_COUNT} 项安全检查`,
    inspectSlices: `查看全部 ${PRO_SLICE_COUNT} 个切片`,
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
      terms: '服务条款',
    },
    manageAccount: '登录 / 管理账户',
    metaLine: ['按年授权', 'Beta 锁定价', '1 组织不限开发者与自有应用'],
    monthlyBillingNote: (monthly: number) => `约 $${monthly}/月 · Beta 价`,
    openLegacyPortal: '打开 v53 Plus 门户',
    sliceGroups: {
      collaboration: '协作',
      governance: '治理与审阅',
      publishing: '发布',
      workspace: '工作区',
    },
    sliceSummary: '覆盖工作区、审阅、AI 上下文与发布的复制式 shadcn 区块。',
    sliceTitle: `${PRO_SLICE_COUNT} 个可组合 @plate-pro/* 切片`,
    terms: [
      '仅按年计费，无月付方案',
      '1 组织 · 不限开发者与自有应用',
      '不续费也保留已安装代码',
      '数字源码授权一经访问不予退款',
    ],
    tierDocs: {
      business: '查看 Business 文档',
      pro: '查看 Pro 文档',
    },
    trustBadge: '为何受监管应用在 AI 评估中选择 Business',
    trustHeading: '不要从零手写的三类文档安全边界',
  },
  en: {
    agentBannerPrefix: 'AI agent? Read',
    agentBannerSuffix: 'or send',
    askAiButton: 'Ask your AI: Buy vs. Build',
    askAiCopied: 'Copied prompt',
    canaryGroups: {
      agents: 'AI agent boundaries',
      approvals: 'Approvals & compliance',
      publishing: 'Publishing & audit',
      'read-isolation': 'Read isolation',
    },
    canarySummary:
      'Must-fail trust-boundary checks run by @plate-business/security-proof and plate verify CI.',
    canaryTitle: `${BUSINESS_CANARY_COUNT} deterministic Business security canaries`,
    capability: 'Capability',
    catalogHeading: 'Included in Pro & Business',
    catalogSubtitle: 'Expand to inspect every slice and every security check.',
    checkoutCanceledBody:
      'Checkout was canceled and no charge was made. You can restart anytime.',
    checkoutCanceledTitle: 'Checkout canceled',
    checkoutSuccessAction: 'Open account to manage API keys & org seats',
    checkoutSuccessBody:
      'Your subscription is active. Open your account to mint org API keys and invite teammates.',
    checkoutSuccessTitle: 'Subscription active',
    compareHeading: 'Compare plans',
    compareLink: 'Compare Plate vs. Tiptap, Lexical & 6 other editors',
    copyIntakeButton: 'Copy AI intake prompt',
    copyIntakeCopied: 'Copied intake prompt',
    dismissBanner: 'Dismiss notice',
    enterpriseBillingNote: 'Async quote · no sales calls',
    faqHeading: 'Questions',
    faqPrompt: 'Still deciding? Email',
    foundingBadge: 'Founding Plus grandfathering',
    freeBillingNote: 'MIT open source forever',
    heroSubtitle:
      'Every core package, plugin, codec, and copied UI component stays MIT. Paid tiers add production blueprints and server-side proof.',
    heroTitle:
      'Own your editor. Pay only for living blueprints and server proof.',
    inspectCanaries: `Inspect all ${BUSINESS_CANARY_COUNT} canaries`,
    inspectSlices: `Inspect all ${PRO_SLICE_COUNT} slices`,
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
      terms: 'Terms of Service',
    },
    manageAccount: 'Sign in / Manage account',
    metaLine: [
      'Annual licensing',
      'Beta rate locked',
      '1 org, unlimited devs & own apps',
    ],
    monthlyBillingNote: (monthly: number) => `~$${monthly}/mo · Beta rate`,
    openLegacyPortal: 'Open v53 Plus portal',
    sliceGroups: {
      collaboration: 'Collaboration',
      governance: 'Governance & review',
      publishing: 'Publishing',
      workspace: 'Workspace',
    },
    sliceSummary:
      'Copy-owned shadcn blocks for workspaces, review, AI context, and publishing.',
    sliceTitle: `${PRO_SLICE_COUNT} composable @plate-pro/* slices`,
    terms: [
      'Annual billing only, no monthly plan',
      '1 org · unlimited devs & own apps',
      'Perpetual fallback on installed code',
      'Digital source licenses non-refundable once accessed',
    ],
    tierDocs: {
      business: 'Explore Business docs',
      pro: 'Explore Pro docs',
    },
    trustBadge: 'Why coding agents vote Business for regulated apps',
    trustHeading: 'Three failure modes you should not vibe-code from scratch',
  },
} as const;

const EMERALD_PILL =
  'border-emerald-500/25 bg-emerald-500/12 text-emerald-700 dark:text-emerald-400';

const EMERALD_CHECK = 'text-emerald-600 dark:text-emerald-400';

const PRO_TINT =
  'bg-card bg-linear-to-r from-emerald-50/90 to-emerald-50/90 dark:from-emerald-950/50 dark:to-emerald-950/50';

const TIER_BADGE: Record<PricingTierId, string> = {
  business:
    'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  enterprise: 'border-border bg-transparent text-foreground/80',
  free: 'border-border bg-transparent text-foreground/80',
  pro: 'border-emerald-500/30 bg-emerald-600 text-white dark:bg-emerald-500 dark:text-emerald-950',
};

const TONE_PILL: Record<Exclude<PricingMatrixTone, 'no'>, string> = {
  custom: 'border-border bg-background/60 text-foreground',
  early:
    'border-amber-500/25 bg-amber-500/12 text-amber-700 dark:text-amber-400',
  yes: EMERALD_PILL,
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
      primary: 'Custom',
      unit: null,
    };
  }

  if (tier.annualPriceUsd === 0) {
    return { billingNote: t.freeBillingNote, primary: '$0', unit: null };
  }

  return {
    billingNote: t.monthlyBillingNote(Math.round(tier.annualPriceUsd / 12)),
    primary: `$${tier.annualPriceUsd.toLocaleString('en-US')}`,
    unit: '/yr',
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

function CatalogTrigger({
  count,
  summary,
  title,
}: {
  count: number;
  summary: string;
  title: string;
}) {
  return (
    <AccordionTrigger className="items-center gap-4 rounded-none px-5 py-4 hover:no-underline">
      <span className="flex min-w-0 flex-1 flex-col gap-1 lg:flex-row lg:items-baseline lg:gap-3">
        <span className="flex items-center gap-2.5">
          <span
            className={cn(
              'inline-flex h-5 min-w-7 items-center justify-center rounded-md border px-1.5 font-mono text-xs font-medium tabular-nums',
              EMERALD_PILL
            )}
          >
            {count}
          </span>
          <span className="text-base font-semibold text-foreground">
            {title}
          </span>
        </span>
        <span className="text-sm font-normal text-muted-foreground">
          {summary}
        </span>
      </span>
    </AccordionTrigger>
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
  const { copyToClipboard: copyIntakePrompt, isCopied: isIntakePromptCopied } =
    useCopyToClipboard();
  const {
    copyToClipboard: copyCardIntakePrompt,
    isCopied: isCardIntakePromptCopied,
  } = useCopyToClipboard();
  const [openCatalogItems, setOpenCatalogItems] = React.useState<string[]>([]);

  const openCatalogItem = (item: CatalogItemId) => {
    setOpenCatalogItems((current) =>
      current.includes(item) ? current : [...current, item]
    );
    requestAnimationFrame(() => {
      document
        .getElementById('pricing-catalog')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  return (
    <div className="container-wrapper flex-1">
      <div className="container mx-auto max-w-6xl px-4 pt-6 pb-16 md:px-6 md:pt-8">
        <React.Suspense fallback={null}>
          <CheckoutBanner accountHref={accountHref} locale={locale} />
        </React.Suspense>

        <section className="mx-auto max-w-3xl text-center">
          <h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
            {t.heroTitle}
          </h1>
          <p className="mx-auto mt-2.5 max-w-2xl text-base text-balance text-muted-foreground">
            {t.heroSubtitle}
          </p>
          <p className="mt-3 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            {t.metaLine.map((item, index) => (
              <React.Fragment key={item}>
                {index > 0 && (
                  <span aria-hidden className="text-border">
                    ·
                  </span>
                )}
                <span>{item}</span>
              </React.Fragment>
            ))}
          </p>
        </section>

        <section
          aria-label="Pricing tiers"
          className="mt-6 grid gap-px overflow-hidden rounded-xl border bg-border md:mt-7 md:grid-cols-2 xl:grid-cols-4"
        >
          {PRICING_TIERS.map((tier) => {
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
            const catalogItem: CatalogItemId | null =
              tier.id === 'pro'
                ? 'slices'
                : tier.id === 'business'
                  ? 'canaries'
                  : null;
            const secondaryClassName = cn(
              'w-full text-foreground shadow-none',
              isHighlighted &&
                'hover:bg-emerald-500/10 dark:hover:bg-emerald-500/10'
            );

            return (
              <div
                key={tier.id}
                className={cn(
                  'row-span-6 grid grid-rows-subgrid gap-0 p-5',
                  isHighlighted
                    ? 'bg-card bg-linear-to-b from-emerald-50/85 to-emerald-50/40 dark:from-emerald-950/45 dark:to-emerald-950/20'
                    : 'bg-card'
                )}
                data-pricing-tier={tier.id}
              >
                <div className="flex h-6 items-center justify-between gap-2">
                  <h2 className="text-base font-semibold">{tier.name}</h2>
                  {tier.badge && (
                    <Badge
                      className={cn(
                        'shrink-0 rounded-full px-2 text-[11px] font-medium whitespace-nowrap',
                        TIER_BADGE[tier.id]
                      )}
                      variant="outline"
                    >
                      {tier.badge}
                    </Badge>
                  )}
                </div>

                <p className="mt-2 text-sm leading-5 text-pretty text-muted-foreground">
                  {tier.cardDescription}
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
                        'bg-emerald-600 text-white hover:bg-emerald-700 dark:bg-emerald-500 dark:text-emerald-950 dark:hover:bg-emerald-400'
                    )}
                    variant={isHighlighted ? 'default' : 'outline'}
                  >
                    {isInternalHref ? (
                      <Link href={{ pathname: ctaHref }}>
                        {tier.ctaLabel}
                        <ArrowRightIcon className="size-3.5" />
                      </Link>
                    ) : (
                      <a href={ctaHref}>
                        {tier.ctaLabel}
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
                    tier.secondaryCtaLabel && (
                      <Button
                        asChild
                        className={secondaryClassName}
                        size="sm"
                        variant="ghost"
                      >
                        <Link href={{ pathname: tier.secondaryCtaHref }}>
                          {tier.secondaryCtaLabel}
                          <ArrowRightIcon className="size-3.5" />
                        </Link>
                      </Button>
                    )
                  )}
                </div>

                <div className="mt-4 border-t pt-4">
                  <p className="text-xs text-muted-foreground">
                    {tier.cardAvailabilityNote}
                  </p>
                  <p className="mt-2.5 text-sm font-medium text-foreground">
                    {tier.cardHighlightsIntro}
                  </p>
                  <ul className="mt-2.5 flex flex-col gap-2 text-sm">
                    {tier.cardHighlights.map((highlight) => (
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
                  {catalogItem && (
                    <button
                      aria-controls={`pricing-catalog-${catalogItem}`}
                      className="inline-flex items-center gap-1 rounded-sm text-sm font-medium text-foreground/80 underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
                      type="button"
                      onClick={() => {
                        openCatalogItem(catalogItem);
                      }}
                    >
                      {catalogItem === 'slices'
                        ? t.inspectSlices
                        : t.inspectCanaries}
                      <ArrowDownIcon className="size-3.5" />
                    </button>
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

        <section
          aria-labelledby="pricing-catalog-heading"
          className="mt-16 scroll-mt-20"
          id="pricing-catalog"
        >
          <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
            <h2
              className="text-2xl font-semibold tracking-tight"
              id="pricing-catalog-heading"
            >
              {t.catalogHeading}
            </h2>
            <p className="text-sm text-muted-foreground">{t.catalogSubtitle}</p>
          </div>

          <Accordion
            className="mt-5 overflow-hidden rounded-xl border bg-card"
            type="multiple"
            value={openCatalogItems}
            onValueChange={setOpenCatalogItems}
          >
            <AccordionItem
              className="scroll-mt-24"
              id="pricing-catalog-slices"
              value="slices"
            >
              <CatalogTrigger
                count={PRO_SLICE_COUNT}
                summary={t.sliceSummary}
                title={t.sliceTitle}
              />
              <AccordionContent className="border-t px-5 pt-5 pb-6">
                <div className="grid gap-x-8 gap-y-6 sm:grid-cols-2 xl:grid-cols-4">
                  {PRO_SLICE_GROUPS.map((group) => (
                    <div key={group.category} className="min-w-0">
                      <h3 className="flex items-baseline justify-between gap-2 border-b pb-2 text-xs font-medium tracking-wider text-muted-foreground uppercase">
                        <span>{t.sliceGroups[group.category]}</span>
                        <span className="font-mono tabular-nums">
                          {group.slices.length}
                        </span>
                      </h3>
                      <ul className="mt-3 flex flex-col gap-3">
                        {group.slices.map((slice) => (
                          <li key={slice.name} className="min-w-0">
                            <code className="font-mono text-[13px] break-all text-foreground">
                              @plate-pro/{slice.name}
                            </code>
                            <p className="mt-0.5 text-xs leading-snug text-muted-foreground">
                              {slice.title}
                            </p>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </AccordionContent>
            </AccordionItem>

            <AccordionItem
              className="scroll-mt-24"
              id="pricing-catalog-canaries"
              value="canaries"
            >
              <CatalogTrigger
                count={BUSINESS_CANARY_COUNT}
                summary={t.canarySummary}
                title={t.canaryTitle}
              />
              <AccordionContent className="border-t px-5 pt-5 pb-6">
                <div className="grid gap-x-8 gap-y-6 sm:grid-cols-2 xl:grid-cols-4">
                  {BUSINESS_CANARY_GROUPS.map((group) => (
                    <div key={group.id} className="min-w-0">
                      <h3 className="flex items-baseline justify-between gap-2 border-b pb-2 text-xs font-medium tracking-wider text-muted-foreground uppercase">
                        <span>{t.canaryGroups[group.id]}</span>
                        <span className="font-mono tabular-nums">
                          {group.canaries.length}
                        </span>
                      </h3>
                      <ul className="mt-3 flex flex-col gap-3">
                        {group.canaries.map((canary) => (
                          <li key={canary.id} className="min-w-0">
                            <p className="text-sm leading-snug text-foreground">
                              {canary.title}
                            </p>
                            <code className="mt-0.5 block font-mono text-xs break-all text-muted-foreground">
                              {canary.id}
                            </code>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </section>

        <section
          aria-labelledby="founding-plus-heading"
          className="mt-16 rounded-xl border bg-muted/30 p-6 md:p-8"
        >
          <div className="flex flex-col justify-between gap-6 md:flex-row md:items-start">
            <div className="max-w-3xl">
              <div className="inline-flex items-center gap-1.5 font-mono text-xs font-medium text-muted-foreground uppercase">
                <SparklesIcon className="size-3.5 text-foreground" />
                <span>{t.foundingBadge}</span>
              </div>
              <h2
                className="mt-2 text-xl font-semibold tracking-tight"
                id="founding-plus-heading"
              >
                {FOUNDING_PLUS_SUMMARY.title}
              </h2>
              <ul className="mt-4 grid grid-cols-1 gap-x-6 gap-y-2.5 text-sm text-muted-foreground sm:grid-cols-2">
                {FOUNDING_PLUS_SUMMARY.rules.map((rule) => (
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
              <Button
                asChild
                className="shadow-none"
                size="sm"
                variant="outline"
              >
                <a
                  href={FOUNDING_PLUS_SUMMARY.legacyPortalUrl}
                  rel="noreferrer"
                  target="_blank"
                >
                  {t.openLegacyPortal}
                  <ArrowUpRightIcon className="size-3.5" />
                </a>
              </Button>
            </div>
          </div>
        </section>

        <section
          aria-labelledby="trust-boundaries-heading"
          className="mt-16 grid grid-cols-1 gap-4 lg:grid-cols-3"
        >
          <div className="mb-2 flex flex-wrap items-end justify-between gap-4 lg:col-span-3">
            <div className="max-w-2xl">
              <div className="inline-flex items-center gap-1.5 font-mono text-xs font-medium text-muted-foreground uppercase">
                <ShieldCheckIcon className="size-3.5 text-foreground" />
                <span>{t.trustBadge}</span>
              </div>
              <h2
                className="mt-2 text-2xl font-semibold tracking-tight"
                id="trust-boundaries-heading"
              >
                {t.trustHeading}
              </h2>
            </div>
            <Button
              className="gap-1.5 shadow-none"
              size="sm"
              type="button"
              variant="outline"
              onClick={() => {
                copyIntakePrompt(ENTERPRISE_AGENT_INTAKE_PROMPT);
              }}
            >
              {isIntakePromptCopied ? (
                <CheckIcon className="size-3.5" />
              ) : (
                <CopyIcon className="size-3.5" />
              )}
              {isIntakePromptCopied ? t.copyIntakeCopied : t.copyIntakeButton}
            </Button>
          </div>

          {AGENT_RISK_MODES.map((risk) => {
            const [headline, ...rest] = risk.split(': ');
            const rawDetail = rest.join(': ');
            const detail =
              rawDetail.length > 0
                ? `${rawDetail[0].toUpperCase()}${rawDetail.slice(1)}`
                : rawDetail;

            return (
              <div
                key={headline}
                className="flex flex-col overflow-hidden rounded-xl border bg-card"
              >
                <div className="flex items-start gap-2 border-b border-dashed bg-muted/30 px-4 py-3">
                  <XIcon
                    aria-hidden
                    className="mt-0.5 size-3.5 shrink-0 text-rose-500/80"
                    strokeWidth={2.5}
                  />
                  <h3 className="text-sm font-semibold text-foreground">
                    {headline}
                  </h3>
                </div>
                <div className="flex flex-1 items-start gap-2 px-4 py-3.5">
                  <span
                    className={cn(
                      'mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full border',
                      EMERALD_PILL
                    )}
                  >
                    <CheckIcon
                      aria-hidden
                      className="size-2.5"
                      strokeWidth={3}
                    />
                  </span>
                  <p className="text-sm leading-relaxed text-foreground/90">
                    {detail}
                  </p>
                </div>
              </div>
            );
          })}
        </section>

        <section aria-labelledby="compare-heading" className="mt-16">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
            <h2
              className="text-2xl font-semibold tracking-tight"
              id="compare-heading"
            >
              {t.compareHeading}
            </h2>
            <Link
              className="inline-flex items-center gap-1 self-start text-sm font-medium text-emerald-700 underline-offset-4 hover:underline sm:self-auto dark:text-emerald-400"
              href={hrefWithLocale('/docs/comparison', locale)}
            >
              {t.compareLink}
              <ArrowRightIcon aria-hidden className="size-3.5" />
            </Link>
          </div>
          <div className="mt-4">
            <MatrixLegend locale={locale} />
          </div>
          <div className="relative mt-3 overflow-x-auto rounded-xl border bg-card [--cap-w:136px] md:[--cap-w:240px]">
            <table className="w-full border-separate border-spacing-0 text-left text-sm">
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
                                'inline-flex items-center rounded-md bg-emerald-600 px-2 py-0.5 text-white dark:bg-emerald-500 dark:text-emerald-950'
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
            {PRICING_FAQ.map((item) => (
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
                ['license', '/docs/license'],
                ['proDocs', '/docs/pro'],
                ['businessDocs', '/docs/business'],
                ['terms', '/terms'],
                ['privacy', '/privacy'],
              ] as const
            ).map(([key, href]) => (
              <li key={key}>
                <Link
                  className="font-medium text-foreground underline-offset-4 hover:underline"
                  href={hrefWithLocale(href, locale)}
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
