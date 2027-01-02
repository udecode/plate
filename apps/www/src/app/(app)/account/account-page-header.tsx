'use client';

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CreditCardIcon,
  MailIcon,
} from 'lucide-react';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { type AccountResponse, PLATE_API_URL } from '@/lib/account-session';
import { PLATE_SALES_EMAIL } from '@/lib/pricing';
import { hrefWithLocale } from '@/lib/withLocale';

import type { AccountLocale } from './account-catalog';
import { COPY } from './account-page-copy';
import { CopyableEmail } from './account-section-primitives';
import { resolveAccountPlanLabel } from './account-state-resolvers';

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
  const isEmailBilling = Boolean(
    !showStripeBillingPortal && account?.entitlement.hasProBlueprints
  );
  const billingHref = showStripeBillingPortal
    ? `${PLATE_API_URL}/portal`
    : isEmailBilling && account
      ? `mailto:${PLATE_SALES_EMAIL}?subject=${encodeURIComponent(
          `Plate billing (${resolveAccountPlanLabel(account.entitlement)})`
        )}`
      : null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 md:mb-2">
      <h1 className="text-2xl font-bold tracking-tight md:text-3xl">
        {t.heading}
      </h1>
      {isEmailBilling && (
        <CopyableEmail
          className="order-last basis-full sm:order-none sm:ml-auto sm:basis-auto"
          copiedLabel={t.copied}
          copyLabel={t.copyEmail}
          email={PLATE_SALES_EMAIL}
          label={t.billingEmailLabel}
          slot="account-billing-email"
        />
      )}
      <Button
        asChild
        className="extend-touch-target"
        size="sm"
        variant="outline"
      >
        {showStripeBillingPortal && billingHref ? (
          <a href={billingHref}>
            <CreditCardIcon />
            {t.manageBilling}
            <ArrowUpRightIcon aria-hidden className="size-3.5" />
          </a>
        ) : isEmailBilling && billingHref ? (
          <a href={billingHref}>
            <MailIcon />
            {t.emailBilling}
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
