'use client';

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  XIcon,
} from 'lucide-react';
import Link from 'next/link';
import type * as React from 'react';

import { BUSINESS_MODULES } from '@/app/(app)/account/account-catalog';
import {
  PLATE_VERIFY_DEMO_PR_URL,
  type PricingAttributionSource,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { hrefWithLocale } from '@/lib/withLocale';

import { BusinessInvoicePoSection } from './business-invoice-po-section';
import { type PricingLocale, TierCta } from './pricing-cta';
import { COPY } from './pricing-deliverables-copy';
import { PackChips, QUIET_LINK, SectionHeader } from './pricing-delivery-steps';
import {
  AgentGateFlow,
  VerifyCheckRun,
  WireRedactionPreview,
} from './pricing-visuals';

function VisualTile({
  children,
  className,
  description,
  title,
}: {
  children: React.ReactNode;
  description: string;
  title: string;
  className?: string;
}) {
  return (
    <figure className={cn('flex min-w-0 flex-col gap-3', className)}>
      <figcaption>
        <p className="text-sm font-semibold">{title}</p>
        <p className="mt-0.5 text-xs text-pretty text-muted-foreground">
          {description}
        </p>
      </figcaption>
      <div className="flex-1">{children}</div>
    </figure>
  );
}

export function BusinessDeliverables({
  from,
  locale,
}: {
  locale: PricingLocale;
  from?: PricingAttributionSource;
}) {
  const t = COPY[locale].business;

  return (
    <section
      aria-labelledby="business-deliverables-heading"
      className="mt-16 scroll-mt-20 md:mt-20"
      id="business-deliverables"
    >
      <SectionHeader
        cta={<TierCta from={from} locale={locale} tierId="business" />}
        eyebrow={t.eyebrow}
        id="business-deliverables-heading"
        label="Business"
        subtitle={t.subtitle}
        title={t.title}
      />

      <ol className="mt-6 grid gap-4 md:grid-cols-3">
        {t.risks.map((risk, index) => (
          <li
            key={risk.title}
            className="row-span-3 grid min-w-0 grid-rows-subgrid gap-0 rounded-xl border bg-card p-4 md:p-5"
          >
            <h3 className="flex items-baseline gap-2 text-sm font-semibold">
              <span className="font-mono text-xs font-normal text-muted-foreground tabular-nums">
                {String(index + 1).padStart(2, '0')}
              </span>
              {risk.title}
            </h3>
            <p className="mt-2.5 flex gap-2 text-[13px] leading-relaxed text-muted-foreground">
              <XIcon
                aria-hidden
                className="mt-1 size-3.5 shrink-0 text-destructive"
                strokeWidth={2.5}
              />
              {risk.problem}
            </p>
            <p className="mt-3 flex gap-2 border-t pt-3 text-[13px] leading-relaxed">
              <CheckIcon
                aria-hidden
                className="mt-1 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                strokeWidth={2.5}
              />
              {risk.fix}
            </p>
          </li>
        ))}
      </ol>

      <div className="mt-10 grid gap-6 lg:grid-cols-2 lg:gap-x-4 lg:gap-y-3">
        <VisualTile
          className="lg:row-span-2 lg:grid lg:grid-rows-subgrid"
          {...t.tiles.redaction}
        >
          <WireRedactionPreview locale={locale} />
        </VisualTile>
        <VisualTile
          className="lg:row-span-2 lg:grid lg:grid-rows-subgrid"
          {...t.tiles.verify}
        >
          <VerifyCheckRun locale={locale} />
        </VisualTile>
      </div>

      <div className="mt-10">
        <VisualTile {...t.gate}>
          <AgentGateFlow locale={locale} />
        </VisualTile>
      </div>

      <div className="mt-4 overflow-hidden rounded-xl border bg-card text-xs">
        <div className="flex flex-col gap-2.5 px-4 py-3 md:flex-row md:items-center md:justify-between md:px-5">
          <span className="font-medium tabular-nums">{t.moduleStrip}</span>
          <PackChips items={BUSINESS_MODULES} locale={locale} />
        </div>
        <div className="flex flex-col gap-x-6 gap-y-1 border-t bg-muted/30 px-4 py-3 sm:flex-row sm:flex-wrap sm:items-center md:px-5">
          <a
            className={cn(QUIET_LINK, 'min-h-9 text-xs sm:min-h-0')}
            href={PLATE_VERIFY_DEMO_PR_URL}
            rel="noreferrer"
            target="_blank"
          >
            {t.liveProofLink}
            <ArrowUpRightIcon aria-hidden className="size-3" />
          </a>
          <Link
            className={cn(QUIET_LINK, 'min-h-9 text-xs sm:min-h-0')}
            href="/security"
          >
            {t.securityLink}
            <ArrowRightIcon aria-hidden className="size-3" />
          </Link>
          <Link
            className={cn(QUIET_LINK, 'min-h-9 text-xs sm:ml-auto sm:min-h-0')}
            href={hrefWithLocale('/docs/business', locale)}
          >
            {t.moduleLink}
            <ArrowRightIcon aria-hidden className="size-3" />
          </Link>
        </div>
      </div>

      <BusinessInvoicePoSection locale={locale} />
    </section>
  );
}
