import { ArrowUpRightIcon, CheckIcon, MailIcon } from 'lucide-react';
import Link from 'next/link';

import {
  PLATE_RELEASE_LABEL,
  PlateReleaseLink,
} from '@/components/plate-release-link';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  getDocsTier,
  getTierBadge,
  getTierCheckoutHref,
  getTierCtaLabel,
  PLATE_SALES_EMAIL,
  PRICING_CHECKOUT_FLAGS,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import type { AccountLocale } from './account-catalog';
import { CopyableEmail } from './account-section-primitives';
import { COPY } from './unlocked-catalog-copy';

const FOOTER_LINK = 'extend-touch-target pointer-coarse:after:-inset-y-4';

export function UpgradeCard({
  isPrimaryAction = true,
  locale,
}: {
  locale: AccountLocale;
  isPrimaryAction?: boolean;
}) {
  const t = COPY[locale];
  const plans = [
    {
      bullets: t.upgradePro,
      cta: getTierCtaLabel('pro', locale),
      href: getTierCheckoutHref('pro'),
      isEmailCheckout: !PRICING_CHECKOUT_FLAGS.proStripeHandoff,
      name: 'Pro',
      pill: getTierBadge('pro', locale),
      primary: true,
      tier: getDocsTier('pro'),
    },
    {
      bullets: t.upgradeBusiness,
      cta: getTierCtaLabel('business', locale),
      href: getTierCheckoutHref('business'),
      isEmailCheckout: !PRICING_CHECKOUT_FLAGS.businessStripeHandoff,
      name: 'Business',
      pill: getTierBadge('business', locale),
      primary: false,
      tier: getDocsTier('business'),
    },
  ];

  const hasEmailCheckout = plans.some((plan) => plan.isEmailCheckout);

  return (
    <section
      className="overflow-hidden rounded-xl border bg-card"
      data-slot="account-upgrade-card"
      id="upgrade"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 p-5">
        <div>
          <h2 className="text-base font-semibold tracking-tight">
            {t.upgradeHeading}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {t.upgradeLead}
          </p>
        </div>
        {hasEmailCheckout && (
          <CopyableEmail
            copiedLabel={t.copied}
            copyLabel={t.copySalesEmail}
            email={PLATE_SALES_EMAIL}
            label={t.orderByEmailLabel}
            slot="upgrade-sales-email"
          />
        )}
      </div>
      <div className="grid gap-px border-t bg-border md:grid-cols-2">
        {plans.map((plan) => (
          <div
            key={plan.name}
            className={cn(
              'relative flex flex-col bg-card p-5',
              plan.primary &&
                'before:absolute before:inset-x-0 before:-top-px before:h-px before:bg-foreground'
            )}
          >
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold">{plan.name}</h3>
              <Badge
                className={cn(!plan.primary && 'text-muted-foreground')}
                variant={plan.primary ? 'default' : 'outline'}
              >
                {plan.pill}
              </Badge>
            </div>
            <p className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">
              {plan.tier.price.split('/')[0]}
              <span className="text-sm font-normal tracking-normal text-muted-foreground">
                {t.yearUnit}
              </span>
            </p>
            <p className="mt-1 text-xs text-muted-foreground tabular-nums">
              {t.billingNote(plan.tier.monthly, plan.isEmailCheckout)}
            </p>
            <ul className="mt-3 flex-1 space-y-1.5 text-sm">
              {plan.bullets.map((bullet) => (
                <li key={bullet} className="flex gap-2">
                  <CheckIcon className="mt-0.75 size-3.5 shrink-0 text-muted-foreground" />
                  {bullet}
                </li>
              ))}
            </ul>
            <Button
              asChild
              className="mt-5 max-md:h-11 pointer-coarse:h-11"
              variant={plan.primary && isPrimaryAction ? 'default' : 'outline'}
            >
              <a href={plan.href}>
                {plan.isEmailCheckout && (
                  <MailIcon aria-hidden className="size-3.5" />
                )}
                {plan.cta}
                {!plan.isEmailCheckout && (
                  <ArrowUpRightIcon aria-hidden className="size-3.5" />
                )}
              </a>
            </Button>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t px-5 py-3 text-xs text-muted-foreground">
        <span>{t.foundingNote}</span>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <PlateReleaseLink className={FOOTER_LINK} locale={locale}>
            {t.releaseNotes(PLATE_RELEASE_LABEL)}
          </PlateReleaseLink>
          <Link
            className={cn(
              FOOTER_LINK,
              'font-medium text-foreground hover:underline'
            )}
            href={hrefWithLocale('/pricing#compare-heading', locale)}
          >
            {t.compare} →
          </Link>
        </div>
      </div>
    </section>
  );
}
