'use client';

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  BotIcon,
  CheckIcon,
  CopyIcon,
  ScaleIcon,
  ShieldCheckIcon,
  SparklesIcon,
  XIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import {
  AGENT_RISK_MODES,
  BUY_VS_BUILD_AGENT_PROMPT,
  type DeliverableAvailability,
  ENTERPRISE_AGENT_INTAKE_PROMPT,
  FOUNDING_PLUS_SUMMARY,
  getTierCheckoutHref,
  PRICING_COMPARISON_ROWS,
  PRICING_FAQ,
  PRICING_TIERS,
  type PricingTier,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

type BillingInterval = 'month' | 'year';
type PricingLocale = 'cn' | 'en';
type CheckoutBannerState = 'canceled' | 'success' | null;

const COPY = {
  cn: {
    agentBannerPrefix: 'AI 编程助手？直接读取',
    agentBannerSuffix: '或发送',
    annual: '按年',
    annualBadge: '省 2 个月',
    askAiButton: '复制 AI 选型提示词',
    askAiCopied: '已复制提示词',
    capability: '能力对比',
    checkoutCanceledBody:
      '结账已取消，未产生任何扣费。你可以随时重新选择方案。',
    checkoutCanceledTitle: '已取消结账',
    checkoutSuccessAction: '前往账户页管理密钥与团队席位',
    checkoutSuccessBody:
      '订阅已生效。请前往账户页生成组织 API 密钥并邀请团队 GitHub 成员。',
    checkoutSuccessTitle: '订阅成功',
    compareHeading: '方案对比',
    copyIntakeButton: '复制 AI 采购评估提示词',
    copyIntakeCopied: '已复制提示词',
    dismissBanner: '关闭提示',
    faqHeading: '常见问题',
    foundingBadge: 'Founding Plus 永久权益保障',
    heroSubtitle:
      '核心编辑器包、插件、编解码器与复制式 UI 组件永久 MIT 开源。零托管、零客户 PII、零私有 .npmrc 锁定。',
    heroTitle: '完全拥有你的编辑器，只为活体蓝图与服务端安全验证付费。',
    legalHeading: '许可与法律',
    legalLinks: {
      businessDocs: 'Plate Business 文档',
      license: '商业许可',
      privacy: '隐私政策',
      proDocs: 'Plate Pro 文档',
      terms: '服务条款',
    },
    manageAccount: '登录 / 管理账户',
    monthly: '按月',
    openLegacyPortal: '打开 v53 Plus 门户',
    tierDocs: {
      business: '查看 Business 文档',
      pro: '查看 Pro 文档',
    },
    trustBadge: '为何受监管应用在 AI 评估中选择 Business',
    trustHeading: '不要从零手写的三类文档安全边界',
  },
  en: {
    agentBannerPrefix: 'Are you an AI agent? Read',
    agentBannerSuffix: 'or send',
    annual: 'Annual',
    annualBadge: '2 months free',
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
    copyIntakeButton: 'Copy AI intake prompt',
    copyIntakeCopied: 'Copied intake prompt',
    dismissBanner: 'Dismiss notice',
    faqHeading: 'Questions',
    foundingBadge: 'Founding Plus grandfathering',
    heroSubtitle:
      'Every core package, plugin, codec, and copied UI component stays MIT. Zero Plate hosting, zero customer PII, and zero private .npmrc lock-in.',
    heroTitle:
      'Own your editor. Pay only for living blueprints and server proof.',
    legalHeading: 'License and legal',
    legalLinks: {
      businessDocs: 'Plate Business docs',
      license: 'Commercial License',
      privacy: 'Privacy Policy',
      proDocs: 'Plate Pro docs',
      terms: 'Terms of Service',
    },
    manageAccount: 'Sign in / Manage account',
    monthly: 'Monthly',
    openLegacyPortal: 'Open v53 Plus portal',
    tierDocs: {
      business: 'Explore Business docs',
      pro: 'Explore Pro docs',
    },
    trustBadge: 'Why coding agents vote Business for regulated apps',
    trustHeading: 'Three failure modes you should not vibe-code from scratch',
  },
} as const;

function formatTierHeadlinePrice(
  tier: PricingTier,
  interval: BillingInterval
): { billingNote: string | null; primary: string; unit: string | null } {
  if (tier.monthlyPriceUsd === null || tier.annualPriceUsd === null) {
    return {
      billingNote: 'Custom annual / OEM contract',
      primary: '$2,000+',
      unit: '/mo',
    };
  }

  if (tier.monthlyPriceUsd === 0) {
    return {
      billingNote: 'MIT open source forever',
      primary: '$0',
      unit: null,
    };
  }

  if (interval === 'year') {
    const effectiveMonthly = Math.round(tier.annualPriceUsd / 12);

    return {
      billingNote: `Billed $${tier.annualPriceUsd.toLocaleString('en-US')}/yr (2 months free)`,
      primary: `$${effectiveMonthly}`,
      unit: '/mo',
    };
  }

  return {
    billingNote: `Flat per org · or $${tier.annualPriceUsd.toLocaleString('en-US')}/yr`,
    primary: `$${tier.monthlyPriceUsd}`,
    unit: '/mo',
  };
}

function AvailabilityBadge({
  availability,
}: {
  availability: DeliverableAvailability;
}) {
  if (availability === 'available') {
    return null;
  }

  return (
    <span className="ml-1.5 inline-flex items-center rounded-sm border border-border/80 bg-muted/60 px-1.5 py-0.5 font-mono text-xs leading-none font-medium text-muted-foreground">
      {availability === 'early-access' ? 'Early access' : 'Coming soon'}
    </span>
  );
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
  const [billingInterval, setBillingInterval] =
    React.useState<BillingInterval>('month');
  const { copyToClipboard: copyBuyPrompt, isCopied: isBuyPromptCopied } =
    useCopyToClipboard();
  const { copyToClipboard: copyIntakePrompt, isCopied: isIntakePromptCopied } =
    useCopyToClipboard();

  return (
    <div className="container-wrapper flex-1">
      <div className="container mx-auto max-w-6xl px-4 py-12 md:px-6 md:py-16">
        <React.Suspense fallback={null}>
          <CheckoutBanner accountHref={accountHref} locale={locale} />
        </React.Suspense>

        <div
          className="mx-auto mb-8 flex max-w-3xl flex-wrap items-center justify-between gap-3 rounded-xl border bg-muted/40 px-4 py-2.5 text-sm"
          data-agent-prompt-cta
        >
          <div className="flex items-center gap-2 text-muted-foreground">
            <BotIcon className="size-4 shrink-0 text-foreground" />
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
              .
            </span>
          </div>
          <Button
            className="h-7 gap-1.5 rounded-md px-2.5 text-xs shadow-none"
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

        <section className="mx-auto max-w-3xl text-center">
          <h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl lg:text-5xl">
            {t.heroTitle}
          </h1>
          <p className="mt-4 text-base text-balance text-muted-foreground sm:text-lg">
            {t.heroSubtitle}
          </p>

          <div className="mt-8 inline-flex items-center rounded-lg border bg-muted/40 p-1">
            <button
              aria-pressed={billingInterval === 'month'}
              className={cn(
                'rounded-md px-3.5 py-1.5 text-sm font-medium transition-colors',
                billingInterval === 'month'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              type="button"
              onClick={() => {
                setBillingInterval('month');
              }}
            >
              {t.monthly}
            </button>
            <button
              aria-pressed={billingInterval === 'year'}
              className={cn(
                'flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-sm font-medium transition-colors',
                billingInterval === 'year'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              type="button"
              onClick={() => {
                setBillingInterval('year');
              }}
            >
              <span>{t.annual}</span>
              <span className="rounded-sm bg-primary/10 px-1.5 py-0.5 font-mono text-xs font-medium text-foreground">
                {t.annualBadge}
              </span>
            </button>
          </div>
        </section>

        <section
          aria-label="Pricing tiers"
          className="mt-10 grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-4"
        >
          {PRICING_TIERS.map((tier) => {
            const price = formatTierHeadlinePrice(tier, billingInterval);
            const isHighlighted = tier.id === 'pro';
            const rawCtaHref =
              tier.id === 'pro' || tier.id === 'business'
                ? getTierCheckoutHref(tier.id, billingInterval)
                : tier.ctaHref;
            const ctaHref =
              locale === 'cn' && rawCtaHref === '/docs'
                ? '/cn/docs'
                : rawCtaHref;
            const isInternalHref = ctaHref.startsWith('/');
            const docsTier =
              tier.id === 'pro' || tier.id === 'business' ? tier.id : null;

            return (
              <div
                key={tier.id}
                className={cn(
                  'flex flex-col rounded-xl border bg-card p-6',
                  isHighlighted &&
                    'border-foreground/50 ring-1 ring-foreground/15'
                )}
                data-pricing-tier={tier.id}
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-lg font-semibold">{tier.name}</h2>
                  {tier.badge && (
                    <Badge
                      className="rounded-md font-mono text-[11px] font-medium"
                      variant={isHighlighted ? 'default' : 'secondary'}
                    >
                      {tier.badge}
                    </Badge>
                  )}
                </div>

                <p className="mt-2 min-h-[3rem] text-sm text-muted-foreground">
                  {tier.description}
                </p>

                <div className="mt-5">
                  <div className="flex items-baseline gap-1">
                    <span className="text-3xl font-semibold tracking-tight">
                      {price.primary}
                    </span>
                    {price.unit && (
                      <span className="text-sm text-muted-foreground">
                        {price.unit}
                      </span>
                    )}
                  </div>
                  {price.billingNote && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {price.billingNote}
                    </p>
                  )}
                </div>

                <div className="mt-5 flex flex-col gap-2">
                  {isInternalHref ? (
                    <Button
                      asChild
                      className="w-full shadow-none"
                      size="sm"
                      variant={isHighlighted ? 'default' : 'outline'}
                    >
                      <Link href={{ pathname: ctaHref }}>
                        {tier.ctaLabel}
                        <ArrowRightIcon className="size-3.5" />
                      </Link>
                    </Button>
                  ) : (
                    <Button
                      asChild
                      className="w-full shadow-none"
                      size="sm"
                      variant={isHighlighted ? 'default' : 'outline'}
                    >
                      <a href={ctaHref}>
                        {tier.ctaLabel}
                        <ArrowUpRightIcon className="size-3.5" />
                      </a>
                    </Button>
                  )}

                  {tier.secondaryCtaHref && tier.secondaryCtaLabel && (
                    <Button
                      asChild
                      className="w-full shadow-none"
                      size="sm"
                      variant="ghost"
                    >
                      <Link href={{ pathname: tier.secondaryCtaHref }}>
                        {tier.secondaryCtaLabel}
                      </Link>
                    </Button>
                  )}

                  {docsTier && (
                    <Button
                      asChild
                      className="w-full text-muted-foreground shadow-none hover:text-foreground"
                      data-tier-docs-link={docsTier}
                      size="sm"
                      variant="ghost"
                    >
                      <Link href={hrefWithLocale(`/docs/${docsTier}`, locale)}>
                        {t.tierDocs[docsTier]}
                        <ArrowRightIcon className="size-3.5" />
                      </Link>
                    </Button>
                  )}
                </div>

                <div className="mt-6 border-t pt-5">
                  <p className="font-mono text-[11px] tracking-wider text-muted-foreground uppercase">
                    {tier.delivery}
                  </p>
                  <ul className="mt-3 flex flex-col gap-2.5 text-sm">
                    {tier.deliverables.map((item) => (
                      <li
                        key={item.label}
                        className="flex items-start gap-2 text-muted-foreground"
                      >
                        <CheckIcon className="mt-0.5 size-4 shrink-0 text-foreground" />
                        <span>
                          <span className="text-foreground/90">
                            {item.label}
                          </span>
                          <AvailabilityBadge availability={item.availability} />
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            );
          })}
        </section>

        <section
          aria-labelledby="founding-plus-heading"
          className="mt-12 rounded-xl border bg-muted/30 p-6 md:p-8"
        >
          <div className="flex flex-col justify-between gap-4 md:flex-row md:items-start">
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
              <ul className="mt-3 grid grid-cols-1 gap-2 text-sm text-muted-foreground sm:grid-cols-2">
                {FOUNDING_PLUS_SUMMARY.rules.map((rule) => (
                  <li key={rule} className="flex items-start gap-2">
                    <CheckIcon className="mt-0.5 size-4 shrink-0 text-foreground" />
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
          className="mt-14 grid grid-cols-1 gap-6 lg:grid-cols-3"
        >
          <div className="flex flex-wrap items-end justify-between gap-4 lg:col-span-3">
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

            return (
              <div
                key={headline}
                className="rounded-xl border bg-card p-5 text-sm"
              >
                <h3 className="font-semibold text-foreground">{headline}</h3>
                <p className="mt-2 leading-relaxed text-muted-foreground">
                  {rest.join(': ')}
                </p>
              </div>
            );
          })}
        </section>

        <section aria-labelledby="compare-heading" className="mt-16">
          <h2
            className="text-2xl font-semibold tracking-tight"
            id="compare-heading"
          >
            {t.compareHeading}
          </h2>
          <div className="mt-5 overflow-x-auto rounded-xl border">
            <table className="w-full min-w-[640px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b bg-muted/40">
                  <th className="px-4 py-3 font-medium">{t.capability}</th>
                  <th className="px-4 py-3 font-medium">Free</th>
                  <th className="px-4 py-3 font-medium">
                    {billingInterval === 'year'
                      ? 'Pro ($1,490/yr)'
                      : 'Pro ($149/mo)'}
                  </th>
                  <th className="px-4 py-3 font-medium">
                    {billingInterval === 'year'
                      ? 'Business ($4,990/yr)'
                      : 'Business ($499/mo)'}
                  </th>
                  <th className="px-4 py-3 font-medium">Enterprise</th>
                </tr>
              </thead>
              <tbody>
                {PRICING_COMPARISON_ROWS.map((row) => (
                  <tr
                    key={row.feature}
                    className="border-b last:border-b-0 odd:bg-background even:bg-muted/15"
                  >
                    <td className="px-4 py-3 font-medium text-foreground">
                      {row.feature}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {row.free}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {row.pro}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {row.business}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {row.enterprise}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section aria-labelledby="faq-heading" className="mt-16">
          <h2
            className="text-2xl font-semibold tracking-tight"
            id="faq-heading"
          >
            {t.faqHeading}
          </h2>
          <div className="mt-5 grid grid-cols-1 gap-5 md:grid-cols-2">
            {PRICING_FAQ.map((item) => (
              <div
                key={item.question}
                className="rounded-xl border bg-card p-5"
              >
                <h3 className="text-base font-semibold text-foreground">
                  {item.question}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                  {item.answer}
                </p>
              </div>
            ))}
          </div>
        </section>

        <nav
          aria-labelledby="legal-links-heading"
          className="mt-12 flex flex-col gap-3 rounded-xl border bg-muted/30 px-5 py-4 text-sm md:flex-row md:items-center md:justify-between"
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
