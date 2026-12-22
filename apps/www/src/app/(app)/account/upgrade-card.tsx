import { ArrowRightIcon, CheckIcon } from 'lucide-react';
import Link from 'next/link';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { getTierCheckoutHref } from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import type { AccountLocale } from './account-catalog';
import {
  BUSINESS_CTA_LABEL,
  COPY,
  PRO_CTA_LABEL,
} from './unlocked-catalog-copy';

export function UpgradeCard({ locale }: { locale: AccountLocale }) {
  const t = COPY[locale];
  const plans = [
    {
      bullets: t.upgradePro,
      cta: PRO_CTA_LABEL[locale],
      href: getTierCheckoutHref('pro'),
      name: 'Pro',
      pill: t.popular,
      price: '$1,490',
      primary: true,
    },
    {
      bullets: t.upgradeBusiness,
      cta: BUSINESS_CTA_LABEL[locale],
      href: getTierCheckoutHref('business'),
      name: 'Business',
      pill: t.zeroPii,
      price: '$4,990',
      primary: false,
    },
  ];

  return (
    <section
      className="overflow-hidden rounded-xl border bg-card"
      data-slot="unlocked-catalog"
      id="upgrade"
    >
      <div className="p-5">
        <h2 className="text-base font-semibold tracking-tight">
          {t.upgradeHeading}
        </h2>
        <p className="mt-0.5 text-sm text-muted-foreground">{t.upgradeLead}</p>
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
              <Badge variant={plan.primary ? 'default' : 'secondary'}>
                {plan.pill}
              </Badge>
            </div>
            <p className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">
              {plan.price}
              <span className="text-sm font-normal tracking-normal text-muted-foreground">
                /yr
              </span>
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
              className="mt-5"
              variant={plan.primary ? 'default' : 'outline'}
            >
              <a href={plan.href}>
                {plan.cta}
                <ArrowRightIcon />
              </a>
            </Button>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t px-5 py-3 text-xs text-muted-foreground">
        <span>{t.foundingNote}</span>
        <Link
          className="font-medium text-foreground hover:underline"
          href={hrefWithLocale('/pricing#compare-heading', locale)}
        >
          {t.compare} →
        </Link>
      </div>
    </section>
  );
}
