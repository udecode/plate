'use client';

import * as React from 'react';

import {
  PRICING_TIERS,
  type PricingAttributionSource,
  type PricingTierId,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';

import { BusinessDeliverables } from './business-deliverables';
import {
  BusinessInvoicePoDialog,
  useBusinessInvoiceDialog,
} from './business-invoice-po-dialog';
import { ComparePlans } from './pricing-compare';
import {
  CheckoutBanner,
  PricingAttributionSync,
  TierSwitcher,
} from './pricing-controls';
import { COPY } from './pricing-copy';
import type { PricingLocale } from './pricing-cta';
import { PricingClosingCta, PricingFaqSection } from './pricing-faq';
import { PricingTermsStrip } from './pricing-terms-strip';
import { TierCard } from './pricing-tier-card';
import { ProDeliverables } from './pro-deliverables';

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
  const invoice = useBusinessInvoiceDialog();
  const openInvoice = () => invoice.onOpenChange(true);

  return (
    <div className="container-wrapper flex-1">
      <div className="container mx-auto max-w-6xl px-4 pt-4 pb-16 md:px-6 md:pt-8">
        <React.Suspense fallback={null}>
          <PricingAttributionSync onChange={setFrom} onTierChange={setTierId} />
          <CheckoutBanner locale={locale} />
        </React.Suspense>

        <section aria-labelledby="pricing-heading">
          <div className="mx-auto max-w-2xl text-center">
            <h1
              className="text-3xl leading-[1.08] font-semibold tracking-tight text-balance sm:text-4xl lg:text-[44px]"
              id="pricing-heading"
            >
              {t.hero.title}
            </h1>
            <p className="mx-auto mt-2.5 max-w-xl text-sm text-balance text-muted-foreground sm:text-base">
              {t.hero.subtitle.split('\n').map((line) => (
                <React.Fragment key={line}>
                  <span
                    className={cn(
                      'text-balance',
                      locale === 'cn' ? 'block' : 'sm:block'
                    )}
                  >
                    {line}
                  </span>{' '}
                </React.Fragment>
              ))}
            </p>
          </div>

          <TierSwitcher
            className="mt-4"
            label={t.switcher}
            value={tierId}
            onChange={setTierId}
          />

          <div
            aria-label={t.tiersLabel}
            className="mt-3 grid gap-px overflow-hidden rounded-xl border bg-border bg-clip-padding md:mt-8 md:grid-cols-2 min-[75rem]:grid-cols-4"
            role="group"
          >
            {PRICING_TIERS.map((tier) => (
              <TierCard
                key={tier.id}
                from={from}
                locale={locale}
                selected={tier.id === tierId}
                tier={tier}
                onInvoiceOpen={openInvoice}
              />
            ))}
          </div>

          <PricingTermsStrip
            locale={locale}
            trustClassName={
              tierId === 'pro' || tierId === 'business'
                ? undefined
                : 'max-md:hidden'
            }
          />
        </section>

        <ProDeliverables locale={locale} />

        <BusinessDeliverables locale={locale} onInvoiceOpen={openInvoice} />

        <ComparePlans
          from={from}
          locale={locale}
          tierId={tierId}
          onInvoiceOpen={openInvoice}
          onTierChange={setTierId}
        />

        <PricingFaqSection locale={locale} />

        <PricingClosingCta from={from} locale={locale} tierId={tierId} />

        <BusinessInvoicePoDialog
          locale={locale}
          open={invoice.open}
          onOpenChange={invoice.onOpenChange}
        />
      </div>
    </div>
  );
}
