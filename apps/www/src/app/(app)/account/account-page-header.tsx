import { ArrowRightIcon, ArrowUpRightIcon, CreditCardIcon } from 'lucide-react';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { type AccountResponse, PLATE_API_URL } from '@/lib/account-session';
import { PLATE_SALES_EMAIL } from '@/lib/pricing';
import { hrefWithLocale } from '@/lib/withLocale';

import type { AccountLocale } from './account-catalog';
import { COPY } from './account-page-copy';
import { PLAN_LABELS } from './account-state-resolvers';

export function AccountPageHeader({
  account,
  locale,
}: {
  account: AccountResponse | null;
  locale: AccountLocale;
}) {
  const t = COPY[locale];
  const showStripeBillingPortal = Boolean(
    account?.hasStripeCustomer && account.stripeEnabled
  );
  const billingHref = showStripeBillingPortal
    ? `${PLATE_API_URL}/portal`
    : account?.entitlement.hasProBlueprints
      ? `mailto:${PLATE_SALES_EMAIL}?subject=${encodeURIComponent(
          `Plate billing (${PLAN_LABELS[account.entitlement.tier]})`
        )}`
      : null;

  return (
    <div className="flex items-center justify-between gap-3 md:mb-2">
      <h1 className="text-2xl font-bold tracking-tight md:text-3xl">
        {t.heading}
      </h1>
      <Button
        asChild
        className="extend-touch-target"
        size="sm"
        variant="outline"
      >
        {billingHref ? (
          <a href={billingHref}>
            <CreditCardIcon />
            {t.manageBilling}
            {!showStripeBillingPortal && (
              <ArrowUpRightIcon aria-hidden className="size-3.5" />
            )}
          </a>
        ) : (
          <Link href={hrefWithLocale('/pricing', locale)}>
            {t.viewPricing}
            <ArrowRightIcon />
          </Link>
        )}
      </Button>
    </div>
  );
}
