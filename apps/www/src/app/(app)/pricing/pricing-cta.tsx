'use client';

import { ArrowRightIcon, ArrowUpRightIcon } from 'lucide-react';
import Link from 'next/link';
import type * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  getTierCheckoutHref,
  PRICING_TIERS,
  type PricingAttributionSource,
  type PricingTier,
  type PricingTierId,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

export type PricingLocale = 'cn' | 'en';

const TIERS = Object.fromEntries(
  PRICING_TIERS.map((tier) => [tier.id, tier])
) as Record<PricingTierId, PricingTier>;

const CN_CTA_LABELS: Record<PricingTierId, readonly [string, string]> = {
  business: ['获取 Business', '开通 Business'],
  enterprise: ['申请书面报价', '申请书面报价'],
  free: ['免费开始', '免费开始'],
  pro: ['获取 Pro', '开通 Pro'],
};

const yearUnit = (locale: PricingLocale) => (locale === 'cn' ? '/年' : '/yr');

export function formatAnnualPrice(
  tierId: 'business' | 'pro',
  locale: PricingLocale
) {
  return `$${(TIERS[tierId].annualPriceUsd ?? 0).toLocaleString('en-US')}${yearUnit(locale)}`;
}

export function TierCta({
  className,
  from,
  locale,
  size,
  suffix,
  tierId,
  variant = 'outline',
}: {
  locale: PricingLocale;
  tierId: PricingTierId;
  className?: string;
  from?: PricingAttributionSource;
  size?: React.ComponentProps<typeof Button>['size'];
  suffix?: string;
  variant?: React.ComponentProps<typeof Button>['variant'];
}) {
  const tier = TIERS[tierId];
  const label =
    locale === 'cn'
      ? CN_CTA_LABELS[tierId][tier.checkoutMode === 'stripe-handoff' ? 1 : 0]
      : tier.ctaLabel;
  const rawHref =
    tierId === 'pro' || tierId === 'business'
      ? getTierCheckoutHref(tierId, from)
      : tier.ctaHref;
  const href = hrefWithLocale(rawHref, locale);
  const content = (
    <>
      {label}
      {suffix && <span className="font-normal opacity-70">{suffix}</span>}
    </>
  );

  return (
    <Button
      asChild
      className={cn('shadow-none', className)}
      size={size}
      variant={variant}
    >
      {href.startsWith('/') ? (
        <Link href={href}>
          {content}
          <ArrowRightIcon aria-hidden className="size-3.5" />
        </Link>
      ) : (
        <a href={href}>
          {content}
          <ArrowUpRightIcon aria-hidden className="size-3.5" />
        </a>
      )}
    </Button>
  );
}
